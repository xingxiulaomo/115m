/**
 * 媒体信息 handler：M3U8 获取、字幕获取、播放列表获取
 */
import type {
  MsgFetchM3u8,
  MsgFetchM3u8Text,
  MsgFetchPlaylist,
  MsgFetchSubtitles,
} from '../shared/messages'
import { parseM3u8Text } from '../lib/m3u8-parser'
import { drive115 } from '../lib/drive115'
import {
  fetchPlaylistIn115Page,
  fetchVideoInfoByPickCode,
} from '../platform/115/file-actions'
import { executeInMainWorld } from './helpers'
import { query115Tabs } from '../platform/115/main-world'
import { fetchWithTimeout } from '../lib/promise'
import { parseJsonText } from '../shared/utils'

/** 播放列表缓存 TTL：同一文件夹在短时间内重复进入播放器/刷新时复用，避免每次全量拉取 */
const PLAYLIST_CACHE_TTL_MS = 10_000
const PLAYLIST_CACHE_MAX_ENTRIES = 20
const playlistCache = new Map<string, { ts: number, list: unknown[], path: unknown[] }>()
const playlistInFlight = new Map<string, Promise<{ list: unknown[], path: unknown[], error?: string }>>()

/** 使播放列表缓存失效（删除/移动文件后清理过期目录快照） */
export function invalidatePlaylistCache(cid?: string): void {
  if (!cid) {
    playlistCache.clear()
    return
  }
  playlistCache.delete(`playlist:${cid}`)
  playlistCache.delete(`playlist:all:${cid}`)
}

function is115TabUrl(rawUrl?: string): boolean {
  if (!rawUrl) return true
  try {
    const hostname = new URL(rawUrl).hostname
    return hostname === '115.com' || hostname.endsWith('.115.com')
  }
  catch {
    return false
  }
}

async function resolvePlaylistTabId(sender?: chrome.runtime.MessageSender): Promise<number | undefined> {
  if (sender?.tab?.id && !sender.tab.discarded && is115TabUrl(sender.tab.url)) {
    return sender.tab.id
  }
  const tabs = await query115Tabs()
  return tabs.find(tab => tab.id && !tab.discarded)?.id ?? tabs[0]?.id
}

function getCachedPlaylist(key: string): { list: unknown[], path: unknown[] } | null {
  const cached = playlistCache.get(key)
  if (!cached) return null
  if (Date.now() - cached.ts > PLAYLIST_CACHE_TTL_MS) {
    playlistCache.delete(key)
    return null
  }
  playlistCache.delete(key)
  playlistCache.set(key, cached)
  return { list: cached.list, path: cached.path }
}

function setCachedPlaylist(key: string, list: unknown[], path: unknown[]): void {
  playlistCache.delete(key)
  if (playlistCache.size >= PLAYLIST_CACHE_MAX_ENTRIES) {
    const oldest = playlistCache.keys().next().value
    if (oldest !== undefined) playlistCache.delete(oldest)
  }
  playlistCache.set(key, { ts: Date.now(), list, path })
}

export async function handleFetchM3u8(message: MsgFetchM3u8) {
  try {
    const text = await drive115.fetchM3u8TextWithRetry(message.data.pickCode)
    return { list: parseM3u8Text(text), text }
  }
  catch (e: any) {
    return { error: e?.message || String(e) }
  }
}

export async function handleFetchM3u8Text(message: MsgFetchM3u8Text) {
  try {
    const text = await drive115.fetchM3u8TextWithRetry(message.data.pickCode)
    return { text }
  }
  catch (e: any) {
    return { error: e?.message || String(e) }
  }
}

export async function handleFetchSubtitles(message: MsgFetchSubtitles, sender?: chrome.runtime.MessageSender) {
  try {
    const pickCode = encodeURIComponent(message.data.pickCode)

    const url = `https://webapi.115.com/movies/subtitle?pickcode=${pickCode}`

    try {
      const mainWorldResult = await executeInMainWorld(sender, url)
      if (mainWorldResult?.ok && mainWorldResult.text) {
        const parsed = parseJsonText(mainWorldResult.text)

        if (parsed) return parsed
      }
    } catch (e) {
      console.warn('[115m][bg] script injection fetch failed', e)
    }

    // 备用 fallback: 直接在 background fetch
    const res = await fetchWithTimeout(url, {
      credentials: 'include',
      headers: {
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'X-Requested-With': 'XMLHttpRequest',
      },
    }, 15000)

    const text = await res.text()
    const result = parseJsonText(text)

    if (result) {
      return result
    }

    return { data: [], error: 'empty' }
  }
  catch (e: any) {
    console.warn('[115m][bg] fetch subtitles failed', e)
    return { data: [], error: e?.message || String(e) }
  }
}

export async function handleFetchPlaylist(message: MsgFetchPlaylist, sender?: chrome.runtime.MessageSender) {
  try {
    const tabId = await resolvePlaylistTabId(sender)
    if (!tabId) return { error: 'no 115.com tab found', list: [], path: [] }

    let { cid } = message.data
    const { pickCode } = message.data

    if (!cid && pickCode) {
      const videoResult = await fetchVideoInfoByPickCode(tabId, pickCode) as any
      if (videoResult?.state) {
        cid = videoResult.parent_id || videoResult.data?.parent_id || ''
      }
      if (!cid) {
        console.warn('[115m] FETCH_PLAYLIST: could not get parent_id from video info')
        return { error: 'no cid available', list: [], path: [] }
      }
    }

    if (!cid) return { error: 'no cid provided', list: [], path: [] }

    const all = !!message.data.all
    // 只要面包屑：不拉整目录、不进缓存（移动后校正路径用）
    if (message.data.pathOnly) {
      const pathResult = await fetchPlaylistIn115Page(tabId, cid, false, true) as any
      if (!pathResult?.state) {
        return { error: pathResult?.error || 'API error', list: [], path: [] }
      }
      return { list: [], path: pathResult.path ?? [] }
    }

    const cacheKey = all ? `playlist:all:${cid}` : `playlist:${cid}`
    const cached = getCachedPlaylist(cacheKey)
    if (cached) return cached

    const existingFlight = playlistInFlight.get(cacheKey)
    if (existingFlight) return await existingFlight

    const targetCid = cid
    const requestPromise = (async () => {
      try {
        const result = await fetchPlaylistIn115Page(tabId, targetCid, all) as any
        if (!result?.state) {
          return { error: result?.error || 'API error', list: [], path: [] }
        }
        const list = result.data ?? []
        const path = result.path ?? []
        setCachedPlaylist(cacheKey, list, path)
        return { list, path }
      }
      finally {
        playlistInFlight.delete(cacheKey)
      }
    })()

    playlistInFlight.set(cacheKey, requestPromise)
    return await requestPromise
  }
  catch (e) {
    return { error: String(e), list: [], path: [] }
  }
}
