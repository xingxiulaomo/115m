// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { loadPlaybackMode, PLAYBACK_MODE_STORAGE_KEY, savePlaybackMode } from './playback-mode'

afterEach(() => {
  localStorage.removeItem(PLAYBACK_MODE_STORAGE_KEY)
})

describe('播放模式持久化', () => {
  it('无记录时默认顺序播放', () => {
    expect(loadPlaybackMode()).toBe('sequence')
  })

  it('三种模式写入后都能原样读回', () => {
    for (const mode of ['loop-one', 'loop-all', 'sequence'] as const) {
      savePlaybackMode(mode)
      expect(localStorage.getItem(PLAYBACK_MODE_STORAGE_KEY)).toBe(mode)
      expect(loadPlaybackMode()).toBe(mode)
    }
  })

  it('存储里的非法值回退顺序播放', () => {
    localStorage.setItem(PLAYBACK_MODE_STORAGE_KEY, 'bogus')
    expect(loadPlaybackMode()).toBe('sequence')
  })
})
