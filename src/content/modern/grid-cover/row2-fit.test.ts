// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GRID_BADGE_ROW_ATTR, GRID_ROW2_SHIFT_ATTR, gridRow2NeedsShift, syncGridRow2Fit } from './row2-fit'

function setRect(el: Element, left: number, width: number): void {
  el.getBoundingClientRect = () => ({
    left,
    right: left + width,
    width,
    height: 10,
    top: 0,
    bottom: 10,
    x: left,
    y: 0,
    toJSON: () => ({}),
  }) as DOMRect
}

function buildCard(options: { row2Width: number, row2Text?: string }): {
  card: HTMLElement
  tc: HTMLElement
  row2: HTMLElement
} {
  document.body.innerHTML = `
    <div class="file-grid-item" data-file-id="v1">
      <div class="group">
        <div class="drag-handle"></div>
        <div class="text-center">
          <div>
            <div>
              <div class="badge tag" style="margin-right: 4px"></div>
              <span class="badge note" title="查看备注" style="margin-right: 2px"></span>
              <span class="overflow-hidden whitespace-nowrap" title="a.mp4"><span>a.mp4</span></span>
            </div>
          </div>
          <div class="row2">${options.row2Text ?? '大小'}</div>
        </div>
      </div>
    </div>`
  const card = document.querySelector('.file-grid-item') as HTMLElement
  const tc = card.querySelector('.text-center') as HTMLElement
  const row2 = card.querySelector('.row2') as HTMLElement
  const handle = card.querySelector('.drag-handle') as HTMLElement
  const [tag, note] = Array.from(card.querySelectorAll('.badge')) as HTMLElement[]

  // 真实卡片宽度 125.5，手柄距右缘 8px、宽 12px → left = tc.right - 20
  setRect(tc, 100, 125.5)
  setRect(handle, 205.5, 12)
  setRect(tag, 120, 12)
  setRect(note, 136, 12)
  setRect(row2, 150, options.row2Width)
  return { card, tc, row2 }
}

beforeEach(() => {
  document.documentElement.setAttribute(GRID_BADGE_ROW_ATTR, '1')
})

afterEach(() => {
  document.documentElement.removeAttribute(GRID_BADGE_ROW_ATTR)
  document.body.innerHTML = ''
})

describe('第二行避让拖拽手柄', () => {
  it('普通「标签 + 备注 + 时间」居中放得下，不标记', () => {
    const { card } = buildCard({ row2Width: 31, row2Text: '21:20' })
    expect(gridRow2NeedsShift(card)).toBe(false)
    expect(syncGridRow2Fit(document)).toBe(0)
    expect(card.hasAttribute(GRID_ROW2_SHIFT_ATTR)).toBe(false)
  })

  it('「标签 + 备注 + 观看进度」会撞手柄，打上偏移标记', () => {
    const { card } = buildCard({ row2Width: 71.3, row2Text: '23.85MB | 观看至70%' })
    expect(gridRow2NeedsShift(card)).toBe(true)
    expect(syncGridRow2Fit(document)).toBe(1)
    expect(card.hasAttribute(GRID_ROW2_SHIFT_ATTR)).toBe(true)

    // 已标记后再次同步幂等，不反复改属性
    expect(syncGridRow2Fit(document)).toBe(0)
  })

  it('虚拟列表复用成窄内容后自动撤掉标记', () => {
    const { card, row2 } = buildCard({ row2Width: 71.3 })
    syncGridRow2Fit(document)
    expect(card.hasAttribute(GRID_ROW2_SHIFT_ATTR)).toBe(true)

    // 同一节点被复用成普通时间行
    setRect(row2, 150, 31)
    expect(syncGridRow2Fit(document)).toBe(1)
    expect(card.hasAttribute(GRID_ROW2_SHIFT_ATTR)).toBe(false)
  })

  it('没有小标识的卡片永远不标记（第二行不必为手柄让位）', () => {
    const { card, row2 } = buildCard({ row2Width: 100 })
    for (const badge of card.querySelectorAll('.badge')) badge.remove()
    setRect(row2, 150, 100)
    // 即使单个时间/大小行很宽，居中本身也在手柄左侧
    expect(gridRow2NeedsShift(card)).toBe(false)
  })

  it('量测不到布局（如 jsdom 零尺寸）时保持原样，不误加标记', () => {
    const { card, tc } = buildCard({ row2Width: 71.3 })
    setRect(tc, 0, 0)
    expect(gridRow2NeedsShift(card)).toBe(false)
  })

  it('关闭「小标识移到第二行」后清除避让标记，不再量测', () => {
    const { card } = buildCard({ row2Width: 71.3 })
    syncGridRow2Fit(document)
    expect(card.hasAttribute(GRID_ROW2_SHIFT_ATTR)).toBe(true)

    document.documentElement.removeAttribute(GRID_BADGE_ROW_ATTR)
    expect(syncGridRow2Fit(document)).toBe(0)
    expect(card.hasAttribute(GRID_ROW2_SHIFT_ATTR)).toBe(false)
  })
})
