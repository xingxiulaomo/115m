// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('content/modern/runtime-watch 扩展重载看护', () => {
  let connectMock: ReturnType<typeof vi.fn>
  let ports: Array<{ disconnectListeners: Array<() => void>, messageListeners: Array<(...args: unknown[]) => void> }>
  let postMessageMock: ReturnType<typeof vi.fn>
  let disconnectMock: ReturnType<typeof vi.fn>
  let lastError: unknown

  let activeStop: (() => void) | null = null

  const last = () => ports[ports.length - 1]

  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    activeStop = null
    ports = []
    postMessageMock = vi.fn()
    disconnectMock = vi.fn()
    lastError = null

    connectMock = vi.fn().mockImplementation(() => {
      const entry = { disconnectListeners: [] as Array<() => void>, messageListeners: [] as Array<(...args: unknown[]) => void> }
      ports.push(entry)
      return {
        name: 'keep-alive',
        postMessage: postMessageMock,
        disconnect: disconnectMock,
        onMessage: { addListener: (cb: (...args: unknown[]) => void) => entry.messageListeners.push(cb) },
        onDisconnect: { addListener: (cb: () => void) => entry.disconnectListeners.push(cb) },
      }
    })

    vi.stubGlobal('chrome', {
      runtime: {
        id: 'test-id',
        connect: connectMock,
        get lastError() {
          return lastError
        },
      },
    })

    document.body.innerHTML = ''
  })

  afterEach(() => {
    activeStop?.()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('启动后建 keep-alive 长连接、立刻 ping，收到 pong 不提示', async () => {
    const { startModernRuntimeWatch } = await import('./runtime-watch')

    const stop = startModernRuntimeWatch()
    expect(connectMock).toHaveBeenCalledWith({ name: 'keep-alive' })
    expect(postMessageMock).toHaveBeenCalledWith('ping')

    last().messageListeners.forEach(cb => cb('pong', {}))
    await vi.advanceTimersByTimeAsync(5_000)

    expect(document.getElementById('ext-invalidated-tip')).toBeNull()
    stop()
    expect(disconnectMock).toHaveBeenCalled()
  })

  it('扩展重载：断线 → 重连 → 再无 pong → 超时后提示刷新（真实路径）', async () => {
    const { startModernRuntimeWatch } = await import('./runtime-watch')

    startModernRuntimeWatch()
    last().messageListeners.forEach(cb => cb('pong', {}))

    // 扩展被 reload：老 Port 断开，lastError 在部分版本里为空
    last().disconnectListeners.forEach(cb => cb())
    expect(document.getElementById('ext-invalidated-tip')).toBeNull()

    // 新 Port 能建起来，但死上下文不会回 pong
    await vi.advanceTimersByTimeAsync(3_000)

    const tip = document.getElementById('ext-invalidated-tip')
    expect(tip).not.toBeNull()
    expect(tip?.textContent).toContain('刷新')
  })

  it('lastError 报告上下文失效时立刻提示，不等超时', async () => {
    const { startModernRuntimeWatch } = await import('./runtime-watch')

    startModernRuntimeWatch()
    lastError = new Error('Extension context invalidated.')
    last().disconnectListeners.forEach(cb => cb())

    expect(document.getElementById('ext-invalidated-tip')).not.toBeNull()
  })

  it('重连时 connect 同步抛上下文失效，也立刻提示', async () => {
    const { startModernRuntimeWatch } = await import('./runtime-watch')

    startModernRuntimeWatch()
    connectMock.mockImplementationOnce(() => {
      throw new Error('Extension context invalidated.')
    })
    last().disconnectListeners.forEach(cb => cb())

    expect(document.getElementById('ext-invalidated-tip')).not.toBeNull()
  })

  it('普通断线（SW 被回收）重连后收到 pong，不提示', async () => {
    const { startModernRuntimeWatch } = await import('./runtime-watch')

    activeStop = startModernRuntimeWatch()
    const before = connectMock.mock.calls.length

    last().disconnectListeners.forEach(cb => cb())
    expect(connectMock.mock.calls.length).toBe(before + 1)

    last().messageListeners.forEach(cb => cb('pong', {}))
    await vi.advanceTimersByTimeAsync(5_000)

    expect(document.getElementById('ext-invalidated-tip')).toBeNull()
  })

  it('重复启动只维持一条长连接', async () => {
    const { startModernRuntimeWatch } = await import('./runtime-watch')

    activeStop = startModernRuntimeWatch()
    startModernRuntimeWatch()
    expect(connectMock).toHaveBeenCalledTimes(1)
  })

  it('iframe 内不建立连接', async () => {
    const originalTop = window.top
    Object.defineProperty(window, 'top', { value: {}, configurable: true })
    try {
      vi.resetModules()
      const { startModernRuntimeWatch } = await import('./runtime-watch')
      startModernRuntimeWatch()
      expect(connectMock).not.toHaveBeenCalled()
    }
    finally {
      Object.defineProperty(window, 'top', { value: originalTop, configurable: true })
    }
  })

  it('页面切入后台时释放 Port 停止保活 ping，回到前台时自动重连并恢复 ping', async () => {
    let visState: DocumentVisibilityState = 'visible'
    Object.defineProperty(document, 'visibilityState', {
      get: () => visState,
      configurable: true,
    })

    try {
      const { startModernRuntimeWatch, stopModernRuntimeWatch } = await import('./runtime-watch')
      activeStop = startModernRuntimeWatch()
      expect(connectMock).toHaveBeenCalledTimes(1)
      last().messageListeners.forEach(cb => cb('pong', {}))

      // 切到后台 → 主动断开，不再 20s ping
      visState = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
      expect(disconnectMock).toHaveBeenCalledTimes(1)
      const pingsBeforeHide = postMessageMock.mock.calls.length
      await vi.advanceTimersByTimeAsync(25_000)
      expect(postMessageMock.mock.calls.length).toBe(pingsBeforeHide)

      // 切回前台 → 自动重连并立刻 ping
      visState = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
      expect(connectMock).toHaveBeenCalledTimes(2)
      expect(postMessageMock.mock.calls.length).toBe(pingsBeforeHide + 1)
      last().messageListeners.forEach(cb => cb('pong', {}))
      stopModernRuntimeWatch()
    }
    finally {
      delete (document as { visibilityState?: unknown }).visibilityState
    }
  })
})
