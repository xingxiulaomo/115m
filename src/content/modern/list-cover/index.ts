/**
 * 新版网盘列表 · 封面放大驱动
 *
 * 职责边界（刻意做得极窄）：
 *   1. 注入 list-cover.css（纯 CSS 完成放大，不用逐张改 DOM）
 *   2. 按**当前行内容高度**校准 --m115-lc-h，官方改行高时封面自动跟随
 *   3. 跟随新版设置开关，关掉即移除样式与观察者
 *
 * 不做抽帧、不请求任何接口：115 原生已经在 <img> 里给了云端封面（cdnimg.115.com），
 * 我们只把 32×32 的 contain 方框换成按行高的固定槽位。
 *
 * **为什么不再判定横竖**（2026-10-28 第五次修订）：
 * 早期按图片比例吸附两档宽度（横 4:3 / 竖 3:4），需要读 naturalWidth 再写行属性。
 * 但新版是 React 虚拟列表，行会被回收复用、img 的 src 直接被替换（不重建节点），
 * 而 MutationObserver 只观察 childList，看不到 src 变化 —— 于是档位属性跟不上新图，
 * 滚动时同一行在 39 与 69.33 之间反复。首帧也有一个「兜底 → 判定」的窗口。
 * 现在槽位宽度只由行高决定（常量），图片在槽内 contain，布局不再依赖任何异步数据。
 */
import coverCss from './list-cover.css?inline'
import { getModernSettings, subscribeModernSettings } from '../settings'
import { subscribeModernDom, type ModernDomSubscription } from '../dom-observer-bus'

export const MODERN_LIST_COVER_STYLE_ID = 'm115-modern-list-cover-css'
/** 封面高度 CSS 变量，挂在 documentElement 上 */
export const LIST_COVER_VAR = '--m115-lc-h'
/** 量不到行高时的兜底（= 当前 115 版本的 52px 内容区） */
export const LIST_COVER_FALLBACK = 52
export const LIST_COVER_MIN = 36
export const LIST_COVER_MAX = 96

/** 把量出来的行高夹进安全区间，非法值回落到兜底 */
export function clampCoverHeight(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return LIST_COVER_FALLBACK
  }
  return Math.min(LIST_COVER_MAX, Math.max(LIST_COVER_MIN, Math.round(value)))
}

/**
 * 从一行里量「内容行高」= 该行内容块的 clientHeight 减去上下内边距
 *
 * 为什么不直接量 .file-list-item：行上还有 pb-1 与分隔线，且封面自身会反向撑高行，
 * 量内容块（文件名所在的那一层）才能得到由**官方排版**决定的高度。
 */
export function measureRowContentHeight(row: Element): number | null {
  const line = findRowLine(row)
  if (!line) return null
  const view = line.ownerDocument?.defaultView
  const cs = view?.getComputedStyle?.(line)
  const paddingTop = Number.parseFloat(cs?.paddingTop ?? '0') || 0
  const paddingBottom = Number.parseFloat(cs?.paddingBottom ?? '0') || 0
  const height = line.clientHeight - paddingTop - paddingBottom
  return height > 0 ? height : null
}

/** 找到「文件名所在的那一层」，也就是行元素里的内容行（带 py-x 内边距的那层） */
function findRowLine(row: Element): HTMLElement | null {
  const name = row.querySelector('.file-name-responsive')
  if (!name) return (row.firstElementChild as HTMLElement | null) ?? null

  // 注意：115 的行是**两层**同名 .file-list-item（外层包装 + 内层行），
  // 因此不能只判断「父元素是不是 row」，必须以「父元素是任意 .file-list-item」为准，
  // 否则会一路爬到内层行本身，把行高（含内边距）当成内容行高，封面会越滚越大。
  let node: Element = name
  while (node.parentElement) {
    const parent = node.parentElement
    if (parent === row || parent.classList.contains('file-list-item')) {
      return node as HTMLElement
    }
    node = parent
  }
  return null
}

function writeCoverHeightVar(doc: Document, height: number): void {
  const style = doc.documentElement?.style
  if (!style) return
  const next = `${height}px`
  if (style.getPropertyValue(LIST_COVER_VAR) !== next) {
    style.setProperty(LIST_COVER_VAR, next)
  }
}

/** 校准并写入 CSS 变量，返回实际生效的高度 */
export function calibrateListCoverHeight(doc: Document = document): number {
  const row = doc.querySelector('.file-list-wrap .file-list-item')
    ?? doc.querySelector('.file-list-item')
  const height = clampCoverHeight(row ? measureRowContentHeight(row) : null)
  writeCoverHeightVar(doc, height)
  return height
}

/**
 * 启动新版列表封面
 *
 * @returns 清理函数（重复调用无副作用）
 */
export function initModernListCover(doc: Document = document): () => void {
  let running = false
  let styleEl: HTMLStyleElement | null = null
  let domSub: ModernDomSubscription | null = null
  let onResize: (() => void) | null = null
  /** 首次成功量到真实行高后锁存，避免虚拟列表每次滚动增删行都强触 getComputedStyle 重排 */
  let calibrated = false
  let observedWrap: Element | null = null

  const calibrate = (force = false) => {
    if (!force && calibrated && (!observedWrap || observedWrap.isConnected)) {
      return
    }
    const row = doc.querySelector('.file-list-wrap .file-list-item')
      ?? doc.querySelector('.file-list-item')
    const measured = row ? measureRowContentHeight(row) : null
    const height = clampCoverHeight(measured)
    writeCoverHeightVar(doc, height)
    if (measured !== null) {
      calibrated = true
      observedWrap = doc.querySelector('.file-list-wrap')
    }
  }

  const start = () => {
    if (!doc.getElementById(MODERN_LIST_COVER_STYLE_ID)) {
      styleEl = doc.createElement('style')
      styleEl.id = MODERN_LIST_COVER_STYLE_ID
      styleEl.textContent = coverCss
      ;(doc.head ?? doc.documentElement)?.appendChild(styleEl)
    }

    calibrated = false
    observedWrap = null
    calibrate(true)

    // 接入共享 DOM 合批总线：仅在尚未量到真实行高或列表容器重建时才触发一次校准，
    // 正常滚动期间仅做 O(1) 状态判断，零同步 Layout 开销。
    domSub = subscribeModernDom(doc, () => {
      calibrate(false)
    })

    onResize = () => {
      calibrated = false
      domSub?.schedule()
    }
    doc.defaultView?.addEventListener('resize', onResize)
  }

  const stop = () => {
    domSub?.unsubscribe()
    domSub = null
    calibrated = false
    observedWrap = null
    if (onResize) doc.defaultView?.removeEventListener('resize', onResize)
    onResize = null
    styleEl?.remove()
    styleEl = null
    doc.getElementById(MODERN_LIST_COVER_STYLE_ID)?.remove()
    doc.documentElement?.style.removeProperty(LIST_COVER_VAR)
  }

  const apply = (enabled: boolean) => {
    if (enabled === running) return
    running = enabled
    if (enabled) start()
    else stop()
  }

  apply(getModernSettings().listCover)
  const unsubscribe = subscribeModernSettings(settings => apply(settings.listCover))

  return () => {
    unsubscribe()
    apply(false)
  }
}
