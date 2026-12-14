// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { collectImageEntries, initModernImageViewer } from './index'

/**
 * jsdom 下没有 localStorage，设置仓库读不到真实值，所以这里直接替换 settings 模块，
 * 用一个可控的开关驱动 init/stop 两条路径。
 */
const fake = vi.hoisted(() => {
  const state = { imageViewer: true }
  const listeners = new Set<(settings: { imageViewer: boolean }) => void>()
  return { state, listeners }
})

vi.mock('../settings', () => ({
  getModernSettings: () => ({ imageViewer: fake.state.imageViewer }),
  subscribeModernSettings: (fn: (settings: { imageViewer: boolean }) => void) => {
    fake.listeners.add(fn)
    return () => { fake.listeners.delete(fn) }
  },
}))

function setImageViewer(value: boolean) {
  fake.state.imageViewer = value
  fake.listeners.forEach(fn => fn({ imageViewer: value }))
}

const THUMB = 'https://thumb.115.com/thumb/AA/BB_100?s=1&t=2'

function row(html: string, fileId = '1'): HTMLElement {
  const el = document.createElement('div')
  el.className = 'file-list-item'
  el.setAttribute('data-file-id', fileId)
  el.innerHTML = html
  return el
}

function imageRow(fileId = '1', name = 'a.jpg'): HTMLElement {
  return row(`<div class="flex-shrink-0 w-10"><img src="${THUMB}" alt="${name}"></div>
    <div class="file-name-responsive">${name}</div>`, fileId)
}

function folderRow(fileId = '9'): HTMLElement {
  return row(`<div class="flex-shrink-0 w-10">
      <div class="w-8 h-8 relative">
        <img src="/icons/types/folder.svg">
        <div class="absolute"><div class="absolute"></div><div class="absolute"></div>
          <div class="absolute"><img src="${THUMB}"></div></div>
      </div>
    </div>
    <div class="file-name-responsive">某个文件夹</div>`, fileId)
}

