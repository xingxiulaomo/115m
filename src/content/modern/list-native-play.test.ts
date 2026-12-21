// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initModernNativePlay, isVideoRow, readPlaylistCid } from './list-native-play'

/** 复刻真实结构：每个菜单条目是 wrapper(div.relative) + button + 1px 分割竖线，两层 file-list-item */
function buildRow(options: { fid?: string, name?: string, typeText?: string } = {}) {
  const { fid = '123', name = '演示.mp4', typeText = '' } = options
  const row = document.createElement('div')
  row.className = 'file-list-item'
  row.setAttribute('data-file-id', fid)
  row.innerHTML = `
    <div class="group relative file-list-item">
      <div class="hidden group-hover:flex">
        <div class="flex items-center bg-white">
          <div class="relative flex items-center" data-menu-action="download">
            <button style="border-radius: 4px 0 0 4px;"><svg></svg><span>下载</span></button>
            <div class="absolute right-0 top-1/2" style="width: 1px; height: 14px;"></div>
          </div>
          <div class="relative flex items-center" data-menu-action="share">
            <button><svg></svg><span>分享</span></button>
            <div class="absolute right-0 top-1/2" style="width: 1px; height: 14px;"></div>
          </div>
        </div>
      </div>
      <div class="file-name-responsive">${name}</div>
      ${typeText ? `<div class="w-24 file-info-responsive">${typeText}</div>` : ''}
    </div>
  `
  return row
}

const menuGroup = () => document.querySelector('.flex.items-center.bg-white') as HTMLElement
const wait = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms))

