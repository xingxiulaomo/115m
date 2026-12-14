/**
 * 新版网盘 · 用 115m 自己的大图查看器接管图片点击
 *
 * 为什么值得接管：115 原生看图器每翻一张都直接拉 `_0` 原图（实测 2160×2880 / 1.6MB，
 * 且是 baseline JPEG 不能渐进渲染），所以必然出现"白屏等图"。
 * 我们走 CDN 已有的四档：`_100`（列表里已缓存，0 请求）→ `_800`（168KB）→ `_0`（放大才拉）。
 *
 * 边界：
 *   - 只接管**图片文件**的缩略图点击，文件夹、视频、普通文件一律放行
 *   - 拦截在 window 的 capture 阶段，先于 115 自己的 React 监听，
 *     因此原生看图器不会打开，那 1.6MB 也不会白拉
 *   - 列表/网格都用 `[data-file-id]` 作为行/卡片锚点，不依赖具体类名顺序
 */

import { createImageViewer } from '../../viewer'
import { VARIANT_FULL, withImageVariant } from '../../viewer/variant'
import type { LightboxController, SendRuntimeMessageSafe, ViewerItem } from '../../viewer/types'
import type { FidMapLoader } from '../list-fid-map'
import { readPlaylistCid } from '../list-fid-map'
import { isVideoRow } from '../list-native-play'
import { getModernSettings, subscribeModernSettings } from '../settings'

const THUMB_SELECTOR = 'img[src*="thumb.115.com"]'
/** 文件夹卡面里的封面也来自 thumb 服务，但它在 .absolute 覆盖层里，必须排除 */
const FOLDER_OVERLAY = 'div.absolute'

export interface ModernImageEntry {
  row: HTMLElement
  fileId: string
  title: string
  thumbUrl: string
}

export interface ModernImageViewerOptions {
  /** 行悬浮菜单共用同一份 fid→pickCode 映射；删除时用它清封面缓存 */
  loadFidMap?: FidMapLoader
}

/** 取这一行里真正的图片缩略图（排除文件夹卡面封面、图标等） */
function pickThumb(row: HTMLElement): HTMLImageElement | null {
  for (const img of row.querySelectorAll<HTMLImageElement>(THUMB_SELECTOR)) {
    if (img.closest(FOLDER_OVERLAY)) continue
    return img
  }
  return null
}

function readTitle(row: HTMLElement, img: HTMLImageElement): string {
  const nameEl = row.querySelector<HTMLElement>('.file-name-responsive, [class*="file-name"]')
  const fromText = (nameEl?.textContent || '').trim()
  if (fromText) return fromText
  return img.getAttribute('alt') || img.getAttribute('title') || '图片'
}

/**
 * 收集当前页面上所有可看的图片（列表行 / 网格卡片），按 DOM 顺序。
 * 115 是双层同名行结构，按 fileId 去重可保证外层优先、不会重复。
 */
export function collectImageEntries(doc: Document): ModernImageEntry[] {
  const rows = doc.querySelectorAll<HTMLElement>('[data-file-id]')
  const seen = new Set<string>()
  const entries: ModernImageEntry[] = []

  for (const row of rows) {
    const fileId = row.getAttribute('data-file-id') || ''
    if (!fileId || seen.has(fileId)) continue

    // 文件夹行一定有官方 folder 图标；有它就不是图片
    if (row.querySelector('img[src*="/icons/types/folder"]')) continue

    // 视频行必须先排除：视频封面（尤其**还没生成云端封面**的那些）
    // 也走 thumb 服务，只看缩略图来源会把视频当成图片收进看图列表
    if (isVideoRow(row)) continue

    // 隐藏扩展名时标题里也没有后缀，所以判定只认「缩略图来源」：
    // thumb 服务的直子图 = 图片文件；文件夹卡面封面在 .absolute 里，已被 pickThumb 排除。
    const img = pickThumb(row)
    if (!img) continue

    seen.add(fileId)
    entries.push({
      row,
      fileId,
      title: readTitle(row, img),
      thumbUrl: img.src || img.getAttribute('src') || '',
    })
  }

  return entries
}

