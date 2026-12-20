// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./grid-toolbar.css?inline', () => ({ default: '/* grid toolbar css */' }))

import {
  GRID_TOOLBAR_ATTR,
  GRID_TOOLBAR_STYLE_ID,
  initModernGridToolbar,
  nextSortConfig,
} from './grid-toolbar'
import type {
  GridToolbarControlRequest,
  GridToolbarControlResponse,
  GridToolbarState,
} from '../../shared/messages'

const MUTED = 'var(--text-muted, #b4b8c0)'
const ACTIVE = 'currentColor'

function mountGridDom(options: { withNativeSelectAll?: boolean } = {}) {
  document.body.innerHTML = `
    <div class="sticky top-0 bg-white flex flex-1 min-h-0 flex-col pt-[12px]">
      <div data-netdisk-toolbar="true"></div>
      <div data-netdisk-breadcrumb="true"></div>
      <div class="flex flex-1 min-h-0 overflow-hidden">
        <div class="flex-1 min-w-0 overflow-hidden" style="min-height: 0">
          <div class="h-full flex flex-col relative overflow-hidden">
            <div aria-label="网盘文件区域" style="display: grid">
              <div class="file-grid-item" data-file-id="f1"></div>
              <div class="file-grid-item" data-file-id="f2"></div>
            </div>
          </div>
        </div>
      </div>
    </div>
    ${options.withNativeSelectAll === false
      ? ''
      : '<div data-netdisk-pagination="true"><input type="checkbox" title="全选当前页"></div>'}
  `
}

function makeControl(initial: Partial<GridToolbarState> = {}) {
  const state: GridToolbarState = {
    sortField: 'user_utime',
    sortAsc: false,
    sortableFields: null,
    timeSortField: 'user_utime',
    timeLabel: '修改时间',
    fileCount: 2,
    folderCount: 0,
    selectedCount: 0,
    allSelected: false,
    ...initial,
  }
  const calls: GridToolbarControlRequest[] = []
  const control = vi.fn(async (request: GridToolbarControlRequest): Promise<GridToolbarControlResponse> => {
    calls.push(request)
    if (request.action === 'state') {
      return {
        ok: true,
        action: 'state',
        state: {
          ...state,
          sortableFields: state.sortableFields ? [...state.sortableFields] : null,
        },
      }
    }
    if (request.action === 'sort') {
      state.sortField = request.field
      state.sortAsc = request.asc
      return { ok: true, action: 'sort', sortConfig: { field: request.field, asc: request.asc } }
    }
    state.allSelected = request.selectAll && state.fileCount > 0
    state.selectedCount = state.allSelected ? state.fileCount : 0
    return { ok: true, action: 'select_all', selectAll: state.allSelected }
  })
  return { control, calls, state }
}

function arrowFills(button: HTMLElement) {
  return {
    up: button.querySelector('[data-m115-arrow="up"]')?.getAttribute('fill'),
    down: button.querySelector('[data-m115-arrow="down"]')?.getAttribute('fill'),
  }
}

function getToolbarButton(kind: string): HTMLButtonElement {
  return document.querySelector(`[data-m115-sort="${kind}"]`) as HTMLButtonElement
}

