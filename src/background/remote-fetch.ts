import { fetchWithTimeout } from '../lib/promise'
import type { MsgFetchRemoteFile, RuntimeFetchRemoteFileResponse } from '../shared/messages'

/** 单次远程拉取体积上限（防大文件撑爆 MV3 Service Worker 内存） */
export const MAX_REMOTE_FILE_BYTES = 50 * 1024 * 1024

const BASE64_CHUNK_SIZE = 0x8000

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const parts: string[] = []
  for (let i = 0; i < bytes.byteLength; i += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(i, Math.min(i + BASE64_CHUNK_SIZE, bytes.byteLength))
    parts.push(String.fromCharCode(...chunk))
  }
  return btoa(parts.join(''))
}

async function readResponseBufferWithLimit(res: Response, maxBytes: number): Promise<ArrayBuffer | null> {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
    const merged = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return merged.buffer
  }

  const buffer = await res.arrayBuffer()
  return buffer.byteLength > maxBytes ? null : buffer
}

function isBlockedIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return false
  const octets = match.slice(1).map(Number)
  if (octets.some(n => n > 255)) return false
  const [a, b] = octets
  return (
    a === 0
    || a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
  )
}

/** 拦截回环、内网、链路本地与云元数据地址，防止后台成为内网探测跳板 */
export function isBlockedRemoteHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!normalized) return true
  if (normalized === 'localhost' || normalized.endsWith('.localhost') || normalized.endsWith('.local')) {
    return true
  }
  if (isBlockedIpv4(normalized)) return true

  // IPv6 回环 / 未指定 / 链路本地 (fe80::/10) / 唯一本地 (fc00::/7) / IPv4 映射地址
  if (normalized.includes(':')) {
    if (normalized === '::1' || normalized === '::' || normalized === '0:0:0:0:0:0:0:1') return true
    if (/^(fc|fd)[0-9a-f]{2}:/i.test(normalized) || /^fe[89ab][0-9a-f]:/i.test(normalized)) return true
    const v4Mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(normalized)
    if (v4Mapped && isBlockedIpv4(v4Mapped[1])) return true
    const v4HexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(normalized)
    if (v4HexMapped) {
      const hi = parseInt(v4HexMapped[1], 16)
      const lo = parseInt(v4HexMapped[2], 16)
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
      if (isBlockedIpv4(ipv4)) return true
    }
  }
  return false
}

function deriveFilename(url: string, mimeType: string, contentDisposition?: string | null): string {
  if (contentDisposition) {
    const match = /filename\*?=['"]?(?:UTF-\d['"]*)?([^;\r\n"']*)['"]?/i.exec(contentDisposition)
    if (match?.[1]) {
      try {
        return decodeURIComponent(match[1])
      }
      catch {
        return match[1]
      }
    }
  }

  try {
    const parsed = new URL(url)
    const pathname = parsed.pathname
    const segments = pathname.split('/').filter(Boolean)
    const last = segments[segments.length - 1] || ''
    if (last) {
      const decoded = decodeURIComponent(last)
      const clean = decoded.split(/[?#]/)[0]
      if (clean && /\.[a-z0-9]+$/i.test(clean)) {
        return clean
      }
    }

    // Twitter 专属 URL 提取：format=jpg&name=orig
    const format = parsed.searchParams.get('format')
    if (format) {
      const baseName = last || 'image'
      return `${baseName}.${format}`
    }
  }
  catch {
    // 忽略解析异常
  }

  const extMap: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'image/avif': 'avif',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
  }

  const ext = extMap[mimeType.toLowerCase()] || 'bin'
  return `download_${Date.now()}.${ext}`
}

export async function handleFetchRemoteFile(
  message: MsgFetchRemoteFile,
): Promise<RuntimeFetchRemoteFileResponse> {
  const { url } = message.data
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  }
  catch {
    return { ok: false, error: '无效的链接地址' }
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, error: '只支持 HTTP/HTTPS 协议链接' }
  }
  if (isBlockedRemoteHost(parsedUrl.hostname)) {
    return { ok: false, error: '禁止拉取本地或内网地址' }
  }

  try {
    const res = await fetchWithTimeout(url, {
      method: 'GET',
      credentials: 'omit',
      headers: {
        'Accept': 'image/*,video/*,*/*;q=0.8',
      },
    }, 30000)

    if (!res.ok) {
      return { ok: false, error: `下载失败: HTTP ${res.status}` }
    }

    if (res.url) {
      let finalUrl: URL
      try {
        finalUrl = new URL(res.url)
      }
      catch {
        void res.body?.cancel?.()
        return { ok: false, error: '无效的重定向地址' }
      }
      if ((finalUrl.protocol !== 'http:' && finalUrl.protocol !== 'https:') || isBlockedRemoteHost(finalUrl.hostname)) {
        void res.body?.cancel?.()
        return { ok: false, error: '禁止重定向到本地或内网地址' }
      }
    }

    const contentLengthHeader = res.headers.get('content-length')
    const declaredBytes = contentLengthHeader ? Number(contentLengthHeader) : 0
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_REMOTE_FILE_BYTES) {
      void res.body?.cancel?.()
      return { ok: false, error: `文件超过大小上限（最大 ${Math.round(MAX_REMOTE_FILE_BYTES / 1024 / 1024)}MB）` }
    }

    const rawContentType = res.headers.get('content-type') || ''
    const mimeType = rawContentType.split(';')[0].trim() || 'application/octet-stream'
    const disposition = res.headers.get('content-disposition')
    const filename = deriveFilename(res.url || url, mimeType, disposition)
    const buffer = await readResponseBufferWithLimit(res, MAX_REMOTE_FILE_BYTES)
    if (!buffer) {
      return { ok: false, error: `文件超过大小上限（最大 ${Math.round(MAX_REMOTE_FILE_BYTES / 1024 / 1024)}MB）` }
    }
    const dataBase64 = arrayBufferToBase64(buffer)

    return {
      ok: true,
      dataBase64,
      mimeType,
      filename,
    }
  }
  catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
