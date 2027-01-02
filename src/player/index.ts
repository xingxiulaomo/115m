import './runtime/runtime-shim-install'
import { mountCleanView } from './ui/clean-view'
import { PlayerCore } from './controller/player-core'
import { PlaybackSession } from './controller/session'
import { bindKeyboard } from './adapters/keyboard'
import { exitPlayer } from './services/exit'
import { debugLog } from './services/debug'
import { loadVolumePreference } from './services/history'
import { hydratePreferences } from '../shared/preferences'
import type { NavigateToVideoOptions } from './services/player-query'
import type { OverlayPathItem, OverlayTagItem, PlayerTagContext } from './types/overlay-types'
import type { MoveTargetPicker } from './types/move-picker'

/**
 * 宿主注入项（**全部可选，不传 = 旧版整页行为逐字节不变**）。
 *
 * 每个宿主的差异只允许从这里进入，底座内部不做任何页面嗅探：
 * - 旧版：`video-page-main.content.ts` 不传任何参数；
 * - 新版：`content/modern/player/` 传 pickCode / 覆盖层容器 / 退出与切集策略。
 */
export interface IgnitePlayerOptions {
  pickCode?: string
  cid?: string
  title?: string
  fileSize?: string
  isFavorite?: boolean
  /** 播放器挂载点；旧版默认取 #media-player-container */
  container?: HTMLElement
  /**
   * 是否在点火前从扩展存储恢复偏好（新版 MAIN world 经 bridge）。
   * 不传 = 旧版整页行为不变，只使用同源 localStorage 缓存。
   */
  hydratePreferences?: boolean
  /** 关闭播放器（旧版默认关标签页 / 回目录） */
  onExit?: (cid: string) => void | Promise<void>
  /** 切集时如何写回 URL（旧版默认保留 pathname，只改 query） */
  buildUrl?: (pickCode: string, options: NavigateToVideoOptions) => string
  /** 面包屑点击时打开目录的 URL（不传 = 旧版网盘目录链接） */
  buildListUrl?: (cid: string) => string
  /** 初始面包屑（旧版默认从 URL 的 path 参数读） */
  initialPath?: OverlayPathItem[]
  /** 选集封面来源：不传 = 本地抽帧（旧版现状）；新版传 'official' 用官方云端封面 */
  playlistCoverMode?: 'frame' | 'official'
  /** 点火成功（参数是最终解析出的目录 cid，可能来自接口反查） */
  onReady?: (info: { cid: string }) => void
  /** 点火失败（宿主据此决定是否恢复官方播放器） */
  onError?: (error: unknown) => void
  /**
   * 「移动」时如何选目标目录：不传 = 自建 MoveDialog（旧版现状）；
   * 新版注入原生文件选择器，实现不可用时会自动回落。
   */
  moveTargetPicker?: MoveTargetPicker
  /**
   * 「标签」入口：不传 = 按钮不渲染（旧版现状）。
   * 新版宿主传入后由宿主自己调 115 标签接口，底座只把当前文件上下文递过去；
   * 宿主保存成功后返回最新标签数组，底座据此更新播放列表缓存。
   */
  onTag?: (context: PlayerTagContext) => Promise<OverlayTagItem[] | null | void> | OverlayTagItem[] | null | void
}

/** 构建特征标签：页面运行时探测 content script 是否为新版（用于注入缓存判断） */
;(window as any).__115m_build_tag = '115m-2.2'

// 清理历史排障可能残留的调试标志与浮层
try {
  localStorage.removeItem('115m-player-debug')
  const legacyDebugEl = document.getElementById('m115-debug-log')
  if (legacyDebugEl) legacyDebugEl.remove()
} catch {
  // 存储不可用时忽略
}

