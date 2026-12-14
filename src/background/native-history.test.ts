import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getNativeHistoryMap, MAX_HISTORY_MAP_BATCH, parseNativeRecord, setNativeHistory } from './native-history'

vi.mock('../lib/promise', () => ({
  fetchWithTimeout: vi.fn(),
}))

import { fetchWithTimeout } from '../lib/promise'

describe('parseNativeRecord 多形状解析', () => {
  it('解析完整记录', () => {
    expect(parseNativeRecord({ pick_code: 'pc1', time: 123, watch_end: true }, 'pc1')).toEqual({
      pickCode: 'pc1',
      currentTime: 123,
      watchEnd: true,
    })
  })

  it('time 支持字符串', () => {
    expect(parseNativeRecord({ time: '45.5' }, 'pc1')?.currentTime).toBe(45.5)
  })

  it('watch_end 支持数字/字符串/缺省', () => {
    expect(parseNativeRecord({ watch_end: 1 }, 'pc1')?.watchEnd).toBe(true)
    expect(parseNativeRecord({ watch_end: '1' }, 'pc1')?.watchEnd).toBe(true)
    expect(parseNativeRecord({ watch_end: 0 }, 'pc1')?.watchEnd).toBe(false)
    expect(parseNativeRecord({}, 'pc1')?.watchEnd).toBe(false)
  })

  it('pick_code 缺失时回退 fallbackPickCode', () => {
    expect(parseNativeRecord({ time: 5 }, 'fallback')?.pickCode).toBe('fallback')
  })

  it('undefined 输入返回 null', () => {
    expect(parseNativeRecord(undefined, 'pc1')).toBeNull()
  })

  it('非法 time 返回 null', () => {
    expect(parseNativeRecord({ time: 'abc' }, 'pc1')).toBeNull()
  })
})

describe('setNativeHistory 上报 watch_end', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  function mockOk() {
    vi.mocked(fetchWithTimeout).mockResolvedValue({
      ok: true,
      json: async () => ({ state: true }),
    } as any)
  }

  it('播完上报 time=0 + definition=1 + watch_end=1（官方终态）', async () => {
    mockOk()
    await setNativeHistory({ pickCode: 'pc1', currentTime: 3600, watchEnd: true })
    const init = vi.mocked(fetchWithTimeout).mock.calls[0][1] as RequestInit
    const body = init.body as URLSearchParams
    expect(body.get('watch_end')).toBe('1')
    expect(body.get('time')).toBe('0')
    expect(body.get('definition')).toBe('1')
    expect(body.get('op')).toBe('update')
  })

  it('观看中心跳不带 watch_end 字段（对齐官方，服务端缺省=未看完）', async () => {
    mockOk()
    await setNativeHistory({ pickCode: 'pc1', currentTime: 120, watchEnd: false })
    const init = vi.mocked(fetchWithTimeout).mock.calls[0][1] as RequestInit
    const body = init.body as URLSearchParams
    expect(body.get('watch_end')).toBeNull()
    expect(body.get('time')).toBe('120')
    expect(body.get('definition')).toBe('0')
  })
})

describe('getNativeHistoryMap 批上限保护', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('单批查询严格截断至 MAX_HISTORY_MAP_BATCH(40) 防风暴', async () => {
    vi.mocked(fetchWithTimeout).mockResolvedValue({
      ok: true,
      json: async () => ({ state: true, data: { time: 12, watch_end: 0 } }),
    } as any)

    const manyPickCodes = Array.from({ length: 120 }, (_, i) => `pc-${i}`)
    const result = await getNativeHistoryMap(manyPickCodes, '0')

    expect(vi.mocked(fetchWithTimeout)).toHaveBeenCalledTimes(MAX_HISTORY_MAP_BATCH)
    expect(Object.keys(result)).toHaveLength(MAX_HISTORY_MAP_BATCH)
  })
})
