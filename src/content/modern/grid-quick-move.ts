/**
 * 新版网盘 · 网格卡片悬停快捷移动
 *
 * 卡片底部两角操作位：右下角固定删除，左下角原本只有压缩包的「解压」，
 * 其余卡片左下角空着。这里给非压缩包卡片补一颗「移动到…」图标按钮
 * （图标直接取 115 原生右键菜单「移动到…」同款 SVG，20×20 填充风格）。
 *
 * 压缩包左下角保留「解压」——移动压缩包仍可走右键菜单 / 更多；普通卡片点此按钮
 * 经后台 MAIN world 调卡片 fiber 上的原生 `handlers.on_move([file])`，
 * 打开的仍是 115 原生移动文件选择器，选择目标目录的逻辑完全由 115 接管。
 *
 * 单击拦截与删除一致：类名加入 grid-open 放行清单，自身监听器截停
 * click / pointerdown / mousedown，不触发卡片打开或选中。
 */

import { subscribeModernDom, type ModernDomSubscription } from './dom-observer-bus'
import { acquireGridHoverActionsStyle, getGridActionsContainer } from './grid-hover-actions'
import { isArchiveNode, showUnarchiveToast } from './unarchive-core'
import type { GridCardActionRequest, GridCardActionResponse } from '../../shared/messages'

export const GRID_MOVE_ATTR = 'data-m115-grid-move'
export const GRID_MOVE_CLASS = 'm115-grid-move'

const CARD_SELECTOR = '.file-grid-item'
const GROUP_SELECTOR = ':scope > .group'
const BUTTON_SELECTOR = `[${GRID_MOVE_ATTR}]`

/** 115 原生右键菜单「移动到…」同款图标（20×20，单路径填充） */
const GRID_MOVE_ICON_PATH = 'M16 2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 2H4v5h6.585L9.293 7.707l1.414-1.414L14.414 10l-3.707 3.707-1.414-1.414L10.585 11H4v5h12z'

export type GridCardActionRunner = (
  request: GridCardActionRequest,
) => Promise<GridCardActionResponse | null | undefined>

async function sendGridCardAction(
  request: GridCardActionRequest,
): Promise<GridCardActionResponse | null> {
  const runtime = typeof chrome !== 'undefined' ? chrome?.runtime : undefined
  if (!runtime?.sendMessage) return null
  try {
    const res = await runtime.sendMessage({
      type: 'GRID_CARD_ACTION',
      data: request,
    }) as GridCardActionResponse | null | undefined
    return res ?? null
  }
  catch {
    return null
  }
}

/**
 * 给一张非压缩包网格卡片补「移动到…」按钮（导出供单测直接驱动）
 *
 * 压缩包节点（含虚拟列表复用后变成压缩包）会把移动按钮摘掉，把左下角让给「解压」。
 *
 * @returns 是否插入了按钮
 */
export function decorateGridMoveButton(card: HTMLElement, doc: Document = document): boolean {
  const group = card.querySelector<HTMLElement>(GROUP_SELECTOR)
  if (!group) return false
  const existing = group.querySelector<HTMLElement>(BUTTON_SELECTOR)

  if (isArchiveNode(card)) {
    if (!existing) return false
    existing.remove()
    return true
  }

  if (existing) return false

  const button = doc.createElement('button')
  button.type = 'button'
  button.setAttribute(GRID_MOVE_ATTR, '1')
  button.classList.add(GRID_MOVE_CLASS)
  button.title = '移动到…'
  button.setAttribute('aria-label', '移动到…')

  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('aria-hidden', 'true')
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('fill', 'currentColor')
  path.setAttribute('fill-rule', 'nonzero')
  path.setAttribute('d', GRID_MOVE_ICON_PATH)
  svg.appendChild(path)
  button.appendChild(svg)

  const container = getGridActionsContainer(group, doc)
  container.insertBefore(button, container.firstElementChild)
  return true
}

export interface ModernGridQuickMoveOptions {
  /** 仅供测试注入；默认走 chrome.runtime.sendMessage → 后台 → MAIN world */
  runAction?: GridCardActionRunner
}

/**
 * 启动网格卡片悬停快捷移动
 *
 * @returns 清理函数（重复调用无副作用）
 */
export function initModernGridQuickMove(
  doc: Document = document,
  options: ModernGridQuickMoveOptions = {},
): () => void {
  const runAction: GridCardActionRunner = options.runAction ?? sendGridCardAction

  let disposed = false
  let running = false
  let domSub: ModernDomSubscription | null = null
  let lastFileId = ''
  let lastClickAt = 0
  const releaseStyle = acquireGridHoverActionsStyle(doc)

  const decorateAll = () => {
    if (disposed) return
    for (const card of doc.querySelectorAll<HTMLElement>(CARD_SELECTOR)) {
      decorateGridMoveButton(card, doc)
    }
  }

  const onClick = ((event: MouseEvent) => {
    if (disposed || event.button !== 0) return
    const target = event.target as Element | null
    const button = target?.closest?.(`[${GRID_MOVE_ATTR}]`) as HTMLElement | null
    if (!button) return

    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()

    const card = button.closest<HTMLElement>(CARD_SELECTOR)
    const fileId = card?.getAttribute('data-file-id') || ''
    if (!fileId) return

    const now = Date.now()
    if (fileId === lastFileId && now - lastClickAt < 350) return
    lastFileId = fileId
    lastClickAt = now

    void Promise.resolve(runAction({ action: 'move', fileId }))
      .catch(() => null)
      .then((res) => {
        if (disposed) return
        if (res && res.ok) return
        showUnarchiveToast(doc, {
          title: '移动入口未触发',
          detail: res && !res.ok ? res.error : '请重试',
          tone: 'warning',
        })
      })
  }) as EventListener

  const stopPress = ((event: Event) => {
    const target = event.target as Element | null
    if (!target?.closest?.(`[${GRID_MOVE_ATTR}]`)) return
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
    for (const button of doc.querySelectorAll(`[${GRID_MOVE_ATTR}]`)) button.remove()
    releaseStyle()
  }

  start()

  return () => {
    disposed = true
    stop()
  }
}
