import { createSettingsStore } from '../../shared/settings-store'

/** 网格卡片尺寸档位（见 `ModernSettings.gridCardSize`） */
export type GridCardSize = 'native' | 'large'

/**
 * 网格卡片尺寸表
 *
 * `min` 是网格列宽下限（CSS `grid-template-columns` 的 minmax 下限），
 * `height` 是卡片总高，`thumb` 是带封面文件夹里那张封面图的最大边长。
 * 两档按同一比例缩放（120 : 184 ≈ 144 : 220），换档只改 CSS 变量，不动 DOM。
 *
 * `native` = 115 原生观感（原生卡片 `h-[158px]` + 文字区 ≈ 184 高），`large` 是放大档。
 */
export const GRID_CARD_SIZES: Record<GridCardSize, {
  label: string
  min: number
  height: number
  thumb: number
  /** 预设里没记录时（普通文件图标）的大致尺寸 */
  fileIcon: number
}> = {
  native: { label: '原生', min: 120, height: 184, thumb: 112, fileIcon: 56 },
  large: { label: '大图', min: 144, height: 220, thumb: 132, fileIcon: 72 },
}

export const GRID_CARD_SIZE_IDS: GridCardSize[] = ['native', 'large']

/**
 * 新版（Next.js SPA）专属设置
 *
 * 与旧版数据完全隔离：
 *   - 存储键 m115:modern:settings（旧版是 m115_user_settings）
 *   - 事件名 m115:modern:settings-change（旧版是 m115:settings-change）
 *
 * 两者互不可见，砍掉任一版都不影响另一方。
 *
 * listCover / gridCover / gridVideoBadge / gridBadgeOnSecondLine / imageViewer
 * 属纯增强：设置面板不再提供开关，默认生效；键位与存值保留，
 * 老用户手动关过的继续尊重。
 */
export interface ModernSettings {
  /**
   * 左侧栏导航项，**数组顺序即渲染顺序**
   * 例如 ['wangpan', 'clouddownload', 'star', 'upload', 'recyclebin']
   */
  sidebarOrder: string[]
  /**
   * 列表封面放大：
   *   - 高度上限 = 行内容高，宽度吸附两档：横图 4:3、竖图 3:4（object-cover 填满）
   *   - 覆盖视频封面、图片文件预览图、文件夹封面三类
   *   - 文件夹多一圈黄色卡面
   * 关闭后恢复 115 原生 32×32 小图
   */
  listCover: boolean
  /**
   * 网格封面放大：
   *   - 原生优化：115 原生双色错层文件夹（自适应竖版/横版），整排底边齐平、完整不裁切
   *   - 缩略图 `_100` 升到 `_200`（≈14KB），放开 118px 文件名截断限制
   * 关闭后恢复 115 原生小图（64×64）
   */
  gridCover: boolean
  /**
   * 网格卡片尺寸档位：
   *   - `native`：默认 120×184（115 原生观感，一屏放得下更多）
   *   - `large`：大图 144×220（封面党 / 触屏友好）
   */
  gridCardSize: GridCardSize
  /**
   * 大图档位使用高清封面：_100/_200 升到 _800（≈168KB/张，约 12 倍）
   *
   * 实测 115 只支持 100/200/800/0 四档，没有 _400；该开关仅在大图档生效，默认关闭
   */
  gridCoverHd: boolean
  /**
   * 网格视图单击卡片直接打开（文件夹进入 / 图片预览 / 视频播放），
   * 左上角勾选框与 Ctrl / Shift 点击仍然是选中
   * 关闭后恢复 115 原生语义：单击 = 选中，双击 = 打开
   */
  gridClickOpen: boolean
  /**
   * 网格视频封面右下角角标：
   *   - 视频总时长（来自目录列表 play_long）
   *   - 有播放记录时追加蓝色观看进度（观看至 xx% / 已看完）
   * 关闭后不渲染角标，原生回退图标上的时长恢复显示
   */
  gridVideoBadge: boolean
  /**
   * 网格卡片把标签色点 / 备注图标等原生小标识移到文件名下一行
   * 关闭后恢复 115 原生：小标识与文件名同一行
   */
  gridBadgeOnSecondLine: boolean
  /**
   * 用自己的大图查看器接管新版图片点击：
   *   - 渐进加载：列表里已缓存的 `_100` 立刻铺底 → `_800` 替换 → 放大/停留才补原图
   *   - 键盘翻页 / 滚轮切图 / 双击缩放 / 底部胶卷条
   * 关闭后使用 115 原生看图器（每张都是 1.6MB 原图，慢）
   */
  imageViewer: boolean
  /**
   * 解压成功后把原压缩包移入回收站（与旧版同名开关语义一致）
   */
  deleteArchiveAfterExtraction: boolean
  /**
   * 悬浮菜单里要隐藏的原生按钮（data-menu-action 名单，如 ['share']）
   */
  quickMenuHide: string[]
  /**
   * 悬浮菜单里追加的快捷按钮：点击后转发给「更多」下拉里的原生动作
   * （如 ['tag', 'comment'] = 标签、备注），弹窗与保存逻辑全部是 115 原生的
   */
  quickMenuExtra: string[]
}

