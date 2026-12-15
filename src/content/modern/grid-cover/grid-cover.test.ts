// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./grid-cover.css?inline', () => ({ default: '/* grid cover css */' }))

import {
  FOLDER_ORIENT_ATTR,
  GRID_COVER_THUMB_SELECTOR,
  MODERN_GRID_COVER_STYLE_ID,
  THUMB_MEMO_LEGACY_STORAGE_KEY,
  THUMB_MEMO_STORAGE_KEY,
  UPGRADE_TARGET_ATTR,
  flushThumbMemo,
  getThumbMemo,
  gridCoverVariant,
  initModernGridCover,
  rememberThumbUrl,
  resetThumbMemo,
  restoreThumbMemo,
  restoreGridFileName,
  restoreGridFileNames,
  GRID_NAME_SELECTOR,
  syncFolderOrient,
  thumbMemoKey,
  upgradeGridThumb,
  upgradeGridThumbs,
} from './index'
import { updateModernSettings } from '../settings'
import { GRID_BADGE_ROW_ATTR } from './row2-fit'
import { GRID_PROGRESS_ATTR } from './duration'

const THUMB_100 = 'https://thumb.115.com/thumb/AA/BB_100?s=1&t=2'
const THUMB_200 = 'https://thumb.115.com/thumb/AA/BB_200?s=1&t=2'
const THUMB_800 = 'https://thumb.115.com/thumb/AA/BB_800?s=1&t=2'

/** 同一张图，另一次渲染的新签名（`s` 变 = URL 变 = 缓存键变） */
const FRESH_100 = 'https://thumb.115.com/thumb/AA/BB_100?s=new&t=4102444800'
const FRESH_200 = 'https://thumb.115.com/thumb/AA/BB_200?s=new&t=4102444800'
/** 上一次渲染且已成功加载过的旧签名：浏览器缓存里就是它 */
const OLD_100 = 'https://thumb.115.com/thumb/AA/BB_100?s=old&t=4102444800'
const OLD_200 = 'https://thumb.115.com/thumb/AA/BB_200?s=old&t=4102444800'

/**
 * 当前测试环境里拿不到真正的 localStorage（Node 自带的同名全局把它顶掉了），
 * 补一个内存实现，顺便把写入次数记下来验证去抖。
 */
class MemoryStorage implements Storage {
  /** 每次真实写入的 [键, 值]：去抖“只落一次”靠它断言 */
  readonly writes: [string, string][] = []
  private readonly data = new Map<string, string>()

  constructor(private readonly broken = false) {}

  get length(): number {
    return this.data.size
  }

  clear(): void {
    if (this.broken) throw new Error('denied')
    this.data.clear()
  }

  getItem(key: string): string | null {
    if (this.broken) throw new Error('denied')
    return this.data.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null
  }

  removeItem(key: string): void {
    if (this.broken) throw new Error('denied')
    this.data.delete(key)
  }

  setItem(key: string, value: string): void {
    if (this.broken) throw new Error('quota')
    this.writes.push([key, value])
    this.data.set(key, value)
  }
}

/** 装一份全新的内存 localStorage（每个用例开头都换新，自动隔离） */
function installLocalStorage(store = new MemoryStorage()): MemoryStorage {
  for (const target of [globalThis, window]) {
    Object.defineProperty(target, 'localStorage', {
      value: store,
      configurable: true,
      writable: true,
    })
  }
  return store
}

// 记忆表是模块级跨用例状态：不清空会串味，让后面的用例走上快路
beforeEach(() => {
  installLocalStorage()
  window.sessionStorage.clear()
  resetThumbMemo()
})

/** jsdom 不实现图片加载/解码，用假 Image 替身模拟探测图（decode 默认就绪） */
class FakeProbeImage {
  static last: FakeProbeImage | null = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  src = ''
  decode = vi.fn(() => Promise.resolve())
  constructor() {
    FakeProbeImage.last = this
  }
}

/** 预载探测 → decode().then(apply) 的微任务链冲刷 */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

