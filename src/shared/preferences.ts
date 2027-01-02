/**
 * 115m 用户偏好持久化
 *
 * 唯一真相放在 chrome.storage.local（键名带 v1 版本前缀），localStorage 只作为同步读取缓存：
 * - 启动先 hydrate：扩展存储有值 → 回填 localStorage；扩展存储没有而 localStorage 有 → 一次性迁移往上写
 * - 写入统一先落 localStorage 缓存，再写扩展存储
 * - 跨标签 / 跨子域通过 chrome.storage.onChanged 同步回 localStorage，并派发 storage 事件通知现有订阅者
 *
 * MAIN world 播放器拿不到 chrome.storage，经 ISOLATED bridge 转发 PREFERENCE_GET_ALL / SET，
 * 由 bridge 监听 onChanged 后向页面 postMessage 转发变更。
 */

/** 允许持久化到扩展存储的用户偏好键（缓存类数据不在此列） */
export const PREFERENCE_KEYS = [
  'm115:modern:settings',
  '115m-volume-preference',
  '115m-quality-preferences',
  '115m-playback-mode',
  '115m-playlist-view-mode',
  '115m_recent_moves',
] as const

export type PreferenceKey = typeof PREFERENCE_KEYS[number]

const PREFERENCE_KEY_SET = new Set<string>(PREFERENCE_KEYS)

/** 版本化扩展存储键前缀；未来结构升级时换前缀并在此处兼容旧前缀即可 */
export const PREFERENCE_STORAGE_PREFIX = 'm115:pref:v1:'

/** MAIN world 与 ISOLATED bridge 之间共享的偏好消息协议 */
export const PREFERENCE_GET_ALL = 'PREFERENCE_GET_ALL'
export const PREFERENCE_SET = 'PREFERENCE_SET'
export const PREFERENCE_CHANGED_CHANNEL = '115M_PREF_CHANGED'
export const PREFERENCE_BRIDGE_ATTR = 'data-m115-pref-bridge'

type PreferenceValues = Partial<Record<PreferenceKey, string>>

interface StorageAreaLike {
  get?: (keys: string | string[]) => Promise<Record<string, unknown>> | Record<string, unknown>
  set?: (items: Record<string, unknown>) => Promise<void> | void
  remove?: (keys: string | string[]) => Promise<void> | void
}

interface StorageChangeLike {
  oldValue?: unknown
  newValue?: unknown
}

type StorageChangedListener = (changes: Record<string, StorageChangeLike>, areaName?: string) => void

interface StorageOnChangedLike {
  addListener?: (listener: StorageChangedListener) => void
  removeListener?: (listener: StorageChangedListener) => void
}

interface ChromeStorageLike {
  local?: StorageAreaLike
  onChanged?: StorageOnChangedLike
}

interface RuntimeLike {
  sendMessage?: (message: unknown) => unknown
}

export function isPreferenceKey(value: unknown): value is PreferenceKey {
  return typeof value === 'string' && PREFERENCE_KEY_SET.has(value)
}

export function preferenceStorageKey(key: string): string {
  return `${PREFERENCE_STORAGE_PREFIX}${key}`
}

export function preferenceKeyFromStorageKey(storageKey: string): PreferenceKey | null {
  if (!storageKey.startsWith(PREFERENCE_STORAGE_PREFIX)) return null
  const key = storageKey.slice(PREFERENCE_STORAGE_PREFIX.length)
  return isPreferenceKey(key) ? key : null
}

function getLocalStorage(): Storage | null {
  try {
    return typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null
  }
  catch {
    return null
  }
}

function readLocalRaw(key: string): string | null {
  try {
    return getLocalStorage()?.getItem(key) ?? null
  }
  catch {
    return null
  }
}

function writeLocalRaw(key: string, value: string): void {
  try {
    getLocalStorage()?.setItem(key, value)
  }
  catch {
    // ignore storage errors
  }
}

