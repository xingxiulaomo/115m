// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { getPlaybackModeOption, PLAYBACK_MODE_OPTIONS } from './playback-mode'

describe('播放模式元数据', () => {
  it('三种模式各有独立图标与文案', () => {
    expect(PLAYBACK_MODE_OPTIONS.map(option => option.label)).toEqual(['顺序播放', '单集循环', '列表循环'])
    const icons = PLAYBACK_MODE_OPTIONS.map(option => option.icon())
    for (const svg of icons) expect(svg).toContain('<svg')
    expect(new Set(icons).size).toBe(3)
  })

  it('按模式取对应选项，未知值退回顺序播放', () => {
    expect(getPlaybackModeOption('loop-one').label).toBe('单集循环')
    expect(getPlaybackModeOption('loop-all').label).toBe('列表循环')
    expect(getPlaybackModeOption('sequence').label).toBe('顺序播放')
    expect(getPlaybackModeOption('unknown').id).toBe('sequence')
  })
})