/** 按实测结构搭一张网格卡片（图片项 + 可选文件夹项） */
function buildGrid(options: { thumb?: string } = {}): HTMLImageElement {
  const thumb = options.thumb ?? THUMB_100
  document.body.innerHTML = `
    <div class="grid-wrap">
      <div class="file-grid-item" data-file-id="1">
        <div class="group relative cursor-pointer">
          <div class="drag-handle absolute z-20"></div>
          <div class="absolute z-20"><input type="checkbox"></div>
          <div class="relative flex justify-center">
            <div class="relative">
              <img class="w-16 h-16 object-contain rounded" src="${thumb}" alt="a.jpg">
              <div class="absolute hidden"></div>
            </div>
          </div>
          <div class="text-center flex flex-col justify-end"><span>a.jpg</span></div>
          <div class="hidden absolute"></div>
        </div>
      </div>
    </div>
  `
  return document.querySelector(GRID_COVER_THUMB_SELECTOR) as HTMLImageElement
}

describe('upgradeGridThumb 单张升档', () => {
  beforeEach(() => {
    vi.stubGlobal('Image', FakeProbeImage)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
    FakeProbeImage.last = null
  })

  it('`_100` 升到 `_200`，保留签名与查询串；预载解码就绪前旧图保持可见', async () => {
    const img = buildGrid()
    expect(upgradeGridThumb(img)).toBe(true)
    // 换档空窗期旧 `_100` 仍在显示，src 未被改写
    expect(img.getAttribute('src')).toBe(THUMB_100)

    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe(THUMB_200)
  })

  it('幂等：同一目标档位只探测一次，不会拼出双重档位', () => {
    const img = buildGrid()
    expect(upgradeGridThumb(img)).toBe(true)
    expect(upgradeGridThumb(img)).toBe(false)
    expect(img.getAttribute(UPGRADE_TARGET_ATTR)).toBe(THUMB_200)
    expect(img.getAttribute('src')).toBe(THUMB_100)
  })

  it('节点复用换图后放弃本次换档，不覆盖新图', async () => {
    const img = buildGrid()
    expect(upgradeGridThumb(img)).toBe(true)

    // 虚拟列表复用节点展示另一个文件
    const reused = 'https://thumb.115.com/thumb/CC/DD_100?s=1&t=2'
    img.setAttribute('src', reused)
    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe(reused)
  })

  it('探测失败清除标记并保持 `_100`，之后可重新发起', async () => {
    const img = buildGrid()
    expect(upgradeGridThumb(img)).toBe(true)
    expect(img.getAttribute(UPGRADE_TARGET_ATTR)).toBe(THUMB_200)

    FakeProbeImage.last?.onerror?.()
    expect(img.hasAttribute(UPGRADE_TARGET_ATTR)).toBe(false)
    expect(img.getAttribute('src')).toBe(THUMB_100)

    expect(upgradeGridThumb(img)).toBe(true)
    expect(img.getAttribute(UPGRADE_TARGET_ATTR)).toBe(THUMB_200)
  })

  it('非 thumb.115.com 的图一律不动（cdnimg 视频封面 / 外链图）', () => {
    const cdnimg = document.createElement('img')
    cdnimg.setAttribute('src', 'https://cdnimg.115.com/cover/a_100.jpg')
    document.body.appendChild(cdnimg)
    expect(upgradeGridThumb(cdnimg)).toBe(false)
    expect(cdnimg.getAttribute('src')).toBe('https://cdnimg.115.com/cover/a_100.jpg')

    const external = document.createElement('img')
    external.setAttribute('src', 'https://example.com/a_100.jpg')
    document.body.appendChild(external)
    expect(upgradeGridThumb(external)).toBe(false)
    expect(external.getAttribute('src')).toBe('https://example.com/a_100.jpg')
  })

  it('已经是 `_800` / `_0` 的图不会被降档', () => {
    for (const url of [
      'https://thumb.115.com/thumb/AA/BB_800?s=1&t=2',
      'https://thumb.115.com/thumb/AA/BB_0',
    ]) {
      const img = document.createElement('img')
      img.setAttribute('src', url)
      expect(upgradeGridThumb(img)).toBe(false)
      expect(img.getAttribute('src')).toBe(url)
    }
  })

  it('没有 src 的占位图不会报错', () => {
    const img = document.createElement('img')
    expect(upgradeGridThumb(img)).toBe(false)
  })

  it('高清档：_100 / _200 可升到 _800，加载成功后写入 v800 记忆', async () => {
    const img = buildGrid({ thumb: THUMB_100 })
    expect(upgradeGridThumb(img, '800')).toBe(true)
    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe(THUMB_800)
    expect(getThumbMemo(THUMB_100, '800')).toBe(THUMB_800)

    // 已经在显示的 _200 也能再升到 _800（大图档切换高清时无需刷新）
    const mid = document.createElement('img')
    mid.setAttribute('src', 'https://thumb.115.com/thumb/CC/DD_200?s=1&t=2')
    document.body.appendChild(mid)
    expect(upgradeGridThumb(mid, '800')).toBe(true)
    await flushMicrotasks()
    expect(mid.getAttribute('src')).toBe('https://thumb.115.com/thumb/CC/DD_800?s=1&t=2')
  })

  it('目标档位只在「大图」+ 高清开关同时开启时选 _800', () => {
    expect(gridCoverVariant({ gridCardSize: 'native', gridCoverHd: true })).toBe('200')
    expect(gridCoverVariant({ gridCardSize: 'large', gridCoverHd: false })).toBe('200')
    expect(gridCoverVariant({ gridCardSize: 'large', gridCoverHd: true })).toBe('800')
  })
})

