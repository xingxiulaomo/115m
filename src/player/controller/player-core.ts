/**
 * 115m 2.0 · 播放能力层（Layer 2）
 * 直接驱动原生 <video> 与自有 HlsEngine，向状态层回写，向视图层暴露标准动作。
 * 纪律：本层不 import 任何 UI 代码，可独立驱动播放。
 */

import { Store } from '../state/store'
import { initialPlayerState, type AudioTrackInfo, type BufferedRange, type PlayerState } from '../state/player-state'
import { isCompletedPlayback, loadVolumePreference, saveVolumePreference } from '../services/history'
import { debugLog } from '../services/debug'
import { HlsEngine } from './hls-engine'

export type MediaErrorReason =
  | 'media-error'
  | 'black-screen'
  | 'zero-frames'
  | 'startup-timeout'
  | 'seek-stall'
  | 'playback-stall'

export interface LoadSourceOptions {
  /** 同片换源（自动降级 / 切清晰度）：冻结进度条与时长，避免闪回 00:00 */
  preserveProgress?: boolean
}

const STARTUP_STALL_INITIAL_MS = 4000
const STARTUP_STALL_EXTENDED_MS = 4000

export class PlayerCore {
  readonly store: Store<PlayerState>

  private root: (HTMLElement & { src?: unknown }) | null = null
  private media: HTMLVideoElement | null = null
  private hlsEngine: HlsEngine | null = null
  private pendingLoad: { src: string, withFragment: string, isHls: boolean, startAt: number } | null = null
  private detachFns: Array<() => void> = []
  private rootListeners: Array<() => void> = []
  private observer: MutationObserver | null = null
  private autoPlayPending = false
  private autoPlayInFlight = false
  private loadGeneration = 0
  /** 当前 load() 的新源是否已发出过 loadeddata/canplay（防止换源瞬间旧源残留 readyState 提前消费 restoreTime） */
  private sourceReadyForRestore = false
  /** 最近一次经 core 写入 video 的音量/静音值（区分 core 驱动与内核自行改写的基准）。 */
  private appliedVolume: { volume: number, muted: boolean } | null = null
  private rotation = 0
  private endedHandlers = new Set<() => void>()
  private lastSeekingAt = 0
  /** 缓冲区段签名：内容不变时不写状态，避免无谓重渲染 */
  private lastBufferedSig = ''
  /** 「播放源报错」订阅者（上层用来降级到 115 HLS） */
  private mediaErrorHandlers = new Set<(reason: MediaErrorReason) => void>()
  private lastMediaErrorAt = 0
  /** 断点续播观察句柄：流式容器时长落定后再补 seek（见 restoreTime） */
  private restoreWatchCleanup: (() => void) | null = null
  private restoreWatchTimer: ReturnType<typeof setTimeout> | null = null
  /** 看门狗守护中的断点目标（0 = 未守护）。位置坍塌期间落库路径据此拒绝上报。 */
  private restoreTarget = 0
  /** <video> 尚未由 Vidstack 异步挂载前暂存的断点时间，bind(video) 后立即重放 */
  private pendingRestoreTime = 0
  private currentIsHls = false
  private currentType = ''
  private seekStallTimer: ReturnType<typeof setTimeout> | null = null
  private playbackStallTimer: ReturnType<typeof setTimeout> | null = null
  private startupStallTimer: ReturnType<typeof setTimeout> | null = null
  private blackScreenTimer: ReturnType<typeof setTimeout> | null = null
  private recentWaitingTimes: number[] = []
  /** 本次 load() 预期的断点起播位置，供起播期降级保断点使用 */
  private pendingStartAt = 0
  /** 同片换源期间短暂冻结 store 位置与时长，避免闪回 00:00 */
  private switchingHoldTime = 0
  private switchingHoldUntil = 0
  private preserveDurationUntil = 0
  /** 是否已在当前源上真实输出过视频帧 */
  private hasPlayedWithVideo = false
  /** 有宽高但 0 帧解码的黑屏追踪起点 */
  private zeroFrameStartAt = 0
  private zeroFrameStartTime = 0
  /** 后台标签页挂载时延后起播超时计时，切回前台时激活 */
  private startupWatchdogDeferred = false
  private visibilityCleanup: (() => void) | null = null

  /** 看门狗守护中的断点目标（0 = 未守护，见 restoreTime）。 */
  get restoreWatchTarget(): number {
    return this.restoreTarget
  }

  /** 获取当前有效播放进度（起播降级未出画时保住断点起点，避免丢失续播位置）。 */
  getEffectiveTime(): number {
    const live = this.store.get().currentTime || this.media?.currentTime || 0
    const target = this.pendingStartAt || this.restoreTarget
    if (target > 1 && !this.hasPlayedWithVideo && live < Math.max(2, target * 0.1)) {
      return target
    }
    return live || target
  }

  constructor() {
    const pref = loadVolumePreference()
    this.store = new Store<PlayerState>({
      ...initialPlayerState,
      volume: pref.volume,
      muted: pref.muted,
    })
  }

