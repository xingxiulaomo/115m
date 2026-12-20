import { openModalShell } from '../../shared/ui/modal-shell'
import { renderModernSettings } from './settings-panel'
import tokensCss from './tokens.css?inline'
import settingsPanelCss from './settings-panel.css?inline'

export const MODERN_PANEL_CSS_ID = 'm115-modern-panel-css'

/**
 * 注入新版设置面板专属样式（与旧版面板样式互不干扰）
 */
export function injectModernPanelCss(doc: Document = document) {
  if (doc.getElementById(MODERN_PANEL_CSS_ID)) return
  const style = doc.createElement('style')
  style.id = MODERN_PANEL_CSS_ID
  style.textContent = [tokensCss, settingsPanelCss].join('\n')
  doc.head?.appendChild(style)
}

/**
 * 打开新版设置面板
 *
 * 两块内容分标签页：「侧栏导航」（拖拽排序）与「功能开关」（行为开关）。
 * 内容区按当前标签自然高度展示，切换时平滑过渡。
 */
export function openModernSettingsPanel(doc: Document = document) {
  injectModernPanelCss(doc)

  openModalShell(doc, {
    title: '115m 设置',
    render: container => renderModernSettings(doc, container),
  })
}
