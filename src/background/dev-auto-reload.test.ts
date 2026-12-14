import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkBuildStampAndReload } from './dev-auto-reload'

describe('dev-auto-reload 本地构建自动重载', () => {
  const reloadRuntime = vi.fn()
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: (file: string) => `chrome-extension://test-id/${file}`,
        reload: reloadRuntime,
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('磁盘时间戳与当前一致或非法时，不触发重载', async () => {
    fetchMock.mockResolvedValueOnce(new Response('1000', { status: 200 }))
    await expect(checkBuildStampAndReload('1000')).resolves.toBe(false)
    expect(reloadRuntime).not.toHaveBeenCalled()

    // wxt build 清空目录瞬间返回空或 404
    fetchMock.mockResolvedValueOnce(new Response('', { status: 200 }))
    await expect(checkBuildStampAndReload('1000')).resolves.toBe(false)
    fetchMock.mockResolvedValueOnce(new Response('not found', { status: 404 }))
    await expect(checkBuildStampAndReload('1000')).resolves.toBe(false)
    expect(reloadRuntime).not.toHaveBeenCalled()
  })

  it('磁盘时间戳更新时，直接触发 chrome.runtime.reload()', async () => {
    fetchMock.mockResolvedValueOnce(new Response('2000', { status: 200 }))

    await expect(checkBuildStampAndReload('1000')).resolves.toBe(true)
    expect(reloadRuntime).toHaveBeenCalledTimes(1)
  })

  it('当前构建戳为空（正式发版 RELEASE=1）时直接跳过', async () => {
    await expect(checkBuildStampAndReload('')).resolves.toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(reloadRuntime).not.toHaveBeenCalled()
  })
})
