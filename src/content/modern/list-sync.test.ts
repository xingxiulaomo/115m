// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { initModernListSync } from './list-sync'

describe('initModernListSync', () => {
  it('初始化与清理不抛错', () => {
    const cleanup = initModernListSync(document)
    expect(typeof cleanup).toBe('function')
    expect(() => cleanup()).not.toThrow()
  })
})
