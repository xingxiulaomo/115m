import { describe, it, expect } from 'vitest'
import { isModern115 } from './guard'

describe('isModern115 version guard', () => {
  it('identifies modern 115 by pathname', () => {
    expect(isModern115('/storage/allfiles')).toBe(true)
    expect(isModern115('/storage/recentupload')).toBe(true)
    expect(isModern115('/notifications')).toBe(true)
    expect(isModern115('/life/mine/vip')).toBe(true)
    expect(isModern115('/players/video/123')).toBe(true)
  })

  it('identifies legacy 115', () => {
    expect(isModern115('/')).toBe(false)
    expect(isModern115('/web/lixian/master/video/')).toBe(false)
  })
})
