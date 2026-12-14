import { describe, it, expect } from 'vitest'
import { NAV_CATALOG, getNavEntry, resolveNavEntries } from './catalog'

describe('nav catalog', () => {
  it('id 唯一', () => {
    const ids = NAV_CATALOG.map(e => e.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('每项都有标题、图标、路由', () => {
    for (const entry of NAV_CATALOG) {
      expect(entry.id).toBeTruthy()
      expect(entry.title).toBeTruthy()
      expect(entry.icon).toBeTruthy()
      expect(entry.href).toBeTruthy()
    }
  })

  it('getNavEntry 命中与未命中', () => {
    expect(getNavEntry('wangpan')?.title).toBe('全部文件')
    expect(getNavEntry('clouddownload')?.title).toBe('云下载')
    expect(getNavEntry('not-a-real-id')).toBeUndefined()
  })

  it('resolveNavEntries 严格按传入顺序返回', () => {
    const resolved = resolveNavEntries(['clouddownload', 'star', 'wangpan'])
    expect(resolved.map(e => e.id)).toEqual(['clouddownload', 'star', 'wangpan'])
  })

  it('resolveNavEntries 丢弃未知 id 且不抛错', () => {
    const resolved = resolveNavEntries(['wangpan', 'ghost', 'star'])
    expect(resolved.map(e => e.id)).toEqual(['wangpan', 'star'])
  })
})
