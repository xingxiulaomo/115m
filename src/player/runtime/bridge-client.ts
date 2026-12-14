import { CONTEXT_INVALIDATED_ERROR, showContextInvalidatedTip } from '../../shared/runtime-utils'
import { isPlayerDebugEnabled } from '../services/debug'

let messageIdSeq = 0

function summarizeBridgePayload(payload: unknown): string {
  if (payload && typeof payload === 'object' && 'type' in payload) {
    return String((payload as { type?: unknown }).type ?? 'unknown')
  }
  return typeof payload
}

function bridgeDebugLog(message: string, detail?: unknown): void {
  if (!isPlayerDebugEnabled()) return
  if (detail !== undefined) console.log(message, detail)
  else console.log(message)
}

/**
 * MAIN 世界调用扩展后台特权 API 的桥接方法。
 *
 * 扩展重载后旧页面的桥接方（ISOLATED world）会失效：
 *   - 正常情况：收到 `CONTEXT_INVALIDATED_ERROR` → 直接弹「点击刷新」提示；
 *   - 桥接方已被销毁：请求只会超时 → 超时也当作「可能已更新」提示一次。
 */
function resolveTargetOrigin(): string {
  return window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : '*'
}

interface PendingBridgeCall {
  msgType: string
  timer: ReturnType<typeof setTimeout>
  resolve: (value: unknown) => void
}

const pendingCalls = new Map<number, PendingBridgeCall>()
let bridgeListenerInstalled = false

function handleBridgeResponse(event: MessageEvent): void {
  if (event.source && event.source !== window) return
  if (event.origin && event.origin !== window.location.origin) return
  const data = event.data
  if (!data || typeof data !== 'object' || data.channel !== '115M_BRIDGE_RESP') return

  const pending = pendingCalls.get(data.id)
  if (!pending) return

  pendingCalls.delete(data.id)
  clearTimeout(pending.timer)

  bridgeDebugLog(`[115m-v2][Bridge-Client] 收到响应 #${data.id}: ${pending.msgType}`)
  if (data.error) {
    if (data.error === CONTEXT_INVALIDATED_ERROR) {
      showContextInvalidatedTip()
    }
    else {
      console.warn(`[115m-v2][Bridge-Client] 响应报错 #${data.id} (${pending.msgType}):`, data.error)
    }
    pending.resolve(null)
  }
  else {
    pending.resolve(data.result)
  }
}

function ensureBridgeListener(): void {
  if (bridgeListenerInstalled) return
  bridgeListenerInstalled = true
  window.addEventListener('message', handleBridgeResponse)
}

export async function callExtensionBridge<T = unknown>(payload: unknown, timeoutMs = 15000): Promise<T | null> {
  ensureBridgeListener()
  const id = ++messageIdSeq
  const msgType = summarizeBridgePayload(payload)
  bridgeDebugLog(`[115m-v2][Bridge-Client] 发送请求 #${id}: ${msgType}`)

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingCalls.delete(id)) return
      console.warn(`[115m-v2][Bridge-Client] 请求超时 #${id}: ${msgType}`)
      resolve(null)
    }, timeoutMs)

    pendingCalls.set(id, {
      msgType,
      timer,
      resolve: resolve as (value: unknown) => void,
    })

    window.postMessage({ channel: '115M_BRIDGE_REQ', id, payload }, resolveTargetOrigin())
  })
}