/**
 * 这一行是不是图片文件：
 * 缩略图来自 thumb 服务，且不在文件夹卡面的 `.absolute` 覆盖层里。
 * 视频行一律不算——没生成云端封面的视频，封面也来自 thumb 服务，
 * 那时会同时冒出「115看图」和「115播放」两个入口（点缩略图还会错开看图器）。
 */
export function isImageRow(row: HTMLElement): boolean {
  if (row.querySelector('img[src*="/icons/types/folder"]')) return false
  if (isVideoRow(row)) return false
  return pickThumb(row) !== null
}

/** 把点击位置映射回它的行：缩略图、缩略图容器、以及文件名都算"打开大图" */
function resolveClickedRow(target: EventTarget | null, doc: Document): HTMLElement | null {
  if (!(target instanceof doc.defaultView!.HTMLElement)) return null
  // 勾选框 / 图标按钮 / 悬浮菜单里的操作一律放行
  if (target.closest('input, button')) return null

  const row = target.closest<HTMLElement>('[data-file-id]')
  if (!row) return null
  // 视频行放行（缩略图可能也来自 thumb 服务，别把视频播放拦成看图）
  if (isVideoRow(row)) return null

  const thumb = pickThumb(row)
  if (!thumb) return null

  // 1. 缩略图本身或它的直接容器
  if (thumb.contains(target) || thumb.parentElement?.contains(target)) return row

  // 2. 文件名：原生点名字会开原生看图器，这里同样接管，避免两套看图器混用
  const nameEl = row.querySelector<HTMLElement>('.file-name-responsive, [class*="file-name"]')
  if (nameEl && nameEl.contains(target)) return row

  return null
}

/** 合成事件标记：菜单「115看图」用它绕过我们自己的拦截 */
const NATIVE_VIEWER_FLAG = '__m115NativeViewer'

function isNativeFlagged(event: Event): boolean {
  return (event as Event & Record<string, unknown>)[NATIVE_VIEWER_FLAG] === true
}

/**
 * 用 115 原生看图器打开某一行（模拟用户点文件名）
 *
 * 原生看图器由 pointerdown 触发，所以只发 click 打不开；两个事件都要补标记，
 * 否则会被我们自己的拦截吃掉。
 */
export function openNativeImageViewer(row: HTMLElement, view?: Window): void {
  const nameEl = row.querySelector<HTMLElement>('.file-name-responsive, [class*="file-name"]')
  if (!nameEl) return

  // 默认用节点自己的 window：跨 document / 测试环境都最可靠
  const win = view ?? row.ownerDocument.defaultView ?? window
  const base = { bubbles: true, cancelable: true, view: win, button: 0 }

  const down = createSyntheticEvent('pointerdown', { ...base, buttons: 1 })
  down[NATIVE_VIEWER_FLAG] = true
  nameEl.dispatchEvent(down)

  const click = createSyntheticEvent('click', { ...base, buttons: 0 })
  click[NATIVE_VIEWER_FLAG] = true
  nameEl.dispatchEvent(click)
}

/**
 * 构造一个合成鼠标/指针事件。
 * 某些环境（jsdom）不认 `view`，逐级降级：PointerEvent → MouseEvent → 去掉 view 的 MouseEvent。
 */
function createSyntheticEvent(
  type: string,
  init: MouseEventInit,
): Event & Record<string, unknown> {
  const makers: Array<() => Event> = [
    () => new PointerEvent(type, init),
    () => new MouseEvent(type, init),
    () => new MouseEvent(type, { bubbles: init.bubbles, cancelable: init.cancelable, button: init.button }),
  ]
  for (const make of makers) {
    try {
      return make() as Event & Record<string, unknown>
    } catch {
      // 试下一种
    }
  }
  return new Event(type, { bubbles: init.bubbles, cancelable: init.cancelable }) as Event & Record<string, unknown>
}

