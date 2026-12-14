/**
 * 新版网盘列表 · 悬浮菜单快捷按钮（可配置）
 *
 * 把「更多」下拉里的常用功能（标签/备注/评分…）以按钮形式加进行悬浮菜单，
 * 并可隐藏不用的原生按钮（如分享）。设置见 `quickMenuHide` / `quickMenuExtra`。
 *
 * ## 为什么是「转发原生动作」而不是自研弹窗
 *
 * 「更多」下拉里每个条目都有稳定的 `data-menu-action`（标签=tag、备注=comment、
 * 评分=rating…，2026-11 实测枚举）。点击注入按钮时程序化复刻一次悬停：
 *
 *   1. 对该行「更多」派发 hover 序列 → 原生下拉渲染（React 合成 onMouseEnter）；
 *   2. 对目标条目派发完整鼠标事件序列（pointerdown→mousedown→…→click）
 *      → 原生弹窗打开 —— 实测单发 click 不够，必须完整序列。
 *
 * 弹窗、批量勾选上下文、保存逻辑 100% 是 115 自己的，改版兼容性最好。
 * 下拉闪现用 `html.m115-qm-forwarding` 期间隐藏下拉容器来抑制。
 *
 * 几个必须守住的点：
 *   - 下拉条目不在 `.file-list-item` 里（portal 到 body），找条目时按此区分；
 *   - 转发期间加互斥锁，连点不会叠出两个弹窗；
 *   - 注入按钮 click/mousedown 一律 stopPropagation，别让行选中/拖拽误触发。
 */

import {
  MAX_QUICK_MENU_EXTRA,
  QUICK_MENU_EXTRA_CATALOG,
  getModernSettings,
  subscribeModernSettings,
} from './settings'
import { normalizeMenuButtonTone, pickMenuEntry } from './native-menu-entry'
import { MODERN_MENU_GROUP_SELECTOR, subscribeModernDom } from './dom-observer-bus'

const BTN_ATTR = 'data-m115-quick'
const ACTION_ATTR = 'data-m115-quick-action'
/** 我们动过的原生条目（隐藏/恢复） */
const HIDDEN_ATTR = 'data-m115-quick-hidden'

/** 快捷按钮图标（24 viewBox 线条风，与原生蓝字协调），key = data-menu-action */
const EXTRA_ICONS: Record<string, string> = {
  tag: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r="0.6" fill="currentColor" stroke="none"/>',
  comment: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  rating: '<path d="M12 2l3.09 6.26L22 9.27l-5 4.87L18.18 21 12 17.77 5.82 21 7 14.14 2 9.27l6.91-1.01z"/>',
  copy: '<rect x="8" y="8" width="14" height="14" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  move_to: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/><path d="m12 10 4 4-4 4"/><path d="M16 14H8"/>',
  properties: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  generate_cover: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
  cover: '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L13 14l-4 1 1-4Z"/>',
  encrypt: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
}

const EXTRA_LABELS: Record<string, string> = Object.fromEntries(
  QUICK_MENU_EXTRA_CATALOG.map(entry => [entry.id, entry.label]),
)

/** 转发期间隐藏原生下拉容器（防闪现）；转发结束立即摘掉 */
const FORWARD_STYLE_ID = 'm115-quick-menu-forward-style'
const FORWARD_CSS = 'html.m115-qm-forwarding div.fixed.bg-white.rounded-lg{visibility:hidden!important}'

