import { escapeHtml } from '../../shared/utils'
import { Icons } from '../../shared/icons'
import { getVideoCovers, isM3u8Unavailable, peekCachedCovers, type VideoThumbnail } from '../../lib/videoThumbnail'
import { formatCompactTime } from './hover-utils'
import { PlaylistCoverScheduler, TaskCancelledError } from './playlist-scheduler'
import { getTagDotState } from './tag-dot'
import type { OverlayPlaylistItem } from '../types/overlay-types'
import type { PlaylistViewMode } from './playlist-view-mode'

const esc = escapeHtml
const PLAYLIST_COVER_FEATURE_ENABLED = true
const PLAYLIST_COVER_CONCURRENCY = 2
const SCROLL_STOP_DEBOUNCE_MS = 250

function renderLabelDot(item: OverlayPlaylistItem): string {
  const state = getTagDotState(item.labels)
  if (!state) {
    return '<span data-role="playlist-label-dot" class="m115-pl-label-dot" style="display:none;"></span>'
  }
  return `<span data-role="playlist-label-dot" class="m115-pl-label-dot" style="background:${state.color};" title="${esc(state.title)}" aria-label="${esc(state.title)}"></span>`
}

export function renderPlaylistProgress(item: OverlayPlaylistItem, active: boolean) {
  const watched = !!item.watched
  const visible = !watched && !!item.progressPercent && item.progressPercent > 0
  const progressText = typeof item.progressSec === 'number' && item.progressSec > 0
    ? formatCompactTime(item.progressSec)
    : ''

  return `
    <div data-role="playlist-progress" style="margin-top:6px;display:${visible ? 'flex' : 'none'};align-items:center;gap:8px;min-width:0;">
      <div style="flex:1;height:4px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden;">
        <div data-role="playlist-progress-bar" style="width:${Math.max(2, Math.min(100, item.progressPercent || 0))}%;height:100%;border-radius:999px;background:${active ? '#38bdf8' : 'rgba(255,255,255,.56)'};"></div>
      </div>
      <span data-role="playlist-progress-text" style="flex:0 0 auto;font-size:10px;color:rgba(255,255,255,.42);font-variant-numeric:tabular-nums;display:${progressText ? 'inline' : 'none'};">${progressText}</span>
    </div>
    <div data-role="playlist-watched" style="margin-top:6px;display:${watched ? 'flex' : 'none'};align-items:center;gap:5px;font-size:10px;color:rgba(255,255,255,.42);">
      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="flex:0 0 auto;"><polyline points="20 6 9 17 4 12"></polyline></svg>
      <span>已看完</span>
    </div>
  `
}

export interface PlaylistItemActionHandlers {
  onPlay: (pickCode: string, keepPlaylistOpen: boolean) => void
  onMove: (item: OverlayPlaylistItem) => Promise<void> | void
  onDelete: (item: OverlayPlaylistItem) => Promise<void> | void
}

function upgradeOfficialCoverUrl(url: string): string {
  return url.replace(/([?&]x-oss-process=style\/)128(?=(?:&|$))/, '$1256')
}