  /** 挂载到播放器根节点（同步绑定已有 <video>，未就绪时用 MutationObserver 兜底）。 */
  attach(root: HTMLElement): void {
    this.root = root as HTMLElement & { src?: unknown }
    const onRootError = () => {
      if (this.currentIsHls) return
      this.clearStallWatchdogs()
      this.clearBlackScreenTimer()
      this.notifyMediaError('media-error')
    }
    root.addEventListener('error', onRootError)
    this.rootListeners.push(() => root.removeEventListener('error', onRootError))

    if (typeof document !== 'undefined') {
      this.visibilityCleanup?.()
      const onVisibilityChange = () => {
        if (document.hidden) return
        if (this.startupWatchdogDeferred && !this.currentIsHls && this.media && this.media.readyState < 2) {
          this.startupWatchdogDeferred = false
          this.scheduleStartupStallWatchdog()
        }
        if (!this.currentIsHls && this.media) {
          this.checkBlackScreen()
        }
      }
      document.addEventListener('visibilitychange', onVisibilityChange)
      this.visibilityCleanup = () => document.removeEventListener('visibilitychange', onVisibilityChange)
    }

    const existing = root instanceof HTMLVideoElement ? root : root.querySelector('video')
    if (existing) {
      this.bind(existing)
      return
    }
    this.observer = new MutationObserver(() => {
      const video = root.querySelector('video')
      if (video) {
        this.observer?.disconnect()
        this.observer = null
        this.bind(video)
      }
    })
    this.observer.observe(root, { childList: true, subtree: true })
  }

  get ready(): boolean {
    return !!this.media
  }

  get rawMedia(): HTMLVideoElement | null {
    return this.media
  }

  onEnded(fn: () => void): () => void {
    this.endedHandlers.add(fn)
    return () => {
      this.endedHandlers.delete(fn)
    }
  }

  private seekedHandlers = new Set<() => void>()

  /** seek 完成（点击/拖拽/快捷键定位均触发）。 */
  onSeeked(fn: () => void): () => void {
    this.seekedHandlers.add(fn)
    return () => {
      this.seekedHandlers.delete(fn)
    }
  }

