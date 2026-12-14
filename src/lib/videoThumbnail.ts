import type { FrameData } from './clipper/DecoderFlow'
import { drive115 } from './drive115'
import { M3U8ClipperNew } from './clipper/m3u8Clipper'
import { getImageResize } from './image'
import { BoundedCache, ByteBudgetCache } from './cache'
import { CACHE_VERSION } from './cache-schema'
import { enforceCoverStorageCap, noteCoverWrite, purgeVideoCachesFromStorage } from './cover-storage'
import { fetchWithTimeout } from './promise'
import { mapWithConcurrency } from '../shared/utils'
import { isContextInvalidated } from '../shared/runtime-utils'

/**
 * M3U8 源不可用，通常表示视频尚未转码、服务端未生成 HLS 流
 */
export class M3u8UnavailableError extends Error {
  constructor(message = 'M3U8 source unavailable') {
    super(message)
    this.name = 'M3u8UnavailableError'
  }
}

/** 是否「该文件在 115 侧没有转码流」——属预期情况（不是故障），调用方据此别刷错误日志。 */
export function isM3u8Unavailable(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'M3u8UnavailableError'
}

/** 预览帧显示尺寸极小（进度条悬浮 186×160、列表卡片更小），按 2x DPR 封顶渲染：
 *  相比旧 720×720，webp 体积/编码耗时/缓存内存全面省 4 倍，画质无损 */
const MAX_WIDTH = 384
const MAX_HEIGHT = 384
const SEEK_CONCURRENCY = 3
const PRECISE_TARGET_ACCEPT_DELTA = 2.5
const PRECISE_EARLY_SUCCESS_DELTA = 0.45

const SOURCE_URL_CACHE_LIMIT = 200
/** 内存封面/时间轴缓存字节预算（dataURL 单条可达几十 MB，按条数设限不可控） */
const COVER_CACHE_BYTE_BUDGET = 64 * 1024 * 1024
const SINGLE_COVER_CACHE_BYTE_BUDGET = 32 * 1024 * 1024
const TIMELINE_CACHE_BYTE_BUDGET = 64 * 1024 * 1024
/** 单条时间轴记录允许的最大封面条数，防止按 pickCode 单调增长 */
const TIMELINE_ENTRY_LIMIT = 200

/** 单张 384×384 WebP Blob URL 的保守内存估算（blob: 字符串仅 ~56 字符，不能按字符串长度计费） */
const BLOB_COVER_ESTIMATED_BYTES = 48 * 1024
const blobUrlRefs = new Map<string, number>()
/** 暂存 blob: URL 对应的原始 WebP Blob，持久化时直接读取，绕开 115 CSP connect-src 对 fetch('blob:') 的拦截 */
const coverBlobByUrl = new Map<string, Blob>()

function retainBlobUrl(url: string): void {
  if (!url.startsWith('blob:')) return
  blobUrlRefs.set(url, (blobUrlRefs.get(url) ?? 0) + 1)
}

function releaseBlobUrl(url: string): void {
  if (!url.startsWith('blob:')) return
  const next = (blobUrlRefs.get(url) ?? 0) - 1
  if (next > 0) {
    blobUrlRefs.set(url, next)
    return
  }
  blobUrlRefs.delete(url)
  coverBlobByUrl.delete(url)
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url)
  }
}

function retainSingleCover(cover: VideoThumbnail): void {
  retainBlobUrl(cover.imgUrl)
}

function releaseSingleCover(cover: VideoThumbnail): void {
  releaseBlobUrl(cover.imgUrl)
}

function retainCovers(covers: VideoThumbnail[]): void {
  for (const cover of covers) retainBlobUrl(cover.imgUrl)
}

function releaseCovers(covers: VideoThumbnail[]): void {
  for (const cover of covers) releaseBlobUrl(cover.imgUrl)
}

const sourceUrlCache = new BoundedCache<Promise<string>>(SOURCE_URL_CACHE_LIMIT)
const memoryCoverCache = new ByteBudgetCache<VideoThumbnail[]>(
  COVER_CACHE_BYTE_BUDGET,
  estimateCoversBytes,
  { onInsert: retainCovers, onEvict: releaseCovers },
)
/** 单点封面缓存：只存已 resolve 的成功结果（Blob URL 按实际图像估算计费并在淘汰时自动 revoke） */
const memorySingleCoverCache = new ByteBudgetCache<VideoThumbnail>(
  SINGLE_COVER_CACHE_BYTE_BUDGET,
  estimateSingleCoverBytes,
  { onInsert: retainSingleCover, onEvict: releaseSingleCover },
)
const memoryTimelineCache = new ByteBudgetCache<VideoThumbnail[]>(
  TIMELINE_CACHE_BYTE_BUDGET,
  estimateCoversBytes,
  { onInsert: retainCovers, onEvict: releaseCovers },
)

