/**
 * 播放模式元数据：菜单选项、按钮图标、无障碍文案的唯一来源
 *
 * 三种模式各有独立图标：
 *   - 顺序播放：ListOrdered（列表顺序）
 *   - 单集循环：Repeat1（循环箭头 + 1）
 *   - 列表循环：Repeat（双循环箭头）
 * 菜单每项前缀用对应模式图标表示「这是什么模式」，选中态另由行高亮表达，不再用对号。
 */
import type { PlaybackMode } from '../state/content-state'
import { Icons } from '../../shared/icons'

export interface PlaybackModeOption {
  id: PlaybackMode
  label: string
  icon: () => string
}

export const PLAYBACK_MODE_OPTIONS: PlaybackModeOption[] = [
  { id: 'sequence', label: '顺序播放', icon: () => Icons.Sequence() },
  { id: 'loop-one', label: '单集循环', icon: () => Icons.RepeatOne() },
  { id: 'loop-all', label: '列表循环', icon: () => Icons.RepeatAll() },
]

export function getPlaybackModeOption(mode: PlaybackMode | string | undefined): PlaybackModeOption {
  return PLAYBACK_MODE_OPTIONS.find(option => option.id === mode) ?? PLAYBACK_MODE_OPTIONS[0]
}