describe('新版列表「115播放」入口', () => {
  let dispose: (() => void) | null = null
  let openSpy: ReturnType<typeof vi.spyOn>
  let sendMessage: ReturnType<typeof vi.fn>

  beforeEach(() => {
    document.body.innerHTML = ''
    window.history.replaceState({}, '', '/storage/allfiles?cid=C1')
    openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    sendMessage = vi.fn(async () => ({ list: [{ fid: 123, pc: 'pc1' }] }))
    ;(globalThis as unknown as { chrome: unknown }).chrome = { runtime: { sendMessage } }
  })

  afterEach(() => {
    dispose?.()
    dispose = null
    openSpy.mockRestore()
    delete (globalThis as unknown as { chrome?: unknown }).chrome
  })

  it('在悬浮菜单最左侧注入完整条目（按钮 + 分割竖线）', async () => {
    document.body.appendChild(buildRow())
    dispose = initModernNativePlay(document)
    await wait()

    const group = menuGroup()
    const first = group.firstElementChild as HTMLElement
    expect(first.hasAttribute('data-m115-native-play')).toBe(true)
    expect(first.className).toContain('relative')
    expect(first.textContent).toContain('115播放')

    // 条目结构必须与原生一致：button + 一条 1px 竖线
    const button = first.querySelector('button') as HTMLElement
    expect(button).toBeTruthy()
    // jsdom 31 会把零值单位补全成 0px
    expect(button.style.borderRadius).toBe('4px 0px 0px 4px')
    const divider = first.querySelector('div') as HTMLElement
    expect(divider).toBeTruthy()
    expect(divider.style.width).toBe('1px')
    expect(divider.style.height).toBe('14px')

    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('模板落在原生「删除」条目上时，注入的按钮不会跟着变红', async () => {
    // 115 重渲染行时，「删除」可能恰好排到第一个：克隆它会带上 text-red-600 / hover:bg-red-50
    document.body.appendChild(buildRow())
    const group = menuGroup()
    const redEntry = document.createElement('div')
    redEntry.className = 'relative flex items-center'
    redEntry.innerHTML = '<button class="text-xs hover:bg-red-50 text-red-600"><svg></svg><span>删除</span></button>'
    group.insertBefore(redEntry, group.firstElementChild)

    dispose = initModernNativePlay(document)
    await wait()

    const ourButton = document.querySelector('[data-m115-native-play] button') as HTMLElement
    expect(ourButton).toBeTruthy()
    expect(ourButton.classList.contains('text-red-600')).toBe(false)
    expect(ourButton.classList.contains('hover:bg-red-50')).toBe(false)
    expect(ourButton.classList.contains('text-theme')).toBe(true)
    expect(ourButton.textContent).toContain('115播放')
  })

  it('原第一个条目不再是最左，左圆角被取消', async () => {
    document.body.appendChild(buildRow())
    dispose = initModernNativePlay(document)
    await wait()

    const origin = menuGroup().children[1] as HTMLElement
    expect(origin.getAttribute('data-menu-action')).toBe('download')
    expect((origin.querySelector('button') as HTMLElement).style.borderRadius).not.toContain('4px')
  })

  it('重复装饰不会插入第二个按钮', async () => {
    document.body.appendChild(buildRow())
    dispose = initModernNativePlay(document)
    await wait()
    document.body.appendChild(document.createElement('div'))
    await wait()

    expect(document.querySelectorAll('[data-m115-native-play]').length).toBe(1)
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('文件夹/非视频行不注入入口', async () => {
    document.body.appendChild(buildRow({ fid: '999', name: '我的文件夹' }))
    dispose = initModernNativePlay(document)
    await wait()

    expect(document.querySelectorAll('[data-m115-native-play]').length).toBe(0)
  })

  it('115 隐藏扩展名时用官方类型列判断视频', async () => {
    document.body.appendChild(buildRow({ fid: '123', name: '无后缀的片子', typeText: 'MP4 视频' }))
    expect(isVideoRow(document.querySelector('.file-list-item'))).toBe(true)
    dispose = initModernNativePlay(document)
    await wait()

    expect(document.querySelectorAll('[data-m115-native-play]').length).toBe(1)
  })

  it('文件夹的类型列不当作视频', async () => {
    document.body.appendChild(buildRow({ fid: '999', name: '我的文件夹', typeText: '文件夹' }))
    expect(isVideoRow(document.querySelector('.file-list-item'))).toBe(false)
    dispose = initModernNativePlay(document)
    await wait()

    expect(document.querySelectorAll('[data-m115-native-play]').length).toBe(0)
  })

  it('fid 不在当前目录列表里时不注入', async () => {
    document.body.appendChild(buildRow({ fid: '404' }))
    dispose = initModernNativePlay(document)
    await wait()

    expect(document.querySelectorAll('[data-m115-native-play]').length).toBe(0)
  })

  it('切换目录后按新 cid 重新取数，不沿用旧目录映射', async () => {
    document.body.appendChild(buildRow({ fid: '123' }))
    dispose = initModernNativePlay(document)
    await wait()
    expect(document.querySelectorAll('[data-m115-native-play]').length).toBe(1)

    // 切到另一个目录：URL 与列表内容一起变
    sendMessage.mockResolvedValue({ list: [{ fid: 555, pc: 'pc555' }] })
    window.history.replaceState({}, '', '/storage/allfiles?cid=C2')
    document.body.innerHTML = ''
    document.body.appendChild(buildRow({ fid: '555', name: '另一个.mp4' }))
    await wait()

    expect(sendMessage).toHaveBeenCalledTimes(2)
    expect(String(sendMessage.mock.calls[1][0].data.cid)).toBe('C2')
    const btn = document.querySelector('[data-m115-native-play]') as HTMLElement
    expect(btn).toBeTruthy()
    expect(btn.getAttribute('data-m115-native-pc')).toBe('pc555')
  })

  it('首次取数失败会自动重试，成功后补上入口', async () => {
    vi.useFakeTimers()
    try {
      sendMessage
        .mockResolvedValueOnce({ error: 'API error', list: [] })
        .mockResolvedValue({ list: [{ fid: 123, pc: 'pc1' }] })

      document.body.appendChild(buildRow())
      dispose = initModernNativePlay(document, { retryBaseMs: 200, maxAttempts: 3 })

      // 推进首轮调度（16ms raf），但早于 200ms 退避重试窗口
      await vi.advanceTimersByTimeAsync(50)
      expect(sendMessage).toHaveBeenCalledTimes(1)
      expect(document.querySelectorAll('[data-m115-native-play]').length).toBe(0)

      // 推进越过 200ms 重试窗口及随后的 raf 调度
      await vi.advanceTimersByTimeAsync(250)
      expect(sendMessage.mock.calls.length).toBeGreaterThanOrEqual(2)
      expect(document.querySelectorAll('[data-m115-native-play]').length).toBe(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('cid 尚未写入 URL 时不请求，进目录后再取数', async () => {
    window.history.replaceState({}, '', '/storage/allfiles')
    expect(readPlaylistCid(document)).toBe('')

    document.body.appendChild(buildRow())
    dispose = initModernNativePlay(document)
    await wait()
    expect(sendMessage).not.toHaveBeenCalled()

    window.history.replaceState({}, '', '/storage/allfiles?cid=C1')
    document.body.innerHTML = ''
    document.body.appendChild(buildRow())
    await wait()

    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(document.querySelectorAll('[data-m115-native-play]').length).toBe(1)
  })

  it('按下按钮不冒泡给行的拖拽/选中逻辑', async () => {
    document.body.appendChild(buildRow())
    dispose = initModernNativePlay(document)
    await wait()

    const btn = document.querySelector('[data-m115-native-play] button') as HTMLElement
    const outer = vi.fn()
    document.querySelector('.file-list-item')?.addEventListener('mousedown', outer)
    btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))

    expect(outer).not.toHaveBeenCalled()
  })

  it('点击用原生播放器打开，并带 m115_native 标记', async () => {
    document.body.appendChild(buildRow({ fid: '123', name: '测试 视频.mp4' }))
    dispose = initModernNativePlay(document)
    await wait()

    const btn = document.querySelector('[data-m115-native-play] button') as HTMLElement
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))

    expect(openSpy).toHaveBeenCalledTimes(1)
    const url = String(openSpy.mock.calls[0][0])
    expect(url).toContain('/players/video/pc1')
    const params = new URLSearchParams(url.slice(url.indexOf('?') + 1))
    expect(params.get('name')).toBe('测试 视频.mp4')
    expect(params.get('fid')).toBe('123')
    expect(params.get('m115_native')).toBe('1')
  })

  it('虚拟列表行复用更换 data-file-id 时同步更新 pickCode，复用为文件夹时隐藏按钮', async () => {
    sendMessage.mockResolvedValue({
      list: [
        { fid: 123, pc: 'pc1' },
        { fid: 456, pc: 'pc456' },
      ],
    })
    const row = buildRow({ fid: '123', name: '第1集.mp4' })
    document.body.appendChild(row)
    dispose = initModernNativePlay(document)
    await wait()

    const wrapper = row.querySelector('[data-m115-native-play]') as HTMLElement
    expect(wrapper.getAttribute('data-m115-native-pc')).toBe('pc1')

    // React 复用同一行 DOM 为另一个视频
    row.setAttribute('data-file-id', '456')
    row.querySelector('.file-name-responsive')!.textContent = '第2集.mp4'
    document.body.appendChild(document.createElement('div'))
    await wait()

    expect(wrapper.style.display).toBe('')
    expect(wrapper.getAttribute('data-m115-native-pc')).toBe('pc456')

    // React 复用同一行 DOM 为文件夹
    row.setAttribute('data-file-id', '999')
    row.querySelector('.file-name-responsive')!.textContent = '普通文件夹'
    document.body.appendChild(document.createElement('div'))
    await wait()

    expect(wrapper.style.display).toBe('none')
    expect(wrapper.hasAttribute('data-m115-native-pc')).toBe(false)
  })
})
