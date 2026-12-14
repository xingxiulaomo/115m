/**
 * 新版网盘列表 · 悬浮菜单「115看图」入口
 *
 * 与「115播放」同一套注入方式：复刻原生条目（button + 右侧 1px 分割线），插在最左。
 * 只在**图片行**出现；点击后走 115 原生看图器（给需要原生缩放/旋转/下载的场景留口子）。
 *
 * 原生看图器由 pointerdown 触发，所以走 `openNativeImageViewer` 的双事件模拟，
 * 并带标记绕过我们自己的接管。
 */

import { openNativeImageViewer } from './image-viewer'
import { isImageRow } from './image-viewer'
import { normalizeMenuButtonTone, pickMenuEntry } from './native-menu-entry'
import { getModernSettings, subscribeModernSettings } from './settings'
import { subscribeModernDom, type ModernDomSubscription } from './dom-observer-bus'

const BTN_ATTR = 'data-m115-native-image'

function createDivider(doc: Document): HTMLElement {
  const divider = doc.createElement('div')
  divider.className = 'absolute right-0 top-1/2 transform -translate-y-1/2 bg-theme'
  divider.style.width = '1px'
  divider.style.height = '14px'
  return divider
}

/** 复刻原生菜单条目：`div.relative.flex.items-center` > button + 分割竖线 */
function buildButton(template: HTMLElement, doc: Document): HTMLElement {
  const wrapper = template.cloneNode(true) as HTMLElement
  wrapper.setAttribute(BTN_ATTR, '1')
  wrapper.setAttribute('title', '使用 115 原生看图器打开')
  wrapper.removeAttribute('data-menu-action')
  wrapper.removeAttribute('data-menu-label')

  const button = wrapper.querySelector('button')
  if (!button) return wrapper

  // 模板可能是原生的红色「删除」条目，颜色必须拉回常态蓝
  normalizeMenuButtonTone(button)

  const extras = Array.from(wrapper.children).filter(el => el !== button)
  const divider = extras.find(el => el.tagName === 'DIV') as HTMLElement | undefined
  for (const el of extras) {
    if (el !== divider) el.remove()
  }
  if (!divider) wrapper.appendChild(createDivider(doc))

  button.style.borderRadius = '4px 0 0 4px'
  button.setAttribute('title', '使用 115 原生看图器打开')

  const svg = button.querySelector('svg')
  if (svg) {
    svg.setAttribute('viewBox', '0 0 20 20')
    svg.innerHTML = '<path fill="#2777F8" fill-rule="nonzero" d="M10 3.6c-3.6 0-6.6 2.3-7.9 5.7a1 1 0 0 0 0 .7c1.3 3.5 4.3 5.8 7.9 5.8s6.6-2.3 7.9-5.8a1 1 0 0 0 0-.7C16.6 5.9 13.6 3.6 10 3.6zm0 9.6a3.9 3.9 0 1 1 0-7.8 3.9 3.9 0 0 1 0 7.8zm0-1.9a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"/>'
  }
  const label = button.querySelector('span')
  if (label) label.textContent = '115看图'

  return wrapper
}

type GroupImageState = { fid: string, shown: boolean }

function decorateGroup(
  group: HTMLElement,
  doc: Document,
  groupState: WeakMap<HTMLElement, GroupImageState>,
): boolean {
  const row = group.closest<HTMLElement>('[data-file-id]')
  const fid = row?.getAttribute('data-file-id') || ''
  const prev = groupState.get(group)
  const existing = group.querySelector<HTMLElement>(`[${BTN_ATTR}]`)

  if (prev && prev.fid === fid && (!prev.shown || existing)) {
    return false
  }

  const shouldShow = Boolean(row && isImageRow(row))

  if (existing) {
    existing.style.display = shouldShow ? '' : 'none'
    groupState.set(group, { fid, shown: shouldShow })
    return false
  }

  if (!shouldShow) {
    groupState.set(group, { fid, shown: false })
    return false
  }

  const template = pickMenuEntry(group)
  if (!template) return false

  const first = group.firstElementChild as HTMLElement | null
  const wrapper = buildButton(template, doc)
  group.insertBefore(wrapper, first)

  // 原来的第一个条目不再是最左，取消它的左圆角
  const firstButton = first?.querySelector('button') as HTMLElement | null
  if (firstButton) firstButton.style.borderRadius = '0'

  const button = wrapper.querySelector('button')
  button?.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    const currentRow = wrapper.closest<HTMLElement>('[data-file-id]')
    if (currentRow) openNativeImageViewer(currentRow, doc.defaultView ?? window)
  })
  button?.addEventListener('mousedown', (event) => {
    event.stopPropagation()
    event.stopImmediatePropagation()
  })

  groupState.set(group, { fid, shown: true })
  return true
}

export function initModernNativeImageMenu(doc: Document = document): () => void {
  let running = false
  let disposed = false
  let domSub: ModernDomSubscription | null = null
  let unsubscribe: (() => void) | null = null
  let bootTimer: ReturnType<typeof setTimeout> | null = null
  const groupState = new WeakMap<HTMLElement, GroupImageState>()

  const start = () => {
    if (running) return
    running = true
    domSub = subscribeModernDom(doc, (ctx) => {
      if (disposed || !running) return
      for (const group of ctx.getMenuGroups()) {
        decorateGroup(group, doc, groupState)
      }
    })
    bootTimer = setTimeout(() => domSub?.schedule(), 400)
    domSub.schedule()
  }

  const stop = () => {
    running = false
    domSub?.unsubscribe()
    domSub = null
    if (bootTimer) {
      clearTimeout(bootTimer)
      bootTimer = null
    }
    for (const el of doc.querySelectorAll(`[${BTN_ATTR}]`)) el.remove()
  }

  const apply = (enabled: boolean) => {
    if (enabled) start()
    else stop()
  }

  apply(getModernSettings().imageViewer)
  unsubscribe = subscribeModernSettings(settings => apply(settings.imageViewer))

  return () => {
    disposed = true
    unsubscribe?.()
    stop()
  }
}