  private bind(video: HTMLVideoElement): void {
    this.media = video

    const pref = loadVolumePreference()
    this.appliedVolume = pref
    video.volume = pref.volume
    video.muted = pref.muted

    const listen = <K extends keyof HTMLMediaElementEventMap>(
      type: K,
      fn: (ev: HTMLMediaElementEventMap[K]) => void,
    ) => {
      const handler = fn as EventListener
      video.addEventListener(type, handler)
      this.detachFns.push(() => video.removeEventListener(type, handler))
    }

    listen('loadedmetadata', () => {
      this.syncAll()
      if (!this.isAwaitingVideoDimensions(video)) {
        this.tryAutoPlay()
      }
      this.checkBlackScreen()
    })
    listen('durationchange', () => this.syncAll())
    listen('resize', () => {
      this.syncAll()
      this.checkBlackScreen()
      // 仅在画面宽高真正就绪时补触发起播，避免换源重置（1920x1080 -> 0x0）误触发并吞掉 autoPlayPending
      if (video.videoWidth > 0 && video.videoHeight > 0 && !this.isAwaitingVideoDimensions(video)) {
        this.tryAutoPlay()
      }
    })
    listen('seeking', () => {
      this.lastSeekingAt = Date.now()
    })
    listen('timeupdate', () => {
      if (this.store.get().dragging) return
      let skipTimeWrite = false
      if (this.switchingHoldTime > 1) {
        if (Math.abs(video.currentTime - this.switchingHoldTime) < 2 || Date.now() > this.preserveDurationUntil) {
          this.switchingHoldTime = 0
        }
        else if (video.currentTime < 1) {
          skipTimeWrite = true
        }
      }
      if (!skipTimeWrite) {
        this.store.set({ currentTime: video.currentTime })
      }
      // 只要时间正常前进且处于充足数据状态，自动解除持续停滞计时器
      if (this.playbackStallTimer && video.readyState >= 3) {
        this.clearPlaybackStallTimer()
      }
      this.checkBlackScreen()
      this.checkZeroFrameBlackScreen(video)
    })
    listen('progress', () => this.syncBuffered(video))
    listen('play', () => this.store.set({ paused: false }))
    listen('playing', () => {
      this.autoPlayPending = false
      this.clearStallWatchdogs()
      this.store.set({ paused: false })
      this.checkBlackScreen()
      this.checkZeroFrameBlackScreen(video)
    })
    listen('pause', () => {
      this.clearStallWatchdogs()
      this.recentWaitingTimes = []
      this.store.set({ paused: true })
    })
    listen('waiting', () => {
      // 仅在原生无损直链播放中监控失血卡顿（HLS 自带分片级自愈与网络重试）
      if (this.currentIsHls || !video || video.paused || video.seeking) return
      const now = Date.now()
      const lastWaiting = this.recentWaitingTimes[this.recentWaitingTimes.length - 1]
      if (!lastWaiting || now - lastWaiting >= 250) {
        this.recentWaitingTimes.push(now)
      }
      this.recentWaitingTimes = this.recentWaitingTimes.filter(t => now - t < 6000)

      // 规则 A：频发断续卡顿（6 秒内累积卡顿 2 次，说明当前网络带宽显著低于视频码率，果断切流畅）
      if (this.recentWaitingTimes.length >= 2) {
        console.info('[115m-v2] 原生直链频发微顿（6s 内 2 次卡顿）→ 毫秒级极速确诊降级')
        this.clearStallWatchdogs()
        this.notifyMediaError('playback-stall')
        return
      }

      // 规则 B：双层拥堵增长率确诊（无需傻等数秒，1.2s 检测零增长即刻确诊）
      if (!this.playbackStallTimer) {
        const initialBufferedEnd = getCurrentBufferedEnd(video)
        this.playbackStallTimer = setTimeout(() => {
          this.playbackStallTimer = null
          if (!this.media || this.media.paused || this.media.seeking || this.media.readyState > 2) {
            return
          }
          const currentEnd = getCurrentBufferedEnd(this.media)
          // 若 1.2 秒内缓冲完全未推进（增量 < 80ms），表明网络处于严重拥堵/断流死锁状态
          if (currentEnd - initialBufferedEnd < 0.08) {
            console.info('[115m-v2] 原生直链缓冲零增长（1.2s 停滞）→ 毫秒级极速确诊降级')
            this.clearStallWatchdogs()
            this.notifyMediaError('playback-stall')
            return
          }
          // 若有极微弱增长但 2 秒仍无法满足连续播放需求，兜底确诊
          this.playbackStallTimer = setTimeout(() => {
            this.playbackStallTimer = null
            if (this.media && !this.media.paused && !this.media.seeking && this.media.readyState <= 2) {
              console.info('[115m-v2] 原生直链缓冲严重入不敷出（2s 仍卡顿）→ 确诊降级')
              this.clearStallWatchdogs()
              this.notifyMediaError('playback-stall')
            }
          }, 800)
        }, 1200)
      }
    })
    listen('volumechange', () => {
      // Vidstack 就绪流程（loadedmetadata / can-play 时机）会用 $props.volume（恒为
      // 默认值 1 —— media-player 的 volume property setter 只入队 canPlayQueue，从不写回
      // $props）覆盖底层 video.volume，随后经由此处把 1 存进 localStorage，污染用户偏好。
      // 判据：经 core 写入的值记录在 appliedVolume，volumechange 与其不符即为内核自行
      // 改写 → 回滚 video 实际值、不存盘；相符（含回滚引起的等值回声）才持久化。
      const knownGood = this.appliedVolume
      if (knownGood) {
        const external = Math.abs(video.volume - knownGood.volume) > 1e-6 || video.muted !== knownGood.muted
        if (external) {
          if (Math.abs(video.volume - knownGood.volume) > 1e-6) video.volume = knownGood.volume
          if (video.muted !== knownGood.muted) video.muted = knownGood.muted
          this.store.set({ volume: video.volume, muted: video.muted })
          return
        }
      }
      this.appliedVolume = { volume: video.volume, muted: video.muted }
      this.store.set({ volume: video.volume, muted: video.muted })
      saveVolumePreference({ volume: video.volume, muted: video.muted })
    })
    listen('ratechange', () => this.store.set({ rate: video.playbackRate }))
    listen('canplay', () => {
      this.sourceReadyForRestore = true
      this.clearStallWatchdogs()
      if (!this.isAwaitingVideoDimensions(video)) {
        this.tryAutoPlay()
      }
      this.checkBlackScreen()
    })
    listen('loadeddata', () => {
      this.sourceReadyForRestore = true
      this.clearStallWatchdogs()
      if (!this.isAwaitingVideoDimensions(video)) {
        this.tryAutoPlay()
      }
      this.checkBlackScreen()
    })
    listen('ended', () => {
      this.clearStallWatchdogs()
      this.endedHandlers.forEach((fn) => fn())
    })
    listen('seeked', () => {
      this.clearStallWatchdogs()
      this.seekedHandlers.forEach((fn) => fn())
    })
    // <source> 标签上的 error 事件不冒泡，必须在捕获阶段监听才能接住直链 403/404/格式不支持报错
    const onCaptureError = (ev: Event) => {
      if (this.currentIsHls) return
      const target = ev.target as HTMLElement | null
      if (target !== video && target?.tagName !== 'SOURCE') return
      const err = video.error
      console.info(`[115m-v2] 播放源报错（code ${err?.code ?? '?'} ${err?.message ?? ''}）→ 通知上层降级`)
      this.clearStallWatchdogs()
      this.clearBlackScreenTimer()
      this.notifyMediaError('media-error')
    }
    video.addEventListener('error', onCaptureError, true)
    this.detachFns.push(() => video.removeEventListener('error', onCaptureError, true))

    this.syncAll()
    // 若 load() 在 <video> 挂载之前已被调用，在此立即补发挂载源
    if (this.pendingLoad) {
      const queued = this.pendingLoad
      this.pendingLoad = null
      this.applyMediaSource(video, queued.src, queued.withFragment, queued.isHls, queued.startAt)
    }
    // 若 load() / history.restore() 在 <video> 异步挂载之前已提交断点，
    // 在此立刻补挂断点恢复观察与坍塌看门狗，避免断点静默丢失回退到 00:00
    if (this.pendingRestoreTime > 0) {
      const target = this.pendingRestoreTime
      this.pendingRestoreTime = 0
      this.restoreTime(target)
    }
    this.tryAutoPlay()
  }

