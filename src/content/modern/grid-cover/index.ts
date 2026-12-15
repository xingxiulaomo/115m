/**
 * 新版网盘 · 网格视图封面放大驱动
 *
 * 职责边界（与 list-cover 同样刻意做窄）：
 *   1. 注入 grid-cover.css（纯 CSS 放大与原生双色真圆角文件夹，不逐张改 DOM 结构）
 *   2. 把网格里的 `_100` 缩略图升级到 `_200`（≈14KB，CDN 同一份签名），放大后不糊；
 *      换档前先脱离 DOM 预载解码再一次性换 src，避免换档空窗；大图档可选升到 `_800`（≈168KB）
 *   3. 记住「同一张图上一次真正加载成功过的 URL」，前进/后退时直接用旧 URL 换 src——
 *      115 每次 SPA 重渲染都会换签名参数 `s=`，URL 变即缓存键变，必然 cache miss，
 *      每张图都要走 200~450ms 真实网络往返（实测导航后前 600ms 内网格全空）。
 *      复用旧 URL 就落在浏览器缓存里，挂载瞬间出图，这才是整批黄框的真解
 *   4. 为带封面的文件夹标注 `data-m115-folder-orient="portrait" | "landscape"`，
 *      让文件夹主体紧贴照片比例自适应并整排底边齐平，竖图完整不裁切
 *   5. 解除 115 渲染时对文件名的 6 字文本切片：把 `title` 属性里的完整名写回
 *      文本节点（保留 React 文本节点引用与内嵌 span，仅改 nodeValue），
 *      配合 CSS 放开的宽度让名字吃满整行，超出由 span 自身 ellipsis 截断
 *   6. 跟随新版设置开关，关掉即移除样式、属性与观察者（记忆表属跨会话缓存，不清空）
 *   7. 给视频卡片封面右下角补时长角标（数据取自已请求的目录列表 `play_long`），
 *      并在角标存在时隐藏 115 原生回退图标上的重复时长（详见 duration.ts）
 *
 * 记忆表落盘策略：修改只置脏标记，用 ~400ms 去抖定时器合并写一次（见下方「URL 记忆表」）；
 * 存储放在 localStorage 并跨标签并集合并，换标签页 / 重开浏览器同样能一帧出图。
 *
 * 文件夹卡面的封面也来自 thumb 服务，同样会被升档；它仍在 `div.absolute` 覆盖层里，
 * image-viewer 的「排除文件夹卡面」判定不受影响。
 */
import gridCoverCss from './grid-cover.css?inline'
import { getModernSettings, GRID_CARD_SIZES, subscribeModernSettings, type GridCardSize } from '../settings'
import { subscribeModernDom, type ModernDomSubscription } from '../dom-observer-bus'
import { createFidMapLoader, type FidMapLoader } from '../list-fid-map'
import { isThumbServiceUrl, withImageVariant } from '../../viewer/variant'
import { initGridDurations } from './duration'
import { clearGridRow2Fit, GRID_BADGE_ROW_ATTR, GRID_ROW2_SHIFT_ATTR, syncGridRow2Fit } from './row2-fit'

export interface ModernGridCoverOptions {
  /** 共享目录元数据加载器（视频时长角标复用其缓存的 fid → play_long；缺省自建一份） */
  loadFidMap?: FidMapLoader
}

export const MODERN_GRID_COVER_STYLE_ID = 'm115-modern-grid-cover-css'
export const FOLDER_ORIENT_ATTR = 'data-m115-folder-orient'

/**
 * 卡片尺寸档位写在 <html> 上的属性
 *
 * 写根元素而不是网格容器：网格容器是 React 管理的节点，属性随时可能被重渲染抹掉；
 * 根元素上写 CSS 变量后，网格 `auto-fill` 重排由浏览器自己完成，零 JS 参与。
 */
export const GRID_SIZE_ATTR = 'data-m115-grid-size'

/**
 * 按档位下发 CSS 变量（`--m115-grid-min` / `--m115-grid-h` / `--m115-grid-thumb` / `--m115-grid-icon`）
 *
 * 导出供单测直接驱动；重复调用同档位是幂等的。
 */
