import { describe, it, expect } from 'vitest'
import { moveBefore } from './settings-panel'

describe('moveBefore 拖拽排序', () => {
  const base = ['wangpan', 'clouddownload', 'star', 'upload', 'recyclebin']

  it('把后面的项拖到前面', () => {
    expect(moveBefore(base, 'recyclebin', 'clouddownload'))
      .toEqual(['wangpan', 'recyclebin', 'clouddownload', 'star', 'upload'])
  })

  it('把前面的项拖到后面', () => {
    expect(moveBefore(base, 'clouddownload', 'upload'))
      .toEqual(['wangpan', 'star', 'clouddownload', 'upload', 'recyclebin'])
  })

  it('拖到自己身上不变', () => {
    expect(moveBefore(base, 'star', 'star')).toEqual(base)
  })

  it('目标不存在时保持不变', () => {
    expect(moveBefore(base, 'star', 'ghost')).toEqual(base)
  })

  it('全部文件被拖离首位也会被强制拉回', () => {
    expect(moveBefore(['star', 'wangpan', 'upload'], 'upload', 'star'))
      .toEqual(['wangpan', 'upload', 'star'])
  })

  it('任意顺序都能自由调整', () => {
    let order = [...base]
    order = moveBefore(order, 'upload', 'clouddownload')
    order = moveBefore(order, 'recyclebin', 'star')
    // 期望：wangpan → upload → clouddownload → recyclebin → star
    expect(order).toEqual(['wangpan', 'upload', 'clouddownload', 'recyclebin', 'star'])
  })
})
