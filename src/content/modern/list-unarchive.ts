/**
 * 新版网盘列表 · 压缩包解压
 *
 * 115 新版页面**本身没有解压功能**（整页无「解压」字样，行菜单只有
 * 下载/分享/移动到/重命名/置顶/星标/删除/更多），所以这是补一个平台缺失的能力，
 * 而不是接管原生行为。
 *
 * 接口层在 `shared/unarchive/api.ts`，新旧两版共用：
 * 新版的核心文件接口仍是 `webapi.115.com/files`，与旧版同一条。
 *
 * 本文件只管**入口长什么样**（运行时在 `unarchive-core.ts`，与网格共用同一把锁）：
 *   1. 压缩包行悬浮菜单第一项「解压」（单文件）
 *   2. 勾选后顶部批量条最左「批量解压」（多文件，与旧版位置一致；列表行与网格卡片都认）
 */

import { type FidMapLoader } from './list-fid-map'
import { normalizeMenuButtonTone, pickMenuEntry } from './native-menu-entry'
import { subscribeModernDom } from './dom-observer-bus'
import {
  acquireUnarchiveRuntime,
  askUnarchivePassword,
  getNodeFileName,
  isArchiveNode,
  showUnarchiveToast,
  type UnarchiveRuntime,
} from './unarchive-core'

const ENTRY_ATTR = 'data-m115-unarchive'
const BATCH_ENTRY_ID = 'm115-modern-batch-unarchive'
/** 勾选后的顶部批量条（React 渲染，会随选择变化重建） */
const BATCH_BAR_SELECTOR = 'div.absolute.top-0.left-0.right-0.bg-white, div.absolute[class*="z-10"]'
/**
 * 勾选框宿主：列表行与网格卡片都要认
 *
 * 网格卡片（`.file-grid-item`）的勾选框在 `.group > div.absolute.z-20` 里，同样能
 * `closest('[data-file-id]')` 回到卡片节点，所以批量解压在两种视图下是同一套逻辑。
 */
const CHECKED_BOX_SELECTOR = '.file-list-item input[type="checkbox"]:checked, .file-grid-item input[type="checkbox"]:checked'

/** 解压图标（lucide package-open，线条与原生菜单图标同一套语言） */
export const UNARCHIVE_ICON = '<path fill="currentColor" d="M12 3 4 7v10l8 4 8-4V7l-8-4Zm6.5 5.2-6 3-6-3L12 5.3l6.5 2.9ZM6 13.2l5 2.5v4l-5-2.5v-4Zm7 6.5v-4l5-2.5v4l-5 2.5Z"/>'

// ---------------------------------------------------------------------------
// 兼容旧出口：压缩包判定与 Toast 已挪进 unarchive-core（列表 / 网格共用一套）
// ---------------------------------------------------------------------------

/** 压缩包判定：文件名后缀为主，图标为兜底（115 有些视图不显示扩展名） */
export const isArchiveRow = isArchiveNode

/** 行通知（蓝白原生风），实现在 unarchive-core，与网格共用 */
export const showToast = showUnarchiveToast

/** 密码输入框（列表 / 网格共用） */
export const askPassword = askUnarchivePassword

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

export interface ModernUnarchiveOptions {
  loadFidMap: FidMapLoader
}

/**
 * 改按钮文字。
 *
 * 两种原生按钮结构不一样：
 *   - 行内菜单：`<button><svg/><span>下载</span></button>`
 *   - 顶部批量条：`<button><span><svg/></span>下载</button>`（文字是裸文本节点）
 * 直接改 `querySelector('span')` 会把批量条的图标容器当成文字容器，
 * 结果渲染成「批量解压下载」。这里统一成「保留图标 + 一个文字容器」。
 */
export function setButtonLabel(button: HTMLElement, text: string): void {
  for (const node of Array.from(button.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) button.removeChild(node)
  }

  const spans = Array.from(button.querySelectorAll(':scope > span'))
  const textSpan = spans.find(span => !span.querySelector('svg'))
  if (textSpan) {
    textSpan.textContent = text
    return
  }

  const span = button.ownerDocument.createElement('span')
  span.textContent = text
  button.appendChild(span)
}

