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
