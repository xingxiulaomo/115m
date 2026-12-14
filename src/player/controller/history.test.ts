// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HistoryController } from './history'

vi.mock('../adapters/history', () => ({
  loadHistory: vi.fn().mockResolvedValue(null),
  saveHistory: vi.fn().mockResolvedValue(true),
}))

import { saveHistory, loadHistory } from '../adapters/history'
import { loadLocalProgress, saveLocalProgress, markLocalSynced, clearLocalProgress, loadUnsyncedLocalProgress, saveQualityPreference, loadQualityPreference } from '../services/history'

const storage = new Map<string, string>()
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(saveHistory).mockResolvedValue(true)
  storage.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, val: string) => storage.set(key, val),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
  })
})

function createCore(currentTime: number, duration: number) {
  let listener: ((state: any, prev: any) => void) | null = null
  let endedListener: (() => void) | null = null
  let seekedListener: (() => void) | null = null
  return {
    store: {
      subscribe: vi.fn((fn: (state: any, prev: any) => void) => {
        listener = fn
        return () => { listener = null }
      }),
      get: () => ({ currentTime, duration, paused: false, dragging: false }),
      emit: (state: any, prev: any) => listener?.(state, prev),
    },
    restoreTime: vi.fn(),
    onEnded: vi.fn((fn: () => void) => {
      endedListener = fn
      return () => { endedListener = null }
    }),
    emitEnded: () => endedListener?.(),
    onSeeked: vi.fn((fn: () => void) => {
      seekedListener = fn
      return () => { seekedListener = null }
    }),
    emitSeeked: () => seekedListener?.(),
  } as any
}

const meta = { pickCode: 'p1', fileName: 'a.mp4' }

describe('HistoryController.flush（关键点落库：本地必写 + 云端写成功标记 synced）', () => {
  it('播完（剩余不足 15s）时按官方终态上报：time=0 + watchEnd，并清除本地', async () => {
    saveLocalProgress('p1', 90)
    const controller = new HistoryController(createCore(100, 100), () => meta)
    await controller.flush()
    expect(saveHistory).toHaveBeenCalledWith({ pickCode: 'p1', currentTime: 0, duration: 100, watchEnd: true })
    expect(loadLocalProgress('p1')).toBeNull()
  })

  it('ended 事件立即触发落库（对齐官方：播完瞬间单发，不等心跳）', async () => {
    const core = createCore(100, 100)
    const controller = new HistoryController(core, () => meta)
    controller.start()
    core.emitEnded()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(saveHistory).toHaveBeenCalledWith({ pickCode: 'p1', currentTime: 0, duration: 100, watchEnd: true })
  })

  it('未播完时：写本地 + 云端成功后标记 synced（无未同步残留）', async () => {
    const controller = new HistoryController(createCore(50, 100), () => meta)
    await controller.flush()
    expect(saveHistory).toHaveBeenCalledWith({ pickCode: 'p1', currentTime: 50, duration: 100, watchEnd: false })
    const entry = loadLocalProgress('p1')
    expect(entry?.currentTime).toBe(50)
    expect(entry?.updatedAt).toBe(entry?.syncedAt)
  })

  it('云端写失败：本地保留未同步状态（等待 restore/列表页校准兜底）', async () => {
    vi.mocked(saveHistory).mockResolvedValue(false)
    const controller = new HistoryController(createCore(50, 100), () => meta)
    await controller.flush()
    const entry = loadLocalProgress('p1')
    expect(entry?.currentTime).toBe(50)
    expect(entry?.updatedAt).toBeGreaterThan(entry?.syncedAt || 0)
    expect(loadUnsyncedLocalProgress()['p1']).toBe(50)
  })

  it('尚未起播（currentTime 为 0）时不落库', async () => {
    const controller = new HistoryController(createCore(0, 100), () => meta)
    await controller.flush()
    expect(saveHistory).not.toHaveBeenCalled()
  })

  it('seek 完成（点击/拖拽定位）立即落库：拖到 50% 云端马上就是 50%', async () => {
    const core = createCore(50, 100)
    const controller = new HistoryController(core, () => meta)
    controller.start()
    core.emitSeeked()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(saveHistory).toHaveBeenCalledWith({ pickCode: 'p1', currentTime: 50, duration: 100, watchEnd: false })
  })

  it('拖拽进行中的连续 seeked 不落库（由结束后的最终 seeked 统一处理）', async () => {
    const core = createCore(50, 100)
    // 模拟拖拽中：store.dragging = true
    core.store.get = () => ({ currentTime: 50, duration: 100, paused: false, dragging: true })
    const controller = new HistoryController(core, () => meta)
    controller.start()
    core.emitSeeked()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(saveHistory).not.toHaveBeenCalled()
  })
})

