// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../runtime/bridge-client', () => ({
  callExtensionBridge: vi.fn(),
}))

import { callExtensionBridge } from '../runtime/bridge-client'
import { loadHistory, saveHistory } from './history'

describe('player/adapters/history 直连快路径与双上下文降级', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete (globalThis as { chrome?: unknown }).chrome
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    delete (globalThis as { chrome?: unknown }).chrome
  })

  it('loadHistory 直连 webapi 成功返回断点，不经过 bridge', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      state: true,
      data: { time: 188, watch_end: 0 },
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const res = await loadHistory('pc1')

    expect(res).toEqual({ currentTime: 188, watchEnd: false })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toContain('pick_code=pc1')
    expect(callExtensionBridge).not.toHaveBeenCalled()
  })

  it('loadHistory 直连识别 watch_end 与空数组无记录', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ state: true, data: { time: 0, watch_end: '1' } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ state: true, data: [] }), { status: 200 })))

    await expect(loadHistory('pc1')).resolves.toEqual({ currentTime: 0, watchEnd: true })
    await expect(loadHistory('pc2')).resolves.toBeNull()
    expect(callExtensionBridge).not.toHaveBeenCalled()
  })

  it('loadHistory / saveHistory 直连失败时：MAIN world 降级 bridge，ISOLATED world 直走 chrome.runtime.sendMessage', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network error')))
    vi.mocked(callExtensionBridge).mockResolvedValueOnce({ currentTime: 42, watchEnd: false })

    // 1. MAIN world（无 chrome.runtime.sendMessage）→ callExtensionBridge
    await expect(loadHistory('pc1')).resolves.toEqual({ currentTime: 42, watchEnd: false })
    expect(callExtensionBridge).toHaveBeenCalledWith({
      type: 'GET_NATIVE_HISTORY',
      data: { pickCode: 'pc1', shareId: '0' },
    })

    // 2. ISOLATED world（有 chrome.runtime.sendMessage）→ 不走 bridge，不挂死 15s
    const sendMessage = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('chrome', { runtime: { sendMessage } })
    const ok = await saveHistory({ pickCode: 'pc1', currentTime: 50, duration: 100, watchEnd: false })
    expect(ok).toBe(true)
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(callExtensionBridge).toHaveBeenCalledTimes(1)
  })
})
