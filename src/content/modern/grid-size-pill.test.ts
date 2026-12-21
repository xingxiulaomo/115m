// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./grid-size-pill.css?inline', () => ({ default: '/* grid size pill css */' }))

import {
  GRID_SIZE_ANCHOR_ATTR,
  GRID_SIZE_HOST_ATTR,
  GRID_SIZE_PILL_ATTR,
  GRID_SIZE_STYLE_ID,
  initModernGridSizePill,
  isModernGridMode,
} from './grid-size-pill'
import { getModernSettings, resetModernSettings, updateModernSettings } from './settings'

const PILL = `[${GRID_SIZE_PILL_ATTR}]`

interface Fixture {
  host: HTMLElement
  viewGroup: HTMLElement
  area: HTMLElement
}

function mount(mode: 'grid' | 'list' | 'empty-grid' = 'grid'): Fixture {
  document.body.innerHTML = `
    <div class="sticky">
      <div class="relative" id="host">
        <div data-netdisk-toolbar="true">
          <div class="left"></div>
          <div class="right">
            <div class="view-group">
              <button data-netdisk-view="list" title="列表视图"></button>
              <button data-netdisk-view="grid" title="网格视图"></button>
            </div>
            <button class="pane"></button>
          </div>
        </div>
      </div>
      <div class="breadcrumb"></div>
      <div aria-label="网盘文件区域" style="${mode === 'list' ? 'display: block' : 'display: grid'}">
        ${mode === 'grid' ? '<div class="file-grid-item" data-file-id="f1"></div>' : ''}
      </div>
    </div>`
  return {
    host: document.getElementById('host') as HTMLElement,
    viewGroup: document.querySelector('.view-group') as HTMLElement,
    area: document.querySelector('[aria-label="网盘文件区域"]') as HTMLElement,
  }
}

function waitFrame(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 60))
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

describe('网格尺寸胶囊 · 挂载与位置', () => {
  it('网格模式下挂在视图切换器正下方，并给工具栏宿主预留高度带', () => {
    const { host, viewGroup } = mount('grid')
    const off = initModernGridSizePill(document)
    try {
      const pill = document.querySelector(PILL) as HTMLElement
      expect(pill).not.toBeNull()
      expect(pill.parentElement).toBe(viewGroup)
      expect(viewGroup.hasAttribute(GRID_SIZE_ANCHOR_ATTR)).toBe(true)
      expect(host.hasAttribute(GRID_SIZE_HOST_ATTR)).toBe(true)
      expect(document.getElementById(GRID_SIZE_STYLE_ID)).not.toBeNull()

      const buttons = Array.from(pill.querySelectorAll('button'))
      expect(buttons.map(btn => btn.textContent)).toEqual(['原生', '大图'])
      expect(buttons[0].getAttribute('aria-pressed')).toBe('true')
      expect(buttons[1].getAttribute('aria-pressed')).toBe('false')
    }
    finally {
      off()
    }
  })

  it('列表模式不出现胶囊，也不预留高度带', () => {
    const { host } = mount('list')
    const off = initModernGridSizePill(document)
    try {
      expect(document.querySelector(PILL)).toBeNull()
      expect(host.hasAttribute(GRID_SIZE_HOST_ATTR)).toBe(false)
    }
    finally {
      off()
    }
  })

  it('空网格目录按文件区域 display:grid 兜底识别', () => {
    mount('empty-grid')
    expect(isModernGridMode(document)).toBe(true)
    const off = initModernGridSizePill(document)
    try {
      expect(document.querySelector(PILL)).not.toBeNull()
    }
    finally {
      off()
    }
  })

  it('列表 / 网格切换时跟随增删', async () => {
    const { host, area } = mount('list')
    const off = initModernGridSizePill(document)
    try {
      expect(document.querySelector(PILL)).toBeNull()

      area.style.display = 'grid'
      const item = document.createElement('div')
      item.className = 'file-grid-item'
      area.appendChild(item)
      await waitFrame()
      expect(document.querySelector(PILL)).not.toBeNull()
      expect(host.hasAttribute(GRID_SIZE_HOST_ATTR)).toBe(true)

      item.remove()
      area.style.display = 'block'
      await waitFrame()
      expect(document.querySelector(PILL)).toBeNull()
      expect(host.hasAttribute(GRID_SIZE_HOST_ATTR)).toBe(false)
    }
    finally {
      off()
    }
  })
})

describe('网格尺寸胶囊 · 档位切换', () => {
  it('点「大图」写盘并即时高亮，点回「原生」复原', () => {
    mount('grid')
    const off = initModernGridSizePill(document)
    try {
      const [nativeBtn, largeBtn] = Array.from(document.querySelectorAll<HTMLButtonElement>(`${PILL} button`))

      largeBtn.click()
      expect(getModernSettings().gridCardSize).toBe('large')
      expect(largeBtn.classList.contains('is-active')).toBe(true)
      expect(nativeBtn.classList.contains('is-active')).toBe(false)

      nativeBtn.click()
      expect(getModernSettings().gridCardSize).toBe('native')
      expect(nativeBtn.classList.contains('is-active')).toBe(true)
    }
    finally {
      off()
    }
  })

  it('外部改设置（设置面板）时同步高亮', () => {
    mount('grid')
    const off = initModernGridSizePill(document)
    try {
      updateModernSettings({ gridCardSize: 'large' })
      const [nativeBtn, largeBtn] = Array.from(document.querySelectorAll<HTMLButtonElement>(`${PILL} button`))
      expect(largeBtn.classList.contains('is-active')).toBe(true)
      expect(largeBtn.getAttribute('aria-pressed')).toBe('true')
      expect(nativeBtn.classList.contains('is-active')).toBe(false)
    }
    finally {
      off()
    }
  })

  it('dispose 移除胶囊、属性与样式，DOM 总线退订', () => {
    const { host, viewGroup } = mount('grid')
    const off = initModernGridSizePill(document)
    off()

    expect(document.querySelector(PILL)).toBeNull()
    expect(host.hasAttribute(GRID_SIZE_HOST_ATTR)).toBe(false)
    expect(viewGroup.hasAttribute(GRID_SIZE_ANCHOR_ATTR)).toBe(false)
    expect(document.getElementById(GRID_SIZE_STYLE_ID)).toBeNull()
  })
})