function estimateSingleCoverBytes(cover: VideoThumbnail): number {
  if (cover.imgUrl.startsWith('blob:')) return BLOB_COVER_ESTIMATED_BYTES
  return cover.imgUrl.length * 2
}

function estimateCoversBytes(covers: VideoThumbnail[]): number {
  let bytes = 0
  for (const cover of covers) {
    bytes += estimateSingleCoverBytes(cover)
  }
  return bytes
}

/** 时间轴超过条数上限时按时间均匀截断，防止单个 pickCode 的记录无限增长 */
function capTimelineCovers(covers: VideoThumbnail[], limit: number): VideoThumbnail[] {
  if (covers.length <= limit) {
    return covers
  }
  const step = covers.length / limit
  const picked = new Map<string, VideoThumbnail>()
  for (let i = 0; i < limit; i++) {
    const cover = covers[Math.min(covers.length - 1, Math.floor(i * step))]
    if (cover) {
      picked.set(`${cover.time}:${cover.imgUrl.length}:${cover.imgUrl}`, cover)
    }
  }
  return sortAndDedupeCovers(Array.from(picked.values()))
}

/** 只读缓存窥视：内存 → 持久层，绝不触网。
 *  列表封面用：可视区先查它，命中就地渲染（免等防限流节流）；未命中才进调度队列 */
export async function peekCachedCovers(pickCode: string, coverNum: number): Promise<VideoThumbnail[]> {
  if (!pickCode) return []
  const cacheKey = getBatchCacheKey(pickCode, coverNum)
  const inMemory = normalizeMemoryCovers(memoryCoverCache.get(cacheKey))
  if (inMemory.length > 0) return inMemory
  const storageArea = getStorageArea()
  if (!storageArea) return []
  try {
    const cached = await storageArea.get(cacheKey)
    return normalizeCachedCovers(cached[cacheKey] as VideoThumbnail[] | undefined)
  }
  catch {
    return []
  }
}

export interface VideoCoverOptions {
  maxWidth?: number
  maxHeight?: number
  quality?: number
  cacheScope?: string
  deferCacheWrite?: boolean
  useTimelineCache?: boolean
}

interface RenderCoverOptions {
  maxWidth: number
  maxHeight: number
  quality: number
}

const defaultCoverOptions: Required<Pick<VideoCoverOptions, 'maxWidth' | 'maxHeight' | 'quality' | 'cacheScope' | 'deferCacheWrite' | 'useTimelineCache'>> = {
  maxWidth: MAX_WIDTH,
  maxHeight: MAX_HEIGHT,
  quality: 0.85,
  cacheScope: 'default',
  deferCacheWrite: false,
  useTimelineCache: true,
}

function resolveCoverOptions(options: VideoCoverOptions = {}) {
  return {
    ...defaultCoverOptions,
    ...options,
  }
}

function getStorageArea(): chrome.storage.StorageArea | null {
  const area = (globalThis as any)?.chrome?.storage?.local as chrome.storage.StorageArea | undefined
  return area ?? null
}

export function clampTime(time: number, duration?: number): number {
  const min = 0.2
  const max = duration ? Math.max(min, duration - 0.2) : Number.POSITIVE_INFINITY
  return Math.max(min, Math.min(max, time))
}

function uniqueTimes(times: number[]): number[] {
  return Array.from(new Set(times.map(time => Math.round(time * 10) / 10)))
}

function isMemoryImageUrl(imgUrl: string): boolean {
  return imgUrl.startsWith('blob:') || imgUrl.startsWith('data:') || /^https?:\/\//i.test(imgUrl)
}

function isStableImageUrl(imgUrl: string): boolean {
  return imgUrl.startsWith('data:') || /^https?:\/\//i.test(imgUrl)
}