describe('upgradeGridThumbs 批量升档', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('只统计真正改写的张数', () => {
    document.body.innerHTML = `
      <div class="file-grid-item"><img src="${THUMB_100}"></div>
      <div class="file-grid-item"><img src="${THUMB_200}"></div>
      <div class="file-grid-item"><img src="https://cdnimg.115.com/x_100.jpg"></div>
    `
    expect(upgradeGridThumbs(document)).toBe(1)
    expect(upgradeGridThumbs(document)).toBe(0)
  })
})

describe('URL 记忆表：前进/后退复用旧 URL', () => {
  beforeEach(() => {
    vi.stubGlobal('Image', FakeProbeImage)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
    FakeProbeImage.last = null
    resetThumbMemo()
  })

  it('记忆表已有同档位 `_100`：挂载瞬间就把 src 同步改写成旧 URL（命中缓存）', () => {
    rememberThumbUrl(OLD_100)
    const img = buildGrid({ thumb: FRESH_100 })

    expect(upgradeGridThumb(img)).toBe(true)
    // 不经过任何微任务/预载：同一帧内 src 已是缓存里那份
    expect(img.getAttribute('src')).toBe(OLD_100)
  })

  it('记忆表已有 `_200`：跳过探测直接换 src，一帧出图', () => {
    rememberThumbUrl(OLD_200)
    const img = buildGrid({ thumb: FRESH_100 })

    expect(upgradeGridThumb(img)).toBe(true)
    expect(img.getAttribute('src')).toBe(OLD_200)
    // 没发起探测：省掉一次真实网络往返
    expect(img.hasAttribute(UPGRADE_TARGET_ATTR)).toBe(false)
    expect(FakeProbeImage.last).toBeNull()
  })

  it('记忆 URL 加载失败：回落当下新鲜 URL，删掉死条目，同一节点只回退一次', () => {
    rememberThumbUrl(OLD_200)
    const img = buildGrid({ thumb: FRESH_100 })
    expect(upgradeGridThumb(img)).toBe(true)
    expect(img.getAttribute('src')).toBe(OLD_200)

    img.dispatchEvent(new Event('error'))
    expect(img.getAttribute('src')).toBe(FRESH_100)
    // 死签名连带 `_100` 一起作废，避免后续卡片继续拿到它
    expect(getThumbMemo(FRESH_100, '200')).toBeNull()
    expect(getThumbMemo(FRESH_100, '100')).toBeNull()

    // 再 error 不会把画面打回旧 URL，也不会反复改写
    img.dispatchEvent(new Event('error'))
    expect(img.getAttribute('src')).toBe(FRESH_100)

    // 回退后重新走探测路径，且用的是新鲜签名
    expect(upgradeGridThumb(img)).toBe(true)
    expect(img.getAttribute(UPGRADE_TARGET_ATTR)).toBe(FRESH_200)
  })

  it('记忆表为空时与旧行为完全等价：不预改 src，仍走预载探测', async () => {
    const img = buildGrid()
    expect(upgradeGridThumb(img)).toBe(true)
    expect(img.getAttribute('src')).toBe(THUMB_100)
    expect(img.getAttribute(UPGRADE_TARGET_ATTR)).toBe(THUMB_200)
    expect(getThumbMemo(THUMB_100, '100')).toBeNull()

    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe(THUMB_200)
    // 探测成功即入表，下一次导航才有旧 URL 可复用
    expect(getThumbMemo(THUMB_100, '200')).toBe(THUMB_200)
  })

  it('稳定键忽略签名与档位：同一张图不同次渲染落到同一个键', () => {
    expect(thumbMemoKey(THUMB_100)).toBe(thumbMemoKey(FRESH_200))
    expect(thumbMemoKey(OLD_100)).toBe('https://thumb.115.com/thumb/AA/BB')
    // 非缩略图服务不参与记忆
    expect(thumbMemoKey('https://cdnimg.115.com/cover/a_100.jpg')).toBeNull()
  })
})

