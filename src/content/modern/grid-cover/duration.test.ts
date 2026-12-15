// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  decorateGridDuration,
  decorateGridDurations,
  formatGridDuration,
  GRID_BADGES_CLASS,
  GRID_DURATION_ATTR,
  GRID_DURATION_CLASS,
  GRID_PROGRESS_ATTR,
  GRID_PROGRESS_CLASS,
  initGridDurations,
  parseGridWatchProgress,
} from './duration'
import type { FidItemMeta, FidMapLoader } from '../list-fid-map'
import { resetDurationCache, rememberDurationMeta } from './duration-cache'

function mountCard(fileId = 'v1', row2Html = '<div class="row2">21:04</div>'): HTMLElement {
  document.body.innerHTML = `
    <div class="file-grid-item" data-file-id="${fileId}">
      <div class="group">
        <div class="flex justify-center relative">
          <img src="/icons/types/mp4.svg" alt="mp4">
        </div>
        <div class="text-center">
          <div><div><span class="overflow-hidden whitespace-nowrap" title="视频"><span>视频</span></span></div></div>
          <div class="text-xs text-gray-400 leading-tight">${row2Html}</div>
        </div>
      </div>
    </div>`
  return document.querySelector('.file-grid-item') as HTMLElement
}

function progressRow(size: string, label: string, cls = 'text-blue-600'): string {
  return `<div>${size}</div><div class="flex items-center justify-center ${cls}" style="font-size: 10px;"><span class="text-gray-400 mx-1">|</span><svg width="8" height="8"></svg>${label}</div>`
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
  resetDurationCache()
  document.body.innerHTML = ''
})