/** 默认顺序：全部文件置顶，云下载 → 星标 → 最近上传 → 回收站置底，其余默认关闭 */
export const DEFAULT_MODERN_SIDEBAR_ORDER: string[] = [
  'wangpan',
  'clouddownload',
  'star',
  'upload',
  'recyclebin',
]

export const DEFAULT_MODERN_SETTINGS: ModernSettings = {
  sidebarOrder: DEFAULT_MODERN_SIDEBAR_ORDER,
  listCover: true,
  gridCover: true,
  gridCardSize: 'native',
  gridCoverHd: false,
  gridClickOpen: true,
  gridVideoBadge: true,
  gridBadgeOnSecondLine: true,
  imageViewer: true,
  deleteArchiveAfterExtraction: false,
  quickMenuHide: ['share'],
  quickMenuExtra: ['tag', 'comment'],
}

/**
 * 悬浮菜单原生按钮中**允许隐藏**的（id = 原生 data-menu-action）
 *
 * 「下载」不在此列：它挂了直链改造（IDM/aria2 接管），藏掉等于砍功能；
 * 「删除」「更多」是安全兜底，不提供隐藏。
 */
export const QUICK_MENU_HIDEABLE: ReadonlyArray<{ id: string, label: string }> = [
  { id: 'share', label: '分享' },
  { id: 'move', label: '移动到…' },
  { id: 'rename', label: '重命名' },
  { id: 'top', label: '置顶' },
  { id: 'star', label: '星标' },
]

/**
 * 可以加进悬浮菜单的「更多」动作（id = 原生下拉条目的 data-menu-action，
 * 2026-11 从真实页面下拉枚举所得；悬浮菜单已有的动作不重复列出）
 */
export const QUICK_MENU_EXTRA_CATALOG: ReadonlyArray<{ id: string, label: string }> = [
  { id: 'tag', label: '标签' },
  { id: 'comment', label: '备注' },
  { id: 'rating', label: '评分' },
  { id: 'copy', label: '复制' },
  { id: 'move_to', label: '复制到…' },
  { id: 'properties', label: '属性' },
  { id: 'generate_cover', label: '生成封面' },
  { id: 'cover', label: '修改封面' },
  { id: 'encrypt', label: '加密隐藏' },
]

/** 快捷按钮上限：行宽有限，超过会被原生 overflow 裁掉（原生 8 颗 ≈ 1085px 行宽） */
export const MAX_QUICK_MENU_EXTRA = 4

export const MODERN_SETTINGS_KEY = 'm115:modern:settings'
export const MODERN_SETTINGS_EVENT = 'm115:modern:settings-change'

