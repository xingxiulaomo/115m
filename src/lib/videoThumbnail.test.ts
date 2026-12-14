// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CACHE_VERSION } from './cache-schema'
import { calculateTimes, clampTime, getTimelineCovers, getVideoCovers, peekCachedCovers, selectCoverSet, sortAndDedupeCovers } from './videoThumbnail'

const clipperMocks = vi.hoisted(() => ({
  seek: vi.fn(),
  open: vi.fn().mockResolvedValue(undefined),
  destroy: vi.fn(),
}))

vi.mock('./drive115', () => ({
  drive115: {
    getM3u8: vi.fn().mockRejectedValue(new Error('m3u8 not found')),
  },
}))

vi.mock('./clipper/m3u8Clipper', () => ({
  M3U8ClipperNew: class {
    hlsIo = { readSegment: vi.fn() }
    open = clipperMocks.open
    seek = clipperMocks.seek
    destroy = clipperMocks.destroy
  },
}))

const TIMELINE_KEY = (pick: string) => `115m_timeline_${CACHE_VERSION}_${pick}`

function makeCovers(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    imgUrl: `https://example.com/thumb-${i}.png`,
    width: 160,
    height: 90,
    time: i * 10,
  }))
}

beforeEach(() => {
  ;(globalThis as any).chrome = {
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
    },
  }
})

describe('videoThumbnail 时间轴封顶', () => {
  it('从 storage 读回超过 TIMELINE_ENTRY_LIMIT(200) 的记录被均匀截断', async () => {
    const oversized = makeCovers(500)
    ;(globalThis as any).chrome.storage.local.get = async () => ({
      [TIMELINE_KEY('pick-cap')]: oversized,
    })

    const covers = await getTimelineCovers('pick-cap')
    expect(covers.length).toBeLessThanOrEqual(200)
    expect(covers.length).toBeGreaterThan(0)
    // 截断后仍按时间升序且无重复
    const times = covers.map(c => c.time)
    expect([...times].sort((a, b) => a - b)).toEqual(times)
    expect(new Set(times).size).toBe(times.length)
  })

  it('未超上限时原样返回', async () => {
    const covers = makeCovers(10)
    ;(globalThis as any).chrome.storage.local.get = async () => ({
      [TIMELINE_KEY('pick-small')]: covers,
    })

    const result = await getTimelineCovers('pick-small')
    expect(result.length).toBe(10)
  })

  it('storage 不可用时返回空数组', async () => {
    ;(globalThis as any).chrome = undefined
    const result = await getTimelineCovers('pick-no-storage')
    expect(result).toEqual([])
  })

  it('getVideoCovers 无 m3u8 源时抛出 M3u8UnavailableError', async () => {
    await expect(getVideoCovers('pick-no-m3u8', 600, 5)).rejects.toThrow(/m3u8 not found/i)
  })

  it('单图请求在未命中 default_1 时，能够跨 Scope 复用已有的 list-v3_5 缓存', async () => {
    const listV3Key = `115m_covers_${CACHE_VERSION}_list-v3_pick-fallback_5`
    const fiveCovers = makeCovers(5) // time: 0, 10, 20, 30, 40
    let savedData: any = null

    ;(globalThis as any).chrome.storage.local.get = async (key: string) => {
      if (key === listV3Key) {
        return { [listV3Key]: fiveCovers }
      }
      return {}
    }
    ;(globalThis as any).chrome.storage.local.set = async (obj: any) => {
      savedData = obj
    }

    // 请求 1 张图，预期命中 list-v3 的中间帧并返回，且写回自身的 cacheKey
    const results = await getVideoCovers('pick-fallback', 100, 1)
    expect(results.length).toBe(1)
    expect(results[0].imgUrl).toBe('https://example.com/thumb-4.png') // 接近 targetTime=50 的是 thumb-4 (time=40)
    expect(savedData).toHaveProperty(`115m_covers_${CACHE_VERSION}_default_pick-fallback_1`)
  })

  it('内存允许命中 blob: URL 封面，且持久化直接读取原始 Blob 不调用 fetch("blob:")', async () => {
    const { drive115 } = await import('./drive115')
    vi.mocked(drive115.getM3u8).mockResolvedValueOnce([{ name: '流畅', quality: 1, url: 'https://cdn/1.m3u8' }])

    const closeFrame = vi.fn()
    clipperMocks.seek.mockResolvedValue({
      videoFrame: { displayWidth: 320, displayHeight: 180, close: closeFrame },
      frameTime: 50,
      seekTime: 50,
      consumedTime: 10,
    })

    const fetchSpy = vi.fn(() => {
      throw new Error('CSP blocked blob fetch')
    })
    vi.stubGlobal('fetch', fetchSpy)
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ close: vi.fn() }))
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() {
        return { drawImage: vi.fn() }
      }
      convertToBlob() {
        return Promise.resolve(new Blob(['webp-bytes'], { type: 'image/webp' }))
      }
    })
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:https://115.com/thumb-1')
    URL.revokeObjectURL = vi.fn()

    const storageMap = new Map<string, unknown>()
    const getSpy = vi.fn(async (key: string) => (storageMap.has(key) ? { [key]: storageMap.get(key) } : {}))
    ;(globalThis as any).chrome.storage.local.get = getSpy
    ;(globalThis as any).chrome.storage.local.set = async (obj: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(obj)) storageMap.set(k, v)
    }

    try {
      const covers = await getVideoCovers('pick-blob-hit', 100, 1, { useTimelineCache: false })
      expect(covers).toHaveLength(1)
      expect(covers[0].imgUrl).toBe('blob:https://115.com/thumb-1')
      expect(closeFrame).toHaveBeenCalled()
      // 持久化未对 blob: URL 发起任何 fetch
      expect(fetchSpy).not.toHaveBeenCalled()

      const storedKey = `115m_covers_${CACHE_VERSION}_default_pick-blob-hit_1`
      const stored = storageMap.get(storedKey) as Array<{ imgUrl: string }>
      expect(stored?.[0]?.imgUrl.startsWith('data:')).toBe(true)

      // 再次通过 peekCachedCovers / getVideoCovers 读取应直接命中内存 blob: 缓存，不再读 storage
      getSpy.mockClear()
      const peeked = await peekCachedCovers('pick-blob-hit', 1)
      expect(peeked).toHaveLength(1)
      expect(peeked[0].imgUrl).toBe('blob:https://115.com/thumb-1')
      expect(getSpy).not.toHaveBeenCalled()
    }
    finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
      vi.unstubAllGlobals()
    }
  })
})

