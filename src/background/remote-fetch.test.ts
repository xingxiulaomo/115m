import { describe, expect, it, vi } from 'vitest'
import { handleFetchRemoteFile, isBlockedRemoteHost, MAX_REMOTE_FILE_BYTES } from './remote-fetch'

vi.mock('../lib/promise', () => ({
  fetchWithTimeout: vi.fn(),
}))

import { fetchWithTimeout } from '../lib/promise'

describe('isBlockedRemoteHost', () => {
  it('拦截本地回环、内网与云元数据地址', () => {
    expect(isBlockedRemoteHost('localhost')).toBe(true)
    expect(isBlockedRemoteHost('sub.localhost')).toBe(true)
    expect(isBlockedRemoteHost('127.0.0.1')).toBe(true)
    expect(isBlockedRemoteHost('10.0.0.1')).toBe(true)
    expect(isBlockedRemoteHost('172.16.5.4')).toBe(true)
    expect(isBlockedRemoteHost('192.168.1.1')).toBe(true)
    expect(isBlockedRemoteHost('169.254.169.254')).toBe(true)
    expect(isBlockedRemoteHost('[::1]')).toBe(true)
    expect(isBlockedRemoteHost('fe80::1')).toBe(true)
    expect(isBlockedRemoteHost('::ffff:127.0.0.1')).toBe(true)
    expect(isBlockedRemoteHost('::ffff:7f00:1')).toBe(true)
  })

  it('放行公网域名与公网 IP', () => {
    expect(isBlockedRemoteHost('pbs.twimg.com')).toBe(false)
    expect(isBlockedRemoteHost('8.8.8.8')).toBe(false)
    expect(isBlockedRemoteHost('172.32.0.1')).toBe(false)
  })
})

