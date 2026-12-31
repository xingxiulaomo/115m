import type { OverlayTagItem } from '../types/overlay-types'

/** 115 标签色板里的「无颜色 / 白色」在深色播放器里统一退回浅灰点 */
const TAG_DOT_FALLBACK_COLOR = '#ccc'

export interface TagDotState {
  color: string
  /** 悬停提示展示全部标签名（卡片只画一枚色点，名称靠 title 补全） */
  title: string
}

/** 把 115 返回的颜色收敛成可安全写入样式的值 */
function normalizeTagColor(raw?: string): string {
  const color = (raw || '').trim()
  if (!color) return TAG_DOT_FALLBACK_COLOR
  if (/^#fff(?:fff)?$/i.test(color)) return TAG_DOT_FALLBACK_COLOR
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) return color
  return TAG_DOT_FALLBACK_COLOR
}

/**
 * 取一枚标签状态点：
 * 115 一个文件可以挂多个标签，但卡片上只显示一枚标签色点，播放器沿用同一规则，
 * 取第一个标签的颜色；完整标签名放进 title 提示，避免信息丢失。
 */
export function getTagDotState(labels?: OverlayTagItem[]): TagDotState | null {
  if (!Array.isArray(labels) || labels.length === 0) return null
  const primary = labels.find(label => !!label && (!!label.name || !!label.color))
  if (!primary) return null
  const names = labels.map(label => label.name.trim()).filter(Boolean)
  return {
    color: normalizeTagColor(primary.color),
    title: `标签：${names.length ? names.join('、') : '已标记'}`,
  }
}
