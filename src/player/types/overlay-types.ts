/**
 * Overlay 领域类型：播放器 overlay 的纯类型定义。
 * 与 UI 实现解耦，供领域/服务模块引用，避免依赖最大 UI 模块（overlay.ts）。
 */

export interface OverlayPathItem {
  cid: string
  name: string
}

/** 115 文件标签（列表接口 `fl` 字段；`color` 为 115 的 `#RRGGBB` 或 `#ffffff` 表示无颜色） */
export interface OverlayTagItem {
  id: string
  name: string
  color?: string
}

export interface OverlayPlaylistItem {
  pickCode: string
  fileId: string
  name: string
  size?: string
  isMarked?: boolean
  duration?: number
  sha?: string
  cid?: string
  /** 官方云端封面（列表接口的 `u` 字段）；官方未生成时为空 */
  coverUrl?: string
  /** 该文件已设置的标签（115 列表接口的 `fl` 字段）；新版播放器「标签」入口用 */
  labels?: OverlayTagItem[]
  progressSec?: number
  progressPercent?: number
  /** 云端已标记看完（115 watch_end），列表卡片显示「已看完」而非进度条 */
  watched?: boolean
}

/** 「标签」入口交给宿主的上下文：宿主用 115 接口读写，底座不碰网络 */
export interface PlayerTagContext {
  fileId: string
  name: string
  labels: OverlayTagItem[]
}

export interface OverlayPlaybackNavState {
  hasPrevious: boolean
  hasNext: boolean
  previousTitle?: string
  nextTitle?: string
  currentIndex?: number
  totalCount?: number
}

