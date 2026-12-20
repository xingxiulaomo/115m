/**
 * 新版网盘 · 网格视图「第二行避让右下角操作按钮」
 *
 * 文字区第二行现在承担标签色点、备注图标与原生大小/时间的混排。
 * 大多数卡片居中放得下，但当「标签 + 备注 + 视频进度/大文件大小」同时出现时，
 * 居中后的第二行右缘会压到右下角的悬停删除按钮（原拖拽手柄位置）。
 *
 * 这里不牺牲普通卡片的居中观感：只测量「带小标识」的卡片第二行组合宽度，
 * 仅当它按原布局居中会碰到按钮时，才给卡片打 `data-m115-row2-shift` 标记；
 * grid-cover.css 据此在文字区右侧让出 16px，并用负 margin 把文件名撑回整卡居中。
 * 目录切换 / 虚拟列表复用 / 窗口缩放 / 卡片尺寸档位切换后都会重新测量。
 */

/** <html> 上的开关属性：开启「标签/备注小标识移到第二行」布局 */
export const GRID_BADGE_ROW_ATTR = 'data-m115-grid-badge-row'
export const GRID_ROW2_SHIFT_ATTR = 'data-m115-row2-shift'

const CARD_SELECTOR = '.file-grid-item'
/** 按钮左侧再留 2px 呼吸间距，避免亚像素舍入贴边 */
const ROW2_SAFE_GAP_PX = 2
/** 拖拽手柄隐藏后按右下角删除按钮兜底占位：右内边距 4px + 按钮宽 20px = 24px，再加 2px 呼吸 */
const DEFAULT_HANDLE_RESERVE_PX = 26

function outerWidth(el: HTMLElement, doc: Document): number {
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0) return 0
  const win = doc.defaultView
  if (!win) return rect.width
  const cs = win.getComputedStyle(el)
  const marginLeft = Number.parseFloat(cs.marginLeft) || 0
  const marginRight = Number.parseFloat(cs.marginRight) || 0
  return rect.width + marginLeft + marginRight
}

/** 判断单张卡片的第二行若保持居中是否会撞上右下角操作按钮 */
export function gridRow2NeedsShift(card: HTMLElement, doc: Document = card.ownerDocument ?? document): boolean {
  const textCenter = card.querySelector<HTMLElement>(':scope > .group > div.text-center')
  if (!textCenter) return false

  const row1 = textCenter.children[0]?.querySelector<HTMLElement>('div')
  const row2 = textCenter.children[1] as HTMLElement | undefined
  const name = row1?.querySelector<HTMLElement>('span.overflow-hidden.whitespace-nowrap[title]')
  if (!row1 || !row2 || !name) return false

  // 小标识 = 第一行里除文件名外的节点（标签色点、备注图标等）
  const badges = Array.from(row1.children).filter(
    child => child !== name && !child.contains(name) && !name.contains(child),
  ) as HTMLElement[]
  if (!badges.length) return false

  const tcRect = textCenter.getBoundingClientRect()
  if (tcRect.width <= 0) return false

  const combinedWidth = badges.reduce((sum, badge) => sum + outerWidth(badge, doc), 0)
    + outerWidth(row2, doc)
  if (combinedWidth <= 0) return false

  // 未标记时的布局：第二行整体居中于文字区
  const rightEdge = tcRect.left + tcRect.width / 2 + combinedWidth / 2

  const handle = card.querySelector<HTMLElement>(':scope > .group > .drag-handle')
  const handleRect = handle?.getBoundingClientRect()
  const handleLeft = handleRect && handleRect.width > 0
    ? handleRect.left
    : tcRect.right - DEFAULT_HANDLE_RESERVE_PX

  return rightEdge > handleLeft - ROW2_SAFE_GAP_PX
}

/** 清除所有第二行避让标记（关闭「小标识移到第二行」或停用时调用） */
export function clearGridRow2Fit(doc: Document = document): void {
  for (const card of doc.querySelectorAll(`[${GRID_ROW2_SHIFT_ATTR}]`)) {
    card.removeAttribute(GRID_ROW2_SHIFT_ATTR)
  }
}

/** 批量同步所有网格卡片的第二行避让标记，返回改动张数 */
export function syncGridRow2Fit(doc: Document = document): number {
  // 布局开关没开（小标识仍在文件名同一行）时不需要避让，顺手清掉旧标记
  if (!doc.documentElement?.hasAttribute(GRID_BADGE_ROW_ATTR)) {
    clearGridRow2Fit(doc)
    return 0
  }
  let changed = 0
  for (const card of doc.querySelectorAll<HTMLElement>(CARD_SELECTOR)) {
    const needed = gridRow2NeedsShift(card, doc)
    const marked = card.hasAttribute(GRID_ROW2_SHIFT_ATTR)
    if (needed === marked) continue
    if (needed) card.setAttribute(GRID_ROW2_SHIFT_ATTR, '1')
    else card.removeAttribute(GRID_ROW2_SHIFT_ATTR)
    changed += 1
  }
  return changed
}
