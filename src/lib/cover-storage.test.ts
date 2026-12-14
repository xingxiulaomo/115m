import { describe, expect, it, vi } from 'vitest'
import { CACHE_VERSION } from './cache-schema'
import {
  COVER_STORAGE_CAP_BYTES,
  COVER_TS_INDEX_KEY,
  enforceCoverStorageCap,
  noteCoverWrite,
  purgeVideoCachesFromStorage,
} from './cover-storage'

function createFakeStorage(
  initialData: Record<string, unknown>,
  options: { withGetKeys?: boolean, byteWeights?: Record<string, number> } = {},
) {
  const store = new Map<string, unknown>(Object.entries(initialData))
  const weights = options.byteWeights ?? {}

  const getSpy = vi.fn(async (keys: string | string[] | null) => {
    if (keys === null) {
      throw new Error('storage.get(null) must never be called')
    }
    if (typeof keys === 'string') {
      return store.has(keys) ? { [keys]: store.get(keys) } : {}
    }
    const out: Record<string, unknown> = {}
    for (const key of keys) {
      if (store.has(key)) out[key] = store.get(key)
    }
    return out
  })

  const setSpy = vi.fn(async (items: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(items)) {
      store.set(k, v)
    }
  })

  const removeSpy = vi.fn(async (keys: string | string[]) => {
    const list = Array.isArray(keys) ? keys : [keys]
    for (const k of list) {
      store.delete(k)
    }
  })

  const getBytesInUseSpy = vi.fn(async () => {
    let total = 0
    for (const key of store.keys()) {
      total += weights[key] ?? 0
    }
    return total
  })

  const area: Record<string, unknown> = {
    get: getSpy,
    set: setSpy,
    remove: removeSpy,
    getBytesInUse: getBytesInUseSpy,
  }

  if (options.withGetKeys) {
    area.getKeys = vi.fn(async () => Array.from(store.keys()))
  }

  return {
    area: area as unknown as chrome.storage.StorageArea,
    store,
    getSpy,
    setSpy,
    removeSpy,
  }
}

describe('cover-storage 纯存储治理', () => {
  it('支持 getKeys() 时按键名精准清理 pickCode，绝不调用 get(null)', async () => {
    const targetKey1 = `115m_covers_${CACHE_VERSION}_custom_PC123_5`
    const targetKey2 = `115m_cover_${CACHE_VERSION}_PC123_12.5`
    const keepKey = `115m_covers_${CACHE_VERSION}_list-v3_OTHER_5`

    const fake = createFakeStorage({
      [targetKey1]: ['a'],
      [targetKey2]: { imgUrl: 'data:1' },
      [keepKey]: ['b'],
      [COVER_TS_INDEX_KEY]: {
        [targetKey1]: 100,
        [targetKey2]: 200,
        [keepKey]: 300,
      },
    }, { withGetKeys: true })

    await purgeVideoCachesFromStorage('PC123', fake.area)

    expect(fake.getSpy).not.toHaveBeenCalledWith(null)
    expect(fake.store.has(targetKey1)).toBe(false)
    expect(fake.store.has(targetKey2)).toBe(false)
    expect(fake.store.has(keepKey)).toBe(true)
    expect(fake.store.get(COVER_TS_INDEX_KEY)).toEqual({ [keepKey]: 300 })
  })

  it('不支持 getKeys() 时结合索引与当前版本已知确定键清理，仍不调用 get(null)', async () => {
    const timelineKey = `115m_timeline_${CACHE_VERSION}_PC99`
    const listV3Key = `115m_covers_${CACHE_VERSION}_list-v3_PC99_5`
    const customIndexedKey = `115m_cover_${CACHE_VERSION}_PC99_8.0`
    const keepKey = `115m_timeline_${CACHE_VERSION}_KEEP`

    const fake = createFakeStorage({
      [timelineKey]: ['t'],
      [listV3Key]: ['l'],
      [customIndexedKey]: { imgUrl: 'data:2' },
      [keepKey]: ['k'],
      [COVER_TS_INDEX_KEY]: {
        [customIndexedKey]: 50,
        [keepKey]: 90,
      },
    }, { withGetKeys: false })

    await purgeVideoCachesFromStorage('PC99', fake.area)

    expect(fake.getSpy).not.toHaveBeenCalledWith(null)
    expect(fake.store.has(timelineKey)).toBe(false)
    expect(fake.store.has(listV3Key)).toBe(false)
    expect(fake.store.has(customIndexedKey)).toBe(false)
    expect(fake.store.has(keepKey)).toBe(true)
    expect(fake.store.get(COVER_TS_INDEX_KEY)).toEqual({ [keepKey]: 90 })
  })

  it('并发调用 noteCoverWrite 串行更新索引，不丢失任何键', async () => {
    const fake = createFakeStorage({})

    await Promise.all([
      noteCoverWrite(fake.area, '115m_covers_v4_default_A_5'),
      noteCoverWrite(fake.area, '115m_covers_v4_default_B_5'),
      noteCoverWrite(fake.area, '115m_covers_v4_default_C_5'),
    ])

    const index = fake.store.get(COVER_TS_INDEX_KEY) as Record<string, number>
    expect(Object.keys(index).sort()).toEqual([
      '115m_covers_v4_default_A_5',
      '115m_covers_v4_default_B_5',
      '115m_covers_v4_default_C_5',
    ])
  })

  it('enforceCoverStorageCap 超限后按时间从旧到新分批淘汰至 80% 以下且零 get(null)', async () => {
    const entries: Record<string, unknown> = {}
    const weights: Record<string, number> = {}
    const index: Record<string, number> = {}

    // 创建 25 条（超过单批 20 上限，验证分批淘汰），总计 1.25GB > 1GB
    const perKeyBytes = Math.ceil((COVER_STORAGE_CAP_BYTES * 1.25) / 25)
    for (let i = 0; i < 25; i += 1) {
      const key = `115m_covers_${CACHE_VERSION}_default_P${i}_5`
      entries[key] = ['img']
      weights[key] = perKeyBytes
      index[key] = 1000 + i
    }
    entries[COVER_TS_INDEX_KEY] = index

    const fake = createFakeStorage(entries, { withGetKeys: true, byteWeights: weights })
    await enforceCoverStorageCap(fake.area)

    expect(fake.getSpy).not.toHaveBeenCalledWith(null)
    // 第一批先删最旧的 20 条（P0..P19），剩余 5 条 = 25% 远低于 80%，随即停止，保留最新的 P20..P24
    expect(fake.store.has(`115m_covers_${CACHE_VERSION}_default_P0_5`)).toBe(false)
    expect(fake.store.has(`115m_covers_${CACHE_VERSION}_default_P19_5`)).toBe(false)
    expect(fake.store.has(`115m_covers_${CACHE_VERSION}_default_P20_5`)).toBe(true)
    expect(fake.store.has(`115m_covers_${CACHE_VERSION}_default_P24_5`)).toBe(true)
    expect(Object.keys(fake.store.get(COVER_TS_INDEX_KEY) as Record<string, number>)).toHaveLength(5)
  })
})
