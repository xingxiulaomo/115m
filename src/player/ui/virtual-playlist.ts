/**
 * 115m 2.0 · 超大目录播放列表虚拟滚动视图
 *
 * 设计原则：
 * - ≤ 80 条普通目录：保持全量 DOM + patchPlaylistDom，零额外结构与旧版逐字节一致；
 * - > 80 条大目录（几百/上千集）：采用「顶部 Spacer + 可见区复用节点 + 底部 Spacer」虚拟窗口，
 *   保留原 flex-column + gap 布局与变高卡片兼容性，常驻 DOM 仅 ~25 个节点，首开 < 5ms；
 * - 滚动时复用仍在窗口内的 DOM 节点（零图片闪烁、hover 不中断），仅增删边缘差量节点；
 * - 完整兼容新版 official 云端封面与旧版 frame 抽帧调度（离开窗口自动撤销排队抽帧）。
 */

import { getVideoCovers, isM3u8Unavailable, peekCachedCovers, type VideoThumbnail } from '../../lib/videoThumbnail'
import type { OverlayPlaylistItem } from '../types/overlay-types'
import {
  applyItemActiveState,
  applyItemProgressState,
  bindPlaylistInteractions,
  buildPlaylistHtml,
  lazyLoadPlaylistCovers,
  patchPlaylistDom,
  renderPlaylistItemHtml,
  scrollActivePlaylistNodeIntoView,
  type PlaylistItemActionHandlers,
} from './overlay-playlist'
import { PlaylistCoverScheduler, TaskCancelledError } from './playlist-scheduler'
import type { PlaylistViewMode } from './playlist-view-mode'

/** 超过该条目数自动开启虚拟窗口渲染 */
export const VIRTUAL_LIST_THRESHOLD = 80
/** 视口上下缓冲条数：防快速滚动露白 */
export const VIRTUAL_OVERSCAN = 6
/** 估算单行高度（像素），挂载后会用真实 offsetHeight 自动校准 */
export const ESTIMATED_CARD_HEIGHT = 86
export const ESTIMATED_COMPACT_HEIGHT = 62
const CARD_GAP = 6
const COMPACT_GAP = 4
const SCROLL_STOP_DEBOUNCE_MS = 250
const VIRTUAL_COVER_CONCURRENCY = 2
const FALLBACK_VIEWPORT_HEIGHT = 680

export interface VisibleWindowParams {
  itemCount: number
  scrollTop: number
  viewportHeight: number
  getItemHeight: (index: number) => number
  gap: number
  overscan?: number
}

export interface VisibleWindow {
  start: number
  end: number
  topHeight: number
  bottomHeight: number
  totalHeight: number
}

/**
 * 计算当前滚动位置下应挂载的可见区间 [start, end]（闭区间）与上下 Spacer 高度。
 * 纯函数，兼容变高行：总高度 = sum(heights) + gap * (n - 1)。
 */
