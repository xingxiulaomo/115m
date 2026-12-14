/**
 * 115m 2.0 大图查看器装配中枢 (Image Viewer Orchestrator)
 * 采用现代解耦架构：单一数据源 Store + 纯手势引擎 + 组件化 UI
 *
 * 自洽性：只依赖本目录内的类型与工具，不 import 任何页面驱动（legacy / modern），
 * 因此新旧两版可以各接一次，删掉任一端都不牵动另一端。
 */

import viewerCss from './viewer.css?inline'
import { createViewerStore } from './state/viewer-store'
import { mountToolbar } from './ui/toolbar'
import { mountStage } from './ui/stage'
import { mountFilmstrip } from './ui/filmstrip'
import { mountDeleteAction } from './ui/delete-action'
import { NeighborPreloader } from './engine/preloader'
import { computeAnchoredZoomPan, processWheelGesture } from './engine/gesture-engine'
import { VARIANT_LARGE, withImageVariant } from './variant'
import type { LightboxController, SendRuntimeMessageSafe, ViewerItem, ViewerOptions } from './types'

export type { LightboxController, ViewerItem, ViewerOptions } from './types'

export const VIEWER_STYLE_ID = 'm115-viewer-css'

export function resolveViewerRootDoc(doc: Document): Document {
  try {
    const topDoc = doc.defaultView?.top?.document
    if (topDoc && topDoc.body) {
      return topDoc
    }
  }
  catch {
    // 跨域或安全限制时回退使用当前文档
  }
  return doc
}