  /** 原生直链视频尚未解析出画面宽高时暂缓出声，避免黑屏先响半秒声音再降级 */
  private isAwaitingVideoDimensions(video: HTMLVideoElement): boolean {
    return !this.currentIsHls
      && !this.currentType.startsWith('audio/')
      && (video.videoWidth === 0 || video.videoHeight === 0)
  }

  /**
   * 自动起播：内核就绪的各个时机都试一次。
   * 若在换源/降级过渡期被新的 load() 打断（AbortError），自动保留待起播标记，
   * 待新源 loadeddata/canplay 到达后重新拉起，杜绝降级切 HLS 后黑屏停留暂停态。
   */
  private tryAutoPlay(): void {
    if (!this.autoPlayPending || this.autoPlayInFlight) return
    const video = this.media
    // 还没挂源就先别试：此时 play() 会因无源失败，还会把「待起播」标记白白消费掉
    if (!video || !(video.currentSrc || video.src)) return
    const gen = this.loadGeneration
    this.autoPlayPending = false
    this.autoPlayInFlight = true
    const result = video.play()
    if (result && typeof result.then === 'function') {
      result.then(() => {
        this.autoPlayInFlight = false
        // 若 play() 在换源重置前对旧流提前 resolve，但当前视频仍停在暂停态，则保留待起播标记
        if (this.loadGeneration === gen && this.media === video && video.paused) {
          this.autoPlayPending = true
        }
      }).catch((err: unknown) => {
        this.autoPlayInFlight = false
        const name = (err as { name?: string } | null)?.name
        if (name === 'AbortError' && this.loadGeneration === gen && this.media === video && video.paused) {
          this.autoPlayPending = true
        }
      })
    }
    else {
      this.autoPlayInFlight = false
    }
  }

  private syncAll(): void {
    const video = this.media
    if (!video) return
    const prev = this.store.get()
    const now = Date.now()
    const holdingTime = this.switchingHoldTime > 1
      && now <= this.preserveDurationUntil
      && (video.currentTime || 0) < 1
    const currentTime = holdingTime ? prev.currentTime : (video.currentTime || 0)
    const rawDuration = Number.isFinite(video.duration) ? video.duration : 0
    const duration = rawDuration > 0
      ? rawDuration
      : (now <= this.preserveDurationUntil ? prev.duration : 0)
    this.store.set({
      currentTime,
      duration,
      paused: video.paused,
      volume: video.volume,
      muted: video.muted,
      rate: video.playbackRate || 1,
      videoWidth: video.videoWidth || 0,
      videoHeight: video.videoHeight || 0,
    })
    this.syncBuffered(video)
  }

  /** 缓冲区段回写：内容不变就不写状态（避免无谓重渲染）。 */
  private syncBuffered(video: HTMLVideoElement): void {
    const ranges = computeBufferedRanges(video)
    const sig = ranges.map(r => `${r.start.toFixed(1)}-${r.end.toFixed(1)}`).join(',')
    if (sig === this.lastBufferedSig) return
    this.lastBufferedSig = sig
    this.store.set({ bufferedRanges: ranges })
  }

  /** 同步原生 <video>.audioTracks（浏览器原生多音轨兜底；HLS 音轨由 HlsEngine 回调驱动）。 */
  private syncNativeAudioTracks(): void {
    const tracks = (this.media as any)?.audioTracks
    const list: AudioTrackInfo[] = []
    let selectedId = ''
    if (tracks) {
      for (let i = 0; i < tracks.length; i += 1) {
        const track = tracks[i]
        const id = String(track?.id ?? i)
        list.push({ id, label: track?.label || track?.language || `音轨 ${i + 1}` })
        if (track?.enabled || track?.selected) selectedId = id
      }
    }
    if (!selectedId && list.length) selectedId = list[0].id
    this.store.set({ audioTracks: list, audioTrack: selectedId })
  }

  private destroyHlsEngine(): void {
    if (this.hlsEngine) {
      this.hlsEngine.destroy()
      this.hlsEngine = null
    }
  }

  private applyMediaSource(
    video: HTMLVideoElement,
    rawSrc: string,
    withFragment: string,
    isHls: boolean,
    startAt: number,
  ): void {
    this.destroyHlsEngine()
    if (isHls) {
      // 切到 HLS 前先暂停并重置原生直链，确保旧流 Range 请求与解码器彻底卸载后再挂载 MediaSource
      try {
        video.pause()
        video.removeAttribute('src')
        video.load()
      }
      catch {
        // jsdom 等环境不支持 video.load()
      }
      const engine = new HlsEngine()
      this.hlsEngine = engine
      engine.attach(video, rawSrc, {
        startPosition: startAt > 1 ? Math.floor(startAt) : -1,
        onAudioTracksChange: (audioTracks, audioTrack) => {
          this.store.set({ audioTracks, audioTrack })
        },
      })
      return
    }

    // 切回原生直链：直挂带 #t= 片段的直链 URL
    video.src = withFragment
    try {
      video.load()
    }
    catch {
      // jsdom 等环境不支持 video.load()
    }
    this.syncNativeAudioTracks()
  }

  // ───────────────────────────── 动作 ─────────────────────────────

