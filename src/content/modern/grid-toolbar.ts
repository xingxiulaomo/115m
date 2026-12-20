/**
 * 新版网盘 · 网格视图顶部工具栏（全选 + 排序）
 *
 * 115 原生列表模式有 `[data-netdisk-list-header]` 顶栏：全选当前页、文件计数、
 * 文件名 / 大小 / 类型 / 修改时间四个排序按钮；而网格模式只是 FileList 组件把
 * `show_header` 置为 false，整个顶栏不渲染，排序状态与回调却仍然挂在同一组件上。
 *
 * 另外网格底部翻页栏其实一直有一个原生「全选当前页」复选框，只是藏在左下角，
 * 列表模式顶栏那枚全选框并不存在——这正是用户觉得网格全选费事的原因。
 *
 * 本模块做两件事，全部通过原生能力代理，不自己重写排序/选区逻辑：
 *   1. 在网格滚动区上方注入一条与列表顶栏同款的工具栏：
 *      全选 checkbox + 「N个文件夹，M个文件」+ 四个排序按钮（带原生双三角箭头）；
 *   2. 排序点击走后台 MAIN world 通道调 FileList props 的 `on_sort_change`
 *      （与「更多 → 文件排序」、列表顶栏共用同一份排序状态）；
 *      全选点击优先代理点击底部原生「全选当前页」复选框，状态也从它同步，
 *      没有底部栏时退回 MAIN world 的 `on_selection_change`。
 *
 * 注入位置：网格根容器（`.file-grid-item` 的父级网格滚动区）的父级是
 * FileList 的网格根 `h-full flex flex-col`，把工具栏插到网格滚动区前面，
 * 成为它的第一个弹性子项即可；切回列表模式时网格节点被 React 卸载，
 * 工具栏随节点断开，DOM 总线下一帧发现没有网格就把节点摘掉。
 */

import toolbarCss from './grid-toolbar.css?inline'
import { subscribeModernDom, type ModernDomSubscription } from './dom-observer-bus'
import type {
  GridToolbarControlRequest,
  GridToolbarControlResponse,
  GridToolbarSortConfig,
  GridToolbarState,
} from '../../shared/messages'

export const GRID_TOOLBAR_ATTR = 'data-m115-grid-toolbar'
export const GRID_TOOLBAR_STYLE_ID = 'm115-modern-grid-toolbar-css'

const GRID_ITEM_SELECTOR = '.file-grid-item'
const GRID_AREA_SELECTOR = '[aria-label="网盘文件区域"]'

/** 原生底部翻页栏里的「全选当前页」复选框（网格模式也一直在） */
const NATIVE_SELECT_ALL_SELECTOR = '[data-netdisk-pagination] input[type="checkbox"][title="全选当前页"]'

const SVG_NS = 'http://www.w3.org/2000/svg'
/** 与 115 列表顶栏排序箭头未激活态完全一致的填充色 */
const MUTED_ARROW_FILL = 'var(--text-muted, #b4b8c0)'
const ACTIVE_ARROW_FILL = 'currentColor'

export type GridSortKind = 'name' | 'size' | 'type' | 'time'

interface SortButtonDef {
  kind: GridSortKind
  label: string
}

const SORT_BUTTON_DEFS: SortButtonDef[] = [
  { kind: 'name', label: '文件名' },
  { kind: 'size', label: '大小' },
  { kind: 'type', label: '类型' },
  { kind: 'time', label: '修改时间' },
]

export type GridToolbarControl = (
  request: GridToolbarControlRequest,
) => Promise<GridToolbarControlResponse | null | undefined>

/**
 * 排序切换语义完全复用原生列表顶栏：
 *   - 点同一个字段：升/降序翻转
 *   - 换字段：文件名、类型默认升序，大小、时间默认降序
 */
export function nextSortConfig(current: GridToolbarSortConfig, field: string): GridToolbarSortConfig {
  if (current.field === field) {
    return { field, asc: !current.asc }
  }
  return { field, asc: field === 'file_name' || field === 'file_type' }
}

async function sendGridToolbarControl(
  request: GridToolbarControlRequest,
): Promise<GridToolbarControlResponse | null> {
  const runtime = typeof chrome !== 'undefined' ? chrome?.runtime : undefined
  if (!runtime?.sendMessage) return null
  try {
    const res = await runtime.sendMessage({
      type: 'GRID_TOOLBAR_CONTROL',
      data: request,
    }) as GridToolbarControlResponse | null | undefined
    return res ?? null
  }
  catch {
    return null
  }
}

