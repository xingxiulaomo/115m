/**
 * 播放器调试基础设施：统一 debug 门控、console 日志。
 * 生产/常规使用下严禁向页面 DOM 注入任何浮层，保持 UI 纯净。
 */

const DEBUG_KEY = '115m-player-debug'

export function isPlayerDebugEnabled(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(DEBUG_KEY) === '1'
  } catch {
    return false
  }
}

/** 受门控的 console 日志（各模块复用，替代各自的 xxDebug helper） */
export function debugLog(...args: unknown[]) {
  if (isPlayerDebugEnabled()) {
    console.debug(...args)
  }
}

/**
 * 调试日志统一输出到控制台，绝不污染页面 DOM。
 * 同时清理可能残留的历史调试浮层。
 */
export function debugLogToPage(msg: string) {
  if (typeof document !== 'undefined') {
    const legacy = document.getElementById('m115-debug-log')
    if (legacy) legacy.remove()
  }
  if (!isPlayerDebugEnabled()) return
  console.debug(`[115m-debug] ${msg}`)
}
