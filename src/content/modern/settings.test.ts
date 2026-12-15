import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('modern settings 版本隔离', () => {
  let store: Record<string, string>
  let emitter: EventTarget

  beforeEach(() => {
    vi.resetModules()
    store = {}
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, val: string) => { store[key] = val },
      removeItem: (key: string) => { delete store[key] },
      clear: () => { store = {} },
    })

    emitter = new EventTarget()
    vi.stubGlobal('addEventListener', emitter.addEventListener.bind(emitter))
    vi.stubGlobal('removeEventListener', emitter.removeEventListener.bind(emitter))
    vi.stubGlobal('dispatchEvent', emitter.dispatchEvent.bind(emitter))
    vi.stubGlobal('window', {
      addEventListener: emitter.addEventListener.bind(emitter),
      removeEventListener: emitter.removeEventListener.bind(emitter),
      dispatchEvent: emitter.dispatchEvent.bind(emitter),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('默认顺序：全部文件置顶，云下载 → 星标 → 最近上传 → 回收站', async () => {
    const { getModernSettings, DEFAULT_MODERN_SIDEBAR_ORDER } = await import('./settings')
    expect(getModernSettings().sidebarOrder).toEqual(DEFAULT_MODERN_SIDEBAR_ORDER)
    expect(DEFAULT_MODERN_SIDEBAR_ORDER).toEqual([
      'wangpan', 'clouddownload', 'star', 'upload', 'recyclebin',
    ])
  })

  it('使用独立存储键，不污染旧版 key', async () => {
    const { updateModernSettings, MODERN_SETTINGS_KEY } = await import('./settings')
    updateModernSettings({ sidebarOrder: ['wangpan', 'star'] })

    expect(MODERN_SETTINGS_KEY).toBe('m115:modern:settings')
    expect(store[MODERN_SETTINGS_KEY]).toBeTruthy()
    expect(store['m115_user_settings']).toBeUndefined()
    expect(store['m115_sidebar_enabled']).toBeUndefined()
  })

  it('任意顺序都会被持久化，且全部文件强制置顶', async () => {
    const { updateModernSettings, getModernSettings } = await import('./settings')

    updateModernSettings({ sidebarOrder: ['recyclebin', 'star', 'wangpan', 'upload'] })

    expect(getModernSettings().sidebarOrder).toEqual(['wangpan', 'recyclebin', 'star', 'upload'])
  })

  it('脏数据去重并剔除非法项', async () => {
    const { getModernSettings, MODERN_SETTINGS_KEY } = await import('./settings')
    store[MODERN_SETTINGS_KEY] = JSON.stringify({
      sidebarOrder: ['star', 'star', 123, null, 'clouddownload', 'unknown-id'],
    })

    // 未知 id 在渲染时由 catalog 过滤，这里只保证结构干净
    expect(getModernSettings().sidebarOrder).toEqual(['wangpan', 'star', 'clouddownload', 'unknown-id'])
  })

  it('超过上限按 12 项截断，全部文件仍置顶', async () => {
    const { getModernSettings, MODERN_SETTINGS_KEY, MAX_MODERN_SIDEBAR_ITEMS } = await import('./settings')
    store[MODERN_SETTINGS_KEY] = JSON.stringify({
      sidebarOrder: [
        'wangpan', 'clouddownload', 'star', 'upload', 'recyclebin', 'receive',
        'operations', 'tags', 'share', 'local', 'listen', 'watch', 'family', 'notes', 'album', 'wechat',
      ],
    })

    const order = getModernSettings().sidebarOrder
    expect(MAX_MODERN_SIDEBAR_ITEMS).toBe(12)
    expect(order).toHaveLength(12)
    expect(order[0]).toBe('wangpan')
    expect(order).not.toContain('wechat')
  })

  it('不响应旧版设置事件', async () => {
    const { subscribeModernSettings, getModernSettings } = await import('./settings')
    const seen: string[][] = []
    const off = subscribeModernSettings(next => seen.push(next.sidebarOrder))

    // 模拟旧版广播
    emitter.dispatchEvent(new CustomEvent('m115:settings-change', { detail: { sidebarEnabledIds: [] } }))

    off()
    expect(seen).toEqual([])
    expect(getModernSettings().sidebarOrder).toContain('wangpan')
  })

  it('网格附加开关默认开启，可独立关闭并持久化', async () => {
    const { getModernSettings, updateModernSettings, MODERN_SETTINGS_KEY } = await import('./settings')
    expect(getModernSettings().gridVideoBadge).toBe(true)
    expect(getModernSettings().gridBadgeOnSecondLine).toBe(true)
    expect(getModernSettings().gridCoverHd).toBe(false)

    updateModernSettings({ gridVideoBadge: false, gridBadgeOnSecondLine: false, gridCoverHd: true })
    expect(getModernSettings().gridVideoBadge).toBe(false)
    expect(getModernSettings().gridBadgeOnSecondLine).toBe(false)
    expect(getModernSettings().gridCoverHd).toBe(true)
    expect(JSON.parse(store[MODERN_SETTINGS_KEY]!)).toMatchObject({
      gridVideoBadge: false,
      gridBadgeOnSecondLine: false,
      gridCoverHd: true,
    })
  })

  it('悬浮菜单：默认隐藏分享、注入标签与备注', async () => {
    const { getModernSettings } = await import('./settings')
    expect(getModernSettings().quickMenuHide).toEqual(['share'])
    expect(getModernSettings().quickMenuExtra).toEqual(['tag', 'comment'])
  })

  it('悬浮菜单：脏数据过滤未知 id / 去重，快捷按钮按上限截断', async () => {
    const { getModernSettings, MODERN_SETTINGS_KEY, MAX_QUICK_MENU_EXTRA } = await import('./settings')
    store[MODERN_SETTINGS_KEY] = JSON.stringify({
      quickMenuHide: ['share', 'share', 'delete', 42],
      quickMenuExtra: ['tag', 'unknown-action', 'tag', 'comment', 'rating', 'copy', 'properties'],
    })

    const settings = getModernSettings()
    // delete 不在可隐藏名单（下载/删除/更多不可藏），未知 id 剔除，重复去重
    expect(settings.quickMenuHide).toEqual(['share'])
    expect(MAX_QUICK_MENU_EXTRA).toBe(4)
    expect(settings.quickMenuExtra).toEqual(['tag', 'comment', 'rating', 'copy'])
  })
})
