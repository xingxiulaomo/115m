import type { M3u8Item } from '../../lib/types'
import { sendTypedRuntimeMessageSafe } from '../runtime/runtime'

const PLAYBACK_SOURCE_MESSAGE_TIMEOUT_MS = 12000

class NonRetryableM3u8Error extends Error {}

export interface FetchM3u8Result {
  list: M3u8Item[]
  text?: string
}

/**
 * 获取 M3U8 列表及原始 Master Playlist 文本（通过 BG 代理避免跨域）
 */
export async function fetchM3u8WithRetry(
  pickCode: string,
  customSender?: (message: unknown, retries?: number, delay?: number, timeoutMs?: number) => Promise<any>
): Promise<FetchM3u8Result> {
  const sender = customSender || sendTypedRuntimeMessageSafe
  let lastError: unknown
  for (let i = 0; i < 2; i++) {
    try {
      const res = await sender({
        type: 'FETCH_M3U8',
        data: { pickCode },
      }, 0, 0, PLAYBACK_SOURCE_MESSAGE_TIMEOUT_MS)
      if (res?.list && res.list[0]) {
        return { list: res.list, text: res.text }
      }
      if (res?.error) {
        // 后台已完成重试并返回确定性业务错误（如未转码/911），不再重复发第二轮请求
        throw new NonRetryableM3u8Error(res.error)
      }
    }
    catch (error) {
      lastError = error
      if (error instanceof NonRetryableM3u8Error) {
        break
      }
    }
    if (i < 1) {
      await new Promise(resolve => setTimeout(resolve, 250 * (i + 1)))
    }
  }
  throw lastError ?? new Error('M3U8 empty')
}