interface SortButtonHandle {
  kind: GridSortKind
  button: HTMLButtonElement
  label: HTMLSpanElement
  svg: SVGSVGElement
  up: SVGPathElement
  down: SVGPathElement
}

interface GridToolbarHandle {
  root: HTMLDivElement
  checkbox: HTMLInputElement
  count: HTMLSpanElement
  buttons: Map<GridSortKind, SortButtonHandle>
}

function createArrowSvg(doc: Document): { svg: SVGSVGElement, up: SVGPathElement, down: SVGPathElement } {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'm115-grid-toolbar-arrows')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('viewBox', '0 0 8 12')

  const up = doc.createElementNS(SVG_NS, 'path')
  up.setAttribute('data-m115-arrow', 'up')
  up.setAttribute('d', 'M4 1 8 5H0Z')
  up.setAttribute('fill', MUTED_ARROW_FILL)

  const down = doc.createElementNS(SVG_NS, 'path')
  down.setAttribute('data-m115-arrow', 'down')
  down.setAttribute('d', 'M0 7H8L4 11Z')
  down.setAttribute('fill', MUTED_ARROW_FILL)

  svg.appendChild(up)
  svg.appendChild(down)
  return { svg, up, down }
}

function createGridToolbarHandle(doc: Document): GridToolbarHandle {
  const root = doc.createElement('div')
  root.className = 'm115-grid-toolbar'
  root.setAttribute(GRID_TOOLBAR_ATTR, '1')
  root.setAttribute('role', 'toolbar')
  root.setAttribute('aria-label', '网格视图工具栏')

  const main = doc.createElement('div')
  main.className = 'm115-grid-toolbar-main'

  const checkbox = doc.createElement('input')
  checkbox.type = 'checkbox'
  checkbox.className = 'm115-grid-toolbar-check'
  checkbox.title = '全选当前页'
  checkbox.setAttribute('aria-label', '全选当前页')
  main.appendChild(checkbox)

  const buttons = new Map<GridSortKind, SortButtonHandle>()

  for (const def of SORT_BUTTON_DEFS) {
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = `m115-grid-toolbar-sort m115-grid-toolbar-sort--${def.kind}`
    button.setAttribute('data-m115-sort', def.kind)

    const label = doc.createElement('span')
    label.className = 'm115-grid-toolbar-label'
    label.textContent = def.label

    const { svg, up, down } = createArrowSvg(doc)
    button.appendChild(label)
    button.appendChild(svg)

    if (def.kind === 'name') main.appendChild(button)
    else root.appendChild(button)

    buttons.set(def.kind, { kind: def.kind, button, label, svg, up, down })
  }

  const count = doc.createElement('span')
  count.className = 'm115-grid-toolbar-count'
  main.appendChild(count)

  root.insertBefore(main, root.firstChild)
  return { root, checkbox, count, buttons }
}

export interface ModernGridToolbarOptions {
  /** 仅供测试注入；默认走 chrome.runtime.sendMessage → 后台 → MAIN world */
  control?: GridToolbarControl
}

interface GridContext {
  listRoot: HTMLElement
  gridContainer: HTMLElement
}

/**
 * 启动网格视图顶部工具栏
 *
 * @returns 清理函数（重复调用无副作用）
 */
