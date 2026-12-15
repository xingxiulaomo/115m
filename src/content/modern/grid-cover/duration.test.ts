// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  decorateGridDuration,
  decorateGridDurations,
  formatGridDuration,
  GRID_DURATION_ATTR,
  GRID_DURATION_CLASS,
  initGridDurations,
} from './duration'
import type { FidItemMeta, FidMapLoader } from '../list-fid-map'

function mountCard(fileId = 'v1'): HTMLElement {
  document.body.innerHTML = `
    <div class="file-grid-item" data-file-id="${fileId}">
      <div class="group">
        <div class="flex justify-center relative">
          <img src="/icons/types/mp4.svg" alt="mp4">
        </div>
        <div class="text-center"></div>
      </div>
    </div>`
  return document.querySelector('.file-grid-item') as HTMLElement
}

function makeMeta(entries: Array<[string, number]>): Map<string, FidItemMeta> {
  return new Map(entries.map(([fid, duration]) => [fid, { duration }]))
}

function makeLoader(
  result: { meta: Map<string, FidItemMeta> | null, retryIn?: number },
  peekMeta: Map<string, FidItemMeta> | null = null,
): FidMapLoader & { peekMeta: ReturnType<typeof vi.fn> } {
  return Object.assign(
    vi.fn(async () => ({
      map: new Map<string, string>(),
      meta: result.meta ?? undefined,
      retryIn: result.retryIn ?? 0,
    })),
    {
      peek: vi.fn(() => null),
      peekMeta: vi.fn(() => peekMeta),
    },
  ) as unknown as FidMapLoader & { peekMeta: ReturnType<typeof vi.fn> }
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
  window.history.replaceState({}, '', '/')
})

describe('formatGridDuration', () => {
  it('按 115 原生样式补零：不足 1 小时 mm:ss，超过 1 小时 h:mm:ss', () => {
    expect(formatGridDuration(504)).toBe('08:24')
    expect(formatGridDuration(59)).toBe('00:59')
    expect(formatGridDuration(3661)).toBe('1:01:01')
    expect(formatGridDuration(3600)).toBe('1:00:00')
  })

  it('0 / 负数 / 非数字返回空串', () => {
    expect(formatGridDuration(0)).toBe('')
    expect(formatGridDuration(-5)).toBe('')
    expect(formatGridDuration(Number.NaN)).toBe('')
    expect(formatGridDuration(Number.POSITIVE_INFINITY)).toBe('')
  })
})

describe('decorateGridDuration', () => {
  it('在封面容器末尾追加右下角时长角标，重复调用幂等', () => {
    const card = mountCard('v1')
    const meta = makeMeta([['v1', 504]])

    expect(decorateGridDuration(card, meta)).toBe(true)
    const badge = card.querySelector(`.${GRID_DURATION_CLASS}`) as HTMLElement
    expect(badge).toBeTruthy()
    expect(badge.textContent).toBe('08:24')
    expect(badge.getAttribute(GRID_DURATION_ATTR)).toBe('1')
    expect(badge.parentElement?.classList.contains('justify-center')).toBe(true)

    expect(decorateGridDuration(card, meta)).toBe(false)
    expect(card.querySelectorAll(`[${GRID_DURATION_ATTR}]`)).toHaveLength(1)
  })

  it('虚拟列表复用换文件：同一节点只更新时长，不叠加角标', () => {
    const card = mountCard('v1')
    decorateGridDuration(card, makeMeta([['v1', 504]]))
    card.setAttribute('data-file-id', 'v2')

    decorateGridDuration(card, makeMeta([['v2', 65]]))
    expect(card.querySelectorAll(`[${GRID_DURATION_ATTR}]`)).toHaveLength(1)
    expect(card.querySelector(`[${GRID_DURATION_ATTR}]`)?.textContent).toBe('01:05')
  })

  it('卡片复用成非视频 / 无时长 / 无封面：摘掉旧角标', () => {
    const card = mountCard('v1')
    decorateGridDuration(card, makeMeta([['v1', 504]]))
    expect(card.querySelector(`[${GRID_DURATION_ATTR}]`)).toBeTruthy()

    // 复用到非视频（元数据里没有这个 fid）
    card.setAttribute('data-file-id', 'f1')
    expect(decorateGridDuration(card, makeMeta([['v1', 504]]))).toBe(true)
    expect(card.querySelector(`[${GRID_DURATION_ATTR}]`)).toBeNull()
  })

  it('批量扫描只处理有封面且带时长的卡片', () => {
    document.body.innerHTML = `
      <div class="file-grid-item" data-file-id="v1"><div class="group"><div class="flex justify-center"></div></div></div>
      <div class="file-grid-item" data-file-id="f1"><div class="group"><div class="flex justify-center"></div></div></div>`
    const changed = decorateGridDurations(document, makeMeta([['v1', 100]]))
    expect(changed).toBe(1)
    expect(document.querySelectorAll(`[${GRID_DURATION_ATTR}]`)).toHaveLength(1)
  })
})

describe('initGridDurations', () => {
  it('拉取当前目录元数据后给卡片补角标，清理时移除角标与观察者', async () => {
    window.history.replaceState({}, '', '/storage/allfiles?cid=C1&mode=wangpan')
    mountCard('v1')
    const loader = makeLoader({ meta: makeMeta([['v1', 504]]) })

    vi.useFakeTimers()
    try {
      const off = initGridDurations(document, loader)
      await vi.advanceTimersByTimeAsync(30)

      expect(loader).toHaveBeenCalledWith('C1')
      expect(document.querySelector(`[${GRID_DURATION_ATTR}]`)?.textContent).toBe('08:24')

      // 角标插入本身触发了一次 DOM flush，但命中本地 cid 元数据，不重复请求
      await vi.advanceTimersByTimeAsync(30)
      expect(loader).toHaveBeenCalledTimes(1)

      off()
      expect(document.querySelector(`[${GRID_DURATION_ATTR}]`)).toBeNull()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('命中 peekMeta 缓存时同步上屏，不触发异步请求', async () => {
    window.history.replaceState({}, '', '/storage/allfiles?cid=C2&mode=wangpan')
    mountCard('v1')
    const meta = makeMeta([['v1', 3661]])
    const loader = makeLoader({ meta }, meta)

    vi.useFakeTimers()
    try {
      const off = initGridDurations(document, loader)
      await vi.advanceTimersByTimeAsync(30)

      expect(document.querySelector(`[${GRID_DURATION_ATTR}]`)?.textContent).toBe('1:01:01')
      expect(loader).not.toHaveBeenCalled()
      off()
    }
    finally {
      vi.useRealTimers()
    }
  })
})
