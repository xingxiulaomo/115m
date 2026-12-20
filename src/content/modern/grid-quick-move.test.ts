// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./grid-hover-actions.css?inline', () => ({ default: '/* grid hover actions css */' }))

import {
  decorateGridMoveButton,
  GRID_MOVE_ATTR,
  GRID_MOVE_CLASS,
  initModernGridQuickMove,
} from './grid-quick-move'
import { GRID_ACTIONS_ATTR, GRID_HOVER_ACTIONS_STYLE_ID } from './grid-hover-actions'
import { initModernGridOpen } from './grid-open'
import { resetModernSettings, updateModernSettings } from './settings'

const BTN = `[${GRID_MOVE_ATTR}]`

interface CardParts {
  card: HTMLElement
  group: HTMLElement
}

function mountCard(fileId = 'f1', name = '照片.jpg'): CardParts {
  const wrapper = document.createElement('div')
  wrapper.innerHTML = `
    <div class="file-grid">
      <div class="file-grid-item" data-file-id="${fileId}">
        <div class="group relative cursor-pointer">
          <div class="absolute z-20"><input type="checkbox"></div>
          <div class="drag-handle absolute z-20"></div>
          <div class="relative flex justify-center"><div class="relative"><img src="https://115.com/icons/types/${name.endsWith('.zip') ? 'zip' : 'image'}.svg"></div></div>
          <div class="text-center">
            <div><div style="max-width:118px"><span class="overflow-hidden whitespace-nowrap" title="${name}">${name}</span></div></div>
            <div class="text-xs">12-01</div>
          </div>
        </div>
      </div>
    </div>`
  const root = wrapper.firstElementChild as HTMLElement
  document.body.appendChild(root)
  const card = root.querySelector('.file-grid-item') as HTMLElement
  return { card, group: card.querySelector('.group') as HTMLElement }
}

function click(el: Element): boolean {
  return el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
}

describe('网格卡片悬停快捷移动', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    document.head.querySelector(`#${GRID_HOVER_ACTIONS_STYLE_ID}`)?.remove()
    resetModernSettings()
  })

  it('非压缩包卡片注入「移动到…」按钮（复用原生菜单图标）', () => {
    const { card, group } = mountCard('f1')
    expect(decorateGridMoveButton(card)).toBe(true)

    const button = card.querySelector(BTN) as HTMLElement
    expect(button).not.toBeNull()
    expect(button.title).toBe('移动到…')
    expect(button.getAttribute('aria-label')).toBe('移动到…')
    expect(button.classList.contains(GRID_MOVE_CLASS)).toBe(true)
    expect(button.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 20 20')
    expect(button.querySelector('svg path')?.getAttribute('d')).toContain('M16 2a2 2 0 0 1 2 2v12')
    expect(button.parentElement?.hasAttribute(GRID_ACTIONS_ATTR)).toBe(true)
    expect(button.parentElement?.parentElement).toBe(group)
  })

  it('压缩包卡片不显示移动按钮，并把已有按钮摘掉', () => {
    const { card, group } = mountCard('f1', '备份.zip')
    // 先在非压缩包状态注入
    const imageCard = mountCard('f2', 'a.jpg')
    expect(decorateGridMoveButton(imageCard.card)).toBe(true)

    // 同一节点被虚拟列表复用成压缩包
    const name = imageCard.card.querySelector('span.overflow-hidden') as HTMLElement
    name.textContent = '备份.zip'
    name.setAttribute('title', '备份.zip')
    ;(imageCard.group.querySelector('img') as HTMLImageElement).src = 'https://115.com/icons/types/zip.svg'
    expect(decorateGridMoveButton(imageCard.card)).toBe(true)
    expect(imageCard.card.querySelector(BTN)).toBeNull()

    // 原生即为压缩包：不插入
    expect(decorateGridMoveButton(card)).toBe(false)
    expect(group.querySelector(BTN)).toBeNull()
  })

  it('幂等：同一张卡重复调和不会重复插入', () => {
    const { card } = mountCard('f1')
    expect(decorateGridMoveButton(card)).toBe(true)
    expect(decorateGridMoveButton(card)).toBe(false)
    expect(card.querySelectorAll(BTN)).toHaveLength(1)
  })

  it('init 给所有非压缩包卡片注入按钮并挂上共享样式', () => {
    mountCard('f1', 'a.jpg')
    mountCard('f2', 'b.zip')
    const runAction = vi.fn(async () => ({ ok: true as const }))
    const off = initModernGridQuickMove(document, { runAction })
    try {
      expect(document.querySelectorAll(BTN)).toHaveLength(1)
      expect(document.getElementById(GRID_HOVER_ACTIONS_STYLE_ID)).not.toBeNull()
    }
    finally {
      off()
    }
  })

  it('点击走原生动作通道，带上对应卡片 data-file-id', () => {
    mountCard('f1', 'a.jpg')
    mountCard('f2', 'b.jpg')
    const runAction = vi.fn(async () => ({ ok: true as const }))
    const off = initModernGridQuickMove(document, { runAction })
    try {
      const buttons = document.querySelectorAll<HTMLElement>(BTN)
      click(buttons[1])

      expect(runAction).toHaveBeenCalledTimes(1)
      expect(runAction).toHaveBeenCalledWith({ action: 'move', fileId: 'f2' })
    }
    finally {
      off()
    }
  })

  it('连点保护：350ms 内同一张卡不会重复打开移动选择器', () => {
    mountCard('f1')
    const runAction = vi.fn(async () => ({ ok: true as const }))
    const off = initModernGridQuickMove(document, { runAction })
    try {
      const button = document.querySelector(BTN) as HTMLElement
      click(button)
      click(button)
      expect(runAction).toHaveBeenCalledTimes(1)
    }
    finally {
      off()
    }
  })

  it('点移动不会被 grid-open 代理成打开卡片，也不向上冒泡成选中', () => {
    updateModernSettings({ gridClickOpen: true })
    const { group } = mountCard('f1')
    const opened = vi.fn()
    group.addEventListener('dblclick', opened)
    const bubbled = vi.fn()
    document.body.addEventListener('click', bubbled)
    const runAction = vi.fn(async () => ({ ok: true as const }))

    const offOpen = initModernGridOpen(document)
    const offMove = initModernGridQuickMove(document, { runAction })
    try {
      const button = document.querySelector(BTN) as HTMLElement
      click(button)
      expect(runAction).toHaveBeenCalledTimes(1)
      expect(opened).not.toHaveBeenCalled()
      expect(bubbled).not.toHaveBeenCalled()
    }
    finally {
      offMove()
      offOpen()
      document.body.removeEventListener('click', bubbled)
    }
  })

  it('dispose 移除按钮、样式与监听', () => {
    mountCard('f1')
    const runAction = vi.fn(async () => ({ ok: true as const }))
    const off = initModernGridQuickMove(document, { runAction })
    off()

    expect(document.querySelector(BTN)).toBeNull()
    expect(document.getElementById(GRID_HOVER_ACTIONS_STYLE_ID)).toBeNull()
  })
})
