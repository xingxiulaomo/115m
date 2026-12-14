/**
 * 115m 2.0 · 自有 HLS 直驱引擎（薄封装 hls.js）
 *
 * 替代已废弃的 Vidstack HLSProvider，直接驱动原生 <video>：
 * 1. 严格遵循 attachMedia -> MEDIA_ATTACHED -> loadSource 生命周期，避免 MediaSource 未就绪时抢跑；
 * 2. 通过内存 MasterBlobPlaylistLoader 异步微任务拦截自建 Master Blob URL，穿透 115 页面 CSP；
 * 3. 沿用经实测收敛的克制缓冲窗口（20s~40s / 60MB / backBuffer 20s）与 Worker 解复用；
 * 4. 原生暴露多音轨列表与切换，并内置有限次致命网络/媒体错误自愈。
 */

import Hls, {
  type HlsConfig,
  type LoaderCallbacks,
  type LoaderConfiguration,
  type LoaderContext,
  type LoaderStats,
} from 'hls.js'
import { masterBlobMemoryStore } from '../stream/stream-builder'
import type { AudioTrackInfo } from '../state/player-state'

const MAX_NETWORK_RECOVERIES = 2
const MAX_MEDIA_RECOVERIES = 2

export interface HlsFatalErrorDetail {
  type: string
  details: string
}

export interface HlsAttachOptions {
  startPosition?: number
  onAudioTracksChange?: (tracks: AudioTrackInfo[], selectedId: string) => void
  onFatalError?: (detail: HlsFatalErrorDetail) => void
}

/**
 * 自定义 pLoader 拦截 Master Blob URL：
 * 115 CSP connect-src 禁止 fetch/xhr 请求 blob: URL，通过内存 Map 在微任务中返回清单文本，
 * 零网络开销、穿透 CSP，同时保持异步回调语义，避免同步重入打乱 PlaylistLoader 状态机。
 */
function createMasterBlobPlaylistLoader(): HlsConfig['pLoader'] {
  const BaseLoader = Hls.DefaultConfig.loader

  class MasterBlobPlaylistLoader extends BaseLoader {
    private memoryAborted = false

    override abort(): void {
      this.memoryAborted = true
      super.abort()
    }

    override destroy(): void {
      this.memoryAborted = true
      super.destroy()
    }

    override load(
      context: LoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>,
    ): void {
      const memoryText = masterBlobMemoryStore.get(context.url)
      if (memoryText) {
        this.memoryAborted = false
        const start = performance.now()
        queueMicrotask(() => {
          if (this.memoryAborted) return
          const end = performance.now()
          const stats: LoaderStats = {
            aborted: false,
            loaded: memoryText.length,
            retry: 0,
            total: memoryText.length,
            chunkCount: 1,
            bwEstimate: 0,
            loading: { start, first: end, end },
            parsing: { start: end, end },
            buffering: { start: end, first: end, end },
          }
          callbacks.onSuccess(
            { url: context.url, data: memoryText },
            stats,
            context,
            null,
          )
        })
        return
      }
      super.load(context, config, callbacks)
    }
  }

  return MasterBlobPlaylistLoader as unknown as HlsConfig['pLoader']
}

export class HlsEngine {
  private hls: Hls | null = null
  private video: HTMLVideoElement | null = null
  private onAudioTracksChange?: (tracks: AudioTrackInfo[], selectedId: string) => void
  private onFatalError?: (detail: HlsFatalErrorDetail) => void
  private networkRecoveries = 0
  private mediaRecoveries = 0