export function initModernGridToolbar(
  doc: Document = document,
  options: ModernGridToolbarOptions = {},
): () => void {
  const control: GridToolbarControl = options.control ?? sendGridToolbarControl

  let disposed = false
  let state: GridToolbarState | null = null
  let handle: GridToolbarHandle | null = null
  let styleEl: HTMLStyleElement | null = null
  let domSub: ModernDomSubscription | null = null

  let lastSignature = ''
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let stateRequestInFlight = false
  let stateRequestAgain = false
  let stateFailedAttempts = 0
  let controlChain: Promise<unknown> = Promise.resolve()

  let syncRafId: number | ReturnType<typeof setTimeout> | null = null
  let syncRafIsTimeout = false

  const ensureStyle = () => {
    if (styleEl) return
    if (doc.getElementById(GRID_TOOLBAR_STYLE_ID)) return
    styleEl = doc.createElement('style')
    styleEl.id = GRID_TOOLBAR_STYLE_ID
    styleEl.textContent = toolbarCss
    ;(doc.head ?? doc.documentElement)?.appendChild(styleEl)
  }

  const findGridContext = (): GridContext | null => {
    const item = doc.querySelector<HTMLElement>(GRID_ITEM_SELECTOR)
    if (!item) return null
    const gridContainer = item.closest<HTMLElement>(GRID_AREA_SELECTOR) ?? item.parentElement
    if (!gridContainer) return null
    const listRoot = gridContainer.parentElement
    if (!listRoot) return null
    return { listRoot, gridContainer }
  }

  /**
   * 判断是否需要重新拉状态：目录切换（href）或网格内容变了
   * （排序切换会改 DOM 顺序，取首/中/尾 file-id 就够；本页网格不分虚拟滚动）
   */
  const computeSignature = (ctx: GridContext): string => {
    const items = ctx.gridContainer.querySelectorAll<HTMLElement>(GRID_ITEM_SELECTOR)
    const count = items.length
    const first = items[0]?.getAttribute('data-file-id') || ''
    const middle = items[Math.floor(count / 2)]?.getAttribute('data-file-id') || ''
    const last = items[count - 1]?.getAttribute('data-file-id') || ''
    const href = doc.defaultView?.location?.href || ''
    return `${href}|${count}|${first}|${middle}|${last}`
  }

  const findNativeSelectAll = (): HTMLInputElement | null => {
    return doc.querySelector<HTMLInputElement>(NATIVE_SELECT_ALL_SELECTOR)
  }

  const resolvedField = (kind: GridSortKind): string => {
    if (kind === 'name') return 'file_name'
    if (kind === 'size') return 'file_size'
    if (kind === 'type') return 'file_type'
    return state?.timeSortField || 'user_utime'
  }

  const renderSortState = () => {
    if (!handle || !state) return
    const sortableFields = state.sortableFields
    for (const [kind, entry] of handle.buttons) {
      const field = resolvedField(kind)
      const enabled = !sortableFields || sortableFields.indexOf(field) !== -1
      entry.button.disabled = !enabled
      entry.button.setAttribute('data-m115-sort-field', field)
      entry.svg.style.display = enabled ? '' : 'none'

      const active = enabled && state.sortField === field
      entry.button.setAttribute('aria-pressed', String(active))
      entry.up.setAttribute('fill', active && state.sortAsc ? ACTIVE_ARROW_FILL : MUTED_ARROW_FILL)
      entry.down.setAttribute('fill', active && !state.sortAsc ? ACTIVE_ARROW_FILL : MUTED_ARROW_FILL)
    }

    const timeEntry = handle.buttons.get('time')
    if (timeEntry) {
      const timeLabel = state.timeLabel || '修改时间'
      if (timeEntry.label.textContent !== timeLabel) timeEntry.label.textContent = timeLabel
    }

    const countText = `${state.folderCount}个文件夹，${state.fileCount}个文件`
    if (handle.count.textContent !== countText) handle.count.textContent = countText
  }

  const syncSelectAll = () => {
    if (!handle) return
    const native = findNativeSelectAll()
    const checkbox = handle.checkbox
    let checked = false
    let indeterminate = false
    let disabled = true

    if (native) {
      checked = native.checked
      indeterminate = native.indeterminate
      disabled = native.disabled
    }
    else if (state) {
      const total = state.fileCount + state.folderCount
      checked = state.allSelected
      indeterminate = state.selectedCount > 0 && !state.allSelected
      disabled = total === 0
    }

    if (checkbox.checked !== checked) checkbox.checked = checked
    if (checkbox.indeterminate !== indeterminate) checkbox.indeterminate = indeterminate
    if (checkbox.disabled !== disabled) checkbox.disabled = disabled
  }

  const cancelSelectAllSync = () => {
    if (syncRafId === null) return
    if (syncRafIsTimeout) clearTimeout(syncRafId as ReturnType<typeof setTimeout>)
    else doc.defaultView?.cancelAnimationFrame?.(syncRafId as number)
    syncRafId = null
    syncRafIsTimeout = false
  }

  /** 双击帧后再读原生复选框：勾选后 React 要等提交完才会把 checked / indeterminate 落定 */
  const scheduleSelectAllSync = () => {
    if (disposed || syncRafId !== null) return
    const raf = doc.defaultView?.requestAnimationFrame
    const run = () => {
      syncRafId = null
      syncRafIsTimeout = false
      if (!disposed) syncSelectAll()
    }
    if (typeof raf === 'function') {
      syncRafIsTimeout = false
      syncRafId = raf(() => {
        if (disposed) return
        syncRafId = raf(run)
      })
    }
    else {
      syncRafIsTimeout = true
      syncRafId = setTimeout(run, 32)
    }
  }

  const applyState = (next: GridToolbarState) => {
    state = next
    if (!handle) return
    renderSortState()
    syncSelectAll()
  }

  const scheduleRefreshState = (delay: number) => {
    if (disposed) return
    if (refreshTimer !== null) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void requestState()
    }, delay)
  }

  const safeControl = async (
    request: GridToolbarControlRequest,
  ): Promise<GridToolbarControlResponse | null> => {
    try {
      return (await control(request)) ?? null
    }
    catch {
      return null
    }
  }

  const requestState = async () => {
    if (disposed) return
    if (stateRequestInFlight) {
      stateRequestAgain = true
      return
    }
    stateRequestInFlight = true

    const res = await safeControl({ action: 'state' })
    stateRequestInFlight = false
    if (disposed) return

    if (res && res.ok && res.action === 'state') {
      stateFailedAttempts = 0
      applyState(res.state)
      ensureToolbar()
    }
    else if (!state) {
      stateFailedAttempts += 1
      // 首次挂载时后台 / 主世界通道可能还在启动，有限次退避重试
      if (stateFailedAttempts < 3) scheduleRefreshState(700)
    }

    if (stateRequestAgain) {
      stateRequestAgain = false
      if (state) scheduleRefreshState(0)
    }
  }

  /** 串行执行控制请求，避免快速连点时多个 executeScript 并发乱序 */
  const enqueueControl = (
    request: GridToolbarControlRequest,
    onDone: (response: GridToolbarControlResponse | null) => void,
  ) => {
    const run = async () => {
      const res = await safeControl(request)
      if (!disposed) onDone(res)
      return res
    }
    controlChain = controlChain.then(run, run)
  }

  const onCheckboxClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (disposed || !state) return

    const native = findNativeSelectAll()
    if (native) {
      if (native.disabled) return
      native.click()
      syncSelectAll()
      scheduleSelectAllSync()
      return
    }

    const selectAll = !state.allSelected
    const total = state.fileCount + state.folderCount
    state = {
      ...state,
      allSelected: selectAll,
      selectedCount: selectAll ? total : 0,
    }
    syncSelectAll()

    enqueueControl({ action: 'select_all', selectAll }, (res) => {
      if (!res || !res.ok) {
        scheduleRefreshState(0)
        return
      }
      scheduleRefreshState(120)
    })
  }

  const onSortClick = (kind: GridSortKind) => (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (disposed || !state) return

    const field = resolvedField(kind)
    if (state.sortableFields && state.sortableFields.indexOf(field) === -1) return

    const next = nextSortConfig({ field: state.sortField, asc: state.sortAsc }, field)
    // 先乐观更新箭头：排序是本地状态切换，虽然往返只有几毫秒，箭头也不该慢半拍
    state = { ...state, sortField: next.field, sortAsc: next.asc }
    renderSortState()

    enqueueControl({ action: 'sort', field: next.field, asc: next.asc }, (res) => {
      if (!res || !res.ok) {
        scheduleRefreshState(0)
        return
      }
      // 稍后与真实 props 对一次，兜底 115 未来对排序回调做额外修正的情况
      scheduleRefreshState(160)
    })
  }

  const bindToolbarEvents = (next: GridToolbarHandle) => {
    next.checkbox.addEventListener('click', onCheckboxClick)
    for (const [kind, entry] of next.buttons) {
      entry.button.addEventListener('click', onSortClick(kind))
    }
  }

  const ensureToolbar = () => {
    if (disposed) return
    const ctx = findGridContext()
    if (!ctx) {
      if (handle && handle.root.isConnected) handle.root.remove()
      lastSignature = ''
      return
    }

    const signature = computeSignature(ctx)
    if (signature !== lastSignature) {
      lastSignature = signature
      scheduleRefreshState(state ? 60 : 0)
    }

    // 首次状态没拿到之前不插空壳工具栏，避免出现无计数 / 无箭头的半成品
    if (!state) return

    ensureStyle()
    if (!handle) {
      handle = createGridToolbarHandle(doc)
      bindToolbarEvents(handle)
    }
    if (!handle.root.isConnected || handle.root.parentElement !== ctx.listRoot) {
      ctx.listRoot.insertBefore(handle.root, ctx.gridContainer)
    }
    renderSortState()
    syncSelectAll()
  }

  const onInteraction = () => {
    if (!disposed) scheduleSelectAllSync()
  }

  domSub = subscribeModernDom(doc, () => {
    if (!disposed) ensureToolbar()
  })
  doc.addEventListener('click', onInteraction, true)
  doc.addEventListener('change', onInteraction, true)

  ensureToolbar()
  domSub.schedule()

  return () => {
    disposed = true
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    cancelSelectAllSync()
    domSub?.unsubscribe()
    domSub = null
    doc.removeEventListener('click', onInteraction, true)
    doc.removeEventListener('change', onInteraction, true)
    handle?.root.remove()
    handle = null
    styleEl?.remove()
    styleEl = null
    state = null
    lastSignature = ''
  }
}