function createSendSafe(): SendRuntimeMessageSafe {
  return async function sendSafe<T = unknown>(message: unknown): Promise<T | null> {
    const runtime = (globalThis as { chrome?: typeof chrome }).chrome?.runtime
    if (!runtime?.sendMessage) return null
    try {
      return await runtime.sendMessage(message) as T
    } catch {
      return null
    }
  }
}

export function initModernImageViewer(
  doc: Document = document,
  options: ModernImageViewerOptions = {},
): () => void {
  let running = false
  let viewer: (LightboxController & { destroy?: () => void }) | null = null
  let onClick: ((event: MouseEvent) => void) | null = null
  let onPointerDown: ((event: PointerEvent) => void) | null = null

  const getViewer = () => {
    if (!viewer) {
      viewer = createImageViewer(doc, createSendSafe(), { loading: 'progressive' })
    }
    return viewer
  }

  const toViewerItem = (entry: ModernImageEntry, cid: string, pickCode: string): ViewerItem => ({
    id: entry.fileId,
    title: entry.title,
    thumbUrl: entry.thumbUrl,
    originalUrl: withImageVariant(entry.thumbUrl, VARIANT_FULL),
    fileId: entry.fileId,
    parentId: cid,
    pickCode,
    // 新版列表为 React 虚拟列表：删除后由后台刷新列表状态，严禁直接 row.remove() 破坏 React 节点树
  })

  /** 修饰键 / 非左键 / 菜单按钮上的操作一律放行 */
  const shouldIgnore = (event: MouseEvent): boolean =>
    event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey

  const start = () => {
    /**
     * 115 原生看图器在 pointerdown 阶段就打开，比 click 早。
     * 只拦 click 会漏：原生已经在后台拉起并拉 1.6MB 原图，我们的查看器再盖在上面。
     * 这里只 stopImmediatePropagation 不 preventDefault——否则兼容的 click 不再派发，我们也打不开。
     */
    onPointerDown = (event: PointerEvent) => {
      if (isNativeFlagged(event)) return
      if (shouldIgnore(event)) return
      if (!resolveClickedRow(event.target, doc)) return
      event.stopImmediatePropagation()
    }

    onClick = (event: MouseEvent) => {
      if (isNativeFlagged(event)) return
      if (shouldIgnore(event)) return

      const row = resolveClickedRow(event.target, doc)
      if (!row) return

      const fileId = row.getAttribute('data-file-id') || ''
      const entries = collectImageEntries(doc)
      const index = entries.findIndex(entry => entry.fileId === fileId)
      if (index < 0) return

      // 先于 115 自己的监听（window capture 最早），阻止原生看图器开屏
      event.preventDefault()
      event.stopImmediatePropagation()

      const cid = readPlaylistCid(doc)
      const pickMap = options.loadFidMap?.peek(cid) ?? null
      const items = entries.map(entry =>
        toViewerItem(entry, cid, pickMap?.get(entry.fileId) || ''))

      getViewer().open(items, index)
    }

    // window capture：比 document / React 根容器的监听都早
    doc.defaultView?.addEventListener('pointerdown', onPointerDown, true)
    doc.defaultView?.addEventListener('click', onClick, true)
  }

  const stop = () => {
    if (onClick) doc.defaultView?.removeEventListener('click', onClick, true)
    if (onPointerDown) doc.defaultView?.removeEventListener('pointerdown', onPointerDown, true)
    onClick = null
    onPointerDown = null
    viewer?.destroy?.()
    viewer = null
  }

  const apply = (enabled: boolean) => {
    if (enabled === running) return
    running = enabled
    if (enabled) start()
    else stop()
  }

  apply(getModernSettings().imageViewer)
  const unsubscribe = subscribeModernSettings(settings => apply(settings.imageViewer))

  return () => {
    unsubscribe()
    apply(false)
  }
}
