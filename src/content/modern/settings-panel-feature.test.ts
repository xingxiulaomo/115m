// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderModernSettings } from './settings-panel'
import { getModernSettings, resetModernSettings, updateModernSettings } from './settings'

function mount(): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  renderModernSettings(document, container)
  return container
}

function openTab(container: HTMLElement, label: string): void {
  const tab = Array.from(container.querySelectorAll<HTMLElement>('.m115-settings-tab'))
    .find(el => el.textContent === label)
  tab?.click()
}

function cards(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.m115-feature-card'))
}

function cardOf(container: HTMLElement, title: string): HTMLElement {
  const card = cards(container).find(c => c.querySelector('.m115-feature-card-title')?.textContent === title)
  if (!card) throw new Error(`card not found: ${title}`)
  return card
}

// jsdom 默认 url 下 localStorage 不可用，设置仓库会降级回默认值；用内存桩顶替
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

describe('新版设置 · 功能开关双列卡片', () => {
  it('只保留 4 个有真实权衡的控件，纯增强开关不再渲染', () => {
    const container = mount()
    openTab(container, '功能开关')

    expect(cards(container).map(c => c.querySelector('.m115-feature-card-title')?.textContent))
      .toEqual(['卡片尺寸', '高清封面', '单击卡片直接打开', '解压后删除原压缩包'])

    const text = container.textContent ?? ''
    for (const gone of [
      '放大视频与文件夹封面',
      '放大网格封面并铺满卡片',
      '用 115m 看图器打开图片',
      '显示视频时长与观看进度角标',
      '标签/备注小标识移到第二行',
    ]) {
      expect(text).not.toContain(gone)
    }
  })

  it('原生档高清封面联动禁用；切大图后启用并写盘', () => {
    const container = mount()
    openTab(container, '功能开关')

    const hdCard = cardOf(container, '高清封面')
    const hdInput = hdCard.querySelector('input') as HTMLInputElement
    expect(hdInput.disabled).toBe(true)
    expect(hdCard.classList.contains('is-disabled')).toBe(true)

    const largeBtn = Array.from(container.querySelectorAll<HTMLElement>('.m115-size-seg-btn'))
      .find(b => b.textContent === '大图')
    largeBtn?.click()
    expect(getModernSettings().gridCardSize).toBe('large')
    expect(hdInput.disabled).toBe(false)
    expect(hdCard.classList.contains('is-disabled')).toBe(false)
    expect(cardOf(container, '卡片尺寸').querySelector('.m115-feature-card-note')?.textContent)
      .toContain('144 × 220')

    hdInput.checked = true
    hdInput.dispatchEvent(new Event('change', { bubbles: true }))
    expect(getModernSettings().gridCoverHd).toBe(true)
  })

  it('大图档进入面板时高清封面可用，切回原生立即禁用', () => {
    updateModernSettings({ gridCardSize: 'large', gridCoverHd: true })
    const container = mount()
    openTab(container, '功能开关')

    const hdInput = cardOf(container, '高清封面').querySelector('input') as HTMLInputElement
    expect(hdInput.disabled).toBe(false)
    expect(hdInput.checked).toBe(true)

    const nativeBtn = Array.from(container.querySelectorAll<HTMLElement>('.m115-size-seg-btn'))
      .find(b => b.textContent === '原生')
    nativeBtn?.click()
    expect(hdInput.disabled).toBe(true)
    // 禁用只锁 UI，不改动存值
    expect(getModernSettings().gridCoverHd).toBe(true)
  })

  it('行为开关写盘：单击打开 / 解压后删除', () => {
    const container = mount()
    openTab(container, '功能开关')

    const clickInput = cardOf(container, '单击卡片直接打开').querySelector('input') as HTMLInputElement
    clickInput.checked = false
    clickInput.dispatchEvent(new Event('change', { bubbles: true }))
    expect(getModernSettings().gridClickOpen).toBe(false)

    const deleteInput = cardOf(container, '解压后删除原压缩包').querySelector('input') as HTMLInputElement
    deleteInput.checked = true
    deleteInput.dispatchEvent(new Event('change', { bubbles: true }))
    expect(getModernSettings().deleteArchiveAfterExtraction).toBe(true)
  })
})

describe('新版设置 · 悬浮菜单计数与上限', () => {
  it('快捷按钮展示实时计数', () => {
    const container = mount()
    openTab(container, '悬浮菜单')
    expect(container.querySelector('.m115-chip-count')?.textContent).toBe('2/4')
  })

  it('选满 4 个后其余芯片锁定且点击无效；去掉一个即解锁', () => {
    updateModernSettings({ quickMenuExtra: ['tag', 'comment', 'rating', 'copy'] })
    const container = mount()
    openTab(container, '悬浮菜单')

    expect(container.querySelector('.m115-chip-count')?.textContent).toBe('4/4')
    const locked = Array.from(container.querySelectorAll<HTMLElement>('.m115-chip.is-locked'))
    expect(locked).toHaveLength(5)
    locked[0].click()
    expect(getModernSettings().quickMenuExtra).toHaveLength(4)

    // 第二组才是快捷按钮（第一组是隐藏原生）
    const extraRow = container.querySelectorAll<HTMLElement>('.m115-chip-row')[1]
    const selected = extraRow.querySelector<HTMLElement>('.m115-chip[aria-pressed="true"]')
    selected?.click()
    expect(getModernSettings().quickMenuExtra).toHaveLength(3)
    expect(container.querySelector('.m115-chip-count')?.textContent).toBe('3/4')
    expect(container.querySelectorAll('.m115-chip.is-locked')).toHaveLength(0)
  })
})

describe('新版设置 · 侧栏导航提示', () => {
  it('提示说明全部文件固定置顶', () => {
    const container = mount()
    expect(container.querySelector('.m115-pane-hint')?.textContent).toContain('全部文件固定置顶')
  })
})