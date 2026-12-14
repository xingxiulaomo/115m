import { isModern115 } from '../content/guard'
import { startModernPlayerShell } from '../content/modern/player/shell'

/**
 * 新版播放器外壳（MAIN world，全站常驻）
 *
 * 为什么全站匹配：新版 115 是 SPA，列表 → 播放器是 pushState，不会重新注入 content script。
 * 为什么旧版零影响：非新版路由（`isModern115(pathname) === false`）直接 return，
 * 不 patch history、不建 DOM、不发请求。
 */
export default defineContentScript({
  // 只在新版播放器页注入：官方从列表进入播放器是「新标签打开」，必定是全新文档。
  // 旧版页面（/web/*）与网盘列表页完全不会加载这份 1.1MB 脚本。
  matches: [
    '*://115.com/players/video/*',
    '*://*.115.com/players/video/*',
  ],
  world: 'MAIN',
  runAt: 'document_start',
  allFrames: false,
  main() {
    if (window.top !== window) return
    if (!isModern115(window.location.pathname)) return
    // 列表「115播放」入口要求使用官方播放器，本次不接管
    if (new URLSearchParams(window.location.search).has('m115_native')) return
    startModernPlayerShell()
  },
})