function normalizeMemoryCovers(covers: VideoThumbnail[] | undefined): VideoThumbnail[] {
  if (!Array.isArray(covers)) {
    return []
  }

  return covers.filter(cover => !!cover?.imgUrl && isMemoryImageUrl(cover.imgUrl))
}

function normalizeCachedCovers(covers: VideoThumbnail[] | undefined): VideoThumbnail[] {
  if (!Array.isArray(covers)) {
    return []
  }

  return covers.filter(cover => !!cover?.imgUrl && isStableImageUrl(cover.imgUrl))
}

function getBatchCacheKey(pickCode: string, coverNum: number, scope = defaultCoverOptions.cacheScope): string {
  return `115m_covers_${CACHE_VERSION}_${scope}_${pickCode}_${coverNum}`
}

function getSingleCacheKey(pickCode: string, time: number): string {
  return `115m_cover_${CACHE_VERSION}_${pickCode}_${Math.round(time * 10) / 10}`
}

function getTimelineCacheKey(pickCode: string): string {
  return `115m_timeline_${CACHE_VERSION}_${pickCode}`
}

/** 删除视频后清掉它的全部封面缓存（内存 + 持久层）：
 *  已删文件的封面永远不会被再次命中，留着只是死数据（用户场景：批量离线后刷预览、删片、全删）。
 *  失败不影响删除主流程（下次版本清扫或超限淘汰自然收尾）。 */
export async function purgeVideoCaches(pickCode: string): Promise<void> {
  if (!pickCode) return
  for (const cache of [memoryCoverCache, memorySingleCoverCache, memoryTimelineCache]) {
    for (const key of Array.from(cache.keys())) {
      if (key.includes(pickCode)) cache.delete(key)
    }
  }
  await purgeVideoCachesFromStorage(pickCode)
}

async function getThumbnailSourceUrl(pickCode: string): Promise<string> {
  let cached = sourceUrlCache.get(pickCode)
  if (!cached) {
    cached = (async () => {
      let m3u8List
      try {
        m3u8List = await drive115.getM3u8(pickCode)
      } catch (error) {
        throw new M3u8UnavailableError(error instanceof Error ? error.message : String(error))
      }

      const source = m3u8List.sort((a, b) => a.quality - b.quality)[0]
      if (!source) {
        throw new M3u8UnavailableError('No m3u8 source found')
      }

      return source.url
    })()
    sourceUrlCache.set(pickCode, cached)
  }

  try {
    return await cached
  }
  catch (error) {
    sourceUrlCache.delete(pickCode)
    throw error
  }
}

export function primeThumbnailSourceUrl(pickCode: string, url: string): void {
  if (!pickCode || !url) {
    return
  }
  sourceUrlCache.set(pickCode, Promise.resolve(url))
}

async function openClipper(pickCode: string): Promise<M3U8ClipperNew> {
  const url = await getThumbnailSourceUrl(pickCode)
  const clipper = new M3U8ClipperNew({ url })
  await clipper.open()
  return clipper
}

export interface VideoThumbnail {
  imgUrl: string
  width: number
  height: number
  time: number
}

export function calculateTimes(duration: number, count = 5): number[] {
  if (count <= 1) {
    return [Math.round(clampTime(duration / 2, duration) * 10) / 10]
  }

  const interval = duration / count
  return Array.from({ length: count }, (_, i) =>
    Math.round(clampTime(interval / 2 + interval * i, duration) * 10) / 10
  )
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.onloadend = () => resolve(reader.result as string)
    reader.readAsDataURL(blob)
  })
}

async function coverToStorableDataUrl(cover: VideoThumbnail): Promise<VideoThumbnail> {
  if (isStableImageUrl(cover.imgUrl)) {
    return cover
  }

  const cachedBlob = coverBlobByUrl.get(cover.imgUrl)
  if (cachedBlob) {
    const imgUrl = await blobToDataUrl(cachedBlob)
    return { ...cover, imgUrl }
  }

  const response = await fetchWithTimeout(cover.imgUrl, undefined, 15000)
  const blob = await response.blob()
  const imgUrl = await blobToDataUrl(blob)
  return { ...cover, imgUrl }
}

