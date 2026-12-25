/**
 * 115m 2.0 · 播放会话控制器（Layer 2）
 * 编排「首播解析 / 加载播放列表 / 切集 / 切清晰度 / 上一下一集 / 播完连播」。
 * 依赖：PlayerCore（能力层）+ 播放列表适配层 + 播放源构建；不涉及任何 DOM。
 */

import { PlayerCore, type MediaErrorReason } from './player-core'
import { SubtitleController } from './subtitles'
import { HistoryController } from './history'
import { createContentStore, type PlaybackMode } from '../state/content-state'
import { applyPlaylistProgressMap, fetchPlaylistProgressMap, loadBreadcrumb, loadBreadcrumbByCid, loadPlaylist } from '../adapters/playlist'
import { downloadVideo, loadFavorite, loadVideoMeta, removeVideo, setFavorite } from '../adapters/files'
import { loadSubtitleCues, loadSubtitleList } from '../adapters/subtitles'
import { cancelPendingPreview, loadCoverWithPreview, releaseCoverSession, warmUpCoverSession } from '../adapters/thumbnail'
import {
  prepareQualitySource,
  resolvePlaybackSources,
  revokeMasterHlsBlobUrl,
  type PreparedPlaybackSource,
  type ResolvedPlaybackSources,
} from '../stream/stream-builder'
import { getPlaylistPosition, getDeleteFallback } from '../stream/playlist-navigation'
import { isCompletedPlayback, saveQualityPreference, type PlayHistoryMap } from '../services/history'
import { MoveDialog } from '../ui/move-dialog'
import { showToast } from '../../shared/ui/toast'
import { buildNavigateToVideoUrl, readPathFromLocation, type NavigateToVideoOptions } from '../services/player-query'
import { exitPlayer } from '../services/exit'
import { debugLog } from '../services/debug'
import { savePlaybackMode } from '../services/playback-mode'
import type { OverlayPathItem } from '../types/overlay-types'
import type { MoveTargetPicker } from '../types/move-picker'
import type { QualityOption } from '../types/types'
import type { SubtitleItem } from '../services/subtitles'

export interface SessionParams {
  pickCode: string
  cid: string
  title: string
  fileSize: string
  isFavorite: boolean
  /** 宿主注入：切集时写回 URL；不传 = 旧版播放器页行为（pathname 不变，只改 query） */
  buildUrl?: (pickCode: string, options: NavigateToVideoOptions) => string
  /** 宿主注入：退出播放器；不传 = 关标签页 / 回目录 */
  exit?: (cid: string) => void | Promise<void>
  /** 宿主注入：初始面包屑；不传 = 从 URL 的 path 参数读 */
  initialPath?: OverlayPathItem[]
  /** 宿主注入：选移动目标的方式；不传 = 自建 MoveDialog */
  moveTargetPicker?: MoveTargetPicker
}

export interface SwitchOptions {
  autoPlay?: boolean
  keepPlaylistOpen?: boolean
}

export class PlaybackSession {
  readonly content = createContentStore()
  readonly subtitles = new SubtitleController()
  readonly history: HistoryController

  private qualityOptions: QualityOption[] = []
  private subtitleItems: SubtitleItem[] = []
  private currentMasterText?: string
  private activeBlobUrl: string | null = null
  private pendingM3u8Promise: Promise<void> | null = null
  private m3u8Epoch = 0
  private switching = false
  private destroyed = false
  private lifecycleCleanups: Array<() => void> = []
  private hydratedProgressPickCodes = new Set<string>()
  private inFlightProgressPickCodes = new Set<string>()
  /** 当前正在播放的视频被移走时，记录其原在列表中的上下集指针，保证后续切集/自动连播不断链 */
  private detachedNavigation: { nextPickCode?: string, prevPickCode?: string } | null = null