export function applyGridCardSize(size: GridCardSize, doc: Document = document): void {
  const root = doc.documentElement
  if (!root) return
  const preset = GRID_CARD_SIZES[size] ?? GRID_CARD_SIZES.native
  root.setAttribute(GRID_SIZE_ATTR, size)
  root.style.setProperty('--m115-grid-min', `${preset.min}px`)
  root.style.setProperty('--m115-grid-h', `${preset.height}px`)
  root.style.setProperty('--m115-grid-thumb', `${preset.thumb}px`)
  root.style.setProperty('--m115-grid-icon', `${preset.fileIcon}px`)
}

/** 撤掉档位属性与变量，恢复 115 原生网格尺寸 */
export function clearGridCardSize(doc: Document = document): void {
  const root = doc.documentElement
  if (!root) return
  root.removeAttribute(GRID_SIZE_ATTR)
  for (const name of ['--m115-grid-min', '--m115-grid-h', '--m115-grid-thumb', '--m115-grid-icon']) {
    root.style.removeProperty(name)
  }
}

/** 网格卡片里的缩略图：只认 115 缩略图服务（cdnimg 是视频封面，另有自己的档位体系） */
export const GRID_COVER_THUMB_SELECTOR = '.file-grid-item img[src*="thumb.115.com"]'

/** 最后一个档位后缀：文件名里可能自带 `IMG_2024`，只认最后一段 */
const THUMB_VARIANT_SUFFIX = /_(\d+)(?=[?.]|$)/g
const boundOrientImgs = new WeakSet<HTMLImageElement>()

/** 已发起预载升档（`_200` / `_800`）的目标标记：既做幂等去重，也在节点复用换图后自动失效重探 */
export const UPGRADE_TARGET_ATTR = 'data-m115-upgrade-target'

/**
 * 根据自然宽高比为带封面的文件夹容器标注横竖版
 *
 * 不用 `{ once: true }`：React 虚拟列表复用 `<img>` 换 `src` 时会再次触发 load，
 * 从而自动刷新方向属性。
 */
export function syncFolderOrient(img: HTMLImageElement): void {
  const box = img.closest<HTMLElement>('div.w-16')
  if (!box) return

  const update = () => {
    if (!img.isConnected) return
    if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return
    const orient = img.naturalHeight > img.naturalWidth ? 'portrait' : 'landscape'
    // 值没变就别 setAttribute：滚动时每张文件夹卡每帧都会被扫到，
    // 重复写同一个值会白白触发属性变更与样式重算
    if (box.getAttribute(FOLDER_ORIENT_ATTR) === orient) return
    box.setAttribute(FOLDER_ORIENT_ATTR, orient)
  }

  if (img.complete && img.naturalWidth > 0) {
    update()
  }

  if (!boundOrientImgs.has(img)) {
    boundOrientImgs.add(img)
    img.addEventListener('load', update)
  }
}

/* ================================================================== *
 * 一、URL 记忆表
 *
 * 稳定键 = 缩略图 URL 去掉 query（`s` 签名 / `t` 过期时间，每次都变）与档位后缀后的部分。
 * 同一个键分别记 `_100` / `_200` / `_800` 各档位的最新「已加载成功」URL：
 * 115 每次重渲染都换签名，缓存键随之失效，唯有换回旧 URL 才能一帧出图。
 * 签名过期（`t`）或请求被拒时旧 URL 会画破图，所以命中前判过期、失败后删条目。
 * ================================================================== */

export type ThumbMemoSize = '100' | '200' | '800'

interface ThumbMemoEntry {
  v100?: string
  v200?: string
  v800?: string
}

/**
 * localStorage 键名带模块前缀与版本尾注：
 * 换到 localStorage 是为了跨标签页复用，加 `:v2` 是为了和旧版 sessionStorage 键彻底分开
 */
export const THUMB_MEMO_STORAGE_KEY = 'm115:modern-grid-cover:thumb-memo:v2'
/** 旧版 sessionStorage 键：只在首次运行时迁移一次，迁移完立刻删除 */
export const THUMB_MEMO_LEGACY_STORAGE_KEY = 'm115:modern-grid-cover:thumb-memo'

/** 上限：一屏网格几十张，400 条足够覆盖「上一页 + 这一页」，也不至于拖慢 JSON 序列化 */
const THUMB_MEMO_LIMIT = 400