async function renderCover(result: FrameData, options: RenderCoverOptions = defaultCoverOptions): Promise<VideoThumbnail | null> {
  const resize = getImageResize(
    result.videoFrame.displayWidth,
    result.videoFrame.displayHeight,
    options.maxWidth,
    options.maxHeight,
  )
  const canvas = new OffscreenCanvas(resize.width, resize.height)
  const ctx = canvas.getContext('2d')

  if (!ctx) {
    result.videoFrame.close()
    return null
  }

  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(result.videoFrame, {
      resizeQuality: 'pixelated',
      resizeWidth: resize.width,
      resizeHeight: resize.height,
    })
    ctx.drawImage(bitmap, 0, 0, resize.width, resize.height)

    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: options.quality })
    let imgUrl: string
    if (typeof URL.createObjectURL === 'function') {
      imgUrl = URL.createObjectURL(blob)
      coverBlobByUrl.set(imgUrl, blob)
    }
    else {
      imgUrl = await blobToDataUrl(blob)
    }

    return {
      imgUrl,
      width: resize.width,
      height: resize.height,
      time: result.frameTime,
    }
  }
  catch {
    return null
  }
  finally {
    bitmap?.close()
    result.videoFrame.close()
  }
}

async function generateSingleCover(
  clipper: M3U8ClipperNew,
  time: number,
  preferAccurate = false,
  options: RenderCoverOptions = defaultCoverOptions,
  signal?: AbortSignal,
): Promise<VideoThumbnail | null> {
  const seekModes = preferAccurate ? [false, true] : [true, false]

  for (const firstFramePriority of seekModes) {
    if (signal?.aborted) return null
    try {
      const result = await clipper.seek(time, firstFramePriority, undefined, undefined, signal)
      if (!result) {
        continue
      }
      if (signal?.aborted) {
        result.videoFrame.close()
        return null
      }

      return await renderCover(result, options)
    }
    catch {
      if (signal?.aborted) return null
      // thumbnail generation failed, fall through to return null
    }
  }

  return null
}

async function generateCoverWithFallbacks(
  clipper: M3U8ClipperNew,
  time: number,
  duration: number,
  fallbackWindow: number,
  preferAccurate = false,
  options: RenderCoverOptions = defaultCoverOptions,
): Promise<VideoThumbnail | null> {
  const candidateTimes = uniqueTimes([
    clampTime(time, duration),
    clampTime(time - fallbackWindow, duration),
    clampTime(time + fallbackWindow, duration),
    clampTime(time - fallbackWindow * 2, duration),
    clampTime(time + fallbackWindow * 2, duration),
  ])

  for (const candidateTime of candidateTimes) {
    const cover = await generateSingleCover(clipper, candidateTime, preferAccurate, options)
    if (cover) {
      return cover
    }
  }

  return null
}

async function generateAccurateCover(
  clipper: M3U8ClipperNew,
  time: number,
  duration: number,
  options: RenderCoverOptions = defaultCoverOptions,
): Promise<VideoThumbnail | null> {
  const candidateTimes = uniqueTimes([
    clampTime(time, duration),
    clampTime(time - 0.4, duration),
    clampTime(time + 0.4, duration),
    clampTime(time - 0.8, duration),
    clampTime(time + 0.8, duration),
    clampTime(time - 1.2, duration),
    clampTime(time + 1.2, duration),
    clampTime(time - 1.8, duration),
    clampTime(time + 1.8, duration),
    clampTime(time - 2.4, duration),
    clampTime(time + 2.4, duration),
  ])

  let bestCover: VideoThumbnail | null = null
  let bestDelta = Number.POSITIVE_INFINITY

  for (const candidateTime of candidateTimes) {
    const cover = await generateSingleCover(clipper, candidateTime, true, options)
    if (!cover) {
      continue
    }

    const delta = Math.abs(cover.time - time)
    if (delta < bestDelta) {
      if (bestCover) releaseSingleCover(bestCover)
      bestDelta = delta
      bestCover = cover
    }
    else {
      releaseSingleCover(cover)
    }

    if (delta <= PRECISE_EARLY_SUCCESS_DELTA) {
      return bestCover
    }
  }

  if (bestCover && bestDelta <= PRECISE_TARGET_ACCEPT_DELTA) {
    return bestCover
  }

  if (bestCover) {
    releaseSingleCover(bestCover)
  }
  return null
}

export function sortAndDedupeCovers(covers: VideoThumbnail[]): VideoThumbnail[] {
  const sorted = [...covers].sort((a, b) => a.time - b.time)
  return sorted.filter((cover, index) => {
    const prev = sorted[index - 1]
    if (!prev) {
      return true
    }
    return Math.abs(prev.time - cover.time) >= 0.5 || prev.imgUrl !== cover.imgUrl
  })
}

