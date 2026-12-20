/**
 * 新版网盘 · 网格视图「解压」悬浮按钮
 *
 * ## 只做一件事
 *
 * 115 新版**没有解压能力**（见 `unarchive-core.ts`）。列表侧由 `list-unarchive.ts`
 * 往行悬浮菜单里插「解压」；网格卡片原生只有勾选框与拖拽手柄，一点操作入口都没有，
 * 所以这里给**压缩包卡片**补一颗悬浮按钮，其余卡片一概不碰。
 *
 * 下载 / 播放 / 打开这些原生点两下（双击）或改走列表就能达成，不在这里重复堆按钮——
 * 按钮越少，卡片越安静，也越好摆位置。
 *
 * ## 位置怎么选（这一版的关键）
 *
 * 早期版本把菜单条贴在卡片右下角，正好压在文件名与大小上（用户实测截图）。
 * 现在只有一颗按钮，可以彻底避开文字区，规则是：
 *
 *   1. **绝对定位到封面区右下角**（不是卡片右下角）：封面区是 `.group > div.flex.justify-center`，
 *      它的底边正好是文字区的上沿，按钮贴它的右下角 = 永远不会盖住名字与大小；
 *   2. 小巧的文字按钮「解压」（13px、白底蓝字 + 蓝描边），**悬停卡片才浮现**，静止时卡片和原生
 *      一样干净；按钮本身**悬停不变色**（保持干净）；卡片被勾选或拖拽手柄被按住时隐藏；
 *
 * 文字区的下边距不动、封面区尺寸不动，所以排版零回流。
 *
 * ## 与「单击卡片直接打开」的配合
 *
 * `grid-open` 只把封面与文件名的单击当成「打开」，但按钮恰好定位在封面区内部。
 *   按钮是新插入的节点、不带原生类名，因此：
 *   1. 按钮带 `m115-grid-unarchive` 类，`GRID_OPEN_PASS_SELECTOR` 认得它；
 *   2. 按钮自身的 click / pointerdown / mousedown 一律截停，不落到 115 的选中逻辑上。
 *
 * 单实例约束与其它 modern 模块一致：重复 init 先停旧实例。
 */

import type { FidMapLoader } from './list-fid-map'
import { subscribeModernDom, type ModernDomSubscription } from './dom-observer-bus'
import {
  acquireUnarchiveRuntime,
  isArchiveNode,
  type UnarchiveRuntime,
} from './unarchive-core'

const BTN_ATTR = 'data-m115-grid-unarchive'
/** 同时写成类名：`grid-open` 的放行清单是常量字符串，认类名最稳 */
export const GRID_UNARCHIVE_CLASS = 'm115-grid-unarchive'
const CARD_SELECTOR = '.file-grid-item'
/** 封面区：`.group` 里包住缩略图/图标的那一层，它的底边就是文字区上沿 */
const COVER_SELECTOR = ':scope > .flex.justify-center'
/** CSS 用：不带 `:scope`。样式表里 `:scope` 等于 `:root`，拼进去整份规则全废 */
const COVER_CSS = '.flex.justify-center'
const GROUP_SELECTOR = ':scope > .group'
/** 在 group 里找按钮：`:scope` 只能出现一次，不能拿 COVER_SELECTOR 再拼一层 */
const BUTTON_SELECTOR = `:scope > .flex.justify-center > [${BTN_ATTR}]`
const STYLE_ID = 'm115-grid-unarchive-css'

export const GRID_UNARCHIVE_CSS = `
  .file-grid-item > .group > ${COVER_CSS} {
    position: relative;
  }
  /* 与悬停删除同款的 26px 磨砂圆形图标按钮：放在封面左下，删除按钮占右侧 */
  .file-grid-item > .group > ${COVER_CSS} > [${BTN_ATTR}] {
    position: absolute;
    left: 6px;
    bottom: 6px;
    z-index: 35;
    display: inline-flex !important;
    align-items: center;
    justify-content: center;
    width: 26px !important;
    height: 26px !important;
    margin: 0;
    /* 115 全局 button 重置带 3 个 ID 级权重，视觉属性必须 !important 才不被盖掉 */
    padding: 0 !important;
    border: 1px solid rgb(15 23 42 / 8%) !important;
    border-radius: 999px !important;
    background: rgb(255 255 255 / 92%) !important;
    color: #2777f8 !important;
    line-height: 0;
    cursor: pointer;
    box-shadow: 0 2px 6px rgb(15 23 42 / 16%);
    backdrop-filter: blur(6px);
    opacity: 0;
    transform: translateY(3px) scale(.94);
    pointer-events: none;
    transition: opacity .16s ease, transform .16s ease, background-color .16s ease, border-color .16s ease, box-shadow .16s ease;
  }
  .file-grid-item > .group > ${COVER_CSS} > [${BTN_ATTR}] > svg {
    width: 13px;
    height: 13px;
    display: block;
    pointer-events: none;
  }
  .m115-grid-action-label {
    position: absolute !important;
    width: 1px !important;
    height: 1px !important;
    padding: 0 !important;
    margin: -1px !important;
    overflow: hidden !important;
    clip: rect(0 0 0 0) !important;
    white-space: nowrap !important;
    border: 0 !important;
  }
  /* 悬停卡片 / 键盘聚焦 / 按钮自身聚焦时浮现 */
  .file-grid-item > .group:hover > ${COVER_CSS} > [${BTN_ATTR}],
  .file-grid-item > .group:focus-within > ${COVER_CSS} > [${BTN_ATTR}],
  .file-grid-item > .group > ${COVER_CSS} > [${BTN_ATTR}]:focus-visible {
    opacity: 1;
    transform: none;
    pointer-events: auto;
  }
  .file-grid-item > .group > ${COVER_CSS} > [${BTN_ATTR}]:hover {
    background: #eff6ff !important;
    border-color: rgb(39 119 248 / 28%) !important;
    box-shadow: 0 3px 9px rgb(15 23 42 / 20%);
  }
  /* 卡片被勾选（批量操作中）时按钮退场，不抢勾选态 */
  .file-grid-item > .group:has(input[type="checkbox"]:checked) > ${COVER_CSS} > [${BTN_ATTR}] {
    display: none;
  }
  /* 拖拽中让位：别抢手势 */
  .file-grid-item > .group:has(> .drag-handle:active) > ${COVER_CSS} > [${BTN_ATTR}] {
    display: none;
  }
`

