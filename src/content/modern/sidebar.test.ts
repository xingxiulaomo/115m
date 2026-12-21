// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('../../shared/ui/modal-shell.css?inline', () => ({ default: '' }))

import {
  initModernSidebar,
  renderModernSidebar,
  MODERN_SIDEBAR_CONTAINER_ID,
} from './sidebar'
import { MODERN_PREHIDE_ID, MODERN_SETTINGS_BTN_ID, MODERN_SETTINGS_CSS_ID } from './sidebar-chrome'
import { DEFAULT_MODERN_SIDEBAR_ORDER } from './settings'

function mountAside() {
  document.head.innerHTML = ''
  document.body.innerHTML = `
    <aside class="container-leftside">
      <nav></nav>
      <div class="flex-col">
        <div class="flex-shrink-0">
          <div class="relative"><div class="relative" title="个人资料"></div></div>
        </div>
      </div>
    </aside>
  `
}

function renderedIds(): string[] {
  return Array.from(document.querySelectorAll('.m115-modern-nav-item'))
    .map(el => (el as HTMLElement).dataset.id || '')
}

describe('modern sidebar 顺序驱动', () => {
  beforeEach(() => {
    mountAside()
  })

  it('按默认顺序渲染：全部文件 → 云下载 → 星标 → 最近上传 → 回收站', () => {
    renderModernSidebar(document, { sidebarOrder: DEFAULT_MODERN_SIDEBAR_ORDER })

    expect(renderedIds()).toEqual(['wangpan', 'clouddownload', 'star', 'upload', 'recyclebin'])
  })

  it('自定义顺序被严格遵循', () => {
    renderModernSidebar(document, {
      sidebarOrder: ['wangpan', 'recyclebin', 'star', 'clouddownload', 'upload'],
    })

    expect(renderedIds()).toEqual(['wangpan', 'recyclebin', 'star', 'clouddownload', 'upload'])
  })

  it('未知 id 被丢弃，不影响其他项渲染', () => {
    renderModernSidebar(document, {
      sidebarOrder: ['wangpan', 'ghost', 'star'],
    })

    expect(renderedIds()).toEqual(['wangpan', 'star'])
  })

  it('容器始终占据 nav 首位', () => {
    const nav = document.querySelector('aside.container-leftside nav') as HTMLElement
    const stray = document.createElement('a')
    nav.appendChild(stray)

    renderModernSidebar(document, { sidebarOrder: ['wangpan'] })

    expect(nav.firstElementChild?.id).toBe(MODERN_SIDEBAR_CONTAINER_ID)
  })

  it('注入设置面板 CSS 与防闪烁样式', () => {
    initModernSidebar(document)
    expect(document.getElementById(MODERN_SETTINGS_CSS_ID)).toBeTruthy()
    expect(document.getElementById(MODERN_PREHIDE_ID)).toBeTruthy()
  })

  it('初始化不抛错', () => {
    expect(() => initModernSidebar(document)).not.toThrow()
  })

  it('同顺序重复渲染不重建菜单项节点，且设置按钮按 id 幂等不重复插入', () => {
    renderModernSidebar(document, { sidebarOrder: ['wangpan', 'star'] })
    const firstItem = document.querySelector('.m115-modern-nav-item')
    const firstBtn = document.getElementById(MODERN_SETTINGS_BTN_ID)
    expect(firstItem).toBeTruthy()
    expect(firstBtn).toBeTruthy()

    renderModernSidebar(document, { sidebarOrder: ['wangpan', 'star'] })
    expect(document.querySelector('.m115-modern-nav-item')).toBe(firstItem)
    expect(document.querySelectorAll(`#${MODERN_SETTINGS_BTN_ID}`)).toHaveLength(1)
  })
})