export function renderPlaylistItemHtml(
  item: OverlayPlaylistItem,
  index: number,
  currentPickCode: string,
  mode: PlaylistViewMode = 'card',
  coverMode: 'frame' | 'official' = 'frame',
) {
    const active = item.pickCode === currentPickCode
    const num = index + 1
    const durationText = item.duration && item.duration > 0 ? formatCompactTime(item.duration) : ''

    if (mode === 'compact') {
      return `
        <div class="m115-pl-item m115-pl-compact${active ? ' is-active' : ''}" data-pickcode="${esc(item.pickCode)}" data-index="${index}" ${active ? 'aria-current="true"' : ''}
          style="background:${active ? 'rgba(255,255,255,.12)' : 'transparent'};">
          <span class="m115-pl-compact-num">${num}</span>
          <div class="m115-pl-info">
            <div class="m115-pl-title" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
            <div class="m115-pl-meta-row">
              <div class="m115-pl-meta-tags">
                ${renderLabelDot(item)}
                ${item.size ? `<span class="m115-pl-size">${escapeHtml(item.size)}</span>` : ''}
                ${durationText ? `<span class="m115-pl-dur">${durationText}</span>` : ''}
              </div>
              <div class="m115-pl-actions">
                <button type="button" class="m115-pl-action" data-action="move" title="移动视频" aria-label="移动视频">
                  ${Icons.Move()}
                </button>
                <button type="button" class="m115-pl-action" data-action="delete" title="删除视频" aria-label="删除视频">
                  ${Icons.Trash()}
                </button>
              </div>
            </div>
            ${renderPlaylistProgress(item, active)}
          </div>
        </div>
      `
    }

    const officialCover = coverMode === 'official' && item.coverUrl ? upgradeOfficialCoverUrl(item.coverUrl) : ''
    return `
      <div class="m115-pl-item${active ? ' is-active' : ''}" data-pickcode="${esc(item.pickCode)}" data-index="${index}" ${active ? 'aria-current="true"' : ''}
        style="background:${active ? 'rgba(255,255,255,.12)' : 'transparent'};">
        <div class="m115-pl-thumb">
          ${officialCover
            ? `<img src="${esc(officialCover)}" alt="" loading="lazy" style="position:absolute;inset:0;width:100%;height:100%;object-fit:contain;object-position:center;display:block;">`
            : `<span class="m115-pl-thumb-placeholder">${Icons.Play()}</span>`}
          <span class="m115-pl-badge-num ${active ? 'is-active' : ''}">${num}</span>
          ${durationText ? `<span class="m115-pl-badge-dur">${durationText}</span>` : ''}
        </div>
        <div class="m115-pl-info">
          <div class="m115-pl-title" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
          <div class="m115-pl-meta-row">
            <div class="m115-pl-meta-left">
              ${renderLabelDot(item)}
              ${item.size ? `<span class="m115-pl-size">${escapeHtml(item.size)}</span>` : ''}
            </div>
            <div class="m115-pl-actions">
              <button type="button" class="m115-pl-action" data-action="move" title="移动视频" aria-label="移动视频">
                ${Icons.Move()}
              </button>
              <button type="button" class="m115-pl-action" data-action="delete" title="删除视频" aria-label="删除视频">
                ${Icons.Trash()}
              </button>
            </div>
          </div>
          ${renderPlaylistProgress(item, active)}
        </div>
      </div>
    `
}

export function buildPlaylistHtml(
  items: OverlayPlaylistItem[],
  currentPickCode: string,
  mode: PlaylistViewMode = 'card',
  coverMode: 'frame' | 'official' = 'frame',
) {
  return items.map((item, index) => renderPlaylistItemHtml(item, index, currentPickCode, mode, coverMode)).join('')
}

interface DelegatedPlaylistContext {
  items: OverlayPlaylistItem[]
  handlers: PlaylistItemActionHandlers
}

const delegatedContexts = new WeakMap<HTMLElement, DelegatedPlaylistContext>()

/** 容器级事件委托：整张列表无论几百上千项只挂 1 个点击监听，避免全量绑事件与内存滞留。 */
export function bindPlaylistInteractions(
  listEl: HTMLElement,
  _currentPickCode: string,
  items: OverlayPlaylistItem[],
  handlers: PlaylistItemActionHandlers,
) {
  const alreadyBound = delegatedContexts.has(listEl)
  delegatedContexts.set(listEl, { items, handlers })
  if (alreadyBound) return

  listEl.addEventListener('click', (event) => {
    const ctx = delegatedContexts.get(listEl)
    if (!ctx) return
    const target = event.target as HTMLElement | null
    const node = target?.closest<HTMLElement>('.m115-pl-item')
    if (!node || !listEl.contains(node)) return

    const actionBtn = target?.closest<HTMLElement>('.m115-pl-action')
    if (actionBtn) {
      event.stopPropagation()
      const idx = parseInt(node.dataset.index || '-1', 10)
      const item = ctx.items[idx]
      if (!item) return
      const action = actionBtn.dataset.action
      if (action === 'move') void ctx.handlers.onMove(item)
      else if (action === 'delete') void ctx.handlers.onDelete(item)
      return
    }

    const pc = node.dataset.pickcode || ''
    if (pc) ctx.handlers.onPlay(pc, true)
  })
}

export function applyItemActiveState(node: HTMLElement, active: boolean): void {
  node.classList.toggle('is-active', active)
  if (active) node.setAttribute('aria-current', 'true')
  else node.removeAttribute('aria-current')
  node.style.background = active ? 'rgba(255,255,255,.12)' : 'transparent'

  const badgeNum = node.querySelector<HTMLElement>('.m115-pl-badge-num')
  badgeNum?.classList.toggle('is-active', active)

  const progressBar = node.querySelector<HTMLElement>('[data-role="playlist-progress-bar"]')
  if (progressBar) {
    progressBar.style.background = active ? '#38bdf8' : 'rgba(255,255,255,.56)'
  }
}

