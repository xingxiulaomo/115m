// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NeighborPreloader } from './preloader'

describe('NeighborPreloader', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('已预载成功的 URL 自动去重跳过，不重复发请求', () => {
    const loads: string[] = []
    const preloader = new NeighborPreloader((url, release) => {
      loads.push(url)
      release(true)
    }, { offsets: [1, -1], staggerMs: 100 })

    const urls = ['u0', 'u1', 'u2', 'u3']
    const getUrl = (i: number) => urls[i] ?? null

    preloader.schedule(1, getUrl)
    vi.advanceTimersByTime(300)
    expect(loads).toEqual(['u2', 'u0'])
    expect(preloader.hasLoaded('u2')).toBe(true)

    // 翻到 index=2 再退回 index=1：u2/u0 已缓存，不再重复拉取
    loads.length = 0
    preloader.schedule(1, getUrl)
    vi.advanceTimersByTime(300)
    expect(loads).toEqual([])
  })

  it('在途 URL 不重复触发，加载失败不写入已载缓存允许后续重试', () => {
    const callbacks = new Map<string, (ok?: boolean) => void>()
    const loads: string[] = []
    const preloader = new NeighborPreloader((url, release) => {
      loads.push(url)
      callbacks.set(url, release)
    }, { offsets: [1], staggerMs: 0 })

    preloader.schedule(0, i => (i === 1 ? 'u1' : null))
    vi.advanceTimersByTime(10)
    expect(loads).toEqual(['u1'])
    expect(preloader.inflightCount).toBe(1)

    // 仍在途时再次调度同一 URL，跳过
    preloader.schedule(0, i => (i === 1 ? 'u1' : null))
    vi.advanceTimersByTime(10)
    expect(loads).toEqual(['u1'])

    // 模拟加载失败：释放并发额度且不记入 loadedUrls
    callbacks.get('u1')?.(false)
    expect(preloader.inflightCount).toBe(0)
    expect(preloader.hasLoaded('u1')).toBe(false)

    // 再次调度允许重试
    preloader.schedule(0, i => (i === 1 ? 'u1' : null))
    vi.advanceTimersByTime(10)
    expect(loads).toEqual(['u1', 'u1'])
  })

  it('cancel() 清空未触发定时器并使旧排期作废，LRU 超上限淘汰最久未用', () => {
    const loads: string[] = []
    const preloader = new NeighborPreloader((url, release) => {
      loads.push(url)
      release(true)
    }, { offsets: [1, 2], staggerMs: 120, maxCachedUrls: 2 })

    preloader.schedule(0, i => `u${i}`)
    preloader.cancel()
    vi.advanceTimersByTime(500)
    expect(loads).toEqual([])

    preloader.markLoaded('a')
    preloader.markLoaded('b')
    // 访问 a 刷新其热度，随后加入 c 应淘汰 b
    expect(preloader.hasLoaded('a')).toBe(true)
    preloader.markLoaded('c')
    expect(preloader.hasLoaded('a')).toBe(true)
    expect(preloader.hasLoaded('c')).toBe(true)
    expect(preloader.hasLoaded('b')).toBe(false)
  })
})
