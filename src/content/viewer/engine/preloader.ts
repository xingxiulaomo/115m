/**
 * 图片邻居预载器（查看器自洽副本）
 *
 * 与旧版 `legacy/core/media-wall-preload.ts` 行为一致，单独一份是为了满足隔离铁律：
 * 新版接入查看器时不必依赖 legacy 目录，将来删掉任一端都不牵连。
 * 旧版那份保持原样冻结。
 *
 * 职责：按偏移预载、快速翻页时旧版本作废、错峰调度、LRU 已载去重、并发上限与关闭取消。
 */

export interface NeighborPreloadOptions {
  /** 邻居偏移序列（按优先级排序），默认 [1,-1,2,-2] */
  offsets?: number[]
  /** 每个偏移的错峰间隔（毫秒），默认 120 */
  staggerMs?: number
  /** 最大并发预载数，默认 4 */
  maxConcurrent?: number
  /** 已预载 URL 的 LRU 记忆上限，默认 120 */
  maxCachedUrls?: number
}

const DEFAULT_MAX_CACHED_URLS = 120

/** 预载调度器：管理版本失效 + 错峰 + 去重 + 并发上限 */
export class NeighborPreloader {
  private version = 0
  private pendingTimers = new Set<number>()
  private inflight = 0
  private inflightUrls = new Set<string>()
  private loadedUrls = new Set<string>()
  private offsets: number[]
  private staggerMs: number
  private maxConcurrent: number
  private maxCachedUrls: number

  constructor(
    private loadImage: (url: string, release: (succeeded?: boolean) => void) => void,
    options: NeighborPreloadOptions = {},
  ) {
    this.offsets = options.offsets ?? [1, -1, 2, -2]
    this.staggerMs = options.staggerMs ?? 120
    this.maxConcurrent = options.maxConcurrent ?? 4
    this.maxCachedUrls = options.maxCachedUrls ?? DEFAULT_MAX_CACHED_URLS
  }

  /** 判断某 URL 是否已在当前会话中预载完成（供 stage 命中即同帧切换） */
  hasLoaded(url: string): boolean {
    if (!url || !this.loadedUrls.has(url)) return false
    // 刷新 LRU 热度
    this.loadedUrls.delete(url)
    this.loadedUrls.add(url)
    return true
  }

  /** 记录已加载完成的 URL（LRU 上限控制，避免长会话内存无界增长） */
  markLoaded(url: string): void {
    if (!url) return
    if (this.loadedUrls.has(url)) {
      this.loadedUrls.delete(url)
    }
    else if (this.loadedUrls.size >= this.maxCachedUrls) {
      const oldest = this.loadedUrls.values().next().value
      if (oldest !== undefined) this.loadedUrls.delete(oldest)
    }
    this.loadedUrls.add(url)
  }

  /** 取消所有尚未触发的排期定时器并作废当前版本（关闭/销毁查看器时调用） */
  cancel(): void {
    this.version += 1
    for (const id of this.pendingTimers) {
      window.clearTimeout(id)
    }
    this.pendingTimers.clear()
  }

  /**
   * 调度当前索引的邻居预载。
   * 每次调用递增版本号并清空旧未触发定时器，使快速翻页时不累积网络/内存风暴。
   * 已预载或在途的 URL 自动跳过，避免来回翻页重复请求。
   */
  schedule(currentIndex: number, getUrl: (index: number) => string | null) {
    this.cancel()
    const version = this.version
    const scheduledInBatch = new Set<string>()
    let order = 0

    for (const offset of this.offsets) {
      const url = getUrl(currentIndex + offset)
      if (!url || scheduledInBatch.has(url) || this.loadedUrls.has(url) || this.inflightUrls.has(url)) {
        continue
      }
      scheduledInBatch.add(url)
      const delay = order * this.staggerMs
      order += 1

      const timerId = window.setTimeout(() => {
        this.pendingTimers.delete(timerId)
        if (version !== this.version) return
        if (this.loadedUrls.has(url) || this.inflightUrls.has(url)) return
        if (this.inflight >= this.maxConcurrent) return
        this.inflight += 1
        this.inflightUrls.add(url)
        let released = false
        this.loadImage(url, (succeeded = true) => {
          if (released) return
          released = true
          this.inflightUrls.delete(url)
          if (succeeded) this.markLoaded(url)
          this.release()
        })
      }, delay)
      this.pendingTimers.add(timerId)
    }
  }

  /** 图片实际开始加载后的并发占用（供外部精确限流） */
  acquire() {
    this.inflight += 1
  }

  /** 图片加载完成/失败后释放并发额度 */
  release() {
    this.inflight = Math.max(0, this.inflight - 1)
  }

  /** 当前并发占用数 */
  get inflightCount() {
    return this.inflight
  }

  /** 当前版本号 */
  get currentVersion() {
    return this.version
  }
}

/** 纯函数：构造邻居索引候选（供测试/复用） */
export function neighborOffsets(
  current: number,
  total: number,
  offsets: number[] = [1, -1, 2, -2],
): number[] {
  return offsets
    .map(offset => current + offset)
    .filter(index => index >= 0 && index < total)
}
