import type { M3u8Item } from '../../lib/types'
import { fetchBestDownloadResult } from '../../lib/pro-api'
import { loadQualityPreference, type QualityPreference } from './history'
import { resolveInitialPlayback, type InitialPlaybackPlan } from '../stream/startup'
import { isPlayableByUs } from '../stream/container'
import { fetchPlaylistResponse } from './player-api'
import type { OverlayPathItem } from '../types/overlay-types'
import { fetchM3u8WithRetry, type FetchM3u8Result } from '../stream/source'
import { debugLog, debugLogToPage, isPlayerDebugEnabled } from './debug'

type RuntimeSender = <T = unknown>(message: unknown, retries?: number, delay?: number, timeoutMs?: number) => Promise<T | null>

const PLAYBACK_SOURCE_TIMEOUT_MS = 12000

export interface ResolvedPlaybackBundle {
  qualityPreference: QualityPreference | null
  ultraUrl: string | null
  m3u8List: M3u8Item[]
  masterText?: string
  initialPlayback: InitialPlaybackPlan
  /** 无损直链先到先播时，尚未返回的 HLS 列表 Promise（由会话后台补齐画质菜单与降级备选） */
  pendingM3u8?: Promise<FetchM3u8Result>
}

export async function resolvePlaybackBundle(
  sendMessage: RuntimeSender,
  pickCode: string,
  canUseNativeUltraSource = true,
): Promise<ResolvedPlaybackBundle> {
  const debugMode = isPlayerDebugEnabled()
  if (debugMode) debugLogToPage(`resolvePlaybackBundle start: ${pickCode}`)
  const qualityPreference = await loadQualityPreference(pickCode)
  let m3u8Error: unknown = null
  let ultraError: unknown = null

  const timedSendMessage: RuntimeSender = (message, retries, delay, timeoutMs = PLAYBACK_SOURCE_TIMEOUT_MS) =>
    sendMessage(message, retries, delay, timeoutMs)

  if (debugMode) debugLogToPage('fetching m3u8 and ultra sources')
  const m3u8Promise: Promise<FetchM3u8Result> = fetchM3u8WithRetry(pickCode, timedSendMessage).catch((error) => {
    m3u8Error = error
    return { list: [] as M3u8Item[], text: undefined }
  })

  const ultraPromise = fetchBestDownloadResult(timedSendMessage, pickCode).catch((error) => {
    ultraError = error
    return null
  })

  // 无损优先快路径：未记忆非无损画质时，直链先就绪且容器可原生播 → 不阻塞等待 M3U8（未转码片可省去 2 次重试与退避），
  // 由后台异步补全 HLS 画质选项与降级备选。
  const wantsNativeFirst = (!qualityPreference && canUseNativeUltraSource) || qualityPreference?.label === '无损'
  const downloadResult = wantsNativeFirst ? await ultraPromise : null
  const fastUltraUrl = downloadResult?.url?.url || null

  if (wantsNativeFirst && fastUltraUrl && isPlayableByUs(fastUltraUrl)) {
    if (downloadResult?.url?.auth_cookie) {
      await sendMessage({
        type: 'SET_COOKIE',
        data: {
          name: downloadResult.url.auth_cookie.name,
          value: downloadResult.url.auth_cookie.value,
          path: '/',
          domain: '.115cdn.net',
          secure: true,
          expirationDate: Number(downloadResult.url.auth_cookie.expire),
          sameSite: 'no_restriction',
        },
      })
    }

    const initialPlayback = resolveInitialPlayback({
      qualityPreference,
      ultraUrl: fastUltraUrl,
      canUseNativeUltraSource,
      m3u8List: [],
    })

    if (initialPlayback) {
      return {
        qualityPreference,
        ultraUrl: fastUltraUrl,
        m3u8List: [],
        masterText: undefined,
        initialPlayback,
        pendingM3u8: m3u8Promise,
      }
    }
  }

  const [finalDownloadResult, m3u8FetchResult] = wantsNativeFirst
    ? [downloadResult, await m3u8Promise]
    : await Promise.all([ultraPromise, m3u8Promise])
  const resolvedM3u8List = Array.isArray(m3u8FetchResult?.list) ? m3u8FetchResult.list : []
  const masterText = m3u8FetchResult?.text
  if (debugMode) debugLogToPage(`sources fetched: ultra=${!!finalDownloadResult?.url?.url}, m3u8=${resolvedM3u8List.length}, m3u8Err=${m3u8Error instanceof Error ? m3u8Error.message : String(m3u8Error)}, ultraErr=${ultraError instanceof Error ? ultraError.message : String(ultraError)}`)
  const ultraUrl = finalDownloadResult?.url?.url || null

  debugLog('[115m][preview] playback sources', {
    ultraAvailable: !!ultraUrl,
    m3u8Count: resolvedM3u8List.length,
    m3u8Qualities: resolvedM3u8List.map(item => ({ quality: item.quality, name: item.name })),
    previewAssetsHint: 'No standalone VTT/sprite source detected in current playback bundle',
  })

  if (m3u8Error && !ultraUrl) {
    console.warn('[115m] fetchM3u8WithRetry failed:', m3u8Error)
  }
  else if (m3u8Error) {
    debugLog('[115m] m3u8 unavailable, fallback to ultra source')
  }

  if (ultraError && resolvedM3u8List.length === 0) {
    console.warn('[115m] fetchUltraSource failed:', ultraError)
  }
  else if (ultraError) {
    debugLog('[115m] ultra source unavailable, fallback to m3u8 source')
  }

  if (finalDownloadResult?.url?.auth_cookie) {
    await sendMessage({
      type: 'SET_COOKIE',
      data: {
        name: finalDownloadResult.url.auth_cookie.name,
        value: finalDownloadResult.url.auth_cookie.value,
        path: '/',
        domain: '.115cdn.net',
        secure: true,
        expirationDate: Number(finalDownloadResult.url.auth_cookie.expire),
        sameSite: 'no_restriction',
      },
    })
  }

  const initialPlayback = resolveInitialPlayback({
    qualityPreference,
    ultraUrl,
    canUseNativeUltraSource,
    m3u8List: resolvedM3u8List,
  })

  if (!initialPlayback) {
    throw new Error('无法获取任何可用播放源：请检查网络或是否需要人机验证；ts 等容器也可能因 115 转码未完成暂不可播，稍后重试')
  }

  return {
    qualityPreference,
    ultraUrl,
    m3u8List: resolvedM3u8List,
    masterText,
    initialPlayback,
  }
}

export async function fetchBreadcrumbPath(
  sendMessage: RuntimeSender,
  cid: string,
  pickCode: string,
): Promise<OverlayPathItem[]> {
  const response = await fetchPlaylistResponse(sendMessage, cid, pickCode)
  return response?.path ?? []
}

