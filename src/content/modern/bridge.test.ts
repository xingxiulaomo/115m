// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installModernBridge } from './bridge'

describe('installModernBridge 安全边界', () => {
  let dispose: (() => void) | null = null
  let sendMessage: ReturnType<typeof vi.fn>
  let postMessageSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    sendMessage = vi.fn(async () => ({ ok: true }))
    ;(globalThis as unknown as { chrome: unknown }).chrome = { runtime: { sendMessage } }
    postMessageSpy = vi.spyOn(window, 'postMessage')
    dispose = installModernBridge()
  })

  afterEach(() => {
    dispose?.()
    dispose = null
    postMessageSpy.mockRestore()
    delete (globalThis as unknown as { chrome?: unknown }).chrome
  })

  it('同窗同源请求会转发给后台，并以当前 origin 回传结果', async () => {
    window.dispatchEvent(new MessageEvent('message', {
      data: { channel: '115M_BRIDGE_REQ', id: 1, payload: { type: 'PING' } },
      origin: window.location.origin,
      source: window,
    }))

    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith({ type: 'PING' })
      expect(postMessageSpy).toHaveBeenCalledWith(
        { channel: '115M_BRIDGE_RESP', id: 1, result: { ok: true } },
        window.location.origin,
      )
    })
  })

  it('拒绝跨源消息（如第三方 iframe 或 sandbox null origin）', async () => {
    window.dispatchEvent(new MessageEvent('message', {
      data: { channel: '115M_BRIDGE_REQ', id: 2, payload: { type: 'PING' } },
      origin: 'https://evil.example',
      source: window,
    }))
    window.dispatchEvent(new MessageEvent('message', {
      data: { channel: '115M_BRIDGE_REQ', id: 3, payload: { type: 'PING' } },
      origin: 'null',
      source: window,
    }))

    await Promise.resolve()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('拒绝非当前 window 发来的消息（例如子 iframe 伪造）', async () => {
    const fakeFrameWindow = {} as Window
    window.dispatchEvent(new MessageEvent('message', {
      data: { channel: '115M_BRIDGE_REQ', id: 4, payload: { type: 'PING' } },
      origin: window.location.origin,
      source: fakeFrameWindow,
    }))

    await Promise.resolve()
    expect(sendMessage).not.toHaveBeenCalled()
  })
})

describe('modern bridge 偏好本地通道', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    delete (globalThis as unknown as { chrome?: unknown }).chrome
    document.documentElement.removeAttribute('data-m115-pref-bridge')
  })

  it('偏好读写本地处理不转发后台，并转发扩展存储变更', async () => {
    const data: Record<string, unknown> = {
      'm115:pref:v1:115m-playback-mode': 'loop-one',
    }
    const listeners = new Set<(changes: Record<string, { newValue?: unknown }>, areaName?: string) => void>()
    const sendMessage = vi.fn(async () => ({ from: 'background' }))
    const local = {
      get: vi.fn(async (keys: string[]) => {
        const out: Record<string, unknown> = {}
        for (const key of keys) {
          if (Object.prototype.hasOwnProperty.call(data, key)) out[key] = data[key]
        }
        return out
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) data[key] = value
      }),
    }
    ;(globalThis as unknown as { chrome: unknown }).chrome = {
      runtime: { sendMessage },
      storage: {
        local,
        onChanged: {
          addListener: (listener: (changes: Record<string, { newValue?: unknown }>, areaName?: string) => void) => {
            listeners.add(listener)
          },
          removeListener: (listener: (changes: Record<string, { newValue?: unknown }>, areaName?: string) => void) => {
            listeners.delete(listener)
          },
        },
      },
    }

    const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {})
    const stop = installModernBridge()
    const origin = window.location.origin
    expect(document.documentElement.hasAttribute('data-m115-pref-bridge')).toBe(true)

    window.dispatchEvent(new MessageEvent('message', {
      data: { channel: '115M_BRIDGE_REQ', id: 1, payload: { type: 'PREFERENCE_GET_ALL' } },
      origin,
      source: window,
    }))
    await vi.waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith({
        channel: '115M_BRIDGE_RESP',
        id: 1,
        result: { values: { '115m-playback-mode': 'loop-one' } },
      }, origin)
    })
    expect(sendMessage).not.toHaveBeenCalled()

    window.dispatchEvent(new MessageEvent('message', {
      data: {
        channel: '115M_BRIDGE_REQ',
        id: 2,
        payload: { type: 'PREFERENCE_SET', data: { key: '115m-quality-preferences', value: '{}' } },
      },
      origin,
      source: window,
    }))
    await vi.waitFor(() => {
      expect(data['m115:pref:v1:115m-quality-preferences']).toBe('{}')
    })
    expect(sendMessage).not.toHaveBeenCalled()

    listeners.forEach(listener => listener({
      'm115:pref:v1:115m-playlist-view-mode': { newValue: 'compact' },
    }, 'local'))
    expect(postSpy).toHaveBeenCalledWith({
      channel: '115M_PREF_CHANGED',
      key: '115m-playlist-view-mode',
      value: 'compact',
    }, origin)

    stop()
    expect(document.documentElement.hasAttribute('data-m115-pref-bridge')).toBe(false)
  })
})
