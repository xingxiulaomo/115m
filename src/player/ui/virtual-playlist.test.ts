// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockGetVideoCovers = vi.fn()
const mockPeekCachedCovers = vi.fn()

vi.mock('../../lib/videoThumbnail', () => ({
  getVideoCovers: (...args: unknown[]) => mockGetVideoCovers(...args),
  peekCachedCovers: (...args: unknown[]) => mockPeekCachedCovers(...args),
  isM3u8Unavailable: () => false,
}))

import type { OverlayPlaylistItem } from '../types/overlay-types'
import {
  ESTIMATED_CARD_HEIGHT,
  VirtualPlaylistView,
  computeVisibleWindow,
} from './virtual-playlist'

function makeItems(count: number): OverlayPlaylistItem[] {
  return Array.from({ length: count }, (_, i) => ({
    pickCode: `pc-${i}`,
    fileId: `fid-${i}`,
    name: `Episode ${i + 1}`,
    size: '1.2 GB',
    duration: 1800,
    coverUrl: `https://cdnimg.115.com/cover-${i}.jpg`,
  }))
}

describe('computeVisibleWindow 虚拟窗口数学计算', () => {
  it('空列表返回空区间与 0 高度', () => {
    expect(computeVisibleWindow({
      itemCount: 0,
      scrollTop: 0,
      viewportHeight: 600,
      getItemHeight: () => 86,
      gap: 6,
    })).toEqual({
      start: 0,
      end: -1,
      topHeight: 0,
      bottomHeight: 0,
      totalHeight: 0,
    })
  })

  it('2000 条列表在顶部、中部、底部都能精准切窗且高度守恒', () => {
    const gap = 6
    const h = 86
    const count = 2000
    const expectedTotal = count * h + (count - 1) * gap

    const topWin = computeVisibleWindow({
      itemCount: count,
      scrollTop: 0,
      viewportHeight: 600,
      getItemHeight: () => h,
      gap,
      overscan: 4,
    })
    expect(topWin.start).toBe(0)
    expect(topWin.topHeight).toBe(0)
    expect(topWin.end).toBeLessThan(20)
    expect(topWin.bottomHeight).toBeGreaterThan(0)
    expect(topWin.totalHeight).toBe(expectedTotal)

    // 滚到第 1000 项附近
    const midScroll = 1000 * (h + gap)
    const midWin = computeVisibleWindow({
      itemCount: count,
      scrollTop: midScroll,
      viewportHeight: 600,
      getItemHeight: () => h,
      gap,
      overscan: 4,
    })
    expect(midWin.start).toBe(996)
    expect(midWin.end).toBeGreaterThanOrEqual(1007)
    expect(midWin.end - midWin.start + 1).toBeLessThan(25)
    expect(midWin.topHeight).toBeGreaterThan(0)
    expect(midWin.bottomHeight).toBeGreaterThan(0)

    // 滚到最底部
    const bottomWin = computeVisibleWindow({
      itemCount: count,
      scrollTop: expectedTotal,
      viewportHeight: 600,
      getItemHeight: () => h,
      gap,
      overscan: 4,
    })
    expect(bottomWin.end).toBe(count - 1)
    expect(bottomWin.bottomHeight).toBe(0)
    expect(bottomWin.topHeight).toBeGreaterThan(0)
  })
})

