// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./list-cover.css?inline', () => ({ default: '/* cover css */' }))

import {
  LIST_COVER_FALLBACK,
  LIST_COVER_MAX,
  LIST_COVER_MIN,
  LIST_COVER_VAR,
  MODERN_LIST_COVER_STYLE_ID,
  calibrateListCoverHeight,
  clampCoverHeight,
  initModernListCover,
  measureRowContentHeight,
} from './index'

function buildList(contentHeight = 61, padding = '4px 0 5px') {
  document.body.innerHTML = `
    <div class="file-list-wrap">
      <div class="file-list-item">
        <div class="flex items-center">
          <div class="file-name-responsive">a.mp4</div>
        </div>
      </div>
    </div>
  `
  const line = document.querySelector('.file-list-item > div') as HTMLElement
  line.style.padding = padding
  Object.defineProperty(line, 'clientHeight', { value: contentHeight, configurable: true })
  return line
}

describe('clampCoverHeight 行高夹取', () => {
  it('正常值原样返回（取整）', () => {
    expect(clampCoverHeight(52)).toBe(52)
    expect(clampCoverHeight(52.6)).toBe(53)
  })

  it('过小 / 过大都夹回安全区间', () => {
    expect(clampCoverHeight(10)).toBe(LIST_COVER_MIN)
    expect(clampCoverHeight(400)).toBe(LIST_COVER_MAX)
  })

  it('非法值回落到兜底（官方改版量不到行高时不能把封面搞成 0 高）', () => {
    expect(clampCoverHeight(null)).toBe(LIST_COVER_FALLBACK)
    expect(clampCoverHeight(Number.NaN)).toBe(LIST_COVER_FALLBACK)
    expect(clampCoverHeight(-1)).toBe(LIST_COVER_FALLBACK)
  })
})

describe('measureRowContentHeight 量内容行高', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('扣掉上下内边距，得到官方排版决定的净高度', () => {
    buildList(61, '4px 8px 5px')
    const row = document.querySelector('.file-list-item') as HTMLElement
    expect(measureRowContentHeight(row)).toBe(52)
  })

  it('量不到内容块时返回 null', () => {
    document.body.innerHTML = '<div class="file-list-item"></div>'
    const row = document.querySelector('.file-list-item') as HTMLElement
    expect(measureRowContentHeight(row)).toBeNull()
  })

  it('115 的双层 .file-list-item 不会把行高当内容行高', () => {
    // 外层包装 + 内层行（true DOM 结构），量到内层行的内容行 → 52，而不是 61 / 66
    document.body.innerHTML = `
      <div class="file-list-wrap">
        <div class="file-list-item">
          <div class="file-list-item">
            <div class="flex items-center">
              <div class="file-name-responsive">a.mp4</div>
            </div>
          </div>
        </div>
      </div>
    `
    const lines = document.querySelectorAll<HTMLElement>('.flex.items-center')
    lines.forEach((line) => {
      line.style.padding = '4px 0 5px'
      Object.defineProperty(line, 'clientHeight', { value: 61, configurable: true })
    })
    const outer = document.querySelector('.file-list-wrap > .file-list-item') as HTMLElement
    expect(measureRowContentHeight(outer)).toBe(52)
  })
})

describe('calibrateListCoverHeight 写 CSS 变量', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    document.documentElement.style.removeProperty(LIST_COVER_VAR)
  })

  it('按真实行高写入 --m115-lc-h', () => {
    buildList(61, '4px 0 5px')
    expect(calibrateListCoverHeight(document)).toBe(52)
    expect(document.documentElement.style.getPropertyValue(LIST_COVER_VAR)).toBe('52px')
  })

  it('没有列表时用兜底值，不会写 0', () => {
    document.body.innerHTML = ''
    expect(calibrateListCoverHeight(document)).toBe(LIST_COVER_FALLBACK)
    expect(document.documentElement.style.getPropertyValue(LIST_COVER_VAR)).toBe(`${LIST_COVER_FALLBACK}px`)
  })
})

describe('initModernListCover 生命周期', () => {
  let dispose: (() => void) | null = null

  beforeEach(() => {
    buildList()
    dispose = initModernListCover(document)
  })

  afterEach(() => {
    dispose?.()
    dispose = null
    document.body.innerHTML = ''
  })

  it('注入样式并校准行高', () => {
    expect(document.getElementById(MODERN_LIST_COVER_STYLE_ID)).toBeTruthy()
    expect(document.documentElement.style.getPropertyValue(LIST_COVER_VAR)).toBe('52px')
  })

  it('不再给行写任何档位属性（宽度只由常量决定，虚拟列表复用也不会跳）', () => {
    const rows = [...document.querySelectorAll('.file-list-item')]
    for (const row of rows) {
      expect(row.hasAttribute('data-m115-cover')).toBe(false)
    }
  })

  it('清理后样式与变量一并撤掉（关闭开关即恢复原生小图）', () => {
    dispose?.()
    dispose = null
    expect(document.getElementById(MODERN_LIST_COVER_STYLE_ID)).toBeNull()
    expect(document.documentElement.style.getPropertyValue(LIST_COVER_VAR)).toBe('')
  })

  it('首次校准后，虚拟列表滚动增删行不再触发 getComputedStyle 重排；窗口 resize 才重新校准', async () => {
    vi.useFakeTimers()
    const csSpy = vi.spyOn(window, 'getComputedStyle')
    try {
      const wrap = document.querySelector('.file-list-wrap')!
      // 模拟虚拟列表滚动时连续插入新行
      const extraRow = document.createElement('div')
      extraRow.className = 'file-list-item'
      wrap.appendChild(extraRow)
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(20)

      expect(csSpy).not.toHaveBeenCalled()

      // 窗口 resize 时允许重新校准行高
      window.dispatchEvent(new Event('resize'))
      await vi.advanceTimersByTimeAsync(20)
      expect(csSpy).toHaveBeenCalled()
    }
    finally {
      csSpy.mockRestore()
      vi.useRealTimers()
    }
  })
})
