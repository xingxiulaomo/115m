/**
 * TS 解复用 Web Worker（单常驻实例按 sessionId 多路复用）
 * 将 CPU 密集的 MPEG-TS 解复用与 Annex-B NALU 拼装移出主线程，
 * 输入 TS 块与输出帧均通过 Transferable 零拷贝传输。
 */

import { DemuxerTsNew } from './demuxerTsNew'

export type DemuxWorkerRequest =
  | { type: 'ping' }
  | { type: 'create', id: number }
  | { type: 'push', id: number, buffer: ArrayBuffer, done?: boolean }
  | { type: 'destroy', id: number }

export type DemuxWorkerResponse =
  | { type: 'pong' }
  | { type: 'config', id: number, config: { codec: string, width: number, height: number } }
  | {
    type: 'frame'
    id: number
    avcFrame: { pts: number, duration: number, keyframe: boolean }
    buffer: ArrayBuffer
    byteOffset: number
    byteLength: number
  }
  | { type: 'done', id: number }
  | { type: 'error', id: number, message: string }

interface WorkerScopeLike {
  postMessage: (message: DemuxWorkerResponse, transfer?: Transferable[]) => void
  onmessage: ((event: MessageEvent<DemuxWorkerRequest>) => void) | null
}

const sessions = new Map<number, DemuxerTsNew>()

const workerSelf = self as unknown as WorkerScopeLike

workerSelf.onmessage = (event: MessageEvent<DemuxWorkerRequest>) => {
  const msg = event.data
  if (!msg) return

  if (msg.type === 'ping') {
    workerSelf.postMessage({ type: 'pong' })
    return
  }

  if (msg.type === 'create') {
    sessions.get(msg.id)?.destroy()
    const demuxer = new DemuxerTsNew({
      onConfig: (config) => {
        workerSelf.postMessage({ type: 'config', id: msg.id, config })
      },
      onAvcFrameData: ({ avcFrame, rawData }) => {
        if (avcFrame.pts == null || avcFrame.duration == null) return
        // rawData 为单次新分配的 Uint8Array（byteOffset===0），直接 transfer 其底层 ArrayBuffer 零拷贝回传
        const transferBuf: ArrayBuffer = (
          rawData.buffer instanceof ArrayBuffer
          && rawData.byteOffset === 0
          && rawData.byteLength === rawData.buffer.byteLength
        )
          ? rawData.buffer
          : rawData.slice().buffer
        workerSelf.postMessage(
          {
            type: 'frame',
            id: msg.id,
            avcFrame: {
              pts: avcFrame.pts,
              duration: avcFrame.duration,
              keyframe: Boolean(avcFrame.keyframe),
            },
            buffer: transferBuf,
            byteOffset: 0,
            byteLength: rawData.byteLength,
          },
          [transferBuf],
        )
      },
      onDone: () => {
        workerSelf.postMessage({ type: 'done', id: msg.id })
      },
    })
    sessions.set(msg.id, demuxer)
    return
  }

  if (msg.type === 'push') {
    const demuxer = sessions.get(msg.id)
    if (!demuxer) return
    try {
      demuxer.push(msg.buffer, msg.done ? { done: true } : undefined)
    }
    catch (err) {
      workerSelf.postMessage({
        type: 'error',
        id: msg.id,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return
  }

  if (msg.type === 'destroy') {
    sessions.get(msg.id)?.destroy()
    sessions.delete(msg.id)
  }
}