/**
 * 侧栏最多展示项数（含固定置顶的「全部文件」）
 *
 * 依据：72px 窄栏下单项 54px + 间距 6px = 60px，
 * 常规 1080p 窗口可用高度约 745px，恰好放下 12 项；
 * 再多会压到底部设置按钮与用户头像区。超出部分不渲染，
 * 窗口更矮时再由侧栏自身滚动兜底。
 */
export const MAX_MODERN_SIDEBAR_ITEMS = 12

function normalizeSidebarOrder(raw: unknown, defaults: ModernSettings): string[] {
  if (!Array.isArray(raw)) return [...defaults.sidebarOrder]

  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue
    seen.add(item)
    result.push(item)
  }

  // 全部文件是固定基座，必须存在且永远置顶；总项数按上限截断
  const withoutBase = result.filter(id => id !== 'wangpan')
  return ['wangpan', ...withoutBase].slice(0, MAX_MODERN_SIDEBAR_ITEMS)
}

/** 按 catalog 过滤未知 id / 去重 / 截断上限 */
function normalizeQuickList(raw: unknown, ids: string[], cap: number): string[] {
  const allowed = new Set(ids)
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of Array.isArray(raw) ? raw : []) {
    if (typeof item !== 'string' || !allowed.has(item) || seen.has(item)) continue
    seen.add(item)
    result.push(item)
    if (result.length >= cap) break
  }
  return result
}

const modernStore = createSettingsStore<ModernSettings>({
  storageKey: MODERN_SETTINGS_KEY,
  eventName: MODERN_SETTINGS_EVENT,
  defaults: DEFAULT_MODERN_SETTINGS,
  normalize: (raw, defaults) => ({
    sidebarOrder: normalizeSidebarOrder(raw?.sidebarOrder, defaults),
    listCover: typeof raw?.listCover === 'boolean' ? raw.listCover : defaults.listCover,
    gridCover: typeof raw?.gridCover === 'boolean' ? raw.gridCover : defaults.gridCover,
    gridCardSize: GRID_CARD_SIZE_IDS.includes(raw?.gridCardSize as GridCardSize)
      ? raw?.gridCardSize as GridCardSize
      : defaults.gridCardSize,
    gridCoverHd: typeof raw?.gridCoverHd === 'boolean' ? raw.gridCoverHd : defaults.gridCoverHd,
    gridClickOpen: typeof raw?.gridClickOpen === 'boolean' ? raw.gridClickOpen : defaults.gridClickOpen,
    gridVideoBadge: typeof raw?.gridVideoBadge === 'boolean' ? raw.gridVideoBadge : defaults.gridVideoBadge,
    gridBadgeOnSecondLine: typeof raw?.gridBadgeOnSecondLine === 'boolean'
      ? raw.gridBadgeOnSecondLine
      : defaults.gridBadgeOnSecondLine,
    imageViewer: typeof raw?.imageViewer === 'boolean' ? raw.imageViewer : defaults.imageViewer,
    deleteArchiveAfterExtraction: typeof raw?.deleteArchiveAfterExtraction === 'boolean'
      ? raw.deleteArchiveAfterExtraction
      : defaults.deleteArchiveAfterExtraction,
    quickMenuHide: normalizeQuickList(
      raw?.quickMenuHide,
      QUICK_MENU_HIDEABLE.map(entry => entry.id),
      QUICK_MENU_HIDEABLE.length,
    ),
    quickMenuExtra: normalizeQuickList(
      raw?.quickMenuExtra,
      QUICK_MENU_EXTRA_CATALOG.map(entry => entry.id),
      MAX_QUICK_MENU_EXTRA,
    ),
  }),
})

/** 读取新版设置 */
export const getModernSettings = modernStore.get

/** 局部更新新版设置 */
export const updateModernSettings = modernStore.update

/** 订阅新版设置变更（不响应旧版事件） */
export const subscribeModernSettings = modernStore.subscribe

/** 重置新版设置 */
export const resetModernSettings = modernStore.reset