/** 每张卡片注入状态（虚拟列表复用节点时靠它判断要不要补） */
const injectedCards = new WeakSet<HTMLElement>()

/**
 * 给一张卡片补「解压」按钮（导出供单测直接驱动）
 *
 * @returns 是否插入了按钮
 */
export function decorateGridCard(card: HTMLElement, doc: Document = document): boolean {
  const group = card.querySelector<HTMLElement>(GROUP_SELECTOR)
  if (!group) return false

  const existing = group.querySelector<HTMLElement>(BUTTON_SELECTOR)

  if (existing && !isArchiveNode(card)) {
    // 节点被虚拟列表复用成非压缩包：按钮必须摘掉，否则下一张卡会顶着别人的解压按钮
    existing.remove()
    injectedCards.delete(card)
    return true
  }

  if (!isArchiveNode(card)) {
    injectedCards.delete(card)
    return false
  }

  if (existing) return false

  const cover = group.querySelector<HTMLElement>(COVER_SELECTOR)
  if (!cover) return false

  const button = doc.createElement('button')
  button.type = 'button'
  button.setAttribute(BTN_ATTR, '1')
  button.classList.add(GRID_UNARCHIVE_CLASS)
  button.title = '解压到同名文件夹'
  button.setAttribute('aria-label', '解压到同名文件夹')

  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of [
    'M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z',
    'M12 22V12',
    'M3.29 7 12 12l8.71-5',
    'm7.5 4.27 9 5.15',
  ]) {
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    svg.appendChild(path)
  }
  const label = doc.createElement('span')
  label.className = 'm115-grid-action-label'
  label.textContent = '解压'
  button.appendChild(svg)
  button.appendChild(label)

  cover.appendChild(button)
  injectedCards.add(card)
  return true
}

export interface ModernGridUnarchiveOptions {
  loadFidMap: FidMapLoader
}

/**
 * 启动网格「解压」悬浮按钮
 *
 * @returns 清理函数（重复调用无副作用）
 */
export function initModernGridUnarchive(
  doc: Document = document,
  options: ModernGridUnarchiveOptions,
): () => void {
  const { loadFidMap } = options
  const runtime: UnarchiveRuntime = acquireUnarchiveRuntime({ doc, loadFidMap })

  let disposed = false
  let running = false
  let domSub: ModernDomSubscription | null = null
  let styleEl: HTMLStyleElement | null = null

  const ensureStyle = () => {
    if (doc.getElementById(STYLE_ID)) return
    styleEl = doc.createElement('style')
    styleEl.id = STYLE_ID
    styleEl.textContent = GRID_UNARCHIVE_CSS
    ;(doc.head ?? doc.documentElement)?.appendChild(styleEl)
  }

  const decorateAll = () => {
    if (disposed) return
    for (const card of doc.querySelectorAll<HTMLElement>(CARD_SELECTOR)) {
      decorateGridCard(card, doc)
    }
  }

  // 点击分发：绑在 doc 捕获阶段，卡片增删不用重绑
  const onClick = ((event: MouseEvent) => {
    if (disposed || event.button !== 0) return
    const target = event.target as Element | null
    const button = target?.closest?.(`[${BTN_ATTR}]`) as HTMLElement | null
    if (!button) return

    // 清单外的点击一律截停：既不给 115 的选中，也不给 grid-open 的「单击打开」
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()

    const card = button.closest<HTMLElement>(CARD_SELECTOR)
    if (card) void runtime.runOne(card)
  }) as EventListener

  const stopPress = ((event: Event) => {
    const target = event.target as Element | null
    if (!target?.closest?.(`[${BTN_ATTR}]`)) return
    event.stopPropagation()
    event.stopImmediatePropagation()
  }) as EventListener

  const start = () => {
    if (running) return
    running = true
    ensureStyle()
    decorateAll()
    domSub = subscribeModernDom(doc, () => decorateAll())
    domSub.schedule()
    doc.addEventListener('click', onClick, true)
    doc.addEventListener('mousedown', stopPress, true)
    doc.addEventListener('pointerdown', stopPress, true)
  }

  const stop = () => {
    if (!running) return
    running = false
    domSub?.unsubscribe()
    domSub = null
    doc.removeEventListener('click', onClick, true)
    doc.removeEventListener('mousedown', stopPress, true)
    doc.removeEventListener('pointerdown', stopPress, true)
    for (const button of doc.querySelectorAll(`[${BTN_ATTR}]`)) button.remove()
    styleEl?.remove()
    styleEl = null
    runtime.dispose()
  }

  start()

  return () => {
    disposed = true
    stop()
  }
}
