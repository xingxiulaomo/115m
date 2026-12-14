/**
 * 115m 2.0 · 播放历史业务适配层（Layer 1）
 * 观看进度读写：优先页面直连 webapi（与官方播放器同款 CORS + cookie，~0.2s 落地，
 * 不经过后台 SW 唤醒），失败才降级 bridge（content script → background fetch）。
 */

import { callExtensionBridge } from '../runtime/bridge-client'
import { loadUnsyncedLocalProgress, markLocalSynced } from '../services/history'
import { buildHistoryPostBody } from '../../shared/native-history-payload'

const WEB_API_HISTORY_URL = 'https://webapi.115.com/files/history'

export interface NativeHistoryRecord {
  currentTime?: number
  duration?: number
  watchEnd?: boolean
}

interface NativeHistoryGetJson {
  state?: boolean
  data?: {
    time?: number | string
    watch_end?: boolean | number | string
  } | unknown[]
}

/** 根据运行上下文选择消息通道：ISOLATED world（列表页校准）直走 chrome.runtime，MAIN world（播放器）走 bridge */
async function sendHistoryMessage<T>(message: unknown): Promise<T | null> {
  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function') {
    try {
      return await chrome.runtime.sendMessage(message) as T
    }
    catch {
      return null
    }
  }
  return await callExtensionBridge<T>(message)
}

function normalizeHistoryResponse(response: NativeHistoryRecord | null): NativeHistoryRecord | null {
  if (!response) return null
  // 已看完必须保留给调用方（云端权威：已看完 → 从头播，且需清本地旧断点）
  if (response.watchEnd) return { currentTime: 0, watchEnd: true }
  if (!response.currentTime || response.currentTime <= 0) return null
  return { currentTime: response.currentTime, watchEnd: false }
}

export async function loadHistory(pickCode: string): Promise<NativeHistoryRecord | null> {
  if (!pickCode) return null

  // 快速通道：页面直连 GET（免唤醒后台 SW）
  try {
    const params = new URLSearchParams({
      pick_code: pickCode,
      fetch: 'one',
      category: '1',
      share_id: '0',
    })
    const direct = await fetch(`${WEB_API_HISTORY_URL}?${params}`, {
      method: 'GET',
      credentials: 'include',
      signal: AbortSignal.timeout(8000),
    })
    if (direct.ok) {
      const json = await direct.json().catch(() => null) as NativeHistoryGetJson | null
      if (json?.state === true) {
        if (!json.data || Array.isArray(json.data)) return null
        const currentTime = Number(json.data.time || 0)
        const watchEnd = json.data.watch_end === true || json.data.watch_end === 1 || json.data.watch_end === '1'
        return normalizeHistoryResponse({
          currentTime: Number.isFinite(currentTime) ? currentTime : 0,
          watchEnd,
        })
      }
    }
  }
  catch {
    // 直连失败 → 降级后台通道
  }

  const response = await sendHistoryMessage<NativeHistoryRecord>({
    type: 'GET_NATIVE_HISTORY',
    data: { pickCode, shareId: '0' },
  })
  return normalizeHistoryResponse(response)
}

export async function saveHistory(params: {
  pickCode: string
  currentTime: number
  duration: number
  watchEnd?: boolean
}): Promise<boolean> {
  if (!params.pickCode) return false

  const body = buildHistoryPostBody({
    pickCode: params.pickCode,
    currentTime: Math.max(0, params.currentTime),
    definition: 0,
    shareId: '0',
    watchEnd: params.watchEnd,
  })

  // 快速通道：页面直连（同官方播放器），keepalive 保证关页瞬间的落库也送达
  try {
    const direct = await fetch(WEB_API_HISTORY_URL, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body,
      keepalive: true,
      signal: AbortSignal.timeout(8000),
    })
    if (direct.ok) {
      const json = await direct.json().catch(() => null) as { state?: boolean } | null
      return json?.state === true
    }
  }
  catch {
    // 直连失败（网络/权限异常）→ 后台通道兜底
  }

  // 后备通道：chrome.runtime（ISOLATED）或 bridge（MAIN） → background fetch
  const response = await sendHistoryMessage<{ success: boolean }>({
    type: 'SET_NATIVE_HISTORY',
    data: {
      pickCode: params.pickCode,
      shareId: '0',
      currentTime: Math.max(0, params.currentTime),
      definition: 0,
      watchEnd: params.watchEnd,
    },
  })
  return response?.success === true
}

/**
 * 崩溃兜底校准（网盘列表页加载时调用）：把「本地已写、云端没写上」的进度
 * （updatedAt > syncedAt，突然关浏览器导致关键点同步没跑完的）补写到云端，
 * 保证刷新网盘列表后显示准确。写成功才标记 synced，失败留待下次。
 */
export async function calibrateUnsyncedProgress(): Promise<void> {
  const unsynced = loadUnsyncedLocalProgress()
  await Promise.all(Object.entries(unsynced).map(async ([pickCode, currentTime]) => {
    try {
      const ok = await saveHistory({ pickCode, currentTime, duration: 0, watchEnd: false })
      if (ok) markLocalSynced(pickCode)
    }
    catch {
      // 校准失败不阻塞列表页，留待下次加载重试
    }
  }))
}
