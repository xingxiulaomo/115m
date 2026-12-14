import { describe, expect, it } from 'vitest'
import { buildAddLabelsBody, buildLabelListUrl, buildSetLabelsBody, TAG_COLORS } from './tag-api'

describe('115 标签接口参数（与原生 TagModal 逐字节对齐）', () => {
  it('标签列表：offset/limit/sort/order 与原生一致，关键字才追加', () => {
    const url = new URL(buildLabelListUrl())
    expect(url.origin + url.pathname).toBe('https://webapi.115.com/label/list')
    expect(url.searchParams.get('offset')).toBe('0')
    expect(url.searchParams.get('limit')).toBe('100')
    expect(url.searchParams.get('sort')).toBe('update_time')
    expect(url.searchParams.get('order')).toBe('desc')
    expect(url.searchParams.has('keyword')).toBe(false)

    expect(new URL(buildLabelListUrl(100, '追更')).searchParams.get('keyword')).toBe('追更')
  })

  it('新建标签：name[] = 名称\\x07颜色，无颜色时右半边为空', () => {
    const body = buildAddLabelsBody([{ name: '停更', color: '#FFC132' }, { name: '新标签' }])
    const params = new URLSearchParams(body)
    expect(params.getAll('name[]')).toEqual(['停更\u0007#FFC132', '新标签\u0007'])
  })

  it('写文件标签：fid + file_label 逗号串，清空时是空串', () => {
    const body = buildSetLabelsBody('123', ['9', '10'])
    const params = new URLSearchParams(body)
    expect(params.get('fid')).toBe('123')
    expect(params.get('file_label')).toBe('9,10')

    expect(new URLSearchParams(buildSetLabelsBody('123', [])).has('file_label')).toBe(true)
    expect(new URLSearchParams(buildSetLabelsBody('123', [])).get('file_label')).toBe('')
  })

  it('色板与 115 原生弹窗完全一致', () => {
    expect(TAG_COLORS).toEqual(['#ffffff', '#FF4B30', '#F88C27', '#FFC132', '#43BA81', '#2671FC', '#8B69FF', '#ccc'])
  })
})