export function applyItemProgressState(node: HTMLElement, item: OverlayPlaylistItem, active: boolean): void {
  const watched = !!item.watched
  const visible = !watched && !!item.progressPercent && item.progressPercent > 0
  const progressText = typeof item.progressSec === 'number' && item.progressSec > 0
    ? formatCompactTime(item.progressSec)
    : ''

  const wrap = node.querySelector<HTMLElement>('[data-role="playlist-progress"]')
  const bar = node.querySelector<HTMLElement>('[data-role="playlist-progress-bar"]')
  const text = node.querySelector<HTMLElement>('[data-role="playlist-progress-text"]')
  const watchedEl = node.querySelector<HTMLElement>('[data-role="playlist-watched"]')
  const labelDot = node.querySelector<HTMLElement>('[data-role="playlist-label-dot"]')
  const labelState = getTagDotState(item.labels)

  if (labelDot) {
    if (labelState) {
      labelDot.style.display = 'inline-block'
      labelDot.style.background = labelState.color
      labelDot.title = labelState.title
      labelDot.setAttribute('aria-label', labelState.title)
    }
    else {
      labelDot.style.display = 'none'
      labelDot.removeAttribute('title')
      labelDot.removeAttribute('aria-label')
    }
  }

  if (wrap) wrap.style.display = visible ? 'flex' : 'none'
  if (bar) {
    bar.style.width = `${Math.max(2, Math.min(100, item.progressPercent || 0))}%`
    bar.style.background = active ? '#38bdf8' : 'rgba(255,255,255,.56)'
  }
  if (text) {
    text.textContent = progressText
    text.style.display = progressText ? 'inline' : 'none'
  }
  if (watchedEl) watchedEl.style.display = watched ? 'flex' : 'none'
}

/**
 * 原地增量更新播放列表 DOM：
 * 当剧集集合与顺序未变时（切集、回写播放进度、保存标签等），仅更新受影响节点的
 * 激活态与进度条，跳过全量 innerHTML 重建与封面重载。返回 false 时交由调用方全量重建。
 */
export function patchPlaylistDom(
  listEl: HTMLElement,
  prevItems: OverlayPlaylistItem[],
  nextItems: OverlayPlaylistItem[],
  prevPickCode: string,
  nextPickCode: string,
): boolean {
  if (prevItems.length === 0 || prevItems.length !== nextItems.length) return false
  for (let i = 0; i < nextItems.length; i += 1) {
    if (prevItems[i].pickCode !== nextItems[i].pickCode) return false
  }

  const nodes = listEl.querySelectorAll<HTMLElement>('.m115-pl-item')
  if (nodes.length !== nextItems.length) return false

  for (let i = 0; i < nextItems.length; i += 1) {
    const item = nextItems[i]
    const prevItem = prevItems[i]
    const wasActive = item.pickCode === prevPickCode
    const isActive = item.pickCode === nextPickCode
    if (wasActive !== isActive) {
      applyItemActiveState(nodes[i], isActive)
    }
    if (prevItem !== item) {
      applyItemProgressState(nodes[i], item, isActive)
    }
  }
  return true
}

export function scrollActivePlaylistNodeIntoView(listEl: HTMLElement, currentPickCode: string) {
  const activeNode = listEl.querySelector(`[data-pickcode="${esc(currentPickCode)}"]`)
  activeNode?.scrollIntoView?.({ block: 'center', behavior: 'instant' })
}

interface ItemCoverState {
  item: OverlayPlaylistItem
  thumbEl: HTMLElement
  visible: boolean
  loaded: boolean
  loading: boolean
  cancel?: () => void
}

