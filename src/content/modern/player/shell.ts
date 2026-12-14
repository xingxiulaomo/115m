/**
 * 新版播放器外壳：只负责「路由」。进入 /players/video/* 就挂播放器，离开就销毁。
 *
 * 为什么常驻而不是只匹配播放器路由：115 新版是 SPA，从列表点进播放器不会重新加载文档，
 * 只在 `matches: ['/players/video/*']` 上写 content script 的话，SPA 跳转永远不会触发。
 * 因此本脚本在全站常驻，但**非播放器路由不做任何事**（不改 DOM、不发请求）。
 */

import { parseModernPlayerRoute } from './route'
import { mountModernPlayer, type ModernPlayerHandle } from './host'
import { callExtensionBridge } from '../../../player/runtime/bridge-client'
import { showContextInvalidatedTip } from '../../../shared/runtime-utils'

/** 扩展重载后桥接方会消失，请求只会静默超时；定期探活以尽快提示刷新 */
const EXTENSION_PING_INTERVAL_MS = 20_000
const EXTENSION_PING_TIMEOUT_MS = 4_000

let selfNavigatedPickCode = ''
let selfNavTimer: ReturnType<typeof setTimeout> | null = null

/**
 * 标记「这次 URL 变化是播放器自己切集写的」，外壳据此不重挂播放器。
 * 1 秒后自动作废，避免真实导航被误吞。
 */
export function markModernSelfNavigation(pickCode: string): void {
  selfNavigatedPickCode = pickCode
  if (selfNavTimer) clearTimeout(selfNavTimer)
  selfNavTimer = setTimeout(() => {
    if (selfNavigatedPickCode === pickCode) selfNavigatedPickCode = ''
  }, 1000)
}

export function startModernPlayerShell(doc: Document = document): () => void {
  const win = doc.defaultView
  if (!win) return () => {}

  let handle: ModernPlayerHandle | null = null
  let activePickCode = ''
  let stopped = false

  const unmount = () => {
    handle?.destroy()
    handle = null
    activePickCode = ''
  }

  const sync = () => {
    if (stopped || !doc.body) return

    const route = parseModernPlayerRoute(win.location.pathname, win.location.search)
    if (!route) {
      unmount()
      return
    }
    if (route.pickCode === activePickCode) return

    // 播放器自己切集：URL 已变，但播放器已经在新集上，不重挂
    if (route.pickCode === selfNavigatedPickCode) {
      selfNavigatedPickCode = ''
      activePickCode = route.pickCode
      return
    }

    unmount()
    activePickCode = route.pickCode
    const targetPickCode = route.pickCode

    void import('../../../player')
      .then(module => mountModernPlayer({
        doc,
        route,
        ignite: module.ignitePlayer,
        onSelfNavigate: markModernSelfNavigation,
      }))
      .then((mounted) => {
        // 挂载期间用户可能已经离开或换了视频
        if (stopped || activePickCode !== targetPickCode) {
          mounted.destroy()
          return
        }
        handle = mounted
      })
      .catch((error) => {
        console.error('[115m][modern] 播放器挂载失败', error)
        if (activePickCode === targetPickCode) activePickCode = ''
      })
  }

  // SPA 导航：Next 走 history.pushState / replaceState，浏览器前进后退走 popstate
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const history = win.history as any
  const originalPushState = history.pushState
  const originalReplaceState = history.replaceState

  history.pushState = function (...args: unknown[]) {
    const result = originalPushState.apply(this, args)
    win.queueMicrotask(sync)
    return result
  }
  history.replaceState = function (...args: unknown[]) {
    const result = originalReplaceState.apply(this, args)
    win.queueMicrotask(sync)
    return result
  }

  const onPopState = () => sync()
  win.addEventListener('popstate', onPopState)

  // Navigation API（Chrome 102+）兜底：覆盖极少数绕过 history 的导航
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const navigation = (win as any).navigation
  const onNavigate = () => win.setTimeout(sync, 0)
  if (navigation?.addEventListener) navigation.addEventListener('navigate', onNavigate)

  const onDomReady = () => sync()
  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', onDomReady, { once: true })
  }
  sync()

  // 扩展重载后旧页面不会收到任何回包，仅在前台可见且未进 bfcache 时探活，避免后台节流误报
  let pageHidden = doc.visibilityState === 'hidden'
  const probeExtension = () => {
    if (stopped || pageHidden || doc.visibilityState === 'hidden') return
    void callExtensionBridge({ type: 'PING' }, EXTENSION_PING_TIMEOUT_MS).then((res) => {
      if (stopped || pageHidden || doc.visibilityState === 'hidden') return
      if (res === null) showContextInvalidatedTip()
    })
  }
  const onVisibilityChange = () => {
    if (doc.visibilityState === 'hidden') {
      pageHidden = true
      return
    }
    pageHidden = false
    probeExtension()
  }
  const onPageHide = () => {
    pageHidden = true
  }
  const onPageShow = () => {
    pageHidden = doc.visibilityState === 'hidden'
    probeExtension()
  }
  doc.addEventListener('visibilitychange', onVisibilityChange)
  win.addEventListener('pagehide', onPageHide)
  win.addEventListener('pageshow', onPageShow)

  const pingTimer = win.setInterval(probeExtension, EXTENSION_PING_INTERVAL_MS)

  return function stop() {
    if (stopped) return
    stopped = true
    win.clearInterval(pingTimer)
    doc.removeEventListener('visibilitychange', onVisibilityChange)
    win.removeEventListener('pagehide', onPageHide)
    win.removeEventListener('pageshow', onPageShow)
    unmount()
    win.removeEventListener('popstate', onPopState)
    if (navigation?.removeEventListener) navigation.removeEventListener('navigate', onNavigate)
    doc.removeEventListener('DOMContentLoaded', onDomReady)
    history.pushState = originalPushState
    history.replaceState = originalReplaceState
  }
}