  /** 选择音频轨道（优先 HLS 音轨，其次原生 HTMLMediaElement.audioTracks）。 */
  selectAudioTrack(id: string): void {
    if (this.hlsEngine?.selectAudioTrack(id)) {
      return
    }
    const tracks = (this.media as any)?.audioTracks
    if (!tracks) return
    for (let i = 0; i < tracks.length; i += 1) {
      const matched = String(tracks[i]?.id ?? i) === id
      if ('enabled' in tracks[i]) tracks[i].enabled = matched
      else if ('selected' in tracks[i]) tracks[i].selected = matched
    }
    this.syncNativeAudioTracks()
  }

  play(): void {
    const video = this.media
    if (!video) return
    video.play().catch(() => {})
  }

  pause(): void {
    this.autoPlayPending = false
    this.media?.pause()
  }

  toggle(): void {
    if (!this.media) return
    if (this.media.paused) this.play()
    else this.pause()
  }

  /**
   * 换源（切集 / 切清晰度）；autoPlay 需等内核就绪后自动起播。
   *
   * startAt：断点续播起点（秒）。原生直链源用它拼 `#t=` 媒体片段，
   * 让 Chrome **第一次 Range 请求就落在断点偏移**，而不是先从 0 顺序灌数据再补一次 seek
   * ——实测大 MKV 后者会让 seek 永远 pending（buffered 早已越过目标点但 seek 不完成），
   * 表现为「黑屏卡死」；`#t=` 下 buffered 直接从断点起，1 秒内 readyState=4。
   * HLS 源不用片段（切片寻址天然按时间，restoreTime 后补 seek 的代价极小）。
   */
  load(src: string, type?: string, autoPlay = false, startAt = 0, options?: LoadSourceOptions): void {
    const el = this.root
    if (!el) return
    this.loadGeneration += 1
    this.sourceReadyForRestore = false
    this.autoPlayPending = autoPlay
    this.autoPlayInFlight = false
    this.currentType = (type || '').toLowerCase()
    this.hasPlayedWithVideo = false
    this.zeroFrameStartAt = 0
    this.zeroFrameStartTime = 0
    this.startupWatchdogDeferred = false
    this.pendingStartAt = startAt > 1 ? startAt : 0
    // 换源即作废上一源的断点补跳观察与卡顿/黑屏看门狗，防旧观察器在新源上乱落动作
    this.clearRestoreWatch()
    this.clearStallWatchdogs()
    this.clearBlackScreenTimer()
    this.recentWaitingTimes = []
    if (options?.preserveProgress) {
      const prev = this.store.get()
      const heldTime = startAt > 0 ? startAt : prev.currentTime
      this.switchingHoldTime = heldTime > 1 ? heldTime : 0
      this.preserveDurationUntil = Date.now() + 5000
      this.store.set({ currentTime: heldTime, bufferedRanges: [] })
    }
    else {
      this.switchingHoldTime = 0
      this.preserveDurationUntil = 0
      this.store.set({ currentTime: 0, duration: 0, bufferedRanges: [] })
    }
    this.lastBufferedSig = ''
    const isHls = type === 'application/x-mpegurl' || /\.m3u8/i.test(src)
    this.currentIsHls = isHls
    this.store.set({ audioTracks: [], audioTrack: '' })

    // 原生直链起播超时看门狗：零进度 4s 极速降级，已有元数据或缓冲推进则延至 8s 观察
    if (!isHls && !this.currentType.startsWith('audio/')) {
      this.scheduleStartupStallWatchdog()
    }

    const withFragment = !isHls && startAt > 1 ? `${src}#t=${Math.floor(startAt)}` : src
    debugLog(`[115m-hist] load: startAt=${Math.floor(startAt)} isHls=${isHls} frag=${withFragment !== src} src=...${src.slice(-40)}`)

    if (this.media) {
      this.pendingLoad = null
      this.applyMediaSource(this.media, src, withFragment, isHls, startAt)
    }
    else {
      this.pendingLoad = { src, withFragment, isHls, startAt }
    }
    if (startAt > 1) {
      // load() 刚切源，新源尚未切换完成：禁止用上一源残留的 readyState 同步消费补跳
      this.restoreTime(startAt, { deferImmediateApply: true })
    }
  }

  private scheduleStartupStallWatchdog(): void {
    this.clearStartupStallTimer()
    if (this.currentIsHls || this.currentType.startsWith('audio/')) return
    if (typeof document !== 'undefined' && document.hidden) {
      this.startupWatchdogDeferred = true
      return
    }
    this.startupStallTimer = setTimeout(() => {
      this.startupStallTimer = null
      if (!this.media || this.currentIsHls) return
      if (typeof document !== 'undefined' && document.hidden) {
        this.startupWatchdogDeferred = true
        return
      }
      if (this.media.readyState >= 2) return
      const hasProgress = this.media.readyState >= 1 || (this.media.buffered?.length ?? 0) > 0
      if (!hasProgress) {
        console.info('[115m-v2] 原生直链起播超时（4s 连首帧未解出）→ 毫秒级极速确诊降级')
        this.clearStallWatchdogs()
        this.notifyMediaError('startup-timeout')
        return
      }
      this.startupStallTimer = setTimeout(() => {
        this.startupStallTimer = null
        if (!this.media || this.currentIsHls) return
        if (typeof document !== 'undefined' && document.hidden) {
          this.startupWatchdogDeferred = true
          return
        }
        if (this.media.readyState < 2) {
          console.info('[115m-v2] 原生直链起播超时（8s 首帧仍未解出）→ 毫秒级极速确诊降级')
          this.clearStallWatchdogs()
          this.notifyMediaError('startup-timeout')
        }
      }, STARTUP_STALL_EXTENDED_MS)
    }, STARTUP_STALL_INITIAL_MS)
  }

