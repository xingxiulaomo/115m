// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IgnitePlayerOptions } from '../../../player'
import {
  MODERN_PLAYER_OVERLAY_ID,
  ensureModernPlayerOverlay,
  mountModernPlayer,
} from './host'
import type { ModernPlayerRoute } from './route'

const route: ModernPlayerRoute = {
  pickCode: 'pc1',
  name: '演示视频.mp4',
  fileId: 'f1',
}

function mount(ignite: (options: IgnitePlayerOptions) => Promise<(() => void) | void>, extra = {}) {
  return mountModernPlayer({
    doc: document,
    route,
    ignite,
    ...extra,
  })
}

describe('新版播放器宿主', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    window.history.replaceState(null, '', '/players/video/pc1?name=%E6%BC%94%E7%A4%BA%E8%A7%86%E9%A2%91.mp4&fid=f1')
  })

  it('覆盖层挂在 body 下且幂等', () => {
    const first = ensureModernPlayerOverlay(document)
    const second = ensureModernPlayerOverlay(document)
    expect(first).toBe(second)
    expect(document.body.querySelectorAll(`#${MODERN_PLAYER_OVERLAY_ID}`).length).toBe(1)
    expect(first.style.position).toBe('fixed')
    // 不写 width/height：100% 会按「视口减滚动条」算，和 100vw 差出白边
    expect(first.style.width).toBe('')
    expect(first.style.height).toBe('')
  })

  it('覆盖层按视口像素铺满，不依赖百分比', () => {
    const ignite = vi.fn(async (_options: IgnitePlayerOptions) => {})
    const handle = mount(ignite)
    const overlay = document.getElementById(MODERN_PLAYER_OVERLAY_ID) as HTMLElement

    expect(overlay.style.width).toBe(`${window.innerWidth}px`)
    expect(overlay.style.height).toBe(`${window.innerHeight}px`)

    handle.destroy()
  })

  it('接管期间锁住页面滚动，销毁后还原', () => {
    document.documentElement.style.overflow = 'auto'
    document.body.style.overflow = 'auto'

    const ignite = vi.fn(async (_options: IgnitePlayerOptions) => {})
    const handle = mount(ignite)

    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(document.body.style.overflow).toBe('hidden')

    handle.destroy()
    expect(document.documentElement.style.overflow).toBe('auto')
    expect(document.body.style.overflow).toBe('auto')
  })

  it('把路由参数与覆盖层交给底座，默认整页行为不变', async () => {
    const ignite = vi.fn(async (_options: IgnitePlayerOptions) => {})
    const handle = mount(ignite)

    expect(ignite).toHaveBeenCalledTimes(1)
    const options = ignite.mock.calls[0][0]
    expect(options.pickCode).toBe('pc1')
    expect(options.title).toBe('演示视频.mp4')
    expect(options.container?.id).toBe(MODERN_PLAYER_OVERLAY_ID)
    // 不传 cid / fileSize / favorite：交给接口反查，保持旧版默认值
    expect(options.cid).toBeUndefined()
    expect(options.fileSize).toBeUndefined()

    handle.destroy()
    expect(document.getElementById(MODERN_PLAYER_OVERLAY_ID)).toBeNull()
  })

  it('切集写 URL 时通知外壳，避免被当成外部导航', () => {
    const ignite = vi.fn(async (_options: IgnitePlayerOptions) => {})
    const onSelfNavigate = vi.fn()
    const handle = mount(ignite, { onSelfNavigate })
    const options = ignite.mock.calls[0][0]

    const url = options.buildUrl?.('pc2', { title: '下一集.mp4', fileId: 'f2' })
    expect(onSelfNavigate).toHaveBeenCalledWith('pc2')
    expect(url).toBe('/players/video/pc2?name=%E4%B8%8B%E4%B8%80%E9%9B%86.mp4&fid=f2')

    handle.destroy()
  })

  it('关闭时通知宿主，覆盖层保持遮挡并在延迟后销毁', async () => {
    vi.useFakeTimers()
    const ignite = vi.fn(async (_options: IgnitePlayerOptions) => {})
    const onExit = vi.fn()
    const handle = mount(ignite, { onExit })
    const options = ignite.mock.calls[0][0]

    options.onExit?.('cid1')
    expect(onExit).toHaveBeenCalledWith('cid1')
    // 覆盖层依然存在，遮挡原生播放器防止画面闪现
    expect(document.getElementById(MODERN_PLAYER_OVERLAY_ID)).not.toBeNull()

    // 延迟 800ms 后销毁
    vi.advanceTimersByTime(800)
    expect(document.getElementById(MODERN_PLAYER_OVERLAY_ID)).toBeNull()

    handle.destroy()
    vi.useRealTimers()
  })

  it('点火失败时移除覆盖层，把页面还给官方播放器', async () => {
    const ignite = vi.fn(async (options: IgnitePlayerOptions) => {
      options.onError?.(new Error('no source'))
    })
    mount(ignite)
    await Promise.resolve()
    expect(document.getElementById(MODERN_PLAYER_OVERLAY_ID)).toBeNull()
  })

  it('向底座注入新版面包屑目录链接', () => {
    const ignite = vi.fn(async (_options: IgnitePlayerOptions) => {})
    const handle = mount(ignite)
    const options = ignite.mock.calls[0][0]

    expect(options.buildListUrl?.('12345')).toBe('/storage/allfiles?cid=12345')
    handle.destroy()
  })

  it('销毁宿主时会联动销毁底层播放器实例（含点火前提前销毁）', async () => {
    const dispose = vi.fn()
    const ignite = vi.fn(async () => dispose)
    const handle = mount(ignite)
    await Promise.resolve()

    handle.destroy()
    expect(dispose).toHaveBeenCalledTimes(1)

    // 场景 2：ignite 尚未 resolve 就触发 destroy，完成后立即补执行 dispose
    const lateDispose = vi.fn()
    let resolveIgnite!: (fn: () => void) => void
    const pendingIgnite = vi.fn(() => new Promise<() => void>((resolve) => {
      resolveIgnite = resolve
    }))
    const handle2 = mount(pendingIgnite)
    handle2.destroy()
    resolveIgnite(lateDispose)
    await Promise.resolve()
    await Promise.resolve()

    expect(lateDispose).toHaveBeenCalledTimes(1)
  })
})
