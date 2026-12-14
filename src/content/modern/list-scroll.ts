/**
 * 新版网盘列表 · 滚动位置记忆（面包屑/返回不再丢位置）
 *
 * 新版原生行为：任何目录切换（点进子目录、面包屑返回）都把列表滚回顶部，
 * 从深层目录返回时找不到刚才浏览的位置。
 *
 * 设计（记忆语义：每个目录「离开时」的位置，只有返回动作才消费它）：
 *   1. cid 没变（同目录原地刷新、重命名、勾选批量操作等）→ 绝不干预，滚动条保持原状。
 *   2. 面包屑点击（任意层级，沿当前路径向上）→ 恢复目标目录离开时的位置；
 *      没有记录（没去过 / 没滚过）自然回顶，无需额外判定。
 *   3. 其余一切导航（点文件夹进入、侧栏跳转、浏览器返回）→ 维持原生回顶。
 *   面包屑是新版界面唯一的「返回」控件，恢复只跟着它走（见 isBreadcrumbClick）。
 *
 * 实测依据（2026-11-01 线上探查）：
 *   - 滚动容器是 `.file-list-wrap`，SPA 导航时该 DOM 节点被 React 复用不重建；
 *   - 行是 `.file-list-item`（虚拟列表），高度随数据异步到位，
 *     恢复必须重试等 scrollHeight 足够再落位；
 *   - 原生的「回顶」复位与数据渲染异步，可能发生在 pushState 之后很久，
 *     所以恢复要等、落位后还要短窗口守护；程序化归零靠「单跳识别」拦截（见 remember）。
 *
 * 存储选用 sessionStorage：会话内有效（F5 刷新也能恢复），关标签页自然清空；
 * 按目录 LRU 上限 100 条，防极端多目录浏览撑爆配额。
 */

import { readPlaylistCid } from './list-fid-map'
import { subscribeModernDom } from './dom-observer-bus'

const STORAGE_KEY = 'm115_modern_scroll_map'
const MAX_ENTRIES = 100
/**
 * 单跳归零识别阈值：上一帧记忆超过它、这一帧直接归 0 的滚动事件，
 * 视为原生切目录复位（用户滚动逐帧派发，必然经过中间值，见 remember）
 */
const PROGRAMMATIC_RESET_MAX = 120
/** 面包屑点击意图的有效期：SPA 导航在点击后几十毫秒内完成，2 秒只是宽裕兜底 */
const INTENT_WINDOW_MS = 2000

/** 读，坏数据当不存在（隐私模式 / 配额异常都兜住） */
function safeStorage(): Storage | null {
  try {
    return window.sessionStorage
  }
  catch {
    return null
  }
}

export function loadScrollMap(storage: Storage | null = safeStorage()): Map<string, number> {
  const map = new Map<string, number>()
  if (!storage) return map
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return map
    const parsed = JSON.parse(raw) as Array<[string, number]>
    if (!Array.isArray(parsed)) return map
    for (const [cid, top] of parsed) {
      if (typeof cid === 'string' && typeof top === 'number' && top >= 0) map.set(cid, top)
    }
  }
  catch {
    // 坏数据当不存在
  }
  return map
}

export function saveScrollMap(map: Map<string, number>, storage: Storage | null = safeStorage()): void {
  if (!storage) return
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(Array.from(map.entries())))
  }
  catch {
    // 忽略写入异常（隐私模式 / 配额满）
  }
}

/**
 * 判断点击是否落在面包屑路径条内。
 *
 * 新版面包屑结构（2026-11-01 线上实测）：
 *   div.flex.items-center.gap-2.overflow-hidden.flex-nowrap   ← 路径条
 *     div.flex.items-center.gap-2.flex-shrink-0   根目录       ← 段包装
 *     div.flex.items-center.gap-2.flex-shrink-0   /存储        ← 分隔符是文本节点，包装文本以 / 开头
 *     ...
 * 识别签名：某祖先容器的直接子节点里 ≥2 个文本以 / 开头 —— 页面其他按钮容器没有这个特征。
 * 向上最多走 5 层；碰到列表容器（.file-list-wrap）立即排除，行点击绝不该被当成返回。
 */
