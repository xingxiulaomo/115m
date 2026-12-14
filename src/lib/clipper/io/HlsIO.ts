import { FetchIO } from './FetchIO'
import { fetchWithTimeout } from '../../promise'

/**
 * 请求信息
 */
interface FetchInfo {
  /** 请求 URL */
  url: string
  /** 请求头 */
  headers?: Record<string, string>
  /** 请求选项 */
  fetchOptions?: RequestInit
}

/**
 * 分段
 */
export interface Segment {
  /** 清单原始分片 URI */
  uri: string
  /** 分段绝对 URL */
  url: string
  /** 分段时长/秒 */
  duration: number
  /** 分段时间戳 */
  timestamp: number
  /** 分段结束时间 */
  endTime: number
  /** 分段字节范围 */
  byterange?: { length: number; offset: number }
}

/**
 * 零依赖轻量解析 VOD 媒体 m3u8 清单：提取 #EXTINF、#EXT-X-BYTERANGE 与分片绝对 URL
 */
export function parseMediaPlaylist(m3u8Text: string, baseUrl: string): { segments: Segment[], duration: number } {
  const lines = m3u8Text.split(/\r?\n/)
  const segments: Segment[] = []
  let nextStart = 0
  let pendingDuration: number | null = null
  let pendingByterange: { length: number, offset: number } | undefined
  const lastByterangeEndByUri = new Map<string, number>()

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue

    if (line.startsWith('#')) {
      if (line.startsWith('#EXTINF:')) {
        const rawDur = line.slice(8).split(',')[0].trim()
        const dur = Number.parseFloat(rawDur)
        pendingDuration = Number.isFinite(dur) && dur >= 0 ? dur : 0
      }
      else if (line.startsWith('#EXT-X-BYTERANGE:')) {
        const spec = line.slice(17).trim()
        const [lenStr, offStr] = spec.split('@')
        const length = Number.parseInt(lenStr, 10)
        if (Number.isFinite(length) && length >= 0) {
          const offset = offStr !== undefined ? Number.parseInt(offStr, 10) : Number.NaN
          pendingByterange = { length, offset }
        }
      }
      continue
    }

    if (pendingDuration === null) continue
    const duration = pendingDuration
    pendingDuration = null

    const resolvedUrl = new URL(line, baseUrl).href
    let byterange: { length: number, offset: number } | undefined
    if (pendingByterange) {
      const resolvedOffset = Number.isFinite(pendingByterange.offset)
        ? pendingByterange.offset
        : (lastByterangeEndByUri.get(resolvedUrl) ?? 0)
      byterange = { length: pendingByterange.length, offset: resolvedOffset }
      lastByterangeEndByUri.set(resolvedUrl, resolvedOffset + pendingByterange.length)
      pendingByterange = undefined
    }

    const timestamp = nextStart
    nextStart += duration
    segments.push({
      uri: line,
      url: resolvedUrl,
      duration,
      timestamp,
      endTime: nextStart,
      ...(byterange ? { byterange } : {}),
    })
  }

  return { segments, duration: nextStart }
}

interface InFlightBlock {
  controller: AbortController
  refs: number
  promise: Promise<{ status: number, contentLength: string | null, buffer: ArrayBuffer }>
}

/**
 * HlsIO 类 - 负责从URL获取指定范围的视频数据
 * 处理数据块的读取和管理
 */
export class HlsIO extends FetchIO {
  /** 分片块字节缓存上限：约 85 块（376KB 级），防内存失控 */
  static readonly BLOCK_CACHE_BYTE_BUDGET = 32 * 1024 * 1024

  /** 请求信息 */
  info: FetchInfo | undefined

  /** 当前分片索引 */
  segmentIndex = 0

  /** 分片列表 */
  segments: Segment[] = []

  /** 总时长 */
  duration = 0

  /**
   * 分片块字节 LRU（key = url#start-end）。
   * 同一 clipper 会话内反复抽帧极常命中同一分片：
   * - 精确模式的候选时间点（±0.4~2.4s）几乎都在同一分片内，此前每个候选点重下整片；
   * - 悬停扫动/回扫同一进度区域也反复下载同一分片。
   * 缓存与 clipper 会话同生命周期（切集销毁），不跨视频。
   */
  private blockCache = new Map<string, ArrayBuffer>()
  private blockCacheBytes = 0
  /** 在途分片块去重表：同区间只发 1 次 Range 请求，仅所有订阅方均中止时才中断底层连接 */
  private inFlightBlocks = new Map<string, InFlightBlock>()

  constructor() {
    super()
  }

  /**
   * 打开
   * @param info 请求信息
   */
  async open(info: FetchInfo): Promise<void> {
    this.info = info
    await this.fetchMasterPlaylist()
  }

