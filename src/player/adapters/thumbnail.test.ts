// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { cancelPendingPreview, getPreviewPolicy, loadCoverWithPreview, releaseCoverSession, warmUpCoverSession } from './thumbnail'
import { openCoverSession } from '../../lib/videoThumbnail'

vi.mock('../../lib/videoThumbnail', () => {
  return {
    openCoverSession: vi.fn(),
    primeThumbnailSourceUrl: vi.fn(),
  }
})

describe('getPreviewPolicy（按时长自适应防抖与步长）', () => {
  it('短视频（<= 10 分钟）：极速防抖 60ms，细粒度 2 秒步长', () => {
    const policy3m = getPreviewPolicy(180)
    expect(policy3m.debounceMs).toBe(60)
    expect(policy3m.stepSec).toBe(2)

    const policy10m = getPreviewPolicy(600)
    expect(policy10m.debounceMs).toBe(60)
    expect(policy10m.stepSec).toBe(2)
  })

  it('中等视频（10 ~ 60 分钟）：防抖 80ms，步长 4 秒', () => {
    const policy25m = getPreviewPolicy(1500)
    expect(policy25m.debounceMs).toBe(80)
    expect(policy25m.stepSec).toBe(4)

    const policy60m = getPreviewPolicy(3600)
    expect(policy60m.debounceMs).toBe(80)
    expect(policy60m.stepSec).toBe(4)
  })

  it('长视频（> 1 小时）：防抖 80ms，网格化步长 8 秒（扫过零请求，停顿秒响应）', () => {
    const policy2h = getPreviewPolicy(7200)
    expect(policy2h.debounceMs).toBe(80)
    expect(policy2h.stepSec).toBe(8)
  })
})

describe('loadCoverWithPreview（单段极速关键帧抽帧）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    releaseCoverSession()
  })

  it('只拉取一次关键帧并出图，出图即终态，无二次跳帧', async () => {
    const mockSession = {
      getApproxCoverAt: vi.fn().mockResolvedValue({
        imgUrl: 'data:image/webp;base64,keyframe',
        width: 186,
        height: 105,
        time: 10,
      }),
      getCoverAt: vi.fn(),
      destroy: vi.fn(),
    }
    vi.mocked(openCoverSession).mockResolvedValue(mockSession as any)

    const onUpdate = vi.fn()
    await loadCoverWithPreview('pick-1', 10, 180, onUpdate)

    // 成功调用了 getApproxCoverAt（并传入取消信号）
    expect(mockSession.getApproxCoverAt).toHaveBeenCalledWith(10, 180, expect.any(AbortSignal))
    // 绝不触发沉重多候选点盲测的 getCoverAt
    expect(mockSession.getCoverAt).not.toHaveBeenCalled()
    // 只回调一次出图
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({
      imgUrl: 'data:image/webp;base64,keyframe',
    }))
  })

  it('快划触发新预览时中止前一次 AbortSignal 并丢弃过期回调，cancelPendingPreview 可主动中止', async () => {
    const capturedSignals: AbortSignal[] = []
    let resolveFirst!: (val: any) => void
    const mockSession = {
      getApproxCoverAt: vi.fn((time: number, _duration: number, signal?: AbortSignal) => {
        if (signal) capturedSignals.push(signal)
        if (time === 10) {
          return new Promise((resolve) => { resolveFirst = resolve })
        }
        return Promise.resolve({ imgUrl: 'data:second', width: 100, height: 60, time: 30 })
      }),
      getCoverAt: vi.fn(),
      destroy: vi.fn(),
    }
    vi.mocked(openCoverSession).mockResolvedValue(mockSession as any)

    const onUpdate1 = vi.fn()
    const onUpdate2 = vi.fn()
    const p1 = loadCoverWithPreview('pick-fast', 10, 180, onUpdate1)
    await new Promise(resolve => setTimeout(resolve, 0))
    const p2 = loadCoverWithPreview('pick-fast', 30, 180, onUpdate2)
    await p2

    expect(capturedSignals).toHaveLength(2)
    expect(capturedSignals[0].aborted).toBe(true)
    expect(capturedSignals[1].aborted).toBe(false)
    expect(onUpdate2).toHaveBeenCalledTimes(1)

    // 过期请求就算后面返回也绝不回调
    resolveFirst({ imgUrl: 'data:stale', width: 100, height: 60, time: 10 })
    await p1
    expect(onUpdate1).not.toHaveBeenCalled()

    // 在途任务可被 cancelPendingPreview 主动中止
    let pendingSignal: AbortSignal | undefined
    mockSession.getApproxCoverAt.mockImplementationOnce((_t: number, _d: number, signal?: AbortSignal) => {
      pendingSignal = signal
      return new Promise(() => {})
    })
    void loadCoverWithPreview('pick-fast', 50, 180, vi.fn())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(pendingSignal?.aborted).toBe(false)
    cancelPendingPreview()
    expect(pendingSignal?.aborted).toBe(true)
  })

  it('warmUpCoverSession 失败后自动清理在途占位，下次悬停可重新建立会话', async () => {
    const mockSession = {
      getApproxCoverAt: vi.fn().mockResolvedValue({ imgUrl: 'data:ok', width: 100, height: 60, time: 5 }),
      getCoverAt: vi.fn(),
      destroy: vi.fn(),
    }
    vi.mocked(openCoverSession)
      .mockRejectedValueOnce(new Error('transient error'))
      .mockResolvedValueOnce(mockSession as any)

    warmUpCoverSession('pick-retry', 'https://cdn/1.m3u8')
    await new Promise(resolve => setTimeout(resolve, 0))

    const onUpdate = vi.fn()
    await loadCoverWithPreview('pick-retry', 5, 180, onUpdate)
    expect(openCoverSession).toHaveBeenCalledTimes(2)
    expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ imgUrl: 'data:ok' }))
  })

  it('参数非法时静默回调 null，不发起请求', async () => {
    const onUpdate = vi.fn()
    await loadCoverWithPreview('', 10, 180, onUpdate)
    expect(onUpdate).toHaveBeenCalledWith(null)
    expect(openCoverSession).not.toHaveBeenCalled()
  })
})