beforeEach(() => {
  document.body.innerHTML = ''
  fake.state.imageViewer = true
  fake.listeners.clear()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('collectImageEntries', () => {
  it('收图片行，排除文件夹行（卡面封面也是 thumb 服务）', () => {
    document.body.appendChild(imageRow('1', 'a.jpg'))
    document.body.appendChild(folderRow('9'))
    document.body.appendChild(imageRow('2', 'b.png'))

    const entries = collectImageEntries(document)
    expect(entries.map(e => e.fileId)).toEqual(['1', '2'])
    expect(entries[0].thumbUrl).toContain('thumb.115.com')
  })

  it('双层同名行按 fileId 去重', () => {
    const outer = imageRow('1')
    const inner = imageRow('1')
    outer.appendChild(inner)
    document.body.appendChild(outer)

    expect(collectImageEntries(document)).toHaveLength(1)
  })

  it('没有名字文本时回退到图片 alt', () => {
    document.body.appendChild(row(`<div class="flex-shrink-0 w-10">
      <img src="${THUMB}" alt="来自alt.jpg"></div>`))
    expect(collectImageEntries(document)[0].title).toBe('来自alt.jpg')
  })

  it('视频行（cdnimg 封面）不会被当成图片', () => {
    document.body.appendChild(row(`<div class="flex-shrink-0 w-10">
      <img src="https://cdnimg.115.com/cover.jpg"></div><div class="file-name-responsive">v.mp4</div>`))
    expect(collectImageEntries(document)).toHaveLength(0)
  })

  it('还没生成云端封面的视频（封面也走 thumb）仍算视频，不算图片', () => {
    document.body.appendChild(row(`<div class="flex-shrink-0 w-10">
      <img src="${THUMB}"></div><div class="file-name-responsive">v.mp4</div>`))
    expect(collectImageEntries(document)).toHaveLength(0)
  })

  it('隐藏扩展名的视频靠类型列判定', () => {
    document.body.appendChild(row(`<div class="flex-shrink-0 w-10">
      <img src="${THUMB}"></div>
      <div class="file-name-responsive">一个新视频</div>
      <div class="file-info-responsive">MP4 视频</div>`))
    expect(collectImageEntries(document)).toHaveLength(0)
  })
})

describe('initModernImageViewer 点击接管', () => {
  it('点缩略图打开 115m 查看器（渐进模式），并拦掉原生那层监听', () => {
    document.body.appendChild(imageRow('1', 'a.jpg'))

    let bubbled = false
    document.addEventListener('click', () => { bubbled = true })

    const dispose = initModernImageViewer(document)
    const img = document.querySelector('img') as HTMLImageElement
    img.click()

    // capture 阶段已被 stopImmediatePropagation 截断，原生监听收不到这次点击
    expect(bubbled).toBe(false)
    const overlay = document.querySelector('.m115-viewer')
    expect(overlay?.classList.contains('active')).toBe(true)
    expect(document.querySelectorAll('.m115-viewer-layer')).toHaveLength(3)
    expect(document.querySelector('.m115-viewer-title')?.textContent).toContain('1 / 1')

    dispose()
  })

  it('点文件夹放行（不打开查看器）', () => {
    document.body.appendChild(folderRow('9'))

    const dispose = initModernImageViewer(document)
    ;(document.querySelector('img[src*="thumb.115.com"]') as HTMLImageElement).click()

    expect(document.querySelector('.m115-viewer')).toBeNull()
    dispose()
  })

  it('点视频缩略图放行（不打开查看器，交给原生播放）', () => {
    document.body.appendChild(row(`<div class="flex-shrink-0 w-10">
      <img src="${THUMB}"></div><div class="file-name-responsive">v.mp4</div>`))

    const dispose = initModernImageViewer(document)
    ;(document.querySelector('img') as HTMLImageElement).click()

    expect(document.querySelector('.m115-viewer')).toBeNull()
    dispose()
  })

  it('开关关闭时完全不接管', () => {
    fake.state.imageViewer = false
    document.body.appendChild(imageRow('1'))

    const dispose = initModernImageViewer(document)
    ;(document.querySelector('img') as HTMLImageElement).click()

    expect(document.querySelector('.m115-viewer')).toBeNull()
    dispose()
  })

  it('清理后遮罩被移除、再点不再打开', () => {
    document.body.appendChild(imageRow('1'))
    const dispose = initModernImageViewer(document)

    ;(document.querySelector('img') as HTMLImageElement).click()
    expect(document.querySelector('.m115-viewer')).not.toBeNull()

    dispose()
    expect(document.querySelector('.m115-viewer')).toBeNull()

    ;(document.querySelector('img') as HTMLImageElement).click()
    expect(document.querySelector('.m115-viewer')).toBeNull()
  })

  it('点文件名同样接管（原生点名字会开原生看图器）', () => {
    document.body.appendChild(imageRow('1', 'a.jpg'))

    const dispose = initModernImageViewer(document)
    const nameEl = document.querySelector('.file-name-responsive') as HTMLElement
    nameEl.click()

    expect(document.querySelector('.m115-viewer')?.classList.contains('active')).toBe(true)
    dispose()
  })

  it('pointerdown 阶段就掐断，原生看图器来不及启动', () => {
    document.body.appendChild(imageRow('1', 'a.jpg'))

    let pageGotPointerDown = false
    document.addEventListener('pointerdown', () => { pageGotPointerDown = true })

    const dispose = initModernImageViewer(document)
    ;(document.querySelector('img') as HTMLImageElement)
      .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))

    expect(pageGotPointerDown).toBe(false)
    dispose()
  })

  it('openNativeImageViewer 带标记，绕过我们自己的接管', async () => {
    document.body.appendChild(imageRow('1', 'a.jpg'))
    const dispose = initModernImageViewer(document)

    const { openNativeImageViewer } = await import('./index')
    openNativeImageViewer(document.querySelector('[data-file-id]') as HTMLElement)

    // 交给原生：我们这边不打开
    expect(document.querySelector('.m115-viewer')).toBeNull()
    dispose()
  })

  it('Ctrl+点击不接管', () => {
    document.body.appendChild(imageRow('1'))
    const dispose = initModernImageViewer(document)

    ;(document.querySelector('img') as HTMLImageElement)
      .dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))

    expect(document.querySelector('.m115-viewer')).toBeNull()
    dispose()
  })

  it('打开过查看器后关闭开关，遮罩被销毁', () => {
    document.body.appendChild(imageRow('1'))
    const dispose = initModernImageViewer(document)

    ;(document.querySelector('img') as HTMLImageElement).click()
    expect(document.querySelector('.m115-viewer')).not.toBeNull()

    setImageViewer(false)
    expect(document.querySelector('.m115-viewer')).toBeNull()
    dispose()
  })

  it('删除图片时不直接 remove() 新版 React 列表行，且带防重入保护', async () => {
    let resolveDelete!: (val: { ok: boolean }) => void
    const sendMessageSpy = vi.fn().mockImplementation(() => new Promise((resolve) => {
      resolveDelete = resolve
    }))
    const origChrome = (globalThis as any).chrome
    ;(globalThis as any).chrome = {
      runtime: { sendMessage: sendMessageSpy },
    }

    const row1 = imageRow('f-1', 'a.jpg')
    const row2 = imageRow('f-2', 'b.jpg')
    document.body.appendChild(row1)
    document.body.appendChild(row2)

    const dispose = initModernImageViewer(document)
    try {
      ;(row1.querySelector('img') as HTMLImageElement).click()
      const deleteBtn = document.querySelector('.m115-viewer-frame-delete') as HTMLButtonElement
      expect(deleteBtn).not.toBeNull()

      // 连点两次只发一次 DELETE_FILE
      deleteBtn.click()
      deleteBtn.click()
      expect(sendMessageSpy).toHaveBeenCalledTimes(1)
      expect(sendMessageSpy).toHaveBeenCalledWith({
        type: 'DELETE_FILE',
        data: { fileId: 'f-1', parentId: '', pickCode: '' },
      })

      resolveDelete({ ok: true })
      await new Promise(resolve => setTimeout(resolve, 0))

      // 列表行 DOM 保留给 React 虚拟列表自己刷新，不被强行拆树
      expect(row1.isConnected).toBe(true)
      // 查看器内部已切到下一张
      expect(document.querySelector('.m115-viewer-title')?.textContent).toContain('b.jpg')
    }
    finally {
      dispose()
      ;(globalThis as any).chrome = origChrome
    }
  })
})