  constructor(
    private readonly core: PlayerCore,
    private readonly params: SessionParams,
  ) {
    this.history = new HistoryController(core, () => ({
      pickCode: this.content.get().pickCode,
      fileName: this.content.get().title,
    }))
  }

  /** 首播：解析源 → 装载首播源 → 加载播放列表。返回首播源供状态提示使用。 */
  async start(): Promise<PreparedPlaybackSource> {
    this.content.set({
      pickCode: this.params.pickCode,
      cid: this.params.cid,
      title: this.params.title,
      fileSize: this.params.fileSize,
      isFavorite: this.params.isFavorite,
      // URL 若带 path 参数，先立即渲染面包屑，后续由接口精修
      path: this.params.initialPath ?? readPathFromLocation(window.location.search),
    })
    this.lifecycleCleanups.push(
      this.core.onEnded(() => this.autoAdvance()),
      // 无损直链播不了（内核报错/黑屏/卡顿）→ 自动降 115 HLS
      this.core.onMediaError((reason) => this.fallBackToHls(reason)),
    )

    const [resolved, resumeSec] = await Promise.all([
      resolvePlaybackSources(this.params.pickCode),
      this.history.resolveResumeTime(this.params.pickCode),
    ])
    if (this.destroyed) return resolved.initial
    this.applySources(resolved, this.params.pickCode)
    if (resolved.previewM3u8Url) {
      warmUpCoverSession(this.params.pickCode, resolved.previewM3u8Url)
    }
    // 断点经 #t= 片段随源一起加载：首次 Range 请求直接落在断点偏移（详见 PlayerCore.load 注释）
    this.core.load(resolved.initial.src, resolved.initial.type, true, resumeSec)
    this.trackBlobUrl(resolved.initial)

    // 视频元信息（仅用于元数据就绪前补时长 + 初始收藏状态）单次后台并行拉取，避免重复请求 /files/video
    const initialPickCode = this.params.pickCode
    void loadVideoMeta(initialPickCode).then((meta) => {
      if (this.destroyed || this.content.get().pickCode !== initialPickCode || !meta) return
      const durationSec = meta.duration || 0
      if (durationSec > 0 && !this.core.store.get().duration) {
        this.core.setDuration(durationSec)
      }
      this.content.set({ isFavorite: meta.isMark })
    }).catch(() => {})

    // 新版 URL 不带目录 cid，交由后台按 pickCode 反查 parent_id；旧版 cid 恒非空，行为不变
    void this.loadList()
    void this.loadSubtitles(this.params.pickCode)

    this.history.start()
    void this.history.restore(this.params.pickCode)
    // 页面隐藏 / 关闭时立即落库，避免最后一段进度丢失。
    // visibilitychange 比 pagehide 更早且此时页面仍在，bridge 链路可靠；pagehide 作为兜底。
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') void this.history.flush()
    }
    const onPageHide = () => {
      void this.history.flush()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', onPageHide)
    this.lifecycleCleanups.push(
      () => document.removeEventListener('visibilitychange', onVisibilityChange),
      () => window.removeEventListener('pagehide', onPageHide),
    )

    return resolved.initial
  }

