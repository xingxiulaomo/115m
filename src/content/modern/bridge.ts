/**
 * 新版桥接服务端（ISOLATED world）
 *
 * MAIN 世界的播放器拿不到 `chrome.runtime`，所有特权请求（取播放源、列表、历史、字幕）
 * 都经 `window.postMessage` 发到这里再转发给扩展后台。
 *
 * 与旧版 `video-page.content.ts` 内的同名逻辑协议一致，但**独立实现**：
 * 旧版文件冻结，不在其中加任何新版分支。
 */

import { CONTEXT_INVALIDATED_ERROR, isContextInvalidated } from '../../shared/runtime-utils'
import {
  PREFERENCE_CHANGED_CHANNEL,
  clearPreferenceBridgeReady,
  handlePreferenceRequest,
  markPreferenceBridgeReady,
  preferenceKeyFromStorageKey,
} from '../../shared/preferences'

const REQ_CHANNEL = '115M_BRIDGE_REQ'
const RESP_CHANNEL = '115M_BRIDGE_RESP'

function resolveTargetOrigin(): string {
  return window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : '*'
}

export function installModernBridge(): () => void {
  markPreferenceBridgeReady()
  const targetOrigin = resolveTargetOrigin()

  const handler = async (event: MessageEvent) => {
    if (event.source && event.source !== window) return
    if (event.origin && event.origin !== window.location.origin) return

    const data = event.data
    if (!data || typeof data !== 'object' || data.channel !== REQ_CHANNEL) return

    const { id, payload } = data as { id?: number, payload?: unknown }
    if (typeof id !== 'number') return

    try {
      const preferenceResult = await handlePreferenceRequest(payload)
      if (preferenceResult !== undefined) {
        window.postMessage({ channel: RESP_CHANNEL, id, result: preferenceResult }, targetOrigin)
        return
      }
      const result = await chrome.runtime.sendMessage(payload)
      window.postMessage({ channel: RESP_CHANNEL, id, result }, targetOrigin)
    }
    catch (error) {
      window.postMessage({
        channel: RESP_CHANNEL,
        id,
        error: isContextInvalidated(error)
          ? CONTEXT_INVALIDATED_ERROR
          : error instanceof Error ? error.message : String(error),
      }, targetOrigin)
    }
  }

  const forwardPreferenceChanges = (
    changes: Record<string, { newValue?: unknown }>,
    areaName?: string,
  ) => {
    if (areaName && areaName !== 'local') return
    for (const [storageKey, change] of Object.entries(changes)) {
      const key = preferenceKeyFromStorageKey(storageKey)
      if (!key) continue
      window.postMessage({
        channel: PREFERENCE_CHANGED_CHANNEL,
        key,
        value: typeof change.newValue === 'string' ? change.newValue : null,
      }, targetOrigin)
    }
  }

  const storageOnChanged = chrome.storage?.onChanged
  try {
    storageOnChanged?.addListener(forwardPreferenceChanges)
  }
  catch {
    // ignore
  }

  window.addEventListener('message', handler)
  return () => {
    window.removeEventListener('message', handler)
    try {
      storageOnChanged?.removeListener(forwardPreferenceChanges)
    }
    catch {
      // ignore
    }
    clearPreferenceBridgeReady()
  }
}