export function computeVisibleWindow(params: VisibleWindowParams): VisibleWindow {
  const { itemCount, gap } = params
  const overscan = params.overscan ?? VIRTUAL_OVERSCAN
  if (itemCount <= 0) {
    return { start: 0, end: -1, topHeight: 0, bottomHeight: 0, totalHeight: 0 }
  }

  const scrollTop = Math.max(0, params.scrollTop)
  const viewportHeight = params.viewportHeight > 0 ? params.viewportHeight : FALLBACK_VIEWPORT_HEIGHT
  const viewportBottom = scrollTop + viewportHeight

  // 构建累计偏移：offset[i] 为第 i 项顶部距列表内容顶部的距离
  const offsets = new Float64Array(itemCount + 1)
  let acc = 0
  for (let i = 0; i < itemCount; i += 1) {
    offsets[i] = acc
    acc += params.getItemHeight(i) + (i < itemCount - 1 ? gap : 0)
  }
  offsets[itemCount] = acc
  const totalHeight = acc

  // 二分找首个底边 >= scrollTop 的项
  let lo = 0
  let hi = itemCount - 1
  let firstVisible = itemCount - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const itemBottom = offsets[mid] + params.getItemHeight(mid)
    if (itemBottom >= scrollTop) {
      firstVisible = mid
      hi = mid - 1
    }
    else {
      lo = mid + 1
    }
  }

  // 二分找首个顶边 > viewportBottom 的项
  lo = firstVisible
  hi = itemCount - 1
  let lastVisible = firstVisible
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (offsets[mid] <= viewportBottom) {
      lastVisible = mid
      lo = mid + 1
    }
    else {
      hi = mid - 1
    }
  }

  const start = Math.max(0, firstVisible - overscan)
  const end = Math.min(itemCount - 1, lastVisible + overscan)

  // Spacer 在 flex-column + gap 容器中单独占位：当 Spacer 非空时它与相邻项之间本身已有一个 gap，
  // 因此 Spacer 高度扣除这一个 gap，确保滚动总高度精确守恒。
  const rawTop = offsets[start]
  const topHeight = start > 0 ? Math.max(0, rawTop - gap) : 0

  const afterEndOffset = end < itemCount - 1 ? offsets[end + 1] : totalHeight
  const rawBottom = totalHeight - afterEndOffset
  const bottomHeight = end < itemCount - 1 ? Math.max(0, rawBottom - gap) : 0

  return { start, end, topHeight, bottomHeight, totalHeight }
}

function createSpacer(role: 'top' | 'bottom'): HTMLElement {
  const el = document.createElement('div')
  el.dataset.role = `playlist-spacer-${role}`
  el.setAttribute('aria-hidden', 'true')
  el.style.cssText = 'flex:0 0 auto;width:100%;height:0;pointer-events:none;display:none;'
  return el
}

function setSpacerHeight(el: HTMLElement, height: number): void {
  const rounded = Math.max(0, Math.round(height))
  if (rounded <= 0) {
    el.style.display = 'none'
    el.style.height = '0px'
  }
  else {
    el.style.display = 'block'
    el.style.height = `${rounded}px`
  }
}

function createItemNodeFromHtml(html: string): HTMLElement {
  const tpl = document.createElement('template')
  tpl.innerHTML = html.trim()
  return tpl.content.firstElementChild as HTMLElement
}

function applyVirtualCoverImage(thumbEl: HTMLElement, cover: VideoThumbnail): void {
  thumbEl.querySelector('.m115-pl-thumb-placeholder')?.remove()
  thumbEl.querySelector('img')?.remove()
  const img = document.createElement('img')
  img.src = cover.imgUrl
  img.alt = ''
  img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;object-position:center;display:block;'
  thumbEl.prepend(img)
}

export interface VirtualPlaylistOptions {
  listEl: HTMLElement
  handlers: PlaylistItemActionHandlers
  /** 可覆盖虚拟化阈值（测试用，默认 VIRTUAL_LIST_THRESHOLD=80） */
  threshold?: number
  overscan?: number
  /** 可视窗口稳定后回调当前可见区的 pickCode 列表（用于按需加载历史进度） */
  onVisibleRangeSettled?: (pickCodes: string[]) => void
}

export class VirtualPlaylistView {
  private readonly listEl: HTMLElement
  private readonly handlers: PlaylistItemActionHandlers
  private readonly threshold: number
  private readonly overscan: number
  private readonly onVisibleRangeSettled?: (pickCodes: string[]) => void

  private items: OverlayPlaylistItem[] = []
  private currentPickCode = ''
  private mode: PlaylistViewMode = 'card'
  private coverMode: 'frame' | 'official' = 'frame'
  private isVirtual = false

  // 非虚拟态清理句柄
  private disposeFlatCovers: (() => void) | null = null

  // 虚拟态状态
  private topSpacer: HTMLElement | null = null
  private bottomSpacer: HTMLElement | null = null
  private renderedNodes = new Map<number, HTMLElement>()
  private measuredHeights = new Map<string, number>()
  private visibleStart = 0
  private visibleEnd = -1
  private rafId: number | null = null