export async function ignitePlayer(options: IgnitePlayerOptions = {}): Promise<(() => void) | void> {
  const params = new URLSearchParams(window.location.search)
  const pickCode = options.pickCode || params.get('pickCode') || params.get('pick_code') || ''

  if (!pickCode) {
    console.warn('[115m-v2] 未找到有效的 pickCode')
    return
  }

  if (options.hydratePreferences) {
    // 新版播放器运行在 MAIN world，先经 bridge 把扩展存储里的偏好回填到同源 localStorage
    await hydratePreferences()
  }

  const container = options.container
    || document.getElementById('media-player-container')
    || document.getElementById('artplayer-app')
    || document.body
  container.innerHTML = ''

  const loadingText = document.getElementById('loading-text')
  if (loadingText) loadingText.textContent = '正在获取视频播放源与鉴权凭证...'

  let disposePlayer: (() => void) | null = null

  try {
    if (loadingText) loadingText.textContent = '正在获取视频播放源与鉴权凭证...'

    // 构造原生 HTML5 <video> 宿主（同步就绪，无 Web Component 异步挂载竞态）
    const volPref = loadVolumePreference()
    const player = document.createElement('div')
    player.className = 'm115-v2-media-host'
    const video = document.createElement('video')
    video.setAttribute('playsinline', '')
    // 不设 autoplay 属性：统一由 PlayerCore.load(..., autoPlay) 与 tryAutoPlay() 控制起播，
    // 避免 HEVC/Hi10P 黑屏确诊前抢跑播放声音，或 autoPlay=false 时被浏览器强制起播。
    // 不要设置 crossorigin：一旦 <video> 以 CORS 模式请求，115 直链 CDN
    // （cdnfhnfile.115cdn.net 等 AliyunOSS 源）不返回 Access-Control-Allow-Origin，
    // 媒体加载直接 net::ERR_FAILED，表现为「无损/原画全黑、code 4 播不了」。
    // 对照实测：移除 crossorigin 后同一 MKV 直链立刻 readyState=4 正常播放。
    // HLS 侧不受影响 —— hls.js 走 XHR + xhrSetup 里的 withCredentials，与媒体标签的 CORS 无关。
    video.volume = volPref.volume
    if (volPref.muted) {
      video.muted = true
      video.setAttribute('muted', '')
    }
    player.appendChild(video)

    // 能力层：挂载原生播放内核，向内回写状态，向 UI 暴露标准动作
    const core = new PlayerCore()
    core.attach(player)

    // 会话控制器：播放列表加载、切集、上一下一集、播完连播
    const titleParam = params.get('title')
    const fileSizeParam = params.get('fileSize')
    const session = new PlaybackSession(core, {
      pickCode,
      cid: options.cid ?? (params.get('cid') || ''),
      title: options.title ?? (titleParam ? decodeURIComponent(titleParam) : ''),
      fileSize: options.fileSize ?? (fileSizeParam || ''),
      isFavorite: options.isFavorite ?? (params.get('marked') === '1'),
      buildUrl: options.buildUrl,
      exit: options.onExit,
      initialPath: options.initialPath,
      moveTargetPicker: options.moveTargetPicker,
    })

    // 专业现代影院视口装配，每一个元素像素级对齐，原生 <video> + hls.js 纯净驱动
    const view = mountCleanView({
      container,
      playerEl: player,
      core,
      content: session.content,
      subtitles: session.subtitles,
      onBack: () => {
        const currentCid = session.content.get().cid || options.cid || params.get('cid') || ''
        // 关闭前先同步最终进度到云端（关键点），再退出
        void session.flushBeforeClose().then(() => {
          if (options.onExit) {
            void options.onExit(currentCid)
            return
          }
          void exitPlayer({ cid: currentCid })
        })
      },
      onBreadcrumbClick: (item) => {
        const url = options.buildListUrl
          ? options.buildListUrl(item.cid)
          : `https://115.com/?cid=${encodeURIComponent(item.cid)}&offset=0&tab=&mode=wangpan`
        window.open(url, '_blank', 'noopener')
      },
      onMove: () => void session.moveEpisode(session.content.get().pickCode),
      onTag: options.onTag
        ? async () => {
            const state = session.content.get()
            const entry = state.playlist.find(item => item.pickCode === state.pickCode)
            const saved = await options.onTag?.({
              fileId: entry?.fileId || '',
              name: entry?.name || state.title || '',
              labels: entry?.labels ?? [],
            })
            // 宿主保存成功：把最新标签写回播放列表，下次打开弹窗不用重新拉列表页数据
            if (Array.isArray(saved) && entry) {
              session.content.set({
                playlist: state.playlist.map(item => item === entry ? { ...item, labels: saved } : item),
              })
            }
          }
        : undefined,
      onDownload: () => void session.download(),
      onDelete: () => void session.removeCurrent(),
      onToggleFavorite: (marked) => void session.toggleFavorite(marked),
      onPrev: () => session.prev(true),
      onNext: () => session.next(true),
      onRotate: () => core.rotate(),
      onSelectEpisode: (code) => session.switchTo(code, { autoPlay: true, keepPlaylistOpen: true }),
      onMoveEpisode: (code) => void session.moveEpisode(code),
      onDeleteEpisode: (code) => void session.deleteEpisode(code),
      onSelectQuality: (label) => void session.setQuality(label, true),
      onSelectAudioTrack: (id) => core.selectAudioTrack(id),
      onSelectSubtitle: (sid) => void session.setSubtitle(sid),
      onSelectMode: (mode) => session.setMode(mode as 'sequence' | 'loop-one' | 'loop-all'),
      playlistCoverMode: options.playlistCoverMode,
      onVisiblePlaylistItems: pickCodes => session.hydratePlaylistProgress(pickCodes),
      requestPreview: (time, duration, onUpdate) => session.getCoverAt(time, duration, onUpdate),
      cancelPreview: () => session.cancelCoverPreview(),
    })

    // 全局快捷键：空格播放暂停 / 左右步进 / 0-9跳百分比 / 上下音量 / M 静音 / F 全屏 / [ ] 切集 / R 旋转
    const unbindKeyboard = bindKeyboard({
      togglePlay: () => core.toggle(),
      seekBy: (delta) => core.seekBy(delta),
      seekToRatio: (ratio) => core.seekByRatio(ratio),
      volumeBy: (delta) => core.adjustVolume(delta),
      toggleMute: () => core.toggleMute(),
      toggleFullscreen: () => {
        if (!document.fullscreenElement) {
          view.viewport.requestFullscreen().catch(() => {})
        }
        else {
          document.exitFullscreen().catch(() => {})
        }
      },
      prev: () => session.prev(true),
      next: () => session.next(true),
      rotate: () => core.rotate(),
    })

    let disposed = false
    disposePlayer = () => {
      if (disposed) return
      disposed = true
      unbindKeyboard()
      view.destroy()
      session.destroy()
      core.destroy()
      try {
        video.pause()
        player.remove()
      }
      catch {
        // 忽略卸载异常
      }
    }

    // 会话启动：解析播放源（含清晰度全集）→ 装载首播源 → 加载播放列表
    const initial = await session.start()

    // 移除 loading
    const loading = document.getElementById('loading')
    if (loading) loading.style.display = 'none'

    debugLog('[115m-v2] 原生 HTML5 Video + hls.js 直驱挂载成功:', initial)
    options.onReady?.({ cid: session.content.get().cid })
    return disposePlayer
  }
  catch (error: any) {
    disposePlayer?.()
    console.error('[115m-v2] 点火失败:', error)

    const loadingText = document.getElementById('loading-text')
    if (loadingText) loadingText.textContent = `加载失败: ${error?.message || '无法解析视频源'}`
    options.onError?.(error)
  }
}
