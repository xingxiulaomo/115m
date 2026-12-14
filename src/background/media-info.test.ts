// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handleFetchPlaylist, invalidatePlaylistCache } from './media-info'

const mockPlaylist = {
  state: true,
  data: [{ pick_code: 'pc1', name: 'A' }, { pick_code: 'pc2', name: 'B' }],
  path: [{ cid: 'C1', name: '根目录' }],
}

vi.mock('../platform/115/main-world', () => ({
  query115Tabs: vi.fn(async () => [{ id: 7 }]),
}))

vi.mock('../platform/115/file-actions', () => ({
  fetchVideoInfoByPickCode: vi.fn(async () => ({ state: true, parent_id: 'C9' })),
  fetchPlaylistIn115Page: vi.fn(),
}))

import { fetchPlaylistIn115Page } from '../platform/115/file-actions'
import { query115Tabs } from '../platform/115/main-world'

describe('handleFetchPlaylist 缓存', () => {
  beforeEach(() => {
    invalidatePlaylistCache()
    vi.mocked(fetchPlaylistIn115Page).mockReset()
    vi.mocked(fetchPlaylistIn115Page).mockResolvedValue(mockPlaylist as never)
    vi.mocked(query115Tabs).mockReset()
    vi.mocked(query115Tabs).mockResolvedValue([{ id: 7 }] as never)
  })

  it('相同 cid 在 TTL 内复用缓存，不重复请求', async () => {
    const message = { type: 'FETCH_PLAYLIST', data: { cid: 'C1' } } as never

    const first = await handleFetchPlaylist(message)
    expect(first.list).toHaveLength(2)
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(1)

    const second = await handleFetchPlaylist(message)
    expect(second.list).toHaveLength(2)
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(1)
  })

  it('无 cid 时通过 pickCode 推导 cid 并缓存', async () => {
    const message = { type: 'FETCH_PLAYLIST', data: { pickCode: 'pc1' } } as never

    const first = await handleFetchPlaylist(message)
    expect(first.list).toHaveLength(2)
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(1)

    await handleFetchPlaylist({ type: 'FETCH_PLAYLIST', data: { cid: 'C9' } } as never)
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(1)
  })

  it('pathOnly：只拉 1 条、只返回 path，且不进缓存', async () => {
    const message = { type: 'FETCH_PLAYLIST', data: { cid: 'C7', pathOnly: true } } as never

    const first = await handleFetchPlaylist(message)
    expect(fetchPlaylistIn115Page).toHaveBeenCalledWith(7, 'C7', false, true)
    expect(first.list).toEqual([])
    expect(first.path).toEqual([{ cid: 'C1', name: '根目录' }])

    // 不进缓存：同样的 cid 再要一次仍会打接口
    await handleFetchPlaylist(message)
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(2)

    // 不污染正常播放列表缓存
    await handleFetchPlaylist({ type: 'FETCH_PLAYLIST', data: { cid: 'C7' } } as never)
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(3)
  })

  it('优先复用 sender.tab.id（非 discarded 且属 115 域），无需遍历全部标签页', async () => {
    const sender = { tab: { id: 88, url: 'https://115.com/storage/allfiles', discarded: false } } as chrome.runtime.MessageSender
    await handleFetchPlaylist({ type: 'FETCH_PLAYLIST', data: { cid: 'C_SENDER' } } as never, sender)

    expect(query115Tabs).not.toHaveBeenCalled()
    expect(fetchPlaylistIn15OrSpy()).toBe(88)
  })

  it('并发请求同一 cid 只触发 1 次主世界脚本，invalidatePlaylistCache 后重新拉取', async () => {
    let resolveApi!: (v: unknown) => void
    vi.mocked(fetchPlaylistIn115Page).mockImplementationOnce(() => new Promise((r) => { resolveApi = r }) as never)

    const p1 = handleFetchPlaylist({ type: 'FETCH_PLAYLIST', data: { cid: 'C_CONCURRENT' } } as never)
    const p2 = handleFetchPlaylist({ type: 'FETCH_PLAYLIST', data: { cid: 'C_CONCURRENT' } } as never)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(1)

    resolveApi(mockPlaylist)
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.list).toHaveLength(2)
    expect(r2.list).toHaveLength(2)

    invalidatePlaylistCache('C_CONCURRENT')
    await handleFetchPlaylist({ type: 'FETCH_PLAYLIST', data: { cid: 'C_CONCURRENT' } } as never)
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(2)
  })

  it('缓存超过 20 条上限时按 LRU 淘汰最旧目录', async () => {
    for (let i = 0; i < 21; i++) {
      await handleFetchPlaylist({ type: 'FETCH_PLAYLIST', data: { cid: `LRU_${i}` } } as never)
    }
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(21)

    // 仍在缓存内的 LRU_20 命中缓存
    await handleFetchPlaylist({ type: 'FETCH_PLAYLIST', data: { cid: 'LRU_20' } } as never)
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(21)

    // 最旧的 LRU_0 已被淘汰，再次请求会重新拉取
    await handleFetchPlaylist({ type: 'FETCH_PLAYLIST', data: { cid: 'LRU_0' } } as never)
    expect(fetchPlaylistIn115Page).toHaveBeenCalledTimes(22)
  })
})

function fetchPlaylistIn15OrSpy() {
  return vi.mocked(fetchPlaylistIn115Page).mock.calls[0]?.[0]
}