export function lazyLoadPlaylistCovers(
  listEl: HTMLElement,
  items: OverlayPlaylistItem[],
  coverMode: 'frame' | 'official' = 'frame',
) {
  if (!PLAYLIST_COVER_FEATURE_ENABLED) {
    return () => {}
  }

  // 官方封面模式：封面已在渲染时直出，缺失的保持占位 —— 不抽帧、不发任何请求
  if (coverMode === 'official') {
    return () => {}
  }

  const thumbEls = listEl.querySelectorAll<HTMLElement>('.m115-pl-thumb')
  if (thumbEls.length === 0) {
    return () => {}
  }

  const scheduler = new PlaylistCoverScheduler(PLAYLIST_COVER_CONCURRENCY)
  const states = new Map<string, ItemCoverState>()

  thumbEls.forEach((thumbEl) => {
    const node = thumbEl.closest<HTMLElement>('.m115-pl-item')
    const idx = parseInt(node?.dataset.index || '-1', 10)
    const item = items[idx]
    if (item) {
      states.set(item.pickCode, {
        item,
        thumbEl,
        visible: false,
        loaded: false,
        loading: false,
      })
    }
  })

  let isScrolling = false
  let scrollStopTimer: number | null = null

  const applyCover = (thumbEl: HTMLElement, cover: VideoThumbnail) => {
    const placeholder = thumbEl.querySelector('.m115-pl-thumb-placeholder')
    placeholder?.remove()
    const existingImg = thumbEl.querySelector('img')
    existingImg?.remove()
    const img = document.createElement('img')
    img.src = cover.imgUrl
    img.alt = ''
    img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;object-position:center;display:block;'
    thumbEl.prepend(img)
  }

  /** 缓存命中快路径：可视即查（纯本地读，零网络），命中就地渲染不等滚动停止 */
  const renderIfCached = async (state: ItemCoverState) => {
    if (state.loaded || state.loading || (state.item.duration || 0) <= 0) return
    try {
      const covers = await peekCachedCovers(state.item.pickCode, 1)
      if (covers.length === 0 || state.loaded || state.loading || !state.thumbEl.isConnected) return
      state.loaded = true
      observer.unobserve(state.thumbEl)
      applyCover(state.thumbEl, covers[0])
    }
    catch {
      // 未命中走原调度路径
    }
  }

  const scheduleItemLoad = (state: ItemCoverState) => {
    if (state.loaded || state.loading || (state.item.duration || 0) <= 0) return
    state.loading = true

    const { promise, cancel } = scheduler.add(() => getVideoCovers(state.item.pickCode, state.item.duration || 0, 1))
    state.cancel = cancel

    promise
      .then((covers) => {
        state.loaded = true
        if (covers.length > 0 && state.thumbEl.isConnected) {
          applyCover(state.thumbEl, covers[0])
        }
        observer.unobserve(state.thumbEl)
      })
      .catch((err) => {
        if (err instanceof TaskCancelledError) {
          return
        }
        // 115 未转码 = 该文件没有 m3u8，属预期（列表卡片本来就没封面），不刷错误
        if (isM3u8Unavailable(err)) {
          console.debug('[115m] 列表封面不可用（该文件在 115 侧未转码）')
          return
        }
        console.warn(`[115m] 播放列表封面抽帧失败 ${state.item.pickCode}:`, err)
      })
      .finally(() => {
        state.loading = false
        state.cancel = undefined
      })
  }

  const scheduleVisibleItems = () => {
    if (isScrolling) return
    states.forEach((state) => {
      if (state.visible && !state.loaded && !state.loading) {
        scheduleItemLoad(state)
      }
    })
  }

  const onScroll = () => {
    isScrolling = true
    if (scrollStopTimer !== null) {
      window.clearTimeout(scrollStopTimer)
    }
    scrollStopTimer = window.setTimeout(() => {
      isScrolling = false
      scrollStopTimer = null
      scheduleVisibleItems()
    }, SCROLL_STOP_DEBOUNCE_MS)
  }

  listEl.addEventListener('scroll', onScroll, { passive: true })

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const thumbEl = entry.target as HTMLElement
      const node = thumbEl.closest<HTMLElement>('.m115-pl-item')
      const idx = parseInt(node?.dataset.index || '-1', 10)
      const item = items[idx]
      if (!item) continue

      const state = states.get(item.pickCode)
      if (!state) continue

      if (entry.isIntersecting) {
        state.visible = true
        void renderIfCached(state)
        if (!isScrolling) {
          scheduleItemLoad(state)
        }
      }
      else {
        state.visible = false
        // 离开视口：未运行的任务立即撤销，释放排队槽位
        if (state.cancel) {
          state.cancel()
          state.cancel = undefined
          state.loading = false
        }
      }
    }
  }, { root: listEl, rootMargin: '40px 0px' })

  thumbEls.forEach(el => observer.observe(el))

  return () => {
    if (scrollStopTimer !== null) {
      window.clearTimeout(scrollStopTimer)
      scrollStopTimer = null
    }
    listEl.removeEventListener('scroll', onScroll)
    observer.disconnect()
    scheduler.clear()
    states.forEach((state) => {
      if (state.cancel) {
        state.cancel()
        state.cancel = undefined
      }
    })
    states.clear()
  }
}