/**
 * 常驻抽帧会话：复用同一个 clipper 连续抽帧，避免每次请求都新建/初始化 clipper。
 * 供播放器悬停预览做「精确帧」即时精修。仅新增导出，不影响既有函数行为。
 */
export interface CoverSession {
  getCoverAt: (time: number, duration: number) => Promise<VideoThumbnail | null>
  getApproxCoverAt: (time: number, duration: number, signal?: AbortSignal) => Promise<VideoThumbnail | null>
  destroy: () => void
}

export async function openCoverSession(pickCode: string): Promise<CoverSession> {
  const clipper = await openClipper(pickCode)
  const options = resolveCoverOptions()
  let destroyed = false

  return {
    /** 极速关键帧（首帧优先）：跳过样本表盲测，直接提取当前分片关键帧，毫秒级出图，带分片与时间级缓存 */
    async getApproxCoverAt(time: number, duration: number, signal?: AbortSignal) {
      if (destroyed || signal?.aborted) return null
      const normalized = clampTime(time, duration)

      // 1. 分片级高速缓存：同一个分片内（通常 3~5 秒）提取的是同一张 I 帧，命中直接 0ms 返回
      let segmentKey: string | null = null
      try {
        const seg = clipper.hlsIo.readSegment(normalized)
        if (seg) segmentKey = `seg_${pickCode}_${seg.url}_${seg.timestamp}`
      }
      catch {
        // readSegment 边界异常时平滑降级
      }

      if (segmentKey) {
        const cachedSeg = memorySingleCoverCache.get(segmentKey)
        if (cachedSeg) return cachedSeg
      }

      // 2. 时间级常规缓存
      const cacheKey = getSingleCacheKey(pickCode, normalized)
      const cached = memorySingleCoverCache.get(cacheKey)
      if (cached) return cached

      try {
        const cover = await generateSingleCover(clipper, normalized, false, options, signal)
        if (!cover) return null
        if (destroyed || signal?.aborted) {
          releaseSingleCover(cover)
          return null
        }
        // 只写单键缓存，避免同一张封面被重复计费导致内存预算减半
        memorySingleCoverCache.set(segmentKey ?? cacheKey, cover)
        return cover
      }
      catch {
        return null
      }
    },
    async getCoverAt(time: number, duration: number) {
      if (destroyed) return null
      const normalized = clampTime(time, duration)
      const cacheKey = getSingleCacheKey(pickCode, normalized)
      const cached = memorySingleCoverCache.get(cacheKey)
      if (cached) return cached
      try {
        const cover = await generateAccurateCover(clipper, normalized, duration, options)
        if (cover) {
          memorySingleCoverCache.set(cacheKey, cover)
        }
        return cover
      }
      catch {
        return null
      }
    },
    destroy() {
      destroyed = true
      try {
        clipper.destroy()
      }
      catch {
        // 忽略销毁异常
      }
    },
  }
}

export function selectCoverSet(covers: VideoThumbnail[], duration: number, coverNum: number): VideoThumbnail[] {
  if (covers.length <= coverNum) {
    return covers
  }

  const targetTimes = calculateTimes(duration, coverNum)
  const picked = new Map<string, VideoThumbnail>()

  for (const targetTime of targetTimes) {
    const nearest = covers.reduce<VideoThumbnail | null>((best, current) => {
      if (!best) return current
      return Math.abs(current.time - targetTime) < Math.abs(best.time - targetTime) ? current : best
    }, null)
    if (nearest) {
      picked.set(`${nearest.time}-${nearest.imgUrl.length}-${nearest.imgUrl}`, nearest)
    }
  }

  return sortAndDedupeCovers(Array.from(picked.values()))
}