  // 旧版抽帧模式（frame）在虚拟窗口中的并发调度
  private coverScheduler: PlaylistCoverScheduler | null = null
  private coverCancels = new Map<string, () => void>()
  private loadedCovers = new Set<string>()
  private isScrolling = false
  private scrollStopTimer: ReturnType<typeof setTimeout> | null = null
  private scrollBound = false
  private destroyed = false

  constructor(options: VirtualPlaylistOptions) {
    this.listEl = options.listEl
    this.handlers = options.handlers
    this.threshold = options.threshold ?? VIRTUAL_LIST_THRESHOLD
    this.overscan = options.overscan ?? VIRTUAL_OVERSCAN
    this.onVisibleRangeSettled = options.onVisibleRangeSettled
  }

  /** 是否处于虚拟滚动模式 */
  get virtualActive(): boolean {
    return this.isVirtual
  }

  private get estimatedHeight(): number {
    return this.mode === 'compact' ? ESTIMATED_COMPACT_HEIGHT : ESTIMATED_CARD_HEIGHT
  }

  private get gap(): number {
    return this.mode === 'compact' ? COMPACT_GAP : CARD_GAP
  }

  private getItemHeight = (index: number): number => {
    const item = this.items[index]
    if (!item) return this.estimatedHeight
    return this.measuredHeights.get(item.pickCode) ?? this.estimatedHeight
  }

  private sameOrder(prev: OverlayPlaylistItem[], next: OverlayPlaylistItem[]): boolean {
    if (prev.length !== next.length) return false
    for (let i = 0; i < next.length; i += 1) {
      if (prev[i].pickCode !== next[i].pickCode) return false
    }
    return true
  }

  update(
    items: OverlayPlaylistItem[],
    currentPickCode: string,
    mode: PlaylistViewMode,
    coverMode: 'frame' | 'official' = 'frame',
  ): void {
    if (this.destroyed) return

    const prevItems = this.items
    const prevPickCode = this.currentPickCode
    const prevMode = this.mode
    const prevCoverMode = this.coverMode
    const shouldBeVirtual = items.length > this.threshold

    // 情况 1：维持虚拟态且列表结构、视图模式均未变 → 仅原地 patch 当前已挂载窗口的节点
    if (
      this.isVirtual
      && shouldBeVirtual
      && prevMode === mode
      && prevCoverMode === coverMode
      && this.sameOrder(prevItems, items)
    ) {
      this.items = items
      this.currentPickCode = currentPickCode
      bindPlaylistInteractions(this.listEl, currentPickCode, items, this.handlers)
      for (const [idx, node] of this.renderedNodes) {
        const item = items[idx]
        const prevItem = prevItems[idx]
        if (!item) continue
        const wasActive = item.pickCode === prevPickCode
        const isActive = item.pickCode === currentPickCode
        if (wasActive !== isActive) {
          applyItemActiveState(node, isActive)
        }
        if (prevItem !== item) {
          applyItemProgressState(node, item, isActive)
        }
      }
      if (currentPickCode !== prevPickCode) {
        this.scrollToPickCode(currentPickCode)
      }
      return
    }

    // 情况 2：维持非虚拟态且列表结构、视图模式均未变 → 复用 patchPlaylistDom
    if (
      !this.isVirtual
      && !shouldBeVirtual
      && prevMode === mode
      && prevCoverMode === coverMode
      && prevItems.length > 0
      && patchPlaylistDom(this.listEl, prevItems, items, prevPickCode, currentPickCode)
    ) {
      this.items = items
      this.currentPickCode = currentPickCode
      bindPlaylistInteractions(this.listEl, currentPickCode, items, this.handlers)
      if (currentPickCode !== prevPickCode) {
        scrollActivePlaylistNodeIntoView(this.listEl, currentPickCode)
      }
      return
    }

    // 情况 3：全量重置（首次加载 / 增删项 / 切换紧凑卡片模式 / 跨过虚拟化阈值）
    this.teardownCurrentMode()
    if (prevMode !== mode) {
      this.measuredHeights.clear()
    }

    this.items = items
    this.currentPickCode = currentPickCode
    this.mode = mode
    this.coverMode = coverMode
    this.isVirtual = shouldBeVirtual

    this.listEl.classList.toggle('compact', mode === 'compact')
    this.listEl.classList.toggle('official-covers', coverMode === 'official')

    if (!shouldBeVirtual) {
      this.listEl.innerHTML = buildPlaylistHtml(items, currentPickCode, mode, coverMode)
      bindPlaylistInteractions(this.listEl, currentPickCode, items, this.handlers)
      if (mode === 'card') {
        this.disposeFlatCovers = lazyLoadPlaylistCovers(this.listEl, items, coverMode)
      }
      scrollActivePlaylistNodeIntoView(this.listEl, currentPickCode)
      return
    }

    // 初始化虚拟容器骨架
    this.listEl.innerHTML = ''
    this.topSpacer = createSpacer('top')
    this.bottomSpacer = createSpacer('bottom')
    this.listEl.appendChild(this.topSpacer)
    this.listEl.appendChild(this.bottomSpacer)
    bindPlaylistInteractions(this.listEl, currentPickCode, items, this.handlers)

    if (mode === 'card' && coverMode === 'frame') {
      this.coverScheduler = new PlaylistCoverScheduler(VIRTUAL_COVER_CONCURRENCY)
    }

    this.bindScrollListener()
    this.scrollToPickCode(currentPickCode)
  }

