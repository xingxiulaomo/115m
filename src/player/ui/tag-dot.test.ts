import { describe, expect, it } from 'vitest'
import { getTagDotState } from './tag-dot'

describe('getTagDotState', () => {
  it('无标签返回 null，有标签取首枚颜色并在提示里展示全部名称', () => {
    expect(getTagDotState(undefined)).toBeNull()
    expect(getTagDotState([])).toBeNull()
    expect(getTagDotState([
      { id: '9', name: '停更', color: '#FFC132' },
      { id: '10', name: '追更' },
    ])).toEqual({
      color: '#FFC132',
      title: '标签：停更、追更',
    })
  })

  it('白色 / 无颜色回退浅灰点，非法颜色不写入样式', () => {
    expect(getTagDotState([{ id: '1', name: '无颜色', color: '#ffffff' }])?.color).toBe('#ccc')
    expect(getTagDotState([{ id: '2', name: '未给色' }])?.color).toBe('#ccc')
    expect(getTagDotState([{ id: '3', name: '灰', color: '#ccc' }])?.color).toBe('#ccc')
    expect(getTagDotState([{ id: '4', name: '坏色', color: 'url(javascript:alert(1))' }])?.color).toBe('#ccc')
  })
})
