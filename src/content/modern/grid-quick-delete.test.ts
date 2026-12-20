// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./grid-hover-actions.css?inline', () => ({ default: '/* grid hover actions css */' }))

import {
  decorateGridDeleteButton,
  GRID_DELETE_ATTR,
  GRID_DELETE_CLASS,
  initModernGridQuickDelete,
} from './grid-quick-delete'
import { GRID_ACTIONS_ATTR, GRID_HOVER_ACTIONS_STYLE_ID } from './grid-hover-actions'
import { initModernGridOpen } from './grid-open'
import { resetModernSettings, updateModernSettings } from './settings'

const BTN = `[${GRID_DELETE_ATTR}]`

interface CardParts {
  card: HTMLElement
  cover: HTMLElement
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
          <div class="relative flex justify-center"><div class="relative"><img src="/icons/types/image.svg"></div></div>
          <div class="text-center">
            <div><div style="max-width:118px"><span class="overflow-hidden whitespace-nowrap" title="${name}">${name}</span></div></div>
          </div>
        </div>
      </div>
    </div>`
  document.body.appendChild(wrapper.firstElementChild as HTMLElement)
  const card = document.querySelector('.file-grid-item') as HTMLElement
  return {
    card,
    cover: card.querySelector('.flex.justify-center') as HTMLElement,
    group: card.querySelector('.group') as HTMLElement,
  }
}

function click(el: Element): boolean {
  return el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
}

describe('网格卡片悬停快捷删除', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    document.head.querySelector(`#${GRID_HOVER_ACTIONS_STYLE_ID}`)?.remove()
    resetModernSettings()
  })

  it('注入卡片底部操作容器（位于 .group 直接子级）', () => {
    const { card, group } = mountCard('f1')
    expect(decorateGridDeleteButton(card)).toBe(true)

    const button = card.querySelector(BTN) as HTMLElement
    expect(button).not.toBeNull()
    expect(button.getAttribute('aria-label')).toBe('删除')
    expect(button.title).toBe('删除')
    expect(button.querySelector('svg path')?.getAttribute('d')).toBe('M18 5v2h-2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7H2V5zm-4 2H6v9h8zM7 2h6v2H7z')
    expect(button.classList.contains(GRID_DELETE_CLASS)).toBe(true)
    expect(button.parentElement?.hasAttribute(GRID_ACTIONS_ATTR)).toBe(true)
    expect(button.parentElement?.parentElement).toBe(group)
    expect(button.closest('.text-center')).toBeNull()
  })

  it('幂等：同一张卡重复调和不会重复插入', () => {
    const { card } = mountCard('f1')
    expect(decorateGridDeleteButton(card)).toBe(true)
    expect(decorateGridDeleteButton(card)).toBe(false)
    expect(card.querySelectorAll(BTN)).toHaveLength(1)
  })

  it('init 给当前所有卡片注入按钮并挂上样式', () => {
    mountCard('f1', 'a.jpg')
    mountCard('f2', 'b.zip')
    const runAction = vi.fn(async () => ({ ok: true as const }))
    const off = initModernGridQuickDelete(document, { runAction })
    try {
      expect(document.querySelectorAll(BTN)).toHaveLength(2)
      expect(document.getElementById(GRID_HOVER_ACTIONS_STYLE_ID)).not.toBeNull()
    }
    finally {
      off()
    }
  })

  it('点击删除走原生动作通道，带上对应卡片 data-file-id', () => {
    mountCard('f1', 'a.jpg')
    mountCard('f2', 'b.jpg')
    const runAction = vi.fn(async () => ({ ok: true as const }))
    const off = initModernGridQuickDelete(document, { runAction })
    try {
      const buttons = document.querySelectorAll<HTMLElement>(BTN)
      click(buttons[1])

      expect(runAction).toHaveBeenCalledTimes(1)
      expect(runAction).toHaveBeenCalledWith({ action: 'delete', fileId: 'f2' })
    }
    finally {
      off()
    }
  })

  it('连点保护：350ms 内同一张卡不会重复弹确认', () => {
    mountCard('f1')
    const runAction = vi.fn(async () => ({ ok: true as const }))
    const off = initModernGridQuickDelete(document, { runAction })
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

  it('点删除不会被 grid-open 代理成打开卡片，也不向上冒泡成选中', () => {
    updateModernSettings({ gridClickOpen: true })
    const { group } = mountCard('f1')
    const opened = vi.fn()
    group.addEventListener('dblclick', opened)
    const bubbled = vi.fn()
    document.body.addEventListener('click', bubbled)
    const runAction = vi.fn(async () => ({ ok: true as const }))

    const offOpen = initModernGridOpen(document)
    const offDelete = initModernGridQuickDelete(document, { runAction })
    try {
      const button = document.querySelector(BTN) as HTMLElement
      click(button)
      expect(runAction).toHaveBeenCalledTimes(1)
      expect(opened).not.toHaveBeenCalled()
      expect(bubbled).not.toHaveBeenCalled()
    }
    finally {
      offDelete()
      offOpen()
      document.body.removeEventListener('click', bubbled)
    }
  })

  it('dispose 移除按钮、样式与监听', () => {
    mountCard('f1')
    const runAction = vi.fn(async () => ({ ok: true as const }))
    const off = initModernGridQuickDelete(document, { runAction })
    off()

    expect(document.querySelector(BTN)).toBeNull()
    expect(document.getElementById(GRID_HOVER_ACTIONS_STYLE_ID)).toBeNull()
  })
})