describe('URL 记忆表的跨会话持久化', () => {
  afterEach(() => {
    resetThumbMemo()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
    window.sessionStorage.clear()
  })

  it('只置脏不立刻写，去抖窗口到期才落盘到 localStorage，F5 后可整表恢复', () => {
    const store = installLocalStorage()
    vi.useFakeTimers()
    rememberThumbUrl(OLD_200)
    // 窗口未到之前磁盘上没有新东西
    expect(store.getItem(THUMB_MEMO_STORAGE_KEY)).toBeNull()

    vi.advanceTimersByTime(400)
    const raw = store.getItem(THUMB_MEMO_STORAGE_KEY)
    expect(raw).toContain(OLD_200)
    vi.useRealTimers()

    // 模拟 F5：内存清空、localStorage 保留
    resetThumbMemo()
    store.setItem(THUMB_MEMO_STORAGE_KEY, raw as string)
    restoreThumbMemo()

    expect(getThumbMemo(FRESH_100, '200')).toBe(OLD_200)
  })

  it('同一窗口内多次记忆只落盘一次', () => {
    const store = installLocalStorage()
    vi.useFakeTimers()
    const other = 'https://thumb.115.com/thumb/CC/DD_200?s=1&t=4102444800'

    rememberThumbUrl(OLD_100)
    rememberThumbUrl(FRESH_200)
    rememberThumbUrl(OLD_200)
    rememberThumbUrl(other)
    expect(store.writes).toHaveLength(0)

    vi.advanceTimersByTime(400)
    expect(store.writes).toHaveLength(1)

    const raw = store.getItem(THUMB_MEMO_STORAGE_KEY) as string
    expect(raw).toContain(OLD_100)
    expect(raw).toContain(OLD_200)
    expect(raw).toContain(other)
  })

  it('pagehide 时同步兜底落盘，不等去抖窗口', () => {
    const store = installLocalStorage()
    rememberThumbUrl(OLD_200)
    expect(store.getItem(THUMB_MEMO_STORAGE_KEY)).toBeNull()

    window.dispatchEvent(new Event('pagehide'))

    expect(store.getItem(THUMB_MEMO_STORAGE_KEY)).toContain(OLD_200)
  })

  it('首次运行迁移旧 sessionStorage 键，迁完删除旧键并落到新键', () => {
    const store = installLocalStorage()
    window.sessionStorage.setItem(
      THUMB_MEMO_LEGACY_STORAGE_KEY,
      JSON.stringify([['https://thumb.115.com/thumb/AA/BB', { v200: OLD_200 }]]),
    )

    restoreThumbMemo()

    expect(getThumbMemo(FRESH_100, '200')).toBe(OLD_200)
    expect(window.sessionStorage.getItem(THUMB_MEMO_LEGACY_STORAGE_KEY)).toBeNull()
    expect(store.getItem(THUMB_MEMO_STORAGE_KEY)).toContain(OLD_200)
  })

  it('落盘与磁盘现有内容并集合并，同一键以内存为准且不超上限', () => {
    const store = installLocalStorage()
    // 另一个标签页已经写过 400 条（含一条与内存同一个稳定键）
    const diskRows: [string, { v200: string }][] = []
    for (let i = 0; i < 399; i += 1) {
      diskRows.push([
        `https://thumb.115.com/disk/${i}`,
        { v200: `https://thumb.115.com/disk/${i}_200?s=1&t=4102444800` },
      ])
    }
    diskRows.push(['https://thumb.115.com/thumb/AA/BB', {
      v200: 'https://thumb.115.com/thumb/AA/BB_200?s=tab&t=4102444800',
    }])
    store.setItem(THUMB_MEMO_STORAGE_KEY, JSON.stringify(diskRows))

    rememberThumbUrl(OLD_200)
    flushThumbMemo()

    const saved = JSON.parse(
      store.getItem(THUMB_MEMO_STORAGE_KEY) as string,
    ) as [string, { v200?: string }][]
    const byKey = new Map(saved)

    // 别的标签页写的最新一条仍在
    expect(byKey.has('https://thumb.115.com/disk/398')).toBe(true)
    // 同一稳定键用内存里的那份
    expect(byKey.get('https://thumb.115.com/thumb/AA/BB')?.v200).toBe(OLD_200)
    // 并集 401 条按 FIFO 淘汰到上限
    expect(saved.length).toBe(400)
  })

  it('恢复时丢弃所有 URL 均已过期的条目，只留还能用的', () => {
    const store = installLocalStorage()
    const expired = 'https://thumb.115.com/thumb/EE/FF_200?s=1&t=1500000000'
    const alive = 'https://thumb.115.com/thumb/GG/HH_200?s=1&t=4102444800'
    store.setItem(
      THUMB_MEMO_STORAGE_KEY,
      JSON.stringify([
        ['https://thumb.115.com/thumb/EE/FF', { v100: expired, v200: expired }],
        ['https://thumb.115.com/thumb/GG/HH', { v200: alive }],
      ]),
    )

    restoreThumbMemo()

    expect(getThumbMemo(expired, '200')).toBeNull()
    expect(getThumbMemo(expired, '100')).toBeNull()
    expect(getThumbMemo(alive, '200')).toBe(alive)
  })

  it('storage 里是损坏 JSON 时静默降级为纯内存，不影响升档', () => {
    const store = installLocalStorage()
    store.setItem(THUMB_MEMO_STORAGE_KEY, '{not json')
    expect(() => restoreThumbMemo()).not.toThrow()
    expect(getThumbMemo(FRESH_100, '200')).toBeNull()

    vi.stubGlobal('Image', FakeProbeImage)
    const img = buildGrid({ thumb: FRESH_100 })
    expect(upgradeGridThumb(img)).toBe(true)
    expect(img.getAttribute('src')).toBe(FRESH_100)
    expect(img.getAttribute(UPGRADE_TARGET_ATTR)).toBe(FRESH_200)
  })

  it('storage 读写抛错时纯内存照常工作', () => {
    installLocalStorage(new MemoryStorage(true))

    expect(() => rememberThumbUrl(OLD_200)).not.toThrow()
    expect(getThumbMemo(FRESH_100, '200')).toBe(OLD_200)
    // 落盘失败不能把内存里这批也带走
    expect(() => flushThumbMemo()).not.toThrow()
    expect(getThumbMemo(FRESH_100, '200')).toBe(OLD_200)
    expect(() => resetThumbMemo()).not.toThrow()
  })
})