describe('videoThumbnail 纯函数', () => {
  it('clampTime 夹取到有效区间', () => {
    expect(clampTime(-5, 100)).toBe(0.2)
    expect(clampTime(50, 100)).toBe(50)
    expect(clampTime(999, 100)).toBe(99.8)
    expect(clampTime(30, 0)).toBe(30)
  })

  it('calculateTimes 均匀分布采样点', () => {
    expect(calculateTimes(100, 5)).toEqual([10, 30, 50, 70, 90])
    expect(calculateTimes(100, 1)).toEqual([50])
  })

  it('sortAndDedupeCovers 排序并按时间+图去重', () => {
    const covers = [
      { imgUrl: 'b', width: 1, height: 1, time: 30 },
      { imgUrl: 'a', width: 1, height: 1, time: 10 },
      { imgUrl: 'a', width: 1, height: 1, time: 10.2 },
      { imgUrl: 'a', width: 1, height: 1, time: 20 },
    ]
    const result = sortAndDedupeCovers(covers)
    // 相邻且时间差 <0.5 且同图 → 去重（time 10.2 的 a 被合并）
    expect(result.map(c => c.time)).toEqual([10, 20, 30])
  })

  it('selectCoverSet 选取最接近目标时间的封面', () => {
    const covers = makeCovers(10)
    const result = selectCoverSet(covers, 100, 3)
    expect(result.length).toBe(3)
    expect(result.map(c => c.time).sort((a, b) => a - b)).toEqual([20, 50, 80])
  })
})