export function isBreadcrumbClick(target: EventTarget | null): boolean {
  let el = target as Element | null
  for (let hops = 0; el && hops < 5; hops++) {
    const classList = el.classList
    if (classList?.contains('file-list-item') || classList?.contains('file-list-wrap')) return false
    const kids = el.children
    const len = kids?.length ?? 0
    if (len >= 3 && len <= 20) {
      let slashCount = 0
      for (let i = 0; i < len; i++) {
        if ((kids[i].textContent || '').trimStart().startsWith('/')) {
          slashCount++
          if (slashCount >= 2) return true
        }
      }
    }
    el = el.parentElement
  }
  return false
}

export interface ListScrollOptions {  /** 恢复等待数据到位的最长时长（虚拟列表高度是异步涨起来的） */
  restoreTimeoutMs?: number
  /** 滚动落账写入 sessionStorage 的合并间隔 */
  flushDelayMs?: number
  /** 测试注入 */
  storage?: Storage | null
}

export function initModernListScroll(doc: Document = document, options: ListScrollOptions = {}): () => void {
  const restoreTimeoutMs = options.restoreTimeoutMs ?? 3000
  const flushDelayMs = options.flushDelayMs ?? 400
  const storage = 'storage' in options ? options.storage : safeStorage()
  const map = loadScrollMap(storage)

  let cid = readPlaylistCid(doc)
  let disposed = false
  let restoreToken = 0
  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let breadcrumbClickAt = 0
  let cachedBox: HTMLElement | null = null
  let activeGuard: { token: number, targetCid: string, saved: number, expiresAt: number } | null = null

  const raf = doc.defaultView?.requestAnimationFrame ?? ((cb: () => void) => setTimeout(cb, 16))

  const findScrollBox = (): HTMLElement | null => {
    if (cachedBox && cachedBox.isConnected) return cachedBox
    const el = doc.querySelector<HTMLElement>('.file-list-wrap')
    cachedBox = el && el.isConnected ? el : null
    return cachedBox
  }

  /** 事件驱动的落位后守护：代替空转 rAF 轮询，在原生迟到归零时重新落位 */
  const enforceActiveGuard = (box: HTMLElement): boolean => {
    const guard = activeGuard
    if (!guard) return false
    if (disposed || guard.token !== restoreToken || Date.now() >= guard.expiresAt || readPlaylistCid(doc) !== guard.targetCid) {
      activeGuard = null
      return false
    }
    const top = box.scrollTop
    if (top === guard.saved) return false
    if (top === 0 && box.scrollHeight - box.clientHeight >= guard.saved) {
      box.scrollTop = guard.saved
      return true
    }
    activeGuard = null
    return false
  }

  const flush = () => {
    flushTimer = null
    saveScrollMap(map, storage)
  }

  /**
   * 滚动落账：LRU 语义（重插标记热度 + 容量裁剪），写入合并到 flushDelayMs。
   *
   * 单跳归零识别：用户滚动（含惯性甩动）的事件逐帧派发，必然经过中间值，
   * 上一帧还在 120 以外、这一帧直接 0 的只可能是原生切目录的程序化复位 ——
   * 这种归零不覆盖旧记忆，否则「离开时的位置」在离开瞬间就被洗掉了。
   */
  const remember = (targetCid: string, scrollTop: number) => {
    if (scrollTop < 0) return
    const prev = map.get(targetCid)
    if (scrollTop === 0 && prev != null && prev > PROGRAMMATIC_RESET_MAX) return
    map.delete(targetCid)
    map.set(targetCid, scrollTop)
    if (map.size > MAX_ENTRIES) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
    }
    if (!flushTimer) flushTimer = setTimeout(flush, flushDelayMs)
  }

  /**
   * 恢复：等列表高度涨到足够再落位，并在守护窗口内抵御原生迟到的复位。
   *
   * - 时机：导航瞬间容器可能还留着旧目录的滚动值（原生复位和数据渲染都异步），
   *   所以不能拿「scrollTop ≠ 0」当用户滚动信号 —— 那会把恢复机会全放跑；
   *   正确信号是「scrollTop 等于切换瞬间的残留值（原生还没动手）或已被归零」。
   * - 落位：高度足够（scrollHeight - clientHeight >= 记录值）→ 落位；
   *   超时仍不够（目录内容变短了）→ 钳到能到的最大位置。
   * - 守护：落位后原生仍可能迟到复位归 0，守护窗口内发现归 0 就再落一次；
   *   用户一旦滚到别的值立即停手。
   */
  const restore = (targetCid: string, saved: number) => {
    if (disposed || !targetCid || saved <= 0) return
    const token = ++restoreToken
    activeGuard = null
    const startedAt = Date.now()
    // 切换瞬间的残留值：原生复位前的 scrollTop（旧目录位置或钳制值）
    const staleTop = findScrollBox()?.scrollTop ?? 0
    const expired = () => Date.now() - startedAt >= restoreTimeoutMs
    const tick = () => {
      if (disposed || token !== restoreToken) return
      if (readPlaylistCid(doc) !== targetCid) return
      const box = findScrollBox()
      if (!box) {
        if (!expired()) raf(tick)
        return
      }
      const top = box.scrollTop
      const maxScroll = box.scrollHeight - box.clientHeight
      // 原生已复位（0）或还没动（残留值）→ 可以接管；用户已滚到别的值 → 放弃
      if (top !== 0 && top !== staleTop) return
      if (maxScroll >= saved) {
        box.scrollTop = saved
        activeGuard = { token, targetCid, saved, expiresAt: startedAt + restoreTimeoutMs }
        return
      }
      if (expired()) {
        if (maxScroll > 0) box.scrollTop = maxScroll
        return
      }
      raf(tick)
    }
    raf(tick)
  }

  /** cid 变化探测与切换： MutationObserver 与滚动事件两条路都会汇到这里 */
  const syncCid = () => {
    if (disposed) return
    const next = readPlaylistCid(doc)
    if (!next || next === cid) return
    cid = next
    restoreToken++
    activeGuard = null
    // 恢复只认面包屑返回（窗口期内点过面包屑才算）：
    // 点文件夹进入 / 侧栏跳转 / 浏览器返回都维持原生回顶
    if (Date.now() - breadcrumbClickAt <= INTENT_WINDOW_MS) restore(cid, map.get(cid) ?? 0)
    breadcrumbClickAt = 0
  }

  // 捕获阶段监听 document：scroll 不冒泡但捕获能收到页面所有元素滚动，
  // 这样不依赖容器节点的一生（虽然实测它跨导航复用，仍不押注）
  const onScroll = (event: Event) => {
    if (disposed) return
    const target = event.target as HTMLElement | null
    if (!target || !target.classList?.contains('file-list-wrap')) return
    cachedBox = target
    syncCid()
    if (enforceActiveGuard(target)) return
    const current = readPlaylistCid(doc)
    if (!current) return
    remember(current, target.scrollTop)
  }

  const domSub = subscribeModernDom(doc, () => {
    syncCid()
    if (activeGuard) {
      const box = findScrollBox()
      if (box) enforceActiveGuard(box)
    }
  })
  doc.addEventListener('scroll', onScroll, { capture: true, passive: true })

  // 捕获阶段记录导航意图：面包屑点击 = 返回（可恢复）；
  // 任何其他点击（列表行 / 侧栏 / 工具栏）都会作废挂起的意图
  const onClickCapture = (event: MouseEvent) => {
    if (disposed) return
    breadcrumbClickAt = isBreadcrumbClick(event.target) ? Date.now() : 0
  }
  doc.addEventListener('click', onClickCapture, { capture: true })

  // 整页加载（F5 / 新标签直达 / 播放器退出整页跳回）：恢复当前目录的位置
  restore(cid, map.get(cid) ?? 0)

  return () => {
    disposed = true
    restoreToken++
    activeGuard = null
    cachedBox = null
    domSub.unsubscribe()
    doc.removeEventListener('scroll', onScroll, { capture: true })
    doc.removeEventListener('click', onClickCapture, { capture: true })
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    saveScrollMap(map, storage)
  }
}
