import { beforeEach, describe, expect, it, vi } from 'vitest'
import { filterTabsInWindow, handleDeleteSuccessRefresh, handleMoveSuccessRefresh } from './file-operations'
import * as mainWorld from '../platform/115/main-world'
import * as fileActions from '../platform/115/file-actions'

describe('filterTabsInWindow', () => {
  const tabs = [
    { id: 1, windowId: 10 },
    { id: 2, windowId: 10 },
    { id: 3, windowId: 20 },
  ] as chrome.tabs.Tab[]

  it('filters tabs to the given window', () => {
    const filtered = filterTabsInWindow(tabs, 10)
    expect(filtered.map(t => t.id)).toEqual([1, 2])
  })

  it('returns all tabs when windowId is missing', () => {
    expect(filterTabsInWindow(tabs, undefined)).toHaveLength(3)
    expect(filterTabsInWindow(tabs)).toHaveLength(3)
  })
})

describe('handleDeleteSuccessRefresh & handleMoveSuccessRefresh', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('chrome', {
      tabs: {
        sendMessage: vi.fn().mockResolvedValue(true),
      },
    })
    vi.spyOn(mainWorld, 'queryPlayerTabs').mockResolvedValue([
      { id: 100, windowId: 1 } as chrome.tabs.Tab,
    ])
    vi.spyOn(mainWorld, 'query115Tabs').mockResolvedValue([
      { id: 100, windowId: 1 } as chrome.tabs.Tab,
      { id: 200, windowId: 2 } as chrome.tabs.Tab, // 处于不同窗口的网盘列表 Tab
    ])
    vi.spyOn(fileActions, 'refreshListPageIn115Tab').mockResolvedValue(undefined)
  })

  it('跨窗口广播删除刷新：主窗口列表即使 windowId 不同也能收到并触发官方刷新', async () => {
    await handleDeleteSuccessRefresh({
      type: 'DELETE_REFRESHED',
      data: { fileId: 'f1', parentId: '0', pickCode: 'p1' },
    }, 1)

    // 给所有 tab 发送了 DELETE_REFRESHED
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(100, {
      type: 'DELETE_REFRESHED',
      data: { fileId: 'f1', parentId: '0', pickCode: 'p1' },
    })
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(200, {
      type: 'DELETE_REFRESHED',
      data: { fileId: 'f1', parentId: '0', pickCode: 'p1' },
    })
    // 列表页执行了刷新注入
    expect(fileActions.refreshListPageIn115Tab).toHaveBeenCalledWith(200)
  })

  it('跨窗口广播移动刷新：主窗口列表即使 windowId 不同也能收到并触发官方刷新', async () => {
    await handleMoveSuccessRefresh({
      type: 'REQUEST_MOVE_REFRESH',
      data: { fileId: 'f1' },
    })

    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(200, {
      type: 'MOVE_REFRESHED',
      data: { fileId: 'f1' },
    })
    expect(fileActions.refreshListPageIn115Tab).toHaveBeenCalledWith(200)
  })
})
