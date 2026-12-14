import type { M3u8Item } from '../../lib/types'
import type { QualityOption } from '../types/types'
import { isPlayableByUs } from './container'

export function getQualityDisplayName(quality: number, fromM3u8 = false): string {
  const map: Record<number, string> = {
    9999: fromM3u8 ? '115原画' : '无损',
    2160: '4K',
    1080: '1080P',
    720: '720P',
    480: '480P',
    360: '360P',
  }
  return map[quality] || '自动'
}

export function buildQualityOptions(
  currentUrl: string,
  ultraUrl: string | null,
  m3u8List: M3u8Item[],
  currentQuality: number,
  currentQualityLabel: string,
): QualityOption[] {
  const options: QualityOption[] = []

  // 无损直链只有「内核或自有管线真能播」才暴露。m3u8 为空也不能给 ts/m2ts/mts 这类
  // 内核必报 NotSupportedError 的容器放行 —— 那是点开必黑屏的死项，此时应诚实报无源。
  if (ultraUrl && isPlayableByUs(ultraUrl)) {
    options.push({
      label: '无损',
      quality: 9999,
      url: ultraUrl,
    })
  }

  // 115原画 只认 m3u8 里真实的 YH（9999）档；没有就靠下方循环用各档真名（如 720P），
  // 绝不把最高转码流硬贴「115原画」标签，避免出现点不出原画的假冒画。
  const original = m3u8List.find(item => item.quality === 9999)
  if (original) {
    options.push({
      label: '115原画',
      quality: 9999,
      url: original.url,
    })
  }

  // 添加 HLS 列表中的其他画质
  const existingQualities = new Set(options.map(o => o.quality))
  m3u8List.forEach((item) => {
    if (!existingQualities.has(item.quality)) {
      options.push({
        label: getQualityDisplayName(item.quality, true),
        quality: item.quality,
        url: item.url,
      })
      existingQualities.add(item.quality)
    }
  })

  if (options.length === 0 && currentUrl) {
    options.push({
      label: currentQualityLabel,
      quality: currentQuality,
      url: currentUrl,
    })
  }

  const dedup = new Map<string, QualityOption>()
  options.forEach((opt) => {
    if (!dedup.has(opt.url)) {
      dedup.set(opt.url, opt)
    }
  })

  return Array.from(dedup.values()).sort((a, b) => {
    const rank = (label: string, quality: number) => {
      if (label === '无损') return 10000
      if (label === '115原画') return 9999
      return quality
    }
    return rank(b.label, b.quality) - rank(a.label, a.quality)
  })
}
