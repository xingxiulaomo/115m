// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * jsdom 下没有 localStorage，设置仓库读不到真实值，这里替换 settings 模块，
 * 用可控的 quickMenuHide / quickMenuExtra 驱动调和逻辑。
 */
const fake = vi.hoisted(() => {
  const state = {
    quickMenuHide: ['share'] as string[],
    quickMenuExtra: ['tag', 'comment'] as string[],
  }
  const listeners = new Set<(settings: unknown) => void>()
  return { state, listeners }
})

vi.mock('./settings', () => ({
  MAX_QUICK_MENU_EXTRA: 4,
  QUICK_MENU_EXTRA_CATALOG: [
    { id: 'tag', label: '标签' },
    { id: 'comment', label: '备注' },
    { id: 'rating', label: '评分' },
    { id: 'copy', label: '复制' },
    { id: 'move_to', label: '复制到…' },
    { id: 'properties', label: '属性' },
    { id: 'generate_cover', label: '生成封面' },
    { id: 'cover', label: '修改封面' },
    { id: 'encrypt', label: '加密隐藏' },
  ],
  getModernSettings: () => ({
    quickMenuHide: fake.state.quickMenuHide,
    quickMenuExtra: fake.state.quickMenuExtra,
  }),
  subscribeModernSettings: (fn: (settings: unknown) => void) => {
    fake.listeners.add(fn)
    return () => { fake.listeners.delete(fn) }
  },
}))

import { applyQuickMenuToGroup, initModernQuickMenu } from './list-quick-menu'

type MenuAction = 'download' | 'share' | 'move' | 'delete'

function entry(action: MenuAction, label: string, red = false): string {
  const tone = red ? 'text-red-600 hover:bg-red-50' : 'text-theme hover:bg-[#F7F9FA]'
  return `<div class="relative flex items-center" data-menu-action="${action}">
    <button class="${tone}"><svg></svg><span>${label}</span></button>
    <div class="absolute right-0 top-1/2" style="width:1px;height:14px"></div>
  </div>`
}

function buildRow(): { row: HTMLElement, group: HTMLElement } {
  const row = document.createElement('div')
  row.className = 'file-list-item'
  row.innerHTML = `<div class="hidden group-hover:flex">
    <div class="flex items-center bg-white">
      ${entry('download', '下载')}
      ${entry('share', '分享')}
      ${entry('move', '移动到…')}
      ${entry('delete', '删除', true)}
      <div><button><span>更多</span></button></div>
    </div>
  </div>`
  document.body.appendChild(row)
  return { row, group: row.querySelector('.flex.items-center.bg-white') as HTMLElement }
}

/** 组内**可见**按钮的文字（隐藏的「分享」等不计） */
const labelsOf = (group: HTMLElement) =>
  Array.from(group.querySelectorAll('button span'))
    .filter((span) => {
      const wrapper = span.closest('.relative') as HTMLElement | null
      return !wrapper || wrapper.style.display !== 'none'
    })
    .map(span => span.textContent)

const injected = (group: HTMLElement) =>
  Array.from(group.querySelectorAll('[data-m115-quick]')) as HTMLElement[]

beforeEach(() => {
  fake.state.quickMenuHide = ['share']
  fake.state.quickMenuExtra = ['tag', 'comment']
})

afterEach(() => {
  document.body.replaceChildren()
})