function getChromeStorage(): ChromeStorageLike | null {
  try {
    const chromeObj = (globalThis as { chrome?: { storage?: unknown } }).chrome
    const storage = chromeObj?.storage
    if (!storage || typeof storage !== 'object') return null
    return storage as ChromeStorageLike
  }
  catch {
    return null
  }
}

function getReadableArea(): StorageAreaLike | null {
  const area = getChromeStorage()?.local
  if (!area || typeof area.get !== 'function' || typeof area.set !== 'function') return null
  return area
}

function getWritableArea(): StorageAreaLike | null {
  const area = getChromeStorage()?.local
  return area && typeof area.set === 'function' ? area : null
}

function getRuntime(): RuntimeLike | null {
  try {
    const runtime = (globalThis as { chrome?: { runtime?: unknown } }).chrome?.runtime
    return runtime && typeof runtime === 'object' ? runtime as RuntimeLike : null
  }
  catch {
    return null
  }
}

/** ISOLATED bridge 是否已就绪（DOM 跨 world 共享，作为消息通道可用标记） */
export function hasPreferenceBridge(): boolean {
  try {
    return typeof document !== 'undefined' && !!document.documentElement?.hasAttribute(PREFERENCE_BRIDGE_ATTR)
  }
  catch {
    return false
  }
}

export function markPreferenceBridgeReady(): void {
  try {
    if (typeof document !== 'undefined') {
      document.documentElement?.setAttribute(PREFERENCE_BRIDGE_ATTR, '1')
    }
  }
  catch {
    // ignore
  }
}

export function clearPreferenceBridgeReady(): void {
  try {
    if (typeof document !== 'undefined') {
      document.documentElement?.removeAttribute(PREFERENCE_BRIDGE_ATTR)
    }
  }
  catch {
    // ignore
  }
}

/**
 * 从扩展存储读取全部已存在的偏好值。
 * 同时兼容旧版 settings-store 写在顶层键上的对象备份，读到后顺手升级成 v1 字符串键。
 */
export async function readExtensionPreferenceValues(
  area?: StorageAreaLike | null,
  storage?: ChromeStorageLike | null,
): Promise<PreferenceValues> {
  const target = area ?? (storage === undefined ? getReadableArea() : storage?.local ?? null)
  if (!target || typeof target.get !== 'function') return {}

  const prefixedKeys = PREFERENCE_KEYS.map(preferenceStorageKey)
  let raw: Record<string, unknown>
  try {
    raw = await target.get([...prefixedKeys, ...PREFERENCE_KEYS])
  }
  catch {
    return {}
  }
  if (!raw || typeof raw !== 'object') return {}

  const values: PreferenceValues = {}
  for (const key of PREFERENCE_KEYS) {
    const prefixed = raw[preferenceStorageKey(key)]
    if (typeof prefixed === 'string') {
      values[key] = prefixed
      continue
    }

    const legacy = raw[key]
    if (legacy == null) continue
    let serialized: string | null
    if (typeof legacy === 'string') {
      serialized = legacy
    }
    else {
      try {
        serialized = JSON.stringify(legacy)
      }
      catch {
        serialized = null
      }
    }
    if (serialized === null) continue
    values[key] = serialized
    if (typeof target.set === 'function') {
      try {
        await target.set({ [preferenceStorageKey(key)]: serialized })
        // 升级成功后移除旧顶层备份，避免扩展存储里同时留两份
        await target.remove?.(key)
      }
      catch {
        // 升级失败不阻塞读取，下次启动继续尝试
      }
    }
  }
  return values
}

export async function writeExtensionPreferenceValue(
  key: PreferenceKey,
  value: string,
  area?: StorageAreaLike | null,
  storage?: ChromeStorageLike | null,
): Promise<void> {
  const target = area ?? (storage === undefined ? getWritableArea() : storage?.local ?? null)
  if (!target || typeof target.set !== 'function') return
  await target.set({ [preferenceStorageKey(key)]: value })
}

