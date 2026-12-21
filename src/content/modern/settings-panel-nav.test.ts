// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderModernNavPane } from './settings-panel'
import {
  DEFAULT_MODERN_SIDEBAR_ORDER,
  getModernSettings,
  MAX_MODERN_SIDEBAR_ITEMS,
  resetModernSettings,
  updateModernSettings,
} from './settings'
import { NAV_CATALOG } from '../../shared/nav/catalog'

function mount(): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  renderModernNavPane(document, container)
  return container
}

function rowById(container: HTMLElement, id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`.m115-nav-row[data-id="${id}"]`)
}

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value) },
    removeItem: (key: string) => { store.delete(key) },
    clear: () => { store.clear() },
  })
})

afterEach(() => {
  document.body.innerHTML = ''
  resetModernSettings()
  vi.unstubAllGlobals()
})

describe('新版设置 · 侧栏导航页', () => {
  it('默认 5 项启用；全部文件固定置顶且开关禁用', () => {
    const container = mount()
    const enabledIds = Array.from(container.querySelectorAll<HTMLElement>('.m115-nav-row.is-enabled'))
      .map(row => row.dataset.id)
    expect(enabledIds).toEqual(DEFAULT_MODERN_SIDEBAR_ORDER)
    expect(rowById(container, 'wangpan')?.querySelector('input')?.disabled).toBe(true)
    expect(container.querySelector('.m115-pane-col-count')?.textContent).toBe('5 / 12')
  })

  it('点击未启用行追加到末尾并持久化', () => {
    const container = mount()
    rowById(container, 'receive')?.click()

    expect(getModernSettings().sidebarOrder).toEqual([
      ...DEFAULT_MODERN_SIDEBAR_ORDER,
      'receive',
    ])
    expect(rowById(container, 'receive')?.classList.contains('is-enabled')).toBe(true)
  })

  it('关闭开关把项移出顺序', () => {
    const container = mount()
    const input = rowById(container, 'upload')?.querySelector('input') as HTMLInputElement
    input.checked = false
    input.dispatchEvent(new Event('change', { bubbles: true }))

    expect(getModernSettings().sidebarOrder).not.toContain('upload')
    expect(rowById(container, 'upload')?.classList.contains('is-disabled')).toBe(true)
  })

  it('达到 12 项上限后未启用行锁定，点击无效', () => {
    const fullOrder = NAV_CATALOG.map(entry => entry.id).slice(0, MAX_MODERN_SIDEBAR_ITEMS)
    updateModernSettings({ sidebarOrder: fullOrder })

    const container = mount()
    expect(container.querySelector<HTMLElement>('.m115-pane-notice')?.hidden).toBe(false)

    const disabledRow = container.querySelector<HTMLElement>('.m115-nav-row.is-disabled')
    expect(disabledRow?.classList.contains('is-locked')).toBe(true)
    disabledRow?.click()
    expect(getModernSettings().sidebarOrder).toEqual(fullOrder)
  })

  it('恢复默认回到默认顺序', () => {
    updateModernSettings({ sidebarOrder: ['wangpan', 'star'] })
    const container = mount()

    container.querySelector<HTMLElement>('.m115-pane-reset')?.click()
    expect(getModernSettings().sidebarOrder).toEqual(DEFAULT_MODERN_SIDEBAR_ORDER)
    expect(container.querySelector('.m115-pane-col-count')?.textContent).toBe('5 / 12')
  })
})
