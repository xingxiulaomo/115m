/**
 * 查看器对外的契约类型（自洽，不依赖任何页面驱动）
 *
 * 为什么在自己的目录里再定义一份：
 *   legacy 的 `MediaWallImageItem` 是旧版网格驱动的内部类型，新版若直接引用它，
 *   就形成 modern → legacy 的硬依赖，违反「删掉任一端另一端零改动」的隔离铁律。
 *   这里定义的是**结构超集**（字段只放宽、不收紧），旧版的 item 可直接传入。
 */

export interface ViewerItem {
  id: string
  title: string
  /** 列表/网格里已经在显示的小图（`_100`），打开瞬间必然命中浏览器缓存 */
  thumbUrl: string
  /** 原图（`_0`），只在放大或停留时才拉 */
  originalUrl: string
  fileId?: string
  parentId?: string
  pickCode?: string
  sourceItem?: HTMLElement
  open?: () => void
  select?: (event?: MouseEvent) => void
  contextMenu?: (event: MouseEvent) => void
}

export interface LightboxController {
  open: (items: ViewerItem[], startIndex: number) => void
  /** 拆掉遮罩并解绑全局监听（宿主关闭功能时用） */
  destroy?: () => void
}

/** 扩展上下文失效（重载扩展后旧页面）的标记 */
export interface RuntimeContextInvalidatedResult {
  runtimeContextInvalidated: true
}

/**
 * 发消息给背景页的最小契约。
 * 由宿主注入（旧版注入带保活/熔断的实现，新版注入自己的），查看器不关心实现。
 */
export type SendRuntimeMessageSafe = <T = unknown>(
  message: unknown,
  retries?: number,
  delay?: number,
) => Promise<T | RuntimeContextInvalidatedResult | null>

export interface ViewerOptions {
  /**
   * 图片加载管线：
   *   - `direct`（默认，等于旧版现状）：直接加载原图，缓存未命中时先透明再淡入
   *   - `progressive`：`_100` 立即铺底 → `_800` 替换 → 放大/停留才补 `_0`
   */
  loading?: 'direct' | 'progressive'
}