/** 样式只注入一次；新旧两版谁先打开谁注入，值相同 */
function ensureViewerStyle(doc: Document) {
  if (doc.getElementById(VIEWER_STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = VIEWER_STYLE_ID
  style.textContent = viewerCss
  ;(doc.head ?? doc.documentElement)?.appendChild(style)
}

function preloadImage(url: string, release: (succeeded?: boolean) => void) {
  if (!url) {
    release(false)
    return
  }
  const img = new Image()
  img.onload = () => release(true)
  img.onerror = () => release(false)
  img.src = url
}

function suppressWatermarks(doc: Document) {
  try {
    const marks = doc.querySelectorAll<HTMLElement>('div[class^="fp-"]')
    marks.forEach((el) => {
      el.style.setProperty('display', 'none', 'important')
    })
  }
  catch {
    // 忽略异常
  }
}

export function createImageViewer(
  hostDoc: Document,
  sendRuntimeMessageSafe: SendRuntimeMessageSafe,
  options: ViewerOptions = {},
): LightboxController {
  const rootDoc = resolveViewerRootDoc(hostDoc)
  const rootWin = rootDoc.defaultView ?? window
  const store = createViewerStore()
  const progressive = options.loading === 'progressive'
  const cleanups: Array<() => void> = []
  const registerCleanup = (fn: () => void) => {
    cleanups.push(fn)
  }

  ensureViewerStyle(rootDoc)

  // 1. 预加载器：渐进模式下只预取「大图档」（168KB），绝不预取 1.6MB 原图
  const preloader = new NeighborPreloader((url, release) => preloadImage(url, release))
  const neighborUrl = (index: number): string | null => {
    const item = store.get().items[index]
    if (!item) return null
    return progressive ? withImageVariant(item.originalUrl, VARIANT_LARGE) : item.originalUrl
  }

  // 2. 全屏沉浸遮罩根节点
  const overlay = rootDoc.createElement('div')
  overlay.className = 'm115-viewer'

  // 3. 挂载子组件
  const toolbar = mountToolbar(rootDoc, store)
  const stage = mountStage(rootDoc, store, { progressive, preloader, registerCleanup })
  const filmstrip = mountFilmstrip(rootDoc, store, { registerCleanup })
  const deleteAction = mountDeleteAction(rootDoc, store, sendRuntimeMessageSafe)
  const stageFrame = stage.querySelector<HTMLElement>('.m115-viewer-frame')

  overlay.appendChild(toolbar)
  overlay.appendChild(stage)
  overlay.appendChild(filmstrip)
  overlay.appendChild(deleteAction)
  rootDoc.body.appendChild(overlay)

  // 4. 点击遮罩背景空白处关闭，并锁定遮罩防止垂直微滚
  overlay.addEventListener('scroll', () => {
    if (overlay.scrollTop !== 0) overlay.scrollTop = 0
  })

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target === stage || (e.target as HTMLElement).classList.contains('m115-viewer-frame')) {
      store.close()
    }
  })

  // 滚轮自适应手势 (1x 切图 / 放大后以光标位置为锚点平滑缩放)
  let accumulatedDelta = 0
  overlay.addEventListener('wheel', (e) => {
    const state = store.get()
    if (!state.isOpen) return
    if (filmstrip.contains(e.target as Node)) return
    e.preventDefault()
    const { decision, nextAccumulated } = processWheelGesture(
      e.deltaY,
      state.zoomScale,
      accumulatedDelta,
    )
    accumulatedDelta = nextAccumulated

    if (decision.type === 'navigate') {
      if (decision.direction === 1) store.next()
      else if (decision.direction === -1) store.prev()
    }
    else if (decision.type === 'zoom' && decision.nextScale !== undefined) {
      const rect = stageFrame?.getBoundingClientRect()
      const viewportWidth = (rect && rect.width) || stageFrame?.clientWidth || rootWin.innerWidth
      const viewportHeight = (rect && rect.height) || stageFrame?.clientHeight || rootWin.innerHeight
      const offsetX = rect && rect.width > 0 ? e.clientX - (rect.left + rect.width / 2) : 0
      const offsetY = rect && rect.height > 0 ? e.clientY - (rect.top + rect.height / 2) : 0
      const { panX, panY } = computeAnchoredZoomPan({
        offsetX,
        offsetY,
        currentScale: state.zoomScale,
        nextScale: decision.nextScale,
        panX: state.panX,
        panY: state.panY,
        viewportWidth,
        viewportHeight,
      })
      store.setZoom(decision.nextScale, panX, panY)
    }
  }, { passive: false })

  // 5. 键盘全局监听
  const isTyping = (target: EventTarget | null) => {
    const el = target as HTMLElement | null
    if (!el) return false
    return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
  }

  const handleKeydown = (e: KeyboardEvent) => {
    if (!store.get().isOpen) return
    if (isTyping(e.target)) return
    if (e.key === 'Escape') {
      e.preventDefault()
      store.close()
    }
    else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      store.prev()
    }
    else if (e.key === 'ArrowRight') {
      e.preventDefault()
      store.next()
    }
  }

  rootDoc.addEventListener('keydown', handleKeydown)

  // 6. 状态中心响应
  store.subscribe((state, prev) => {
    // 打开/关闭状态切换
    if (state.isOpen !== prev.isOpen) {
      overlay.classList.toggle('active', state.isOpen)
      rootDoc.documentElement.classList.toggle('m115-viewer-locked', state.isOpen)
      if (state.isOpen) {
        accumulatedDelta = 0
        overlay.scrollTop = 0
        suppressWatermarks(rootDoc)
      }
      else {
        accumulatedDelta = 0
        preloader.cancel()
      }
    }

    // 邻居图片预加载
    if (state.isOpen && (state.currentIndex !== prev.currentIndex || state.items !== prev.items || !prev.isOpen)) {
      preloader.schedule(state.currentIndex, neighborUrl)
    }
  })

  return {
    open(items: ViewerItem[], startIndex: number) {
      store.open(items, startIndex)
    },
    destroy() {
      preloader.cancel()
      for (const fn of cleanups) {
        try {
          fn()
        }
        catch {
          // 忽略单项清理异常
        }
      }
      cleanups.length = 0
      rootDoc.removeEventListener('keydown', handleKeydown)
      rootDoc.documentElement.classList.remove('m115-viewer-locked')
      store.destroy()
      overlay.remove()
    },
  }
}
