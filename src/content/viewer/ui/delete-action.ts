/**
 * 查看器删除操作胶囊组件 (Delete Action)
 * 单一职责：右下角黑曜石晶体微胶囊、悬停浮现、115 后台删除联动与反馈
 */

import { Icons } from '../../../shared/icons'
import type { ViewerStore } from '../state/viewer-store'
import { showToast } from '../../../shared/ui/toast'
import { isRuntimeContextInvalidatedResult } from '../runtime'
import type { SendRuntimeMessageSafe } from '../types'

export function mountDeleteAction(
  doc: Document,
  store: ViewerStore,
  sendRuntimeMessageSafe: SendRuntimeMessageSafe,
): HTMLElement {
  const deleteBtn = doc.createElement('button')
  deleteBtn.type = 'button'
  deleteBtn.className = 'm115-viewer-frame-delete m115-v2-delete-capsule delete'
  deleteBtn.title = '删除当前图片'
  deleteBtn.setAttribute('aria-label', '删除当前图片')
  deleteBtn.innerHTML = `${Icons.Trash()} <span>删除</span>`

  let isDeleting = false

  const handleDelete = async () => {
    if (isDeleting) return
    const current = store.getCurrentItem()
    if (!current?.fileId) return
    isDeleting = true
    try {
      const response = await sendRuntimeMessageSafe<{ ok?: boolean, error?: string }>({
        type: 'DELETE_FILE',
        data: {
          fileId: current.fileId,
          parentId: current.parentId,
          pickCode: current.pickCode,
        },
      })
      if (isRuntimeContextInvalidatedResult(response)) throw new Error('扩展已更新，请刷新页面后继续使用')
      const data = response as { ok?: boolean, error?: string } | null
      if (!data?.ok) throw new Error(data?.error || '删除失败')

      current.sourceItem?.remove()
      showToast(doc, '已删除', { className: 'm115-viewer-toast', duration: 1600 })

      store.removeItem(current.fileId)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '删除失败'
      showToast(doc, msg, { className: 'm115-viewer-toast', duration: 1600 })
    } finally {
      isDeleting = false
    }
  }

  deleteBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    handleDelete()
  })

  store.subscribe((state, prev) => {
    if (!state.isOpen) return
    if (state.isFilmstripCollapsed !== prev.isFilmstripCollapsed || !prev.isOpen) {
      deleteBtn.classList.toggle('thumbs-collapsed', state.isFilmstripCollapsed)
    }
  })

  return deleteBtn
}
