import { describe, expect, it } from 'vitest'
import { isThumbServiceUrl, withImageVariant } from './variant'

const THUMB = 'https://thumb.115.com/thumb/E/0A/48/E0A48FBF0CF03AD86071678A9F3D5C5E8B5187E9'

describe('withImageVariant', () => {
  it('把 _100 换成任意档位，签名参数原样保留', () => {
    const url = `${THUMB}_100?s=m6SAUnY5&t=1793160070`
    expect(withImageVariant(url, '800')).toBe(`${THUMB}_800?s=m6SAUnY5&t=1793160070`)
    expect(withImageVariant(url, '200')).toBe(`${THUMB}_200?s=m6SAUnY5&t=1793160070`)
    expect(withImageVariant(url, '0')).toBe(`${THUMB}_0?s=m6SAUnY5&t=1793160070`)
    expect(withImageVariant(url, '100')).toBe(url)
  })

  it('没有 query 时也能换', () => {
    expect(withImageVariant(`${THUMB}_0`, '100')).toBe(`${THUMB}_100`)
  })

  it('带扩展名时只换档位段，不动 .jpg', () => {
    expect(withImageVariant(`${THUMB}_100.jpg?s=1`, '800')).toBe(`${THUMB}_800.jpg?s=1`)
  })

  it('非 115 缩略图域名原样返回（不误伤别人的 URL）', () => {
    expect(withImageVariant('https://example.com/a_100.jpg', '800')).toBe('https://example.com/a_100.jpg')
    expect(withImageVariant('https://cdnimg.115.com/a_100.jpg', '800')).toBe('https://cdnimg.115.com/a_100.jpg')
  })

  it('文件名里带 _数字 时只换最后一段档位，不会把文件名当档位改坏', () => {
    const url = `https://thumb.115.com/thumb/AA/BB_IMG_2024_100?s=1&t=2`
    expect(withImageVariant(url, '800')).toBe(`https://thumb.115.com/thumb/AA/BB_IMG_2024_800?s=1&t=2`)
  })

  it('空串安全', () => {
    expect(withImageVariant('', '800')).toBe('')
  })
})

describe('isThumbServiceUrl', () => {
  it('只认 thumb.115.com', () => {
    expect(isThumbServiceUrl(`${THUMB}_100`)).toBe(true)
    expect(isThumbServiceUrl('https://cdnimg.115.com/x.jpg')).toBe(false)
    expect(isThumbServiceUrl('https://evilthumb.115.com/x.jpg')).toBe(false)
  })
})
