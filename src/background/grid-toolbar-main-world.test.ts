// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { controlGridToolbarIn115MainWorld } from './grid-toolbar-main-world'

interface MockFiber {
  type?: unknown
  memoizedProps?: Record<string, unknown>
  pendingProps?: Record<string, unknown>
  return?: MockFiber | null
}

function attachFiber(el: Element, fiber: MockFiber, keySuffix = 'test') {
  Object.defineProperty(el, `__reactFiber$${keySuffix}`, {
    value: fiber,
    configurable: true,
    enumerable: true,
    writable: true,
  })
}

function mountGridWithProps(props: Record<string, unknown>) {
  document.body.innerHTML = `
    <div class="file-grid">
      <div class="file-grid-item" data-file-id="f1"></div>
    </div>`
  const item = document.querySelector('.file-grid-item') as HTMLElement
  attachFiber(item, {
    type: 'div',
    memoizedProps: {},
    return: {
      type: { name: 'R' },
      memoizedProps: props,
      return: null,
    },
  })
}

function baseProps(overrides: Record<string, unknown> = {}) {
  const files = [{ fid: 'f1' }, { fid: 'f2' }]
  return {
    files,
    sort_config: { field: 'user_utime', asc: false },
    on_sort_change: vi.fn(),
    on_selection_change: vi.fn(),
    selected_files: [],
    selection_count: 0,
    file_count: 2,
    folder_count: 1,
    ...overrides,
  }
}

describe('controlGridToolbarIn115MainWorld', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('state：读取排序、计数与时间列信息', () => {
    mountGridWithProps(baseProps())

    const res = controlGridToolbarIn115MainWorld({ action: 'state' })

    expect(res.ok).toBe(true)
    if (!res.ok || res.action !== 'state') throw new Error('unexpected response')
    expect(res.state).toEqual({
      sortField: 'user_utime',
      sortAsc: false,
      sortableFields: null,
      timeSortField: 'user_utime',
      timeLabel: '修改时间',
      fileCount: 2,
      folderCount: 1,
      selectedCount: 0,
      allSelected: false,
    })
  })

  it('state：时间列字段与显示名跟随原生 props（创建时间 / 星标时间）', () => {
    mountGridWithProps(baseProps({ time_column_field: 'user_ptime' }))
    let res = controlGridToolbarIn115MainWorld({ action: 'state' })
    expect(res.ok && res.action === 'state' && res.state.timeSortField).toBe('user_ptime')
    expect(res.ok && res.action === 'state' && res.state.timeLabel).toBe('创建时间')

    mountGridWithProps(baseProps({ time_sort_field: 'star_time', time_column_label: '星标时间' }))
    res = controlGridToolbarIn115MainWorld({ action: 'state' })
    expect(res.ok && res.action === 'state' && res.state.timeSortField).toBe('star_time')
    expect(res.ok && res.action === 'state' && res.state.timeLabel).toBe('星标时间')
  })

  it('state：透传 sortable_fields 与部分选中状态', () => {
    mountGridWithProps(baseProps({
      sortable_fields: ['file_name', 'file_size'],
      selected_files: [{ fid: 'f1' }],
      selection_count: 1,
      sort_config: { field: 'file_name', asc: true },
    }))

    const res = controlGridToolbarIn115MainWorld({ action: 'state' })

    expect(res.ok).toBe(true)
    if (!res.ok || res.action !== 'state') throw new Error('unexpected response')
    expect(res.state.sortableFields).toEqual(['file_name', 'file_size'])
    expect(res.state.selectedCount).toBe(1)
    expect(res.state.allSelected).toBe(false)
    expect(res.state.sortField).toBe('file_name')
    expect(res.state.sortAsc).toBe(true)
  })

  it('sort：调用原生 on_sort_change 并回传目标排序', () => {
    const props = baseProps()
    mountGridWithProps(props)

    const res = controlGridToolbarIn115MainWorld({ action: 'sort', field: 'file_size', asc: true })

    expect(res).toEqual({ ok: true, action: 'sort', sortConfig: { field: 'file_size', asc: true } })
    expect(props.on_sort_change).toHaveBeenCalledTimes(1)
    expect(props.on_sort_change).toHaveBeenCalledWith({ field: 'file_size', asc: true })
  })

  it('select_all：选中传全部 files，取消传空数组', () => {
    const props = baseProps()
    mountGridWithProps(props)

    let res = controlGridToolbarIn115MainWorld({ action: 'select_all', selectAll: true })
    expect(res).toEqual({ ok: true, action: 'select_all', selectAll: true })
    expect(props.on_selection_change).toHaveBeenCalledWith(props.files)

    res = controlGridToolbarIn115MainWorld({ action: 'select_all', selectAll: false })
    expect(res).toEqual({ ok: true, action: 'select_all', selectAll: false })
    expect(props.on_selection_change).toHaveBeenLastCalledWith([])
  })

  it('找不到 FileList 组件时返回失败而不是抛错', () => {
    document.body.innerHTML = '<div>nothing here</div>'

    const res = controlGridToolbarIn115MainWorld({ action: 'state' })

    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(/未找到/)
  })

  it('网格卡片不存在时仍可从文件区兜底命中原生组件', () => {
    const props = baseProps()
    document.body.innerHTML = '<div aria-label="网盘文件区域"></div>'
    const area = document.querySelector('[aria-label="网盘文件区域"]') as HTMLElement
    attachFiber(area, {
      memoizedProps: {},
      return: { memoizedProps: props, return: null },
    })

    const res = controlGridToolbarIn115MainWorld({ action: 'state' })

    expect(res.ok).toBe(true)
  })
})
