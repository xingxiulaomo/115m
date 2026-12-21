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
  it('只剩「压缩包解压」一区；卡片尺寸已搬到网格工具栏，不在此重复', () => {
    const container = mount()
    openTab(container, '功能开关')

    const titles = Array.from(container.querySelectorAll('.m115-pane-section .m115-pane-title'))
      .map(el => el.textContent)
    expect(titles).toEqual(['压缩包解压'])

    const labels = Array.from(container.querySelectorAll('.m115-lc-label')).map(el => el.textContent)
    expect(labels).toEqual(['解压后删除原压缩包'])

    const text = container.textContent ?? ''
    for (const gone of [
      '卡片尺寸',
      '放大视频与文件夹封面',
      '放大网格封面并铺满卡片',
      '用 115m 看图器打开图片',
      '显示视频时长与观看进度角标',
      '标签/备注小标识移到第二行',
      '单击卡片直接打开',
    ]) {
      expect(text).not.toContain(gone)
    }

    // 尺寸档位入口只保留在网格工具栏的胶囊里
    expect(container.querySelector('.m115-size-seg')).toBeNull()
    expect(container.querySelectorAll('.m115-lc-row .m115-toggle-switch input')).toHaveLength(1)
    expect(getModernSettings().gridClickOpen).toBe(true)
  })

  it('解压后删除开关写盘', () => {
    const container = mount()
    openTab(container, '功能开关')

    const deleteInput = rowOf(container, '解压后删除原压缩包').querySelector('input') as HTMLInputElement
    deleteInput.checked = true
    deleteInput.dispatchEvent(new Event('change', { bubbles: true }))
    expect(getModernSettings().deleteArchiveAfterExtraction).toBe(true)
  })
})

describe('新版设置 · 列表悬浮菜单计数与上限', () => {
  it('快捷按钮展示实时计数', () => {
    const container = mount()
    openTab(container, '列表悬浮菜单')
    expect(container.querySelector('.m115-chip-count')?.textContent).toBe('2/4')
  })

  it('选满 4 个后其余芯片锁定且点击无效；去掉一个即解锁', () => {
    updateModernSettings({ quickMenuExtra: ['tag', 'comment', 'rating', 'copy'] })
    const container = mount()
    openTab(container, '列表悬浮菜单')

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
