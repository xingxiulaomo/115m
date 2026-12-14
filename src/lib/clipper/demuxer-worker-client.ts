/**
 * TS 解复用器统一门面（常驻 Web Worker 优先 + CSP/无 Worker 环境自动透明降级主线程）
 *
 * 生命周期与容错：
 * 1. 首次使用时以 ping/pong 探活（500ms 超时）；若 115 页面 CSP worker-src 拦了 blob: Worker
 *    或运行环境不支持 Worker（如 jsdom），自动标记 workerUnavailable 并透明回落主线程 DemuxerTsNew；
 * 2. 探活确认前推入的数据块缓存为本地队列，探活成功则零拷贝 Transfer 给 Worker，失败则无缝喂给主线程；
 * 3. 无活跃会话持续 60s 自动 terminate() 回收后台线程内存，下次悬停按需拉起。
 */

import type { AVCFrame } from '@cbingbing/demuxer'
import { DemuxerTsNew } from './demuxerTsNew'
import type { DemuxWorkerRequest, DemuxWorkerResponse } from './demuxer.worker'
import InlineDemuxerWorker from './demuxer.worker?worker&inline'

export interface DemuxerPort {
  push: (bytes: ArrayBuffer, options?: { done: boolean }) => void
  destroy: () => void
}

export interface DemuxerCallbacks {
  onAvcFrameData: (encodeChunk: { avcFrame: AVCFrame, rawData: Uint8Array }) => void
  onConfig: (config: { codec: string, width: number, height: number }) => void
  onDone: () => void
}

export interface WorkerLike {
  postMessage: (message: DemuxWorkerRequest, transfer?: Transferable[]) => void
  terminate: () => void
  onmessage: ((event: MessageEvent<DemuxWorkerResponse>) => void) | null
  onerror: ((event: Event) => void) | null
}

const WORKER_PROBE_TIMEOUT_MS = 500
const WORKER_IDLE_TERMINATE_MS = 60_000

let nextSessionId = 1
let sharedWorker: WorkerLike | null = null
let workerState: 'idle' | 'probing' | 'ready' | 'unavailable' = 'idle'
let probeTimer: ReturnType<typeof setTimeout> | null = null
let idleTimer: ReturnType<typeof setTimeout> | null = null
const activeSessions = new Map<number, WorkerDemuxerSession>()
const pendingWaiters: Array<(available: boolean) => void> = []

/** 允许单测注入自定义 Worker 构造器，默认使用 Vite 内联 Blob Worker */
let customWorkerFactory: (() => WorkerLike) | null = null

export function setDemuxerWorkerFactoryForTest(factory: (() => WorkerLike) | null): void {
  customWorkerFactory = factory
  resetDemuxerWorkerPoolForTest()
}

export function resetDemuxerWorkerPoolForTest(): void {
  if (probeTimer) {
    clearTimeout(probeTimer)
    probeTimer = null
  }
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
  if (sharedWorker) {
    try {
      sharedWorker.terminate()
    }
    catch {
      // ignore
    }
    sharedWorker = null
  }
  workerState = 'idle'
  activeSessions.clear()
  pendingWaiters.length = 0
}

function resolveProbe(available: boolean): void {
  if (probeTimer) {
    clearTimeout(probeTimer)
    probeTimer = null
  }
  workerState = available ? 'ready' : 'unavailable'
  if (!available && sharedWorker) {
    try {
      sharedWorker.terminate()
    }
    catch {
      // ignore
    }
    sharedWorker = null
  }
  const waiters = pendingWaiters.splice(0, pendingWaiters.length)
  for (const fn of waiters) {
    fn(available)
  }
}

function scheduleIdleTerminate(): void {
  if (idleTimer) clearTimeout(idleTimer)
  if (activeSessions.size > 0 || !sharedWorker) return
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (activeSessions.size === 0 && sharedWorker) {
      try {
        sharedWorker.terminate()
      }
      catch {
        // ignore
      }
      sharedWorker = null
      workerState = 'idle'
    }
  }, WORKER_IDLE_TERMINATE_MS)
}