  /** 销毁会话：解绑全局生命周期监听、停历史心跳、释放抽帧会话与主清单 Blob URL。 */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.m3u8Epoch += 1
    this.subtitleEpoch += 1
    this.pendingM3u8Promise = null
    this.history.stop()
    this.lifecycleCleanups.forEach(fn => fn())
    this.lifecycleCleanups = []
    if (this.activeBlobUrl) {
      revokeMasterHlsBlobUrl(this.activeBlobUrl)
      this.activeBlobUrl = null
    }
    releaseCoverSession()
    this.hydratedProgressPickCodes.clear()
    this.inFlightProgressPickCodes.clear()
    this.subtitles.clear()
    this.content.destroy()
  }

  /** 播放列表抽屉可视区按需懒水合观看进度（去重 + 单批封顶 25 条，不覆盖本地已刷新集）。 */
  hydratePlaylistProgress(pickCodes: string[]): void {
    if (this.destroyed || pickCodes.length === 0) return

    const batch: string[] = []
    const seen = new Set<string>()
    for (const pickCode of pickCodes) {
      if (!pickCode || seen.has(pickCode)) continue
      seen.add(pickCode)
      if (this.hydratedProgressPickCodes.has(pickCode) || this.inFlightProgressPickCodes.has(pickCode)) {
        continue
      }
      batch.push(pickCode)
      if (batch.length >= 25) break
    }
    if (batch.length === 0) return

    for (const pc of batch) this.inFlightProgressPickCodes.add(pc)
    void fetchPlaylistProgressMap(batch)
      .then((historyMap) => {
        if (this.destroyed || !historyMap) return
        const effectiveMap: PlayHistoryMap = {}
        for (const pc of batch) {
          // 请求在途期间若已被 syncPlaylistProgress 本地写回，则跳过云端旧快照
          if (this.hydratedProgressPickCodes.has(pc)) continue
          this.hydratedProgressPickCodes.add(pc)
          if (historyMap[pc]) effectiveMap[pc] = historyMap[pc]
        }
        const { items, changed } = applyPlaylistProgressMap(this.content.get().playlist, effectiveMap)
        if (changed) {
          this.content.set({ playlist: items })
        }
      })
      .catch(() => {})
      .finally(() => {
        for (const pc of batch) this.inFlightProgressPickCodes.delete(pc)
      })
  }

  /** 切换字幕；sid 为空串表示关闭字幕（带 epoch 防慢加载并发串台）。 */
  async setSubtitle(sid: string): Promise<void> {
    if (sid === this.content.get().subtitle) return
    const epoch = ++this.subtitleEpoch
    const expectedPickCode = this.content.get().pickCode
    if (!sid) {
      this.subtitles.clear()
      this.content.set({ subtitle: '' })
      return
    }
    const item = this.subtitleItems.find(entry => entry.sid === sid)
    if (!item) return
    try {
      const cues = await loadSubtitleCues(item)
      if (this.destroyed || epoch !== this.subtitleEpoch || this.content.get().pickCode !== expectedPickCode) {
        return
      }
      this.subtitles.setCues(cues)
      this.content.set({ subtitle: sid })
    }
    catch (error) {
      console.warn('[115m-v2] 字幕加载失败', error)
    }
  }

  private subtitleEpoch = 0
  private fallbackToHlsDone = false
  private isSwitchingQuality = false

  private trackBlobUrl(source: PreparedPlaybackSource): void {
    const prev = this.activeBlobUrl
    this.activeBlobUrl = source.isBlob ? source.src : null
    if (prev && prev !== this.activeBlobUrl) {
      revokeMasterHlsBlobUrl(prev)
    }
  }

  private fallBackToHls(reason: MediaErrorReason = 'media-error'): void {
    if (this.fallbackToHlsDone || this.isSwitchingQuality) return
    const currentQuality = this.content.get().quality
    if (currentQuality && currentQuality !== '无损') return

    const option = this.qualityOptions.find(entry => entry.label === '115原画')
      || this.qualityOptions.find(entry => entry.label !== '无损')
    if (!option && this.pendingM3u8Promise) {
      // 无损快路径起播后后台 HLS 仍在拉取中：等它落定后再决定降级，避免误报「暂无可用转码」
      const epoch = this.m3u8Epoch
      const pending = this.pendingM3u8Promise
      void pending.then(() => {
        if (this.destroyed || this.m3u8Epoch !== epoch) return
        this.fallBackToHls(reason)
      })
      return
    }
    if (!option) {
      this.fallbackToHlsDone = true
      console.warn('[115m-v2] 无损直链播不了，但没有可用的 HLS 备选')
      if (typeof document !== 'undefined') {
        try {
          const isDecodeFail = reason === 'black-screen' || reason === 'zero-frames' || reason === 'media-error'
          showToast(
            document,
            isDecodeFail ? '无损画质浏览器暂不支持解码，且云端转码尚未就绪' : '无损直链加载异常，当前暂无可用转码画质',
            { topOffset: 80, duration: isDecodeFail ? 4000 : 3500 },
          )
        }
        catch {
          // 忽略测试或非 DOM 环境
        }
      }
      return
    }
    this.fallbackToHlsDone = true
    const at = typeof this.core.getEffectiveTime === 'function'
      ? this.core.getEffectiveTime()
      : (this.core.store.get()?.currentTime || this.core.rawMedia?.currentTime || 0)
    // 永久性解码/源错误记住降级偏好，偶发网络卡顿/起播超时仅本次会话降级
    const remember = reason === 'black-screen'
      || reason === 'zero-frames'
      || reason === 'media-error'
    console.info(`[115m-v2] 原生直链异常（${reason}）→ 自动无感降级 ${option.label}${at > 1 ? `（无缝对齐 ${at.toFixed(0)}s）` : ''}${remember ? ' [记忆]' : ''}`)
    if (typeof document !== 'undefined') {
      try {
        const toastMsg = reason === 'black-screen' || reason === 'zero-frames'
          ? `无损编码暂不支持，已自动切换为 ${option.label}`
          : reason === 'media-error'
            ? `无损直链异常，已自动切换为 ${option.label}`
            : `无损加载较慢，已自动切换为 ${option.label}`
        showToast(document, toastMsg, { topOffset: 80, duration: 2500 })
      }
      catch {
        // 忽略测试或非 DOM 环境
      }
    }
    void this.setQuality(option.label, remember, at)
  }

  /** 切换清晰度；remember 传 true 时持久化；startAt 用于降级或手动切画质时无缝对齐时间。 */
  async setQuality(label: string, remember = false, startAt?: number): Promise<void> {
    if (this.isSwitchingQuality) return
    if (!label || label === this.content.get().quality) return
    const option = this.qualityOptions.find(entry => entry.label === label)
    if (!option) return
    const targetStartAt = startAt !== undefined
      ? startAt
      : (typeof this.core.getEffectiveTime === 'function'
          ? this.core.getEffectiveTime()
          : (this.core.store.get()?.currentTime || this.core.rawMedia?.currentTime || 0))
    this.isSwitchingQuality = true
    // 切往 HLS 时锁住防打转；手动切回「无损」允许再次兜底降级
    this.fallbackToHlsDone = label !== '无损'
    try {
      const source = await prepareQualitySource(option, this.content.get().pickCode, this.currentMasterText)
      this.core.load(source.src, source.type, true, targetStartAt, { preserveProgress: true })
      this.trackBlobUrl(source)
      this.content.set({ quality: label })
      if (remember) {
        saveQualityPreference(this.content.get().pickCode, label, option.quality)
      }
    }
    catch (error) {
      console.warn('[115m-v2] 切换清晰度失败', error)
    }
    finally {
      this.isSwitchingQuality = false
    }
  }

  /** 收藏 / 取消收藏当前视频。 */
  async toggleFavorite(marked: boolean): Promise<void> {
    const content = this.content.get()
    const item = content.playlist.find(entry => entry.pickCode === content.pickCode)
    const result = await setFavorite(item?.fileId || '', marked)
    this.content.set({ isFavorite: result })
    const params = new URLSearchParams(window.location.search)
    params.set('marked', result ? '1' : '0')
    window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`)
  }

  /** 下载原画。 */
  async download(): Promise<void> {
    try {
      await downloadVideo(this.content.get().pickCode)
    }
    catch (error) {
      console.warn('[115m-v2] 下载失败', error)
    }
  }

  /** 移动指定剧集到其它目录。若移动的是当前正在播放的视频，保持正常播放，不中断、不切集、不退出。 */
  async moveEpisode(pickCode: string): Promise<void> {
    const content = this.content.get()
    const item = content.playlist.find(entry => entry.pickCode === pickCode)
    if (!item?.fileId) return

    const initialCid = item.cid || content.cid || '0'
    // 宿主可注入自己的选择器（新版 = 115 原生「移动到」）；返回 null 表示不可用，回落自建对话框
    const injected = this.params.moveTargetPicker
      ? await this.params.moveTargetPicker.pick({ fileId: item.fileId, initialCid, fileName: item.name }).catch(() => null)
      : null
    const result = injected ?? await new MoveDialog(item.fileId, initialCid, () => {}).show()
    debugLog('[115m][move] picked', { injected: !!injected, moved: result.moved, targetCid: result.targetCid, targetPath: result.targetPath })
    if (!result.moved) return

    const isCurrent = pickCode === content.pickCode
    const pos = getPlaylistPosition(content.playlist, pickCode)
    const updatedPlaylist = content.playlist.filter(entry => entry.pickCode !== pickCode)

    if (isCurrent) {
      // 当前集移出播放列表后，暂存其原邻近集数指针，保证切集/自动连播不断链
      this.detachedNavigation = {
        nextPickCode: pos.next?.pickCode,
        prevPickCode: pos.previous?.pickCode,
      }
      const targetPath = result.targetPath?.length ? [...result.targetPath] : undefined
      if (result.targetCid) {
        this.content.set({
          cid: result.targetCid,
          playlist: updatedPlaylist,
          ...(targetPath ? { path: targetPath } : {}),
        })
        const params = new URLSearchParams(window.location.search)
        params.set('cid', result.targetCid)
        window.history.replaceState(null, '', `${window.location.pathname}?${params.toString()}`)
      }
      else {
        this.content.set({
          playlist: updatedPlaylist,
          ...(targetPath ? { path: targetPath } : {}),
        })
      }
      // 再按目标 cid 拉一次权威路径（不依赖 pickCode 反查的 parent_id，那个会滞后）
      if (result.targetCid) void this.loadBreadcrumbByCid(result.targetCid)
      else void this.loadBreadcrumb(pickCode)
      return
    }

    // 移动非当前剧集：从当前播放列表中移除
    this.content.set({
      playlist: updatedPlaylist,
    })
  }

  /** 删除指定剧集；若为当前集则自动跳到下一集。 */
  async deleteEpisode(pickCode: string): Promise<void> {
    const content = this.content.get()
    const item = content.playlist.find(entry => entry.pickCode === pickCode)
    if (!item?.fileId) return

    try {
      await removeVideo(item.fileId, item.cid || content.cid, pickCode)
    }
    catch (error) {
      console.warn('[115m-v2] 删除失败', error)
      return
    }
    this.removeFromList(pickCode)
  }

  private removeFromList(pickCode: string): void {
    const content = this.content.get()
    const wasCurrent = content.pickCode === pickCode
    const fallback = getDeleteFallback(content.playlist, pickCode)
    this.content.set({ playlist: content.playlist.filter(entry => entry.pickCode !== pickCode) })

    if (wasCurrent) {
      if (fallback.nextPickCode) {
        void this.switchTo(fallback.nextPickCode, { autoPlay: true, keepPlaylistOpen: true })
      }
      else {
        void (this.params.exit
          ? Promise.resolve(this.params.exit(this.params.cid || this.content.get().cid))
          : exitPlayer({ cid: this.params.cid || this.content.get().cid }))
      }
    }
  }

  /** 删除当前视频，并自动跳到下一集（无则上一集，再无则返回）。 */
  async removeCurrent(): Promise<void> {
    await this.deleteEpisode(this.content.get().pickCode)
  }

  next(autoPlay = true): void {
    const { playlist, pickCode } = this.content.get()
    const pos = getPlaylistPosition(playlist, pickCode)
    const fallbackNext = this.detachedNavigation?.nextPickCode
    const target = pos.next?.pickCode
      || (fallbackNext && playlist.some(e => e.pickCode === fallbackNext) ? fallbackNext : undefined)
    if (target) void this.switchTo(target, { autoPlay, keepPlaylistOpen: true })
  }

  prev(autoPlay = true): void {
    const { playlist, pickCode } = this.content.get()
    const pos = getPlaylistPosition(playlist, pickCode)
    const fallbackPrev = this.detachedNavigation?.prevPickCode
    const target = pos.previous?.pickCode
      || (fallbackPrev && playlist.some(e => e.pickCode === fallbackPrev) ? fallbackPrev : undefined)
    if (target) void this.switchTo(target, { autoPlay, keepPlaylistOpen: true })
  }

  /** 关闭播放器前的最终同步：把当前进度落到云端（关键点），保证网盘列表刷出来就是准的。 */
  async flushBeforeClose(): Promise<void> {
    try {
      await this.history.flush()
    }
    catch {
      // 关闭前的同步失败不阻塞退出，本地已有未同步进度由列表页校准兜底
    }
  }

  async switchTo(pickCode: string, options: SwitchOptions = {}): Promise<void> {
    if (!pickCode || pickCode === this.content.get().pickCode || this.switching) return
    this.detachedNavigation = null
    this.switching = true
    this.content.set({ switching: true })
    try {
      // 切集前异步启动旧集云端落库（flush 已同步读取当前进度并写本地），立即同步回写列表进度并释放旧集抽帧会话，
      // 不串行等待网络请求即可并发加载新集播放源与断点
      const prevPickCode = this.content.get().pickCode
      void this.history.flush().catch(() => {})
      this.syncPlaylistProgress(prevPickCode)
      // 必须先释放上一集的常驻抽帧会话，再拉取与预热新集（否则后续释放会误杀新集会话）
      releaseCoverSession()

      const [resolved, resumeSec] = await Promise.all([
        resolvePlaybackSources(pickCode),
        this.history.resolveResumeTime(pickCode),
      ])
      if (this.destroyed) return

      const item = this.content.get().playlist.find(entry => entry.pickCode === pickCode)
      // 新视频重置「已降级」标记（每个视频允许降一次）
      this.fallbackToHlsDone = false

      // 先落定新集 pickCode 与元数据，再触发收藏校准/字幕/抽帧预热，避免读到旧集状态
      const pos = getPlaylistPosition(this.content.get().playlist, pickCode)
      this.subtitleEpoch += 1
      this.subtitles.clear()
      this.subtitleItems = []
      this.content.set({
        pickCode,
        title: item?.name || this.content.get().title,
        fileSize: item?.size || '',
        currentIndex: pos.index >= 0 ? pos.index + 1 : 0,
        isFavorite: !!item?.isMarked,
        subtitle: '',
        subtitles: [],
      })

      this.applySources(resolved, pickCode)
      if (resolved.previewM3u8Url) {
        warmUpCoverSession(pickCode, resolved.previewM3u8Url)
      }
      if (item?.duration) {
        this.core.setDuration(item.duration)
      }
      this.core.load(resolved.initial.src, resolved.initial.type, options.autoPlay !== false, resumeSec)
      this.trackBlobUrl(resolved.initial)
      // 定论：倍速不记忆，切集重置为 1x
      this.core.setRate(1)

      void this.loadSubtitles(pickCode)
      this.history.resetWindow()
      void this.history.restore(pickCode)
      void this.refreshFavorite(pickCode)

      const navigateOptions: NavigateToVideoOptions = {
        title: item?.name,
        fileId: item?.fileId,
        fileSize: item?.size,
        cid: item?.cid || this.content.get().cid,
        keepPlaylistOpen: options.keepPlaylistOpen,
      }
      const nextUrl = this.params.buildUrl
        ? this.params.buildUrl(pickCode, navigateOptions)
        : buildNavigateToVideoUrl(window.location.pathname, window.location.search, pickCode, navigateOptions)
      // 旧版保持 replaceState(null) 原样；新版保留 Next 路由 state
      window.history.replaceState(this.params.buildUrl ? window.history.state : null, '', nextUrl)
    }
    catch (error) {
      console.warn('[115m-v2] 切换集数失败', error)
    }
    finally {
      this.switching = false
      this.content.set({ switching: false })
    }
  }

  /**
   * 把当前集进度回写到播放列表数据，使列表卡片与云端状态一致：
   * 已看完则清除进度条，否则同步最新进度。
   * 否则切集重建卡片时会退回加载时抓取的旧快照（表现为「播完了列表还停在中间」）。
   */
  private syncPlaylistProgress(pickCode: string): void {
    if (!pickCode) return
    const { playlist } = this.content.get()
    const index = playlist.findIndex(entry => entry.pickCode === pickCode)
    if (index < 0) return

    const state = this.core.store.get()
    if (!state.duration || state.duration <= 0) return

    this.hydratedProgressPickCodes.add(pickCode)
    const next = playlist.slice()
    const item = { ...next[index] }
    if (isCompletedPlayback(state.currentTime, state.duration)) {
      delete item.progressSec
      delete item.progressPercent
      item.watched = true
    }
    else {
      delete item.watched
      item.progressSec = state.currentTime
      item.progressPercent = Math.max(0, Math.min(100, (state.currentTime / state.duration) * 100))
    }
    next[index] = item
    this.content.set({ playlist: next })
  }

  private applySources(resolved: ResolvedPlaybackSources, pickCode: string): void {
    const epoch = ++this.m3u8Epoch
    this.pendingM3u8Promise = null
    this.qualityOptions = resolved.options
    this.currentMasterText = resolved.masterText
    this.content.set({
      qualities: resolved.options.map(option => option.label),
      quality: resolved.qualityLabel,
    })

    if (resolved.pendingM3u8) {
      const pending = resolved.pendingM3u8
        .then((extra) => {
          if (this.destroyed || this.m3u8Epoch !== epoch) return
          if (extra.options.length > 0) {
            this.qualityOptions = extra.options
            this.content.set({
              qualities: extra.options.map(option => option.label),
            })
          }
          if (extra.masterText) {
            this.currentMasterText = extra.masterText
          }
          if (extra.previewM3u8Url) {
            warmUpCoverSession(pickCode, extra.previewM3u8Url)
          }
        })
        .catch(() => {})
        .finally(() => {
          if (this.pendingM3u8Promise === pending) {
            this.pendingM3u8Promise = null
          }
        })
      this.pendingM3u8Promise = pending
    }
  }

  private async loadList(): Promise<void> {
    try {
      const { items, path } = await loadPlaylist(this.content.get().cid, this.content.get().pickCode)
      const pos = getPlaylistPosition(items, this.content.get().pickCode)
      const current = pos.current
      if (current?.duration) {
        this.core.setDuration(current.duration)
      }
      // cid 缺失时（新版 URL 不带目录）用面包屑末级补齐；旧版已有 cid，此分支不生效
      const currentCid = this.content.get().cid
        || (path.length ? path[path.length - 1]?.cid || '' : '')
      this.content.set({
        cid: currentCid,
        playlist: items,
        path: path.length ? path : this.content.get().path,
        currentIndex: pos.index >= 0 ? pos.index + 1 : 0,
        title: this.content.get().title || current?.name || '',
        fileSize: this.content.get().fileSize || current?.size || '',
      })

      // 播放列表响应未带路径时，独立拉取面包屑
      if (!path.length) void this.loadBreadcrumb(this.content.get().pickCode)
    }
    catch (error) {
      console.warn('[115m-v2] 播放列表加载失败', error)
    }
  }

  /**
   * 拉取面包屑并写回（按 pickCode 反查，路径来自 `/files/video` 的 parent_id）。
   * 移动后的校正走 `loadBreadcrumbByCid`，不依赖这个可能滞后的字段。
   */
  private async loadBreadcrumb(pickCode: string): Promise<void> {
    try {
      const path = await loadBreadcrumb(pickCode)
      if (!path.length) return
      if (pickCode !== this.content.get().pickCode) return
      this.content.set({ path })
    }
    catch {
      // 面包屑为低优先级，静默失败
    }
  }

  /** 按目录 cid 拉面包屑（移动后校正用，权威且不等接口回填）。 */
  private async loadBreadcrumbByCid(cid: string): Promise<void> {
    try {
      const path = await loadBreadcrumbByCid(cid)
      debugLog('[115m][move] breadcrumb by cid', { cid, path, currentCid: this.content.get().cid })
      if (!path.length) return
      // 期间又移动/切集了就别覆盖
      if (this.content.get().cid !== cid) return
      this.content.set({ path })
    }
    catch {
      // 面包屑为低优先级，静默失败
    }
  }

  private async loadSubtitles(pickCode: string): Promise<void> {
    try {
      const list = await loadSubtitleList(pickCode)
      if (this.destroyed || this.content.get().pickCode !== pickCode) return
      this.subtitleItems = list
      this.content.set({
        subtitles: list.map(item => ({ sid: item.sid, title: item.title })),
      })
    }
    catch (error) {
      console.warn('[115m-v2] 字幕列表加载失败', error)
    }
  }

  private async refreshFavorite(targetPickCode = this.content.get().pickCode): Promise<void> {
    if (!targetPickCode) return
    try {
      const marked = await loadFavorite(targetPickCode)
      if (!this.destroyed && marked !== null && targetPickCode === this.content.get().pickCode) {
        this.content.set({ isFavorite: marked })
      }
    }
    catch {
      // 收藏状态为低优先级，静默失败
    }
  }

  /** 设置播放模式，并写入本地存储供下次进入播放器恢复。 */
  setMode(mode: PlaybackMode): void {
    this.content.set({ mode })
    savePlaybackMode(mode)
  }

  /** 进度条悬停预览：先给近似帧（该段关键帧）再给精确帧（误差 0）；无损源不可用回退旧方案。 */
  getCoverAt(
    time: number,
    duration: number,
    onUpdate: (cover: { imgUrl: string, width?: number, height?: number } | null) => void,
  ): void {
    const pickCode = this.content.get().pickCode
    if (!pickCode || !duration) {
      onUpdate(null)
      return
    }

    void loadCoverWithPreview(pickCode, time, duration, (cover) => {
      // 期间切了集：结果作废（避免把上一集的画面贴到新视频上）
      if (pickCode !== this.content.get().pickCode) return
      if (cover) onUpdate({ imgUrl: cover.imgUrl, width: cover.width, height: cover.height })
    })
  }

  /** 取消进行中的进度条悬停抽帧（离开进度条 / 拖拽 / 销毁时调用）。 */
  cancelCoverPreview(): void {
    cancelPendingPreview()
  }

  private autoAdvance(): void {
    const { playlist, pickCode, mode } = this.content.get()
    if (mode === 'loop-one') {
      this.core.seekTo(0)
      this.core.play()
      return
    }

    const pos = getPlaylistPosition(playlist, pickCode)
    const fallbackNext = this.detachedNavigation?.nextPickCode
    const validFallback = fallbackNext && playlist.some(e => e.pickCode === fallbackNext) ? fallbackNext : undefined
    const target = pos.next?.pickCode || validFallback || (mode === 'loop-all' && playlist.length ? playlist[0].pickCode : '')
    // 自动连播同样走云端断点续播：未看完的集接着播，已看完的集从头播
    if (target) void this.switchTo(target, { autoPlay: true, keepPlaylistOpen: true })
    else this.syncPlaylistProgress(pickCode)
  }
}
