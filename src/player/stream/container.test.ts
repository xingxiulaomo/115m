import { describe, expect, it } from 'vitest'
import { getNativeMimeType, getUrlExtension, isNativelyPlayableUrl } from './container'

describe('container helpers', () => {
  it('extracts extension ignoring query and hash', () => {
    expect(getUrlExtension('https://cdn.example/a/b/【视频】Pornhub.com.ts?t=1&u=2#frag')).toBe('ts')
    expect(getUrlExtension('https://cdn.example/video.MP4')).toBe('mp4')
    expect(getUrlExtension('https://cdn.example/noext')).toBe('')
    expect(getUrlExtension('')).toBe('')
  })

  it('only rejects containers proven unplayable（裸 MPEG-TS 直接 NotSupportedError）', () => {
    expect(isNativelyPlayableUrl('https://cdn.example/a.ts?t=1')).toBe(false)
    expect(isNativelyPlayableUrl('https://cdn.example/a.m2ts')).toBe(false)
    expect(isNativelyPlayableUrl('https://cdn.example/a.mts')).toBe(false)
  })

  it('lets everything else try lossless first（黑名单废除：mkv/avi/flv 一律先无损）', () => {
    expect(isNativelyPlayableUrl('https://cdn.example/a.mkv')).toBe(true)
    expect(isNativelyPlayableUrl('https://cdn.example/a.flv')).toBe(true)
    expect(isNativelyPlayableUrl('https://cdn.example/a.avi')).toBe(true)
    expect(isNativelyPlayableUrl('https://cdn.example/a.wmv')).toBe(true)
  })

  it('accepts native playable containers and unknown extensions', () => {
    expect(isNativelyPlayableUrl('https://cdn.example/a.mp4')).toBe(true)
    expect(isNativelyPlayableUrl('https://cdn.example/a.webm')).toBe(true)
    expect(isNativelyPlayableUrl('https://cdn.example/a.unknown')).toBe(true)
    expect(isNativelyPlayableUrl('')).toBe(true)
  })

  it('maps native mime types with mp4 fallback', () => {
    expect(getNativeMimeType('https://cdn.example/a.mp4')).toBe('video/mp4')
    expect(getNativeMimeType('https://cdn.example/a.webm')).toBe('video/webm')
    expect(getNativeMimeType('https://cdn.example/a.unknown')).toBe('video/mp4')
  })

  it('keeps mkv on a Vidstack-recognized mime（video/x-matroska 会被判无 provider → code 4）', () => {
    expect(getNativeMimeType('https://cdn.example/a.mkv?t=1')).toBe('video/mp4')
  })
})
