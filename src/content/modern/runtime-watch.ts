/**
 * 新版页面的扩展连接看护（ISOLATED world）
 *
 * 需求：扩展重载后，**还开着的旧页面**必须立刻提示「扩展已更新，点击刷新页面」，
 * 与旧版体验一致（旧版靠 `content/legacy/core/runtime.ts` 里的 Port 保活实现）。
 *
 * 为什么新版要单独写一份：新版列表页发送消息是裸 `chrome.runtime.sendMessage`，
 * 扩展上下文失效时只会静默抛错，用户看不到任何提示；新版播放器外壳每 20s 才探活一次，
 * 列表页则完全不探活。这里复刻旧版机制（Port 保活 + 失效提示），但代码独立实现，
 * 不与旧版互相 import，将来任一端下线都不影响另一端。
 *
 * 失效判定的坑（实测踩过，别改回去）：
 *   - `sendMessage` 在失效上下文里返回的 Promise **永远不 settle**，不能用来探活；
 *   - 失效后 `runtime.connect` 也**未必抛错**，可能给一个既不断开也不回包的死 Port。
 * 所以判定分三层，全部只依赖 Port 本身：
 *   1. onDisconnect 的 `lastError` 命中「context invalidated」→ 直接提示；
 *   2. 当场重连，`connect` 同步抛同一个错 → 直接提示；
 *   3. 连上后立刻 `ping`，要求 `pong`（background 的 keep-alive 监听会回），
 *      `PONG_TIMEOUT_MS` 内没有回包 → 认定扩展已经不是原来那个，提示刷新。
 */

import { isContextInvalidated, showContextInvalidatedTip } from '../../shared/runtime-utils'

/** 与 background 的 onConnect 约定同名，复用同一套保活通道 */
const KEEP_ALIVE_PORT_NAME = 'keep-alive'
/** 20s 一次轻量 ping，小于 MV3 SW 的 30s 空闲阈值 */
const PING_INTERVAL_MS = 20_000
/** 非「上下文失效」的断线（SW 被回收等）只做静默重连 */
const RECONNECT_DELAY_MS = 1_000
/** ping 之后等 pong 的上限，超时即认定上下文已失效 */
const PONG_TIMEOUT_MS = 3_000

let contextInvalidated = false
let port: chrome.runtime.Port | null = null
let pingTimer: number | null = null
let pongTimer: number | null = null
let reconnectTimer: number | null = null
let watching = false

function getRuntime(): typeof chrome.runtime | null {
  try {
    if (typeof chrome === 'undefined' || !chrome?.runtime) return null
    return chrome.runtime
  }
  catch {
    // 扩展被卸载后，连 `chrome.runtime` 的属性访问都可能抛错
    return null
  }
}

function clearTimer(timer: number | null): null {
  if (timer !== null && typeof window !== 'undefined') window.clearTimeout(timer)
  return null
}

function clearPingTimer(): void {
  if (pingTimer !== null && typeof window !== 'undefined') window.clearInterval(pingTimer)
  pingTimer = null
}

function clearPongTimer(): void {
  pongTimer = clearTimer(pongTimer)
}

function clearReconnectTimer(): void {
  reconnectTimer = clearTimer(reconnectTimer)
}

function readLastError(): unknown {
  try {
    const runtime = getRuntime()
    return runtime?.lastError ?? null
  }
  catch {
    return null
  }
}

function markInvalidated(): void {
  if (contextInvalidated) return
  contextInvalidated = true
  clearPingTimer()
  clearPongTimer()
  clearReconnectTimer()
  showContextInvalidatedTip()
}

function scheduleReconnect(): void {
  if (contextInvalidated) return
  if (typeof window === 'undefined') return
  // 页面在后台时不重连，避免隐藏标签页无意义占用 SW
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  if (reconnectTimer !== null) return
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null
    connect()
  }, RECONNECT_DELAY_MS)
}

