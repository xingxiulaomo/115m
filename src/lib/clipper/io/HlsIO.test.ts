// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HlsIO, parseMediaPlaylist } from './HlsIO'

function rangeResponse(bytes: number) {
  return new Response(new ArrayBuffer(bytes), {
    status: 206,
    headers: { 'content-length': String(bytes) },
  })
}

describe('HlsIO 分片块字节缓存', () => {
  let fetchSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchSpy = vi.fn(async () => rangeResponse(376))
    vi.stubGlobal('fetch', fetchSpy)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('同分片同区间第二次读取命中缓存，不再发网络请求', async () => {
    const io = new HlsIO()
    const a = await io.fetchBufferRange('https://cdn/seg0.ts', 0, 384255)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const b = await io.fetchBufferRange('https://cdn/seg0.ts', 0, 384255)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(b.status).toBe(206)
    expect((await b.arrayBuffer()).byteLength).toBe(376)
    // 两次返回的 body 相互独立（第一份 body 已被读过不受影响）
    expect((await a.arrayBuffer()).byteLength).toBe(376)
  })

  it('不同区间不误命中', async () => {
    const io = new HlsIO()
    await io.fetchBufferRange('https://cdn/seg0.ts', 0, 384255)
    await io.fetchBufferRange('https://cdn/seg0.ts', 384256, 768511)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('非 206 响应不写缓存', async () => {
    fetchSpy.mockImplementation(async () => new Response(null, { status: 416 }))
    const io = new HlsIO()
    await io.fetchBufferRange('https://cdn/seg0.ts', 0, 384255)
    await io.fetchBufferRange('https://cdn/seg0.ts', 0, 384255)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('缓存超预算时按 LRU 淘汰最旧块', async () => {
    fetchSpy.mockImplementation(async () => rangeResponse(9 * 1024 * 1024))
    const io = new HlsIO()
    // 预算 32MB：写入 4 块 × 9MB = 36MB 超预算，必须淘汰最旧的块
    for (let i = 0; i < 4; i++) {
      await io.fetchBufferRange(`https://cdn/seg${i}.ts`, 0, 9 * 1024 * 1024 - 1)
    }
    const internal = io as unknown as { blockCache: Map<string, unknown>, blockCacheBytes: number }
    expect(internal.blockCache.size).toBeLessThan(4)
    expect(internal.blockCacheBytes).toBeLessThanOrEqual(32 * 1024 * 1024)
    // 最旧的 seg0 已被淘汰
    expect([...internal.blockCache.keys()].some(k => k.includes('seg0'))).toBe(false)
  })

  it('readSegment 二分定位首段、中段、末段及越界抛错', () => {
    const io = new HlsIO()
    io.segments = [
      { url: 's0.ts', timestamp: 0, endTime: 5, duration: 5, uri: 's0.ts' } as any,
      { url: 's1.ts', timestamp: 5, endTime: 10, duration: 5, uri: 's1.ts' } as any,
      { url: 's2.ts', timestamp: 10, endTime: 16, duration: 6, uri: 's2.ts' } as any,
    ]
    expect(io.readSegment(0).url).toBe('s0.ts')
    expect(io.readSegment(7.5).url).toBe('s1.ts')
    expect(io.readSegment(16).url).toBe('s2.ts')
    expect(() => io.readSegment(-0.1)).toThrow('时间超出范围')
    expect(() => io.readSegment(16.1)).toThrow('时间超出范围')
  })

  it('同区间并发读取只发 1 次底层请求；部分取消不中断在途请求，全部取消立即中止', async () => {
    let resolveFetch!: (res: Response) => void
    let capturedSignal: AbortSignal | undefined
    fetchSpy.mockImplementation((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal as AbortSignal
      return new Promise<Response>((resolve, reject) => {
        resolveFetch = resolve
        capturedSignal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    })

    const io = new HlsIO()
    const c1 = new AbortController()
    const c2 = new AbortController()

    const p1 = io.fetchBufferRange('https://cdn/shared.ts', 0, 1023, c1.signal)
    const p2 = io.fetchBufferRange('https://cdn/shared.ts', 0, 1023, c2.signal)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // 仅取消 p1：p2 仍存活，底层请求不中断
    const assertP1 = expect(p1).rejects.toThrow('Aborted')
    c1.abort()
    await assertP1
    expect(capturedSignal?.aborted).toBe(false)

    resolveFetch(rangeResponse(256))
    const r2 = await p2
    expect((await r2.arrayBuffer()).byteLength).toBe(256)

    // 单路请求唯一订阅者取消：立即中止底层请求
    const c3 = new AbortController()
    const p3 = io.fetchBufferRange('https://cdn/abort.ts', 0, 1023, c3.signal)
    const assertP3 = expect(p3).rejects.toThrow('Aborted')
    c3.abort()
    await assertP3
    expect(capturedSignal?.aborted).toBe(true)
  })
})

describe('parseMediaPlaylist & HlsIO.open 轻量媒体清单解析', () => {
  it('解析 CRLF、相对路径 #EXTINF 与显式/隐式 #EXT-X-BYTERANGE', () => {
    const playlist = [
      '#EXTM3U',
      '#EXT-X-VERSION:4',
      '#EXT-X-TARGETDURATION:10',
      '#EXTINF:5.5,first',
      '#EXT-X-BYTERANGE:1000@200',
      'seg/0.ts?token=a',
      '#EXTINF:4.5,',
      '#EXT-X-BYTERANGE:500',
      'seg/0.ts?token=a',
      '#EXTINF:6,last',
      'https://cdn2.example.com/1.ts',
      '#EXT-X-ENDLIST',
    ].join('\r\n')

    const parsed = parseMediaPlaylist(playlist, 'https://cdn.example.com/vod/index.m3u8')
    expect(parsed.duration).toBe(16)
    expect(parsed.segments).toEqual([
      {
        uri: 'seg/0.ts?token=a',
        url: 'https://cdn.example.com/vod/seg/0.ts?token=a',
        duration: 5.5,
        timestamp: 0,
        endTime: 5.5,
        byterange: { length: 1000, offset: 200 },
      },
      {
        uri: 'seg/0.ts?token=a',
        url: 'https://cdn.example.com/vod/seg/0.ts?token=a',
        duration: 4.5,
        timestamp: 5.5,
        endTime: 10,
        byterange: { length: 500, offset: 1200 },
      },
      {
        uri: 'https://cdn2.example.com/1.ts',
        url: 'https://cdn2.example.com/1.ts',
        duration: 6,
        timestamp: 10,
        endTime: 16,
      },
    ])
  })

  it('HlsIO.open 拉取并构建分片时间索引', async () => {
    const fetchMock = vi.fn(async () => new Response('#EXTM3U\n#EXTINF:3.0,\na.ts\n#EXTINF:7.0,\nb.ts\n', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const io = new HlsIO()
      await io.open({ url: 'https://cdn.example.com/live/master.m3u8' })
      expect(io.duration).toBe(10)
      expect(io.readSegment(2).url).toBe('https://cdn.example.com/live/a.ts')
      expect(io.readSegment(8).url).toBe('https://cdn.example.com/live/b.ts')
    }
    finally {
      vi.unstubAllGlobals()
    }
  })
})
