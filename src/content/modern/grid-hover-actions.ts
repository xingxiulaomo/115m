/**
 * 新版网盘 · 网格卡片悬停操作胶囊公共容器
 *
 * 解压按钮（grid-unarchive）与删除按钮（grid-quick-delete）各自独立注入，
 * 但都挂进封面区同一个胶囊容器里，视觉上是一组操作而不是两颗漂浮方块：
 *   - 每张卡片都有容器；默认只有删除（单个 26×26 方形）；
 *   - 压缩包卡片额外有解压，并按「解压在左、删除在右」排进同一颗胶囊。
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

/** 取（或创建）卡片封面区的悬停操作胶囊容器 */
export function getGridActionsContainer(cover: HTMLElement, doc: Document = document): HTMLElement {
  const existing = cover.querySelector<HTMLElement>(`:scope > [${GRID_ACTIONS_ATTR}]`)
  if (existing) return existing

  const container = doc.createElement('div')
  container.className = GRID_ACTIONS_CLASS
  container.setAttribute(GRID_ACTIONS_ATTR, '1')
  cover.appendChild(container)
  return container
}
