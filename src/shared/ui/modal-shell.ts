/**
 * 新版设置弹窗外壳（零业务）
 *
 * 只负责：遮罩、居中面板、标题栏、右侧动作插槽、Esc/点击遮罩关闭。
 * 具体内容由调用方通过 render / actions 传入，从而让新旧两版各用各的内容，
 * 砍掉任一版时外壳一行都不用改。
 *
 * 注意：115 新版页面自带 Tailwind 预置样式，其中 `button { background: transparent;
 * border: 0; padding: 0 }` 带 `:not(#\#)` 提权，普类选择器根本压不住，
 * 因此这里的可点击控件统一用 `div[role=button]`，彻底避开该命中选择器。
 */

export const MODAL_SHELL_ID = 'm115-settings-modal'

/** 关闭图标（SVG，避免字符在不同字体下变形） */
const CLOSE_ICON_SVG = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
  <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
</svg>`

export interface ModalShellOptions {
  title: string
  version?: string
  /** 点底部「关于」时触发（用于「关于」浮层） */
  onAboutClick?: (anchor: HTMLElement) => void
  /** 主内容渲染 */
  render: (container: HTMLElement) => void
  /** 标题栏右侧的额外动作按钮，位于关闭按钮左侧 */
  actions?: HTMLElement[]
  /** 关闭时的清理回调 */
  onClose?: () => void
}

/** 把 div 包装成可点击控件（点击 + Enter/Space） */
function makeActivatable(el: HTMLElement, onActivate: () => void) {
  el.setAttribute('role', 'button')
  el.tabIndex = 0
  el.addEventListener('click', (event) => {
    event.stopPropagation()
    onActivate()
  })
  el.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation()
    onActivate()
  })
}

export function closeModalShell(doc: Document = document) {
  const existing = doc.getElementById(MODAL_SHELL_ID)
  if (!existing) return
  existing.dispatchEvent(new CustomEvent('m115:shell-close'))
  existing.remove()
}

export function openModalShell(doc: Document = document, options: ModalShellOptions) {
  closeModalShell(doc)

  const overlay = doc.createElement('div')
  overlay.id = MODAL_SHELL_ID
  overlay.className = 'm115-settings-overlay'

  const panel = doc.createElement('div')
  panel.className = 'm115-settings-panel m115-modern-scope'

  // ---- Header ----
  const header = doc.createElement('div')
  header.className = 'm115-settings-header'

  const titleGroup = doc.createElement('div')
  titleGroup.className = 'm115-settings-title-group'

  const title = doc.createElement('span')
  title.className = 'm115-settings-title'
  title.textContent = options.title

  titleGroup.appendChild(title)

  // 右侧动作区
  const actions = doc.createElement('div')
  actions.className = 'm115-settings-header-actions'

  options.actions?.forEach(el => actions.appendChild(el))

  // 关闭按钮（SVG 图标）
  const closeX = doc.createElement('div')
  closeX.className = 'm115-settings-close-btn'
  closeX.title = '关闭 (Esc)'
  closeX.setAttribute('aria-label', '关闭')
  closeX.innerHTML = CLOSE_ICON_SVG
  makeActivatable(closeX, () => closeModalShell(doc))
  actions.appendChild(closeX)

  header.appendChild(titleGroup)
  header.appendChild(actions)

  // ---- Body ----
  const body = doc.createElement('div')
  body.className = 'm115-settings-body'

  // ---- Footer：右下角版本号标签，点击看「关于」 ----
  let footer: HTMLElement | null = null
  if (options.version) {
    footer = doc.createElement('div')
    footer.className = 'm115-settings-footer'

    const badge = doc.createElement('span')
    badge.className = 'm115-settings-badge'
    badge.textContent = `v${options.version}`

    if (options.onAboutClick) {
      badge.classList.add('is-clickable')
      badge.title = '关于 115m'
      makeActivatable(badge, () => options.onAboutClick?.(badge))
    }

    footer.appendChild(badge)
  }

  // ---- 关闭逻辑 ----
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closeModalShell(doc)
  })

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      closeModalShell(doc)
      doc.removeEventListener('keydown', handleKeyDown)
    }
  }
  doc.addEventListener('keydown', handleKeyDown)

  overlay.addEventListener('m115:shell-close', () => {
    doc.removeEventListener('keydown', handleKeyDown)
    options.onClose?.()
  })

  // ---- 组装 ----
  panel.appendChild(header)
  panel.appendChild(body)
  if (footer) panel.appendChild(footer)
  overlay.appendChild(panel)

  options.render(body)
  doc.body.appendChild(overlay)
}