async function readTimelineCovers(pickCode: string): Promise<VideoThumbnail[]> {
  const cacheKey = getTimelineCacheKey(pickCode)
  const inMemory = normalizeMemoryCovers(memoryTimelineCache.get(cacheKey))
  if (inMemory.length > 0) {
    memoryTimelineCache.set(cacheKey, inMemory)
    return inMemory
  }

  const storageArea = getStorageArea()
  if (!storageArea) {
    return []
  }

  try {
    const cached = await storageArea.get(cacheKey)
    const hit = capTimelineCovers(normalizeCachedCovers(cached[cacheKey] as VideoThumbnail[] | undefined), TIMELINE_ENTRY_LIMIT)
    if (hit.length > 0) {
      memoryTimelineCache.set(cacheKey, hit)
      return hit
    }
  }
  catch (error) {
    if (!isContextInvalidated(error)) {
      console.warn('[115m] 读取时间轴缓存失败:', error)
    }
  }

  return []
}

async function readFallbackCovers(
  pickCode: string,
  duration: number,
  coverNum: number,
  storageArea: chrome.storage.StorageArea | null,
): Promise<VideoThumbnail[]> {
  if (!storageArea) {
    return []
  }

  const fallbackKeys = [
    getBatchCacheKey(pickCode, 5, 'list-v3'),
    getBatchCacheKey(pickCode, 5, 'default'),
  ]

  for (const key of fallbackKeys) {
    const inMem = normalizeMemoryCovers(memoryCoverCache.get(key))
    if (inMem.length > 0) {
      const selected = selectCoverSet(inMem, duration, coverNum)
      if (selected.length >= coverNum) {
        return selected
      }
    }

    try {
      const cached = await storageArea.get(key)
      const hit = normalizeCachedCovers(cached[key] as VideoThumbnail[] | undefined)
      if (hit.length > 0) {
        memoryCoverCache.set(key, hit)
        const selected = selectCoverSet(hit, duration, coverNum)
        if (selected.length >= coverNum) {
          return selected
        }
      }
    }
    catch (error) {
      if (isContextInvalidated(error)) {
        return []
      }
    }
  }

  return []
}

export function coversSignature(covers: VideoThumbnail[]): string {
  return covers.map(cover => `${cover.time}:${cover.imgUrl.length}:${cover.imgUrl}`).join('|')
}

async function writeTimelineCovers(
  pickCode: string,
  covers: VideoThumbnail[],
  toStorable: (cover: VideoThumbnail) => Promise<VideoThumbnail> = coverToStorableDataUrl,
): Promise<void> {
  const cacheKey = getTimelineCacheKey(pickCode)
  const capped = capTimelineCovers(covers, TIMELINE_ENTRY_LIMIT)
  memoryTimelineCache.set(cacheKey, capped)

  const storageArea = getStorageArea()
  if (!storageArea) {
    return
  }

  const storableResults = await Promise.all(capped.map(toStorable))
  try {
    const existing = await storageArea.get(cacheKey)
    const existingCovers = normalizeCachedCovers(existing[cacheKey] as VideoThumbnail[] | undefined)
    if (existingCovers.length > 0 && coversSignature(existingCovers) === coversSignature(storableResults)) {
      return
    }
  }
  catch (error) {
    if (!isContextInvalidated(error)) {
      console.warn('[115m] 读取时间轴缓存失败:', error)
    }
  }

  await storageArea.set({ [cacheKey]: storableResults })
  await noteCoverWrite(storageArea, cacheKey)
  void enforceCoverStorageCap().catch(() => {})
}

function getMissingTimes(targetTimes: number[], existingCovers: VideoThumbnail[], tolerance = 2): number[] {
  return targetTimes.filter(targetTime =>
    !existingCovers.some(cover => Math.abs(cover.time - targetTime) <= tolerance),
  )
}

export async function getTimelineCovers(pickCode: string): Promise<VideoThumbnail[]> {
  return await readTimelineCovers(pickCode)
}