function createDivider(doc: Document): HTMLElement {
  const divider = doc.createElement('div')
  divider.className = 'absolute right-0 top-1/2 transform -translate-y-1/2 bg-theme'
  divider.style.width = '1px'
  divider.style.height = '14px'
  return divider
}

/** 复刻原生菜单条目：`div.relative.flex.items-center` > button + 分割竖线 */
export function buildMenuEntry(template: HTMLElement, doc: Document): HTMLElement {
  const wrapper = template.cloneNode(true) as HTMLElement
  wrapper.setAttribute(ENTRY_ATTR, '1')
  wrapper.setAttribute('title', '解压到同名文件夹')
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
  button.setAttribute('title', '解压到同名文件夹')

  const svg = button.querySelector('svg')
  if (svg) {
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.innerHTML = `<g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">${UNARCHIVE_ICON}</g>`
    svg.style.color = '#2777F8'
  }
  setButtonLabel(button, '解压')

  return wrapper
}

export function initModernListUnarchive(doc: Document, options: ModernUnarchiveOptions): () => void {
  const { loadFidMap } = options
  let disposed = false

  // 运行时是单例：列表与网格共用同一把锁 / 同一份进度 Toast
  const runtime: UnarchiveRuntime = acquireUnarchiveRuntime({ doc, loadFidMap })

  /** 勾选集合里的全部行 / 卡片（去重，双层同名行只算一次） */
  const collectCheckedRows = (): HTMLElement[] => {
    const rows: HTMLElement[] = []
    for (const box of doc.querySelectorAll<HTMLElement>(CHECKED_BOX_SELECTOR)) {
      const row = box.closest<HTMLElement>('[data-file-id]')
      if (row && !rows.includes(row)) rows.push(row)
    }
    return rows
  }

  const collectCheckedArchives = (): HTMLElement[] => collectCheckedRows().filter(isArchiveRow)

  const rowMenuState = new WeakMap<HTMLElement, { fid: string, shown: boolean }>()

  /** 压缩包行的悬浮菜单：把「解压」插到最左（支持虚拟列表行复用） */
  const decorateRowMenu = (group: HTMLElement): boolean => {
    const row = group.closest<HTMLElement>('[data-file-id]')
    const fid = row?.getAttribute('data-file-id') || ''
    const prev = rowMenuState.get(group)
    const existing = group.querySelector<HTMLElement>(`[${ENTRY_ATTR}]`)

    if (prev && prev.fid === fid && (!prev.shown || existing)) {
      return false
    }

    const shouldShow = Boolean(row && isArchiveRow(row))

    if (existing) {
      existing.style.display = shouldShow ? '' : 'none'
      rowMenuState.set(group, { fid, shown: shouldShow })
      return false
    }

    if (!shouldShow) {
      rowMenuState.set(group, { fid, shown: false })
      return false
    }

    const template = pickMenuEntry(group)
    if (!template) return false

    const first = group.firstElementChild as HTMLElement | null
    const entry = buildMenuEntry(template, doc)
    group.insertBefore(entry, first)

    // 原来的第一条不再是最左，取消它的左圆角
    const firstButton = first?.querySelector('button') as HTMLElement | null
    if (firstButton) firstButton.style.borderRadius = '0'

    const button = entry.querySelector('button')
    button?.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      const currentRow = entry.closest<HTMLElement>('[data-file-id]')
      if (currentRow) void runtime.runOne(currentRow)
    })
    button?.addEventListener('pointerdown', (event) => {
      event.stopPropagation()
      event.stopImmediatePropagation()
    })

    rowMenuState.set(group, { fid, shown: true })
    return true
  }

  /**
   * 勾选后的顶部批量条：把「批量解压」插到最左
   *
   * **只有勾选的全是压缩包时**才出现。顶部批量条是勾选任何文件/文件夹都会出现的公共条，
   * 所以判断不能是「有勾选」也不能是「勾选里含压缩包」——后者在「文件夹 + 压缩包」混选时
   * 仍然会冒出按钮，而批量解压对文件夹/视频没有意义。
   */
  const decorateBatchBar = (): void => {
    const checked = collectCheckedRows()
    const allArchives = checked.length > 0 && checked.every(isArchiveRow)
    const existing = doc.getElementById(BATCH_ENTRY_ID)
    if (!allArchives) {
      if (existing) existing.style.display = 'none'
      return
    }

    if (existing) {
      existing.style.display = ''
      return
    }

    for (const bar of doc.querySelectorAll<HTMLElement>(BATCH_BAR_SELECTOR)) {
      if (!/已选中/.test(bar.textContent || '')) continue
      if (bar.querySelector(`#${BATCH_ENTRY_ID}`)) continue

      const buttonGroup = Array.from(bar.querySelectorAll<HTMLElement>('div.flex.items-center.bg-white'))
        .find(group => group.querySelector('button'))
      if (!buttonGroup) continue

      const template = pickMenuEntry(buttonGroup)
      if (!template) continue

      const entry = template.cloneNode(true) as HTMLElement
      entry.id = BATCH_ENTRY_ID
      entry.classList.add('m115-batch-unarchive-entry')
      entry.removeAttribute('data-menu-action')
      entry.removeAttribute('data-menu-label')

      const button = entry.querySelector('button')
      if (!button) continue
      normalizeMenuButtonTone(button)
      button.setAttribute('title', '解压所有勾选的压缩包到同名文件夹')

      const svg = button.querySelector('svg')
      if (svg) {
        svg.setAttribute('viewBox', '0 0 24 24')
        svg.setAttribute('fill', 'none')
        svg.innerHTML = `<g fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">${UNARCHIVE_ICON}</g>`
        svg.style.color = '#2777F8'
      }
      setButtonLabel(button, '批量解压')

      button.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        const rows = collectCheckedArchives()
        if (!rows.length) {
          showToast(doc, { title: '勾选里没有压缩包', detail: '这个功能只处理 .zip / .rar / .7z 等压缩包', tone: 'warning' })
          return
        }
        void runtime.runBatch(rows)
      }, true)

      buttonGroup.insertBefore(entry, buttonGroup.firstElementChild)
      break
    }
  }

  const domSub = subscribeModernDom(doc, (ctx) => {
    if (disposed) return
    for (const group of ctx.getMenuGroups()) {
      decorateRowMenu(group)
    }
    decorateBatchBar()
  })

  let batchRafId: number | ReturnType<typeof setTimeout> | null = null
  let batchRafIsTimeout = false
  const cancelBatchSchedule = () => {
    if (batchRafId === null) return
    if (batchRafIsTimeout) clearTimeout(batchRafId as ReturnType<typeof setTimeout>)
    else doc.defaultView?.cancelAnimationFrame?.(batchRafId as number)
    batchRafId = null
    batchRafIsTimeout = false
  }
  const scheduleBatchBar = () => {
    if (disposed || batchRafId !== null) return
    const run = () => {
      batchRafId = null
      batchRafIsTimeout = false
      if (!disposed) decorateBatchBar()
    }
    const raf = doc.defaultView?.requestAnimationFrame
    if (typeof raf === 'function') {
      batchRafIsTimeout = false
      batchRafId = raf(run)
    }
    else {
      batchRafIsTimeout = true
      batchRafId = setTimeout(run, 16)
    }
  }
  const onBatchInteraction = (event: Event) => {
    if (disposed) return
    const target = event.target
    if (
      target instanceof Element
      && (target.matches('input[type="checkbox"]') || Boolean(target.closest('.file-list-item, .file-list-wrap, .file-grid-item, [class*="top-0"][class*="z-10"]')))
    ) {
      scheduleBatchBar()
    }
  }

  doc.addEventListener('pointerup', onBatchInteraction, true)
  doc.addEventListener('change', onBatchInteraction, true)
  domSub.schedule()

  return () => {
    disposed = true
    cancelBatchSchedule()
    domSub.unsubscribe()
    doc.removeEventListener('pointerup', onBatchInteraction, true)
    doc.removeEventListener('change', onBatchInteraction, true)
    for (const el of doc.querySelectorAll(`[${ENTRY_ATTR}]`)) el.remove()
    doc.getElementById(BATCH_ENTRY_ID)?.remove()
    runtime.dispose()
  }
}

// 文件名读取对列表同样适用（网格 / 列表同一个 `[data-file-id]` 节点）
export { getNodeFileName }