function ensureWorkerProbed(onSettled: (available: boolean) => void): void {
  if (workerState === 'ready') {
    onSettled(true)
    return
  }
  if (workerState === 'unavailable') {
    onSettled(false)
    return
  }
  if (!customWorkerFactory && typeof Worker === 'undefined') {
    workerState = 'unavailable'
    onSettled(false)
    return
  }

  pendingWaiters.push(onSettled)
  if (workerState === 'probing') return

  workerState = 'probing'
  try {
    const worker = customWorkerFactory
      ? customWorkerFactory()
      : (new InlineDemuxerWorker() as unknown as WorkerLike)
    sharedWorker = worker

    worker.onmessage = (event: MessageEvent<DemuxWorkerResponse>) => {
      const msg = event.data
      if (!msg) return
      if (msg.type === 'pong') {
        if (workerState === 'probing') resolveProbe(true)
        return
      }
      const session = activeSessions.get(msg.id)
      if (!session) return
      if (msg.type === 'config') {
        session.callbacks.onConfig(msg.config)
      }
      else if (msg.type === 'frame') {
        session.callbacks.onAvcFrameData({
          avcFrame: msg.avcFrame as unknown as AVCFrame,
          rawData: new Uint8Array(msg.buffer, msg.byteOffset, msg.byteLength),
        })
      }
      else if (msg.type === 'done') {
        session.callbacks.onDone()
      }
    }

    worker.onerror = () => {
      // CSP 拦截或运行时崩溃：熔断 Worker，活跃会话降级回主线程
      if (workerState === 'probing') {
        resolveProbe(false)
        return
      }
      workerState = 'unavailable'
      if (sharedWorker === worker) {
        try {
          worker.terminate()
        }
        catch {
          // ignore
        }
        sharedWorker = null
      }
      for (const session of Array.from(activeSessions.values())) {
        session.fallbackToMainThread()
      }
      activeSessions.clear()
    }

    probeTimer = setTimeout(() => {
      if (workerState === 'probing') {
        resolveProbe(false)
      }
    }, WORKER_PROBE_TIMEOUT_MS)

    worker.postMessage({ type: 'ping' })
  }
  catch {
    resolveProbe(false)
  }
}

class WorkerDemuxerSession implements DemuxerPort {
  readonly id: number
  readonly callbacks: DemuxerCallbacks
  private mode: 'pending' | 'worker' | 'main' | 'destroyed' = 'pending'
  private pendingChunks: Array<{ bytes: ArrayBuffer, done?: boolean }> = []
  private mainDemuxer: DemuxerTsNew | null = null

  constructor(callbacks: DemuxerCallbacks) {
    this.id = nextSessionId++
    this.callbacks = callbacks
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }

    ensureWorkerProbed((available) => {
      if (this.mode !== 'pending') return
      if (available && sharedWorker) {
        this.mode = 'worker'
        activeSessions.set(this.id, this)
        sharedWorker.postMessage({ type: 'create', id: this.id })
        this.flushPendingToWorker()
      }
      else {
        this.fallbackToMainThread()
      }
    })
  }

  private flushPendingToWorker(): void {
    if (!sharedWorker) return
    const queued = this.pendingChunks.splice(0, this.pendingChunks.length)
    for (const chunk of queued) {
      this.sendToWorker(chunk.bytes, chunk.done)
    }
  }

  private sendToWorker(bytes: ArrayBuffer, done?: boolean): void {
    if (!sharedWorker) return
    // Transferable 零拷贝：将整个 ArrayBuffer 所有权移交给 Worker
    sharedWorker.postMessage(
      { type: 'push', id: this.id, buffer: bytes, done },
      [bytes],
    )
  }

  fallbackToMainThread(): void {
    if (this.mode === 'destroyed' || this.mode === 'main') return
    this.mode = 'main'
    activeSessions.delete(this.id)
    this.mainDemuxer = new DemuxerTsNew(this.callbacks)
    const queued = this.pendingChunks.splice(0, this.pendingChunks.length)
    for (const chunk of queued) {
      this.mainDemuxer.push(chunk.bytes, chunk.done ? { done: true } : undefined)
    }
  }

  push(bytes: ArrayBuffer, options?: { done: boolean }): void {
    if (this.mode === 'destroyed') return
    if (this.mode === 'worker') {
      this.sendToWorker(bytes, options?.done)
      return
    }
    if (this.mode === 'main' && this.mainDemuxer) {
      this.mainDemuxer.push(bytes, options)
      return
    }
    this.pendingChunks.push({ bytes, done: options?.done })
  }

  destroy(): void {
    if (this.mode === 'destroyed') return
    const prevMode = this.mode
    this.mode = 'destroyed'
    this.pendingChunks.length = 0

    if (prevMode === 'worker') {
      activeSessions.delete(this.id)
      try {
        sharedWorker?.postMessage({ type: 'destroy', id: this.id })
      }
      catch {
        // ignore
      }
      scheduleIdleTerminate()
    }
    if (this.mainDemuxer) {
      this.mainDemuxer.destroy()
      this.mainDemuxer = null
    }
  }
}

/** 创建 TS 解复用实例：浏览器支持 Worker 时走常驻零拷贝 Worker，否则自动降级主线程 DemuxerTsNew */
export function createDemuxer(callbacks: DemuxerCallbacks): DemuxerPort {
  if (!customWorkerFactory && (typeof Worker === 'undefined' || workerState === 'unavailable')) {
    return new DemuxerTsNew(callbacks)
  }
  return new WorkerDemuxerSession(callbacks)
}
