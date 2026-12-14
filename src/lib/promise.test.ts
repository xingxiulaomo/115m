import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchWithTimeout } from './promise'

describe('fetchWithTimeout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('正常返回 fetch 结果', async () => {
    const response = { ok: true } as Response
    vi.stubGlobal('fetch', vi.fn(async () => response))
    const result = await fetchWithTimeout('http://x', undefined, 100)
    expect(result).toBe(response)
    expect(fetch).toHaveBeenCalledWith('http://x', expect.objectContaining({ signal: expect.anything() }))
  })

  it('超时保护覆盖 body 读取阶段（发头后挂起也能中断）', async () => {
    let abortSignal: AbortSignal | undefined
    const response = {
      ok: true,
      text: () => new Promise<string>((_resolve, reject) => {
        abortSignal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }),
    } as unknown as Response
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      abortSignal = init?.signal as AbortSignal
      return Promise.resolve(response)
    }))

    const res = await fetchWithTimeout('http://x', undefined, 100)
    const reading = res.text()
    // 先挂上 rejection 断言（同步附加 handler），再推进计时器触发 abort，
    // 避免 reject 先于断言产生而报 unhandled rejection
    const assertion = expect(reading).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(200)
    await assertion
    expect(abortSignal!.aborted).toBe(true)
  })

  it('超时后通过 AbortController 中断挂起的请求', async () => {
    const signals: AbortSignal[] = []
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      const signal = init?.signal as AbortSignal
      signals.push(signal)
      // 模拟弱网挂起：请求在 signal 触发 abort 前永不 resolve
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    }))

    const promise = fetchWithTimeout('http://x', undefined, 100)
    const assertion = expect(promise).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(200)
    await assertion

    expect(signals.length).toBe(1)
    expect(signals[0].aborted).toBe(true)
  })

  it('透传外部 AbortSignal 取消请求，并在读取 blob() 后清理定时器', async () => {
    let fetchSignal: AbortSignal | undefined
    const response = {
      ok: true,
      blob: () => Promise.resolve(new Blob(['ok'])),
    } as unknown as Response

    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      fetchSignal = init?.signal as AbortSignal
      return Promise.resolve(response)
    }))

    const res = await fetchWithTimeout('http://x', undefined, 5000)
    expect(vi.getTimerCount()).toBe(1)
    await res.blob()
    expect(vi.getTimerCount()).toBe(0)

    // 外部信号在请求中途触发 abort
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
      fetchSignal = init?.signal as AbortSignal
      return new Promise((_resolve, reject) => {
        fetchSignal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    }))

    const external = new AbortController()
    const pending = fetchWithTimeout('http://x', { signal: external.signal }, 5000)
    const assertion = expect(pending).rejects.toThrow('Aborted')
    external.abort()
    await assertion
    expect(fetchSignal!.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
