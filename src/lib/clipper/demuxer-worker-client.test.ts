// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mainDemuxerPush = vi.fn()
const mainDemuxerDestroy = vi.fn()

vi.mock('./demuxerTsNew', () => ({
  DemuxerTsNew: class {
    push = mainDemuxerPush
    destroy = mainDemuxerDestroy
  },
}))

vi.mock('./demuxer.worker?worker&inline', () => ({
  default: class {},
}))

import {
  createDemuxer,
  resetDemuxerWorkerPoolForTest,
  setDemuxerWorkerFactoryForTest,
  type WorkerLike,
} from './demuxer-worker-client'
import type { DemuxWorkerRequest, DemuxWorkerResponse } from './demuxer.worker'

function createMockWorker() {
  const posted: Array<{ msg: DemuxWorkerRequest, transfer?: Transferable[] }> = []
  const terminate = vi.fn()
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    terminate,
    postMessage(message: DemuxWorkerRequest, transfer?: Transferable[]) {
      posted.push({ msg: message, transfer })
    },
  }
  const emit = (data: DemuxWorkerResponse) => {
    worker.onmessage?.({ data } as MessageEvent<DemuxWorkerResponse>)
  }
  const emitError = () => {
    worker.onerror?.(new Event('error'))
  }
  return { worker, posted, terminate, emit, emitError }
}

describe('demuxer-worker-client 常驻零拷贝 Worker 与 CSP 降级', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    setDemuxerWorkerFactoryForTest(null)
  })

  afterEach(() => {
    setDemuxerWorkerFactoryForTest(null)
    resetDemuxerWorkerPoolForTest()
    vi.useRealTimers()
  })

  it('探活成功后以 Transferable 零拷贝派发 TS 块，并正确路由 config/frame/done，空闲 60s 自动回收', () => {
    const mock = createMockWorker()
    setDemuxerWorkerFactoryForTest(() => mock.worker)

    const onConfig = vi.fn()
    const onAvcFrameData = vi.fn()
    const onDone = vi.fn()

    const port = createDemuxer({ onConfig, onAvcFrameData, onDone })
    const buf = new ArrayBuffer(16)
    port.push(buf)

    // 探活期间发出 ping，数据暂存
    expect(mock.posted[0]?.msg).toEqual({ type: 'ping' })

    // Worker 返回 pong → 创建会话并 Transfer 缓冲块
    mock.emit({ type: 'pong' })
    expect(mock.posted[1]?.msg.type).toBe('create')
    const createMsg = mock.posted[1]!.msg as { type: 'create', id: number }
    expect(mock.posted[2]?.msg).toMatchObject({ type: 'push', id: createMsg.id })
    expect(mock.posted[2]?.transfer).toEqual([buf])

    // 回传 config / frame / done
    mock.emit({ type: 'config', id: createMsg.id, config: { codec: 'avc1.4d401f', width: 1280, height: 720 } })
    expect(onConfig).toHaveBeenCalledWith({ codec: 'avc1.4d401f', width: 1280, height: 720 })

    const outBuf = new Uint8Array([0, 0, 0, 1, 103]).buffer
    mock.emit({
      type: 'frame',
      id: createMsg.id,
      avcFrame: { pts: 1.2, duration: 0.04, keyframe: true },
      buffer: outBuf,
      byteOffset: 0,
      byteLength: 5,
    })
    expect(onAvcFrameData).toHaveBeenCalledTimes(1)
    expect(onAvcFrameData.mock.calls[0][0].rawData.byteLength).toBe(5)

    mock.emit({ type: 'done', id: createMsg.id })
    expect(onDone).toHaveBeenCalledTimes(1)

    // 销毁后 60s 无活跃会话自动 terminate
    port.destroy()
    expect(mock.posted[mock.posted.length - 1]?.msg).toEqual({ type: 'destroy', id: createMsg.id })
    vi.advanceTimersByTime(60_000)
    expect(mock.terminate).toHaveBeenCalledTimes(1)
  })

  it('Worker 构造抛错（同步 CSP 拦截）自动回落主线程 DemuxerTsNew 且不丢包', () => {
    setDemuxerWorkerFactoryForTest(() => {
      throw new Error('CSP blocked blob worker')
    })

    const port = createDemuxer({ onConfig: vi.fn(), onAvcFrameData: vi.fn(), onDone: vi.fn() })
    const buf = new ArrayBuffer(8)
    port.push(buf)

    expect(mainDemuxerPush).toHaveBeenCalledTimes(1)
    expect(mainDemuxerPush).toHaveBeenCalledWith(buf, undefined)
    port.destroy()
    expect(mainDemuxerDestroy).toHaveBeenCalledTimes(1)
  })

  it('Worker 异步触发 onerror 或探活超时，自动熔断并把暂存块无缝交给主线程', () => {
    const mock = createMockWorker()
    setDemuxerWorkerFactoryForTest(() => mock.worker)

    const port = createDemuxer({ onConfig: vi.fn(), onAvcFrameData: vi.fn(), onDone: vi.fn() })
    const buf = new ArrayBuffer(12)
    port.push(buf)

    // 模拟 CSP 异步拦截触发 onerror
    mock.emitError()
    expect(mock.terminate).toHaveBeenCalledTimes(1)
    expect(mainDemuxerPush).toHaveBeenCalledWith(buf, undefined)
    port.destroy()
  })

  it('Worker 探活超过 500ms 无响应自动降级主线程', () => {
    const mock = createMockWorker()
    setDemuxerWorkerFactoryForTest(() => mock.worker)

    const port = createDemuxer({ onConfig: vi.fn(), onAvcFrameData: vi.fn(), onDone: vi.fn() })
    const buf = new ArrayBuffer(8)
    port.push(buf)

    vi.advanceTimersByTime(500)
    expect(mock.terminate).toHaveBeenCalledTimes(1)
    expect(mainDemuxerPush).toHaveBeenCalledWith(buf, undefined)
    port.destroy()
  })
})
