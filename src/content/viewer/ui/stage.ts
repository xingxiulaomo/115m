/**
 * 查看器主视口舞台组件 (Stage)
 * 单一职责：Flex 纯净自适应居中排版、平滑手势拖拽、光标锚点双击放大/还原、左右悬浮导航
 *
 * 两条加载管线（由宿主选择，默认 = 旧版现状）：
 *   - direct：直接加载原图，缓存未命中时先透明、加载完淡入
 *   - progressive：`_100` 铺底（列表里已缓存，0 请求）→ `_800` 替换 → 放大/停留才补 `_0`
 */

import { Icons } from '../../../shared/icons'
import type { ViewerItem } from '../types'
import type { ViewerStore } from '../state/viewer-store'
import type { NeighborPreloader } from '../engine/preloader'
import {
  computeAnchoredZoomPan,
  computeDragBounds,
  clampToBounds,
  computeToggleZoom,
} from '../engine/gesture-engine'
import { VARIANT_THUMB, withImageVariant } from '../variant'

export interface StageOptions {
  /** 是否启用渐进加载（默认 false = 旧版行为） */
  progressive?: boolean
  /** 邻居预载器：用于命中已预载图时 0ms 同帧直切，以及回写已加载去重集合 */
  preloader?: NeighborPreloader
  /** 生命周期清理注册钩子（用于 destroy 时回收 window.resize 与定时器） */
  registerCleanup?: (fn: () => void) => void
}

/** 停留多久后补原图（毫秒）；用户不放大就不必立刻拉 1.6MB */
const FULL_LOAD_DELAY = 800
/** 放大超过该倍率时立刻补原图，保证放大后依然清晰 */
const FULL_LOAD_ZOOM = 1.4

function createImage(doc: Document, className: string): HTMLImageElement {
  const img = doc.createElement('img')
  img.className = className
  return img
}

/** 把"这一层彻底不可见"做干净：连浏览器绘制的破图占位框一起收掉 */
function hideLayer(el: HTMLImageElement): void {
  el.classList.remove('is-visible')
  el.style.visibility = 'hidden'
}