export async function getVideoCovers(pickCode: string, duration: number, coverNum = 5, options?: VideoCoverOptions): Promise<VideoThumbnail[]> {
  const resolvedOptions = resolveCoverOptions(options)

  const cacheKey = getBatchCacheKey(pickCode, coverNum, resolvedOptions.cacheScope)
  const inMemory = normalizeMemoryCovers(memoryCoverCache.get(cacheKey))
  if (inMemory.length > 0) {
    memoryCoverCache.set(cacheKey, inMemory)
    return inMemory
  }

  const timelineCovers = resolvedOptions.useTimelineCache ? await readTimelineCovers(pickCode) : []
  const timelineSelection = selectCoverSet(timelineCovers, duration, coverNum)
  if (timelineSelection.length >= coverNum) {
    memoryCoverCache.set(cacheKey, timelineSelection)
    return timelineSelection
  }

  const storageArea = getStorageArea()
  try {
    if (storageArea) {
      const cached = await storageArea.get(cacheKey)
      const hit = normalizeCachedCovers(cached[cacheKey] as VideoThumbnail[] | undefined)
      if (hit.length > 0) {
        memoryCoverCache.set(cacheKey, hit)
        return hit
      }
    }
  }
  catch (error) {
    if (isContextInvalidated(error)) {
      return inMemory
    }
    console.warn('[115m] 读取缓存失败:', error)
  }

  // 跨 Scope 降级查找：若已有 list-v3(5帧) 或 default(5帧) 缓存，直接复用以节省抽帧
  const fallbackCovers = await readFallbackCovers(pickCode, duration, coverNum, storageArea)
  if (fallbackCovers.length >= coverNum) {
    memoryCoverCache.set(cacheKey, fallbackCovers)
    if (storageArea) {
      const writeFallback = (storable: VideoThumbnail[]) =>
        storageArea.set({ [cacheKey]: storable })
          .then(() => noteCoverWrite(storageArea, cacheKey))
          .then(() => enforceCoverStorageCap().catch(() => {}))
          .catch(() => {})
      if (fallbackCovers.every(c => isStableImageUrl(c.imgUrl))) {
        void writeFallback(fallbackCovers)
      }
      else {
        void Promise.all(fallbackCovers.map(coverToStorableDataUrl)).then(writeFallback).catch(() => {})
      }
    }
    return fallbackCovers
  }

  const clipper = await openClipper(pickCode)

  try {
    const times = calculateTimes(duration, coverNum)
    const missingTimes = getMissingTimes(times, timelineCovers)
    const fallbackWindow = Math.max(3, Math.min(20, duration / Math.max(coverNum * 4, 1)))

    const covers = await mapWithConcurrency(missingTimes, SEEK_CONCURRENCY, async time =>
      generateCoverWithFallbacks(clipper, time, duration, fallbackWindow, false, resolvedOptions),
    )
    const mergedTimeline = capTimelineCovers(sortAndDedupeCovers([
      ...timelineCovers,
      ...covers.filter((item): item is VideoThumbnail => item !== null),
    ]), TIMELINE_ENTRY_LIMIT)
    const results = selectCoverSet(mergedTimeline, duration, coverNum)

    if (results.length === 0) {
      return results
    }

    memoryCoverCache.set(cacheKey, results)

    try {
      const writeCache = async () => {
        const convertCache = new Map<string, Promise<VideoThumbnail>>()
        const toStorable = (cover: VideoThumbnail): Promise<VideoThumbnail> => {
          if (isStableImageUrl(cover.imgUrl)) return Promise.resolve(cover)
          let pending = convertCache.get(cover.imgUrl)
          if (!pending) {
            pending = coverToStorableDataUrl(cover)
            convertCache.set(cover.imgUrl, pending)
          }
          return pending
        }

        if (storageArea) {
          const storableResults = await Promise.all(results.map(toStorable))
          let alreadySame = false
          try {
            const existing = await storageArea.get(cacheKey)
            const existingCovers = normalizeCachedCovers(existing[cacheKey] as VideoThumbnail[] | undefined)
            alreadySame = existingCovers.length > 0 && coversSignature(existingCovers) === coversSignature(storableResults)
          }
          catch (error) {
            if (!isContextInvalidated(error)) {
              console.warn('[115m] 读取缓存失败:', error)
            }
          }
          if (!alreadySame) {
            await storageArea.set({ [cacheKey]: storableResults })
            await noteCoverWrite(storageArea, cacheKey)
            void enforceCoverStorageCap().catch(() => {})
          }
        }
        if (resolvedOptions.useTimelineCache) {
          await writeTimelineCovers(pickCode, mergedTimeline, toStorable)
        }
      }

      if (resolvedOptions.deferCacheWrite) {
        void writeCache().catch((error) => {
          if (!isContextInvalidated(error)) {
            console.warn('[115m] 写入缓存失败:', error)
          }
        })
      }
      else {
        await writeCache()
      }
    }
    catch (error) {
      if (isContextInvalidated(error)) {
        return results
      }
      console.warn('[115m] 写入缓存失败:', error)
    }

    return results
  }
  finally {
    clipper.destroy()
  }
}