/** 发一次 ping 并要求在超时前收到 pong */
function pingAndExpectPong(): void {
  if (!port || contextInvalidated) return
  if (typeof window === 'undefined') return
  try {
    port.postMessage('ping')
  }
  catch (error) {
    if (isContextInvalidated(error)) {
      markInvalidated()
      return
    }
    disconnectPort()
    scheduleReconnect()
    return
  }

  clearPongTimer()
  pongTimer = window.setTimeout(() => {
    pongTimer = null
    // 扩展已不在：活下去的 SW 必定立刻回 pong
    markInvalidated()
  }, PONG_TIMEOUT_MS)
}

function handleDisconnect(): void {
  port = null
  clearPingTimer()
  clearPongTimer()

  // 1) 快路径：lastError 自己说明是上下文失效
  if (isContextInvalidated(readLastError())) {
    markInvalidated()
    return
  }

  // 页面切到后台时不重连保活，等切回可见再连，允许 MV3 SW 空闲休眠
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return
  }

  // 2) 当场重连：扩展没了的话 connect 会同步抛错（已内部提示）；建不起来则延迟重试
  if (connect() === 'failed') scheduleReconnect()
}

/** 'ok' = 接上并已发 ping；'invalid' = 上下文已失效（提示已弹）；'failed' = 暂时建不起来 */
function connect(): 'ok' | 'invalid' | 'failed' {
  if (contextInvalidated) return 'invalid'
  if (port) return 'ok'

  const runtime = getRuntime()
  if (!runtime?.connect) {
    markInvalidated()
    return 'invalid'
  }

  try {
    const next = runtime.connect({ name: KEEP_ALIVE_PORT_NAME })
    port = next

    next.onMessage?.addListener?.(() => clearPongTimer())
    next.onDisconnect?.addListener?.(handleDisconnect)

    clearPingTimer()
    if (typeof window !== 'undefined') {
      pingTimer = window.setInterval(pingAndExpectPong, PING_INTERVAL_MS)
    }
    // 连上立刻验一次：死上下文里这个 ping 拿不到 pong
    pingAndExpectPong()
    return 'ok'
  }
  catch (error) {
    port = null
    if (isContextInvalidated(error)) {
      markInvalidated()
      return 'invalid'
    }
    return 'failed'
  }
}

function disconnectPort(): void {
  clearPingTimer()
  clearPongTimer()
  const activePort = port
  port = null
  if (!activePort) return
  try {
    activePort.disconnect()
  }
  catch {
    // ignore
  }
}

function handleVisibilityChange(): void {
  if (contextInvalidated) return
  if (typeof document === 'undefined') return
  if (document.visibilityState === 'hidden') {
    clearReconnectTimer()
    disconnectPort()
    return
  }
  if (document.visibilityState === 'visible' && !port) connect()
}

/**
 * bfcache（往返缓存）处理：页面进入 back/forward cache 时 Chrome 会强制掐断扩展 Port
 * 并留下「Unchecked runtime.lastError: ... moved into back/forward cache」警告；
 * 恢复时 visibilitychange 不触发，死 Port 会让 ping 超时被误判为「扩展已更新」。
 * 所以进缓存前主动断开（避免 lastError），恢复时重建。
 */
function handlePageHide(): void {
  if (contextInvalidated) return
  disconnectPort()
}

function handlePageShow(): void {
  if (contextInvalidated) return
  if (!port) connect()
}

/**
 * 开始看护扩展连接。返回停止函数（SPA 宿主卸载时调用）。
 * 重复调用无副作用：只维护一条长连接。
 */
export function startModernRuntimeWatch(): () => void {
  if (watching) return stopModernRuntimeWatch
  // 只在顶层文档建连接，避免嵌套 iframe 里一堆重复 Port
  if (typeof window !== 'undefined' && window.top && window.top !== window) {
    return () => {}
  }

  watching = true
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
    connect()
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('pagehide', handlePageHide)
    window.addEventListener('pageshow', handlePageShow)
  }

  return stopModernRuntimeWatch
}

export function stopModernRuntimeWatch(): void {
  if (!watching) return
  watching = false
  clearReconnectTimer()
  disconnectPort()
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    window.removeEventListener('pagehide', handlePageHide)
    window.removeEventListener('pageshow', handlePageShow)
  }
}
