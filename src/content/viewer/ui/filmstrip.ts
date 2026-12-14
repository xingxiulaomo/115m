/**
 * 查看器底部缩略图胶卷条组件 (Filmstrip)
 * 单一职责：纤薄微光感应手柄、缩略图水平轴、平滑居中联动
 *
 * 性能优化：
 * - 单容器事件委托（避免 N 个缩略图各绑闭包监听）；
 * - 按列表签名复用 DOM（同目录重开零重建）；
 * - DocumentFragment 批量插入 + decoding="async" 避免主线程解码阻塞。
 */

import type { ViewerItem, ViewerStore } from '../state/viewer-store'

export interface FilmstripOptions {
  registerCleanup?: (fn: () => void) => void
}

const LARGE_FILMSTRIP_RELEASE_THRESHOLD = 120

function buildItemsSignature(items: ViewerItem[]): string {
  return items.map(it => `${it.id}\u0000${it.thumbUrl}`).join('\u0001')
}

export function mountFilmstrip(
  doc: Document,
  store: ViewerStore,
  options: FilmstripOptions = {},
): HTMLElement {
  const win = doc.defaultView ?? window
  const wrap = doc.createElement('div')
  wrap.className = 'm115-viewer-thumbs-wrap'

  const toggleBtn = doc.createElement('button')
  toggleBtn.type = 'button'
  toggleBtn.className = 'm115-viewer-thumbs-toggle open'
  toggleBtn.title = '展开/收起缩略图'
  toggleBtn.setAttribute('aria-label', '展开/收起缩略图')
  toggleBtn.innerHTML = '<span class="m115-v2-handle-filament"></span>'

  const thumbs = doc.createElement('div')
  thumbs.className = 'm115-viewer-thumbs'

  wrap.appendChild(toggleBtn)
  wrap.appendChild(thumbs)

  let thumbButtons: HTMLButtonElement[] = []
  let renderedSignature = ''
  let activeIndex = -1
  let scrollTimer: number | null = null

  const clearScrollTimer = () => {
    if (scrollTimer) {
      win.clearTimeout(scrollTimer)
      scrollTimer = null
    }
  }

  toggleBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    store.toggleFilmstrip()
  })

  // 单容器事件委托：点任一缩略图按钮即切图
  thumbs.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null
    const btn = target?.closest<HTMLButtonElement>('.m115-viewer-thumb')
    if (!btn) return
    const idx = Number(btn.dataset.index)
    if (!Number.isInteger(idx) || idx < 0) return
    e.preventDefault()
    e.stopPropagation()
    store.goTo(idx)
  })

  // 缩略图区域滚轮横向滑动
  thumbs.addEventListener('wheel', (e) => {
    e.preventDefault()
    e.stopPropagation()
    thumbs.scrollLeft += e.deltaY || e.deltaX
  }, { passive: false })

  const ensureActiveThumbVisible = (smooth = true) => {
    if (store.get().isFilmstripCollapsed) return
    const active = thumbButtons[activeIndex] ?? thumbs.querySelector<HTMLElement>('.m115-viewer-thumb.is-active')
    if (!active) return

    const targetLeft = active.offsetLeft - (thumbs.clientWidth - active.offsetWidth) / 2
    if (smooth && typeof thumbs.scrollTo === 'function') {
      thumbs.scrollTo({
        left: Math.max(0, targetLeft),
        behavior: 'smooth',
      })
    }
    else {
      thumbs.scrollLeft = Math.max(0, targetLeft)
    }
  }

  const scheduleScrollIntoView = (smooth: boolean) => {
    clearScrollTimer()
    scrollTimer = win.setTimeout(() => {
      scrollTimer = null
      ensureActiveThumbVisible(smooth)
    }, 0)
  }

  const setActiveButton = (nextIndex: number, smooth: boolean) => {
    if (activeIndex >= 0 && activeIndex !== nextIndex) {
      thumbButtons[activeIndex]?.classList.remove('is-active')
    }
    activeIndex = nextIndex
    thumbButtons[nextIndex]?.classList.add('is-active')
    scheduleScrollIntoView(smooth)
  }

  const renderThumbs = (items: ViewerItem[], currentIndex: number) => {
    thumbs.innerHTML = ''
    const frag = doc.createDocumentFragment()
    thumbButtons = items.map((item, index) => {
      const btn = doc.createElement('button')
      btn.type = 'button'
      btn.className = index === currentIndex ? 'm115-viewer-thumb is-active' : 'm115-viewer-thumb'
      btn.dataset.index = String(index)
      btn.title = item.title

      const img = doc.createElement('img')
      img.src = item.thumbUrl
      img.alt = item.title
      img.loading = 'lazy'
      img.decoding = 'async'

      btn.appendChild(img)
      frag.appendChild(btn)
      return btn
    })
    thumbs.appendChild(frag)
    activeIndex = currentIndex
    scheduleScrollIntoView(false)
  }

  store.subscribe((state, prev) => {
    if (!state.isOpen) {
      clearScrollTimer()
      if (thumbButtons.length > LARGE_FILMSTRIP_RELEASE_THRESHOLD) {
        thumbs.innerHTML = ''
        thumbButtons = []
        renderedSignature = ''
        activeIndex = -1
      }
      return
    }

    // 1. 折叠状态
    if (state.isFilmstripCollapsed !== prev.isFilmstripCollapsed) {
      wrap.classList.toggle('is-collapsed', state.isFilmstripCollapsed)
      toggleBtn.classList.toggle('open', !state.isFilmstripCollapsed)
      toggleBtn.title = state.isFilmstripCollapsed ? '展开缩略图' : '收起缩略图'
      toggleBtn.setAttribute('aria-label', toggleBtn.title)
      if (!state.isFilmstripCollapsed) {
        scheduleScrollIntoView(false)
      }
    }

    // 2. 项目列表变更（仅在列表引用变了或刚打开时比对签名，避免 60Hz 平移缩放反复 join）
    if (state.items !== prev.items || !prev.isOpen || thumbButtons.length !== state.items.length) {
      const nextSig = buildItemsSignature(state.items)
      if (nextSig !== renderedSignature || thumbButtons.length !== state.items.length) {
        renderedSignature = nextSig
        renderThumbs(state.items, state.currentIndex)
      }
      else if (state.currentIndex !== activeIndex || !prev.isOpen) {
        setActiveButton(state.currentIndex, prev.isOpen)
      }
    }
    else if (state.currentIndex !== activeIndex) {
      setActiveButton(state.currentIndex, prev.isOpen)
    }
  })

  options.registerCleanup?.(() => {
    clearScrollTimer()
  })

  return wrap
}