describe('modern grid-toolbar：网格顶部全选与排序', () => {
  let dispose: (() => void) | null = null

  beforeEach(() => {
    document.body.innerHTML = ''
    document.head.querySelector(`#${GRID_TOOLBAR_STYLE_ID}`)?.remove()
  })

  afterEach(() => {
    dispose?.()
    dispose = null
    document.body.innerHTML = ''
    document.head.querySelector(`#${GRID_TOOLBAR_STYLE_ID}`)?.remove()
  })

  async function start(initial?: Partial<GridToolbarState>) {
    const mock = makeControl(initial)
    dispose = initModernGridToolbar(document, { control: mock.control })
    await vi.waitFor(() => {
      expect(document.querySelector(`[${GRID_TOOLBAR_ATTR}]`)).not.toBeNull()
    })
    return mock
  }

  it('在网格滚动区上方注入顶栏，显示计数与当前排序箭头', async () => {
    mountGridDom()
    await start()

    const toolbar = document.querySelector(`[${GRID_TOOLBAR_ATTR}]`) as HTMLElement
    const gridArea = document.querySelector('[aria-label="网盘文件区域"]') as HTMLElement
    expect(toolbar.parentElement).toBe(gridArea.parentElement)
    expect(toolbar.nextElementSibling).toBe(gridArea)
    expect(toolbar.querySelector('.m115-grid-toolbar-count')?.textContent).toBe('0个文件夹，2个文件')
    expect(document.getElementById(GRID_TOOLBAR_STYLE_ID)).not.toBeNull()

    const timeBtn = getToolbarButton('time')
    expect(timeBtn.getAttribute('aria-pressed')).toBe('true')
    expect(timeBtn.getAttribute('data-m115-sort-field')).toBe('user_utime')
    expect(arrowFills(timeBtn)).toEqual({ up: MUTED, down: ACTIVE })

    const nameBtn = getToolbarButton('name')
    expect(nameBtn.getAttribute('aria-pressed')).toBe('false')
    expect(arrowFills(nameBtn)).toEqual({ up: MUTED, down: MUTED })
  })

  it('列表模式不注入；切到列表后（网格节点卸载）把顶栏摘掉', async () => {
    mountGridDom()
    await start()
    expect(document.querySelector(`[${GRID_TOOLBAR_ATTR}]`)).not.toBeNull()

    for (const item of Array.from(document.querySelectorAll('.file-grid-item'))) item.remove()

    await vi.waitFor(() => {
      expect(document.querySelector(`[${GRID_TOOLBAR_ATTR}]`)).toBeNull()
    })
  })

  it('没有网格卡片时不会注入空壳，也不请求状态', async () => {
    document.body.innerHTML = '<div class="file-list-wrap"></div>'
    const mock = makeControl()
    dispose = initModernGridToolbar(document, { control: mock.control })

    await new Promise(resolve => setTimeout(resolve, 60))

    expect(document.querySelector(`[${GRID_TOOLBAR_ATTR}]`)).toBeNull()
    expect(mock.calls).toHaveLength(0)
  })

  it('点排序按钮走原生 sort 回调：同字段翻转、换字段按原生默认方向', async () => {
    mountGridDom()
    const mock = await start()
    const sizeBtn = getToolbarButton('size')
    const nameBtn = getToolbarButton('name')

    sizeBtn.click()
    await vi.waitFor(() => {
      expect(mock.calls.filter(c => c.action === 'sort')).toHaveLength(1)
    })
    expect(mock.calls.find(c => c.action === 'sort')).toEqual({
      action: 'sort',
      field: 'file_size',
      asc: false,
    })
    expect(sizeBtn.getAttribute('aria-pressed')).toBe('true')
    expect(arrowFills(sizeBtn)).toEqual({ up: MUTED, down: ACTIVE })

    sizeBtn.click()
    await vi.waitFor(() => {
      expect(mock.calls.filter(c => c.action === 'sort')).toHaveLength(2)
    })
    expect(mock.calls.filter(c => c.action === 'sort')[1]).toEqual({
      action: 'sort',
      field: 'file_size',
      asc: true,
    })
    expect(arrowFills(sizeBtn)).toEqual({ up: ACTIVE, down: MUTED })

    nameBtn.click()
    await vi.waitFor(() => {
      expect(mock.calls.filter(c => c.action === 'sort')).toHaveLength(3)
    })
    expect(mock.calls.filter(c => c.action === 'sort')[2]).toEqual({
      action: 'sort',
      field: 'file_name',
      asc: true,
    })
  })

  it('时间按钮使用状态里的时间字段与显示名（星标页显示「星标时间」）', async () => {
    mountGridDom()
    const mock = await start({
      sortField: 'star_time',
      sortAsc: true,
      timeSortField: 'star_time',
      timeLabel: '星标时间',
    })

    const timeBtn = getToolbarButton('time')
    expect(timeBtn.querySelector('.m115-grid-toolbar-label')?.textContent).toBe('星标时间')
    expect(timeBtn.getAttribute('data-m115-sort-field')).toBe('star_time')
    expect(arrowFills(timeBtn)).toEqual({ up: ACTIVE, down: MUTED })

    timeBtn.click()
    await vi.waitFor(() => {
      expect(mock.calls.find(c => c.action === 'sort')).toEqual({
        action: 'sort',
        field: 'star_time',
        asc: false,
      })
    })
  })

  it('原生限制不可排序的字段时按钮禁用并隐藏箭头', async () => {
    mountGridDom()
    await start({
      sortField: 'file_name',
      sortAsc: true,
      sortableFields: ['file_name'],
    })

    expect(getToolbarButton('name').disabled).toBe(false)
    expect(getToolbarButton('size').disabled).toBe(true)
    expect(getToolbarButton('type').disabled).toBe(true)
    expect(getToolbarButton('time').disabled).toBe(true)
    expect((getToolbarButton('size').querySelector('svg') as SVGElement).style.display).toBe('none')
  })

  it('全选点击代理原生底部「全选当前页」复选框，并同步 checked / indeterminate', async () => {
    mountGridDom()
    const nativeCb = document.querySelector('[data-netdisk-pagination] input') as HTMLInputElement
    const nativeClick = vi.fn()
    nativeCb.addEventListener('click', nativeClick)
    await start()

    const toolbarCb = document.querySelector('.m115-grid-toolbar-check') as HTMLInputElement
    toolbarCb.click()

    expect(nativeClick).toHaveBeenCalledTimes(1)
    expect(nativeCb.checked).toBe(true)
    await vi.waitFor(() => expect(toolbarCb.checked).toBe(true))

    nativeCb.checked = false
    nativeCb.indeterminate = true
    nativeCb.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => {
      expect(toolbarCb.checked).toBe(false)
      expect(toolbarCb.indeterminate).toBe(true)
    })

    nativeCb.indeterminate = false
    nativeCb.checked = true
    nativeCb.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => expect(toolbarCb.checked).toBe(true))
  })

  it('没有原生底部复选框时退回主世界 select_all 接口', async () => {
    mountGridDom({ withNativeSelectAll: false })
    const mock = await start()

    const toolbarCb = document.querySelector('.m115-grid-toolbar-check') as HTMLInputElement
    toolbarCb.click()

    await vi.waitFor(() => {
      expect(mock.calls.find(c => c.action === 'select_all')).toEqual({
        action: 'select_all',
        selectAll: true,
      })
    })
    expect(toolbarCb.checked).toBe(true)
    await vi.waitFor(() => expect(mock.state.allSelected).toBe(true))
  })

  it('外部（如「更多 → 文件排序」）改了排序后，DOM 顺序变化会触发状态刷新并同步箭头', async () => {
    mountGridDom()
    const mock = await start()
    const beforeStateCalls = mock.calls.filter(c => c.action === 'state').length

    // 模拟用户在「更多」面板里点了「A-Z」：底层状态变化 + 网格节点重排
    mock.state.sortField = 'file_name'
    mock.state.sortAsc = true
    const area = document.querySelector('[aria-label="网盘文件区域"]') as HTMLElement
    area.insertBefore(area.lastElementChild as HTMLElement, area.firstElementChild)

    await vi.waitFor(() => {
      expect(getToolbarButton('name').getAttribute('aria-pressed')).toBe('true')
    }, { timeout: 1500 })
    expect(getToolbarButton('name').getAttribute('data-m115-sort-field')).toBe('file_name')
    expect(mock.calls.filter(c => c.action === 'state').length).toBeGreaterThan(beforeStateCalls)
  })

  it('dispose 移除顶栏、样式与监听', async () => {
    mountGridDom()
    await start()
    const off = dispose as () => void
    dispose = null

    off()

    expect(document.querySelector(`[${GRID_TOOLBAR_ATTR}]`)).toBeNull()
    expect(document.getElementById(GRID_TOOLBAR_STYLE_ID)).toBeNull()
  })
})

describe('nextSortConfig', () => {
  it('同字段翻转升降序；换字段沿用原生默认方向', () => {
    expect(nextSortConfig({ field: 'file_name', asc: true }, 'file_name')).toEqual({ field: 'file_name', asc: false })
    expect(nextSortConfig({ field: 'file_size', asc: false }, 'file_size')).toEqual({ field: 'file_size', asc: true })
    expect(nextSortConfig({ field: 'user_utime', asc: false }, 'file_name')).toEqual({ field: 'file_name', asc: true })
    expect(nextSortConfig({ field: 'file_name', asc: true }, 'file_type')).toEqual({ field: 'file_type', asc: true })
    expect(nextSortConfig({ field: 'file_name', asc: true }, 'file_size')).toEqual({ field: 'file_size', asc: false })
    expect(nextSortConfig({ field: 'file_name', asc: true }, 'user_utime')).toEqual({ field: 'user_utime', asc: false })
  })
})
