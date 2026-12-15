// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DURATION_CACHE_STORAGE_KEY,
  flushDurationCache,
  peekCachedDuration,
  rememberDurationMeta,
  resetDurationCache,
  restoreDurationCache,
} from './duration-cache'
import type { FidItemMeta } from '../list-fid-map'

class MemoryStorage implements Storage {
  private readonly data = new Map<string, string>()
  get length(): number { return this.data.size }
  clear(): void { this.data.clear() }
  getItem(key: string): string | null { return this.data.get(key) ?? null }
  key(index: number): string | null { return [...this.data.keys()][index] ?? null }
  removeItem(key: string): void { this.data.delete(key) }
  setItem(key: string, value: string): void { this.data.set(key, value) }
}

function installLocalStorage(store = new MemoryStorage()): MemoryStorage {
  for (const target of [globalThis, window]) {
    Object.defineProperty(target, 'localStorage', {
      value: store,
      configurable: true,
      writable: true,
    })
  }
  return store
}

function makeMeta(entries: Array<[string, number]>): Map<string, FidItemMeta> {
  return new Map(entries.map(([fid, duration]) => [fid, { duration }]))
}

let store: MemoryStorage

beforeEach(() => {
  store = installLocalStorage()
  resetDurationCache()
})

afterEach(() => {
  resetDurationCache()
})

describe('视频时长持久缓存', () => {
  it('记住目录元数据后可同步读取，非法时长不入表', () => {
    rememberDurationMeta(makeMeta([['v1', 504], ['bad', 0]]))
    expect(peekCachedDuration('v1')).toBe(504)
    expect(peekCachedDuration('bad')).toBe(0)
    expect(peekCachedDuration('unknown')).toBe(0)
  })

  it('立即落盘到 localStorage，模拟刷新后可恢复', () => {
    rememberDurationMeta(makeMeta([['v1', 504], ['v2', 65]]))
    flushDurationCache()

    expect(JSON.parse(store.getItem(DURATION_CACHE_STORAGE_KEY)!)).toEqual([
      ['v1', 504],
      ['v2', 65],
    ])

    // 模拟刷新页面：内存清空，从存储恢复
    restoreDurationCache()
    expect(peekCachedDuration('v1')).toBe(504)
    expect(peekCachedDuration('v2')).toBe(65)
  })

  it('多标签页写盘先读现状做并集，不抹掉别的标签刚写入的时长', () => {
    store.setItem(DURATION_CACHE_STORAGE_KEY, JSON.stringify([['other', 99]]))
    rememberDurationMeta(makeMeta([['v1', 504]]))
    flushDurationCache()

    restoreDurationCache()
    expect(peekCachedDuration('other')).toBe(99)
    expect(peekCachedDuration('v1')).toBe(504)
  })

  it('合并写盘去抖 400ms，窗口内多次 remember 只落一次', () => {
    vi.useFakeTimers()
    try {
      rememberDurationMeta(makeMeta([['v1', 504]]))
      rememberDurationMeta(makeMeta([['v2', 65]]))
      expect(store.getItem(DURATION_CACHE_STORAGE_KEY)).toBeNull()

      vi.advanceTimersByTime(400)
      expect(JSON.parse(store.getItem(DURATION_CACHE_STORAGE_KEY)!)).toEqual([
        ['v1', 504],
        ['v2', 65],
      ])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('坏数据 / 过期版本静默丢弃', () => {
    store.setItem(DURATION_CACHE_STORAGE_KEY, '{bad json')
    restoreDurationCache()
    expect(peekCachedDuration('v1')).toBe(0)

    store.setItem(DURATION_CACHE_STORAGE_KEY, JSON.stringify([['ok', 10], ['bad', -1], [123, 5]]))
    restoreDurationCache()
    expect(peekCachedDuration('ok')).toBe(10)
    expect(peekCachedDuration('bad')).toBe(0)
  })
})
