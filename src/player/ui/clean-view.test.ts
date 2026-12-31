// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountCleanView } from './clean-view'
import { createContentStore } from '../state/content-state'
import { Store } from '../state/store'
import { initialPlayerState } from '../state/player-state'

let originalIO: typeof IntersectionObserver | undefined

beforeEach(() => {
  originalIO = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class MockIntersectionObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver
})

function setup() {
  const container = document.createElement('div')
  const playerEl = document.createElement('div')
  document.body.appendChild(container)
  container.appendChild(playerEl)

  const content = createContentStore()
  content.set({ pickCode: 'p1', title: '测试标题', mode: 'sequence' })

  const toggle = vi.fn()
  const core = {
    store: new Store({ ...initialPlayerState }),
    getVideoElement: () => playerEl,
    setRate: vi.fn(),
    setVolume: vi.fn(),
    toggle,
    toggleMute: vi.fn(),
  } as any
  const subtitles = { getTextAt: () => '' } as any

  const view = mountCleanView({ container, playerEl, core, content, subtitles })
  return { container, toggle, view, content }
}

/** 模拟用户拖选标题文字（真实场景：标题是播放器里唯一 user-select: text 的文字） */
function selectTitleText(container: HTMLElement): void {
  const titleEl = container.querySelector('.m115-v2-title-text') as HTMLElement | null
  expect(titleEl).toBeTruthy()
  const range = document.createRange()
  range.selectNodeContents(titleEl as HTMLElement)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
  expect(selection?.toString()).not.toBe('')
}

function clickSurface(container: HTMLElement): void {
  const pane = container.querySelector('.m115-v2-player-pane') as HTMLElement
  pane.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  pane.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
}

let destroy: (() => void) | null = null

afterEach(() => {
  destroy?.()
  destroy = null
  window.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
  if (originalIO) globalThis.IntersectionObserver = originalIO
  else delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver
})

describe('播放器画面点击 / 文字选区', () => {
  it('选中标题文字后点击画面：清掉选区并切换播放/暂停', () => {
    const { container, toggle, view } = setup()
    destroy = view.destroy

    selectTitleText(container)
    clickSurface(container)

    expect(window.getSelection()?.toString()).toBe('')
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it('本次手势里拖出新选区时仍不切换（防止拖选误触暂停）', () => {
    const { container, toggle, view } = setup()
    destroy = view.destroy

    selectTitleText(container)
    const pane = container.querySelector('.m115-v2-player-pane') as HTMLElement
    // mousedown 先清掉旧选区，随后模拟本次拖选产生新选区，click 应被选区守卫拦下
    pane.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    selectTitleText(container)
    pane.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))

    expect(toggle).not.toHaveBeenCalled()
  })

  it('点击顶栏等控件区域不切换播放', () => {
    const { container, toggle, view } = setup()
    destroy = view.destroy

    const topBar = container.querySelector('.m115-v2-top-bar') as HTMLElement
    topBar.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    topBar.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))

    expect(toggle).not.toHaveBeenCalled()
  })
})

describe('播放器标题标签状态点', () => {
  it('当前视频有标签时在大小胶囊后显示状态点，清空标签后隐藏', () => {
    const { container, view, content } = setup()
    destroy = view.destroy

    const dot = container.querySelector('[data-role="current-label-dot"]') as HTMLElement
    expect(dot.style.display).toBe('none')

    content.set({
      pickCode: 'p1',
      fileSize: '62.92MB',
      playlist: [{
        pickCode: 'p1',
        fileId: '1',
        name: '测试标题',
        labels: [
          { id: '9', name: '停更', color: '#FFC132' },
          { id: '10', name: '追更' },
        ],
      }],
    })
    expect(dot.style.display).toBe('inline-block')
    expect(dot.title).toBe('标签：停更、追更')
    expect(dot.previousElementSibling?.classList.contains('m115-v2-badge-size')).toBe(true)

    content.set({
      playlist: [{
        pickCode: 'p1',
        fileId: '1',
        name: '测试标题',
        labels: [],
      }],
    })
    expect(dot.style.display).toBe('none')
    expect(dot.hasAttribute('title')).toBe(false)
  })
})
