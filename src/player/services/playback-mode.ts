/**
 * 播放模式持久化（顺序播放 / 单集循环 / 列表循环）
 *
 * 模式写 localStorage，跨会话记忆；旧版整页播放器与新播放器壳共用同一份。
 * 读写都做异常兜底：隐私模式下存储不可用时退回默认「顺序播放」。
 */
import type { PlaybackMode } from '../state/content-state'

export const PLAYBACK_MODE_STORAGE_KEY = '115m-playback-mode'

export function isPlaybackMode(value: unknown): value is PlaybackMode {
  return value === 'sequence' || value === 'loop-one' || value === 'loop-all'
}

/** 读取已记忆的播放模式；无记录或值非法时回退「顺序播放」 */
export function loadPlaybackMode(): PlaybackMode {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(PLAYBACK_MODE_STORAGE_KEY)
      if (isPlaybackMode(saved)) return saved
    }
  }
  catch {
    // ignore
  }
  return 'sequence'
}

/** 记住用户选择的播放模式 */
export function savePlaybackMode(mode: PlaybackMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PLAYBACK_MODE_STORAGE_KEY, mode)
    }
  }
  catch {
    // ignore
  }
}
