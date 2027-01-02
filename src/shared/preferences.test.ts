// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PREFIX = 'm115:pref:v1:'

interface StorageChangeMock {
  oldValue?: unknown
  newValue?: unknown
}

function stubLocalStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial))
  const storage = {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => { map.set(key, String(value)) },
    removeItem: (key: string) => { map.delete(key) },
    clear: () => { map.clear() },
  }
  vi.stubGlobal('localStorage', storage)
  return { map, storage }
}

function stubChromeStorage(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial }
  const listeners = new Set<(changes: Record<string, StorageChangeMock>, areaName: string) => void>()
  const local = {
    get: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys]
      const out: Record<string, unknown> = {}
      for (const key of list) {
        if (Object.prototype.hasOwnProperty.call(data, key)) out[key] = data[key]
      }
      return out
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) data[key] = value
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key]
    }),
  }
  const onChanged = {
    addListener: vi.fn((listener: (changes: Record<string, StorageChangeMock>, areaName: string) => void) => {
      listeners.add(listener)
    }),
    removeListener: vi.fn((listener: (changes: Record<string, StorageChangeMock>, areaName: string) => void) => {
      listeners.delete(listener)
    }),
  }
  vi.stubGlobal('chrome', { storage: { local, onChanged } })
  return {
    data,
    local,
    onChanged,
    emit(changes: Record<string, StorageChangeMock>, areaName = 'local') {
      listeners.forEach(listener => listener(changes, areaName))
    },
  }
}

beforeEach(() => {
  vi.resetModules()
  document.documentElement.removeAttribute('data-m115-pref-bridge')
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('data-m115-pref-bridge')
})

