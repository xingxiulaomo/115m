/**
 * 新版网盘列表 · 共享 DOM 变更合批总线
 *
 * 解决的问题：
 * 1. 新版列表页 7 个模块原先各自在 `document.body` 挂 `MutationObserver({ childList: true, subtree: true })`，
 *    React 虚拟列表滚动每一帧增删行都会同时唤醒 7 个观察者；合并为每文档唯一 1 个观察者 + 单帧 rAF 派发。
 * 2. 4 路悬浮菜单注入（115播放 / 115看图 / 快捷按钮 / 压缩包解压）原先每帧各自全页扫描同一套
 *    `MODERN_MENU_GROUP_SELECTOR`；改为在单帧 flush 上下文中惰性查询一次并共享结果（4 次扫描 → 1 次）。
 * 3. 支持按需仅调度单个订阅者（如设置变更、重试定时器），不波及无关模块。
 */

export const MODERN_MENU_GROUP_SELECTOR = '.file-list-item [class*="group-hover:flex"] .flex.items-center.bg-white'

export interface ModernDomFlushContext {
  readonly doc: Document
  /** 当前帧惰性查询并缓存所有行悬浮菜单按钮组（同一帧内多模块共享，零重复扫描） */
  getMenuGroups: () => HTMLElement[]
}

export type ModernDomListener = (ctx: ModernDomFlushContext) => void

export interface ModernDomSubscription {
  /** 仅将当前订阅者排入下一帧（用于设置变更、初始补查、重试等非 mutation 触发） */
  schedule: () => void
  /** 取消订阅；最后一个订阅者退出时自动断开 MutationObserver 并取消挂起帧 */
  unsubscribe: () => void
}

interface DocumentBus {
  subscribers: Set<ModernDomListener>
  pending: Set<ModernDomListener>
  observer: MutationObserver | null
  rafId: number | ReturnType<typeof setTimeout> | null
  rafIsTimeout: boolean
}

const busMap = new WeakMap<Document, DocumentBus>()

function createFlushContext(doc: Document): ModernDomFlushContext {
  let cachedGroups: HTMLElement[] | null = null
  return {
    doc,
    getMenuGroups() {
      if (!cachedGroups) {
        cachedGroups = Array.from(doc.querySelectorAll<HTMLElement>(MODERN_MENU_GROUP_SELECTOR))
      }
      return cachedGroups
    },
  }
}

function getOrCreateBus(doc: Document): DocumentBus {
  let bus = busMap.get(doc)
  if (!bus) {
    bus = {
      subscribers: new Set(),
      pending: new Set(),
      observer: null,
      rafId: null,
      rafIsTimeout: false,
    }
    busMap.set(doc, bus)
  }
  return bus
}

function cancelScheduledFrame(doc: Document, bus: DocumentBus): void {
  if (bus.rafId === null) return
  if (bus.rafIsTimeout) {
    clearTimeout(bus.rafId as ReturnType<typeof setTimeout>)
  }
  else {
    doc.defaultView?.cancelAnimationFrame?.(bus.rafId as number)
  }
  bus.rafId = null
  bus.rafIsTimeout = false
}

function ensureFrameScheduled(doc: Document, bus: DocumentBus): void {
  if (bus.rafId !== null || bus.pending.size === 0) return

  const run = () => {
    bus.rafId = null
    bus.rafIsTimeout = false
    if (bus.pending.size === 0) return
    const batch = Array.from(bus.pending)
    bus.pending.clear()
    const ctx = createFlushContext(doc)
    for (const fn of batch) {
      if (!bus.subscribers.has(fn)) continue
      try {
        fn(ctx)
      }
      catch (err) {
        console.warn('[115m-modern] DOM bus listener error:', err)
      }
    }
  }

  const raf = doc.defaultView?.requestAnimationFrame
  if (typeof raf === 'function') {
    bus.rafIsTimeout = false
    bus.rafId = raf(run)
  }
  else {
    bus.rafIsTimeout = true
    bus.rafId = setTimeout(run, 16)
  }
}

function ensureObserver(doc: Document, bus: DocumentBus): void {
  if (bus.observer || typeof MutationObserver === 'undefined') return
  const root = doc.body ?? doc.documentElement
  if (!root) return
  bus.observer = new MutationObserver(() => {
    if (bus.subscribers.size === 0) return
    for (const fn of bus.subscribers) bus.pending.add(fn)
    ensureFrameScheduled(doc, bus)
  })
  bus.observer.observe(root, { childList: true, subtree: true })
}

/**
 * 订阅当前文档的共享 DOM 变更总线（单观察者 + 单帧 rAF 合批 + 共享菜单扫描上下文）。
 */
export function subscribeModernDom(
  doc: Document,
  listener: ModernDomListener,
): ModernDomSubscription {
  const bus = getOrCreateBus(doc)
  bus.subscribers.add(listener)
  ensureObserver(doc, bus)

  let active = true

  return {
    schedule() {
      if (!active || !bus.subscribers.has(listener)) return
      bus.pending.add(listener)
      ensureFrameScheduled(doc, bus)
    },
    unsubscribe() {
      if (!active) return
      active = false
      bus.subscribers.delete(listener)
      bus.pending.delete(listener)
      if (bus.subscribers.size === 0) {
        bus.observer?.disconnect()
        bus.observer = null
        cancelScheduledFrame(doc, bus)
        busMap.delete(doc)
      }
    },
  }
}

/** 查询当前文档总线活跃订阅数（供诊断与单测断言） */
export function getModernDomSubscriberCount(doc: Document): number {
  return busMap.get(doc)?.subscribers.size ?? 0
}
