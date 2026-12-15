// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFidMapLoader } from './list-fid-map'

describe('list-fid-map 多目录 LRU 缓存', () => {
  let sendMessage: ReturnType<typeof vi.fn>

  beforeEach(() => {
    sendMessage = vi.fn(async (msg: { data: { cid: string } }) => ({
      list: [{ fid: `f_${msg.data.cid}`, pc: `pc_${msg.data.cid}` }],
    }))
    ;(globalThis as unknown as { chrome: unknown }).chrome = { runtime: { sendMessage } }
  })

  afterEach(() => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome
  })

  it('进入子目录再返回父目录 0ms 命中 LRU 缓存，不重复发送后台消息', async () => {
    const loader = createFidMapLoader(document, { maxCachedDirs: 4 })

    const c1 = await loader('C1')
    expect(c1.map.get('f_C1')).toBe('pc_C1')
    expect(sendMessage).toHaveBeenCalledTimes(1)

    // 切进子目录 C2
    const c2 = await loader('C2')
    expect(c2.map.get('f_C2')).toBe('pc_C2')
    expect(sendMessage).toHaveBeenCalledTimes(2)

    // 返回父目录 C1：直接同步命中缓存
    expect(loader.peek('C1')?.get('f_C1')).toBe('pc_C1')
    const c1Again = await loader('C1')
    expect(c1Again.map.get('f_C1')).toBe('pc_C1')
    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it('解析目录列表里的视频时长元数据，并随 LRU 缓存提供同步快路', async () => {
    sendMessage.mockImplementation(async () => ({
      list: [
        { fid: 'v1', pc: 'pc_v1', play_long: 504 },
        { fid: 'v2', pc: 'pc_v2', play_long: '65' },
        { fid: 'f1', pc: 'pc_f1' },
      ],
    }))
    const loader = createFidMapLoader(document)

    const res = await loader('C_META')
    expect(res.meta?.get('v1')?.duration).toBe(504)
    expect(res.meta?.get('v2')?.duration).toBe(65)
    expect(res.meta?.has('f1')).toBe(false)
    expect(loader.peekMeta?.('C_META')?.get('v1')?.duration).toBe(504)
    expect(loader.peekMeta?.('C_UNKNOWN')).toBeNull()
  })

  it('超出 maxCachedDirs 上限时按 LRU 淘汰最久未访问目录', async () => {
    const loader = createFidMapLoader(document, { maxCachedDirs: 2 })

    await loader('A')
    await loader('B')
    // 访问 A 刷新热度
    expect(loader.peek('A')?.get('f_A')).toBe('pc_A')
    // 加入 C 淘汰 B
    await loader('C')

    expect(loader.peek('A')?.get('f_A')).toBe('pc_A')
    expect(loader.peek('C')?.get('f_C')).toBe('pc_C')
    expect(loader.peek('B')).toBeNull()
  })
})
