/**
 * 网格模式 · 视图切换左侧的「原生 / 大图」尺寸胶囊
 *
 * 位置：原生 `[data-netdisk-view]` 列表/网格切换器的**同一行左侧空白区**，
 * 绝对定位、垂直居中，不做任何布局占位——切换器位置不动，标签行 / 面包屑也不下移。
 * 只在网格模式出现，切回列表随网格节点一起消失。
 *
 * 为什么不是切换器正下方：
 *   下方紧贴标签行与面包屑，悬浮会压住内容；想不压就只能强加一条高度带，
 *   又会让整个头部多出一行。同一行左侧是工具栏唯一的空白区，零位移零遮挡。
 *
 * 数据：读写 ModernSettings.gridCardSize，与设置面板是同一个键；
 * 封面 `_200` / `_800` 的升级由 grid-cover 订阅设置后自行处理，这里不重复实现。
 * 网格模式判定：有 `.file-grid-item` 即为网格；空目录回退看文件区域 `display: grid`。
 */

import pillCss from './grid-size-pill.css?inline'
import { subscribeModernDom, type ModernDomSubscription } from './dom-observer-bus'
import {
  getModernSettings,
  GRID_CARD_SIZE_IDS,
  GRID_CARD_SIZES,
  subscribeModernSettings,
  updateModernSettings,
  type GridCardSize,
} from './settings'

export const GRID_SIZE_PILL_ATTR = 'data-m115-grid-size-pill'
export const GRID_SIZE_ANCHOR_ATTR = 'data-m115-grid-size-anchor'
export const GRID_SIZE_STYLE_ID = 'm115-modern-grid-size-pill-css'
export const GRID_SIZE_PILL_CLASS = 'm115-grid-size-pill'
export const GRID_SIZE_BTN_CLASS = 'm115-grid-size-btn'

const GRID_ITEM_SELECTOR = '.file-grid-item'
const GRID_AREA_SELECTOR = '[aria-label="网盘文件区域"]'
const VIEW_TOGGLE_SELECTOR = '[data-netdisk-view]'
const TOOLBAR_SELECTOR = '[data-netdisk-toolbar]'

/** 网格模式判定：有卡片必有网格；空目录回退看文件区域的 computed display */
export function isModernGridMode(doc: Document): boolean {
  if (doc.querySelector(GRID_ITEM_SELECTOR)) return true
  const area = doc.querySelector<HTMLElement>(GRID_AREA_SELECTOR)
  if (!area) return false
  const display = doc.defaultView?.getComputedStyle(area).display ?? area.style.display
  return display === 'grid'
}

/**
 * 启动「原生 / 大图」尺寸胶囊
 *
 * @returns 清理函数（重复调用无副作用）
 */
export function initModernGridSizePill(doc: Document = document): () => void {
  let disposed = false
  let styleEl: HTMLStyleElement | null = null
  let domSub: ModernDomSubscription | null = null
  let unsubSettings: (() => void) | null = null
  let pill: HTMLDivElement | null = null
  const buttons = new Map<GridCardSize, HTMLButtonElement>()

  /** 当前锚点（视图切换器） */
  let anchor: HTMLElement | null = null

  const ensureStyle = () => {
    if (styleEl) return
    if (doc.getElementById(GRID_SIZE_STYLE_ID)) return
    styleEl = doc.createElement('style')
    styleEl.id = GRID_SIZE_STYLE_ID
    styleEl.textContent = pillCss
    ;(doc.head ?? doc.documentElement)?.appendChild(styleEl)
  }

  const renderActive = () => {
    const current = getModernSettings().gridCardSize
    for (const [id, button] of buttons) {
      const active = id === current
      button.classList.toggle('is-active', active)
      button.setAttribute('aria-pressed', String(active))
    }
  }

  const buildPill = (): HTMLDivElement => {
    const el = doc.createElement('div')
    el.className = GRID_SIZE_PILL_CLASS
    el.setAttribute(GRID_SIZE_PILL_ATTR, '1')
    el.setAttribute('role', 'group')
    el.setAttribute('aria-label', '卡片尺寸')

    for (const id of GRID_CARD_SIZE_IDS) {
      const button = doc.createElement('button')
      button.type = 'button'
      button.className = GRID_SIZE_BTN_CLASS
      button.dataset.size = id
      button.textContent = GRID_CARD_SIZES[id].label
      button.title = id === 'large' ? '大图卡片（自动使用高清封面）' : '原生卡片尺寸'

      button.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (getModernSettings().gridCardSize === id) return
        updateModernSettings({ gridCardSize: id })
        renderActive()
      })

      buttons.set(id, button)
      el.appendChild(button)
    }
    return el
  }

  /** 移出文档并清掉锚点属性（切回列表或销毁时） */
  const teardown = () => {
    pill?.remove()
    anchor?.removeAttribute(GRID_SIZE_ANCHOR_ATTR)
    anchor = null
  }

  const findViewGroup = (): HTMLElement | null => {
    const button = doc.querySelector<HTMLElement>(VIEW_TOGGLE_SELECTOR)
    const group = button?.parentElement ?? null
    if (!group || !group.closest(TOOLBAR_SELECTOR)) return null
    return group
  }

  const sync = () => {
    if (disposed) return
    if (!isModernGridMode(doc)) {
      teardown()
      return
    }

    const group = findViewGroup()
    if (!group) {
      teardown()
      return
    }

    ensureStyle()
    if (!pill) pill = buildPill()

    if (anchor !== group) {
      anchor?.removeAttribute(GRID_SIZE_ANCHOR_ATTR)
      anchor = group
    }
    group.setAttribute(GRID_SIZE_ANCHOR_ATTR, '1')

    if (pill.parentElement !== group) group.appendChild(pill)
    renderActive()
  }

  domSub = subscribeModernDom(doc, () => sync())
  unsubSettings = subscribeModernSettings(() => renderActive())

  sync()
  domSub.schedule()

  return () => {
    disposed = true
    unsubSettings?.()
    unsubSettings = null
    domSub?.unsubscribe()
    domSub = null
    teardown()
    pill = null
    buttons.clear()
    styleEl?.remove()
    styleEl = null
  }
}
