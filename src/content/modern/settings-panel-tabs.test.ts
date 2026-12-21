// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderModernSettings } from './settings-panel'
import { resetModernSettings } from './settings'

function mount(): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  renderModernSettings(document, container)
  return container
}

function tabsOf(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.m115-settings-tab'))
}

function pressKey(el: HTMLElement, key: string): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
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

describe('新版设置 · 页签键盘可达性', () => {
  it('默认激活第一页：roving tabindex、aria-controls 与 tabpanel 关联完整', () => {
    const container = mount()
    const tabs = tabsOf(container)

    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(tabs[0].tabIndex).toBe(0)
    expect(tabs.slice(1).every(tab => tab.tabIndex === -1)).toBe(true)
    expect(tabs.every(tab => tab.getAttribute('aria-controls') === 'm115-settings-tabpanel')).toBe(true)

    const panel = container.querySelector<HTMLElement>('#m115-settings-tabpanel')
    expect(panel?.getAttribute('role')).toBe('tabpanel')
    expect(panel?.getAttribute('aria-labelledby')).toBe(tabs[0].id)
  })

  it('左右方向键循环切换并移动焦点', () => {
    const container = mount()
    const tabs = tabsOf(container)

    tabs[0].focus()
    pressKey(tabs[0], 'ArrowRight')
    expect(tabs[1].getAttribute('aria-selected')).toBe('true')
    expect(tabs[1].tabIndex).toBe(0)
    expect(tabs[0].tabIndex).toBe(-1)
    expect(document.activeElement).toBe(tabs[1])

    pressKey(tabs[1], 'ArrowLeft')
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[0])

    // 第一项继续左移回绕到最后一项（关于）
    pressKey(tabs[0], 'ArrowLeft')
    expect(tabs[tabs.length - 1].getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[tabs.length - 1])
  })

  it('Home / End 跳到首尾页签', () => {
    const container = mount()
    const tabs = tabsOf(container)

    pressKey(tabs[0], 'End')
    expect(tabs[tabs.length - 1].getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[tabs.length - 1])

    pressKey(tabs[tabs.length - 1], 'Home')
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[0])
  })

  it('Enter / Space 仍可激活当前页签', () => {
    const container = mount()
    const tabs = tabsOf(container)

    pressKey(tabs[2], 'Enter')
    expect(tabs[2].getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('.m115-chip-row')).not.toBeNull()

    pressKey(tabs[3], ' ')
    expect(tabs[3].getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('.m115-about-name')).not.toBeNull()
  })
})
