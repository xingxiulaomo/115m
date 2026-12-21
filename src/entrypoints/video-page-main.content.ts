import { ignitePlayer } from '../player'

export default defineContentScript({
  matches: [
    '*://115.com/web/lixian/master/video/*',
    '*://*.115.com/web/lixian/master/video/*'
  ],
  world: 'MAIN',
  runAt: 'document_end',
  allFrames: true,
  matchAboutBlank: true,
  async main() {
    if (window.top !== window) return
    if (!/\/web\/lixian\/master\/video\//.test(window.location.pathname)) return
    if ((window as any).__115m_v2_main_started) return
    ;(window as any).__115m_v2_main_started = true

    await ignitePlayer()
  },
})
