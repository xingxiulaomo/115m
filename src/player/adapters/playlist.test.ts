// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { callBridgeSpy, fetchPlaylistResponseSpy } = vi.hoisted(() => ({
  callBridgeSpy: vi.fn(),
  fetchPlaylistResponseSpy: vi.fn(),
}))

vi.mock('../runtime/bridge-client', () => ({
  callExtensionBridge: (...args: unknown[]) => callBridgeSpy(...args),
}))

vi.mock('../services/player-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/player-api')>()
  return {
    ...actual,
    fetchPlaylistResponse: (...args: unknown[]) => fetchPlaylistResponseSpy(...args),
  }
})

import { applyPlaylistProgressMap, fetchPlaylistProgressMap, loadPlaylist } from './playlist'
import type { OverlayPlaylistItem } from '../types/overlay-types'

describe('playlist 适配层零阻塞加载与进度增量合并', () => {
  beforeEach(() => {
    callBridgeSpy.mockReset()
    fetchPlaylistResponseSpy.mockReset()
  })

  it('loadPlaylist 直接返回规范化列表与路径，开播不发 GET_NATIVE_HISTORY_MAP', async () => {
    fetchPlaylistResponseSpy.mockResolvedValue({
      list: [
        { pc: 'p1', fid: 'f1', n: 'ep1.mp4', s: 1024, play_long: 120 },
        { pc: 'p2', fid: 'f2', n: 'ep2.mp4', s: 2048, play_long: 180 },
      ],
      path: [{ cid: 'c1', name: '剧集' }],
    })

    const loaded = await loadPlaylist('c1', 'p1')
    expect(loaded.items.map(i => i.pickCode)).toEqual(['p1', 'p2'])
    expect(loaded.path).toEqual([{ cid: 'c1', name: '剧集' }])
    expect(callBridgeSpy).not.toHaveBeenCalled()
  })

  it('fetchPlaylistProgressMap 空入参短路，非空去重后通过 bridge 查询', async () => {
    expect(await fetchPlaylistProgressMap([])).toEqual({})
    expect(callBridgeSpy).not.toHaveBeenCalled()

    callBridgeSpy.mockResolvedValue({ p1: { currentTime: 30, watchEnd: false } })
    const res = await fetchPlaylistProgressMap(['p1', '', 'p1', 'p2'])
    expect(res).toEqual({ p1: { currentTime: 30, watchEnd: false } })
    expect(callBridgeSpy).toHaveBeenCalledWith({
      type: 'GET_NATIVE_HISTORY_MAP',
      data: { pickCodes: ['p1', 'p2'], shareId: '0' },
    })
  })

  it('applyPlaylistProgressMap 仅在状态变化时返回新数组，无变化保持引用不变', () => {
    const items: OverlayPlaylistItem[] = [
      { pickCode: 'p1', fileId: 'f1', name: '1.mp4', size: '1MB', cid: 'c1', duration: 200 },
      { pickCode: 'p2', fileId: 'f2', name: '2.mp4', size: '1MB', cid: 'c1', duration: 200 },
      { pickCode: 'p3', fileId: 'f3', name: '3.mp4', size: '1MB', cid: 'c1', duration: 200 },
    ]

    const first = applyPlaylistProgressMap(items, {
      p1: { currentTime: 50, watchEnd: false },
      p2: { currentTime: 0, watchEnd: true },
    })
    expect(first.changed).toBe(true)
    expect(first.items[0].progressSec).toBe(50)
    expect(first.items[0].progressPercent).toBe(25)
    expect(first.items[1].watched).toBe(true)
    expect(first.items[2]).toBe(items[2])

    // 再次合并相同结果：保持数组和元素引用不变
    const second = applyPlaylistProgressMap(first.items, {
      p1: { currentTime: 50, watchEnd: false },
      p2: { currentTime: 0, watchEnd: true },
    })
    expect(second.changed).toBe(false)
    expect(second.items).toBe(first.items)
  })
})