  /** 拖拽开始/结束（拖拽期间冻结内核时间回写，避免抖动）。 */
  setDragging(active: boolean): void {
    this.store.set({ dragging: active })
  }

  private clearPlaybackStallTimer(): void {
    if (this.playbackStallTimer) {
      clearTimeout(this.playbackStallTimer)
      this.playbackStallTimer = null
    }
  }

  private clearStartupStallTimer(): void {
    if (this.startupStallTimer) {
      clearTimeout(this.startupStallTimer)
      this.startupStallTimer = null
    }
  }

  private clearBlackScreenTimer(): void {
    if (this.blackScreenTimer) {
      clearTimeout(this.blackScreenTimer)
      this.blackScreenTimer = null
    }
  }

  private clearStallWatchdogs(): void {
    if (this.seekStallTimer) {
      clearTimeout(this.seekStallTimer)
      this.seekStallTimer = null
    }
    this.clearPlaybackStallTimer()
    this.clearStartupStallTimer()
  }

  /**
   * 原生无损直链黑屏与视频轨缺失确诊看门狗：
   * Chromium 原生播放 MKV/MP4 时若包含无法解码的视频编码（如 HEVC、Hi10P、VC-1、MPEG4），
   * 音频可正常播、不报 error、readyState 达标但画面为纯黑（videoWidth === 0）。
   * 一旦达到 loadedmetadata（readyState >= 1）但 350ms 仍无画面尺寸，毫秒级极速确诊降级。
   */
  private checkBlackScreen(): void {
    const video = this.media
    if (this.currentIsHls || !video) return
    if (this.currentType.startsWith('audio/')) return

    // 成功解析出有效画面尺寸，解除黑屏看门狗
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      this.clearBlackScreenTimer()
      if (typeof (video as any).getVideoPlaybackQuality !== 'function' && !video.paused && video.readyState >= 3) {
        this.hasPlayedWithVideo = true
      }
      return
    }

    if (typeof document !== 'undefined' && document.hidden) return

