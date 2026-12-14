import type { BufferedRange } from '../state/player-state'

/**
 * 灰条 = 播放位置所在那一段缓冲，从头画到尾（一条连续灰条，正常播放器的样子）。
 *
 * 为什么不再「每段都画出来」：段间留缺口看起来像进度条坏了 —— 用户要的是
 * 「一眼看出缓冲了多少」，不是把内部数据结构画出来。
 * 仍然说真话：条到哪，数据就到哪（数据没接上就停在那里，不假装满格）。
 */
export function bufferedGradient(ranges: BufferedRange[], duration: number, currentTime: number): string {
  if (!duration || ranges.length === 0) return 'none'
  // 播放头所在的那一段；不在任何段里（刚 seek / 空洞）就取播放头之后最近的一段
  const current = ranges.find(range => currentTime >= range.start && currentTime <= range.end)
    ?? ranges.find(range => range.start > currentTime)
  if (!current) return 'none'

  const color = 'rgba(255, 255, 255, 0.35)'
  const pct = (t: number) => `${Math.max(0, Math.min(100, (t / duration) * 100)).toFixed(3)}%`
  const a = pct(current.start)
  const b = pct(current.end)
  if (a === b) return 'none'
  return `linear-gradient(to right, ${color} ${a}, ${color} ${b}, transparent ${b})`
}