describe('文件名还原：解除 115 的 6 字文本切片', () => {
  const FULL = '【开档黑情趣】-人妻 193.mp4'

  /** 按真实 DOM 结构搭一张卡片：名字 span 外面有 118px max-width 容器 */
  function buildNamedGrid(options: { title?: string | null } = {}): HTMLElement {
    const title = options.title === null ? '' : ` title="${FULL}"`
    document.body.innerHTML = `
      <div class="file-grid-item"><div class="group">
        <div class="text-center flex flex-col justify-end">
          <div class="mb-1 w-full">
            <div class="flex items-center justify-center" style="max-width:118px; margin:0 auto">
              <span class="inline-block overflow-hidden whitespace-nowrap cursor-pointer"${title}><span>【开档黑情趣</span></span>
            </div>
          </div>
          <div class="text-xs text-gray-400 leading-tight">1.2 GB</div>
        </div>
      </div></div>
    `
    return document.querySelector('.file-grid-item .overflow-hidden.whitespace-nowrap') as HTMLElement
  }

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('切片文本被还原为 title 里的完整名，title 属性保持不变', () => {
    const span = buildNamedGrid()
    expect(restoreGridFileName(span)).toBe(true)
    expect(span.textContent).toBe(FULL)
    expect(span.getAttribute('title')).toBe(FULL)
  })

  it('幂等：已还原时再次调用不写文本，返回 false 且不计数', () => {
    const span = buildNamedGrid()
    expect(restoreGridFileName(span)).toBe(true)
    const textNode = span.querySelector('span')?.firstChild as Text
    const spy = vi.spyOn(textNode, 'nodeValue', 'set')
    expect(restoreGridFileName(span)).toBe(false)
    expect(restoreGridFileNames(document)).toBe(0)
    expect(spy).not.toHaveBeenCalled()
  })

  it('没有 title 属性的 span 不动', () => {
    const span = buildNamedGrid({ title: null })
    expect(restoreGridFileName(span)).toBe(false)
    expect(span.textContent).toBe('【开档黑情趣')
  })

  it('内嵌 span 结构下还原且保留 span 节点（React 引用不被破坏）', () => {
    const span = buildNamedGrid()
    const inner = span.querySelector('span') as HTMLElement
    const innerText = inner.firstChild as Text
    expect(restoreGridFileName(span)).toBe(true)
    expect(span.textContent).toBe(FULL)
    // 内嵌 span 与其文本节点都还在原位（React 下次重渲染仍写到同一节点）
    expect(span.firstElementChild).toBe(inner)
    expect(inner.firstChild).toBe(innerText)
    expect(innerText.nodeValue).toBe(FULL)
  })

  it('无子节点的空 span 退回 textContent 整写', () => {
    document.body.innerHTML = `<div class="file-grid-item"><span class="overflow-hidden whitespace-nowrap" title="${FULL}"></span></div>`
    const span = document.querySelector(GRID_NAME_SELECTOR) as HTMLElement
    expect(restoreGridFileName(span)).toBe(true)
    expect(span.textContent).toBe(FULL)
  })

  it('重切片后（React 重渲染覆盖了文本）可再次还原', () => {
    const span = buildNamedGrid()
    expect(restoreGridFileName(span)).toBe(true)
    // 模拟 React 重渲染往文本节点写回切片
    ;(span.firstElementChild?.firstChild as Text).nodeValue = '【开档黑情趣'
    expect(restoreGridFileNames(document)).toBe(1)
    expect(span.textContent).toBe(FULL)
    expect(restoreGridFileNames(document)).toBe(0)
  })

  it('批量：只统计真实写入的张数，不影响文件大小行', () => {
    document.body.innerHTML = `
      <div class="file-grid-item"><span class="overflow-hidden whitespace-nowrap" title="${FULL}"><span>【开档</span></span></div>
      <div class="file-grid-item"><span class="overflow-hidden whitespace-nowrap" title="${FULL}"><span>【开档</span></span></div>
    `
    expect(restoreGridFileNames(document)).toBe(2)
    expect(restoreGridFileNames(document)).toBe(0)
  })

  it('initModernGridCover 启动时自动还原切片文件名', () => {
    updateModernSettings({ gridCover: true })
    buildNamedGrid()
    const dispose = initModernGridCover(document)
    try {
      const span = document.querySelector(GRID_NAME_SELECTOR) as HTMLElement
      expect(span.textContent).toBe(FULL)
    }
    finally {
      dispose()
    }
  })
})

