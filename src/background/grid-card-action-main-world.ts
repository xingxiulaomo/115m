/**
 * 115 新版页面 MAIN world · 网格卡片快捷动作
 *
 * 网格卡片与列表行其实是同一个卡片组件渲染的，只是 `view_mode` 不同；
 * 卡片组件 fiber 上仍然挂着完整的 `file` 与 `handlers`
 * （含 `on_delete` / `on_move` 等原生动作回调）。
 * 列表悬浮菜单与右键菜单的删除、移动到最终分别调用
 * `handlers.on_delete([file])`、`handlers.on_move([file])`。
 *
 * 内容脚本在隔离世界读不到 `__reactFiber$`，所以这些入口经后台注入 MAIN world，
 * 按 `data-file-id` 找到对应网格卡片的 `.group`，沿 fiber 向上找到 `file + handlers`，
 * 再调用对应原生回调。真正的删除仍要用户在弹出的原生确认框里点「确定删除」，
 * 移动也由 115 原生移动文件选择器接管，我们只负责打开原生入口。
 *
 * 注意：本函数会被 `func.toString()` 序列化后在页面主世界执行，
 * 函数体内严禁引用模块级变量、常量或外部辅助函数，也避免数组展开等可能被拆出外部 helper 的语法。
 */

import type { GridCardActionRequest, GridCardActionResponse } from '../shared/messages'

interface FiberLike {
  memoizedProps?: Record<string, unknown> | null
  pendingProps?: Record<string, unknown> | null
  return?: FiberLike | null
}

interface CardPropsLike {
  file?: unknown
  handlers?: Record<string, unknown> | null
}

/**
 * 在 115 新版页面 MAIN world 中执行网格卡片动作。
 * 必须保持完全自包含，供 `chrome.scripting.executeScript` 序列化执行。
 */
export function runGridCardActionIn115MainWorld(
  request: GridCardActionRequest,
): GridCardActionResponse {
  try {
    const fileId = request && typeof request.fileId === 'string' ? request.fileId : ''
    if (!fileId) return { ok: false, error: '缺少文件 ID' }

    // 按 data-file-id 精确匹配卡片，避免拼选择器时的转义问题
    let anchor: Element | null = null
    const cards = document.querySelectorAll('.file-grid-item')
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-file-id') === fileId) {
        anchor = cards[i].querySelector('.group') || cards[i]
        break
      }
    }
    if (!anchor) return { ok: false, error: '未找到对应网格卡片' }

    const record = anchor as unknown as Record<string, unknown>
    const keys = Object.keys(record)
    let fiber: FiberLike | null = null
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].indexOf('__reactFiber') === 0) {
        fiber = (record[keys[i]] as FiberLike) || null
        break
      }
    }
    if (!fiber) return { ok: false, error: '无法读取卡片组件状态' }

    for (let depth = 0; fiber && depth < 60; depth++) {
      const props = (fiber.memoizedProps || fiber.pendingProps) as CardPropsLike | null | undefined
      if (props && typeof props === 'object' && props.file && props.handlers) {
        if (request.action === 'delete') {
          const onDelete = props.handlers.on_delete
          if (typeof onDelete !== 'function') return { ok: false, error: '当前卡片不支持删除' }
          ;(onDelete as (files: unknown[]) => unknown).call(props.handlers, [props.file])
          return { ok: true }
        }
        if (request.action === 'move') {
          const onMove = props.handlers.on_move
          if (typeof onMove !== 'function') return { ok: false, error: '当前卡片不支持移动' }
          ;(onMove as (files: unknown[]) => unknown).call(props.handlers, [props.file])
          return { ok: true }
        }
        return { ok: false, error: '不支持的卡片动作' }
      }
      fiber = fiber.return || null
    }

    return { ok: false, error: '未找到卡片操作处理器（页面结构可能已变更）' }
  }
  catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    }
  }
}
