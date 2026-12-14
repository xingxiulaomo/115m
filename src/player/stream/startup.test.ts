import { describe, expect, it } from 'vitest'
import { resolveInitialPlayback } from './startup'

describe('resolveInitialPlayback', () => {
  it('prefers remembered native source when available', () => {
    expect(resolveInitialPlayback({
      qualityPreference: { label: '无损', quality: 9999 },
      ultraUrl: 'https://lossless.example/video.mp4',
      canUseNativeUltraSource: true,
      m3u8List: [],
    })).toEqual({
      url: 'https://lossless.example/video.mp4',
      type: 'native',
      currentQuality: 9999,
      currentQualityLabel: '无损',
      isNativeVideo: true,
    })
  })

  it('falls back to remembered hls quality when native is unavailable', () => {
    expect(resolveInitialPlayback({
      qualityPreference: { label: '115原画', quality: 9999 },
      ultraUrl: null,
      canUseNativeUltraSource: false,
      m3u8List: [
        { name: 'YH', quality: 9999, url: 'https://origin.example/master.m3u8' },
      ],
    })).toEqual({
      url: 'https://origin.example/master.m3u8',
      type: 'hls',
      currentQuality: 9999,
      currentQualityLabel: '115原画',
      isNativeVideo: false,
    })
  })

  it('uses best available source when there is no remembered preference', () => {
    expect(resolveInitialPlayback({
      qualityPreference: null,
      ultraUrl: null,
      canUseNativeUltraSource: false,
      m3u8List: [
        { name: 'UD', quality: 1080, url: 'https://origin.example/1080.m3u8' },
      ],
    })).toEqual({
      url: 'https://origin.example/1080.m3u8',
      type: 'hls',
      currentQuality: 1080,
      currentQualityLabel: '1080P',
      isNativeVideo: false,
    })
  })

  it('keeps the lossless path for mkv even when native ultra is discouraged（黑名单废除后不再按容器降级）', () => {
    expect(resolveInitialPlayback({
      qualityPreference: { label: '无损', quality: 9999 },
      ultraUrl: 'https://lossless.example/video.mkv',
      canUseNativeUltraSource: false,
      m3u8List: [
        { name: 'YH', quality: 9999, url: 'https://origin.example/master.m3u8' },
      ],
    })).toEqual({
      url: 'https://lossless.example/video.mkv',
      type: 'native',
      currentQuality: 9999,
      currentQualityLabel: '无损',
      isNativeVideo: true,
    })
  })

  it('routes .ts straight to hls（TS 直连 115 HLS，不白试无损）', () => {
    expect(resolveInitialPlayback({
      qualityPreference: null,
      ultraUrl: 'https://lossless.example/video.ts?t=123&u=1',
      canUseNativeUltraSource: true,
      m3u8List: [
        { name: 'HD', quality: 720, url: 'https://origin.example/720.m3u8' },
      ],
    })).toEqual({
      url: 'https://origin.example/720.m3u8',
      type: 'hls',
      currentQuality: 720,
      currentQualityLabel: '720P',
      isNativeVideo: false,
    })
  })

  it('routes mkv to the lossless path too（黑名单废除）', () => {
    expect(resolveInitialPlayback({
      qualityPreference: null,
      ultraUrl: 'https://lossless.example/video.mkv?t=123',
      canUseNativeUltraSource: true,
      m3u8List: [
        { name: 'HD', quality: 720, url: 'https://origin.example/720.m3u8' },
      ],
    })).toEqual({
      url: 'https://lossless.example/video.mkv?t=123',
      type: 'native',
      currentQuality: 9999,
      currentQualityLabel: '无损',
      isNativeVideo: true,
    })
  })

  it('returns no plan for .ts when no hls fallback exists（宁报错不黑屏）', () => {
    // 图1 场景还原：.ts 无转码（m3u8 为空），记住的「无损」偏好也不允许硬上 ——
    // 内核对裸 TS 必报 NotSupportedError，且没有 HLS 可降级，唯一诚实结局是无源报错。
    expect(resolveInitialPlayback({
      qualityPreference: { label: '无损', quality: 9999 },
      ultraUrl: 'https://lossless.example/video.ts',
      canUseNativeUltraSource: true,
      m3u8List: [],
    })).toBeNull()

    expect(resolveInitialPlayback({
      qualityPreference: null,
      ultraUrl: 'https://lossless.example/video.ts',
      canUseNativeUltraSource: true,
      m3u8List: [],
    })).toBeNull()
  })

  it('labels the remembered original preference with the real tier when yh is missing（假原画现形）', () => {
    // 图2/3 场景还原：偏好是「115原画」，但 m3u8 里没有 YH（9999）档，只有 HD ——
    // 允许落到最高转码流续播，但标签必须是真实的 720P，不沿用「115原画」假名。
    expect(resolveInitialPlayback({
      qualityPreference: { label: '115原画', quality: 9999 },
      ultraUrl: 'https://lossless.example/video.ts',
      canUseNativeUltraSource: true,
      m3u8List: [
        { name: 'HD', quality: 720, url: 'https://origin.example/720.m3u8' },
      ],
    })).toEqual({
      url: 'https://origin.example/720.m3u8',
      type: 'hls',
      currentQuality: 720,
      currentQualityLabel: '720P',
      isNativeVideo: false,
    })
  })
})
