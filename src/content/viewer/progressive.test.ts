// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createImageViewer } from './index'
import type { ViewerItem } from './types'

const BASE = 'https://thumb.115.com/thumb/AA/BB_'

function makeItem(index: number): ViewerItem {
  const stem = `${BASE}0${index}`
  return {
    id: String(index),
    title: `图${index}.jpg`,
    thumbUrl: `${stem}_100?s=1&t=2`,
    originalUrl: `${stem}_0?s=1&t=2`,
    fileId: String(index),
  }
}

function layers(): HTMLImageElement[] {
  return [...document.querySelectorAll<HTMLImageElement>('.m115-viewer-layer')]
}

/** 等一轮微任务：预载完成后才把 src 换到元素上 */
async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  document.body.innerHTML = ''
  vi.useFakeTimers()

  /**
   * jsdom 不会真的加载图片，`new Image()` 永远不会触发 onload。
   * 这里模拟"预载成功"：设置 src 后立刻回调 onload，
   * 让 stage 走完「先预载、成功再换 src」的真实时序。
   */
  class AutoLoadImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    private _src = ''
    set src(value: string) {
      this._src = value
      queueMicrotask(() => this.onload?.())
    }

    get src(): string {
      return this._src
    }
  }
  vi.stubGlobal('Image', AutoLoadImage)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('progressive 加载管线', () => {
  it('打开即用 _100 铺底、并行拉 _800，先不碰 1.6MB 原图', async () => {
    const viewer = createImageViewer(document, vi.fn() as never, { loading: 'progressive' })
    const items = [makeItem(1), makeItem(2)]
    viewer.open(items, 0)
    await flush()

    const [base, mid, hi] = layers()
    expect(base.getAttribute('src')).toContain('_100')
    expect(mid.getAttribute('src')).toContain('_800')
    expect(hi.hasAttribute('src')).toBe(false)
  })

  it('停留 800ms 后补原图', async () => {
    const viewer = createImageViewer(document, vi.fn() as never, { loading: 'progressive' })
    viewer.open([makeItem(1)], 0)
    await flush()

    const [, , hi] = layers()
    expect(hi.hasAttribute('src')).toBe(false)
    vi.advanceTimersByTime(800)
    await flush()
    expect(hi.getAttribute('src')).toContain('_0?s=1&t=2')
  })

  it('立刻放大时不等停留，马上补原图', async () => {
    const viewer = createImageViewer(document, vi.fn() as never, { loading: 'progressive' })
    viewer.open([makeItem(1)], 0)
    await flush()

    const [base, , hi] = layers()
    base.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await flush()
    expect(hi.getAttribute('src')).toContain('_0')
  })

  it('切图后中图换成新图、原图重新排队', async () => {
    const viewer = createImageViewer(document, vi.fn() as never, { loading: 'progressive' })
    viewer.open([makeItem(1), makeItem(2)], 0)
    await flush()
    vi.advanceTimersByTime(800)
    await flush()

    const [base, mid, hi] = layers()
    expect(hi.getAttribute('src')).toContain('_0')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flush()

    expect(base.getAttribute('src')).toContain('02_100')
    expect(mid.getAttribute('src')).toContain('02_800')
    expect(hi.hasAttribute('src')).toBe(false)

    vi.advanceTimersByTime(800)
    await flush()
    expect(hi.getAttribute('src')).toContain('02_0')
  })

  it('关闭后三层全部清空，不留旧图', async () => {
    const viewer = createImageViewer(document, vi.fn() as never, { loading: 'progressive' })
    viewer.open([makeItem(1)], 0)
    await flush()
    vi.advanceTimersByTime(800)
    await flush()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

    for (const el of layers()) {
      expect(el.hasAttribute('src')).toBe(false)
    }
  })

  it('direct 模式（旧版）仍然直接加载原图', () => {
    const viewer = createImageViewer(document, vi.fn() as never)
    viewer.open([makeItem(1)], 0)

    const imageEl = document.querySelector<HTMLImageElement>('.m115-viewer-image')
    expect(imageEl?.getAttribute('src')).toContain('_0?s=1&t=2')
    expect(document.querySelectorAll('.m115-viewer-layer').length).toBe(0)
  })

  it('快翻切图时立即中止旧在途 probe，且缩放仅变换单一 canvas 合成层', async () => {
    const createdProbes: Array<{ src: string, onload: (() => void) | null }> = []
    class ManualProbeImage {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      complete = false
      naturalWidth = 0
      private _src = ''
      constructor() {
        createdProbes.push(this)
      }

      set src(value: string) {
        this._src = value
      }

      get src(): string {
        return this._src
      }
    }
    vi.stubGlobal('Image', ManualProbeImage)

    const viewer = createImageViewer(document, vi.fn() as never, { loading: 'progressive' })
    viewer.open([makeItem(1), makeItem(2)], 0)
    const firstBatch = [...createdProbes]
    expect(firstBatch.length).toBe(2) // base(_100) + mid(_800)

    // 第 1 张尚未加载完就立即翻到第 2 张 → 第 1 张在途 probe 必须被中止（src 置空）
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(firstBatch.every(p => p.src === '')).toBe(true)

    // 渐进模式双击放大仅对单一 .m115-viewer-canvas 应用 transform，3 个 <img> 不各自写 transform
    const canvas = document.querySelector<HTMLElement>('.m115-viewer-canvas')!
    const [base, mid, hi] = layers()
    base.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    expect(canvas.style.transform).toContain('scale(2)')
    expect(base.style.transform).toBe('')
    expect(mid.style.transform).toBe('')
    expect(hi.style.transform).toBe('')

    viewer.destroy?.()
  })

  it('同目录关闭重开时胶卷条复用既有 DOM 节点，且事件委托点击切图生效', async () => {
    const viewer = createImageViewer(document, vi.fn() as never, { loading: 'progressive' })
    const items = [makeItem(1), makeItem(2), makeItem(3)]
    viewer.open(items, 0)
    await flush()

    const firstThumbs = [...document.querySelectorAll<HTMLButtonElement>('.m115-viewer-thumb')]
    expect(firstThumbs).toHaveLength(3)

    // 关闭后再以同批列表（即使新数组实例）重开第 2 张 → 复用原按钮节点
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    viewer.open([...items], 1)
    await flush()

    const secondThumbs = [...document.querySelectorAll<HTMLButtonElement>('.m115-viewer-thumb')]
    expect(secondThumbs[0]).toBe(firstThumbs[0])
    expect(secondThumbs[1].classList.contains('is-active')).toBe(true)

    // 点击第 3 张缩略图（单容器事件委托）正常切换
    secondThumbs[2].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(secondThumbs[2].classList.contains('is-active')).toBe(true)
    expect(document.querySelector('.m115-viewer-title')?.textContent).toContain('图3.jpg')

    viewer.destroy?.()
  })
})