afterEach(() => {
  resetDurationCache()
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

describe('parseGridWatchProgress', () => {
  it('从原生第二行文案中提取「观看至 xx%」与「已看完」', () => {
    expect(parseGridWatchProgress('23.85MB|观看至70%')).toBe('观看至70%')
    expect(parseGridWatchProgress('| 观看至 17%')).toBe('观看至17%')
    expect(parseGridWatchProgress('11.34MB|已看完')).toBe('已看完')
  })

  it('无播放记录 / 只有大小时间返回空串', () => {
    expect(parseGridWatchProgress('21:04')).toBe('')
    expect(parseGridWatchProgress('23.85MB')).toBe('')
    expect(parseGridWatchProgress('')).toBe('')
  })
})

describe('decorateGridDuration', () => {
  it('在封面容器末尾追加角标容器，时长标在前、进度标在后，重复调用幂等', () => {
    const card = mountCard('v1', progressRow('23.85MB', '观看至70%'))
    const meta = makeMeta([['v1', 504]])

    expect(decorateGridDuration(card, meta)).toBe(true)
    const wrapper = card.querySelector(`.${GRID_BADGES_CLASS}`) as HTMLElement
    expect(wrapper).toBeTruthy()
    expect(wrapper.parentElement?.classList.contains('justify-center')).toBe(true)

    const duration = wrapper.querySelector(`.${GRID_DURATION_CLASS}`) as HTMLElement
    const progress = wrapper.querySelector(`.${GRID_PROGRESS_CLASS}`) as HTMLElement
    expect(duration.textContent).toBe('08:24')
    expect(duration.getAttribute(GRID_DURATION_ATTR)).toBe('1')
    expect(progress.textContent).toBe('观看至70%')
    expect(progress.getAttribute(GRID_PROGRESS_ATTR)).toBe('1')
    expect(duration.nextElementSibling).toBe(progress)

    expect(decorateGridDuration(card, meta)).toBe(false)
    expect(card.querySelectorAll(`.${GRID_BADGES_CLASS}`)).toHaveLength(1)
  })

  it('只有进度（无时长元数据）时也显示蓝色进度标；只有时长时不显示进度标', () => {
    const progressCard = mountCard('v1', progressRow('11.34MB', '已看完', 'text-gray-400'))
    decorateGridDuration(progressCard, null)
    expect(progressCard.querySelector(`.${GRID_DURATION_CLASS}`)).toBeNull()
    expect(progressCard.querySelector(`.${GRID_PROGRESS_CLASS}`)?.textContent).toBe('已看完')

    document.body.innerHTML = ''
    const plainCard = mountCard('v2')
    decorateGridDuration(plainCard, makeMeta([['v2', 65]]))
    expect(plainCard.querySelector(`.${GRID_DURATION_CLASS}`)?.textContent).toBe('01:05')
    expect(plainCard.querySelector(`.${GRID_PROGRESS_CLASS}`)).toBeNull()
  })

  it('目录元数据未返回时优先使用持久缓存同步渲染时长（刷新后首屏秒出）', () => {
    rememberDurationMeta(makeMeta([['v1', 504]]))
    const card = mountCard('v1')
    expect(decorateGridDuration(card, null)).toBe(true)
    expect(card.querySelector(`.${GRID_DURATION_CLASS}`)?.textContent).toBe('08:24')
  })

  it('虚拟列表复用换文件：同一节点只更新时长与进度，不叠加角标', () => {
    const card = mountCard('v1', progressRow('23.85MB', '观看至70%'))
    decorateGridDuration(card, makeMeta([['v1', 504]]))
    card.setAttribute('data-file-id', 'v2')

    const row2 = card.querySelector('.text-xs') as HTMLElement
    row2.innerHTML = progressRow('10.00MB', '观看至25%')
    decorateGridDuration(card, makeMeta([['v2', 65]]))
    expect(card.querySelectorAll(`.${GRID_BADGES_CLASS}`)).toHaveLength(1)
    expect(card.querySelector(`.${GRID_DURATION_CLASS}`)?.textContent).toBe('01:05')
    expect(card.querySelector(`.${GRID_PROGRESS_CLASS}`)?.textContent).toBe('观看至25%')
  })

  it('卡片复用成非视频 / 无时长且无进度：摘掉旧角标', () => {
    const card = mountCard('v1', progressRow('23.85MB', '观看至70%'))
    decorateGridDuration(card, makeMeta([['v1', 504]]))
    expect(card.querySelector(`.${GRID_BADGES_CLASS}`)).toBeTruthy()

    card.setAttribute('data-file-id', 'f1')
    const row2 = card.querySelector('.text-xs') as HTMLElement
    row2.textContent = '11-01'
    expect(decorateGridDuration(card, makeMeta([['v1', 504]]))).toBe(true)
    expect(card.querySelector(`.${GRID_BADGES_CLASS}`)).toBeNull()
  })

  it('批量扫描只处理有封面且带时长或进度的卡片', () => {
    document.body.innerHTML = `
      <div class="file-grid-item" data-file-id="v1"><div class="group"><div class="flex justify-center"></div><div class="text-center"><div><div><span class="overflow-hidden whitespace-nowrap" title="a.mp4"></span></div></div><div class="text-xs">10MB</div></div></div></div>
      <div class="file-grid-item" data-file-id="f1"><div class="group"><div class="flex justify-center"></div><div class="text-center"><div><div><span class="overflow-hidden whitespace-nowrap" title="a.txt"></span></div></div><div class="text-xs">11-01</div></div></div></div>`
    const changed = decorateGridDurations(document, makeMeta([['v1', 100]]))
    expect(changed).toBe(1)
    expect(document.querySelectorAll(`.${GRID_BADGES_CLASS}`)).toHaveLength(1)
  })
})

describe('initGridDurations', () => {
  it('拉取当前目录元数据后给卡片补时长角标，清理时移除角标与观察者', async () => {
    window.history.replaceState({}, '', '/storage/allfiles?cid=C1&mode=wangpan')
    mountCard('v1', progressRow('23.85MB', '观看至70%'))
    const loader = makeLoader({ meta: makeMeta([['v1', 504]]) })

    vi.useFakeTimers()
    try {
      const off = initGridDurations(document, loader)
      await vi.advanceTimersByTimeAsync(30)

      expect(loader).toHaveBeenCalledWith('C1')
      expect(document.querySelector(`.${GRID_DURATION_CLASS}`)?.textContent).toBe('08:24')
      expect(document.querySelector(`.${GRID_PROGRESS_CLASS}`)?.textContent).toBe('观看至70%')

      // 角标插入本身触发了一次 DOM flush，但命中本地 cid 元数据，不重复请求
      await vi.advanceTimersByTimeAsync(30)
      expect(loader).toHaveBeenCalledTimes(1)

      off()
      expect(document.querySelector(`.${GRID_BADGES_CLASS}`)).toBeNull()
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

      expect(document.querySelector(`.${GRID_DURATION_CLASS}`)?.textContent).toBe('1:01:01')
      expect(loader).not.toHaveBeenCalled()
      off()
    }
    finally {
      vi.useRealTimers()
    }
  })
})