function dispatchStorageEvent(key: string, oldValue: string | null, newValue: string | null): void {
  if (typeof window === 'undefined') return
  try {
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }))
    return
  }
  catch {
    // Node / 简化 window stub 环境下退回普通 Event
  }
  try {
    const event = new Event('storage')
    Object.defineProperties(event, {
      key: { value: key },
      oldValue: { value: oldValue },
      newValue: { value: newValue },
    })
    window.dispatchEvent(event)
  }
  catch {
    // ignore
  }
}

function applyRemoteValue(key: PreferenceKey, value: string | null): void {
  const storage = getLocalStorage()
  if (!storage) return
  let oldValue: string | null
  try {
    oldValue = storage.getItem(key)
  }
  catch {
    return
  }
  if (oldValue === value) return
  try {
    if (value === null) storage.removeItem(key)
    else storage.setItem(key, value)
  }
  catch {
    return
  }
  dispatchStorageEvent(key, oldValue, value)
}

function applyHydratedValues(values: PreferenceValues): void {
  for (const key of PREFERENCE_KEYS) {
    const value = values[key]
    if (typeof value === 'string') applyRemoteValue(key, value)
  }
}

/**
 * 写入偏好缓存并同步到扩展存储。
 * 运行在 MAIN world 且 bridge 未就绪时只保留本地缓存，避免旧版页面反复发出无主消息。
 */
export function persistPreferenceValue(key: string, value: string): void {
  const area = getWritableArea()
  if (area?.set) {
    try {
      void Promise.resolve(area.set({ [preferenceStorageKey(key)]: value })).catch(() => {})
    }
    catch {
      // ignore
    }
    return
  }

  if (!isPreferenceKey(key) || !hasPreferenceBridge()) return
  const runtime = getRuntime()
  if (!runtime || typeof runtime.sendMessage !== 'function') return
  try {
    void Promise.resolve(runtime.sendMessage({
      type: PREFERENCE_SET,
      data: { key, value },
    })).catch(() => {})
  }
  catch {
    // ignore
  }
}

/** 写 localStorage 缓存并持久化到扩展存储 */
export function setPreferenceRaw(key: string, value: string): void {
  writeLocalRaw(key, value)
  persistPreferenceValue(key, value)
}

function sendPreferenceSetMessage(key: PreferenceKey, value: string): void {
  if (!hasPreferenceBridge()) return
  const runtime = getRuntime()
  if (!runtime || typeof runtime.sendMessage !== 'function') return
  try {
    void Promise.resolve(runtime.sendMessage({
      type: PREFERENCE_SET,
      data: { key, value },
    })).catch(() => {})
  }
  catch {
    // ignore
  }
}

function requestPreferenceValuesViaMessage(timeoutMs: number): Promise<PreferenceValues | null> {
  const runtime = getRuntime()
  if (!runtime || typeof runtime.sendMessage !== 'function') return Promise.resolve(null)

  let timer: ReturnType<typeof setTimeout> | null = null
  const request = Promise.resolve(runtime.sendMessage({ type: PREFERENCE_GET_ALL }))
    .then((response) => {
      if (!response || typeof response !== 'object') return null
      const rawValues = (response as { values?: unknown }).values
      if (!rawValues || typeof rawValues !== 'object') return null
      const record = rawValues as Record<string, unknown>
      const values: PreferenceValues = {}
      for (const key of PREFERENCE_KEYS) {
        if (typeof record[key] === 'string') values[key] = record[key] as string
      }
      return values
    })
    .catch(() => null)

  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), Math.max(0, timeoutMs))
  })

  return Promise.race([request, timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer)
  })
}

async function waitForPreferenceBridge(timeoutMs: number): Promise<boolean> {
  if (hasPreferenceBridge()) return true
  if (timeoutMs <= 0 || typeof document === 'undefined') return false
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise<void>(resolve => setTimeout(resolve, 10))
    if (hasPreferenceBridge()) return true
  }
  return hasPreferenceBridge()
}

let detachRemoteSync: (() => void) | null = null

