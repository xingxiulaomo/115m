// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./grid-cover.css?inline', () => ({ default: '/* grid cover css */' }))

import { applyGridCardSize, clearGridCardSize, GRID_SIZE_ATTR, initModernGridCover } from './index'
import { GRID_CARD_SIZES, resetModernSettings, updateModernSettings } from '../settings'

/** 取根元素上的档位变量 */
function sizeVars(): Record<string, string> {
  const root = document.documentElement
  return {
    min: root.style.getPropertyValue('--m115-grid-min'),
    height: root.style.getPropertyValue('--m115-grid-h'),
    thumb: root.style.getPropertyValue('--m115-grid-thumb'),
  }
}

describe('网格卡片尺寸档位', () => {
  afterEach(() => {
    clearGridCardSize()
    resetModernSettings()
    document.body.innerHTML = ''
  })

  it('两档都写在同一组 CSS 变量上，切档不碰任何卡片节点', () => {
    applyGridCardSize('native')
    expect(sizeVars()).toEqual({
      min: `${GRID_CARD_SIZES.native.min}px`,
      height: `${GRID_CARD_SIZES.native.height}px`,
      thumb: `${GRID_CARD_SIZES.native.thumb}px`,
    })
    expect(document.documentElement.getAttribute(GRID_SIZE_ATTR)).toBe('native')

    applyGridCardSize('large')
    expect(sizeVars().min).toBe(`${GRID_CARD_SIZES.large.min}px`)
    expect(document.documentElement.getAttribute(GRID_SIZE_ATTR)).toBe('large')
  })

  it('大图档比原生档更大：列宽与卡片高都更大', () => {
    expect(GRID_CARD_SIZES.native.min).toBeLessThan(GRID_CARD_SIZES.large.min)
    expect(GRID_CARD_SIZES.native.height).toBeLessThan(GRID_CARD_SIZES.large.height)
  })

  it('init 后跟随设置切换档位；关开关则撤掉变量恢复原生', () => {
    const off = initModernGridCover(document)
    try {
      const vars = sizeVars()
      expect(vars.min).toBe(`${GRID_CARD_SIZES.native.min}px`)

      updateModernSettings({ gridCardSize: 'large' })
      expect(sizeVars().min).toBe(`${GRID_CARD_SIZES.large.min}px`)

      updateModernSettings({ gridCover: false })
      expect(sizeVars()).toEqual({ min: '', height: '', thumb: '' })
      expect(document.documentElement.hasAttribute(GRID_SIZE_ATTR)).toBe(false)
    }
    finally {
      off()
    }
  })
})
