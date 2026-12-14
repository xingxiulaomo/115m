// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initModernListDownload, isFolderRow } from './list-download'
import type { FidMapLoader } from './list-fid-map'

vi.mock('../../lib/pro-api', () => ({
  fetchBestDownloadResult: vi.fn(async () => ({ url: { url: 'https://cdn.example.com/a.mkv' } })),
}))

const { fetchBestDownloadResult } = await import('../../lib/pro-api')

function buildRow(options: { fid?: string, name?: string, typeText?: string, folder?: boolean } = {}) {
  const { fid = '123', name = '演示.mp4', typeText = 'MP4 视频', folder = false } = options
  const row = document.createElement('div')
  row.className = 'file-list-item'
  row.setAttribute('data-file-id', fid)
  row.innerHTML = `
    <div class="group relative file-list-item">
      ${folder ? '<img src="/icons/types/folder.svg">' : ''}
      <div class="hidden group-hover:flex">
        <div class="flex items-center bg-white">
          <div class="relative flex items-center" data-menu-action="download">
            <button title="下载"><svg></svg><span>下载</span></button>
            <div class="absolute right-0 top-1/2" style="width: 1px; height: 14px;"></div>
          </div>
          <div class="relative flex items-center" data-menu-action="share">
            <button title="分享"><svg></svg><span>分享</span></button>
          </div>
        </div>
      </div>
      <div class="file-name-responsive">${name}</div>
      ${typeText ? `<div class="w-24 file-info-responsive">${typeText}</div>` : ''}
    </div>
  `
  return row
}

function makeLoader(map: Map<string, string>, peek: Map<string, string> | null = map): FidMapLoader {
  const loader = vi.fn(async () => ({ map, retryIn: 0 })) as unknown as FidMapLoader
  loader.peek = () => peek
  return loader
}

const wait = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms))

describe('新版列表「下载」直链', () => {
  let dispose: (() => void) | null = null
  let openSpy: ReturnType<typeof vi.spyOn>
  let alertSpy: ReturnType<typeof vi.spyOn>
  let fakeTab: { closed: boolean, location: { href: string }, close: ReturnType<typeof vi.fn> }
  let sendMessage: ReturnType<typeof vi.fn>

  beforeEach(() => {
    document.body.innerHTML = ''
    window.history.replaceState({}, '', '/storage/allfiles?cid=C1')
    fakeTab = { closed: false, location: { href: '' }, close: vi.fn() }
    openSpy = vi.spyOn(window, 'open').mockImplementation(() => fakeTab as unknown as Window)
    alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    sendMessage = vi.fn(async () => ({ ok: true, text: JSON.stringify({ state: true, data: 'x' }) }))
    ;(globalThis as unknown as { chrome: unknown }).chrome = { runtime: { sendMessage } }
    vi.mocked(fetchBestDownloadResult).mockClear()
    vi.mocked(fetchBestDownloadResult).mockResolvedValue({ url: { url: 'https://cdn.example.com/a.mkv' } } as never)
  })

  afterEach(() => {
    dispose?.()
    dispose = null
    openSpy.mockRestore()
    alertSpy.mockRestore()
    delete (globalThis as unknown as { chrome?: unknown }).chrome
  })

  const clickDownload = () => {
    const button = document.querySelector('[data-menu-action="download"] button') as HTMLElement
    return button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  }

  it('点击下载解析直链并在前台打开', async () => {
    document.body.appendChild(buildRow())
    dispose = initModernListDownload(document, { loadFidMap: makeLoader(new Map([['123', 'pc1']])) })

    const notPrevented = clickDownload()
    expect(notPrevented).toBe(false)
    await wait()

    expect(fetchBestDownloadResult).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fetchBestDownloadResult).mock.calls[0][1]).toBe('pc1')
    expect(openSpy).toHaveBeenCalledWith('https://cdn.example.com/a.mkv', '_blank')
    expect(alertSpy).not.toHaveBeenCalled()
  })

  it('点击时按钮短暂变淡，完成后恢复', async () => {
    document.body.appendChild(buildRow())
    dispose = initModernListDownload(document, { loadFidMap: makeLoader(new Map([['123', 'pc1']])) })

    const button = document.querySelector('[data-menu-action="download"] button') as HTMLElement
    button.style.opacity = '1'
    clickDownload()
    expect(button.style.opacity).toBe('0.5')
    await wait()
    expect(button.style.opacity).toBe('1')
  })

  it('有勾选时交回原生（多选是打包下载）', () => {
    const row = buildRow()
    row.querySelector('.hidden')?.insertAdjacentHTML('beforebegin', '<input type="checkbox" checked>')
    document.body.appendChild(row)
    dispose = initModernListDownload(document, { loadFidMap: makeLoader(new Map([['123', 'pc1']])) })

    expect(clickDownload()).toBe(true)
    expect(fetchBestDownloadResult).not.toHaveBeenCalled()
  })

  it('文件夹行交回原生', () => {
    document.body.appendChild(buildRow({ folder: true, typeText: '文件夹' }))
    dispose = initModernListDownload(document, { loadFidMap: makeLoader(new Map([['123', 'pc1']])) })

    expect(clickDownload()).toBe(true)
    expect(fetchBestDownloadResult).not.toHaveBeenCalled()
    expect(isFolderRow(document.querySelector('.file-list-item'))).toBe(true)
  })

  it('映射里查不到该 fid 时交回原生', () => {
    document.body.appendChild(buildRow({ fid: '404' }))
    dispose = initModernListDownload(document, { loadFidMap: makeLoader(new Map([['123', 'pc1']])) })

    expect(clickDownload()).toBe(true)
    expect(fetchBestDownloadResult).not.toHaveBeenCalled()
  })

  it('解析失败提示用户，不会打开空地址', async () => {
    vi.mocked(fetchBestDownloadResult).mockRejectedValueOnce(new Error('Pro API state=false'))
    document.body.appendChild(buildRow())
    dispose = initModernListDownload(document, { loadFidMap: makeLoader(new Map([['123', 'pc1']])) })

    clickDownload()
    await wait()

    expect(openSpy).not.toHaveBeenCalled()
    expect(alertSpy).toHaveBeenCalledWith(expect.stringContaining('解析下载直链失败'))
  })
})
