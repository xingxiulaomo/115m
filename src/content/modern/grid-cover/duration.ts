/**
 * 新版网盘 · 网格视图「视频时长 + 观看进度角标」
 *
 * 115 原生只在没拿到封面、显示原始文件类型图标时渲染视频时长；
 * 一旦有封面就不再输出时长。时长数据本来就在目录列表接口的 `play_long`（秒）里，
 * 这里复用 `list-fid-map` 已经请求过的目录列表，给视频卡片封面右下角补一枚角标。
 * 观看进度取自 115 原生第二行的「观看至 xx% / 已看完」，移到封面角标后
 * 由 grid-cover.css 隐藏原位置，灰色时长标 + 蓝色进度标排在一起。
 *
 * 实现要点：
 *   1. 不改动 React 管理的节点结构：角标容器作为额外子节点追加到封面容器（与解压按钮同一思路），
 *      虚拟列表复用卡片时按 `data-file-id` 与第二行进度文案自动更新或摘除；
 *   2. `pointer-events: none`：角标不抢封面点击，单击角标仍按封面热区触发打开；
 *   3. 目录元数据复用 `loadFidMap` 的 LRU 缓存与后台重试节奏，不额外发请求；
 *   4. 原生回退图标自带的时长文本由 CSS 在角标存在时隐藏，避免同一张卡出现两枚时长。
 */
import { subscribeModernDom } from '../dom-observer-bus'
import { readPlaylistCid, type FidItemMeta, type FidMapLoader } from '../list-fid-map'
import { peekCachedDuration, rememberDurationMeta } from './duration-cache'

export const GRID_BADGES_CLASS = 'm115-grid-badges'
export const GRID_DURATION_ATTR = 'data-m115-grid-duration'
export const GRID_DURATION_CLASS = 'm115-grid-duration'
export const GRID_DURATION_SELECTOR = `[${GRID_DURATION_ATTR}]`
export const GRID_PROGRESS_ATTR = 'data-m115-grid-progress'
export const GRID_PROGRESS_CLASS = 'm115-grid-progress'
export const GRID_PROGRESS_SELECTOR = `[${GRID_PROGRESS_ATTR}]`

const CARD_SELECTOR = '.file-grid-item'
const COVER_SELECTOR = ':scope > .group > div.flex.justify-center'

/**
 * 视频时长格式化：mm:ss / h:mm:ss，分钟补零（与 115 原生回退图标上的 08:24 保持一致）
 *
 * 非法值（0 / NaN / 负数）返回空串，调用方据此不渲染角标。
 */
export function formatGridDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

/**
 * 从第二行原生进度文案里提取角标文案
 *
 * 115 原生格式为「观看至70%」或「已看完」（textContent 前面可能带分隔符与图标文本，
 * 去掉空白后按关键字匹配即可）；没有播放记录时返回空串。
 */
export function parseGridWatchProgress(rawText: string): string {
  const text = rawText.replace(/\s+/g, '')
  if (!text) return ''
  if (text.includes('已看完')) return '已看完'
  const matched = /观看至(\d+)%/.exec(text)
  return matched ? `观看至${matched[1]}%` : ''
}

/** 读取卡片第二行（原生大小 / 时间 / 播放进度）里的观看进度文案 */
function readCardWatchProgress(card: HTMLElement): string {
  const textCenter = card.querySelector<HTMLElement>(':scope > .group > div.text-center')
  const row2 = textCenter?.children[1]
  if (!row2) return ''
  return parseGridWatchProgress(row2.textContent || '')
}

function ensureBadge(
  wrapper: HTMLElement,
  className: string,
  attr: string,
  text: string,
  doc: Document,
): { el: HTMLElement | null, changed: boolean } {
  let el = wrapper.querySelector<HTMLElement>(`:scope > [${attr}]`)
  if (!text) {
    if (!el) return { el: null, changed: false }
    el.remove()
    return { el: null, changed: true }
  }
  if (!el) {
    el = doc.createElement('span')
    el.className = className
    el.setAttribute(attr, '1')
    el.textContent = text
    wrapper.appendChild(el)
    return { el, changed: true }
  }
  if (el.textContent === text) return { el, changed: false }
  el.textContent = text
  return { el, changed: true }
}

/**
 * 给单张网格卡片同步封面右下角角标（导出供单测直接驱动）
 *
 * 一个容器里依次放「视频时长（灰色）」和「观看进度（蓝色）」，任意一项缺失就只渲染另一项；
 * 两项都没有时摘掉整个容器。
 *
 * @returns 是否改动了 DOM（测试与批量统计用）
 */
