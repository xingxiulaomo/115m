/**
 * 115 新版页面 MAIN world · 网格视图顶部工具栏控制
 *
 * 115 的文件列表 React 组件（FileList）在网格模式下只是把 `show_header` 置为 false，
 * 排序状态 `sort_config`、排序回调 `on_sort_change`、选区回调 `on_selection_change`
 * 仍然挂在组件 props 上且与列表模式共用同一份状态。
 *
 * 内容脚本运行在隔离世界，读不到页面 DOM 节点上的 `__reactFiber$` 扩展属性；
 * 所以这里照 `main-world-upload.ts` 的既有模式，由后台通过
 * `chrome.scripting.executeScript({ world: 'MAIN' })` 注入执行：
 *   1. 从网格卡片沿 React fiber 向上找带排序/选区 props 的 FileList 组件；
 *   2. 读状态、调用原生 `on_sort_change` / `on_selection_change`。
 *
 * 注意：`controlGridToolbarIn115MainWorld` 会被 `func.toString()` 序列化后在页面主世界执行，
 * 函数体内严禁引用模块级变量、常量或外部辅助函数，也避免数组展开等可能被拆出外部 helper 的语法。
 */

import type {
  GridToolbarControlRequest,
  GridToolbarControlResponse,
  GridToolbarSortConfig,
  GridToolbarState,
} from '../shared/messages'

interface FiberLike {
  memoizedProps?: Record<string, unknown> | null
  pendingProps?: Record<string, unknown> | null
  return?: FiberLike | null
}

type SortChangeFn = (config: GridToolbarSortConfig) => unknown
type SelectionChangeFn = (files: unknown[]) => unknown

interface FileListPropsLike {
  files?: unknown
  sort_config?: { field?: unknown, asc?: unknown } | null
  on_sort_change?: unknown
  on_selection_change?: unknown
  selected_files?: unknown
  selection_count?: unknown
  file_count?: unknown
  folder_count?: unknown
  sortable_fields?: unknown
  time_sort_field?: unknown
  time_column_field?: unknown
  time_column_label?: unknown
}

/**
 * 在 115 新版页面 MAIN world 中读取 / 控制网格视图的文件列表组件。
 * 必须保持完全自包含，供 `chrome.scripting.executeScript` 序列化执行。
 */
export function controlGridToolbarIn115MainWorld(
  request: GridToolbarControlRequest,
): GridToolbarControlResponse {
  try {
    const getFiber = (node: Element | null): FiberLike | null => {
      if (!node) return null
      const record = node as unknown as Record<string, unknown>
      const keys = Object.keys(record)
      for (let i = 0; i < keys.length; i++) {
        if (keys[i].indexOf('__reactFiber') === 0) {
          return (record[keys[i]] as FiberLike) || null
        }
      }
      return null
    }

    const findFileListProps = (): FileListPropsLike | null => {
      const candidates: Element[] = []
      const push = (el: Element | null) => {
        if (el && candidates.indexOf(el) === -1) candidates.push(el)
      }
      push(document.querySelector('.file-grid-item'))
      push(document.querySelector('.file-list-item'))
      push(document.querySelector('[data-file-id]'))
      push(document.querySelector('[aria-label="网盘文件区域"]'))
      push(document.querySelector('main'))

      for (let i = 0; i < candidates.length; i++) {
        let fiber = getFiber(candidates[i])
        let depth = 0
        while (fiber && depth < 200) {
          const props = (fiber.memoizedProps || fiber.pendingProps) as FileListPropsLike | null | undefined
          if (props && typeof props === 'object') {
            const hasSort = typeof props.on_sort_change === 'function' && ('sort_config' in props)
            const hasSelection = typeof props.on_selection_change === 'function' && Array.isArray(props.files)
            if (hasSort || hasSelection) return props
          }
          fiber = fiber.return || null
          depth++
        }
      }
      return null
    }

    const props = findFileListProps()
    if (!props) {
      return { ok: false, error: '未找到 115 文件列表组件（页面结构可能已变更）' }
    }

    if (request.action === 'sort') {
      const field = typeof request.field === 'string' ? request.field : ''
      if (!field) return { ok: false, error: '缺少排序字段' }
      if (typeof props.on_sort_change !== 'function') {
        return { ok: false, error: '当前视图不支持排序' }
      }
      const asc = !!request.asc
      ;(props.on_sort_change as SortChangeFn)({ field, asc })
      return { ok: true, action: 'sort', sortConfig: { field, asc } }
    }

    if (request.action === 'select_all') {
      if (typeof props.on_selection_change !== 'function') {
        return { ok: false, error: '当前视图不支持全选' }
      }
      const files = Array.isArray(props.files) ? props.files : []
      const selectAll = !!request.selectAll && files.length > 0
      ;(props.on_selection_change as SelectionChangeFn)(selectAll ? files : [])
      return { ok: true, action: 'select_all', selectAll }
    }

    const files = Array.isArray(props.files) ? props.files : []
    const selectedFiles = Array.isArray(props.selected_files) ? props.selected_files : []
    const rawSort = props.sort_config && typeof props.sort_config === 'object' ? props.sort_config : null
    const sortField = rawSort && typeof rawSort.field === 'string' && rawSort.field
      ? rawSort.field
      : 'user_utime'
    const sortAsc = !!(rawSort && rawSort.asc)

    let sortableFields: string[] | null = null
    if (Array.isArray(props.sortable_fields)) {
      sortableFields = []
      for (let i = 0; i < props.sortable_fields.length; i++) {
        const field = props.sortable_fields[i]
        if (typeof field === 'string') sortableFields.push(field)
      }
    }

    const timeColumnField = typeof props.time_column_field === 'string' && props.time_column_field
      ? props.time_column_field
      : ''
    const timeSortFieldProp = typeof props.time_sort_field === 'string' && props.time_sort_field
      ? props.time_sort_field
      : ''
    const timeSortField = timeColumnField || timeSortFieldProp || 'user_utime'

    let timeLabel = ''
    if (timeColumnField === 'user_utime') timeLabel = '修改时间'
    else if (timeColumnField === 'user_ptime') timeLabel = '创建时间'
    else if (timeColumnField === 'user_otime') timeLabel = '最后打开时间'
    if (!timeLabel && typeof props.time_column_label === 'string' && props.time_column_label) {
      timeLabel = props.time_column_label
    }
    if (!timeLabel) timeLabel = '修改时间'

    const fileCount = typeof props.file_count === 'number' && Number.isFinite(props.file_count)
      ? props.file_count
      : files.length
    const folderCount = typeof props.folder_count === 'number' && Number.isFinite(props.folder_count)
      ? props.folder_count
      : 0
    const selectedCount = typeof props.selection_count === 'number' && Number.isFinite(props.selection_count)
      ? props.selection_count
      : selectedFiles.length
    const allSelected = files.length > 0 && selectedFiles.length === files.length

    const state: GridToolbarState = {
      sortField,
      sortAsc,
      sortableFields,
      timeSortField,
      timeLabel,
      fileCount,
      folderCount,
      selectedCount,
      allSelected,
    }
    return { ok: true, action: 'state', state }
  }
  catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    }
  }
}
