import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isCompletedPlayback,
  loadLocalProgress,
  loadQualityPreference,
  loadVolumePreference,
  markLocalSynced,
  saveLocalProgress,
  saveQualityPreference,
  saveVolumePreference,
} from './history'

describe('isCompletedPlayback 完成判定', () => {
  it('短视频（42s）看到 64% 不算看完（旧 15s 固定容差会误判）', () => {
    expect(isCompletedPlayback(27, 42)).toBe(false)
  })

  it('短视频看到片尾（剩余 0.5s）算看完', () => {
    expect(isCompletedPlayback(41.5, 42)).toBe(true)
  })

  it('长视频（2h）剩余 10s 算看完', () => {
    expect(isCompletedPlayback(7190, 7200)).toBe(true)
  })

  it('长视频看到一半不算看完', () => {
    expect(isCompletedPlayback(3600, 7200)).toBe(false)
  })

  it('进度比例达到 98% 算看完', () => {
    expect(isCompletedPlayback(980, 1000)).toBe(true)
  })

  it('时长非法时一律不算看完', () => {
    expect(isCompletedPlayback(10, 0)).toBe(false)
    expect(isCompletedPlayback(10, Number.NaN)).toBe(false)
  })
})

describe('history volume preferences', () => {
  const store = new Map<string, string>()

  beforeEach(() => {
    store.clear()
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, val: string) => store.set(key, val)),
      removeItem: vi.fn((key: string) => store.delete(key)),
      clear: vi.fn(() => store.clear()),
    })
  })

  it('空存储时返回默认音量配置（0.6，未静音）', () => {
    const pref = loadVolumePreference()
    expect(pref).toEqual({ volume: 0.6, muted: false })
  })

  it('能正确保存和读取静音状态与音量', () => {
    saveVolumePreference({ volume: 0.45, muted: true })
    expect(loadVolumePreference()).toEqual({ volume: 0.45, muted: true })

    saveVolumePreference({ volume: 0.8, muted: false })
    expect(loadVolumePreference()).toEqual({ volume: 0.8, muted: false })
  })

  it('对越界音量进行安全裁剪 (0~1)', () => {
    saveVolumePreference({ volume: 1.5, muted: false })
    expect(loadVolumePreference().volume).toBe(1)

    saveVolumePreference({ volume: -0.2, muted: true })
    expect(loadVolumePreference().volume).toBe(0)
    expect(loadVolumePreference().muted).toBe(true)
  })

  it('存储损坏或类型非法时安全回退默认值', () => {
    localStorage.setItem('115m-volume-preference', 'invalid json string')
    expect(loadVolumePreference()).toEqual({ volume: 0.6, muted: false })

    localStorage.setItem('115m-volume-preference', JSON.stringify({ volume: 'invalid', muted: 'yes' }))
    expect(loadVolumePreference()).toEqual({ volume: 0.6, muted: false })
  })

  it('saveQualityPreference 遵循 500 条 LRU 上限，淘汰最旧未访问项', async () => {
    for (let i = 0; i < 500; i++) {
      saveQualityPreference(`pc-${i}`, '115原画', 9999)
    }
    // 访问刷新 pc-0 使其移到最新
    saveQualityPreference('pc-0', '1080P', 1080)
    // 再写 2 条触发淘汰，最旧的 pc-1 与 pc-2 应被清理，pc-0 保留
    saveQualityPreference('pc-500', '115原画', 9999)
    saveQualityPreference('pc-501', '115原画', 9999)

    const raw = JSON.parse(localStorage.getItem('115m-quality-preferences') || '{}')
    expect(Object.keys(raw)).toHaveLength(500)
    expect(await loadQualityPreference('pc-0')).toEqual({ label: '1080P', quality: 1080 })
    expect(await loadQualityPreference('pc-1')).toBeNull()
    expect(await loadQualityPreference('pc-2')).toBeNull()
    expect(await loadQualityPreference('pc-501')).toEqual({ label: '115原画', quality: 9999 })
  })

  it('saveLocalProgress 遵循 500 条上限淘汰，且优先保留未同步断点', () => {
    // 写入 1 条未同步断点与 499 条已同步断点
    saveLocalProgress('unsynced-1', 120)
    for (let i = 0; i < 499; i++) {
      saveLocalProgress(`synced-${i}`, 60)
      markLocalSynced(`synced-${i}`)
    }
    // 再写入 2 条触发淘汰：应先淘汰最早的已同步项 synced-0 / synced-1，保留 unsynced-1
    saveLocalProgress('synced-499', 80)
    saveLocalProgress('synced-500', 90)

    const raw = JSON.parse(localStorage.getItem('115m-local-play-progress') || '{}')
    expect(Object.keys(raw)).toHaveLength(500)
    expect(loadLocalProgress('unsynced-1')?.currentTime).toBe(120)
    expect(loadLocalProgress('synced-0')).toBeNull()
    expect(loadLocalProgress('synced-1')).toBeNull()
    expect(loadLocalProgress('synced-500')?.currentTime).toBe(90)
  })
})
