/**
 * 新版网盘 · 网格卡片悬停操作胶囊公共容器
 *
 * 解压按钮（grid-unarchive）与删除按钮（grid-quick-delete）各自独立注入，
 * 但都挂进卡片 `.group` 底部同一个横向容器里，按两端排布：
 *   - 每张卡片右下角固定是删除（原拖拽手柄位置，拖拽手柄已在网格视图隐藏）；
 *   - 压缩包卡片左下角额外出现解压；透明无底色，悬停卡片时淡入，悬停按钮再上色。
 *
 * 样式采用引用计数：两个模块各自持有 lease，全部 dispose 后才摘掉 <style>，
 * 避免先退出的一方把另一方还在用的样式删掉。
 */

import hoverActionsCss from './grid-hover-actions.css?inline'

export const GRID_ACTIONS_ATTR = 'data-m115-grid-actions'
export const GRID_ACTIONS_CLASS = 'm115-grid-actions'
export const GRID_HOVER_ACTIONS_STYLE_ID = 'm115-grid-hover-actions-css'
export const GRID_HOVER_ACTIONS_CSS = hoverActionsCss

interface StyleLease {
  el: HTMLStyleElement
  refs: number
}

const styleLeases = new WeakMap<Document, StyleLease>()

/** 获取共享样式的引用租约，返回释放函数（重复调用安全） */
export function acquireGridHoverActionsStyle(doc: Document = document): () => void {
  let lease = styleLeases.get(doc)
  if (!lease) {
    let el = doc.getElementById(GRID_HOVER_ACTIONS_STYLE_ID) as HTMLStyleElement | null
    if (!el) {
      el = doc.createElement('style')
      el.id = GRID_HOVER_ACTIONS_STYLE_ID
      el.textContent = hoverActionsCss
      ;(doc.head ?? doc.documentElement)?.appendChild(el)
    }
    lease = { el, refs: 0 }
    styleLeases.set(doc, lease)
  }
  lease.refs += 1

  let released = false
  return () => {
    if (released) return
    released = true
    const current = styleLeases.get(doc)
    if (!current) return
    current.refs -= 1
    if (current.refs <= 0) {
      current.el.remove()
      styleLeases.delete(doc)
    }
  }
}

/** 取（或创建）卡片底部的悬停操作容器（挂在 `.group` 直接子级） */
export function getGridActionsContainer(group: HTMLElement, doc: Document = document): HTMLElement {
  const existing = group.querySelector<HTMLElement>(`:scope > [${GRID_ACTIONS_ATTR}]`)
  if (existing) return existing

  const container = doc.createElement('div')
  container.className = GRID_ACTIONS_CLASS
  container.setAttribute(GRID_ACTIONS_ATTR, '1')
  group.appendChild(container)
  return container
}
