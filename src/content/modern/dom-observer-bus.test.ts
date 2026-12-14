// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MODERN_MENU_GROUP_SELECTOR,
  getModernDomSubscriberCount,
  subscribeModernDom,
} from './dom-observer-bus'

describe('modern dom-observer-bus 共享合批总线', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('多个模块订阅只创建 1 个 MutationObserver，同帧共享单次菜单扫描，退订归零自动断开', async () => {
    let observerCreated = 0
    let observerDisconnected = 0
    const RealMO = globalThis.MutationObserver
    class CountingMO extends RealMO {
      constructor(cb: MutationCallback) {
        super(cb)
        observerCreated += 1
      }

      override disconnect(): void {
        observerDisconnected += 1
        super.disconnect()
      }
    }
    vi.stubGlobal('MutationObserver', CountingMO)

    try {
      document.body.innerHTML = `
        <div class="file-list-item">
          <div class="hidden group-hover:flex">
            <div class="flex items-center bg-white"><button>下载</button></div>
          </div>
        </div>
      `
      const qsaSpy = vi.spyOn(document, 'querySelectorAll')
      const receivedCounts: number[] = []

      const s1 = subscribeModernDom(document, ctx => receivedCounts.push(ctx.getMenuGroups().length))
      const s2 = subscribeModernDom(document, ctx => receivedCounts.push(ctx.getMenuGroups().length))
      const s3 = subscribeModernDom(document, ctx => receivedCounts.push(ctx.getMenuGroups().length))
      const s4 = subscribeModernDom(document, ctx => receivedCounts.push(ctx.getMenuGroups().length))

      expect(observerCreated).toBe(1)
      expect(getModernDomSubscriberCount(document)).toBe(4)

      // 触发 DOM 变更 → 1 帧合批唤醒全部 4 个订阅者，但 MENU_GROUP_SELECTOR 全页只扫 1 次
      document.body.appendChild(document.createElement('div'))
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(20)

      expect(receivedCounts).toEqual([1, 1, 1, 1])
      const menuScans = qsaSpy.mock.calls.filter(args => args[0] === MODERN_MENU_GROUP_SELECTOR)
      expect(menuScans).toHaveLength(1)

      // 单独 schedule() 只触发对应订阅者，不波及其他人
      receivedCounts.length = 0
      s2.schedule()
      await vi.advanceTimersByTimeAsync(20)
      expect(receivedCounts).toEqual([1])

      // 全部退订后自动断开唯一观察者
      s1.unsubscribe()
      s2.unsubscribe()
      s3.unsubscribe()
      expect(observerDisconnected).toBe(0)
      s4.unsubscribe()
      expect(observerDisconnected).toBe(1)
      expect(getModernDomSubscriberCount(document)).toBe(0)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })
})
