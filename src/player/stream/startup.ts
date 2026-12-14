import type { M3u8Item } from '../../lib/types'
import { getQualityDisplayName } from './quality'
import { isPlayableByUs } from './container'
import type { QualityPreference } from '../services/history'

export interface InitialPlaybackPlan {
  url: string
  type: 'native' | 'hls'
  currentQuality: number
  currentQualityLabel: string
  isNativeVideo: boolean
}

export function resolveInitialPlayback(params: {
  qualityPreference: QualityPreference | null
  ultraUrl: string | null
  canUseNativeUltraSource?: boolean
  m3u8List: M3u8Item[]
}): InitialPlaybackPlan | null {
  const { qualityPreference, ultraUrl, canUseNativeUltraSource = true, m3u8List } = params
  const canUseRememberedNativeUltra = qualityPreference?.label === '无损' && !!ultraUrl
  const nativeRequested = canUseNativeUltraSource || canUseRememberedNativeUltra
  // 无损直链只有内核/自有管线真能播才算数（mkv/avi 等可先试错再降级；ts/m2ts/mts 内核必死，
  // 且自建转封装管线已拔除）。即便没有任何 HLS 备选也不放行 —— 没有可降级的地方，硬播只会
  // 黑屏；返回 null 让上层给出「无可用播放源」的明确报错。
  const containerPlayable = !ultraUrl || isPlayableByUs(ultraUrl)
  const nativeUsable = nativeRequested && containerPlayable
  const playableUltraUrl = nativeUsable ? ultraUrl : null

  if (qualityPreference) {
    if (qualityPreference.label === '无损' && playableUltraUrl) {
      return {
        url: playableUltraUrl,
        type: 'native',
        currentQuality: 9999,
        currentQualityLabel: '无损',
        isNativeVideo: true,
      }
    }

    const prefersOriginal = qualityPreference.label === '115原画'
    const preferredItem = prefersOriginal
      ? m3u8List.find(item => item.quality === 9999) || m3u8List[0]
      : m3u8List.find(item => item.quality === qualityPreference.quality) || m3u8List[0]

    if (preferredItem) {
      // 偏好档不在 HLS 列表里时（无损被禁用，或原画档缺失），标签按实际档位显示，
      // 不沿用偏好名 —— 避免 720P 转码流挂着「115原画」的假标签。
      const preferLabelAbsent = (qualityPreference.label === '无损' && !playableUltraUrl)
        || (prefersOriginal && preferredItem.quality !== 9999)

      return {
        url: preferredItem.url,
        type: 'hls',
        currentQuality: preferredItem.quality,
        currentQualityLabel: preferLabelAbsent
          ? getQualityDisplayName(preferredItem.quality, true)
          : qualityPreference.label,
        isNativeVideo: false,
      }
    }
  }

  if (playableUltraUrl) {
    return {
      url: playableUltraUrl,
      type: 'native',
      currentQuality: 9999,
      currentQualityLabel: '无损',
      isNativeVideo: true,
    }
  }

  const bestQuality = m3u8List[0]
  if (bestQuality) {
    return {
      url: bestQuality.url,
      type: 'hls',
      currentQuality: bestQuality.quality,
      currentQualityLabel: getQualityDisplayName(bestQuality.quality, true),
      isNativeVideo: false,
    }
  }

  return null
}
