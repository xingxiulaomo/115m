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