export function decorateGridDuration(
  card: HTMLElement,
  meta: Map<string, FidItemMeta> | null | undefined,
  doc: Document = card.ownerDocument ?? document,
): boolean {
  const cover = card.querySelector<HTMLElement>(COVER_SELECTOR)
  let wrapper = cover?.querySelector<HTMLElement>(`:scope > .${GRID_BADGES_CLASS}`) ?? null
  const fid = card.getAttribute('data-file-id') || ''
  // 目录接口已返回就用最新值；尚未返回时先用持久缓存，刷新后首屏也能秒出时长
  const durationSeconds = meta?.get(fid)?.duration ?? peekCachedDuration(fid)
  const durationText = formatGridDuration(durationSeconds)
  const progressText = readCardWatchProgress(card)

  if (!cover || (!durationText && !progressText)) {
    // 虚拟列表复用：卡片换成非视频 / 无时长且无进度 / 缺封面时摘掉旧角标
    if (!wrapper) return false
    wrapper.remove()
    return true
  }

  let changed = false
  if (!wrapper) {
    wrapper = doc.createElement('div')
    wrapper.className = GRID_BADGES_CLASS
    cover.appendChild(wrapper)
    changed = true
  }

  const duration = ensureBadge(wrapper, GRID_DURATION_CLASS, GRID_DURATION_ATTR, durationText, doc)
  const progress = ensureBadge(wrapper, GRID_PROGRESS_CLASS, GRID_PROGRESS_ATTR, progressText, doc)
  changed = changed || duration.changed || progress.changed

  // 固定顺序：灰色时长在前，蓝色观看进度在后
  if (duration.el && progress.el && duration.el.nextElementSibling !== progress.el) {
    wrapper.insertBefore(duration.el, progress.el)
    changed = true
  }

  if (!wrapper.firstElementChild) {
    wrapper.remove()
    changed = true
  }
  return changed
}

/** 批量同步当前文档所有网格卡片的封面角标，返回改动张数 */
export function decorateGridDurations(
  doc: Document,
  meta: Map<string, FidItemMeta> | null | undefined,
): number {
  // 接口结果顺手写入持久缓存，下次刷新 / 返回目录可同步预渲染
  if (meta) rememberDurationMeta(meta)
  let changed = 0
  for (const card of doc.querySelectorAll<HTMLElement>(CARD_SELECTOR)) {
    if (decorateGridDuration(card, meta, doc)) changed += 1
  }
  return changed
}

/** 强制移除所有封面角标容器（关闭开关 / 停用时调用，不看 DOM 里是否还有进度文案） */
export function clearGridBadges(doc: Document = document): number {
  let removed = 0
  for (const wrapper of doc.querySelectorAll(`.${GRID_BADGES_CLASS}`)) {
    wrapper.remove()
    removed += 1
  }
  return removed
}

/**
 * 启动网格视频时长 / 观看进度角标
 *
 * 与 `list-native-play` 同一套取数节奏：DOM flush 时先查 LRU 缓存同步上屏，
 * 未命中再异步拉一次目录列表；目录切换期间丢弃过期结果，失败按 retryIn 补查。
 */
export function initGridDurations(doc: Document, loadFidMap: FidMapLoader): () => void {
  let disposed = false
  let running = false
  let queued = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let activeCid = ''
  let activeMeta: Map<string, FidItemMeta> | null = null

  const scheduleAfter = (ms: number) => {
    if (disposed || retryTimer) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      domSub.schedule()
    }, ms)
  }

  const runAsync = async () => {
    const cid = readPlaylistCid(doc)
    // 首页等非目录页（cid 还没写进 URL）不取数，等 URL / DOM 变化再来
    if (!cid) return

    const { meta, retryIn } = await loadFidMap(cid)
    if (disposed) return
    // await 期间切了目录：旧目录数据直接丢弃，等新目录的 flush 重新取
    if (readPlaylistCid(doc) !== cid) return

    activeCid = cid
    activeMeta = meta ?? new Map<string, FidItemMeta>()
    decorateGridDurations(doc, activeMeta)
    if (retryIn > 0) scheduleAfter(retryIn)
  }

  async function decorateAsync() {
    // 取数期间又有新卡片渲染：记一笔，本轮结束后再补一遍，避免漏扫
    if (running) {
      queued = true
      return
    }
    running = true
    try {
      do {
        queued = false
        await runAsync()
      } while (queued && !disposed)
    }
    finally {
      running = false
    }
  }

  const onFlush = () => {
    if (disposed) return
    const cid = readPlaylistCid(doc)
    if (!cid) {
      activeCid = ''
      activeMeta = null
      decorateGridDurations(doc, null)
      return
    }
    if (cid !== activeCid) {
      activeCid = cid
      activeMeta = loadFidMap.peekMeta?.(cid) ?? null
    }
    if (activeMeta) {
      decorateGridDurations(doc, activeMeta)
      return
    }
    // 未命中缓存：先清掉可能残留的旧目录角标（虚拟列表节点复用），再异步补上
    decorateGridDurations(doc, null)
    void decorateAsync()
  }

  const domSub = subscribeModernDom(doc, onFlush)
  // 首屏已渲染的卡片直接同步扫一遍（不排 bus 帧：避免与其它模块的假时钟单测抢首个待执行帧）
  onFlush()
  // SPA 从首页点进目录时 cid 晚一拍写入 URL，补一次复查
  const bootTimer = setTimeout(() => domSub.schedule(), 600)

  return () => {
    disposed = true
    domSub.unsubscribe()
    clearTimeout(bootTimer)
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    clearGridBadges(doc)
    activeMeta = null
    activeCid = ''
  }
}
