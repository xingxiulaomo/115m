/**
 * 版本隔离的设置仓库工厂
 *
 * 设计目标：新旧两版**完全物理隔离**，各自持有独立的：
 *   - localStorage 缓存键
 *   - CustomEvent 事件名
 *   - chrome.storage 持久化键（经 shared/preferences 统一写入）
 *
 * localStorage 只做同步读取缓存，启动时由 hydratePreferences 从扩展存储回填；
 * 任何一方的读写都不会触碰另一方的数据，砍掉某一版时只要不再调用其 createSettingsStore
 * 即可，另一版零改动。
 */

import { persistPreferenceValue } from './preferences'

export interface SettingsStoreOptions<T> {
  /** localStorage / chrome.storage 使用的完整键名（必须全局唯一） */
  storageKey: string
  /** 同页广播的 CustomEvent 名称（必须全局唯一） */
  eventName: string
  /** 默认值（每次读取都会克隆，避免外部误改） */
  defaults: T
  /** 字段级校正：把任意脏数据收敛成合法结构 */
  normalize: (raw: Partial<T> | null | undefined, defaults: T) => T
}

export interface SettingsStore<T> {
  /** 读取当前设置（含默认值兜底与字段校正） */
  get: () => T
  /** 局部更新并广播 */
  update: (partial: Partial<T>) => T
  /** 订阅变更，返回取消订阅函数 */
  subscribe: (callback: (settings: T) => void) => () => void
  /** 重置为默认值 */
  reset: () => T
  /** 暴露键与事件名，便于测试与调试 */
  readonly storageKey: string
  readonly eventName: string
}

function getStorage(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null
  }
  catch {
    return null
  }
}

function getEventTarget(): EventTarget | null {
  if (typeof window !== 'undefined') return window
  if (typeof globalThis !== 'undefined' && typeof globalThis.dispatchEvent === 'function') {
    return globalThis as unknown as EventTarget
  }
  return null
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return [...value] as unknown as T
  if (!value || typeof value !== 'object') return value
  const copy = { ...(value as Record<string, unknown>) }
  for (const key of Object.keys(copy)) {
    if (Array.isArray(copy[key])) {
      copy[key] = [...(copy[key] as unknown[])]
    }
  }
  return copy as T
}

/**
 * 创建一个版本隔离的设置仓库
 */
export function createSettingsStore<T extends object>(options: SettingsStoreOptions<T>): SettingsStore<T> {
  const { storageKey, eventName, defaults, normalize } = options
  let cachedStorage: Storage | null | undefined
  let cachedRaw: string | null | undefined
  let cachedValue: T | undefined

  const persist = (next: T, serialized?: string) => {
    let raw = serialized
    if (raw === undefined) {
      try {
        raw = JSON.stringify(next)
      }
      catch {
        raw = undefined
      }
    }
    if (raw !== undefined) persistPreferenceValue(storageKey, raw)
  }

  const get = (): T => {
    const storage = getStorage()
    if (!storage) return cloneValue(defaults)

    try {
      const raw = storage.getItem(storageKey)
      if (storage === cachedStorage && raw === cachedRaw && cachedValue !== undefined) {
        return cloneValue(cachedValue)
      }
      if (raw) {
        const parsed = normalize(JSON.parse(raw) as Partial<T>, defaults)
        cachedStorage = storage
        cachedRaw = raw
        cachedValue = parsed
        return cloneValue(parsed)
      }
    }
    catch {
      // 脏数据降级回默认
    }

    cachedStorage = undefined
    cachedRaw = undefined
    cachedValue = undefined
    return cloneValue(defaults)
  }

  const update = (partial: Partial<T>): T => {
    const merged = { ...get(), ...partial }
    const next = normalize(merged, defaults)
    let serialized: string | undefined

    try {
      serialized = JSON.stringify(next)
    }
    catch {
      serialized = undefined
    }

    const storage = getStorage()
    if (storage && serialized !== undefined) {
      try {
        storage.setItem(storageKey, serialized)
        cachedStorage = storage
        cachedRaw = serialized
        cachedValue = cloneValue(next)
      }
      catch {
        cachedStorage = undefined
        cachedRaw = undefined
        cachedValue = undefined
      }
    }

    // 扩展存储持久化（chrome.storage.local，跨标签 / 跨子域）
    persist(next, serialized)

    const target = getEventTarget()
    if (target && typeof target.dispatchEvent === 'function') {
      try {
        target.dispatchEvent(new CustomEvent(eventName, { detail: next }))
      }
      catch {
        // ignore
      }
    }

    return cloneValue(next)
  }

  const subscribe = (callback: (settings: T) => void): (() => void) => {
    const target = getEventTarget()
    if (!target) return () => {}

    const handleCustomEvent = (event: Event) => {
      const custom = event as CustomEvent<T>
      callback(custom.detail ?? get())
    }

    const handleStorageEvent = (event: StorageEvent) => {
      if (event.key === storageKey) callback(get())
    }

    target.addEventListener(eventName, handleCustomEvent as EventListener)
    target.addEventListener('storage', handleStorageEvent as EventListener)

    return () => {
      target.removeEventListener(eventName, handleCustomEvent as EventListener)
      target.removeEventListener('storage', handleStorageEvent as EventListener)
    }
  }

  const reset = (): T => {
    const next = cloneValue(defaults)
    let serialized: string | undefined
    try {
      serialized = JSON.stringify(next)
    }
    catch {
      serialized = undefined
    }
    const storage = getStorage()
    if (storage && serialized !== undefined) {
      try {
        storage.setItem(storageKey, serialized)
        cachedStorage = storage
        cachedRaw = serialized
        cachedValue = cloneValue(next)
      }
      catch {
        cachedStorage = undefined
        cachedRaw = undefined
        cachedValue = undefined
      }
    }
    persist(next, serialized)
    const target = getEventTarget()
    try {
      target?.dispatchEvent(new CustomEvent(eventName, { detail: next }))
    }
    catch {
      // ignore
    }
    return next
  }

  return { get, update, subscribe, reset, storageKey, eventName }
}
