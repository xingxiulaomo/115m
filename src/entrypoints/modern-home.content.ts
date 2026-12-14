import { initModern } from '../content/modern/index'

/**
 * 新版 115 SPA 专属入口（仅顶帧运行）。
 *
 * 与旧版 `home.content.ts` 物理隔离：不打入旧版列表代码及抽帧依赖，
 * 也不注入 iframe 或 `/players/video/*` 播放器标签页。
 */
export default defineContentScript({
  matches: [
    '*://115.com/storage*',
    '*://*.115.com/storage*',
    '*://115.com/notifications*',
    '*://*.115.com/notifications*',
    '*://115.com/life*',
    '*://*.115.com/life*',
  ],
  runAt: 'document_end',
  allFrames: false,
  cssInjectionMode: 'ui',
  main() {
    if (window.top !== window) return
    initModern(document)
  },
})
