/**
 * 官方播放器压制器（新版专属）
 *
 * 新版播放器页一进来，官方 React 播放器就开始拉 HLS 分片。接管期间必须：
 *   1. 立刻暂停官方 <video>，避免双份拉流；
 *   2. 拦下任何后续 `play()`（切后台再回前台、官方定时器都可能触发）；
 *   3. 我们自己点火成功后，清掉官方 src + load()，彻底释放解码与网络。
 *
 * 关键边界：**只压制覆盖层之外的 video**。115m 自己的 <video> 也在 document 下，
 * 不排除会把自己的播放一起 pause 掉（表现为点播放没反应）。
 *
 * 与旧版无关：本文件只会被新版宿主 import。
 */

export interface OfficialVideoGuard {
  /** 点火成功：彻底释放官方流（清 src），但继续拦截 play() */
  releaseStreams: () => void
  /** 点火失败：解除压制，让官方播放器继续播 */
  restore: () => void
  /** 卸载：解除全部监听 */
  destroy: () => void
}

export function createOfficialVideoGuard(doc: Document, playerRoot: HTMLElement): OfficialVideoGuard {
  let destroyed = false
  let streamsReleased = false

  /** 只取「不属于播放器覆盖层」的 video */
  const officialVideos = (): HTMLVideoElement[] =>
    Array.from(doc.querySelectorAll('video')).filter(video => !playerRoot.contains(video))

  const pauseAll = () => {
    if (destroyed) return
    for (const video of officialVideos()) {
      try {
        if (!video.paused) video.pause()
      }
      catch {
        // 元素已被 React 卸载时忽略
      }
    }
  }

  /** 释放官方流：只在 releaseStreams 之后生效，否则仅暂停 */
  const clearStreams = () => {
    if (destroyed || !streamsReleased) return
    for (const video of officialVideos()) {
      try {
        video.pause()
        if (video.hasAttribute('src')) video.removeAttribute('src')
        if (video.srcObject) video.srcObject = null
        video.load()
      }
      catch {
        // ignore
      }
    }
  }

  // 媒体事件不冒泡，但捕获阶段仍会经过 document
  const onPlayCapture = (event: Event) => {
    if (destroyed) return
    const target = event.target as HTMLVideoElement | null
    if (!target || target.tagName !== 'VIDEO') return
    if (playerRoot.contains(target)) return

    try {
      target.pause()
      // 官方组件可能在我们释放后重建 video 并重新挂源，这里同步清掉
      if (streamsReleased && target.hasAttribute('src')) {
        target.removeAttribute('src')
        target.load()
      }
    }
    catch {
      // ignore
    }
  }

  doc.addEventListener('play', onPlayCapture, true)

  /** 判断新增子树中是否包含处于覆盖层之外的 <video>（跳过播放器自身 UI 变动） */
  const hasExternalAddedVideo = (records: MutationRecord[]): boolean => {
    for (const record of records) {
      if (record.addedNodes.length === 0) continue
      if (playerRoot.contains(record.target)) continue
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue
        if (playerRoot.contains(node)) continue
        if (node.tagName === 'VIDEO') return true
        if (node.querySelector('video')) return true
      }
    }
    return false
  }

  // React 可能重建 video，出现即压制；已释放时连源一起清（仅对外部新增 video 响应，避免播放器自身 UI 变动触发全文档扫描）
  const observer = new MutationObserver((records) => {
    if (!hasExternalAddedVideo(records)) return
    pauseAll()
    clearStreams()
  })
  observer.observe(doc.documentElement, { childList: true, subtree: true })

  pauseAll()

  return {
    releaseStreams() {
      streamsReleased = true
      clearStreams()
    },
    restore() {
      doc.removeEventListener('play', onPlayCapture, true)
      observer.disconnect()
      for (const video of officialVideos()) {
        try {
          void video.play()
        }
        catch {
          // 自动播放被拦截时用户手动点即可
        }
      }
    },
    destroy() {
      destroyed = true
      doc.removeEventListener('play', onPlayCapture, true)
      observer.disconnect()
    },
  }
}
