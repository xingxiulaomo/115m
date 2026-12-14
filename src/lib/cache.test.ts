import { describe, expect, it } from 'vitest'
import { BoundedCache, ByteBudgetCache } from './cache'

describe('BoundedCache', () => {
  it('keeps entries within the limit, evicting oldest first', () => {
    const cache = new BoundedCache<string>(3)
    cache.set('a', '1')
    cache.set('b', '2')
    cache.set('c', '3')
    cache.set('d', '4')
    expect(cache.size).toBe(3)
    expect(cache.has('a')).toBe(false)
    expect(cache.has('b')).toBe(true)
    expect(cache.has('c')).toBe(true)
    expect(cache.has('d')).toBe(true)
  })

  it('re-inserting a key refreshes its position', () => {
    const cache = new BoundedCache<string>(2)
    cache.set('a', '1')
    cache.set('b', '2')
    cache.set('a', '1b')
    cache.set('c', '3')
    expect(cache.has('b')).toBe(false)
    expect(cache.has('a')).toBe(true)
    expect(cache.has('c')).toBe(true)
  })

  it('supports delete and clear', () => {
    const cache = new BoundedCache<string>(10)
    cache.set('a', '1')
    cache.delete('a')
    expect(cache.has('a')).toBe(false)
    cache.set('x', '1')
    cache.clear()
    expect(cache.size).toBe(0)
  })

  it('works with zero limit', () => {
    const cache = new BoundedCache<string>(0)
    cache.set('a', '1')
    expect(cache.size).toBe(0)
  })

  it('get 命中时刷新 LRU 热度，保护热点条目不被淘汰', () => {
    const cache = new BoundedCache<string>(2)
    cache.set('a', '1')
    cache.set('b', '2')
    expect(cache.get('a')).toBe('1')
    cache.set('c', '3')
    expect(cache.has('a')).toBe(true)
    expect(cache.has('b')).toBe(false)
    expect(cache.has('c')).toBe(true)
  })
})

describe('ByteBudgetCache', () => {
  it('evicts oldest entries when byte budget is exceeded', () => {
    const cache = new ByteBudgetCache<number>(10, value => value)
    cache.set('a', 3)
    cache.set('b', 4)
    cache.set('c', 4)
    expect(cache.size).toBe(2)
    expect(cache.has('a')).toBe(false)
    expect(cache.has('b')).toBe(true)
    expect(cache.has('c')).toBe(true)
    expect(cache.byteUsage).toBe(8)
  })

  it('re-inserting a key adjusts bytes and refreshes position', () => {
    const cache = new ByteBudgetCache<number>(10, value => value)
    cache.set('a', 5)
    cache.set('b', 4)
    cache.set('a', 1)
    cache.set('c', 6)
    expect(cache.has('b')).toBe(false)
    expect(cache.has('a')).toBe(true)
    expect(cache.has('c')).toBe(true)
    expect(cache.byteUsage).toBe(7)
  })

  it('supports delete and clear and keeps byteUsage accurate', () => {
    const cache = new ByteBudgetCache<number>(100, value => value)
    cache.set('a', 3)
    cache.set('b', 5)
    cache.delete('a')
    expect(cache.byteUsage).toBe(5)
    cache.set('c', 7)
    cache.clear()
    expect(cache.size).toBe(0)
    expect(cache.byteUsage).toBe(0)
  })

  it('evicts an oversized single entry entirely', () => {
    const cache = new ByteBudgetCache<number>(4, value => value)
    cache.set('big', 10)
    expect(cache.size).toBe(0)
    expect(cache.byteUsage).toBe(0)
  })

  it('invokes onInsert before onEvict on replacement and notifies on eviction/delete/clear', () => {
    const events: string[] = []
    const cache = new ByteBudgetCache<string>(10, value => value.length, {
      onInsert: (value, key) => events.push(`+${key}:${value}`),
      onEvict: (value, key) => events.push(`-${key}:${value}`),
    })

    cache.set('a', '12345')
    // 覆盖同 key：先 + 后 -，防止共享 Blob URL 引用计数先归零
    cache.set('a', '12345')
    // 触发超预算淘汰 a
    cache.set('b', '123456')
    cache.clear()

    expect(events).toEqual([
      '+a:12345',
      '+a:12345',
      '-a:12345',
      '+b:123456',
      '-a:12345',
      '-b:123456',
    ])
  })

  it('get 命中时刷新 LRU 热度保护条目不被淘汰，且不触发 onInsert / onEvict', () => {
    const events: string[] = []
    const cache = new ByteBudgetCache<string>(10, value => value.length, {
      onInsert: (value, key) => events.push(`+${key}:${value}`),
      onEvict: (value, key) => events.push(`-${key}:${value}`),
    })

    cache.set('a', '12345')
    cache.set('b', 'abcde')
    expect(cache.get('a')).toBe('12345')
    // 命中 get 不触发 hooks，却已把 'a' 移到尾部，因此写入 'c' 淘汰 'b'
    cache.set('c', 'xyzwv')
    expect(cache.has('a')).toBe(true)
    expect(cache.has('b')).toBe(false)
    expect(cache.has('c')).toBe(true)
    expect(events).toEqual([
      '+a:12345',
      '+b:abcde',
      '+c:xyzwv',
      '-b:abcde',
    ])
  })
})
