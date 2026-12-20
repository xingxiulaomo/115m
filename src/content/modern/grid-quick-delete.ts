/**
 * 新版网盘 · 网格卡片悬停快捷删除
 *
 * 115 网格卡片自带的悬浮操作栏是 5 颗 14px 纯图标（下载/分享/移动/重命名/更多），
 * 删除藏在「更多」悬浮下拉里；列表模式悬浮菜单有明确文字的按钮，删除更直接。
 *
 * 这里在每张卡片的封面区左下角补一颗「删除」胶囊（与右下角「解压」同规格），
 * 点击不自己调删除接口，而是经后台 MAIN world 调卡片 fiber 上的原生
 * `handlers.on_delete([file])` —— 弹出 115 自己的删除确认框（30 天回收站可恢复），
 * 确认后的删除与列表刷新全部由 115 原生链路完成。
 *
 * 列表那种完整文字悬浮菜单无法直接搬进 122px 宽的网格卡片（卡片 `.group` 还是
 * overflow:hidden），所以这里沿用「胶囊入口 + 原生确认框」的轻量做法；
 * 勾选多选或拖拽时按钮隐藏，避免与批量操作/拖拽手势冲突。
 *
 * 单击拦截：按钮在封面区热区内，类名已加入 grid-open 放行清单，且自身监听器
 * 截停 click / pointerdown / mousedown，不会被「单击打开」代理成双击打开卡片。
 */

import quickDeleteCss from './grid-quick-delete.css?inline'
import { subscribeModernDom, type ModernDomSubscription } from './dom-observer-bus'
import { showUnarchiveToast } from './unarchive-core'
import type { GridCardActionRequest, GridCardActionResponse } from '../../shared/messages'

export const GRID_DELETE_ATTR = 'data-m115-grid-delete'
export const GRID_DELETE_CLASS = 'm115-grid-delete'
export const GRID_DELETE_STYLE_ID = 'm115-grid-delete-css'

const CARD_SELECTOR = '.file-grid-item'
const GROUP_SELECTOR = ':scope > .group'
const COVER_SELECTOR = ':scope > .flex.justify-center'
const BUTTON_SELECTOR = `:scope > [${GRID_DELETE_ATTR}]`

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
 * 给一张网格卡片补「删除」胶囊（导出供单测直接驱动）
 *
 * @returns 是否插入了按钮
 */
export function decorateGridDeleteButton(card: HTMLElement, doc: Document = document): boolean {
  const group = card.querySelector<HTMLElement>(GROUP_SELECTOR)
  if (!group) return false
  const cover = group.querySelector<HTMLElement>(COVER_SELECTOR)
  if (!cover) return false
  if (cover.querySelector(BUTTON_SELECTOR)) return false

  const button = doc.createElement('button')
  button.type = 'button'
  button.setAttribute(GRID_DELETE_ATTR, '1')
  button.classList.add(GRID_DELETE_CLASS)
  button.title = '删除'
  button.setAttribute('aria-label', '删除')

  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of [
    'M3 6h18',
    'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6',
    'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2',
    'M10 11v6',
    'M14 11v6',
  ]) {
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    svg.appendChild(path)
  }
  const label = doc.createElement('span')
  label.className = 'm115-grid-action-label'
  label.textContent = '删除'
  button.appendChild(svg)
  button.appendChild(label)
  cover.appendChild(button)
  return true
}

export interface ModernGridQuickDeleteOptions {
  /** 仅供测试注入；默认走 chrome.runtime.sendMessage → 后台 → MAIN world */
  runAction?: GridCardActionRunner
}

/**
 * 启动网格卡片悬停快捷删除
 *
 * @returns 清理函数（重复调用无副作用）
 */
export function initModernGridQuickDelete(
  doc: Document = document,
  options: ModernGridQuickDeleteOptions = {},
): () => void {
  const runAction: GridCardActionRunner = options.runAction ?? sendGridCardAction

  let disposed = false
  let running = false
  let domSub: ModernDomSubscription | null = null
  let styleEl: HTMLStyleElement | null = null
  let lastFileId = ''
  let lastClickAt = 0

  const ensureStyle = () => {
    if (styleEl || doc.getElementById(GRID_DELETE_STYLE_ID)) return
    styleEl = doc.createElement('style')
    styleEl.id = GRID_DELETE_STYLE_ID
    styleEl.textContent = quickDeleteCss
    ;(doc.head ?? doc.documentElement)?.appendChild(styleEl)
  }

  const decorateAll = () => {
    if (disposed) return
    for (const card of doc.querySelectorAll<HTMLElement>(CARD_SELECTOR)) {
      decorateGridDeleteButton(card, doc)
    }
  }

  const onClick = ((event: MouseEvent) => {
    if (disposed || event.button !== 0) return
    const target = event.target as Element | null
    const button = target?.closest?.(`[${GRID_DELETE_ATTR}]`) as HTMLElement | null
    if (!button) return

    // 清单外的点击一律截停：既不给 115 的选中，也不给 grid-open 的「单击打开」
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()

    const card = button.closest<HTMLElement>(CARD_SELECTOR)
    const fileId = card?.getAttribute('data-file-id') || ''
    if (!fileId) return

    // 连点保护：原生确认框弹出前 350ms 内的重复点击不重复触发
    const now = Date.now()
    if (fileId === lastFileId && now - lastClickAt < 350) return
    lastFileId = fileId
    lastClickAt = now

    void Promise.resolve(runAction({ action: 'delete', fileId }))
      .catch(() => null)
      .then((res) => {
        if (disposed) return
        if (res && res.ok) return
        showUnarchiveToast(doc, {
          title: '删除入口未触发',
          detail: res && !res.ok ? res.error : '请重试',
          tone: 'warning',
        })
      })
  }) as EventListener

  const stopPress = ((event: Event) => {
    const target = event.target as Element | null
    if (!target?.closest?.(`[${GRID_DELETE_ATTR}]`)) return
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
    for (const button of doc.querySelectorAll(`[${GRID_DELETE_ATTR}]`)) button.remove()
    styleEl?.remove()
    styleEl = null
  }

  start()

  return () => {
    disposed = true
    stop()
  }
}
