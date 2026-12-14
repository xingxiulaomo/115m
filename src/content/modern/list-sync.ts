/**
 * 115m 现代版 · 列表项动态同步
 *
 * 【重要铁律】新版 115 是 React 虚拟列表架构。
 * 严禁使用原生 DOM `node.remove()` 强行移除列表行！
 * 否则 React 在后续协调（Reconciliation）与卸载节点时会抛出：
 * "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node."
 * 导致整个页面白屏崩溃（触发 React ErrorBoundary）。
 *
 * 正确且唯一的同步做法：
 * 由后台通过 `refreshListPageIn115Tab` 在主世界（MAIN world）调用官方暴露的
 * `window.refreshAllFilesFileList()`，让 React 底层状态自然重新拉取并重绘。
 */

export function initModernListSync(_doc: Document = document): () => void {
  // 保持空实现导出，保证接口稳定
  return () => {}
}
