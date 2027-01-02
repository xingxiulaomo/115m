import { setPreferenceRaw } from '../../shared/preferences'

export interface VolumePreference {
  volume: number
  muted: boolean
}

/**
 * 画质偏好记录
 */
export interface QualityPreference {
  label: string
  quality: number
}

interface PlayHistoryRecord {
  currentTime: number
  duration?: number
  watchEnd?: boolean
}

export interface PlayHistoryMap {
  [pickCode: string]: PlayHistoryRecord | undefined
}

export interface PlaylistProgressSnapshot {
  progressSec: number
  progressPercent: number
}

/**
 * 泛型 localStorage map 读写：消除多组同构偏好存储的重复实现。
 * syncPreference 为真时写入同时持久化到 chrome.storage.local（用户偏好），
 * 否则只作为会话级缓存留在 localStorage（如本地播放进度）。
 */
function createStorageMap<T>(storageKey: string, syncPreference = false) {
  const read = (): Record<string, T> => {
    try {
      const raw = localStorage.getItem(storageKey)
      if (!raw) return {}
      const parsed = JSON.parse(raw) as Record<string, T>
      return parsed && typeof parsed === 'object' ? parsed : {}
    }
    catch {
      return {}
    }
  }

  const write = (map: Record<string, T>) => {
    try {
      const serialized = JSON.stringify(map)
      if (syncPreference) setPreferenceRaw(storageKey, serialized)
      else localStorage.setItem(storageKey, serialized)
    }
    catch {
      // ignore storage errors
    }
  }

  return { read, write }
}

const QUALITY_PREF_STORAGE_KEY = '115m-quality-preferences'
const VOLUME_PREF_STORAGE_KEY = '115m-volume-preference'
const MAX_QUALITY_PREF_ENTRIES = 500

const qualityPrefs = createStorageMap<QualityPreference>(QUALITY_PREF_STORAGE_KEY, true)
const DEFAULT_VOLUME_PREFERENCE: VolumePreference = {
  volume: 0.6,
  muted: false,
}
const PLAY_HISTORY_COMPLETED_REMAINING_SEC = 15
const PLAY_HISTORY_COMPLETED_RATIO = 0.98
const LOCAL_PROGRESS_STORAGE_KEY = '115m-local-play-progress'
const MAX_LOCAL_PROGRESS_ENTRIES = 500

/**
 * 本地播放进度（点击级精确层）。双时间戳语义：
 * - updatedAt：最后一次本地写入（任何进度变化都刷新）
 * - syncedAt：最后一次成功同步云端的时间
 * - updatedAt > syncedAt ⇒ 存在未同步进度（崩溃/断网兜底依据，等待校准云端）
 */
export interface LocalProgressEntry {
  currentTime: number
  updatedAt: number
  syncedAt: number
}

const localProgress = createStorageMap<LocalProgressEntry>(LOCAL_PROGRESS_STORAGE_KEY)

export function loadLocalProgress(pickCode: string): LocalProgressEntry | null {
  return localProgress.read()[pickCode] || null
}

export function saveLocalProgress(pickCode: string, currentTime: number): void {
  if (!pickCode || !currentTime || currentTime <= 0) return
  const map = localProgress.read()
  const prev = map[pickCode]
  // 先删后插保持按最近写入排序，同时严格限制条数上限防止 localStorage 随看片量无限膨胀
  delete map[pickCode]
  map[pickCode] = { currentTime, updatedAt: Date.now(), syncedAt: prev?.syncedAt || 0 }
  const keys = Object.keys(map)
  if (keys.length > MAX_LOCAL_PROGRESS_ENTRIES) {
    let excess = keys.length - MAX_LOCAL_PROGRESS_ENTRIES
    // 优先淘汰已同步的最旧条目，保护尚未校准到云端的断点
    for (const key of keys) {
      if (excess <= 0) break
      const entry = map[key]
      if (!entry || entry.updatedAt <= entry.syncedAt) {
        delete map[key]
        excess -= 1
      }
    }
    if (excess > 0) {
      for (const key of Object.keys(map)) {
        if (excess <= 0) break
        if (key === pickCode) continue
        delete map[key]
        excess -= 1
      }
    }
  }
  localProgress.write(map)
}

/** 云端写成功后调用：标记当前本地值已同步。 */
export function markLocalSynced(pickCode: string): void {
  const map = localProgress.read()
  const prev = map[pickCode]
  if (!prev) return
  map[pickCode] = { ...prev, syncedAt: prev.updatedAt }
  localProgress.write(map)
}