    // 元数据已加载（readyState >= 1）但视频画面宽高仍为 0
    if (video.readyState >= 1 && (video.videoWidth === 0 || video.videoHeight === 0)) {
      if (!this.blackScreenTimer) {
        this.blackScreenTimer = setTimeout(() => {
          this.blackScreenTimer = null
          if (!this.media || this.currentIsHls) return
          if (this.currentType.startsWith('audio/')) return
          if (typeof document !== 'undefined' && document.hidden) return
          if (this.media.videoWidth === 0 || this.media.videoHeight === 0) {
            console.info('[115m-v2] 原生无损直链黑屏（videoWidth=0，视频轨无法解码）→ 毫秒级极速确诊降级')
            this.clearStallWatchdogs()
            this.notifyMediaError('black-screen')
          }
        }, 350)
      }
    }
  }

  /**
   * 检测“有宽高但 0 帧解码”的黑屏（例如 HEVC 10-bit 仅解出容器尺寸但解码器一帧不出）。
   */
  private checkZeroFrameBlackScreen(video: HTMLVideoElement): void {
    if (this.currentIsHls || !video) return
    if (this.currentType.startsWith('audio/')) return
    if (typeof document !== 'undefined' && document.hidden) {
      this.zeroFrameStartAt = 0
      return
    }
    if (video.paused || video.seeking || video.readyState < 2) return
    if (video.videoWidth === 0 || video.videoHeight === 0) return
    const getQuality = (video as any).getVideoPlaybackQuality
    if (typeof getQuality !== 'function') return

    const quality = getQuality.call(video)
    const totalFrames = quality?.totalVideoFrames
    if (typeof totalFrames !== 'number') return

    if (totalFrames > 0) {
      this.hasPlayedWithVideo = true
      this.zeroFrameStartAt = 0
      return
    }

    const now = Date.now()
    if (!this.zeroFrameStartAt) {
      this.zeroFrameStartAt = now
      this.zeroFrameStartTime = video.currentTime || 0
      return
    }

    if (now - this.zeroFrameStartAt >= 1500 && (video.currentTime || 0) - this.zeroFrameStartTime >= 1.0) {
      console.info('[115m-v2] 原生无损直链黑屏（有宽高但 0 帧解码）→ 极速确诊降级')
      this.zeroFrameStartAt = 0
      this.clearStallWatchdogs()
      this.notifyMediaError('zero-frames')
    }
  }

  seekTo(time: number): void {
    const video = this.media
    if (!video || !Number.isFinite(video.duration)) return
    this.pendingStartAt = 0
    this.switchingHoldTime = 0
    // 用户主动跳转即解除起播断点看门狗，避免主动拖回片头被拉回旧断点
    this.clearRestoreWatch()
    const clamped = Math.max(0, Math.min(time, video.duration))
    video.currentTime = clamped
    this.store.set({ currentTime: clamped })

    this.clearStallWatchdogs()
    // 原生直链大文件 Seek 卡死看门狗（Chromium MultiBuffer 交叉寻轨死锁救援）：
    // 若 1.5s 内仍处于 seeking 且未拿到起播数据（readyState <= 1），表明已陷入多轨请求竞争死锁，极速确诊
    if (!this.currentIsHls && clamped > 0) {
      this.seekStallTimer = setTimeout(() => {
        this.seekStallTimer = null
        if (this.media && this.media.seeking && this.media.readyState <= 1) {
          console.info('[115m-v2] 原生直链 Seek 卡死（1.5s 连元数据首帧未解出）→ 极速确诊降级')
          this.clearStallWatchdogs()
          this.notifyMediaError('seek-stall')
          return
        }
        // 2.5s 终极兜底
        this.seekStallTimer = setTimeout(() => {
          this.seekStallTimer = null
          if (this.media && this.media.seeking && this.media.readyState <= 2) {
            console.info('[115m-v2] 原生直链 Seek 超时（2.5s 仍未完成寻轨）→ 确诊降级')
            this.clearStallWatchdogs()
            this.notifyMediaError('seek-stall')
          }
        }, 1000)
      }, 1500)
    }
  }

  /** 设置或校准视频总时长（秒），同时同步给状态层 */
  setDuration(sec: number): void {
    if (!sec || sec <= 0) return
    this.store.set({ duration: sec })
  }

  seekByRatio(ratio: number): void {
    const duration = this.store.get().duration
    if (!duration) return
    this.seekTo(ratio * duration)
  }

  /** 以当前时间为基础步进（键盘左右键用）。 */
  seekBy(delta: number): void {
    this.seekTo(this.store.get().currentTime + delta)
  }

  /** 断点续播：内核就绪后跳到指定时间（未就绪则等元数据）。 */
  /** 播放源报错（内核明确播不了）时的回调，供上层降级（无损 → 115 HLS）。 */
  onMediaError(handler: (reason: MediaErrorReason) => void): () => void {
    this.mediaErrorHandlers.add(handler)
    return () => this.mediaErrorHandlers.delete(handler)
  }

  /** 通知「播放源报错」的订阅者（去抖：同一报错只通知一次）。 */
  private notifyMediaError(reason: MediaErrorReason = 'media-error'): void {
    const now = Date.now()
    if (now - this.lastMediaErrorAt < 1500) return
    this.lastMediaErrorAt = now
    this.mediaErrorHandlers.forEach(fn => fn(reason))
  }

  restoreTime(time: number, options?: { deferImmediateApply?: boolean }): void {
    if (time <= 0) return
    const video = this.media
    if (!video) {
      // Vidstack 在 el.src 赋值后才异步创建 <video>：暂存目标，待 bind(video) 时立刻补挂
      this.pendingRestoreTime = time
      this.restoreTarget = time > 5 ? time : 0
      return
    }
    this.clearRestoreWatch()
    this.restoreTarget = time > 5 ? time : 0
    let settled = false
    let reSeeks = 0
    // 初次补跳：必须等到首帧数据到达（readyState >= HAVE_CURRENT_DATA=2）后才执行。
    // 原因：大文件原生直链已拼 #t= 片段，若在 loadedmetadata/durationchange（readyState=1）
    // 抢跑手写 video.currentTime，会直接打断 Chrome 原生 #t= 的首次 Range 请求并触发
    // Chromium MultiBuffer 死锁（进度停在目标点但黑屏、4s 起播超时）。
    const apply = () => {
      if (settled) return
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return
      if (!Number.isFinite(video.duration) || video.duration <= 0) return
      settled = true
      // 断点已在片尾区间（含 115 未标记已看完的历史记录）时从头播放，避免刚起播就结束
      if (isCompletedPlayback(time, video.duration)) {
        this.clearRestoreWatch()
        return
      }
      const target = Math.min(time, Math.max(0, video.duration - 1))
      // 已在目标位置（如 load() 已用 #t= 片段预置断点）就不重复 seek，避免打断起播
      if (Math.abs(video.currentTime - target) < 1) return
      video.currentTime = target
      this.store.set({ currentTime: video.currentTime })
    }
    // 坍塌救援：只在首帧就绪后认「无 reload 位置坍塌」（断点 >5s 而位置 <1s），
    // 用户主动 seekTo 会直接 clearRestoreWatch() 解除；限 2 次，15s 窗口后解除
    const collapseCheck = () => {
      if (reSeeks >= 2 || this.restoreTarget <= 5) return
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return
      if (!Number.isFinite(video.duration) || video.duration <= 0) return
      if (isCompletedPlayback(this.restoreTarget, video.duration)) {
        this.clearRestoreWatch()
        return
      }
      if (video.currentTime < 1) {
        reSeeks++
        const target = Math.min(this.restoreTarget, Math.max(0, video.duration - 1))
        video.currentTime = target
        this.store.set({ currentTime: video.currentTime })
      }
    }
    const watch = () => {
      apply()
      collapseCheck()
    }
    if (
      !options?.deferImmediateApply
      && this.sourceReadyForRestore
      && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    ) {
      apply()
    }
    video.addEventListener('loadeddata', watch)
    video.addEventListener('canplay', watch)
    video.addEventListener('durationchange', watch)
    video.addEventListener('timeupdate', collapseCheck)
    this.restoreWatchCleanup = () => {
      video.removeEventListener('loadeddata', watch)
      video.removeEventListener('canplay', watch)
      video.removeEventListener('durationchange', watch)
      video.removeEventListener('timeupdate', collapseCheck)
      if (this.restoreWatchTimer) {
        clearTimeout(this.restoreWatchTimer)
        this.restoreWatchTimer = null
      }
    }
    this.restoreWatchTimer = setTimeout(() => this.clearRestoreWatch(), 15000)
  }

  /** 清除断点补跳观察（换源/用户主动 seek/销毁时调用，防旧观察器污染新源）。 */
  private clearRestoreWatch(): void {
    this.restoreWatchCleanup?.()
    this.restoreWatchCleanup = null
    this.restoreTarget = 0
    this.pendingRestoreTime = 0
  }

  setVolume(value: number): void {
    const v = Math.max(0, Math.min(1, value))
    const video = this.media
    if (!video) {
      const nextMuted = v === 0 ? true : (v > 0 && this.store.get().muted ? false : this.store.get().muted)
      this.store.set({ volume: v, muted: nextMuted })
      saveVolumePreference({ volume: v, muted: nextMuted })
      return
    }
    video.volume = v
    if (v > 0 && video.muted) video.muted = false
    if (v === 0) video.muted = true
    this.appliedVolume = { volume: video.volume, muted: video.muted }
  }

  toggleMute(): void {
    const video = this.media
    if (!video) {
      const currentMuted = this.store.get().muted
      const nextMuted = !currentMuted
      let nextVol = this.store.get().volume
      if (!nextMuted && nextVol === 0) {
        nextVol = 0.2
      }
      this.store.set({ muted: nextMuted, volume: nextVol })
      saveVolumePreference({ volume: nextVol, muted: nextMuted })
      return
    }
    if (video.muted) {
      video.muted = false
      if (video.volume === 0) {
        video.volume = 0.2
      }
    }
    else {
      video.muted = true
    }
    this.appliedVolume = { volume: video.volume, muted: video.muted }
  }

  /** 以当前音量为基础增减（键盘音量键用）。 */
  adjustVolume(delta: number): void {
    const currentVol = this.media ? this.media.volume : this.store.get().volume
    this.setVolume(currentVol + delta)
  }

  /** 顺时针 90° 循环旋转画面，并按视口自适应缩放。 */
  rotate(): void {
    this.rotation = (this.rotation + 90) % 360
    this.applyRotation()
  }

  private applyRotation(): void {
    const video = this.media
    if (!video) return
    const deg = this.rotation
    if (deg === 0) {
      video.style.transform = ''
      video.style.transformOrigin = ''
      return
    }
    const pane = video.parentElement
    const w = pane?.clientWidth || video.clientWidth || 0
    const h = pane?.clientHeight || video.clientHeight || 0
    const scale = deg % 180 === 90 && w && h ? Math.min(w / h, h / w) : 1
    video.style.transformOrigin = 'center center'
    video.style.transform = `rotate(${deg}deg) scale(${scale})`
  }

  setRate(rate: number): void {
    const video = this.media
    if (!video) return
    video.playbackRate = rate
    this.store.set({ rate })
  }

  getVideoElement(): HTMLVideoElement | null {
    return this.media
  }

  destroy(): void {
    this.clearRestoreWatch()
    this.clearStallWatchdogs()
    this.clearBlackScreenTimer()
    this.destroyHlsEngine()
    this.pendingLoad = null
    this.visibilityCleanup?.()
    this.visibilityCleanup = null
    this.observer?.disconnect()
    this.observer = null
    this.detachFns.forEach((fn) => fn())
    this.detachFns = []
    this.rootListeners.forEach((fn) => fn())
    this.rootListeners = []
    if (this.media) {
      try {
        this.media.pause()
        this.media.removeAttribute('src')
        this.media.load()
      }
      catch {
        // 忽略卸载或 jsdom 异常
      }
    }
    this.media = null
    this.store.destroy()
  }
}