  /**
   * 读取分片（segments 按 timestamp 严格单调递增，O(log N) 二分定位）
   * @param time 时间/秒
   * @returns 读取到的分片
   */
  readSegment(time: number): Segment {
    let left = 0
    let right = this.segments.length - 1
    while (left <= right) {
      const mid = (left + right) >>> 1
      const seg = this.segments[mid]
      if (time < seg.timestamp) {
        right = mid - 1
      }
      else if (time > seg.endTime) {
        left = mid + 1
      }
      else {
        return seg
      }
    }
    throw new Error('时间超出范围')
  }

  private putBlockCache(key: string, buf: ArrayBuffer): void {
    const existing = this.blockCache.get(key)
    if (existing) {
      this.blockCacheBytes -= existing.byteLength
      this.blockCache.delete(key)
    }
    this.blockCache.set(key, buf)
    this.blockCacheBytes += buf.byteLength
    while (this.blockCacheBytes > HlsIO.BLOCK_CACHE_BYTE_BUDGET && this.blockCache.size > 1) {
      const oldestKey = this.blockCache.keys().next().value
      if (oldestKey === undefined) break
      this.blockCacheBytes -= this.blockCache.get(oldestKey)!.byteLength
      this.blockCache.delete(oldestKey)
    }
  }

  /**
   * 带块缓存与在途去重的 Range 读取。命中免网络；未命中按 key 复用在途请求并支持引用计数中止。
   * 返回的 Response 每次都是新副本（body 只能被读一次，ChunkReader 会调 arrayBuffer()）。
   */
  override async fetchBufferRange(url: string, start: number, end?: number, signal?: AbortSignal): Promise<Response> {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }

    const key = `${url}#${start}-${end ?? ''}`
    const cached = this.blockCache.get(key)
    if (cached) {
      // LRU 触碰：删了重新插入，保持「最近使用在尾部」
      this.blockCache.delete(key)
      this.blockCache.set(key, cached)
      return new Response(cached.slice(0), {
        status: 206,
        headers: { 'content-length': String(cached.byteLength) },
      })
    }

    let entry = this.inFlightBlocks.get(key)
    if (!entry) {
      const controller = new AbortController()
      const created: InFlightBlock = {
        controller,
        refs: 0,
        promise: null as unknown as InFlightBlock['promise'],
      }
      created.promise = (async () => {
        try {
          const res = await super.fetchBufferRange(url, start, end, controller.signal)
          const buf = await res.arrayBuffer()
          if (res.status === 206) {
            this.putBlockCache(key, buf)
          }
          const headerLen = res.headers.get('content-length')
          return {
            status: res.status,
            contentLength: res.status === 206 ? (headerLen ?? String(buf.byteLength)) : headerLen,
            buffer: buf,
          }
        }
        finally {
          if (this.inFlightBlocks.get(key) === created) {
            this.inFlightBlocks.delete(key)
          }
        }
      })()
      created.promise.catch(() => {})
      this.inFlightBlocks.set(key, created)
      entry = created
    }

    entry.refs += 1
    return await new Promise<Response>((resolve, reject) => {
      let settled = false
      let released = false
      const releaseRef = () => {
        if (released) return
        released = true
        entry!.refs -= 1
      }

      const onAbort = () => {
        if (settled) return
        settled = true
        releaseRef()
        if (entry!.refs <= 0) {
          entry!.controller.abort()
        }
        reject(new DOMException('Aborted', 'AbortError'))
      }

      if (signal) {
        if (signal.aborted) {
          onAbort()
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }

      entry!.promise.then(
        (data) => {
          signal?.removeEventListener('abort', onAbort)
          if (settled) return
          settled = true
          releaseRef()
          const body = data.buffer.byteLength > 0 ? data.buffer.slice(0) : null
          resolve(new Response(body, {
            status: data.status,
            headers: data.contentLength !== null ? { 'content-length': data.contentLength } : undefined,
          }))
        },
        (error) => {
          signal?.removeEventListener('abort', onAbort)
          if (settled) return
          settled = true
          releaseRef()
          reject(error)
        },
      )
    })
  }

  /**
   * 销毁
   */
  destroy() {
    for (const entry of this.inFlightBlocks.values()) {
      entry.controller.abort()
    }
    this.inFlightBlocks.clear()
    this.segments = []
    this.duration = 0
    this.info = undefined
    this.blockCache.clear()
    this.blockCacheBytes = 0
  }

  /**
   * 获取主播放列表
   */
  private async fetchMasterPlaylist(): Promise<void> {
    if (!this.info) {
      throw new Error('info is undefined')
    }
    const response = await fetchWithTimeout(
      this.info.url,
      { headers: this.info.headers },
      FetchIO.REQUEST_TIMEOUT_MS,
    )
    const m3u8Text = await response.text()
    const parsed = parseMediaPlaylist(m3u8Text, this.info.url)
    this.segments = parsed.segments
    this.duration = parsed.duration
  }
}