export function clearLocalProgress(pickCode: string): void {
  const map = localProgress.read()
  if (!(pickCode in map)) return
  delete map[pickCode]
  localProgress.write(map)
}

/** 所有存在未同步进度的 pickCode → currentTime（网盘列表加载时校准云端用，通常 0~1 条）。 */
export function loadUnsyncedLocalProgress(): Record<string, number> {
  const map = localProgress.read()
  const out: Record<string, number> = {}
  for (const [pickCode, entry] of Object.entries(map)) {
    if (entry.currentTime > 0 && entry.updatedAt > entry.syncedAt) {
      out[pickCode] = entry.currentTime
    }
  }
  return out
}

function normalizeVolumePreference(value: unknown): VolumePreference {
  if (!value || typeof value !== 'object') return DEFAULT_VOLUME_PREFERENCE

  const record = value as Partial<VolumePreference>
  const volume = typeof record.volume === 'number'
    ? Math.max(0, Math.min(1, record.volume))
    : DEFAULT_VOLUME_PREFERENCE.volume
  const muted = typeof record.muted === 'boolean'
    ? record.muted
    : DEFAULT_VOLUME_PREFERENCE.muted

  return { volume, muted }
}

const readQualityPreferenceMap = qualityPrefs.read
const writeQualityPreferenceMap = qualityPrefs.write

export function loadVolumePreference(): VolumePreference {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return DEFAULT_VOLUME_PREFERENCE
    const raw = localStorage.getItem(VOLUME_PREF_STORAGE_KEY)
    if (!raw) return DEFAULT_VOLUME_PREFERENCE
    const parsed = JSON.parse(raw) as VolumePreference
    return normalizeVolumePreference(parsed)
  }
  catch {
    return DEFAULT_VOLUME_PREFERENCE
  }
}

export function saveVolumePreference(preference: VolumePreference) {
  setPreferenceRaw(VOLUME_PREF_STORAGE_KEY, JSON.stringify(normalizeVolumePreference(preference)))
}

/**
 * 保存用户手动选择的画质偏好或不可逆解码失败降级偏好（LRU 上限 500 条）
 */
export function saveQualityPreference(pickCode: string, label: string, quality: number) {
  if (!pickCode) return
  const prefs = readQualityPreferenceMap()
  // 刷新最近使用顺序：先删后插使新/热点条目位于尾部
  delete prefs[pickCode]
  prefs[pickCode] = { label, quality }
  const keys = Object.keys(prefs)
  if (keys.length > MAX_QUALITY_PREF_ENTRIES) {
    const excess = keys.length - MAX_QUALITY_PREF_ENTRIES
    for (let i = 0; i < excess; i++) {
      delete prefs[keys[i]]
    }
  }
  writeQualityPreferenceMap(prefs)
}

/**
 * 加载用户之前为该视频选择的画质偏好
 * 返回 null 表示用户从未手动选择过（使用默认无损）
 */
export async function loadQualityPreference(pickCode: string): Promise<QualityPreference | null> {
  if (!pickCode) return null
  const prefs = readQualityPreferenceMap()
  return prefs[pickCode] ?? null
}

export function shouldRestorePlayHistory(currentTime: number, duration?: number, watchEnd = false): boolean {
  if (watchEnd) return false
  if (!currentTime || currentTime <= 0) return false
  if (!duration || duration <= 0) return true

  return !isCompletedPlayback(currentTime, duration)
}

export function isCompletedPlayback(currentTime: number, duration: number): boolean {
  if (!duration || duration <= 0) return false
  const remaining = Math.max(0, duration - currentTime)
  // 固定 15s 容差对短视频过宽（40s 的片子看到 60% 就会被误判「已看完」），
  // 故容差随时长收敛：min(15s, 2% 时长)
  const remainingTolerance = Math.min(PLAY_HISTORY_COMPLETED_REMAINING_SEC, duration * 0.02)
  return remaining <= remainingTolerance || currentTime / duration >= PLAY_HISTORY_COMPLETED_RATIO
}

export function buildPlaylistProgressSnapshot(history?: PlayHistoryRecord): PlaylistProgressSnapshot | null {
  if (!history?.currentTime || !history.duration || history.duration <= 0) {
    return null
  }

  if (!shouldRestorePlayHistory(history.currentTime, history.duration, history.watchEnd)) {
    return null
  }

  const progressPercent = Math.max(0, Math.min(100, (history.currentTime / history.duration) * 100))
  if (progressPercent <= 0) {
    return null
  }

  return {
    progressSec: history.currentTime,
    progressPercent,
  }
}