describe('文件夹横竖版属性写入', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('方向没变就不重复写属性（滚动时会反复扫到同一张卡）', () => {
    const item = document.createElement('div')
    item.className = 'file-grid-item'
    item.innerHTML = `<div class="w-16 h-16"><img src="${THUMB_200}"></div>`
    document.body.appendChild(item)

    const box = item.querySelector('.w-16') as HTMLElement
    const img = item.querySelector('img') as HTMLImageElement
    Object.defineProperty(img, 'complete', { value: true, configurable: true })
    Object.defineProperty(img, 'naturalWidth', { value: 200, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 300, configurable: true })

    const setAttribute = vi.spyOn(box, 'setAttribute')
    syncFolderOrient(img)
    syncFolderOrient(img)
    img.dispatchEvent(new Event('load'))

    expect(setAttribute).toHaveBeenCalledTimes(1)
    expect(box.getAttribute(FOLDER_ORIENT_ATTR)).toBe('portrait')
  })
})

describe('initModernGridCover 生命周期', () => {
  let dispose: (() => void) | null = null

  beforeEach(() => {
    vi.stubGlobal('Image', FakeProbeImage)
    updateModernSettings({ gridCover: true })
    dispose = initModernGridCover(document)
  })

  afterEach(() => {
    dispose?.()
    dispose = null
    vi.unstubAllGlobals()
    updateModernSettings({ gridCover: true })
    document.body.innerHTML = ''
    FakeProbeImage.last = null
  })

  it('注入样式并把首帧 `_100` 升到 `_200`', async () => {
    const img = buildGrid()
    // 首帧之后插入的卡片由 DOM 总线补，这里直接验证注入 + 批量函数
    expect(document.getElementById(MODERN_GRID_COVER_STYLE_ID)).toBeTruthy()
    expect(upgradeGridThumbs(document)).toBe(1)
    await flushMicrotasks()
    expect(img.getAttribute('src')).toBe(THUMB_200)
  })

  it('网格虚拟列表重建卡片后，新卡片的 `_100` 会被自动升档', async () => {
    vi.useFakeTimers()
    try {
      buildGrid()
      const wrap = document.querySelector('.grid-wrap')
      const item = document.createElement('div')
      item.className = 'file-grid-item'
      item.innerHTML = `<img src="${THUMB_100}">`
      wrap?.appendChild(item)

      await vi.advanceTimersByTimeAsync(20)

      const img = item.querySelector('img') as HTMLImageElement
      expect(img.getAttribute('src')).toBe(THUMB_200)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('关闭开关即移除样式并停止升档', async () => {
    expect(document.getElementById(MODERN_GRID_COVER_STYLE_ID)).toBeTruthy()

    // 停用后连带清除升档标记与方向属性
    const marked = document.createElement('img')
    marked.setAttribute('src', THUMB_100)
    document.body.appendChild(marked)
    expect(upgradeGridThumb(marked)).toBe(true)
    expect(marked.hasAttribute(UPGRADE_TARGET_ATTR)).toBe(true)

    updateModernSettings({ gridCover: false })
    expect(document.getElementById(MODERN_GRID_COVER_STYLE_ID)).toBeNull()
    expect(marked.hasAttribute(UPGRADE_TARGET_ATTR)).toBe(false)

    vi.useFakeTimers()
    try {
      const item = document.createElement('div')
      item.className = 'file-grid-item'
      item.innerHTML = `<img src="${THUMB_100}">`
      document.body.appendChild(item)
      await vi.advanceTimersByTimeAsync(20)

      const img = item.querySelector('img') as HTMLImageElement
      expect(img.getAttribute('src')).toBe(THUMB_100)
    }
    finally {
      vi.useRealTimers()
    }

    // 再打开能恢复
    updateModernSettings({ gridCover: true })
    expect(document.getElementById(MODERN_GRID_COVER_STYLE_ID)).toBeTruthy()
  })

  it('清理函数移除样式并取消订阅', async () => {
    dispose?.()
    dispose = null

    expect(document.getElementById(MODERN_GRID_COVER_STYLE_ID)).toBeNull()

    vi.useFakeTimers()
    try {
      const item = document.createElement('div')
      item.className = 'file-grid-item'
      item.innerHTML = `<img src="${THUMB_100}">`
      document.body.appendChild(item)
      await vi.advanceTimersByTimeAsync(20)

      const img = item.querySelector('img') as HTMLImageElement
      expect(img.getAttribute('src')).toBe(THUMB_100)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('重复清理无副作用', () => {
    dispose?.()
    expect(() => dispose?.()).not.toThrow()
    dispose = null
  })

  it('带封面的文件夹按自然宽高比标注竖版/横版，停用时清除属性', () => {
    const item = document.createElement('div')
    item.className = 'file-grid-item'
    item.innerHTML = `<div class="w-16 h-16"><div class="absolute"><div class="bg-white"><img src="${THUMB_200}"></div></div></div>`
    document.body.appendChild(item)

    const box = item.querySelector('.w-16') as HTMLElement
    const img = item.querySelector('img') as HTMLImageElement

    Object.defineProperty(img, 'complete', { value: true, configurable: true })
    Object.defineProperty(img, 'naturalWidth', { value: 200, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 300, configurable: true })

    syncFolderOrient(img)
    expect(box.getAttribute(FOLDER_ORIENT_ATTR)).toBe('portrait')

    // 虚拟列表复用节点换图后重新触发 load，切换为横版
    Object.defineProperty(img, 'naturalWidth', { value: 300, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 200, configurable: true })
    img.dispatchEvent(new Event('load'))
    expect(box.getAttribute(FOLDER_ORIENT_ATTR)).toBe('landscape')

    // 关闭开关后清理方向属性
    updateModernSettings({ gridCover: false })
    expect(box.hasAttribute(FOLDER_ORIENT_ATTR)).toBe(false)
  })
})

describe('网格独立开关：时长/进度角标 与 第二行小标识', () => {
  let dispose: (() => void) | null = null

  afterEach(() => {
    dispose?.()
    dispose = null
    updateModernSettings({ gridCover: true, gridVideoBadge: true, gridBadgeOnSecondLine: true })
    document.body.innerHTML = ''
  })

  it('两个开关各自独立生效，不连带关闭网格封面', () => {
    updateModernSettings({ gridCover: true, gridVideoBadge: true, gridBadgeOnSecondLine: true })
    document.body.innerHTML = `
      <div class="file-grid-item" data-file-id="v1">
        <div class="group">
          <div class="flex justify-center relative"><img src="/icons/types/mp4.svg"></div>
          <div class="text-center">
            <div><div><span class="overflow-hidden whitespace-nowrap" title="a.mp4"><span>a.mp4</span></span></div></div>
            <div class="text-xs"><div>23.85MB</div><div class="flex">观看至70%</div></div>
          </div>
        </div>
      </div>`
    dispose = initModernGridCover(document)

    expect(document.getElementById(MODERN_GRID_COVER_STYLE_ID)).toBeTruthy()
    expect(document.documentElement.hasAttribute(GRID_BADGE_ROW_ATTR)).toBe(true)
    expect(document.querySelector(`[${GRID_PROGRESS_ATTR}]`)?.textContent).toBe('观看至70%')

    // 只关角标：进度标被移除，但封面样式与第二行布局仍在
    updateModernSettings({ gridVideoBadge: false })
    expect(document.querySelector(`[${GRID_PROGRESS_ATTR}]`)).toBeNull()
    expect(document.getElementById(MODERN_GRID_COVER_STYLE_ID)).toBeTruthy()
    expect(document.documentElement.hasAttribute(GRID_BADGE_ROW_ATTR)).toBe(true)

    // 只关第二行布局：根属性移除，封面样式仍在；再开角标恢复渲染
    updateModernSettings({ gridBadgeOnSecondLine: false, gridVideoBadge: true })
    expect(document.documentElement.hasAttribute(GRID_BADGE_ROW_ATTR)).toBe(false)
    expect(document.querySelector(`[${GRID_PROGRESS_ATTR}]`)?.textContent).toBe('观看至70%')
    expect(document.getElementById(MODERN_GRID_COVER_STYLE_ID)).toBeTruthy()

    // 关掉总开关：全部撤掉
    updateModernSettings({ gridCover: false })
    expect(document.getElementById(MODERN_GRID_COVER_STYLE_ID)).toBeNull()
    expect(document.documentElement.hasAttribute(GRID_BADGE_ROW_ATTR)).toBe(false)
    expect(document.querySelector(`[${GRID_PROGRESS_ATTR}]`)).toBeNull()
  })
})