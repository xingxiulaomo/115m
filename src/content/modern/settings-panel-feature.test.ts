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

function sectionOf(container: HTMLElement, title: string): HTMLElement {
  const section = Array.from(container.querySelectorAll<HTMLElement>('.m115-pane-section'))
    .find(el => el.querySelector('.m115-pane-title')?.textContent === title)
  if (!section) throw new Error(`section not found: ${title}`)
  return section
}

function rowOf(container: HTMLElement, label: string): HTMLElement {
  const row = Array.from(container.querySelectorAll<HTMLElement>('.m115-lc-row'))
    .find(el => el.querySelector('.m115-lc-label')?.textContent === label)
  if (!row) throw new Error(`row not found: ${label}`)
  return row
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

describe('新版设置 · 功能开关按场景分区', () => {
  it('分为网格模式与压缩包解压，共 3 个控件；纯增强不再渲染', () => {
    const container = mount()
    openTab(container, '功能开关')

    const titles = Array.from(container.querySelectorAll('.m115-pane-section .m115-pane-title'))
      .map(el => el.textContent)
    expect(titles).toEqual(['网格模式', '压缩包解压'])

    const labels = Array.from(container.querySelectorAll('.m115-lc-label')).map(el => el.textContent)
    expect(labels).toEqual(['卡片尺寸', '单击卡片直接打开', '解压后删除原压缩包'])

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

    // 高清封面不再有独立开关：整页只剩「单击打开」「解压后删除」两个开关
    expect(container.querySelectorAll('.m115-lc-row .m115-toggle-switch input')).toHaveLength(2)
    const gridSection = sectionOf(container, '网格模式')
    expect(gridSection.querySelector('.m115-size-seg')).not.toBeNull()
    expect(gridSection.textContent).toContain('大图档自动使用高清封面')
  })

  it('切大图：写盘并提示内建高清封面；切回原生恢复提示', () => {
    const container = mount()
    openTab(container, '功能开关')
    const gridSection = sectionOf(container, '网格模式')
    const note = gridSection.querySelector('.m115-lc-note') as HTMLElement
    expect(note.textContent).toContain('当前 120 × 184；大图档才会使用高清封面')

    const largeBtn = Array.from(gridSection.querySelectorAll<HTMLElement>('.m115-size-seg-btn'))
      .find(b => b.textContent === '大图')
    largeBtn?.click()
    expect(getModernSettings().gridCardSize).toBe('large')
    expect(note.textContent).toContain('当前 144 × 220；已自动使用高清封面')

    const nativeBtn = Array.from(gridSection.querySelectorAll<HTMLElement>('.m115-size-seg-btn'))
      .find(b => b.textContent === '原生')
    nativeBtn?.click()
    expect(getModernSettings().gridCardSize).toBe('native')
    expect(note.textContent).toContain('大图档才会使用高清封面')
  })

  it('行为开关写盘：单击打开 / 解压后删除', () => {
    const container = mount()
    openTab(container, '功能开关')

    const clickInput = rowOf(container, '单击卡片直接打开').querySelector('input') as HTMLInputElement
    clickInput.checked = false
    clickInput.dispatchEvent(new Event('change', { bubbles: true }))
    expect(getModernSettings().gridClickOpen).toBe(false)

    const deleteInput = rowOf(container, '解压后删除原压缩包').querySelector('input') as HTMLInputElement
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
