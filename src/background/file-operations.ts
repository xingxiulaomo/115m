/**
 * 文件操作 handler：移动文件、删除文件、刷新列表
 */
import type {
  MsgDeleteFile,
  MsgDeleteRefreshed,
  MsgMoveRefreshed,
  MsgRequestMoveRefresh,
} from '../shared/messages'
import { purgeVideoCachesFromStorage } from '../lib/cover-storage'
import {
  deleteFileIn115Page,
  refreshListPageIn115Tab,
} from '../platform/115/file-actions'
import { find115TabId, query115Tabs, queryPlayerTabs } from '../platform/115/main-world'
import { invalidatePlaylistCache } from './media-info'

export function filterTabsInWindow(tabs: chrome.tabs.Tab[], windowId?: number): chrome.tabs.Tab[] {
  if (!windowId) return tabs
  return tabs.filter(tab => tab.windowId === windowId)
}

export async function handleMoveSuccessRefresh(
  message?: MsgRequestMoveRefresh,
  _sender?: chrome.runtime.MessageSender,
) {
  invalidatePlaylistCache()
  const fileId = message?.data?.fileId
  const pickCode = message?.data?.pickCode

  const moveMessage: MsgMoveRefreshed = {
    type: 'MOVE_REFRESHED',
    data: fileId || pickCode ? { fileId, pickCode } : undefined,
  }

  const playerTabs = await queryPlayerTabs()
  for (const tab of playerTabs) {
    if (tab.id) {
      chrome.tabs.sendMessage(tab.id, moveMessage).catch(() => {})
    }
  }

  const allTabs = await query115Tabs()
  for (const tab of allTabs) {
    if (tab.id && !playerTabs.some(pt => pt.id === tab.id)) {
      chrome.tabs.sendMessage(tab.id, moveMessage).catch(() => {})
      try {
        await refreshListPageIn115Tab(tab.id)
      }
      catch (e) {
        console.warn('[115m] executeScript refresh failed:', e)
      }
    }
  }
  return { success: true }
}

export async function handleDeleteFile(
  message: MsgDeleteFile,
  sender?: chrome.runtime.MessageSender,
) {
  const tabId = await find115TabId(sender)
  if (!tabId) {
    return { ok: false, error: 'no 115.com tab found' }
  }

  const { fileId, parentId, pickCode } = message.data
  const result = await deleteFileIn115Page(tabId, { fileId, parentId }) as { ok?: boolean, error?: string } | undefined
  if (result?.ok) {
    invalidatePlaylistCache(parentId || undefined)
    // 删除成功 → 顺手清掉该视频的封面持久层缓存，避免把整套抽帧引擎打进 SW
    if (pickCode) {
      await purgeVideoCachesFromStorage(pickCode).catch(() => {})
    }
    await handleDeleteSuccessRefresh(
      {
        type: 'DELETE_REFRESHED',
        data: { fileId, parentId, pickCode },
      },
      sender?.tab?.windowId,
    )
  }
  return result ?? { ok: false, error: 'delete executeScript empty' }
}

export async function handleDeleteSuccessRefresh(message: MsgDeleteRefreshed, _windowId?: number) {
  const { fileId, parentId, pickCode } = message.data

  const playerTabs = await queryPlayerTabs()
  for (const tab of playerTabs) {
    if (tab.id) {
      chrome.tabs.sendMessage(tab.id, { type: 'DELETE_REFRESHED', data: { fileId, parentId, pickCode } }).catch(() => {})
    }
  }

  const allTabs = await query115Tabs()
  for (const tab of allTabs) {
    if (tab.id && !playerTabs.some(pt => pt.id === tab.id)) {
      chrome.tabs.sendMessage(tab.id, { type: 'DELETE_REFRESHED', data: { fileId, parentId, pickCode } }).catch(() => {})
      try {
        await refreshListPageIn115Tab(tab.id)
      }
      catch (e) {
        console.warn('[115m] executeScript refresh failed:', e)
      }
    }
  }

  return { ok: true }
}
