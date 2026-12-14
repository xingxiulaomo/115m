import { ChunkReader } from './ChunkIO'
import { fetchWithTimeout } from '../../promise'

/**
 * FetchIO 类 - 负责从URL获取指定范围的视频数据
 * 处理数据块的读取和管理，支持取消信号与范围请求
 */
export class FetchIO {
  /** 网络请求超时（毫秒），防止弱网/不响应时 fetch 永久挂起 */
  static readonly REQUEST_TIMEOUT_MS = 15000

  /**
   * 创建分块读取器
   */
  createChunkReader(
    url: string,
    start: number,
    limit: number = ChunkReader.DEFAULT_LIMIT,
    endOffset?: number,
    signal?: AbortSignal,
  ): ChunkReader {
    return new ChunkReader(url, this, start, limit, endOffset, signal)
  }

  /**
   * 从URL获取指定范围的ArrayBuffer
   */
  async fetchBufferRange(
    url: string,
    start: number,
    end?: number,
    signal?: AbortSignal,
  ): Promise<Response> {
    return await fetchWithTimeout(
      url,
      {
        headers: {
          Range: `bytes=${start}-${end ?? ''}`,
        },
        ...(signal ? { signal } : {}),
      },
      FetchIO.REQUEST_TIMEOUT_MS,
    )
  }
}
