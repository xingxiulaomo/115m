/**
 * 115m 现代版 · 网页外部拖拽上传支持
 *
 * 解决新版 115 原生 drop 仅认系统本地文件（kind === 'file'），
 * 导致从推特/网页直接拖拽图片时提示「未找到可上传的文件」的痛点。
 */

import type { RuntimeUploadFileInMainWorldResponse } from '../../shared/messages'

/**
 * 从 HTML 字符串或 URL 中提取最优先的图片 URL
 */
export function extractImageUrlFromTransfer(
  html: string,
  uriList: string,
  plainText: string,
): string | null {
  // 1. 如果有 HTML，尝试解析其中的 <img> 标签或带 background-image 的元素
  if (html) {
    try {
      const parser = new DOMParser()
      const doc = parser.parseFromString(html, 'text/html')
      const img = doc.querySelector('img')
      if (img?.src) {
        return normalizeImageUrl(img.src)
      }
      // 容错：查找含有图片 URL 的 style 属性 (background-image: url(...))
      const styledEl = doc.querySelector('[style*="url("]')
      if (styledEl) {
        const style = styledEl.getAttribute('style') || ''
        const bgMatch = /url\(["']?([^"')]+)["']?\)/i.exec(style)
        if (bgMatch?.[1]) {
          return normalizeImageUrl(bgMatch[1])
        }
      }
    }
    catch {
      const match = /<img[^>]+src=["']([^"']+)["']/i.exec(html)
      if (match?.[1]) {
        return normalizeImageUrl(match[1])
      }
    }
  }

  // 2. 检查 text/uri-list
  if (uriList) {
    const lines = uriList.split(/[\r\n]+/).map(s => s.trim()).filter(Boolean)
    for (const line of lines) {
      if (line.startsWith('#')) continue
      if (isLikelyImageUrl(line)) {
        return normalizeImageUrl(line)
      }
    }
    if (lines.length > 0 && /^https?:\/\//i.test(lines[0]) && isLikelyImageUrl(lines[0])) {
      return normalizeImageUrl(lines[0])
    }
  }

  // 3. 检查纯文本
  if (plainText) {
    const trimmed = plainText.trim()
    if (/^https?:\/\//i.test(trimmed) && isLikelyImageUrl(trimmed)) {
      return normalizeImageUrl(trimmed)
    }
  }

  return null
}

function isLikelyImageUrl(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false
  return /\.(png|jpe?g|gif|webp|svg|avif)(\?.*)?$/i.test(url)
    || url.includes('twimg.com')
    || url.includes('sinaimg.cn')
}

/**
 * 针对各大主流图床优化原图地址（如推特提取原图）
 */
export function normalizeImageUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.hostname.endsWith('twimg.com')) {
      if (parsed.searchParams.has('name')) {
        parsed.searchParams.set('name', 'orig')
        return parsed.toString()
      }
    }
  }
  catch {
    // ignore
  }
  return url
}

let toastTimer: ReturnType<typeof setTimeout> | null = null

function clearUploadToastTimer() {
  if (toastTimer !== null) {
    clearTimeout(toastTimer)
    toastTimer = null
  }
}

function showUploadToast(title: string, isError = false) {
  let toastEl = document.getElementById('m115-drag-upload-toast')
  if (!toastEl) {
    toastEl = document.createElement('div')
    toastEl.id = 'm115-drag-upload-toast'
    toastEl.style.cssText = [
      'position: fixed',
      'top: 24px',
      'left: 50%',
      'transform: translateX(-50%)',
      'z-index: 999999',
      'padding: 10px 20px',
      'border-radius: 6px',
      'font-size: 14px',
      'font-weight: 500',
      'color: #fff',
      'box-shadow: 0 4px 12px rgba(0,0,0,0.15)',
      'transition: all 0.3s ease',
      'pointer-events: none',
    ].join(';')
    document.body.appendChild(toastEl)
  }

  toastEl.style.background = isError ? '#f56c6c' : '#2777f8'
  toastEl.textContent = title
  toastEl.style.opacity = '1'

  clearUploadToastTimer()
  toastTimer = setTimeout(() => {
    toastTimer = null
    if (toastEl) {
      toastEl.style.opacity = '0'
    }
  }, 3000)
}

/**
 * 初始化现代版拖拽上传增强
 */
export function initModernDragUpload(doc: Document = document): () => void {
  const win = doc.defaultView || window

  const handleDrop = async (e: DragEvent) => {
    const dt = e.dataTransfer
    if (!dt) return

    const html = dt.getData('text/html') || ''
    const uriList = dt.getData('text/uri-list') || ''
    const plainText = dt.getData('text/plain') || ''

    const imgUrl = extractImageUrlFromTransfer(html, uriList, plainText)
    if (!imgUrl) {
      // 未识别出图片链接，放行给 115 官方逻辑处理（如本地系统文件、文件夹）
      return
    }

    // 只要识别出有效的网络图片 URL，坚决拦截！彻底阻止原生监听器弹出「未找到可上传的文件」
    e.preventDefault()
    e.stopImmediatePropagation()

    showUploadToast('正在拉取网页图片并上传...')

    try {
      // 单跳完成后台下载 + MAIN world 文件注入，避免几十 MB Base64 在扩展消息通道往返 3 次
      const uploadRes = await chrome.runtime.sendMessage({
        type: 'FETCH_AND_UPLOAD_REMOTE_FILE',
        data: { url: imgUrl },
      }) as RuntimeUploadFileInMainWorldResponse

      if (!uploadRes?.ok) {
        showUploadToast(`上传失败: ${uploadRes?.error || '未知错误'}`, true)
      }
    }
    catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      showUploadToast(`上传失败: ${msg}`, true)
    }
  }

  // 仅在 window 捕获阶段监听一次，已先于 document 及 115 原生 drop 监听器拦截
  win.addEventListener('drop', handleDrop, true)

  return () => {
    clearUploadToastTimer()
    win.removeEventListener('drop', handleDrop, true)
  }
}
