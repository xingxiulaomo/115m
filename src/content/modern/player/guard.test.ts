// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createOfficialVideoGuard } from './guard'

describe('官方播放器压制器', () => {
  let root: HTMLElement
  let ours: HTMLVideoElement
  let official: HTMLVideoElement

  beforeEach(() => {
    document.body.innerHTML = ''
    root = document.createElement('div')
    root.id = 'player-root'
    ours = document.createElement('video')
    root.appendChild(ours)
    document.body.appendChild(root)
    official = document.createElement('video')
    document.body.appendChild(official)
  })

  it('不触碰覆盖层内的播放器 video', () => {
    const ourPause = vi.spyOn(ours, 'pause')
    const officialPause = vi.spyOn(official, 'pause')

    const guard = createOfficialVideoGuard(document, root)
    ours.dispatchEvent(new Event('play'))
    official.dispatchEvent(new Event('play'))

    expect(ourPause).not.toHaveBeenCalled()
    expect(officialPause).toHaveBeenCalled()
    guard.destroy()
  })

  it('释放流只清官方 video 的 src', () => {
    ours.setAttribute('src', 'blob:ours')
    official.setAttribute('src', 'blob:official')

    const guard = createOfficialVideoGuard(document, root)
    guard.releaseStreams()

    expect(ours.hasAttribute('src')).toBe(true)
    expect(official.hasAttribute('src')).toBe(false)
    guard.destroy()
  })

  it('失败兜底 restore 后不再拦截官方 play', () => {
    const guard = createOfficialVideoGuard(document, root)
    guard.restore()

    const officialPause = vi.spyOn(official, 'pause')
    official.dispatchEvent(new Event('play'))
    expect(officialPause).not.toHaveBeenCalled()
    guard.destroy()
  })

  it('播放器覆盖层内部 DOM 变动不触发全文档扫描，外部新增 video 立即压制', async () => {
    const guard = createOfficialVideoGuard(document, root)
    const querySpy = vi.spyOn(document, 'querySelectorAll')
    querySpy.mockClear()

    // 播放器自身 UI 更新（位于 root 内部）
    const uiChild = document.createElement('div')
    root.appendChild(uiChild)
    await Promise.resolve()
    expect(querySpy).not.toHaveBeenCalled()

    // 官方 React 在覆盖层外挂载新 video
    const wrapper = document.createElement('div')
    const newOfficial = document.createElement('video')
    const pauseSpy = vi.spyOn(newOfficial, 'pause')
    Object.defineProperty(newOfficial, 'paused', { value: false, configurable: true })
    wrapper.appendChild(newOfficial)
    document.body.appendChild(wrapper)
    await Promise.resolve()

    expect(pauseSpy).toHaveBeenCalled()
    guard.destroy()
  })
})