describe('HistoryController.restore（恢复优先级：未同步本地 > 云端已看完 > 云端断点）', () => {
  it('本地未同步（崩溃兜底）：用本地恢复 + 校准云端 + 标记 synced', async () => {
    saveLocalProgress('p1', 60)
    vi.mocked(loadHistory).mockResolvedValue({ currentTime: 0, watchEnd: true })
    const core = createCore(0, 100)
    const controller = new HistoryController(core, () => meta)
    await controller.restore('p1')
    expect(core.restoreTime).toHaveBeenCalledWith(60)
    expect(saveHistory).toHaveBeenCalledWith({ pickCode: 'p1', currentTime: 60, duration: 100, watchEnd: false })
    const entry = loadLocalProgress('p1')
    expect(entry?.updatedAt).toBe(entry?.syncedAt)
  })

  it('本地已同步（无新信息）：云端已看完 → 清本地、从头播（原生播放器语义优先）', async () => {
    saveLocalProgress('p1', 33)
    markLocalSynced('p1')
    vi.mocked(loadHistory).mockResolvedValue({ currentTime: 0, watchEnd: true })
    const core = createCore(0, 100)
    const controller = new HistoryController(core, () => meta)
    await controller.restore('p1')
    expect(core.restoreTime).not.toHaveBeenCalled()
    expect(loadLocalProgress('p1')).toBeNull()
  })

  it('本地已同步：云端未看完断点恢复（含原生播放器写入的新值）', async () => {
    saveLocalProgress('p1', 20)
    markLocalSynced('p1')
    vi.mocked(loadHistory).mockResolvedValue({ currentTime: 50, watchEnd: false })
    const core = createCore(0, 100)
    const controller = new HistoryController(core, () => meta)
    await controller.restore('p1')
    expect(core.restoreTime).toHaveBeenCalledWith(50)
  })

  it('无本地时回退云端断点', async () => {
    vi.mocked(loadHistory).mockResolvedValue({ currentTime: 10, watchEnd: false })
    const core = createCore(0, 100)
    const controller = new HistoryController(core, () => meta)
    await controller.restore('p1')
    expect(core.restoreTime).toHaveBeenCalledWith(10)
  })

  it('本地未同步优先于云端断点（本地是崩溃前最后真相）', async () => {
    saveLocalProgress('p1', 70)
    vi.mocked(loadHistory).mockResolvedValue({ currentTime: 10, watchEnd: false })
    const core = createCore(0, 100)
    const controller = new HistoryController(core, () => meta)
    await controller.restore('p1')
    expect(core.restoreTime).toHaveBeenCalledWith(70)
  })
})

describe('列表页校准 calibrateUnsyncedProgress 的数据源', () => {
  it('loadUnsyncedLocalProgress 只返回未同步条目', () => {
    saveLocalProgress('p1', 60)
    saveLocalProgress('p2', 30)
    markLocalSynced('p2')
    const unsynced = loadUnsyncedLocalProgress()
    expect(unsynced['p1']).toBe(60)
    expect(unsynced['p2']).toBeUndefined()
  })
})

describe('画质偏好', () => {
  it('手动选择后可读回（修复只读不写）', async () => {
    saveQualityPreference('p1', '115原画', 9999)
    await expect(loadQualityPreference('p1')).resolves.toEqual({ label: '115原画', quality: 9999 })
    await expect(loadQualityPreference('p2')).resolves.toBeNull()
  })
})

describe('断点读取（续播决策）', () => {
  // 每例开头显式覆盖 loadHistory 实现：上方用例的 mockResolvedValue 会穿越 clearAllMocks 泄漏；
  // 用独立 pickCode p9 隔离前文泄漏的心跳定时器（它们只写 p1）
  it('本地未同步 → 用本地；本地干净后云端已看完 → 归 0', async () => {
    vi.mocked(loadHistory).mockResolvedValue(null)
    const controller = new HistoryController(createCore(0, 0), () => meta)
    saveLocalProgress('p9', 3344)
    await expect(controller.resolveResumeTime('p9')).resolves.toBe(3344)

    clearLocalProgress('p9')
    vi.mocked(loadHistory).mockResolvedValueOnce({ currentTime: 0, watchEnd: true })
    await expect(controller.resolveResumeTime('p9')).resolves.toBe(0)
  })

  it('云端读取失败（null）且本地已同步 → 退用本地进度，不闪回 0', async () => {
    vi.mocked(loadHistory).mockResolvedValue(null)
    const controller = new HistoryController(createCore(0, 0), () => meta)
    saveLocalProgress('p9', 3344)
    markLocalSynced('p9')
    await expect(controller.resolveResumeTime('p9')).resolves.toBe(3344)
  })

  it('restore 云端读取失败 → restoreTime 退用本地进度', async () => {
    vi.mocked(loadHistory).mockResolvedValue(null)
    const core = createCore(0, 0)
    const controller = new HistoryController(core, () => meta)
    saveLocalProgress('p9', 3344)
    markLocalSynced('p9')
    await controller.restore('p9')
    expect(core.restoreTime).toHaveBeenCalledWith(3344)
  })

  it('resolveResumeTime 后紧跟 restore 复用预取快照，不重复发 GET_NATIVE_HISTORY', async () => {
    vi.mocked(loadHistory).mockResolvedValue({ currentTime: 188, watchEnd: false })
    const core = createCore(0, 300)
    const controller = new HistoryController(core, () => meta)

    const resumeSec = await controller.resolveResumeTime('p-reuse')
    expect(resumeSec).toBe(188)
    expect(loadHistory).toHaveBeenCalledTimes(1)

    await controller.restore('p-reuse')
    // 复用刚预取的云端结果，绝不发第二次请求
    expect(loadHistory).toHaveBeenCalledTimes(1)
    expect(core.restoreTime).toHaveBeenCalledWith(188)

    // 快照单次消费：再调一次 restore 会重新拉云端
    await controller.restore('p-reuse')
    expect(loadHistory).toHaveBeenCalledTimes(2)
  })
})
