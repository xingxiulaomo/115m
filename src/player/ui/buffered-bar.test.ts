import { describe, expect, it } from 'vitest'
import { bufferedGradient } from './buffered-bar'

const DUR = 100

/** 从渐变里取出所有被画成灰条的区间（百分比）。 */
function segments(gradient: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  const re = /rgba\([^)]*\) ([\d.]+)%, rgba\([^)]*\) ([\d.]+)%/g
  let m: RegExpExecArray | null
  while ((m = re.exec(gradient)) !== null) out.push([Number(m[1]), Number(m[2])])
  return out
}

describe('灰条绘制（正常播放器的样子）', () => {
  it('只画播放位置所在那一段：一条连续灰条', () => {
    const g = bufferedGradient([{ start: 0, end: 20 }, { start: 40, end: 60 }, { start: 80, end: 100 }], DUR, 45)
    expect(segments(g)).toEqual([[40, 60]])
  })

  it('播放头不在任何段里（刚 seek / 空洞）时画之后最近的一段', () => {
    const g = bufferedGradient([{ start: 10, end: 20 }, { start: 40, end: 60 }], DUR, 25)
    expect(segments(g)).toEqual([[40, 60]])
  })

  it('播放头之后没有任何数据 → 不画', () => {
    expect(bufferedGradient([{ start: 10, end: 20 }], DUR, 50)).toBe('none')
  })

  it('条到哪数据就到哪：段尾就是灰条末端（不假装满格）', () => {
    const g = bufferedGradient([{ start: 30, end: 55 }], DUR, 30)
    expect(segments(g)).toEqual([[30, 55]])
    expect(g).toContain('transparent 55.000%')
  })

  it('没有时长 / 没有段 → 不画', () => {
    expect(bufferedGradient([{ start: 0, end: 10 }], 0, 5)).toBe('none')
    expect(bufferedGradient([], DUR, 5)).toBe('none')
  })
})
