/**
 * 115m 2.0 · 缩略图业务适配层（Layer 1）
 * 复用 core 的抽帧实现（M3U8 切片 + WebCodecs），自带缓存、在途去重与快划取消。
 */

import { openCoverSession, primeThumbnailSourceUrl, type CoverSession, type VideoThumbnail } from '../../lib/videoThumbnail'

export type { VideoThumbnail }

interface OpeningEntry {
  pickCode: string
  promise: Promise<CoverSession>
  cancelled: boolean
}

// 常驻抽帧会话：同一视频内连续抽帧复用同一个 clipper，做到「指哪出哪」且快；带单实例互斥防并发
let currentSession: { pickCode: string, session: CoverSession } | null = null
let openingPromise: OpeningEntry | null = null
let activePreviewController: AbortController | null = null

const getActiveSession = () => currentSession

function startOpeningSession(pickCode: string): OpeningEntry {
  if (openingPromise && openingPromise.pickCode === pickCode && !openingPromise.cancelled) {
    return openingPromise
  }
  if (openingPromise) {
    openingPromise.cancelled = true
  }

  const entry: OpeningEntry = {
    pickCode,
    cancelled: false,
    promise: null as unknown as Promise<CoverSession>,
  }
  openingPromise = entry

  entry.promise = openCoverSession(pickCode).then((session) => {
    if (entry.cancelled || openingPromise !== entry) {
      session.destroy()
      throw new Error('Cover session cancelled')
    }
    if (currentSession && currentSession.session !== session) {
      currentSession.session.destroy()
    }
    currentSession = { pickCode, session }
    return session
  })

  void entry.promise.catch(() => {}).finally(() => {
    if (openingPromise === entry) {
      openingPromise = null
    }
  })

  return entry
}

/** 立即中止正在进行中的悬停预览抽帧与 Range 请求（快划 / 离轨 / 切集 / 退出时调用）。 */
export function cancelPendingPreview(): void {
  if (activePreviewController) {
    activePreviewController.abort()
    activePreviewController = null
  }
}

/**
 * 提前灌入 HLS 源地址并后台静默预热 Clipper 会话（0 阻塞）：
 * 打开播放器时主流程已经拿到了 m3u8 列表，直接灌进来，
 * 避免用户鼠标悬停时才现场调 API 取 m3u8，消除 2~3 秒起步延迟。
 */
export function warmUpCoverSession(pickCode: string, m3u8Url?: string): void {
  if (!pickCode) return
  if (m3u8Url) {
    primeThumbnailSourceUrl(pickCode, m3u8Url)
  }
  if (currentSession) {
    if (currentSession.pickCode === pickCode) return
    currentSession.session.destroy()
    currentSession = null
  }
  void startOpeningSession(pickCode)
}

async function ensureSession(pickCode: string): Promise<CoverSession | null> {
  if (currentSession && currentSession.pickCode === pickCode) {
    return currentSession.session
  }
  currentSession?.session.destroy()
  currentSession = null

  const entry = startOpeningSession(pickCode)
  try {
    const session = await entry.promise
    if (entry.cancelled || getActiveSession()?.session !== session) {
      return null
    }
    return session
  }
  catch {
    return null
  }
}

export interface PreviewPolicy {
  /** 鼠标静止多少毫秒后才发抽帧请求（防抖，过滤快速划过） */
  debounceMs: number
  /** 时间量化步长（秒）：将连续时间对齐到网格，极大提升缓存命中率并防抖 */
  stepSec: number
}

/**
 * 按视频总时长自适应防抖与量化步长：
 * - 短片（<= 10 分钟）：60ms 防抖，2 秒步长，手感极快
 * - 中片（10 ~ 60 分钟）：80ms 防抖，4 秒步长（契合常见分片长度）
 * - 长片（> 1 小时）：80ms 防抖，8 秒步长，停顿即刻响应，快速扫过仍 0 请求，免疫风控
 */
export function getPreviewPolicy(duration: number): PreviewPolicy {
  if (duration <= 600) {
    return { debounceMs: 60, stepSec: 2 }
  }
  if (duration <= 3600) {
    return { debounceMs: 80, stepSec: 4 }
  }
  return { debounceMs: 80, stepSec: 8 }
}

export async function getPreciseCover(pickCode: string, time: number, duration: number): Promise<VideoThumbnail | null> {
  if (!pickCode || !duration) return null
  const session = await ensureSession(pickCode)
  if (!session) return null
  return await session.getCoverAt(time, duration)
}

/** 释放常驻会话（切集 / 卸载时调用）。 */
export function releaseCoverSession(): void {
  cancelPendingPreview()
  if (openingPromise) {
    openingPromise.cancelled = true
    openingPromise = null
  }
  currentSession?.session.destroy()
  currentSession = null
}

/**
 * 悬停取图：极速单段关键帧（单槽 AbortController 保证快划只保留最新请求）。
 * 出图即最终图，移到哪秒出到哪，零跳变、零二次顿挫；
 * 仅拉取当前分片头部关键帧，不执行高频候选点盲测，杜绝风控。
 */
export async function loadCoverWithPreview(
  pickCode: string,
  time: number,
  duration: number,
  onUpdate: (cover: VideoThumbnail | null) => void,
): Promise<void> {
  if (!pickCode || !duration) {
    onUpdate(null)
    return
  }

  cancelPendingPreview()
  const controller = new AbortController()
  activePreviewController = controller

  const session = await ensureSession(pickCode)
  if (controller.signal.aborted) return
  if (!session) {
    if (activePreviewController === controller) activePreviewController = null
    onUpdate(null)
    return
  }

  const cover = await session.getApproxCoverAt(time, duration, controller.signal).catch(() => null)
  if (activePreviewController === controller) {
    activePreviewController = null
  }
  if (controller.signal.aborted) return
  if (cover) {
    onUpdate(cover)
  }
}
