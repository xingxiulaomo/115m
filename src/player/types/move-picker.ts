/**
 * 移动目标选择器（宿主可注入的纯类型）
 *
 * 底座默认行为 = 自建 `MoveDialog`（旧版播放器现状，一行不变）。
 * 新版宿主可以注入一个「原生文件选择器」的实现，把选目标这一步交给 115 官方组件；
 * 注入失败或实现不可用时返回 null，底座自动回落到自建对话框。
 *
 * 放在 types 下：只有接口没有实现，底座与宿主都不必互相依赖。
 */

import type { OverlayPathItem } from './overlay-types'

export interface MoveTargetPickRequest {
  /** 要移动的文件 id（fid） */
  fileId: string
  /** 起点目录 cid（通常是该视频当前所在目录） */
  initialCid: string
  /** 文件名，仅用于提示文案 */
  fileName?: string
}

export interface MoveTargetPickResult {
  /** 是否真的完成了移动 */
  moved: boolean
  /** 移动后的目标目录 cid */
  targetCid?: string
  /**
   * 目标目录的完整路径（选择器当场就能给出，不必等接口）。
   *
   * 用途：移动后立即刷新左上角面包屑。`/files/video` 的 `parent_id` 在移动后
   * 可能短暂还是旧值，只靠它拉路径会让面包屑停在原地，所以先落地这份路径，
   * 再用接口结果校正（见 `PlaybackSession#loadBreadcrumb` 的 `expectLastCid`）。
   */
  targetPath?: OverlayPathItem[]
}

export interface MoveTargetPicker {
  /**
   * 让用户选目标并完成移动。
   * 返回 null 表示「这个选择器不可用」，调用方应当回落到自建对话框。
   * 返回 `{ moved: false }` 表示用户主动取消，不再回落。
   */
  pick: (request: MoveTargetPickRequest) => Promise<MoveTargetPickResult | null>
}