/**
 * 落盘去抖窗口
 *
 * 实测整表序列化 + 写入约 0.33ms（400 条约 92KB），单看不多；但滚动时一屏 100 张卡片
 * 每张要入表 2~3 次，逐次落盘累计 100ms 主线程与上百个短命字符串。攒一个窗口只写一次即可。
 */
const THUMB_MEMO_FLUSH_DELAY = 400

/** Map 的插入顺序即 FIFO 顺序，更新已有键不改变顺序 */
const thumbMemo = new Map<string, ThumbMemoEntry>()

/** 脏标记：只有它为真时定时器到期才真的落盘，避免空转写 */
let thumbMemoDirty = false
let thumbMemoTimer: ReturnType<typeof setTimeout> | null = null

/** 沙箱 / 隐私模式下连读 storage 属性都会抛，一律退回纯内存 */
function pickStorage(kind: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    const scope = globalThis as unknown as Record<string, Storage | undefined>
    const store = scope[kind]
    return store && typeof store.getItem === 'function' ? store : null
  }
  catch {
    return null
  }
}

function clearThumbMemoTimer(): void {
  if (thumbMemoTimer === null) return
  clearTimeout(thumbMemoTimer)
  thumbMemoTimer = null
}

/** 把一次修改记成「待落盘」；同一窗口内的后续修改只复用同一个定时器 */
function markThumbMemoDirty(): void {
  thumbMemoDirty = true
  if (thumbMemoTimer !== null) return
  thumbMemoTimer = setTimeout(() => {
    thumbMemoTimer = null
    flushThumbMemo()
  }, THUMB_MEMO_FLUSH_DELAY)
}

/**
 * 归一化一条记忆：过期档位直接丢弃（它命中只会画出破图），两个档位都过期则整条作废
 *
 * 读取、恢复、落盘都走它，保证三个入口对「什么值得留」的判断完全一致。
 */
function normalizeMemoEntry(value: unknown, now: number): ThumbMemoEntry | null {
  if (!value || typeof value !== 'object') return null
  const { v100, v200, v800 } = value as ThumbMemoEntry
  const entry: ThumbMemoEntry = {}
  if (typeof v100 === 'string' && v100 && !thumbUrlExpired(v100, now)) entry.v100 = v100
  if (typeof v200 === 'string' && v200 && !thumbUrlExpired(v200, now)) entry.v200 = v200
  if (typeof v800 === 'string' && v800 && !thumbUrlExpired(v800, now)) entry.v800 = v800
  return entry.v100 || entry.v200 || entry.v800 ? entry : null
}

/** 把存储里的 `[键, 条目]` 数组解析成表；坏数据（历史格式 / 写入被截断）静默丢弃 */
function parseMemoTable(raw: string | null, now: number): Map<string, ThumbMemoEntry> {
  const table = new Map<string, ThumbMemoEntry>()
  if (!raw) return table
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    return table
  }
  if (!Array.isArray(parsed)) return table
  for (const row of parsed) {
    if (!Array.isArray(row)) continue
    const [key, entry] = row as [unknown, unknown]
    if (typeof key !== 'string' || !key) continue
    const normalized = normalizeMemoEntry(entry, now)
    if (normalized) table.set(key, normalized)
  }
  return table
}

function trimTable(table: Map<string, ThumbMemoEntry>): void {
  while (table.size > THUMB_MEMO_LIMIT) {
    const oldest = table.keys().next()
    if (oldest.done) return
    table.delete(oldest.value)
  }
}

function trimThumbMemo(): void {
  trimTable(thumbMemo)
}

/**
 * 立刻落盘（去抖窗口到期 / pagehide / 迁移后调用）
 *
 * 落盘前先读磁盘现状再做并集：多个标签页共用一张表，直接整表覆盖会把别的标签刚写的一批抹掉。
 * 同一稳定键以内存为准——内存里那份是本标签页刚刚真的加载成功过的签名。
 */
