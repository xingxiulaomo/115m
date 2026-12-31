import { afterEach, describe, expect, it, vi } from 'vitest'

// index.ts 是 background 入口，import 时会注册 runtime 监听，需先在模块加载前 stub chrome
vi.hoisted(() => {
  const noop = () => {}
  const chromeMock = {
    runtime: {
      id: 'test-extension-id',
      onMessage: { addListener: noop },
    },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    tabs: { create: async () => ({}), query: async () => [], get: async () => ({}) },
    webNavigation: { getAllFrames: async () => [] },
    cookies: { set: async () => ({}), get: async () => ({}), remove: async () => {} },
    scripting: { executeScript: async () => [] },
  }
  ;(globalThis as { chrome: unknown }).chrome = chromeMock
})

import { assertAllowedMainWorldUrl, isTrustedSender, normalizeCookieDomain } from './index'

function makeSender(url?: string): chrome.runtime.MessageSender {
  return { url } as chrome.runtime.MessageSender
}

describe('isTrustedSender', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('accepts 115.com hosts and subdomains', () => {
    expect(isTrustedSender(makeSender('https://115.com/files'))).toBe(true)
    expect(isTrustedSender(makeSender('https://webapi.115.com/files'))).toBe(true)
    expect(isTrustedSender(makeSender('https://a.b.115.com/x'))).toBe(true)
  })

  it('accepts 115vod.com and dev-only localhost', () => {
    expect(isTrustedSender(makeSender('https://115vod.com/?pickcode=x'))).toBe(true)
    expect(isTrustedSender(makeSender('http://localhost:3000/ws'), { allowDevLocalhost: true })).toBe(true)
    expect(isTrustedSender(makeSender('http://127.0.0.1:3000/ws'), { allowDevLocalhost: true })).toBe(true)
  })

  it('rejects localhost and 127.0.0.1 in production mode', () => {
    expect(isTrustedSender(makeSender('http://localhost:3000/ws'), { allowDevLocalhost: false })).toBe(false)
    expect(isTrustedSender(makeSender('https://localhost/files'), { allowDevLocalhost: false })).toBe(false)
    expect(isTrustedSender(makeSender('http://127.0.0.1:3000/ws'), { allowDevLocalhost: false })).toBe(false)
  })

  it('rejects empty / non-115 hosts / spoofed hosts / non-https 115 urls', () => {
    expect(isTrustedSender(undefined)).toBe(false)
    expect(isTrustedSender(makeSender(''))).toBe(false)
    expect(isTrustedSender(makeSender('http://115.com/files'))).toBe(false)
    expect(isTrustedSender(makeSender('https://evil.com/x'))).toBe(false)
    expect(isTrustedSender(makeSender('https://115.com.evil.com/x'))).toBe(false)
    expect(isTrustedSender(makeSender('https://evil115.com/x'))).toBe(false)
    expect(isTrustedSender(makeSender('not a url'))).toBe(false)
  })

  it('accepts extension self url', () => {
    expect(isTrustedSender(makeSender('chrome-extension://test-extension-id/background.js'))).toBe(true)
  })
})

describe('assertAllowedMainWorldUrl', () => {
  it('accepts allowed https paths', () => {
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/add')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/search')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/video')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/edit')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/extract_info')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/push_extract')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/add_extract_file')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/cancel_extract_task')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/label/list')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/label/add_multi')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/rb/delete')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/movies/subtitle')).not.toThrow()
    expect(() => assertAllowedMainWorldUrl('https://proapi.115.com/app/chrome/downurl')).not.toThrow()
  })

  it('rejects non-https', () => {
    expect(() => assertAllowedMainWorldUrl('http://webapi.115.com/files')).toThrow(/https/)
  })

  it('rejects hosts outside allowlist and unregistered /files subpaths', () => {
    expect(() => assertAllowedMainWorldUrl('https://evil.com/files')).toThrow(/not allowed/)
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/other')).toThrow(/not allowed/)
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/share')).toThrow(/not allowed/)
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/unknown')).toThrow(/not allowed/)
    expect(() => assertAllowedMainWorldUrl('https://webapi.115.com/files/../other')).toThrow(/not allowed/)
  })

  it('rejects invalid url', () => {
    expect(() => assertAllowedMainWorldUrl('not a url')).toThrow()
  })
})

describe('normalizeCookieDomain', () => {
  it('accepts and normalizes 115CDN domains', () => {
    expect(normalizeCookieDomain('.115cdn.net')).toBe('.115cdn.net')
    expect(normalizeCookieDomain(' DL.115CDN.net ')).toBe('dl.115cdn.net')
  })

  it('rejects other domains', () => {
    expect(() => normalizeCookieDomain('115.com')).toThrow(/not allowed/)
    expect(() => normalizeCookieDomain('evil.com')).toThrow(/not allowed/)
  })
})
