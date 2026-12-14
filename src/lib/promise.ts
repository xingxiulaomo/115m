export const promiseDelay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 带超时的 fetch：超时或外部 AbortSignal 中止时通过 AbortController 中断请求。
 * 避免弱网/服务端不响应时 fetch 永久挂起，阻塞整个封面抽帧链路。
 *
 * 超时覆盖「响应头 + body 读取」两个阶段：服务端发头后挂起 body 时，
 * 超时仍会触发 abort，令 text()/arrayBuffer()/json()/blob()/body.cancel()
 * 结束时立即回收定时器，杜绝泄漏。
 */
export async function fetchWithTimeout(url: string, init: RequestInit | undefined, timeoutMs: number): Promise<Response> {
  const externalSignal = init?.signal
  if (externalSignal?.aborted) {
    throw externalSignal.reason ?? new DOMException('Aborted', 'AbortError')
  }

  const controller = new AbortController()
  let cleaned = false
  let onExternalAbort: (() => void) | null = null

  const timer = setTimeout(() => {
    controller.abort()
  }, timeoutMs)

  const clearTimer = () => {
    if (cleaned) return
    cleaned = true
    clearTimeout(timer)
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort)
      onExternalAbort = null
    }
  }

  if (externalSignal) {
    onExternalAbort = () => {
      clearTimer()
      controller.abort()
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }

  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    const guardBodyRead = <T>(bodyRead: Promise<T>): Promise<T> => bodyRead.finally(clearTimer)
    if (typeof response.text === 'function') {
      const originalText = response.text.bind(response)
      response.text = () => guardBodyRead(originalText())
    }
    if (typeof response.arrayBuffer === 'function') {
      const originalArrayBuffer = response.arrayBuffer.bind(response)
      response.arrayBuffer = () => guardBodyRead(originalArrayBuffer())
    }
    if (typeof response.json === 'function') {
      const originalJson = response.json.bind(response)
      response.json = () => guardBodyRead(originalJson())
    }
    if (typeof response.blob === 'function') {
      const originalBlob = response.blob.bind(response)
      response.blob = () => guardBodyRead(originalBlob())
    }
    if (response.body && typeof response.body.cancel === 'function') {
      try {
        const originalCancel = response.body.cancel.bind(response.body)
        response.body.cancel = (reason?: unknown) => guardBodyRead(originalCancel(reason))
      }
      catch {
        // 某些测试环境只读 ReadableStream.cancel 时忽略包装
      }
    }
    return response
  }
  catch (error) {
    clearTimer()
    throw error
  }
}