function ensureForwardStyle(doc: Document): void {
  if (doc.getElementById(FORWARD_STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = FORWARD_STYLE_ID
  style.textContent = FORWARD_CSS
  doc.head.appendChild(style)
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** React 据冒泡的 mouseover 合成 onMouseEnter；mouseleave 用于收尾关闭下拉 */
function fireHover(el: Element, enter: boolean): void {
  // 不带 view：jsdom 拒绝非自身 Window，而浏览器里 React 合成事件不读它
  el.dispatchEvent(new MouseEvent(enter ? 'mouseover' : 'mouseout', { bubbles: true, cancelable: true }))
  el.dispatchEvent(new MouseEvent(enter ? 'mouseenter' : 'mouseleave', { cancelable: true }))
}

/**
 * 完整鼠标按压序列。实测只发 `click` 原生不响应（弹窗不开），必须全序列。
 * jsdom 没有 PointerEvent，降级成 MouseEvent。
 */
function firePress(el: HTMLElement): void {
  const rect = el.getBoundingClientRect()
  const opts: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    clientX: rect.x + rect.width / 2,
    clientY: rect.y + rect.height / 2,
    button: 0,
  }
  const make = (type: string) => type.startsWith('pointer') && typeof PointerEvent === 'function'
    ? new PointerEvent(type, opts)
    : new MouseEvent(type, opts)
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    el.dispatchEvent(make(type))
  }
}

/** 找该行悬浮组里的「更多」按钮（原生兜底入口，转发锚点） */
function findMoreButton(group: HTMLElement): HTMLElement | undefined {
  const buttons = Array.from(group.querySelectorAll<HTMLElement>('button'))
  return buttons.find(button => button.textContent?.trim() === '更多') ?? buttons.at(-1)
}

/** 找「更多」下拉里的目标条目（下拉 portal 在 body，不在任何行内） */
function findDropdownItem(doc: Document, action: string): HTMLElement | undefined {
  return Array.from(doc.querySelectorAll<HTMLElement>(`button[data-menu-action="${action}"]`))
    .find(button => !button.closest('.file-list-item'))
}

/**
 * 把一次点击转发给「更多」下拉里的原生动作。
 *
 * 流程：标记转发中 → hover 行与「更多」→ 等下拉条目出现（≤800ms）
 * → 完整按压序列 → 稍等弹窗接管 → 摘标记并派发 leave 收尾。
 * 目标动作在该行类型上不存在（如文件夹没有「生成封面」）时静默结束。
 */
async function forwardToNative(group: HTMLElement, action: string, doc: Document): Promise<void> {
  const more = findMoreButton(group)
  if (!more) return

  const html = doc.documentElement
  html.classList.add('m115-qm-forwarding')
  try {
    const row = group.closest('.file-list-item')
    if (row) fireHover(row, true)
    await wait(120)
    fireHover(more, true)

    // 下拉渲染是异步帧，轮询等目标条目
    let item: HTMLElement | undefined
    for (let i = 0; i < 50 && !item; i++) {
      item = findDropdownItem(doc, action)
      if (!item) await wait(16)
    }
    if (item) {
      firePress(item)
      await wait(100)
    }
    fireHover(more, false)
    if (row) fireHover(row, false)
  }
  finally {
    html.classList.remove('m115-qm-forwarding')
  }
}

/**
 * 复刻原生菜单条目：`div.relative.flex.items-center` > button + 分割竖线。
 * 模板优先用被隐藏的「分享」条目（反正要藏），没有再退回 pickMenuEntry 的「下载」。
 */
function buildEntry(template: HTMLElement, action: string, label: string): HTMLElement {
  const wrapper = template.cloneNode(true) as HTMLElement
  wrapper.setAttribute(BTN_ATTR, '1')
  wrapper.setAttribute(ACTION_ATTR, action)
  wrapper.setAttribute('title', label)
  wrapper.removeAttribute('data-menu-action')
  wrapper.removeAttribute('data-menu-label')
  wrapper.removeAttribute(HIDDEN_ATTR)
  wrapper.style.display = ''

  const button = wrapper.querySelector('button')
  if (!button) return wrapper

  // 模板可能是红色「删除」条目，颜色拉回常态蓝
  normalizeMenuButtonTone(button)
  button.setAttribute('title', label)
  // 落在组中间，不承担首尾圆角
  button.style.borderRadius = '0'

  const svg = button.querySelector('svg')
  if (svg) {
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.style.color = '#2777F8'
    svg.innerHTML = `<g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${EXTRA_ICONS[action] ?? ''}</g>`
  }
  const text = button.querySelector('span')
  if (text) text.textContent = label

  return wrapper
}

export interface QuickMenuConfig {
  hide: Set<string>
  wanted: string[]
  sig: string
}

interface GroupQuickMenuState {
  sig: string
  childCount: number
  firstEl: Element | null
}

const reconciledGroups = new WeakMap<HTMLElement, GroupQuickMenuState>()

export function resolveQuickMenuConfig(): QuickMenuConfig {
  const { quickMenuHide, quickMenuExtra } = getModernSettings()
  const wanted = quickMenuExtra.slice(0, MAX_QUICK_MENU_EXTRA)
  return {
    hide: new Set(quickMenuHide),
    wanted,
    sig: `${quickMenuHide.join(',')}|${wanted.join(',')}`,
  }
}

/**
 * 按当前设置对一个悬浮组做调和（导出供单测直接驱动）：
 *   - 隐藏/恢复名单内的原生条目（打我们自己的标记，重渲染后补得回来）；
 *   - 注入的快捷按钮按 `quickMenuExtra` 增删，位置固定在「分享」槽位
 *     （下载之后）——宽度和原生持平，行宽不会被挤爆。
 */
export function applyQuickMenuToGroup(group: HTMLElement, resolved?: QuickMenuConfig): void {
  const cfg = resolved ?? resolveQuickMenuConfig()
  const prevState = reconciledGroups.get(group)
  if (
    prevState
    && prevState.sig === cfg.sig
    && prevState.childCount === group.childElementCount
    && prevState.firstEl === group.firstElementChild
  ) {
    return
  }

  const { hide, wanted } = cfg

  // ---- 1. 原生条目：隐藏 / 恢复 ----
  for (const el of Array.from(group.children)) {
    const action = el.getAttribute?.('data-menu-action')
    if (!action || el.getAttribute(BTN_ATTR)) continue
    const entry = el as HTMLElement
    if (hide.has(action)) {
      entry.style.display = 'none'
      entry.setAttribute(HIDDEN_ATTR, '1')
    }
    else if (entry.getAttribute(HIDDEN_ATTR) === '1') {
      entry.style.display = ''
      entry.removeAttribute(HIDDEN_ATTR)
    }
  }

  // ---- 2. 注入条目：调和到 wanted ----
  const existing = new Map<string, HTMLElement>()
  group.querySelectorAll<HTMLElement>(`[${BTN_ATTR}]`).forEach((entry) => {
    const action = entry.getAttribute(ACTION_ATTR) || ''
    if (wanted.includes(action)) {
      existing.set(action, entry)
      entry.style.display = ''
    }
    else {
      // 避免 remove() 导致 React 在虚拟滚动/协调时抛 removeChild 异常
      entry.style.display = 'none'
    }
  })

  // 锚点：分享条目（可能已被隐藏，占位仍在）→ 下载条目 → 组头
  const template = group.querySelector<HTMLElement>('[data-menu-action="share"]')
    ?? pickMenuEntry(group)
  if (!template) return
  const anchor = template.getAttribute('data-menu-action') === 'share'
    ? template
    : (group.querySelector<HTMLElement>('[data-menu-action="download"]') ?? template)
  let point: Element = anchor

  for (const action of wanted) {
    if (existing.has(action)) continue
    const label = EXTRA_LABELS[action]
    if (!label) continue
    const entry = buildEntry(template, action, label)
    // 顺序追加：锚点跟着前移，保证 wanted 顺序即按钮从左到右顺序
    point.after(entry)
    point = entry
  }

  reconciledGroups.set(group, {
    sig: cfg.sig,
    childCount: group.childElementCount,
    firstEl: group.firstElementChild,
  })
}

/** 收尾：摘掉注入条目与隐藏标记（停用/调试用） */
export function resetQuickMenu(doc: Document = document): void {
  doc.querySelectorAll(`[${BTN_ATTR}]`).forEach(entry => entry.remove())
  doc.querySelectorAll(`[${HIDDEN_ATTR}="1"]`).forEach((el) => {
    const entry = el as HTMLElement
    entry.style.display = ''
    entry.removeAttribute(HIDDEN_ATTR)
  })
}

export function initModernQuickMenu(doc: Document = document): () => void {
  ensureForwardStyle(doc)

  let disposed = false

  /** 转发互斥锁：连点不叠弹窗 */
  let forwarding = false

  // 点击转发（事件委托到 doc，注入条目增删不用重绑）
  const onClick = ((event: MouseEvent) => {
    const target = event.target as HTMLElement | null
    const entry = target?.closest?.(`[${BTN_ATTR}]`) as HTMLElement | null
    if (!entry || forwarding || disposed) return
    const group = entry.closest<HTMLElement>(MODERN_MENU_GROUP_SELECTOR)
    const action = entry.getAttribute(ACTION_ATTR)
    if (!group || !action) return

    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    forwarding = true
    void forwardToNative(group, action, doc).finally(() => {
      forwarding = false
    })
  }) as EventListener

  // 按住时的选中/拖拽别被误触发（与「115播放」入口同款防护）
  const onMouseDown = ((event: MouseEvent) => {
    const target = event.target as HTMLElement | null
    if (!target?.closest?.(`[${BTN_ATTR}]`)) return
    event.stopPropagation()
    event.stopImmediatePropagation()
  }) as EventListener

  doc.addEventListener('click', onClick, true)
  doc.addEventListener('mousedown', onMouseDown, true)

  const domSub = subscribeModernDom(doc, (ctx) => {
    if (disposed) return
    const groups = ctx.getMenuGroups()
    if (!groups.length) return
    const cfg = resolveQuickMenuConfig()
    for (const group of groups) {
      applyQuickMenuToGroup(group, cfg)
    }
  })
  // 设置变更后重新调和（增删快捷按钮/改隐藏名单都会走到这）
  const unsubscribe = subscribeModernSettings(() => domSub.schedule())
  domSub.schedule()

  return () => {
    disposed = true
    doc.removeEventListener('click', onClick, true)
    doc.removeEventListener('mousedown', onMouseDown, true)
    domSub.unsubscribe()
    unsubscribe()
  }
}
