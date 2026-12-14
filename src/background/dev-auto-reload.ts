/**
 * 本地构建自动自重载（仅非 RELEASE=1 的日常 pnpm build 生效）
 *
 * 原理：
 * 1. pnpm build 落盘完所有产物后，在 build:done 钩子写入 dist/chrome-mv3/build-stamp.txt；
 * 2. 扩展后台通过 chrome.runtime.getURL('build-stamp.txt') 直读磁盘最新构建戳，
 *    发现变更后调用 chrome.runtime.reload()（与手动点击 chrome://extensions 重载完全等价，
 *    绝不触发 CDP 临时会话降级，关机重启扩展不丢失）；
 * 3. 不自动刷新任何 115 页面：页面原有「扩展已更新，点击刷新页面」浮条会清晰提示已重载完毕，
 *    由用户自行决定刷新哪一页，避免多标签页误刷或打断当前播放。
 */

export const BUILD_STAMP_FILE = 'build-stamp.txt'
export const POLL_INTERVAL_MS = 1500

/** 读取磁盘上的 build-stamp.txt；若比当前运行版本更新，立即触发扩展自重载。 */
export async function checkBuildStampAndReload(currentStamp: string): Promise<boolean> {
  if (!currentStamp) return false
  try {
    const url = chrome.runtime.getURL(BUILD_STAMP_FILE)
    const res = await fetch(url, { cache: 'no-store' })
    if (!res.ok) return false

    const diskStamp = (await res.text()).trim()
    // wxt build 清空目录瞬间可能读到空串或非数字，直接忽略等下次轮询
    if (!/^\d+$/.test(diskStamp) || diskStamp === currentStamp) {
      return false
    }

    chrome.runtime.reload()
    return true
  }
  catch {
    return false
  }
}

export function initDevAutoReload(currentStamp: string): () => void {
  if (!currentStamp) return () => {}

  let checking = false
  let reloading = false

  const triggerCheck = () => {
    if (checking || reloading) return
    checking = true
    void checkBuildStampAndReload(currentStamp)
      .then((didReload) => {
        if (didReload) reloading = true
      })
      .finally(() => {
        checking = false
      })
  }

  // SW 活跃期间低频轮询磁盘戳（纯读本地 16 字节，零网络请求）
  const timer = setInterval(triggerCheck, POLL_INTERVAL_MS)

  // SW 休眠后：切换标签页或从终端切回 Chrome 时立刻唤醒并检查一次
  const onTabActivated = () => triggerCheck()
  const onWindowFocusChanged = (windowId: number) => {
    if (windowId !== chrome.windows?.WINDOW_ID_NONE) {
      triggerCheck()
    }
  }

  chrome.tabs?.onActivated?.addListener(onTabActivated)
  chrome.windows?.onFocusChanged?.addListener(onWindowFocusChanged)

  return () => {
    clearInterval(timer)
    chrome.tabs?.onActivated?.removeListener(onTabActivated)
    chrome.windows?.onFocusChanged?.removeListener(onWindowFocusChanged)
  }
}
