// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GRID_OPEN_DEDUPE_MS, GRID_OPEN_SYNTHETIC_FLAG, initModernGridOpen } from './index'
import { resetModernSettings, updateModernSettings } from '../settings'

/**
 * 造一张真实结构的网格卡片：
 *   .file-grid-item[data-file-id] > .group > 勾选框遮罩 / 拖拽手柄 / 封面 / 悬停操作栏 / 星标
 */
function mountCard(fileId = 'f1'): { item: HTMLElement, group: HTMLElement } {
  document.body.innerHTML = `
    <div class="file-grid">
      <div class="file-grid-item" data-file-id="${fileId}">
        <div class="group">
          <div class="absolute z-20"><input type="checkbox"></div>
          <div class="drag-handle"><span class="handle">拖</span></div>
          <div class="flex justify-center">
            <div class="thumb"><img alt="封面"></div>
            <div style="background:url(icon_star_type.svg)"><svg></svg></div>
          </div>
          <div class="text-center">
            <div><div style="max-width: 118px">
              <span class="note" title="查看备注" style="width:12px;height:12px;background-image:url(icon_remarks.svg)"></span>
              <span class="name overflow-hidden whitespace-nowrap" title="文件"><span>文件</span></span>
            </div></div>
            <div class="text-xs">12-01</div>
          </div>
          <div class="group-hover:flex hidden"><button data-menu-action="download">下载</button></div>
        </div>
      </div>
    </div>`
  const item = document.querySelector('.file-grid-item') as HTMLElement
  const group = item.querySelector('.group') as HTMLElement
  return { item, group }
}

/** 记录 .group 上收到的 dblclick（代理是否真的打出去了） */
function watchDblclick(group: HTMLElement) {
  const spy = vi.fn()
  group.addEventListener('dblclick', spy)
  return spy
}

function click(el: Element, init: MouseEventInit = {}): boolean {
  return el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }))
}

/** 浏览器原生派发的 dblclick（真实双击的第三下事件） */
function dblclick(el: Element, init: MouseEventInit = {}): boolean {
  return el.dispatchEvent(new MouseEvent('dblclick', {
    bubbles: true,
    cancelable: true,
    detail: 2,
    ...init,
  }))
}

/** 我们自己代理出去的那种 dblclick：带合成标记，监听器必须放行 */
function syntheticDblclick(): MouseEvent {
  const event = new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 })
  ;(event as MouseEvent & Record<string, unknown>)[GRID_OPEN_SYNTHETIC_FLAG] = true
  return event
}

/**
 * 收集「非合成」的 dblclick（= 浏览器原生派发的那次）
 *
 * 代理出去的 dblclick 也会冒泡到祖先，所以探针必须按标记过滤，
 * 不然分不清「原生双击穿透了」还是「我们自己打的那一次」。
 */
function watchNativeDblclick(el: Element): MouseEvent[] {
  const seen: MouseEvent[] = []
  el.addEventListener('dblclick', (event) => {
    if ((event as MouseEvent & Record<string, unknown>)[GRID_OPEN_SYNTHETIC_FLAG] !== true) {
      seen.push(event as MouseEvent)
    }
  })
  return seen
}

