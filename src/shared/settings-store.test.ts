import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSettingsStore } from './settings-store'

interface Demo {
  ids: string[]
  flag: boolean
}

const normalize = (raw: Partial<Demo> | null | undefined, defaults: Demo): Demo => ({
  ids: Array.isArray(raw?.ids) ? raw!.ids.filter((x): x is string => typeof x === 'string') : [...defaults.ids],
  flag: typeof raw?.flag === 'boolean' ? raw!.flag : defaults.flag,
})

function makeStore(key: string) {
  return createSettingsStore<Demo>({
    storageKey: key,
    eventName: `${key}:change`,
    defaults: { ids: ['a'], flag: true },
    normalize,
  })
}

describe('createSettingsStore 版本隔离', () => {
  let store: Record<string, string>
  let emitter: EventTarget

  beforeEach(() => {
    store = {}
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, val: string) => { store[key] = val },
      removeItem: (key: string) => { delete store[key] },
      clear: () => { store = {} },
    })

    emitter = new EventTarget()
    vi.stubGlobal('addEventListener', emitter.addEventListener.bind(emitter))
    vi.stubGlobal('removeEventListener', emitter.removeEventListener.bind(emitter))
    vi.stubGlobal('dispatchEvent', emitter.dispatchEvent.bind(emitter))
    vi.stubGlobal('window', {
      addEventListener: emitter.addEventListener.bind(emitter),
      removeEventListener: emitter.removeEventListener.bind(emitter),
      dispatchEvent: emitter.dispatchEvent.bind(emitter),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('两套仓库读写互不影响', () => {
    const legacy = makeStore('m115:settings')
    const modern = makeStore('m115:modern:settings')

    legacy.update({ ids: ['x', 'y'] })
    modern.update({ ids: ['p', 'q', 'r'], flag: false })

    expect(legacy.get().ids).toEqual(['x', 'y'])
    expect(legacy.get().flag).toBe(true)

    expect(modern.get().ids).toEqual(['p', 'q', 'r'])
    expect(modern.get().flag).toBe(false)
  })

  it('清除一版数据不会影响另一版', () => {
    const legacy = makeStore('m115:settings')
    const modern = makeStore('m115:modern:settings')

    legacy.update({ ids: ['keep'] })
    modern.update({ ids: ['gone'] })

    delete store[modern.storageKey]

    expect(legacy.get().ids).toEqual(['keep'])
    expect(modern.get().ids).toEqual(['a'])
  })

  it('脏数据会被 normalize 收敛', () => {
    const s = makeStore('m115:modern:settings')
    store[s.storageKey] = JSON.stringify({ ids: [1, 'ok', null], flag: 'bad' })

    expect(s.get()).toEqual({ ids: ['ok'], flag: true })
  })

  it('更新会广播到同商店订阅者', () => {
    const s = makeStore('m115:modern:settings')
    const seen: string[][] = []
    const off = s.subscribe(next => seen.push(next.ids))

    s.update({ ids: ['1', '2'] })
    off()
    s.update({ ids: ['3'] })

    expect(seen).toEqual([['1', '2']])
  })

  it('subscribe 只响应本商店的事件名', () => {
    const legacy = makeStore('m115:settings')
    const modern = makeStore('m115:modern:settings')
    const seen: boolean[] = []

    modern.subscribe(next => seen.push(next.flag))
    legacy.update({ flag: false })

    expect(seen).toEqual([])
  })

  it('reset 回到默认值', () => {
    const setMock = vi.fn()
    vi.stubGlobal('chrome', { storage: { local: { set: setMock } } })
    const s = makeStore('m115:modern:settings')
    s.update({ ids: ['z'], flag: false })
    setMock.mockClear()
    expect(s.reset()).toEqual({ ids: ['a'], flag: true })
    expect(s.get()).toEqual({ ids: ['a'], flag: true })
    expect(setMock).toHaveBeenCalledWith({
      'm115:pref:v1:m115:modern:settings': JSON.stringify({ ids: ['a'], flag: true }),
    })
  })

  it('相同 raw 缓存命中不重复 normalize，修改外部返回值或直接改动 storage 均安全', () => {
    const normalizeSpy = vi.fn(normalize)
    const s = createSettingsStore<Demo>({
      storageKey: 'm115:modern:cached',
      eventName: 'm115:modern:cached:change',
      defaults: { ids: ['a'], flag: true },
      normalize: normalizeSpy,
    })
    store[s.storageKey] = JSON.stringify({ ids: ['x'], flag: false })

    const first = s.get()
    first.ids.push('mutated')
    const second = s.get()

    expect(normalizeSpy).toHaveBeenCalledTimes(1)
    expect(second.ids).toEqual(['x'])

    // 直接修改底层 localStorage → 缓存立即失效重算
    store[s.storageKey] = JSON.stringify({ ids: ['y'], flag: true })
    const third = s.get()
    expect(normalizeSpy).toHaveBeenCalledTimes(2)
    expect(third).toEqual({ ids: ['y'], flag: true })
  })
})