  attach(video: HTMLVideoElement, src: string, options: HlsAttachOptions = {}): void {
    this.destroy()
    this.video = video
    this.onAudioTracksChange = options.onAudioTracksChange
    this.onFatalError = options.onFatalError
    this.networkRecoveries = 0
    this.mediaRecoveries = 0

    // Safari / 非 MSE 环境（含 jsdom）直接回退原生 <video src>
    if (typeof Hls.isSupported !== 'function' || !Hls.isSupported()) {
      video.src = src
      return
    }

    const startPosition = typeof options.startPosition === 'number' && options.startPosition > 1
      ? Math.floor(options.startPosition)
      : -1

    const config: Partial<HlsConfig> = {
      pLoader: createMasterBlobPlaylistLoader(),
      xhrSetup(xhr: XMLHttpRequest) {
        xhr.withCredentials = true
      },
      startPosition,
      enableWorker: true,
      maxBufferLength: 20,
      maxMaxBufferLength: 40,
      maxBufferSize: 60 * 1024 * 1024,
      backBufferLength: 20,
      // hls.js@1.7 标准 LoadPolicy：拆分首包超时与总下载时限，防止 115 限速下 4K 分片在 12s 被强杀重下
      manifestLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: 10_000,
          maxLoadTimeMs: 20_000,
          timeoutRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
          errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
        },
      },
      playlistLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: 10_000,
          maxLoadTimeMs: 20_000,
          timeoutRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
          errorRetry: { maxNumRetry: 3, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
        },
      },
      fragLoadPolicy: {
        default: {
          maxTimeToFirstByteMs: 10_000,
          maxLoadTimeMs: 90_000,
          timeoutRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
          errorRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
        },
      },
      progressive: false,
      lowLatencyMode: false,
      testBandwidth: false,
      startFragPrefetch: true,
      maxBufferHole: 0.8,
      highBufferWatchdogPeriod: 1,
      nudgeOffset: 0.1,
      nudgeMaxRetry: 5,
      // 显式关闭 115 点播流用不到的 hls.js 控制器（保留 audioTrackController / audioStreamController 支持多音轨）
      subtitleStreamController: undefined,
      subtitleTrackController: undefined,
      timelineController: undefined,
      emeController: undefined,
      cmcdController: undefined,
      contentSteeringController: undefined,
      iframeController: undefined,
      id3TrackController: undefined,
      interstitialsController: undefined,
      fpsController: undefined,
      enableID3MetadataCues: false,
      enableInterstitialPlayback: false,
    }

    const hls = new Hls(config)
    this.hls = hls

    const emitAudioTracks = () => this.syncAudioTracks()
    hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, emitAudioTracks)
    hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, emitAudioTracks)
    hls.on(Hls.Events.MANIFEST_PARSED, emitAudioTracks)

    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (this.hls !== hls) return
      if (!data.fatal) return
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && this.networkRecoveries < MAX_NETWORK_RECOVERIES) {
        console.info('[115m-v2] HLS recoverable error:', data.type, data.details, data.error || data.response)
        this.networkRecoveries += 1
        hls.startLoad()
        return
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && this.mediaRecoveries < MAX_MEDIA_RECOVERIES) {
        console.info('[115m-v2] HLS recoverable error:', data.type, data.details, data.error || data.response)
        this.mediaRecoveries += 1
        hls.recoverMediaError()
        return
      }
      console.warn('[115m-v2] HLS fatal error:', data.type, data.details, data.error || data.response)
      this.onFatalError?.({
        type: String(data.type),
        details: String(data.details ?? ''),
      })
    })

    // 必须先 attachMedia 待 MediaSource sourceopen（MEDIA_ATTACHED）后再 loadSource，
    // 否则在从原生直链切换至 HLS 或同步内存清单场景下会抢跑状态机导致黑屏。
    hls.on(Hls.Events.MEDIA_ATTACHED, () => {
      if (this.hls !== hls) return
      hls.loadSource(src)
    })
    hls.attachMedia(video)
  }

  selectAudioTrack(id: string): boolean {
    const hls = this.hls
    if (!hls) return false
    const tracks = hls.audioTracks || []
    const targetIndex = tracks.findIndex((track, idx) => String(track?.id ?? idx) === id)
    if (targetIndex < 0) return false
    hls.audioTrack = targetIndex
    this.syncAudioTracks()
    return true
  }

  private syncAudioTracks(): void {
    const hls = this.hls
    if (!hls || !this.onAudioTracksChange) return
    const tracks = hls.audioTracks || []
    const list: AudioTrackInfo[] = tracks.map((track, i) => ({
      id: String(track?.id ?? i),
      label: track?.name || track?.lang || `音轨 ${i + 1}`,
    }))
    const activeTrack = tracks[hls.audioTrack]
    const selectedId = activeTrack
      ? String(activeTrack.id ?? hls.audioTrack)
      : (list[0]?.id ?? '')
    this.onAudioTracksChange(list, selectedId)
  }

  destroy(): void {
    if (this.hls) {
      try {
        this.hls.destroy()
      }
      catch {
        // 忽略销毁异常
      }
      this.hls = null
    }
    this.video = null
    this.onAudioTracksChange = undefined
    this.onFatalError = undefined
  }
}