  /** 将指定 pickCode 居中滚入视口，并同步渲染对应虚拟窗口 */
  scrollToPickCode(pickCode: string): void {
    if (!pickCode) {
      if (this.isVirtual) this.renderWindow()
      return
    }
    if (!this.isVirtual) {
      scrollActivePlaylistNodeIntoView(this.listEl, pickCode)
      return
    }

    const index = this.items.findIndex(item => item.pickCode === pickCode)
    if (index < 0) {
      this.renderWindow()
      return
    }

    // 按当前已知高度累计偏移，直接跳转到目标居中位置
    let offset = 0
    for (let i = 0; i < index; i += 1) {
      offset += this.getItemHeight(i) + this.gap
    }
    const viewportHeight = this.listEl.clientHeight || FALLBACK_VIEWPORT_HEIGHT
    const targetHeight = this.getItemHeight(index)
    this.listEl.scrollTop = Math.max(0, offset - (viewportHeight - targetHeight) / 2)
    this.renderWindow()
  }

  /** 抽屉展开或容器尺寸变化时重算可见窗口 */
  refresh(): void {
    if (this.destroyed || !this.isVirtual) return
    this.renderWindow()
  }

  /** 获取当前可视区内的 pickCode 列表（虚拟/非虚拟通用，用于按需懒水合观看进度）。 */
  getVisiblePickCodes(maxCount = 25): string[] {
    if (this.items.length === 0 || maxCount <= 0) return []
    if (this.isVirtual) {
      if (this.visibleEnd < this.visibleStart) return []
      return this.items
        .slice(this.visibleStart, this.visibleEnd + 1)
        .map(item => item.pickCode)
        .filter(Boolean)
        .slice(0, maxCount)
    }

    const win = computeVisibleWindow({
      itemCount: this.items.length,
      scrollTop: this.listEl.scrollTop,
      viewportHeight: this.listEl.clientHeight,
      getItemHeight: this.getItemHeight,
      gap: this.gap,
      overscan: 4,
    })
    if (win.end < win.start) return []
    return this.items
      .slice(win.start, win.end + 1)
      .map(item => item.pickCode)
      .filter(Boolean)
      .slice(0, maxCount)
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.teardownCurrentMode()
    this.measuredHeights.clear()
    this.items = []
  }

