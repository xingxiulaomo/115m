// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

const mockGetVideoCovers = vi.fn()
vi.mock('../../lib/videoThumbnail', () => ({
  getVideoCovers: (...args: any[]) => mockGetVideoCovers(...args),
}))

import { bindPlaylistInteractions, buildPlaylistHtml, lazyLoadPlaylistCovers, patchPlaylistDom } from './overlay-playlist'

describe('overlay playlist helpers', () => {
  let originalIO: any
  let observerCallback: any
  let observedElements: HTMLElement[] = []
  let unobservedElements: HTMLElement[] = []
  let disconnected = false

  beforeEach(() => {
    vi.useFakeTimers()
    mockGetVideoCovers.mockReset()
    observedElements = []
    unobservedElements = []
    disconnected = false

    originalIO = globalThis.IntersectionObserver
    globalThis.IntersectionObserver = class MockIntersectionObserver {
      constructor(cb: any) {
        observerCallback = cb
      }
      observe(el: any) {
        observedElements.push(el)
      }
      unobserve(el: any) {
        unobservedElements.push(el)
      }
      disconnect() {
        disconnected = true
      }
    } as any
  })

  afterEach(() => {
    vi.useRealTimers()
    globalThis.IntersectionObserver = originalIO
  })

  it('builds playlist html with active item', () => {
    const html = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: 'Test', size: '1 MB' },
    ], 'pc1')

    expect(html).toContain('data-pickcode="pc1"')
    expect(html).toContain('Test')
    expect(html).toContain('1 MB')
    expect(html).toContain('background:rgba(255,255,255,.12)')
    expect(html).toContain('data-action="move"')
    expect(html).toContain('data-action="delete"')
  })

  it('官方封面模式：有 coverUrl 直出图片，缺失则占位，不走抽帧；style/128 升至 style/256', () => {
    const html = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: '有封面', coverUrl: 'https://cdnimg.115.com/a.jpg?x-oss-process=style/128' },
      { pickCode: 'pc2', fileId: '2', name: '无参数封面', coverUrl: 'https://cdnimg.115.com/b.jpg' },
      { pickCode: 'pc3', fileId: '3', name: '没封面' },
    ], 'pc1', 'card', 'official')

    expect(html).toContain('src="https://cdnimg.115.com/a.jpg?x-oss-process=style/256"')
    expect(html).toContain('src="https://cdnimg.115.com/b.jpg"')
    expect((html.match(/m115-pl-thumb-placeholder/g) || []).length).toBe(1)
  })

  it('默认（抽帧）模式不直出官方封面，旧版行为不变', () => {
    const html = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: '有封面', coverUrl: 'https://cdnimg.115.com/a.jpg' },
    ], 'pc1')

    expect(html).not.toContain('cdnimg.115.com')
    expect(html).toContain('m115-pl-thumb-placeholder')
  })

  it('官方封面模式下 lazyLoad 不发起抽帧', () => {
    const listEl = document.createElement('div')
    listEl.innerHTML = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: 'x', duration: 100 },
    ], 'pc1', 'card', 'official')
    const dispose = lazyLoadPlaylistCovers(listEl, [
      { pickCode: 'pc1', fileId: '1', name: 'x', duration: 100 },
    ], 'official')
    expect(mockGetVideoCovers).not.toHaveBeenCalled()
    expect(observedElements.length).toBe(0)
    dispose()
  })

  it('已看完的集显示「已看完」标签、隐藏进度条', () => {
    const html = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: 'Test', watched: true, progressPercent: 52, progressSec: 22 },
    ], 'pc1')

    expect(html).toContain('已看完')
    expect(html).toContain('data-role="playlist-watched" style="margin-top:6px;display:flex')
    expect(html).toContain('data-role="playlist-progress" style="margin-top:6px;display:none')
  })

  it('未看完的集显示进度条、隐藏「已看完」标签', () => {
    const html = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: 'Test', progressPercent: 52, progressSec: 22 },
    ], 'pc1')

    expect(html).toContain('data-role="playlist-progress" style="margin-top:6px;display:flex')
    expect(html).toContain('data-role="playlist-watched" style="margin-top:6px;display:none')
  })

  it('播放列表项在元信息行显示标签状态点，多标签时首色点 + 全名提示', () => {
    const html = buildPlaylistHtml([
      {
        pickCode: 'pc1',
        fileId: '1',
        name: '带标签',
        size: '62.92MB',
        labels: [
          { id: '9', name: '停更', color: '#FFC132' },
          { id: '10', name: '追更' },
        ],
      },
      { pickCode: 'pc2', fileId: '2', name: '无标签', size: '1MB' },
    ], 'pc1')

    expect(html).toContain('data-role="playlist-label-dot"')
    expect(html).toContain('background:#FFC132;')
    expect(html).toContain('title="标签：停更、追更"')
    expect(html.match(/data-role="playlist-label-dot"/g)?.length).toBe(2)

    const compact = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: '紧凑带标签', labels: [{ id: '9', name: '停更', color: '#ccc' }] },
    ], 'pc1', 'compact')
    expect(compact).toContain('m115-pl-meta-tags')
    expect(compact).toContain('background:#ccc;')
  })

  it('patchPlaylistDom 在标签变化时同步更新状态点（不重建节点）', () => {
    const listEl = document.createElement('div')
    const items = [
      { pickCode: 'pc1', fileId: '1', name: 'Ep 1', duration: 100 },
    ]
    listEl.innerHTML = buildPlaylistHtml(items, 'pc1')
    const firstNode = listEl.querySelector('[data-pickcode="pc1"]')!
    const dot = firstNode.querySelector('[data-role="playlist-label-dot"]') as HTMLElement
    expect(dot.style.display).toBe('none')

    const nextItems = [
      { ...items[0], labels: [{ id: '9', name: '停更', color: '#FFC132' }] },
    ]
    expect(patchPlaylistDom(listEl, items, nextItems, 'pc1', 'pc1')).toBe(true)
    expect(listEl.querySelector('[data-pickcode="pc1"]')).toBe(firstNode)
    expect(dot.style.display).toBe('inline-block')
    expect(dot.title).toBe('标签：停更')

    const cleared = [{ ...nextItems[0], labels: [] }]
    expect(patchPlaylistDom(listEl, nextItems, cleared, 'pc1', 'pc1')).toBe(true)
    expect(dot.style.display).toBe('none')
    expect(dot.hasAttribute('title')).toBe(false)
  })

  it('紧凑模式下不渲染缩略图容器，且 lazyLoadPlaylistCovers 零开销直接退出', () => {
    const html = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: 'Test', size: '1 MB' },
    ], 'pc1', 'compact')

    expect(html).toContain('m115-pl-compact')
    expect(html).not.toContain('m115-pl-thumb')

    const listEl = document.createElement('div')
    listEl.innerHTML = html
    const cleanup = lazyLoadPlaylistCovers(listEl, [
      { pickCode: 'pc1', fileId: '1', name: 'Test', size: '1 MB' },
    ])
    expect(observedElements.length).toBe(0)
    cleanup()
  })

  it('进入视口时发起封面抽帧并填充图片', async () => {
    mockGetVideoCovers.mockResolvedValue([{ imgUrl: 'https://test/img1.webp', time: 10 }])

    const listEl = document.createElement('div')
    listEl.innerHTML = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: 'Ep 1', duration: 120 },
    ], 'pc1')
    document.body.appendChild(listEl)

    const items = [{ pickCode: 'pc1', fileId: '1', name: 'Ep 1', duration: 120 }]
    const cleanup = lazyLoadPlaylistCovers(listEl, items)

    const thumbEl = listEl.querySelector('.m115-pl-thumb') as HTMLElement
    expect(observedElements).toContain(thumbEl)

    // 触发进入视口
    observerCallback([{
      target: thumbEl,
      isIntersecting: true,
    }])

    await vi.runAllTimersAsync()

    expect(mockGetVideoCovers).toHaveBeenCalledWith('pc1', 120, 1)
    expect(thumbEl.innerHTML).toContain('https://test/img1.webp')
    expect(unobservedElements).toContain(thumbEl)

    cleanup()
    expect(disconnected).toBe(true)
    listEl.remove()
  })

  it('滚动期间保持静默，停止滚动防抖 250ms 后才触发当前视口抽帧', async () => {
    mockGetVideoCovers.mockResolvedValue([{ imgUrl: 'https://test/img2.webp', time: 10 }])

    const listEl = document.createElement('div')
    listEl.innerHTML = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: 'Ep 1', duration: 120 },
      { pickCode: 'pc2', fileId: '2', name: 'Ep 2', duration: 180 },
    ], 'pc1')
    document.body.appendChild(listEl)

    const items = [
      { pickCode: 'pc1', fileId: '1', name: 'Ep 1', duration: 120 },
      { pickCode: 'pc2', fileId: '2', name: 'Ep 2', duration: 180 },
    ]
    const cleanup = lazyLoadPlaylistCovers(listEl, items)

    const thumbs = listEl.querySelectorAll<HTMLElement>('.m115-pl-thumb')

    // 模拟滚动事件
    listEl.dispatchEvent(new Event('scroll'))

    // 滚动中元素进入视口
    observerCallback([{
      target: thumbs[1],
      isIntersecting: true,
    }])

    // 未到防抖时间，静默不执行
    vi.advanceTimersByTime(100)
    expect(mockGetVideoCovers).not.toHaveBeenCalled()

    // 再次滚动重置计时器
    listEl.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(150)
    expect(mockGetVideoCovers).not.toHaveBeenCalled()

    // 滚动停止满 250ms 后触发
    await vi.advanceTimersByTimeAsync(260)
    expect(mockGetVideoCovers).toHaveBeenCalledWith('pc2', 180, 1)

    cleanup()
    listEl.remove()
  })

  it('离开视口时及时撤销未完成的排队任务', async () => {
    let resolveTask: any
    mockGetVideoCovers.mockImplementation(() => new Promise((r) => { resolveTask = r }))

    const listEl = document.createElement('div')
    listEl.innerHTML = buildPlaylistHtml([
      { pickCode: 'pc1', fileId: '1', name: 'Ep 1', duration: 100 },
      { pickCode: 'pc2', fileId: '2', name: 'Ep 2', duration: 200 },
      { pickCode: 'pc3', fileId: '3', name: 'Ep 3', duration: 300 },
    ], 'pc1')
    document.body.appendChild(listEl)

    const items = [
      { pickCode: 'pc1', fileId: '1', name: 'Ep 1', duration: 100 },
      { pickCode: 'pc2', fileId: '2', name: 'Ep 2', duration: 200 },
      { pickCode: 'pc3', fileId: '3', name: 'Ep 3', duration: 300 },
    ]
    const cleanup = lazyLoadPlaylistCovers(listEl, items)
    const thumbs = listEl.querySelectorAll<HTMLElement>('.m115-pl-thumb')

    // 前两项进入视口，占满 2 个并发槽位
    observerCallback([
      { target: thumbs[0], isIntersecting: true },
      { target: thumbs[1], isIntersecting: true },
    ])

    // 第三项进入视口进入排队
    observerCallback([
      { target: thumbs[2], isIntersecting: true },
    ])

    // 第三项在排队中快速滑出视口
    observerCallback([
      { target: thumbs[2], isIntersecting: false },
    ])

    // 前面的任务完成
    resolveTask([{ imgUrl: 'https://test/1.webp', time: 10 }])
    await vi.runAllTimersAsync()

    // pc3 应该被撤销，不会再次被执行
    expect(mockGetVideoCovers).not.toHaveBeenCalledWith('pc3', 300, 1)

    cleanup()
    listEl.remove()
  })

  it('patchPlaylistDom 原地切换激活态与进度条且保留 DOM 节点，列表增删时返回 false', () => {
    const listEl = document.createElement('div')
    const items = [
      { pickCode: 'pc1', fileId: '1', name: 'Ep 1', duration: 100 },
      { pickCode: 'pc2', fileId: '2', name: 'Ep 2', duration: 200 },
    ]
    listEl.innerHTML = buildPlaylistHtml(items, 'pc1')
    const firstNode = listEl.querySelector('[data-pickcode="pc1"]')!
    const secondNode = listEl.querySelector('[data-pickcode="pc2"]')!

    const nextItems = [
      { ...items[0], watched: true },
      items[1],
    ]
    const patched = patchPlaylistDom(listEl, items, nextItems, 'pc1', 'pc2')
    expect(patched).toBe(true)
    // DOM 节点复用未重建
    expect(listEl.querySelector('[data-pickcode="pc1"]')).toBe(firstNode)
    expect(listEl.querySelector('[data-pickcode="pc2"]')).toBe(secondNode)
    expect(firstNode.classList.contains('is-active')).toBe(false)
    expect(secondNode.classList.contains('is-active')).toBe(true)
    expect((firstNode.querySelector('[data-role="playlist-watched"]') as HTMLElement).style.display).toBe('flex')

    // 列表增删时返回 false 交由全量重建
    expect(patchPlaylistDom(listEl, nextItems, [nextItems[1]], 'pc2', 'pc2')).toBe(false)
  })

  it('bindPlaylistInteractions 使用容器级事件委托，重复调用不叠发回调', () => {
    const listEl = document.createElement('div')
    const items = [
      { pickCode: 'pc1', fileId: '1', name: 'Ep 1' },
      { pickCode: 'pc2', fileId: '2', name: 'Ep 2' },
    ]
    listEl.innerHTML = buildPlaylistHtml(items, 'pc1')

    const onPlay = vi.fn()
    const onMove = vi.fn()
    const onDelete = vi.fn()

    bindPlaylistInteractions(listEl, 'pc1', items, { onPlay, onMove, onDelete })
    bindPlaylistInteractions(listEl, 'pc2', items, { onPlay, onMove, onDelete })

    ;(listEl.querySelector('[data-pickcode="pc2"]') as HTMLElement).click()
    expect(onPlay).toHaveBeenCalledTimes(1)
    expect(onPlay).toHaveBeenCalledWith('pc2', true)

    ;(listEl.querySelector('[data-pickcode="pc1"] [data-action="move"]') as HTMLElement).click()
    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onMove).toHaveBeenCalledWith(items[0])

    ;(listEl.querySelector('[data-pickcode="pc2"] [data-action="delete"]') as HTMLElement).click()
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onDelete).toHaveBeenCalledWith(items[1])
  })
})
