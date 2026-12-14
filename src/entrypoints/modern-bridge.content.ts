import { isModern115 } from '../content/guard'
import { installModernBridge } from '../content/modern/bridge'

/**
 * 新版桥接（ISOLATED world，全站常驻）
 *
 * 新版播放器在 MAIN world 运行，必须有这一层才能调用扩展后台。
 * 旧版页面（`isModern115(pathname) === false`）直接 return，不注册任何监听。
 */
export default defineContentScript({
  matches: [
    '*://115.com/players/video/*',
    '*://*.115.com/players/video/*',
  ],
  runAt: 'document_start',
  allFrames: false,
  main() {
    if (window.top !== window) return
    if (!isModern115(window.location.pathname)) return
    if (new URLSearchParams(window.location.search).has('m115_native')) return
    installModernBridge()
  },
})