function listenDirectStorageChanges(): void {
  if (detachRemoteSync) return
  const onChanged = getChromeStorage()?.onChanged
  if (!onChanged || typeof onChanged.addListener !== 'function') return

  const listener: StorageChangedListener = (changes, areaName) => {
    if (areaName && areaName !== 'local') return
    for (const [storageKey, change] of Object.entries(changes)) {
      const key = preferenceKeyFromStorageKey(storageKey)
      if (!key) continue
      applyRemoteValue(key, typeof change.newValue === 'string' ? change.newValue : null)
    }
  }
  onChanged.addListener(listener)
  detachRemoteSync = () => {
    try {
      onChanged.removeListener?.(listener)
    }
    catch {
      // ignore
    }
    detachRemoteSync = null
  }
}

function listenBridgeChanges(): void {
  if (detachRemoteSync || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  const onMessage = (event: MessageEvent) => {
    if (event.source && event.source !== window) return
    if (event.origin && window.location && event.origin !== window.location.origin) return
    const data = event.data as { channel?: unknown, key?: unknown, value?: unknown } | null
    if (!data || typeof data !== 'object' || data.channel !== PREFERENCE_CHANGED_CHANNEL) return
    if (!isPreferenceKey(data.key)) return
    applyRemoteValue(data.key, typeof data.value === 'string' ? data.value : null)
  }
  window.addEventListener('message', onMessage)
  detachRemoteSync = () => {
    window.removeEventListener('message', onMessage)
    detachRemoteSync = null
  }
}

let hydrationPromise: Promise<void> | null = null

async function runHydration(timeoutMs: number): Promise<void> {
  const storage = getChromeStorage()
  const area = storage?.local
  if (area && typeof area.get === 'function' && typeof area.set === 'function') {
    const values = await readExtensionPreferenceValues(area, storage)
    applyHydratedValues(values)
    for (const key of PREFERENCE_KEYS) {
      if (Object.prototype.hasOwnProperty.call(values, key)) continue
      const local = readLocalRaw(key)
      if (local === null) continue
      try {
        await writeExtensionPreferenceValue(key, local, area, storage)
      }
      catch {
        // 迁移失败下次启动重试
      }
    }
    listenDirectStorageChanges()
    return
  }

  if (!(await waitForPreferenceBridge(Math.min(timeoutMs, 400)))) return
  const values = await requestPreferenceValuesViaMessage(timeoutMs)
  if (!values) return
  applyHydratedValues(values)
  for (const key of PREFERENCE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(values, key)) continue
    const local = readLocalRaw(key)
    if (local !== null) sendPreferenceSetMessage(key, local)
  }
  listenBridgeChanges()
}

/**
 * 启动时恢复并迁移用户偏好（幂等，多次调用复用同一个 Promise）。
 * 无扩展存储且无 bridge 时静默跳过，保持旧版页面仅用 localStorage 的行为。
 */
export function hydratePreferences(options: { timeoutMs?: number } = {}): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  const timeoutMs = options.timeoutMs ?? 800
  hydrationPromise = runHydration(timeoutMs).catch(() => {
    // 存储不可用时忽略，保持 localStorage 兜底
  })
  return hydrationPromise
}

/**
 * bridge 本地处理的偏好请求；返回 undefined 表示不是偏好请求，继续转发后台。
 */
export async function handlePreferenceRequest(
  payload: unknown,
  area?: StorageAreaLike | null,
  storage?: ChromeStorageLike | null,
): Promise<unknown> {
  if (!payload || typeof payload !== 'object') return undefined
  const message = payload as { type?: unknown, data?: unknown }

  if (message.type === PREFERENCE_GET_ALL) {
    const values = await readExtensionPreferenceValues(area, storage)
    return { values }
  }

  if (message.type === PREFERENCE_SET) {
    const data = message.data as { key?: unknown, value?: unknown } | undefined
    if (!data || !isPreferenceKey(data.key) || typeof data.value !== 'string') {
      return { ok: false }
    }
    await writeExtensionPreferenceValue(data.key, data.value, area, storage)
    return { ok: true }
  }

  return undefined
}
