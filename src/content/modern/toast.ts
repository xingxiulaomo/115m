/**
 * 115m 现代版 · 全局 Toast 提示优化
 *
 * 115 新版使用了复古的 170px 橙色巨大方块提示（带 80px 高远古感叹号雪碧图），
 * 居中直接遮挡屏幕，又丑又挡视线。
 * 此模块将其重塑为顶部极简半透明圆角胶囊（Capsule Toast）。
 */

const TOAST_STYLE_ID = 'm115-modern-toast-style'

const TOAST_CSS = `
  /* 将屏幕居中大弹窗移至顶部居中 */
  ol.fixed.top-1\\/2.left-1\\/2.z-\\[99999\\] {
    top: 28px !important;
    transform: translateX(-50%) !important;
  }

  /* 改造 Radix Toast 卡片为现代圆角胶囊 */
  ol.fixed.top-1\\/2.left-1\\/2.z-\\[99999\\] li[data-radix-collection-item] {
    width: auto !important;
    min-width: 140px !important;
    max-width: 420px !important;
    min-height: unset !important;
    padding: 9px 20px !important;
    border-radius: 9999px !important;
    display: inline-flex !important;
    align-items: center !important;
    justify-content: center !important;
    gap: 8px !important;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.16) !important;
    backdrop-filter: blur(8px) !important;
    background: rgba(248, 149, 0, 0.95) !important;
    transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1) !important;
  }

  /* 彻底隐藏 80px 高的远古感叹号雪碧图 */
  ol.fixed.top-1\\/2.left-1\\/2.z-\\[99999\\] li[data-radix-collection-item] > i {
    display: none !important;
  }

  /* 内部文字自适应排版 */
  ol.fixed.top-1\\/2.left-1\\/2.z-\\[99999\\] li[data-radix-collection-item] > div {
    font-size: 14px !important;
    line-height: 20px !important;
    font-weight: 500 !important;
    white-space: nowrap !important;
    overflow: hidden !important;
    text-overflow: ellipsis !important;
  }
`

export function initModernToast(doc: Document = document): () => void {
  let styleEl = doc.getElementById(TOAST_STYLE_ID) as HTMLStyleElement | null
  if (!styleEl) {
    styleEl = doc.createElement('style')
    styleEl.id = TOAST_STYLE_ID
    styleEl.textContent = TOAST_CSS
    ;(doc.head ?? doc.documentElement)?.appendChild(styleEl)
  }

  return () => {
    styleEl?.remove()
  }
}