export function mountStage(doc: Document, store: ViewerStore, options: StageOptions = {}): HTMLElement {
  const progressive = options.progressive === true
  const preloader = options.preloader
  const win = doc.defaultView ?? window

  const stage = doc.createElement('div')
  stage.className = 'm115-viewer-stage'

  const prevBtn = doc.createElement('button')
  prevBtn.type = 'button'
  prevBtn.className = 'm115-viewer-nav m115-viewer-prev'
  prevBtn.innerHTML = Icons.ChevronLeft()
  prevBtn.title = '上一张'

  const nextBtn = doc.createElement('button')
  nextBtn.type = 'button'
  nextBtn.className = 'm115-viewer-nav m115-viewer-next'
  nextBtn.innerHTML = Icons.ChevronRight()
  nextBtn.title = '下一张'

  const frame = doc.createElement('div')
  frame.className = 'm115-viewer-frame'

  const baseEl = createImage(
    doc,
    progressive
      ? 'm115-viewer-layer m115-viewer-layer-base'
      : 'm115-viewer-image',
  )

  // 渐进模式的两层覆盖层：中图 / 原图
  const midEl = progressive ? createImage(doc, 'm115-viewer-layer m115-viewer-layer-mid') : null
  const hiEl = progressive ? createImage(doc, 'm115-viewer-layer m115-viewer-layer-hi') : null
  let canvasEl: HTMLDivElement | null = null

  if (progressive) {
    // 只动现代版这三层：空 alt 防止加载失败时把 alt 文本画出来，异步解码让切图更顺
    for (const el of [baseEl, midEl, hiEl]) {
      if (!el) continue
      el.alt = ''
      el.decoding = 'async'
    }
  }

  const loadingEl = doc.createElement('div')
  loadingEl.className = 'm115-viewer-loading'
  loadingEl.textContent = '加载中…'

  if (progressive) frame.classList.add('is-progressive')

  if (progressive) {
    // 画布用 inset:0 撑出确定高度，同时作为缩放/平移的唯一合成层载体（3 层合 1）
    canvasEl = doc.createElement('div')
    canvasEl.className = 'm115-viewer-canvas'
    canvasEl.appendChild(baseEl)
    if (midEl) canvasEl.appendChild(midEl)
    if (hiEl) canvasEl.appendChild(hiEl)
    frame.appendChild(canvasEl)
  }
  else {
    frame.appendChild(baseEl)
  }
  frame.appendChild(loadingEl)

  /** 缩放与平移的唯一变换载体：渐进模式为 canvasEl，直出模式为 baseEl */
  const transformTarget: HTMLElement = canvasEl ?? baseEl

  stage.appendChild(prevBtn)
  stage.appendChild(frame)
  stage.appendChild(nextBtn)

  // 左右切图事件
  prevBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    store.prev()
  })

  nextBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    store.next()
  })

  /** 只有点在图片本身上才进入缩放/拖拽，点空白仍然交给遮罩关闭 */
  const isImageTarget = (target: EventTarget | null): boolean =>
    target instanceof win.HTMLImageElement

  // 点击图片本身不冒泡（避免被遮罩当成点空白关闭）
  frame.addEventListener('click', (e) => {
    if (isImageTarget(e.target)) e.stopPropagation()
  })

  // 双击图片以光标位置为锚点切换放大 / 还原
  frame.addEventListener('dblclick', (e) => {
    if (!isImageTarget(e.target)) return
    e.preventDefault()
    e.stopPropagation()
    const state = store.get()
    const nextScale = computeToggleZoom(state.zoomScale)
    if (nextScale <= 1.04) {
      store.setZoom(1, 0, 0)
      return
    }
    const rect = frame.getBoundingClientRect()
    const viewportWidth = rect.width || frame.clientWidth || win.innerWidth
    const viewportHeight = rect.height || frame.clientHeight || win.innerHeight
    const offsetX = rect.width > 0 ? e.clientX - (rect.left + rect.width / 2) : 0
    const offsetY = rect.height > 0 ? e.clientY - (rect.top + rect.height / 2) : 0
    const { panX, panY } = computeAnchoredZoomPan({
      offsetX,
      offsetY,
      currentScale: state.zoomScale,
      nextScale,
      panX: state.panX,
      panY: state.panY,
      viewportWidth,
      viewportHeight,
    })
    store.setZoom(nextScale, panX, panY)
  })

  // 放大状态下的平移拖拽（缓存视口尺寸 + rAF 合批，避免高刷鼠标每帧触发同步 Layout）
  let isPointerDown = false
  let pointerId = 0
  let startClientX = 0
  let startClientY = 0
  let startPanX = 0
  let startPanY = 0
  let dragViewportWidth = 0
  let dragViewportHeight = 0
  let dragRafId = 0
  let pendingPanX = 0
  let pendingPanY = 0

  const cancelDragRaf = () => {
    if (dragRafId) {
      win.cancelAnimationFrame?.(dragRafId)
      dragRafId = 0
    }
  }

  frame.addEventListener('pointerdown', (e) => {
    if (!isImageTarget(e.target)) return
    const state = store.get()
    if (state.zoomScale <= 1.04) return
    isPointerDown = true
    pointerId = e.pointerId
    startClientX = e.clientX
    startClientY = e.clientY
    startPanX = state.panX
    startPanY = state.panY
    dragViewportWidth = frame.clientWidth || win.innerWidth
    dragViewportHeight = frame.clientHeight || win.innerHeight
    try {
      frame.setPointerCapture(pointerId)
    }
    catch {
      // 忽略不支持指针捕获时的异常
    }
    store.setDragging(true)
    e.preventDefault()
  })

  frame.addEventListener('pointermove', (e) => {
    if (!isPointerDown) return
    const dx = e.clientX - startClientX
    const dy = e.clientY - startClientY

    const { maxOffsetX, maxOffsetY } = computeDragBounds(
      dragViewportWidth || win.innerWidth,
      dragViewportHeight || win.innerHeight,
      store.get().zoomScale,
    )

    pendingPanX = clampToBounds(startPanX + dx, -maxOffsetX, maxOffsetX)
    pendingPanY = clampToBounds(startPanY + dy, -maxOffsetY, maxOffsetY)

    if (typeof win.requestAnimationFrame === 'function') {
      if (!dragRafId) {
        dragRafId = win.requestAnimationFrame(() => {
          dragRafId = 0
          if (isPointerDown) store.setPan(pendingPanX, pendingPanY)
        })
      }
    }
    else {
      store.setPan(pendingPanX, pendingPanY)
    }
  })

  const endPointerDrag = (e: PointerEvent) => {
    if (!isPointerDown || e.pointerId !== pointerId) return
    isPointerDown = false
    cancelDragRaf()
    try {
      frame.releasePointerCapture(pointerId)
    }
    catch {
      // 忽略不支持指针释放时的异常
    }
    store.setDragging(false)
  }

  frame.addEventListener('pointerup', endPointerDrag)
  frame.addEventListener('pointercancel', endPointerDrag)

  // -------------------------------------------------------------------------
  // 加载管线
  // -------------------------------------------------------------------------

  let currentLoadUrl = ''

  // 渐进模式状态
  let currentItemKey = ''
  let fullLoadedFor = ''
  let fullTimer: number | null = null
  let releaseTimer: number | null = null
  /** 每层当前在途的预载探针，切图/清理时立即中止，避免快翻时过期请求抢带宽 */
  const activeProbes = new Map<HTMLImageElement, HTMLImageElement>()

  const abortProbe = (el: HTMLImageElement) => {
    const prev = activeProbes.get(el)
    if (!prev) return
    activeProbes.delete(el)
    prev.onload = null
    prev.onerror = null
    prev.src = ''
  }

  const clearFullTimer = () => {
    if (fullTimer) {
      win.clearTimeout(fullTimer)
      fullTimer = null
    }
  }

  const clearReleaseTimer = () => {
    if (releaseTimer) {
      win.clearTimeout(releaseTimer)
      releaseTimer = null
    }
  }

  /**
   * 给某层装新图。
   *
   * 关键：**先预载，成功了才换 src**；若 URL 已被预载器缓存则跳过冗余探测直接同帧替换。
   * 每次切换或清空前先中止上一张在途 probe，杜绝快速连续翻图时旧请求抢占带宽。
   */
  const loadLayer = (el: HTMLImageElement, url: string, fadeOnLoad: boolean, onShown?: () => void) => {
    abortProbe(el)
    if (!url) {
      el.onload = null
      el.onerror = null
      el.dataset.url = ''
      hideLayer(el)
      el.removeAttribute('src')
      return
    }
    if (el.dataset.url === url) return
    el.dataset.url = url
    el.classList.remove('is-visible')

    /** 新图已在内存，把 src 换上去；解码完成后再交给 CSS 淡入/显示 */
    const swap = () => {
      if (el.dataset.url !== url) return
      preloader?.markLoaded(url)
      el.style.visibility = ''
      el.src = url

      const show = () => {
        if (el.dataset.url !== url) return
        el.style.visibility = ''
        el.classList.add('is-visible')
        onShown?.()
      }

      if (!fadeOnLoad) {
        // 预载已经拿到图，赋 src 时浏览器同帧可用
        show()
        return
      }
      if (typeof el.decode === 'function') {
        el.decode().then(show, show)
      }
      else if (el.complete && el.naturalWidth > 0) {
        show()
      }
      else {
        el.onload = show
        el.onerror = () => el.classList.remove('is-visible')
      }
    }

    // 命中本会话已预载记忆：直接跳过 probe 走同帧替换
    if (preloader?.hasLoaded(url)) {
      swap()
      return
    }

    const probe = new Image()
    activeProbes.set(el, probe)
    probe.onload = () => {
      if (activeProbes.get(el) === probe) activeProbes.delete(el)
      swap()
    }
    probe.onerror = () => {
      if (activeProbes.get(el) === probe) activeProbes.delete(el)
      if (el.dataset.url !== url) return
      // 这一档加载失败：整层收掉，绝不让浏览器画出破图占位框
      el.onload = null
      el.onerror = null
      hideLayer(el)
      el.removeAttribute('src')
    }
    probe.src = url
    // 若浏览器 HTTP/内存缓存同步命中且测试替身之外已 complete，直接走 swap 省一拍异步等待
    if (probe.complete && probe.naturalWidth > 0) {
      if (activeProbes.get(el) === probe) activeProbes.delete(el)
      probe.onload = null
      probe.onerror = null
      swap()
    }
  }

  /**
   * 原图就绪后卸掉中图（`_800`，位图约 3.4MB）：三层大图同时驻留会顶到解码峰值。
   * 只卸 mid，保留 base（`_100` 位图 ~50KB），下一张切图时立刻有底图承接。
   */
  const releaseLowerLayers = (key: string) => {
    clearReleaseTimer()
    // 等原图淡入结束（0.18s）再卸，否则淡入过程中会透出黑底
    releaseTimer = win.setTimeout(() => {
      releaseTimer = null
      if (currentItemKey !== key) return
      if (!hiEl || hiEl.naturalWidth === 0) return
      if (!store.get().isOpen) return
      const el = midEl
      if (!el || !el.hasAttribute('src')) return
      el.dataset.url = ''
      // 必须先隐藏再卸 src：直接 removeAttribute 后 Chrome 会画破图占位框
      hideLayer(el)
      el.removeAttribute('src')
    }, 400)
  }

  /** 补原图（幂等：同一张只拉一次） */
  const ensureFull = (item: ViewerItem | undefined) => {
    if (!hiEl || !item) return
    const key = `${item.id}|${item.originalUrl}`
    if (fullLoadedFor === key) return
    fullLoadedFor = key
    loadLayer(hiEl, item.originalUrl, true, () => releaseLowerLayers(key))
  }

  const resetProgressive = () => {
    currentItemKey = ''
    fullLoadedFor = ''
    clearFullTimer()
    clearReleaseTimer()
    for (const el of [baseEl, midEl, hiEl]) {
      if (!el) continue
      abortProbe(el)
      el.onload = null
      el.onerror = null
      el.removeAttribute('src')
      el.dataset.url = ''
      el.style.visibility = ''
    }
    baseEl.classList.remove('is-visible')
    midEl?.classList.remove('is-visible')
    hiEl?.classList.remove('is-visible')
  }

  const loadProgressive = (state: ReturnType<ViewerStore['get']>) => {
    const item = state.items[state.currentIndex]
    if (!item) return
    const key = `${item.id}|${item.originalUrl}`
    if (key === currentItemKey) return
    currentItemKey = key
    fullLoadedFor = ''
    clearFullTimer()
    clearReleaseTimer()

    // 0. 先撤掉上一张的覆盖层并中止其未完请求，否则旧的高清图会盖住新铺底
    loadLayer(midEl!, '', false)
    loadLayer(hiEl!, '', false)

    // 1. 铺底：列表里正在显示的 `_100`，必然命中缓存
    loadLayer(baseEl, withImageVariant(item.thumbUrl, VARIANT_THUMB), false)

    // 2. 中图：168KB 左右，绝大多数屏幕全屏已足够清晰
    loadLayer(midEl!, withImageVariant(item.originalUrl, '800'), true)

    // 3. 原图：先等一下，用户没放大就不必花那 1.6MB
    fullTimer = win.setTimeout(() => {
      fullTimer = null
      if (store.get().isOpen && currentItemKey === key) ensureFull(item)
    }, FULL_LOAD_DELAY)
  }

  // 状态订阅驱动
  store.subscribe((state, prev) => {
    if (!state.isOpen) {
      // 查看器关闭时，彻底清理渲染位图、在途请求与残留状态，避免下次打开闪现旧图
      currentLoadUrl = ''
      isPointerDown = false
      cancelDragRaf()
      transformTarget.style.transform = 'scale(1)'
      frame.classList.remove('is-zoomed', 'is-dragging')
      transformTarget.classList.remove('is-dragging')
      loadingEl.classList.remove('is-visible')
      if (progressive) {
        resetProgressive()
      }
      else {
        baseEl.removeAttribute('src')
        baseEl.style.opacity = '0'
      }
      return
    }

    // 1. 胶卷条折叠状态与视口高度避让
    if (state.isFilmstripCollapsed !== prev.isFilmstripCollapsed || !prev.isOpen) {
      stage.classList.toggle('thumbs-collapsed', state.isFilmstripCollapsed)
    }

    // 2. 图片源切换与防残影处理
    const switched = state.currentIndex !== prev.currentIndex || state.items !== prev.items || !prev.isOpen
    if (switched) {
      if (progressive) {
        loadProgressive(state)
      }
      else {
        const current = state.items[state.currentIndex]
        if (current) {
          baseEl.alt = current.title
          const targetUrl = current.originalUrl

          if (currentLoadUrl !== targetUrl || !baseEl.getAttribute('src')) {
            currentLoadUrl = targetUrl

            // 优先检查浏览器缓存是否已准备就绪
            const probe = new Image()
            probe.src = targetUrl

            if (probe.complete && probe.naturalWidth > 0) {
              baseEl.src = targetUrl
              baseEl.style.opacity = '1'
              loadingEl.classList.remove('is-visible')
            }
            else {
              // 未命中缓存需网络拉取：立即将当前图片置为透明，物理切断旧图残影
              baseEl.style.opacity = '0'
              baseEl.src = targetUrl

              const timer: number | null = win.setTimeout(() => {
                if (store.get().isOpen && currentLoadUrl === targetUrl && baseEl.style.opacity === '0') {
                  loadingEl.classList.add('is-visible')
                }
              }, 80)

              const onLoaded = () => {
                if (timer) win.clearTimeout(timer)
                if (currentLoadUrl === targetUrl) {
                  baseEl.style.opacity = '1'
                  loadingEl.classList.remove('is-visible')
                }
              }

              baseEl.onload = onLoaded
              baseEl.onerror = onLoaded
            }
          }
        }
      }
    }

    // 2.1 渐进模式：放大到一定倍率立刻补原图
    if (progressive && state.zoomScale >= FULL_LOAD_ZOOM && state.zoomScale !== prev.zoomScale) {
      clearFullTimer()
      ensureFull(state.items[state.currentIndex])
    }

    // 3. 缩放与平移矩阵更新（单一合成层载体，GPU 加速）
    if (state.zoomScale !== prev.zoomScale || state.panX !== prev.panX || state.panY !== prev.panY) {
      if (state.zoomScale <= 1.04) {
        transformTarget.style.transform = 'scale(1)'
      }
      else {
        transformTarget.style.transform = `translate3d(${state.panX}px, ${state.panY}px, 0) scale(${state.zoomScale})`
      }
      frame.classList.toggle('is-zoomed', state.zoomScale > 1.04)
    }

    // 4. 拖拽光标与实时响应状态
    if (state.isDragging !== prev.isDragging) {
      frame.classList.toggle('is-dragging', state.isDragging)
      transformTarget.classList.toggle('is-dragging', state.isDragging)
    }
  })

  // 窗口 resize 自动重置 1x 居中（销毁时完整移除监听）
  const onResize = () => {
    if (!store.get().isOpen) return
    if (store.get().zoomScale <= 1.04) {
      transformTarget.style.transform = 'scale(1)'
    }
  }
  win.addEventListener('resize', onResize)

  options.registerCleanup?.(() => {
    win.removeEventListener('resize', onResize)
    cancelDragRaf()
    clearFullTimer()
    clearReleaseTimer()
    for (const el of [baseEl, midEl, hiEl]) {
      if (el) abortProbe(el)
    }
  })

  return stage
}