export function flushThumbMemo(): void {
  clearThumbMemoTimer()
  if (!thumbMemoDirty) return
  thumbMemoDirty = false

  const store = pickStorage('localStorage')
  if (!store) return // 纯内存运行：没有落点，内存表照常服务本次会话

  const now = Date.now()
  const merged = new Map<string, ThumbMemoEntry>()
  try {
    for (const [key, entry] of parseMemoTable(store.getItem(THUMB_MEMO_STORAGE_KEY), now)) {
      merged.set(key, entry)
    }
  }
  catch {
    // 读失败按空表处理：至少别把内存里这批也一起丢掉
  }
  for (const [key, entry] of thumbMemo) {
    const normalized = normalizeMemoEntry(entry, now)
    // 内存里已过期的档位不落盘；整条都过期就顺手把磁盘上那份也删掉
    if (normalized) merged.set(key, normalized)
    else merged.delete(key)
  }
  trimTable(merged)

  try {
    if (merged.size) store.setItem(THUMB_MEMO_STORAGE_KEY, JSON.stringify([...merged]))
    else store.removeItem(THUMB_MEMO_STORAGE_KEY)
  }
  catch {
    // 配额满或被禁用：纯内存运行即可，不值得打扰用户
  }
}

/**
 * 一次性迁移旧版 sessionStorage 记忆表
 *
 * 旧键只在本标签页有效，迁移进新表才算真正吃到跨标签收益；迁完必须删旧键，
 * 否则每次启动都会重复迁一遍。旧键里无论被谁写坏，parse 出来都是空表，静默丢弃即可。
 *
 * @returns 是否真的迁到了有效条目（决定要不要立刻落盘）
 */
function migrateLegacyThumbMemo(): boolean {
  const store = pickStorage('sessionStorage')
  if (!store) return false
  let raw: string | null
  try {
    raw = store.getItem(THUMB_MEMO_LEGACY_STORAGE_KEY)
  }
  catch {
    return false
  }
  if (!raw) return false

  const legacy = parseMemoTable(raw, Date.now())
  for (const [key, entry] of legacy) {
    // 同一键以新表为准：新表里的签名是最近一次真的加载成功的
    if (!thumbMemo.has(key)) thumbMemo.set(key, entry)
  }
  trimThumbMemo()

  try {
    store.removeItem(THUMB_MEMO_LEGACY_STORAGE_KEY)
  }
  catch {
    // 删不掉不影响本次可用，下次启动会幂等地再迁一次
  }
  return legacy.size > 0
}

/** URL 的档位（`_100` / `_200`…）；非 115 缩略图服务或没有档位时返回 null */
function thumbVariantOf(url: string): string | null {
  if (!isThumbServiceUrl(url)) return null
  const matches = [...url.matchAll(THUMB_VARIANT_SUFFIX)]
  const last = matches[matches.length - 1]
  return last ? last[1] : null
}