describe('preferences 扩展存储迁移与同步', () => {
  it('首次启动把旧 localStorage 偏好迁到 chrome.storage.local 的 v1 键', async () => {
    const volumeRaw = JSON.stringify({ volume: 0.4, muted: true })
    const settingsRaw = JSON.stringify({ gridCardSize: 'large' })
    const local = stubLocalStorage({
      '115m-volume-preference': volumeRaw,
      'm115:modern:settings': settingsRaw,
    })
    const chrome = stubChromeStorage()
    const prefs = await import('./preferences')

    await prefs.hydratePreferences()

    expect(chrome.data[`${PREFIX}115m-volume-preference`]).toBe(volumeRaw)
    expect(chrome.data[`${PREFIX}m115:modern:settings`]).toBe(settingsRaw)
    expect(local.map.get('115m-volume-preference')).toBe(volumeRaw)
    expect(chrome.local.get).toHaveBeenCalled()
  })

  it('扩展存储已有值时以它为准，不回写旧缓存', async () => {
    const local = stubLocalStorage({ '115m-playback-mode': 'sequence' })
    const chrome = stubChromeStorage({ [`${PREFIX}115m-playback-mode`]: 'loop-all' })
    const prefs = await import('./preferences')

    await prefs.hydratePreferences()

    expect(local.map.get('115m-playback-mode')).toBe('loop-all')
    expect(chrome.local.set).not.toHaveBeenCalled()
  })

  it('清掉 115 站点数据（localStorage 为空）后可从扩展存储恢复配置', async () => {
    const local = stubLocalStorage()
    const chrome = stubChromeStorage({
      [`${PREFIX}115m-playlist-view-mode`]: 'compact',
      [`${PREFIX}115m-volume-preference`]: JSON.stringify({ volume: 0.25, muted: false }),
    })
    const prefs = await import('./preferences')

    await prefs.hydratePreferences()

    expect(local.map.get('115m-playlist-view-mode')).toBe('compact')
    expect(local.map.get('115m-volume-preference')).toBe(JSON.stringify({ volume: 0.25, muted: false }))
    expect(chrome.local.set).not.toHaveBeenCalled()
  })

  it('兼容旧版 settings-store 写在顶层键的对象备份并升级为 v1 字符串键', async () => {
    const settings = { gridCardSize: 'large', sidebarOrder: ['wangpan', 'star'] }
    const local = stubLocalStorage()
    const chrome = stubChromeStorage({ 'm115:modern:settings': settings })
    const prefs = await import('./preferences')

    await prefs.hydratePreferences()

    const serialized = JSON.stringify(settings)
    expect(chrome.data[`${PREFIX}m115:modern:settings`]).toBe(serialized)
    expect(local.map.get('m115:modern:settings')).toBe(serialized)
    expect(chrome.data['m115:modern:settings']).toBeUndefined()
  })

  it('setPreferenceRaw 同时写缓存和扩展存储，并接收跨标签的 onChanged 更新', async () => {
    const local = stubLocalStorage()
    const chrome = stubChromeStorage()
    const prefs = await import('./preferences')

    await prefs.hydratePreferences()
    prefs.setPreferenceRaw('115m-playback-mode', 'loop-one')
    expect(local.map.get('115m-playback-mode')).toBe('loop-one')
    expect(chrome.data[`${PREFIX}115m-playback-mode`]).toBe('loop-one')

    const seen: Array<{ key: string | null, newValue: string | null }> = []
    const onStorage = (event: StorageEvent) => {
      seen.push({ key: event.key, newValue: event.newValue })
    }
    window.addEventListener('storage', onStorage)
    chrome.emit({
      [`${PREFIX}115m-playlist-view-mode`]: { oldValue: undefined, newValue: 'compact' },
    })
    expect(local.map.get('115m-playlist-view-mode')).toBe('compact')
    expect(seen).toContainEqual({ key: '115m-playlist-view-mode', newValue: 'compact' })

    // 非偏好键不处理
    chrome.emit({ 'some-other-storage-key': { newValue: 'x' } })
    expect(local.map.has('some-other-storage-key')).toBe(false)
    window.removeEventListener('storage', onStorage)
  })

  it('MAIN world 经 bridge 消息恢复偏好、回迁本地值并接收变更推送', async () => {
    document.documentElement.setAttribute('data-m115-pref-bridge', '1')
    const qualityRaw = JSON.stringify({ pc1: { label: '1080P', quality: 1080 } })
    const local = stubLocalStorage({ '115m-quality-preferences': qualityRaw })
    const sendMessage = vi.fn(async (message: { type?: string }) => {
      if (message.type === 'PREFERENCE_GET_ALL') {
        return { values: { '115m-playback-mode': 'loop-one' } }
      }
      return { ok: true }
    })
    vi.stubGlobal('chrome', { runtime: { sendMessage } })
    const prefs = await import('./preferences')

    await prefs.hydratePreferences()

    expect(sendMessage).toHaveBeenCalledWith({ type: 'PREFERENCE_GET_ALL' })
    expect(local.map.get('115m-playback-mode')).toBe('loop-one')
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'PREFERENCE_SET',
      data: { key: '115m-quality-preferences', value: qualityRaw },
    })

    prefs.setPreferenceRaw('115m-playlist-view-mode', 'compact')
    expect(sendMessage).toHaveBeenLastCalledWith({
      type: 'PREFERENCE_SET',
      data: { key: '115m-playlist-view-mode', value: 'compact' },
    })

    window.dispatchEvent(new MessageEvent('message', {
      data: { channel: '115M_PREF_CHANGED', key: '115m-playlist-view-mode', value: 'card' },
      origin: window.location.origin,
    }))
    expect(local.map.get('115m-playlist-view-mode')).toBe('card')
  })

  it('handlePreferenceRequest 只接受白名单键和字符串值', async () => {
    const chrome = stubChromeStorage()
    const prefs = await import('./preferences')

    await expect(prefs.handlePreferenceRequest({
      type: 'PREFERENCE_SET',
      data: { key: 'evil-key', value: 'x' },
    })).resolves.toEqual({ ok: false })
    await expect(prefs.handlePreferenceRequest({
      type: 'PREFERENCE_SET',
      data: { key: '115m-playback-mode', value: 'loop-all' },
    })).resolves.toEqual({ ok: true })
    expect(chrome.data[`${PREFIX}115m-playback-mode`]).toBe('loop-all')

    await expect(prefs.handlePreferenceRequest({ type: 'FETCH_M3U8' })).resolves.toBeUndefined()
  })
})
