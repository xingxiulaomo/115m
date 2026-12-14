/**
 * 115m 2.0 · 播放列表业务适配层（Layer 1）
 * 通过桥接调用扩展后台，拉取同目录剧集列表、面包屑路径与按需观看进度。
 * 注意：v2 运行于 MAIN 世界，无法直连 chrome.runtime，所有特权请求必须走 bridge。
 */

import { fetchPlaylistResponse } from '../services/player-api'
import { fetchBreadcrumbPath } from '../services/player-services'
import { normalizePlaylistItems } from '../stream/playlist'
import { buildPlaylistProgressSnapshot, type PlayHistoryMap } from '../services/history'
import type { OverlayPathItem, OverlayPlaylistItem } from '../types/overlay-types'
import { callExtensionBridge } from '../runtime/bridge-client'

export interface LoadedPlaylist {
  items: OverlayPlaylistItem[]
  path: OverlayPathItem[]
}

/** 仅拉取列表与面包屑路径，零阻塞立即就绪；播放进度改由抽屉可视区按需懒加载。 */
export async function loadPlaylist(cid: string, pickCode: string): Promise<LoadedPlaylist> {
  const response = await fetchPlaylistResponse(bridgeSender as never, cid, pickCode)
  const items = normalizePlaylistItems(response?.list || [])
  return {
    items,
    path: response?.path ?? [],
  }
}

/** 独立拉取面包屑路径（旧实现即以此方式获取，cid 传空由后台按 pickCode 推导）。 */
export async function loadBreadcrumb(pickCode: string): Promise<OverlayPathItem[]> {
  return await fetchBreadcrumbPath(bridgeSender as never, '', pickCode)
}

/**
 * 按目录 cid 取面包屑。
 *
 * 移动成功后用它校正路径：cid 是确定的目标，接口直接返回该目录的完整路径，
 * 不依赖 `/files/video` 的 parent_id（那个在移动后会滞后，路径就会停在原地）。
 */
export async function loadBreadcrumbByCid(cid: string): Promise<OverlayPathItem[]> {
  if (!cid) return []
  const response = await fetchPlaylistResponse(bridgeSender as never, cid, '', true)
  return response?.path ?? []
}

function bridgeSender(message: unknown) {
  return callExtensionBridge(message)
}

/** 按指定 pickCode 批次拉取云端观看进度（仅用于抽屉打开时的可视区懒水合）。 */
export async function fetchPlaylistProgressMap(pickCodes: string[]): Promise<PlayHistoryMap | null> {
  const unique = Array.from(new Set(pickCodes)).filter(Boolean)
  if (unique.length === 0) return {}

  return await callExtensionBridge<PlayHistoryMap>({
    type: 'GET_NATIVE_HISTORY_MAP',
    data: { pickCodes: unique, shareId: '0' },
  })
}

/** 纯函数：把历史进度映射增量合并进播放列表，状态无变化时保持原数组与节点引用不变。 */
export function applyPlaylistProgressMap(
  items: OverlayPlaylistItem[],
  historyMap: PlayHistoryMap,
): { items: OverlayPlaylistItem[], changed: boolean } {
  if (items.length === 0) return { items, changed: false }

  let changed = false
  const next = items.map((item) => {
    const record = historyMap[item.pickCode]
    if (!record) return item

    if (record.watchEnd) {
      if (item.watched === true && item.progressSec === undefined && item.progressPercent === undefined) {
        return item
      }
      changed = true
      const updated = { ...item, watched: true }
      delete updated.progressSec
      delete updated.progressPercent
      return updated
    }

    if (!record.currentTime) return item

    // 115 历史接口不返回总时长，用列表项的时长补上
    const snapshot = buildPlaylistProgressSnapshot({
      currentTime: record.currentTime,
      duration: item.duration || 0,
      watchEnd: record.watchEnd,
    })
    if (!snapshot) return item

    if (
      item.watched !== true
      && item.progressSec === snapshot.progressSec
      && item.progressPercent === snapshot.progressPercent
    ) {
      return item
    }

    changed = true
    const updated = {
      ...item,
      progressSec: snapshot.progressSec,
      progressPercent: snapshot.progressPercent,
    }
    delete updated.watched
    return updated
  })

  return changed ? { items: next, changed: true } : { items, changed: false }
}