describe('modern grid-open：单击卡片直接打开', () => {
  let dispose: (() => void) | null = null
  let store: Record<string, string> = {}

  beforeEach(() => {
    document.body.innerHTML = ''
    // 新版设置的读写落在 localStorage：jsdom 环境里显式给一份内存实现，
    // 否则 updateModernSettings 写不进去，getModernSettings 永远回默认值（= 开）
    store = {}
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, val: string) => { store[key] = val },
      removeItem: (key: string) => { delete store[key] },
      clear: () => { store = {} },
    })
    resetModernSettings()
  })

  afterEach(() => {
    dispose?.()
    dispose = null
    resetModernSettings()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('单击卡片正文：拦掉选中（preventDefault + 不冒泡）并代理一次 dblclick', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)
    const bubbled = vi.fn()
    item.parentElement?.addEventListener('click', bubbled)

    dispose = initModernGridOpen(document)

    const canceled = click(item.querySelector('.thumb') as HTMLElement)

    expect(canceled).toBe(false) // preventDefault 生效 → 115 不会选中
    expect(bubbled).not.toHaveBeenCalled() // stopPropagation 生效 → 冒泡阶段的 onClick 收不到
    expect(dblclick).toHaveBeenCalledTimes(1)
  })

  it('点文件名（含内层文本 span）：同样代理打开', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)
    dispose = initModernGridOpen(document)

    const inner = item.querySelector('.name > span') as HTMLElement
    expect(click(inner)).toBe(false)
    expect(dblclick).toHaveBeenCalledTimes(1)
  })

  it('点备注图标：原样放行给 115，不代理打开', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)
    const bubbled = vi.fn()
    item.parentElement?.addEventListener('click', bubbled)
    dispose = initModernGridOpen(document)

    const note = item.querySelector('.note') as HTMLElement
    expect(click(note)).toBe(true)
    expect(bubbled).toHaveBeenCalledTimes(1)
    expect(dblclick).not.toHaveBeenCalled()
  })

  it('日期 / 文字区 / 卡片留白等非热区：原样放行，不代理打开', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)
    dispose = initModernGridOpen(document)

    expect(click(item.querySelector('.text-xs') as HTMLElement)).toBe(true)
    expect(click(item.querySelector('.text-center') as HTMLElement)).toBe(true)
    expect(click(item.querySelector('.group') as HTMLElement)).toBe(true)
    expect(dblclick).not.toHaveBeenCalled()
  })

  it('勾选框 / input / 拖拽手柄 / 悬停操作栏 / 星标：一律放行，不代理', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)
    dispose = initModernGridOpen(document)

    const targets = [
      '.absolute.z-20',
      '.absolute.z-20 input',
      '.drag-handle',
      '.group-hover\\:flex',
      '[style*="icon_star_type"] svg',
    ]
    for (const selector of targets) {
      const el = item.querySelector(selector) as Element | null
      expect(el, selector).toBeTruthy()
      expect(click(el as Element), selector).toBe(true) // 未拦截
    }
    expect(dblclick).not.toHaveBeenCalled()
  })

  it('带 Ctrl / Shift 的点击保留原生多选，不打开', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)
    dispose = initModernGridOpen(document)

    const thumb = item.querySelector('.thumb') as HTMLElement
    expect(click(thumb, { ctrlKey: true })).toBe(true)
    expect(click(thumb, { shiftKey: true })).toBe(true)
    expect(click(thumb, { button: 1 })).toBe(true)
    expect(dblclick).not.toHaveBeenCalled()
  })

  it('已有勾选项（多选进行中）：整卡放行，点哪选哪', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)
    dispose = initModernGridOpen(document)

    ;(item.querySelector('input[type="checkbox"]') as HTMLInputElement).checked = true

    expect(click(item.querySelector('.thumb') as HTMLElement)).toBe(true)
    expect(dblclick).not.toHaveBeenCalled()
  })

  it('同一张卡 600ms 内连点两次：只打开一次，第二次仍被拦截', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)
    dispose = initModernGridOpen(document)

    const thumb = item.querySelector('.thumb') as HTMLElement

    expect(click(thumb)).toBe(false)
    expect(click(thumb)).toBe(false) // 仍然不能漏回「选中」
    expect(dblclick).toHaveBeenCalledTimes(1)
  })

  it('不同卡片各自打开（去重按 data-file-id 区分）', () => {
    document.body.innerHTML = `
      <div class="file-grid">
        <div class="file-grid-item" data-file-id="a"><div class="group"><div class="flex justify-center"><div class="thumb"></div></div></div></div>
        <div class="file-grid-item" data-file-id="b"><div class="group"><div class="flex justify-center"><div class="thumb"></div></div></div></div>
      </div>`
    const spies = Array.from(document.querySelectorAll('.group'))
      .map(group => watchDblclick(group as HTMLElement))
    dispose = initModernGridOpen(document)

    const thumbs = document.querySelectorAll('.thumb')
    click(thumbs[0])
    click(thumbs[1])

    expect(spies[0]).toHaveBeenCalledTimes(1)
    expect(spies[1]).toHaveBeenCalledTimes(1)
  })

  it('开关关闭：一个监听都不注册', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)

    updateModernSettings({ gridClickOpen: false })
    dispose = initModernGridOpen(document)

    expect(click(item.querySelector('.thumb') as HTMLElement)).toBe(true)
    expect(dblclick).not.toHaveBeenCalled()
  })

  it('清理后不再响应点击', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)

    dispose = initModernGridOpen(document)
    dispose()
    dispose = null

    expect(click(item.querySelector('.thumb') as HTMLElement)).toBe(true)
    expect(dblclick).not.toHaveBeenCalled()
  })

  it('重复 init 不叠加监听（只打开一次）', () => {
    const { item, group } = mountCard()
    const dblclick = watchDblclick(group)

    initModernGridOpen(document)
    dispose = initModernGridOpen(document)

    click(item.querySelector('.thumb') as HTMLElement)
    expect(dblclick).toHaveBeenCalledTimes(1)
  })

  it('不对卡片外的点击做任何事', () => {
    const { group } = mountCard()
    const dblclick = watchDblclick(group)
    dispose = initModernGridOpen(document)

    const outside = document.createElement('div')
    document.body.appendChild(outside)

    expect(click(outside)).toBe(true)
    expect(dblclick).not.toHaveBeenCalled()
  })

  it('真实双击（click → click → 原生 dblclick）：只打开一次，原生 dblclick 被掐掉', () => {
    const { item, group } = mountCard()
    const opened = watchDblclick(group)
    // 祖先上的冒泡监听：模拟 115 React onDoubleClick 挂在根容器上的情形
    const reached = watchNativeDblclick(item.parentElement as HTMLElement)
    dispose = initModernGridOpen(document)

    const thumb = item.querySelector('.thumb') as HTMLElement
    expect(click(thumb)).toBe(false)
    expect(click(thumb)).toBe(false)
    // 真实浏览器会在第二次 click 之后补一次原生 dblclick
    expect(dblclick(thumb)).toBe(false)

    // 代理那次打得出去（合成标记生效），原生那次被拦 → 总共只打开一次
    expect(opened).toHaveBeenCalledTimes(1)
    expect(reached).toHaveLength(0)
  })

  it('我们自己代理的 dblclick（带标记）不被拦截', () => {
    const { item, group } = mountCard()
    dispose = initModernGridOpen(document)

    // 先点一次，把 lastOpenKey / lastOpenAt 顶到「正在窗口中」
    click(item.querySelector('.thumb') as HTMLElement)

    // 探针放在这次点击之后：只数下面手动派发的那个合成 dblclick
    const reached = watchDblclick(item.parentElement as HTMLElement)

    const synthetic = syntheticDblclick()
    expect(group.dispatchEvent(synthetic)).toBe(true)
    expect(synthetic.defaultPrevented).toBe(false)
    expect(reached).toHaveBeenCalledTimes(1)
  })

  it('无关卡片的 dblclick 放行', () => {
    document.body.innerHTML = `
      <div class="file-grid">
        <div class="file-grid-item" data-file-id="a"><div class="group"><div class="flex justify-center"><div class="thumb"></div></div></div></div>
        <div class="file-grid-item" data-file-id="b"><div class="group"><div class="flex justify-center"><div class="thumb"></div></div></div></div>
      </div>`
    const reached = watchNativeDblclick(document.querySelector('.file-grid') as HTMLElement)
    dispose = initModernGridOpen(document)

    const thumbs = document.querySelectorAll('.thumb')
    click(thumbs[0]) // 去重窗口落在 a 上
    expect(dblclick(thumbs[1])).toBe(true) // b 的双击照常放行
    expect(reached).toHaveLength(1)
  })

  it('超出去重窗口后，原生 dblclick 放行', () => {
    const { item } = mountCard()
    let clock = Date.now()
    const now = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const reached = watchNativeDblclick(item.parentElement as HTMLElement)

    try {
      dispose = initModernGridOpen(document)
      const thumb = item.querySelector('.thumb') as HTMLElement
      click(thumb)

      clock += GRID_OPEN_DEDUPE_MS + 1
      expect(dblclick(thumb)).toBe(true)
      expect(reached).toHaveLength(1)
    } finally {
      now.mockRestore()
    }
  })

  it('stop() 后 dblclick 监听一并移除', () => {
    const { item } = mountCard()
    const remove = vi.spyOn(document, 'removeEventListener')
    const reached = watchNativeDblclick(item.parentElement as HTMLElement)

    try {
      dispose = initModernGridOpen(document)
      const thumb = item.querySelector('.thumb') as HTMLElement
      click(thumb)

      dispose()
      dispose = null

      // 结构性断言：dblclick 的捕获监听确实被摘掉（不只是窗口状态被重置）
      expect(remove).toHaveBeenCalledWith('dblclick', expect.any(Function), true)
      // 行为断言：再派发不会被拦
      expect(dblclick(thumb)).toBe(true)
      expect(reached).toHaveLength(1)
    } finally {
      remove.mockRestore()
    }
  })
})