  private onScroll = (): void => {
    if (!this.isVirtual || this.destroyed) return
    this.isScrolling = true
    if (this.scrollStopTimer !== null) {
      clearTimeout(this.scrollStopTimer)
    }
    this.scrollStopTimer = setTimeout(() => {
      this.isScrolling = false
      this.scrollStopTimer = null
      this.scheduleVisibleFrameCovers()
      this.onVisibleRangeSettled?.(this.getVisiblePickCodes())
    }, SCROLL_STOP_DEBOUNCE_MS)

    if (this.rafId !== null) return
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : ((cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 16) as unknown as number)
    this.rafId = raf(() => {
      this.rafId = null
      if (!this.destroyed && this.isVirtual) {
        this.renderWindow()
      }
    })
  }

  private bindScrollListener(): void {
    if (this.scrollBound) return
    this.scrollBound = true
    this.listEl.addEventListener('scroll', this.onScroll, { passive: true })
  }

  private unbindScrollListener(): void {
    if (!this.scrollBound) return
    this.scrollBound = false
    this.listEl.removeEventListener('scroll', this.onScroll)
  }

  private teardownCurrentMode(): void {
    this.disposeFlatCovers?.()
    this.disposeFlatCovers = null
    this.unbindScrollListener()

    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId)
      else clearTimeout(this.rafId)
      this.rafId = null
    }
    if (this.scrollStopTimer !== null) {
      clearTimeout(this.scrollStopTimer)
      this.scrollStopTimer = null
    }
    this.isScrolling = false

    this.coverScheduler?.clear()
    this.coverScheduler = null
    this.coverCancels.forEach(cancel => cancel())
    this.coverCancels.clear()
    this.loadedCovers.clear()

    this.renderedNodes.clear()
    this.topSpacer = null
    this.bottomSpacer = null
    this.visibleStart = 0
    this.visibleEnd = -1
  }

  /**
   * 增量同步可见窗口 DOM：
   * - 移除已滑出 [start, end] 的节点（并撤销其未开始的抽帧任务）；
   * - 复用仍在区间内的节点（零重绘、零图片闪烁）；
   * - 仅创建并按序插入新进入区间的节点，并用真实 offsetHeight 校准估算高度。
   */
  renderWindow(): void {
    if (!this.isVirtual || !this.topSpacer || !this.bottomSpacer) return

    const win = computeVisibleWindow({
      itemCount: this.items.length,
      scrollTop: this.listEl.scrollTop,
      viewportHeight: this.listEl.clientHeight,
      getItemHeight: this.getItemHeight,
      gap: this.gap,
      overscan: this.overscan,
    })

    setSpacerHeight(this.topSpacer, win.topHeight)
    setSpacerHeight(this.bottomSpacer, win.bottomHeight)

    if (win.start === this.visibleStart && win.end === this.visibleEnd && this.renderedNodes.size > 0) {
      return
    }

    // 1. 移除滑出窗口的节点
    for (const [idx, node] of Array.from(this.renderedNodes.entries())) {
      if (idx < win.start || idx > win.end) {
        const pc = node.dataset.pickcode || ''
        if (pc) {
          const cancel = this.coverCancels.get(pc)
          if (cancel) {
            cancel()
            this.coverCancels.delete(pc)
          }
        }
        node.remove()
        this.renderedNodes.delete(idx)
      }
    }

    // 2. 挂载新进入窗口的节点，并严格维持 DOM 从小到大顺序
    const newlyMounted: Array<{ index: number, item: OverlayPlaylistItem, node: HTMLElement }> = []
    let cursor: ChildNode | null = this.topSpacer.nextSibling

    for (let i = win.start; i <= win.end; i += 1) {
      let node = this.renderedNodes.get(i)
      if (!node) {
        const item = this.items[i]
        node = createItemNodeFromHtml(
          renderPlaylistItemHtml(item, i, this.currentPickCode, this.mode, this.coverMode),
        )
        this.renderedNodes.set(i, node)
        this.listEl.insertBefore(node, cursor ?? this.bottomSpacer)
        newlyMounted.push({ index: i, item, node })
      }
      else {
        if (node !== cursor) {
          this.listEl.insertBefore(node, cursor ?? this.bottomSpacer)
        }
      }
      cursor = node.nextSibling
    }

    this.visibleStart = win.start
    this.visibleEnd = win.end

    // 3. 回填真实渲染高度（offsetHeight > 0 时生效，jsdom 下为 0 自动保留估算高度）
    let heightAdjusted = false
    for (const { item, node } of newlyMounted) {
      const h = node.offsetHeight
      if (h > 0 && this.measuredHeights.get(item.pickCode) !== h) {
        this.measuredHeights.set(item.pickCode, h)
        heightAdjusted = true
      }
    }
    if (heightAdjusted) {
      const refreshed = computeVisibleWindow({
        itemCount: this.items.length,
        scrollTop: this.listEl.scrollTop,
        viewportHeight: this.listEl.clientHeight,
        getItemHeight: this.getItemHeight,
        gap: this.gap,
        overscan: this.overscan,
      })
      setSpacerHeight(this.topSpacer, refreshed.topHeight)
      setSpacerHeight(this.bottomSpacer, refreshed.bottomHeight)
    }

    // 4. 旧版抽帧模式：先走零网络本地缓存快路径，非滚动中再入队抽帧
    if (this.mode === 'card' && this.coverMode === 'frame' && newlyMounted.length > 0) {
      for (const { item, node } of newlyMounted) {
        void this.renderCachedFrameCover(item, node)
      }
      if (!this.isScrolling) {
        this.scheduleVisibleFrameCovers()
      }
    }
    if (!this.isScrolling) {
      this.onVisibleRangeSettled?.(this.getVisiblePickCodes())
    }
  }

  private async renderCachedFrameCover(item: OverlayPlaylistItem, node: HTMLElement): Promise<void> {
    if ((item.duration || 0) <= 0 || this.loadedCovers.has(item.pickCode)) return
    const thumbEl = node.querySelector<HTMLElement>('.m115-pl-thumb')
    if (!thumbEl) return
    try {
      const covers = await peekCachedCovers(item.pickCode, 1)
      if (covers.length === 0 || !thumbEl.isConnected || this.destroyed) return
      this.loadedCovers.add(item.pickCode)
      applyVirtualCoverImage(thumbEl, covers[0])
    }
    catch {
      // 未命中走抽帧调度
    }
  }

  private scheduleVisibleFrameCovers(): void {
    if (this.isScrolling || !this.coverScheduler || this.destroyed) return
    for (let i = this.visibleStart; i <= this.visibleEnd; i += 1) {
      const item = this.items[i]
      const node = this.renderedNodes.get(i)
      if (!item || !node || (item.duration || 0) <= 0) continue
      if (this.loadedCovers.has(item.pickCode) || this.coverCancels.has(item.pickCode)) continue

      const thumbEl = node.querySelector<HTMLElement>('.m115-pl-thumb')
      if (!thumbEl) continue

      const { promise, cancel } = this.coverScheduler.add(() => getVideoCovers(item.pickCode, item.duration || 0, 1))
      this.coverCancels.set(item.pickCode, cancel)

      promise
        .then((covers) => {
          this.loadedCovers.add(item.pickCode)
          if (covers.length > 0 && thumbEl.isConnected && !this.destroyed) {
            applyVirtualCoverImage(thumbEl, covers[0])
          }
        })
        .catch((err) => {
          if (err instanceof TaskCancelledError || isM3u8Unavailable(err)) return
          console.warn(`[115m] 播放列表封面抽帧失败 ${item.pickCode}:`, err)
        })
        .finally(() => {
          this.coverCancels.delete(item.pickCode)
        })
    }
  }
}
