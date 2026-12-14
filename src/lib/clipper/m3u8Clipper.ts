import type { FrameData } from './DecoderFlow'
import type { Logger } from '../logger'
import { appLogger } from '../logger'
import { DecoderFlow } from './DecoderFlow'
import { HlsIO } from './io/HlsIO'

/** 超时时间 */
const TIMEOUT_MS = 5000

/**
 * M3U8 视频剪辑器构造选项
 */
interface M3U8ClipperOptions {
  /** m3u8 url */
  url: string
  /** 请求头 */
  headers?: Record<string, string>
  /** 请求选项 */
  fetchOptions?: RequestInit
}

/**
 * M3U8 视频剪辑器
 */
export class M3U8ClipperNew {
  hlsIo: HlsIO
  protected logger = appLogger.sub('M3U8ClipperNew')
  private activeFlows = new Set<DecoderFlow>()

  constructor(private options: M3U8ClipperOptions) {
    this.hlsIo = new HlsIO()
    this.logger.enableSilentMode()
  }

  /**
   * 销毁（中止并回收所有在途 DecoderFlow 与分片 IO）
   */
  destroy() {
    for (const flow of Array.from(this.activeFlows)) {
      try {
        flow.destroy()
      }
      catch {
        // ignore
      }
    }
    this.activeFlows.clear()
    this.hlsIo.destroy()
  }

  /**
   * 打开
   * @description 打开 m3u8 文件
   */
  async open(): Promise<void> {
    await this.hlsIo.open(this.options)
  }

  /**
   * 跳转
   * @description 跳转到分片截取 VideoFrame
   */
  async seek(
    time: number,
    firstFramePriority = true,
    samplingInterval = 1,
    logger?: Logger,
    signal?: AbortSignal,
  ): Promise<FrameData | undefined> {
    if (signal?.aborted) return undefined
    logger = logger ?? this.logger.sub(`seek ${time}s`)
    const segment = this.hlsIo.readSegment(time)
    if (samplingInterval > segment.duration) {
      logger.warn(`samplingInterval ${samplingInterval}s is greater than segment.duration ${segment.duration}s, auto enable firstFramePriority`)
      firstFramePriority = true
    }
    const targetTime = time

    try {
      const frameData = await this._seekWithSegment(segment, targetTime, firstFramePriority, logger, signal)
      if (frameData) {
        logger.debug('seek success frameData', frameData)
        return frameData
      }
      return undefined
    }
    catch (error) {
      if (signal?.aborted) return undefined
      logger.error('seek error', error)
      throw error
    }
  }

  /**
   * 使用指定片段进行跳转
   */
  private async _seekWithSegment(
    segment: ReturnType<typeof this.hlsIo.readSegment>,
    targetTime: number,
    firstFramePriority: boolean,
    logger: Logger,
    signal?: AbortSignal,
  ): Promise<FrameData | undefined> {
    if (signal?.aborted) return undefined

    const decoderFlow = new DecoderFlow({
      targetTime,
      baseTime: segment.timestamp,
      segmentUrl: segment.url,
      segmentByterange: segment.byterange,
      firstFramePriority,
      io: this.hlsIo,
      signal,
      logger,
    })

    this.activeFlows.add(decoderFlow)
    decoderFlow.initialize()

    try {
      const frameData = await decoderFlow.waitForFrame(TIMEOUT_MS)
      return frameData
    }
    finally {
      this.activeFlows.delete(decoderFlow)
      decoderFlow.destroy()
    }
  }
}