/**
 * 采集真实缓冲区段（秒）：过滤零长度噪声段、合并近邻段、裁到 [0, duration]。
 * 关键：**不做**「只取最后一段末尾」的简化 —— 那会把空洞画成已缓冲，正是灰条骗人的根源。
 */
function computeBufferedRanges(video: HTMLVideoElement): BufferedRange[] {
  const n = video.buffered.length
  if (!n) return []
  const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
  const out: BufferedRange[] = []
  for (let i = 0; i < n; i += 1) {
    const start = video.buffered.start(i)
    let end = video.buffered.end(i)
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    if (duration) end = Math.min(end, duration)
    if (end - start < 0.1) continue // 零长度/噪声段（MSE 追加瞬间会产生）
    const last = out[out.length - 1]
    if (last && start - last.end < 0.5) last.end = Math.max(last.end, end) // 近邻合并
    else out.push({ start: Math.max(0, start), end })
  }
  return out
}

/** 获取包含当前时间点附近的缓冲右边缘（秒），用于判断网络是否真有数据灌入 */
function getCurrentBufferedEnd(video: HTMLVideoElement): number {
  const time = video.currentTime || 0
  const n = video.buffered.length
  for (let i = 0; i < n; i += 1) {
    const s = video.buffered.start(i)
    const e = video.buffered.end(i)
    if (s <= time + 0.5 && e >= time - 0.5) {
      return e
    }
  }
  return time
}