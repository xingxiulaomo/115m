import { describe, expect, it } from 'vitest'
import { buildQualityOptions, getQualityDisplayName } from './quality'

describe('quality helpers', () => {
  it('exposes lossless only when m3u8 is not loaded yet（无 YH 档不造假冒画）', () => {
    const options = buildQualityOptions('https://lossless.example/video.mp4', 'https://lossless.example/video.mp4', [], 9999, '无损')

    expect(options).toEqual([
      { label: '无损', quality: 9999, url: 'https://lossless.example/video.mp4' },
    ])
  })

  it('deduplicates identical original url and keeps lossless first', () => {
    const options = buildQualityOptions(
      'https://lossless.example/video.mp4',
      'https://lossless.example/video.mp4',
      [{ name: 'YH', quality: 9999, url: 'https://lossless.example/video.mp4' }],
      9999,
      '无损',
    )

    expect(options).toEqual([
      { label: '无损', quality: 9999, url: 'https://lossless.example/video.mp4' },
    ])
  })

  it('maps display labels for source types', () => {
    expect(getQualityDisplayName(9999, false)).toBe('无损')
    expect(getQualityDisplayName(9999, true)).toBe('115原画')
    expect(getQualityDisplayName(1080, true)).toBe('1080P')
  })

  it('labels ts qualities with their real names（无 YH 档时不贴假冒画标签）', () => {
    const options = buildQualityOptions(
      '',
      'https://lossless.example/video.ts?t=1',
      [{ name: 'HD', quality: 720, url: 'https://origin.example/720.m3u8' }],
      720,
      '720P',
    )

    expect(options.map(o => o.label)).toEqual(['720P'])
  })

  it('offers real original plus transcode tiers for ts（真 YH 才叫 115原画）', () => {
    const options = buildQualityOptions(
      '',
      'https://lossless.example/video.ts?t=1',
      [
        { name: 'HD', quality: 720, url: 'https://origin.example/720.m3u8' },
        { name: 'YH', quality: 9999, url: 'https://origin.example/master.m3u8' },
      ],
      9999,
      '115原画',
    )

    expect(options.map(o => o.label)).toEqual(['115原画', '720P'])
  })

  it('offers the lossless option for mkv too（黑名单废除：先无损，播不了再降）', () => {
    const options = buildQualityOptions(
      '',
      'https://lossless.example/video.mkv?t=1',
      [{ name: 'HD', quality: 720, url: 'https://origin.example/720.m3u8' }],
      720,
      '720P',
    )

    expect(options.map(o => o.label)).toEqual(['无损', '720P'])
  })

  it('offers nothing for .ts when no hls exists（死路不伪装成无损，宁报错不黑屏）', () => {
    const options = buildQualityOptions('', 'https://lossless.example/video.ts', [], 9999, '无损')

    expect(options).toEqual([])
  })

  it('does not expose lossless option when native ultra is disabled', () => {
    const options = buildQualityOptions(
      '',
      null,
      [{ name: 'YH', quality: 9999, url: 'https://origin.example/master.m3u8' }],
      9999,
      '115原画',
    )

    expect(options).toEqual([
      { label: '115原画', quality: 9999, url: 'https://origin.example/master.m3u8' },
    ])
  })
})