/** 稳定键：去掉 query/hash 与最后一个档位后缀，同一张图不同次签名得到同一个键 */
export function thumbMemoKey(url: string): string | null {
  if (!isThumbServiceUrl(url)) return null
  const bare = url.split(/[?#]/)[0]
  const matches = [...bare.matchAll(THUMB_VARIANT_SUFFIX)]
  const last = matches[matches.length - 1]
  if (!last) return null
  const start = last.index ?? 0
  return bare.slice(0, start) + bare.slice(start + last[0].length)
}

/**
 * 记忆 URL 是否已过签名有效期
 *
 * `t` 是过期时间戳（约 72 分钟后到期），过期的 URL 只会画出破图，命中前先判掉。
 * `t` 缺失或不像可信的秒/毫秒 epoch 时一律当作未过期——猜错格式会把整张记忆表废掉，
 * 代价远大于偶尔一次 error 回落。
 */
function thumbUrlExpired(url: string, now: number = Date.now()): boolean {
  const matched = /[?&]t=(\d+)(?:[&#]|$)/.exec(url)
  if (!matched) return false
  const raw = Number(matched[1])
  const expiresAt = raw > 1e12 ? raw : raw > 1e9 ? raw * 1000 : 0
  return expiresAt > 0 && expiresAt <= now
}

/** 取该图该档位最近一次加载成功的 URL；已过期则顺手清掉整条 */
export function getThumbMemo(url: string, size: ThumbMemoSize): string | null {
  const key = thumbMemoKey(url)
  if (!key) return null
  const entry = thumbMemo.get(key)
  const hit = (size === '100' ? entry?.v100 : size === '200' ? entry?.v200 : entry?.v800) ?? null
  if (!hit) return null
  if (thumbUrlExpired(hit)) {
    forgetThumbMemoKey(key)
    return null
  }
  return hit
}

function forgetThumbMemoKey(key: string): boolean {
  if (!thumbMemo.delete(key)) return false
  markThumbMemoDirty()
  return true
}

/** 删掉该 URL 所属的整条记忆（`s`/`t` 签名对各档位通用，过期也是一起过期） */
export function forgetThumbUrl(url: string): boolean {
  const key = thumbMemoKey(url)
  return key ? forgetThumbMemoKey(key) : false
}

/** 记录一次成功加载：只有真加载过的 URL 才保证躺在浏览器缓存里 */
export function rememberThumbUrl(url: string): string | null {
  const key = thumbMemoKey(url)
  const size = thumbVariantOf(url)
  if (!key || (size !== '100' && size !== '200' && size !== '800')) return null
  if (thumbUrlExpired(url)) return null
  const entry = thumbMemo.get(key) ?? {}
  if (size === '100') entry.v100 = url
  else if (size === '200') entry.v200 = url
  else entry.v800 = url
  thumbMemo.set(key, entry)
  trimThumbMemo()
  // 只置脏、不立刻写：一屏卡片会在同一窗口里连续入表几十次
  markThumbMemoDirty()
  return key
}

/** 清空记忆表（含 localStorage 副本），仅供测试与排障 */
export function resetThumbMemo(): void {
  thumbMemo.clear()
  clearThumbMemoTimer()
  thumbMemoDirty = false
  for (const [kind, key] of [
    ['localStorage', THUMB_MEMO_STORAGE_KEY],
    ['sessionStorage', THUMB_MEMO_LEGACY_STORAGE_KEY],
  ] as const) {
    const store = pickStorage(kind)
    if (!store) continue
    try {
      store.removeItem(key)
    }
    catch {
      // 同上：storage 不可用时无事可做
    }
  }
}

/** 从 localStorage 恢复记忆表；换标签页 / 重开浏览器后第一帧就能复用旧 URL */
export function restoreThumbMemo(): void {
  clearThumbMemoTimer()
  thumbMemoDirty = false
  thumbMemo.clear()

  const store = pickStorage('localStorage')
  let raw: string | null = null
  if (store) {
    try {
      raw = store.getItem(THUMB_MEMO_STORAGE_KEY)
    }
    catch {
      raw = null
    }
  }
  for (const [key, entry] of parseMemoTable(raw, Date.now())) {
    if (thumbMemo.size >= THUMB_MEMO_LIMIT) break
    thumbMemo.set(key, entry)
  }

  if (migrateLegacyThumbMemo()) {
    // 旧键马上就要删掉，新表必须当场落盘，等不了去抖窗口
    thumbMemoDirty = true
    flushThumbMemo()
  }
}

restoreThumbMemo()

/**
 * 页面被关闭 / 刷新 / 切走（含 bfcache）时同步落盘一次
 *
 * 去抖窗口内的最后几条不该陪着页面一起消失；pagehide 是浏览器保证还能做同步存储的最后时机。
 */
try {
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => flushThumbMemo())
  }
}
catch {
  // 没有 window 的极端环境（沙箱）不需要兜底，去抖定时器仍在
}

/* ================================================================== *
 * 二、单张升档
 * ================================================================== */

const memoLoadBoundImgs = new WeakSet<HTMLImageElement>()
const memoErrorBoundImgs = new WeakSet<HTMLImageElement>()
/** 当前挂在这张 img 上的「记忆 URL → 失败回落到的新鲜 URL」约定 */
const pendingMemoFallback = new WeakMap<HTMLImageElement, { memo: string; fresh: string }>()

/** 监听真实 load：只有浏览器确认加载成功的 URL 才进记忆表 */
function bindMemoRecorder(img: HTMLImageElement): void {
  if (memoLoadBoundImgs.has(img)) return
  memoLoadBoundImgs.add(img)
  img.addEventListener('load', () => {
    const src = img.getAttribute('src') || ''
    if (src) rememberThumbUrl(src)
  })
}

/**
 * 记忆 URL 可能已过期或被拒：一 error 立刻回落到此刻列表里的新鲜 URL，
 * 并删掉这条记忆，避免其它卡片继续拿到同一个死 URL、也避免本节点反复重试抖动。
 * 每个节点同一份约定只消费一次（node 被虚拟列表换图后 src 对不上，本次回退直接作废）。
 */
function bindMemoFallback(img: HTMLImageElement): void {
  if (memoErrorBoundImgs.has(img)) return
  memoErrorBoundImgs.add(img)
  img.addEventListener('error', () => {
    const pending = pendingMemoFallback.get(img)
    if (!pending) return
    pendingMemoFallback.delete(img)
    if (img.getAttribute('src') !== pending.memo) return
    forgetThumbUrl(pending.memo)
    img.setAttribute('src', pending.fresh)
  })
}

/** 同步换 src：命中缓存时同一帧就出图，不等任何网络往返 */
function applyMemoSrc(img: HTMLImageElement, memoUrl: string, freshUrl: string): void {
  pendingMemoFallback.set(img, { memo: memoUrl, fresh: freshUrl })
  img.setAttribute('src', memoUrl)
}

/**
 * 把单张网格缩略图 `_100` → `_200`，并优先复用记忆表里的旧 URL
 *
 * 处理顺序（前置快路优先，任一档的旧 URL 都落在缓存里，一帧出图）：
 *   1. 记忆表已有该图 `_200`：直接换过去，连预载探测都省掉
 *   2. 记忆表已有该图 `_100`：同档换回旧签名，画面内容不变
 *   3. 都没有：沿用「脱离 DOM 预载 `_200` + 等解码再换 src」，等待期间旧图保持可见
 *
 * 返回值语义是「本次是否改写了 src 或发起了升档探测」：
 * 幂等——同一目标 URL 只处理一次（探测去重靠 `UPGRADE_TARGET_ATTR`，节点复用换图后自动失效）。
 *
 * 升档的探测 URL 仍从**当前列表给的 src** 拼：它带的是有效签名，
 * 记忆里那份签名可能已过期，拿去拼 `_200` 只会白等一次失败响应。
 */
export type GridCoverVariant = '200' | '800'

/**
 * 网格封面目标档位：只有「大图」档 + 用户开启高清封面时升到 `_800`，其余保持 `_200`
 *
 * 实测 115 缩略图服务只认 `_100` / `_200` / `_800` / `_0`，不存在 `_400`；
 * `_800` 体积约 168KB（是 `_200` 14KB 的 12 倍），因此默认关闭、按需开启。
 */
export function gridCoverVariant(
  settings: { gridCardSize: GridCardSize, gridCoverHd: boolean },
): GridCoverVariant {
  return settings.gridCoverHd && settings.gridCardSize === 'large' ? '800' : '200'
}

export function upgradeGridThumb(img: HTMLImageElement, variant: GridCoverVariant = '200'): boolean {
  const src = img.getAttribute('src') || ''
  const sourceVariant = thumbVariantOf(src)
  if (!src || !sourceVariant) return false
  // 默认档只把 115 原生给的 _100 升到 _200，绝不动已经是 _800/_0 的图；
  // 高清档允许把已在显示的 _200 再升到 _800，但同样不做降级（关开关后已有 800 保留）
  const canUpgrade = variant === '800'
    ? sourceVariant === '100' || sourceVariant === '200'
    : sourceVariant === '100'
  if (!canUpgrade) return false

  bindMemoRecorder(img)
  bindMemoFallback(img)

  const rememberedTarget = getThumbMemo(src, variant)
  if (rememberedTarget && rememberedTarget !== src) {
    applyMemoSrc(img, rememberedTarget, src)
    return true
  }

  let changed = false
  const remembered100 = getThumbMemo(src, '100')
  if (remembered100 && remembered100 !== src) {
    applyMemoSrc(img, remembered100, src)
    changed = true
  }

  const next = withImageVariant(src, variant)
  if (!next || next === src) return changed
  if (img.getAttribute(UPGRADE_TARGET_ATTR) === next) return changed
  img.setAttribute(UPGRADE_TARGET_ATTR, next)

  // 换档前 img 可能刚被记忆表改写成旧签名，以最终 src 为基准判断节点是否已被复用
  const base = img.getAttribute('src') || src
  const apply = () => {
    if (!img.isConnected) return
    if (img.getAttribute('src') !== base) return // 节点已被复用换图，放弃本次换档
    img.setAttribute('src', next)
    rememberThumbUrl(next) // 探测成功即入表，下次导航可直接复用
  }
  const probe = new Image()
  probe.onload = apply
  probe.onerror = () => {
    if (img.getAttribute(UPGRADE_TARGET_ATTR) === next) {
      img.removeAttribute(UPGRADE_TARGET_ATTR)
    }
  }
  probe.src = next
  // decode() 就绪即换（Chrome 下换 src 直接复用已解码位图，零空窗）；环境不支持时退回 onload
  if (typeof probe.decode === 'function') {
    try {
      void probe.decode().then(apply, () => {})
    }
    catch {
      // 个别环境 decode 同步抛错时退回 onload 路径
    }
  }
  return true
}

/** 批量升档并同步文件夹横竖版（先同步已有尺寸再升档，避免换 src 时先胖后瘦闪变） */
export function upgradeGridThumbs(root: ParentNode = document, variant: GridCoverVariant = '200'): number {
  let changed = 0
  for (const img of root.querySelectorAll<HTMLImageElement>(GRID_COVER_THUMB_SELECTOR)) {
    syncFolderOrient(img)
    if (upgradeGridThumb(img, variant)) changed += 1
  }
  return changed
}

/* ================================================================== *
 * 三、文件名还原：解除 115 的 6 字文本切片
 * ================================================================== */

/** 网格卡片里的文件名 span：带 `title`（完整名），文本是被切片的短文本 */
export const GRID_NAME_SELECTOR = '.file-grid-item span.overflow-hidden.whitespace-nowrap[title]'

/**
 * 把完整名写进 React 持有的那个文本节点，绝不重建节点
 *
 * 115 渲染时把文件名按宽度切片（文本节点只有前几个字），完整名只留在 `title` 里。
 * React 重渲染（重命名、虚拟列表换键）会继续往**原来的文本节点**写新值，因此这里
 * 只改 `nodeValue`、保留节点引用；直接 `textContent = …` 会把旧文本节点换成新的，
 * 下次 React 写入就落在已脱离的节点上，名字卡住不更新。
 */
function writeToOwnedTextNode(el: HTMLElement, text: string): void {
  const child = el.firstChild
  // 常规路径：唯一子节点就是文本叶子
  if (child && el.childNodes.length === 1 && child.nodeType === 3) {
    if (child.nodeValue === text) return
    child.nodeValue = text
    return
  }
  // 真实页面存在一层内嵌 span：递归下探到文本节点再改，span 本身原样保留
  if (child && el.childNodes.length === 1 && child.nodeType === 1) {
    writeToOwnedTextNode(child as HTMLElement, text)
    return
  }
  // 结构不在预期内才退回整写（代价：React 下次可能写到旧节点，仅作兜底）
  el.textContent = text
}

/**
 * 还原单个文件名 span 的完整文本
 *
 * @returns 是否真的写入了文本；文本已等于 `title`（幂等）或没有 `title` 时返回 false
 */
export function restoreGridFileName(span: HTMLElement): boolean {
  const full = span.getAttribute('title')
  if (!full) return false
  if (span.textContent === full) return false
  writeToOwnedTextNode(span, full)
  return span.textContent === full
}

/** 批量还原网格里所有被切片的文件名，返回真实写入的张数 */
export function restoreGridFileNames(root: ParentNode = document): number {
  let changed = 0
  for (const span of root.querySelectorAll<HTMLElement>(GRID_NAME_SELECTOR)) {
    if (restoreGridFileName(span)) changed += 1
  }
  return changed
}

/**
 * 启动新版网格封面
 *
 * @returns 清理函数（重复调用无副作用）
 */
export function initModernGridCover(doc: Document = document, options: ModernGridCoverOptions = {}): () => void {
  const loadFidMap = options.loadFidMap ?? createFidMapLoader(doc)
  let running = false
  let styleEl: HTMLStyleElement | null = null
  let domSub: ModernDomSubscription | null = null
  let stopDurations: (() => void) | null = null
  let durationRunning = false
  let activeVariant: GridCoverVariant = '200'
  let onResize: (() => void) | null = null

  /** 独立开关「标签/备注小标识移到第二行」：写根属性控制整套 CSS，并同步/清除避让标记 */
  const applyBadgeRow = (enabled: boolean) => {
    const root = doc.documentElement
    if (!root) return
    if (enabled) root.setAttribute(GRID_BADGE_ROW_ATTR, '1')
    else root.removeAttribute(GRID_BADGE_ROW_ATTR)
    if (enabled) syncGridRow2Fit(doc)
    else clearGridRow2Fit(doc)
  }

  /** 独立开关「视频时长与观看进度角标」：控制时长模块的启停，0 额外网络请求 */
  const applyDurations = (enabled: boolean) => {
    if (enabled === durationRunning) return
    durationRunning = enabled
    if (enabled) {
      stopDurations = initGridDurations(doc, loadFidMap)
    }
    else {
      stopDurations?.()
      stopDurations = null
    }
  }

  const start = () => {
    if (!doc.getElementById(MODERN_GRID_COVER_STYLE_ID)) {
      styleEl = doc.createElement('style')
      styleEl.id = MODERN_GRID_COVER_STYLE_ID
      styleEl.textContent = gridCoverCss
      ;(doc.head ?? doc.documentElement)?.appendChild(styleEl)
    }

    const settings = getModernSettings()
    activeVariant = gridCoverVariant(settings)
    upgradeGridThumbs(doc, activeVariant)
    restoreGridFileNames(doc)
    // 档位变量必须在样式注入后立刻落地：样式里的 minmax(var(...)) 等着它才生效
    applyGridCardSize(settings.gridCardSize, doc)
    applyBadgeRow(settings.gridBadgeOnSecondLine)
    domSub = subscribeModernDom(doc, () => {
      upgradeGridThumbs(doc, activeVariant)
      restoreGridFileNames(doc)
      syncGridRow2Fit(doc)
    })
    applyDurations(settings.gridVideoBadge)
    onResize = () => syncGridRow2Fit(doc)
    doc.defaultView?.addEventListener('resize', onResize)
  }

  const stop = () => {
    applyDurations(false)
    if (onResize) {
      doc.defaultView?.removeEventListener('resize', onResize)
      onResize = null
    }
    domSub?.unsubscribe()
    domSub = null
    styleEl?.remove()
    styleEl = null
    doc.getElementById(MODERN_GRID_COVER_STYLE_ID)?.remove()
    clearGridCardSize(doc)
    doc.documentElement?.removeAttribute(GRID_BADGE_ROW_ATTR)
    clearGridRow2Fit(doc)
    for (const el of doc.querySelectorAll(`[${FOLDER_ORIENT_ATTR}],[${UPGRADE_TARGET_ATTR}],[${GRID_ROW2_SHIFT_ATTR}]`)) {
      el.removeAttribute(FOLDER_ORIENT_ATTR)
      el.removeAttribute(UPGRADE_TARGET_ATTR)
      el.removeAttribute(GRID_ROW2_SHIFT_ATTR)
    }
    // 文件名文本刻意不回滚：原始切片文本已经丢失（我们只拿得到 `title` 里的完整名），
    // 且 span 自身的 overflow:hidden + text-overflow:ellipsis 在 CSS 移除后仍能正常截断，
    // 视觉不会失控；React 下次重渲染会按它的切片逻辑重新写文本节点
    // 记忆表刻意不清空：它是跨会话缓存，关掉开关再打开不该从零重踩一轮空窗
    // 只把挂起的写入顺手落地，别让去抖定时器活到卸载之后
    flushThumbMemo()
  }

  const apply = (enabled: boolean) => {
    if (enabled === running) return
    running = enabled
    if (enabled) start()
    else stop()
  }

  apply(getModernSettings().gridCover)
  const unsubscribe = subscribeModernSettings((settings) => {
    apply(settings.gridCover)
    if (running) {
      // 只换档位：样式与观察者都不动，纯 CSS 变量更新
      applyGridCardSize(settings.gridCardSize, doc)
      const nextVariant = gridCoverVariant(settings)
      const variantChanged = nextVariant !== activeVariant
      activeVariant = nextVariant
      if (variantChanged) upgradeGridThumbs(doc, activeVariant)
      applyBadgeRow(settings.gridBadgeOnSecondLine)
      applyDurations(settings.gridVideoBadge)
    }
  })

  return () => {
    unsubscribe()
    apply(false)
  }
}