describe('handleFetchRemoteFile', () => {
  it('拒绝非 http/https 协议链接', async () => {
    const res = await handleFetchRemoteFile({
      type: 'FETCH_REMOTE_FILE',
      data: { url: 'file:///etc/passwd' },
    })
    expect(res.ok).toBe(false)
  })

  it('拒绝本地与内网地址', async () => {
    const res = await handleFetchRemoteFile({
      type: 'FETCH_REMOTE_FILE',
      data: { url: 'http://127.0.0.1:8080/secret.png' },
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error).toContain('内网')
    }
  })

  it('拒绝 Content-Length 超过上限的远程文件', async () => {
    const cancel = vi.fn()
    vi.mocked(fetchWithTimeout).mockResolvedValueOnce({
      ok: true,
      headers: {
        get: (h: string) => (h.toLowerCase() === 'content-length' ? String(MAX_REMOTE_FILE_BYTES + 1) : null),
      },
      body: { cancel },
      arrayBuffer: vi.fn(),
    } as never)

    const res = await handleFetchRemoteFile({
      type: 'FETCH_REMOTE_FILE',
      data: { url: 'https://example.com/huge.mp4' },
    })
    expect(res.ok).toBe(false)
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('拒绝实际体积超过上限且未报 Content-Length 的响应', async () => {
    const fakeOversized = { byteLength: MAX_REMOTE_FILE_BYTES + 10 } as ArrayBuffer
    vi.mocked(fetchWithTimeout).mockResolvedValueOnce({
      ok: true,
      headers: {
        get: () => null,
      },
      arrayBuffer: async () => fakeOversized,
    } as never)

    const res = await handleFetchRemoteFile({
      type: 'FETCH_REMOTE_FILE',
      data: { url: 'https://example.com/stream.bin' },
    })
    expect(res.ok).toBe(false)
  })

  it('成功下载图片并正确推断 twitter 格式文件名', async () => {
    const fakeBuffer = new TextEncoder().encode('fake-image-bytes').buffer
    vi.mocked(fetchWithTimeout).mockResolvedValueOnce({
      ok: true,
      headers: {
        get: (h: string) => {
          if (h.toLowerCase() === 'content-type') return 'image/jpeg'
          return null
        },
      },
      arrayBuffer: async () => fakeBuffer,
    } as never)

    const res = await handleFetchRemoteFile({
      type: 'FETCH_REMOTE_FILE',
      data: { url: 'https://pbs.twimg.com/media/HWLo4M-aAAAoU9o?format=jpg&name=large' },
    })

    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.mimeType).toBe('image/jpeg')
      expect(res.filename).toBe('HWLo4M-aAAAoU9o.jpg')
      expect(res.dataBase64).toBe(btoa('fake-image-bytes'))
    }
  })

  it('支持超过 32KB 的二进制内容分块 Base64 编码', async () => {
    const raw = new Uint8Array(70_000)
    for (let i = 0; i < raw.length; i++) raw[i] = i % 256
    vi.mocked(fetchWithTimeout).mockResolvedValueOnce({
      ok: true,
      headers: {
        get: (h: string) => (h.toLowerCase() === 'content-type' ? 'image/png' : null),
      },
      arrayBuffer: async () => raw.buffer,
    } as never)

    const res = await handleFetchRemoteFile({
      type: 'FETCH_REMOTE_FILE',
      data: { url: 'https://example.com/big.png' },
    })

    expect(res.ok).toBe(true)
    if (res.ok) {
      const decoded = atob(res.dataBase64)
      expect(decoded.length).toBe(raw.length)
      expect(decoded.charCodeAt(0)).toBe(0)
      expect(decoded.charCodeAt(69_999)).toBe(69_999 % 256)
    }
  })

  it('下载失败时返回错误状态', async () => {
    vi.mocked(fetchWithTimeout).mockResolvedValueOnce({
      ok: false,
      status: 404,
    } as never)

    const res = await handleFetchRemoteFile({
      type: 'FETCH_REMOTE_FILE',
      data: { url: 'https://example.com/notfound.jpg' },
    })

    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error).toContain('404')
    }
  })

  it('带 credentials: omit 请求并剥离 content-type 的 charset 参数', async () => {
    const buf = new TextEncoder().encode('png').buffer
    vi.mocked(fetchWithTimeout).mockResolvedValueOnce({
      ok: true,
      url: 'https://example.com/photo',
      headers: {
        get: (h: string) => (h.toLowerCase() === 'content-type' ? 'image/png; charset=utf-8' : null),
      },
      arrayBuffer: async () => buf,
    } as never)

    const res = await handleFetchRemoteFile({
      type: 'FETCH_REMOTE_FILE',
      data: { url: 'https://example.com/photo' },
    })

    expect(vi.mocked(fetchWithTimeout)).toHaveBeenLastCalledWith(
      'https://example.com/photo',
      expect.objectContaining({ credentials: 'omit' }),
      30000,
    )
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.mimeType).toBe('image/png')
      expect(res.filename.endsWith('.png')).toBe(true)
    }
  })

  it('拦截重定向到内网地址的响应（防重定向 SSRF）', async () => {
    const cancel = vi.fn()
    vi.mocked(fetchWithTimeout).mockResolvedValueOnce({
      ok: true,
      url: 'http://127.0.0.1:8080/internal.png',
      headers: { get: () => null },
      body: { cancel },
    } as never)

    const res = await handleFetchRemoteFile({
      type: 'FETCH_REMOTE_FILE',
      data: { url: 'https://example.com/redirect' },
    })

    expect(res.ok).toBe(false)
    expect(cancel).toHaveBeenCalledTimes(1)
    if (!res.ok) {
      expect(res.error).toContain('内网')
    }
  })

  it('ReadableStream 分块超限时立即中止流读取而不缓冲全文', async () => {
    const halfPlus = Math.ceil(MAX_REMOTE_FILE_BYTES / 2) + 1024
    let reads = 0
    const cancel = vi.fn(async () => {})
    vi.mocked(fetchWithTimeout).mockResolvedValueOnce({
      ok: true,
      url: 'https://example.com/stream',
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: vi.fn(async () => {
            reads += 1
            if (reads <= 2) return { done: false, value: new Uint8Array(halfPlus) }
            return { done: true, value: undefined }
          }),
          cancel,
        }),
      },
    } as never)

    const res = await handleFetchRemoteFile({
      type: 'FETCH_REMOTE_FILE',
      data: { url: 'https://example.com/stream' },
    })

    expect(res.ok).toBe(false)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(reads).toBe(2)
  })
})