describe('悬浮菜单快捷按钮 · 组内调和', () => {
  it('默认配置：分享被隐藏，标签/备注注入在分享槽位（下载之后、移动到…之前）', () => {
    const { group } = buildRow()
    applyQuickMenuToGroup(group)

    const share = group.querySelector('[data-menu-action="share"]') as HTMLElement
    expect(share.style.display).toBe('none')

    expect(labelsOf(group)).toEqual(['下载', '标签', '备注', '移动到…', '删除', '更多'])
    // 注入条目不能带原生 action，否则原生全局分发可能重复响应
    for (const el of injected(group)) {
      expect(el.getAttribute('data-menu-action')).toBeNull()
      expect(el.getAttribute('data-m115-quick-action')).toBeTruthy()
    }
  })

  it('注入条目保持常态蓝字，不继承模板的红色调', () => {
    const { group } = buildRow()
    applyQuickMenuToGroup(group)
    for (const el of injected(group)) {
      const button = el.querySelector('button') as HTMLElement
      expect(button.classList.contains('text-theme')).toBe(true)
      expect(button.classList.contains('text-red-600')).toBe(false)
    }
  })

  it('重复调和幂等且未改配置时跳过 DOM 重排，组结构变化后恢复调和', () => {
    const { group } = buildRow()
    applyQuickMenuToGroup(group)
    applyQuickMenuToGroup(group)
    expect(injected(group).length).toBe(2)
    expect(labelsOf(group)).toEqual(['下载', '标签', '备注', '移动到…', '删除', '更多'])

    // 模拟 React 重渲染重置掉隐藏样式与子节点数量
    const share = group.querySelector('[data-menu-action="share"]') as HTMLElement
    share.style.display = ''
    const extraNode = document.createElement('div')
    extraNode.className = 'relative flex items-center'
    extraNode.setAttribute('data-menu-action', 'copy')
    extraNode.innerHTML = '<button><span>复制</span></button>'
    group.appendChild(extraNode)

    applyQuickMenuToGroup(group)
    expect(share.style.display).toBe('none')
  })

  it('设置变更：取消隐藏分享、快捷按钮换成评分', () => {
    const { group } = buildRow()
    applyQuickMenuToGroup(group)

    fake.state.quickMenuHide = []
    fake.state.quickMenuExtra = ['rating']
    applyQuickMenuToGroup(group)

    const share = group.querySelector('[data-menu-action="share"]') as HTMLElement
    expect(share.style.display).toBe('')
    expect(labelsOf(group)).toEqual(['下载', '分享', '评分', '移动到…', '删除', '更多'])
  })

  it('快捷按钮最多 4 个', () => {
    fake.state.quickMenuExtra = ['tag', 'comment', 'rating', 'copy', 'properties']
    const { group } = buildRow()
    applyQuickMenuToGroup(group)
    expect(injected(group).length).toBe(4)
    expect(labelsOf(group)).toEqual(['下载', '标签', '备注', '评分', '复制', '移动到…', '删除', '更多'])
  })

  it('没有分享条目时退回下载条目之后注入', () => {
    const { group } = buildRow()
    group.querySelector('[data-menu-action="share"]')?.remove()
    applyQuickMenuToGroup(group)
    expect(labelsOf(group)).toEqual(['下载', '标签', '备注', '移动到…', '删除', '更多'])
  })
})

describe('悬浮菜单快捷按钮 · 点击转发', () => {
  it('点注入条目会以完整鼠标序列触发「更多」下拉里的原生动作', async () => {
    const { group } = buildRow()
    applyQuickMenuToGroup(group)
    const entry = group.querySelector('[data-m115-quick-action="tag"]') as HTMLElement

    // 假装下拉已渲染：portal 条目不在任何 .file-list-item 里
    const item = document.createElement('button')
    item.setAttribute('data-menu-action', 'tag')
    document.body.appendChild(item)
    const fired: string[] = []
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      item.addEventListener(type, () => fired.push(type))
    }

    const stop = initModernQuickMenu(document)
    // 等 rAF 回调跑完装饰
    await new Promise(resolve => setTimeout(resolve, 30))

    entry.click()
    await new Promise(resolve => setTimeout(resolve, 120))

    expect(fired).toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
    stop()
  })

  it('下拉里没有目标动作（如文件夹行没有生成封面）时静默结束', async () => {
    const { group } = buildRow()
    applyQuickMenuToGroup(group)
    const entry = group.querySelector('[data-m115-quick-action="tag"]') as HTMLElement

    const stop = initModernQuickMenu(document)
    await new Promise(resolve => setTimeout(resolve, 30))

    // 不应抛错，也只是等满轮询后结束（这里不等满 800ms，只验证不炸）
    expect(() => entry.click()).not.toThrow()
    stop()
  })
})
