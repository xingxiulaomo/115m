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
import { acquireGridHoverActionsStyle, getGridActionsContainer } from './grid-hover-actions'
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
const GROUP_SELECTOR = ':scope > .group'
const BUTTON_SELECTOR = `[${BTN_ATTR}]`

/**
 * 解压图标：直接取 115 原生「更多 → 文件筛选 → 压缩包」同一枚图标
 * （/icons/file-more-options/file_filter_zip.svg，14×14 带拉链文件夹轮廓）
 */
const GRID_UNARCHIVE_ICON_PATH = 'M5.156 1c.28 0 .715.175.805.397l.411.974h4.872c.97 0 1.756.738 1.756 1.648v7.334c0 .91-.786 1.647-1.756 1.647H2.756C1.786 13 1 12.262 1 11.353V1.798C1 1.333 1.428 1 1.988 1zM10 9.143h-.857a.43.43 0 0 0-.429.428v1.286c0 .237.192.429.429.429H10a.43.43 0 0 0 .429-.429V9.571A.43.43 0 0 0 10 9.143M10.422 7h-.415a.434.434 0 0 0-.436.426v.406c0 .229.195.425.436.425h.415c.234 0 .435-.19.435-.425v-.406A.434.434 0 0 0 10.422 7M9.136 5.286h-.415a.434.434 0 0 0-.435.425v.406c0 .23.195.426.435.426h.415c.235 0 .435-.19.435-.426v-.406a.434.434 0 0 0-.435-.425m1.286-1.715h-.415a.434.434 0 0 0-.436.426v.406c0 .23.195.426.436.426h.415a.435.435 0 0 0 .435-.426v-.406a.434.434 0 0 0-.435-.426'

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
  svg.setAttribute('viewBox', '0 0 14 14')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('fill', 'currentColor')
  path.setAttribute('fill-rule', 'evenodd')
  path.setAttribute('d', GRID_UNARCHIVE_ICON_PATH)
  svg.appendChild(path)
  button.appendChild(svg)

  // 与删除按钮共用封面右下角的磨砂胶囊；解压插到最左，删除保持在最右
  const container = getGridActionsContainer(cover, doc)
  container.insertBefore(button, container.firstElementChild)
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
  const releaseStyle = acquireGridHoverActionsStyle(doc)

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
    releaseStyle()
    runtime.dispose()
  }

  start()

  return () => {
    disposed = true
    stop()
  }
}
