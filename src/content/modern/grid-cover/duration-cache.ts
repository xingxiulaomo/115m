/**
 * 新版网盘 · 网格视频时长元数据持久缓存
 *
 * 视频时长来自目录列表接口的 `play_long`，每次刷新页面 / 重开浏览器都要重新等接口。
 * 时长对同一个 fid 基本不变，因此按 fid 持久化到 localStorage：
 *   - 首屏 / 返回目录时先用缓存同步渲染角标，接口返回后再用最新时长静默覆盖；
 *   - 多标签页共用一份表：写盘前先读现状做并集合并，避免互相覆盖；
 *   - 合并写盘做 400ms 去抖，并沿用 thumb memo 的 pagehide 同步落盘兜底；
 *   - 上限 5000 条，按插入顺序淘汰最久未用的条目，防止无限增长。
 */
import type { FidItemMeta } from '../list-fid-map'

export const DURATION_CACHE_STORAGE_KEY = 'm115:modern-grid-cover:duration-cache:v1'

const DURATION_CACHE_LIMIT = 5000
const DURATION_CACHE_FLUSH_DELAY = 400

const durationMemo = new Map<string, number>()
let dirty = false
let timer: ReturnType<typeof setTimeout> | null = null
let loaded = false
let lastMeta: Map<string, FidItemMeta> | null = null

function pickStorage(): Storage | null {
  try {
    const scope = globalThis as unknown as Record<string, Storage | undefined>
    const store = scope.localStorage
    return store && typeof store.getItem === 'function' ? store : null
  }
  catch {
    return null
  }
}

function clearTimer(): void {
  if (timer === null) return
  clearTimeout(timer)
  timer = null
}

function trimMemo(): void {
  while (durationMemo.size > DURATION_CACHE_LIMIT) {
    const oldest = durationMemo.keys().next()
    if (oldest.done) return
    durationMemo.delete(oldest.value)
  }
}

function parseTable(raw: string | null): Map<string, number> {
  const table = new Map<string, number>()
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
    const [fid, duration] = row as [unknown, unknown]
    const value = Number(duration)
    if (typeof fid !== 'string' || !fid || !Number.isFinite(value) || value <= 0) continue
    table.set(fid, value)
  }
  return table
}

function markDirty(): void {
  dirty = true
  if (timer !== null) return
  timer = setTimeout(() => {
    timer = null
    flushDurationCache()
  }, DURATION_CACHE_FLUSH_DELAY)
}

function ensureLoaded(): void {
  if (loaded) return
  loaded = true
  const store = pickStorage()
  if (!store) return
  try {
    for (const [fid, duration] of parseTable(store.getItem(DURATION_CACHE_STORAGE_KEY))) {
      if (durationMemo.size >= DURATION_CACHE_LIMIT) break
      durationMemo.set(fid, duration)
    }
  }
  catch {
    // 读失败按空表处理
  }
}

/** 立刻把内存缓存与磁盘现状合并落盘（去抖到期 / pagehide / 测试调用） */
export function flushDurationCache(): void {
  clearTimer()
  if (!dirty) return
  dirty = false
  const store = pickStorage()
  if (!store) return

  const merged = new Map<string, number>()
  try {
    for (const [fid, duration] of parseTable(store.getItem(DURATION_CACHE_STORAGE_KEY))) {
      merged.set(fid, duration)
    }
  }
  catch {
    // 读失败按空表处理
  }
  for (const [fid, duration] of durationMemo) {
    merged.delete(fid)
    merged.set(fid, duration)
  }
  while (merged.size > DURATION_CACHE_LIMIT) {
    const oldest = merged.keys().next()
    if (oldest.done) break
    merged.delete(oldest.value)
  }
  try {
    store.setItem(DURATION_CACHE_STORAGE_KEY, JSON.stringify([...merged]))
  }
  catch {
    // 配额满或禁用存储：退回纯内存
  }
}

/** 从存储重新装载缓存（仅供测试模拟页面刷新） */
export function restoreDurationCache(): void {
  clearTimer()
  dirty = false
  loaded = true
  lastMeta = null
  durationMemo.clear()
  const store = pickStorage()
  if (!store) return
  try {
    for (const [fid, duration] of parseTable(store.getItem(DURATION_CACHE_STORAGE_KEY))) {
      if (durationMemo.size >= DURATION_CACHE_LIMIT) break
      durationMemo.set(fid, duration)
    }
  }
  catch {
    // 同 ensureLoaded
  }
}

/** 清空内存与持久缓存（仅供测试与排障） */
export function resetDurationCache(): void {
  clearTimer()
  dirty = false
  loaded = true
  lastMeta = null
  durationMemo.clear()
  const store = pickStorage()
  if (!store) return
  try {
    store.removeItem(DURATION_CACHE_STORAGE_KEY)
  }
  catch {
    // ignore
  }
}

/** 读取某 fid 的缓存时长（秒）；没有则返回 0 */
export function peekCachedDuration(fid: string): number {
  if (!fid) return 0
  ensureLoaded()
  return durationMemo.get(fid) ?? 0
}

/** 记住目录接口返回的时长元数据（同一份 Map 重复调用只扫一次） */
export function rememberDurationMeta(meta: Map<string, FidItemMeta>): void {
  if (meta === lastMeta) return
  ensureLoaded()
  lastMeta = meta
  let changed = false
  for (const [fid, item] of meta) {
    const duration = Number(item?.duration)
    if (!fid || !Number.isFinite(duration) || duration <= 0) continue
    if (durationMemo.get(fid) === duration) continue
    durationMemo.delete(fid)
    durationMemo.set(fid, duration)
    changed = true
  }
  if (!changed) return
  trimMemo()
  markDirty()
}

try {
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => flushDurationCache())
  }
}
catch {
  // 无 window 的极端环境不需要兜底
}