describe('VirtualPlaylistView 虚拟滚动与节点复用', () => {
  let listEl: HTMLDivElement

  beforeEach(() => {
    mockGetVideoCovers.mockReset()
    mockPeekCachedCovers.mockReset().mockResolvedValue([])
    listEl = document.createElement('div')
    Object.defineProperty(listEl, 'clientHeight', { value: 500, configurable: true })
    document.body.appendChild(listEl)
  })

  afterEach(() => {
    listEl.remove()
  })

  it('≤ 阈值时保持普通全量渲染，不启用虚拟 Spacer', () => {
    const view = new VirtualPlaylistView({
      listEl,
      handlers: { onPlay: vi.fn(), onMove: vi.fn(), onDelete: vi.fn() },
    })
    const items = makeItems(30)
    view.update(items, 'pc-5', 'card', 'official')

    expect(view.virtualActive).toBe(false)
    expect(listEl.querySelectorAll('.m115-pl-item')).toHaveLength(30)
    expect(listEl.querySelector('[data-role="playlist-spacer-top"]')).toBeNull()
    view.destroy()
  })

  it('2000 集超大目录启用虚拟滚动：只挂载可见窗口约 20 个卡片，并精准定位第 1500 集', () => {
    const onPlay = vi.fn()
    const onMove = vi.fn()
    const onDelete = vi.fn()
    const view = new VirtualPlaylistView({
      listEl,
      handlers: { onPlay, onMove, onDelete },
      overscan: 4,
    })
    const items = makeItems(2000)
    view.update(items, 'pc-1500', 'card', 'official')

    expect(view.virtualActive).toBe(true)
    const mounted = listEl.querySelectorAll('.m115-pl-item')
    expect(mounted.length).toBeGreaterThan(8)
    expect(mounted.length).toBeLessThan(30)

    // 第 1500 集已滚入并激活
    const activeNode = listEl.querySelector<HTMLElement>('[data-pickcode="pc-1500"]')
    expect(activeNode).not.toBeNull()
    expect(activeNode?.classList.contains('is-active')).toBe(true)
    expect(listEl.scrollTop).toBeGreaterThan(1000 * ESTIMATED_CARD_HEIGHT)

    // 容器委托点击第 1500 集的播放 / 移动 / 删除按钮均准确路由
    activeNode!.click()
    expect(onPlay).toHaveBeenCalledWith('pc-1500', true)
    activeNode!.querySelector<HTMLElement>('[data-action="move"]')!.click()
    expect(onMove).toHaveBeenCalledWith(items[1500])
    activeNode!.querySelector<HTMLElement>('[data-action="delete"]')!.click()
    expect(onDelete).toHaveBeenCalledWith(items[1500])

    // 官方封面模式绝不触发抽帧
    expect(mockGetVideoCovers).not.toHaveBeenCalled()
    expect(mockPeekCachedCovers).not.toHaveBeenCalled()
    view.destroy()
  })

  it('小幅滚动复用留在窗口内的 DOM 节点（零闪烁），切集与进度回写原地增量更新', () => {
    const view = new VirtualPlaylistView({
      listEl,
      handlers: { onPlay: vi.fn(), onMove: vi.fn(), onDelete: vi.fn() },
      overscan: 4,
    })
    const items = makeItems(500)
    view.update(items, 'pc-0', 'card', 'official')

    const keptNodeBefore = listEl.querySelector<HTMLElement>('[data-pickcode="pc-6"]')!
    expect(keptNodeBefore).not.toBeNull()

    // 向下滚动 2 行的距离并触发窗口更新
    listEl.scrollTop = 2 * (ESTIMATED_CARD_HEIGHT + 6)
    view.renderWindow()

    // pc-6 仍在窗口中，DOM 节点引用完全复用未重建
    const keptNodeAfter = listEl.querySelector<HTMLElement>('[data-pickcode="pc-6"]')!
    expect(keptNodeAfter).toBe(keptNodeBefore)

    // 原地切集到 pc-6 并给 pc-5 回写已看完
    const updated = items.slice()
    updated[5] = { ...updated[5], watched: true }
    view.update(updated, 'pc-6', 'card', 'official')

    expect(listEl.querySelector<HTMLElement>('[data-pickcode="pc-6"]')).toBe(keptNodeBefore)
    expect(keptNodeBefore.classList.contains('is-active')).toBe(true)
    const ep5Watched = listEl.querySelector<HTMLElement>('[data-pickcode="pc-5"] [data-role="playlist-watched"]')
    expect(ep5Watched?.style.display).toBe('flex')

    view.destroy()
  })

  it('旧版抽帧模式（frame）：滑出虚拟窗口的排队任务及时撤销，不抢占并发槽位', async () => {
    let resolveFirst!: (v: unknown) => void
    mockGetVideoCovers.mockImplementation(() => new Promise((r) => { resolveFirst = r }))

    const view = new VirtualPlaylistView({
      listEl,
      handlers: { onPlay: vi.fn(), onMove: vi.fn(), onDelete: vi.fn() },
      threshold: 10,
      overscan: 1,
    })
    const items = makeItems(40)
    view.update(items, 'pc-0', 'card', 'frame')

    // 初始窗口排了多个任务（前 2 个运行中，其余排队）
    expect(mockGetVideoCovers).toHaveBeenCalledTimes(2)

    // 快速滚到第 35 集，原窗口的排队任务全部撤销
    listEl.scrollTop = 35 * (ESTIMATED_CARD_HEIGHT + 6)
    view.renderWindow()

    resolveFirst([{ imgUrl: 'https://test/a.webp', time: 10 }])
    await Promise.resolve()

    // 不会去抽已经滑出视口的 pc-5
    expect(mockGetVideoCovers).not.toHaveBeenCalledWith('pc-5', 1800, 1)
    view.destroy()
  })
})
