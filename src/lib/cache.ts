/**
 * 带容量上限的 Map 缓存（超出限制时淘汰最旧条目）
 */
export class BoundedCache<V> extends Map<string, V> {
  private readonly limit: number

  constructor(limit: number) {
    super()
    this.limit = limit
  }

  override get(key: string): V | undefined {
    const value = super.get(key)
    if (value !== undefined || super.has(key)) {
      super.delete(key)
      super.set(key, value as V)
    }
    return value
  }

  override set(key: string, value: V): this {
    if (this.has(key)) {
      super.delete(key)
    }
    super.set(key, value)
    while (this.size > this.limit) {
      const oldestKey = this.keys().next().value
      if (oldestKey === undefined) break
      this.delete(oldestKey)
    }
    return this
  }
}

/**
 * 按字节预算设限的 LRU 缓存：条目占用通过 estimateBytes 估算，
 * 超出预算时淘汰最旧条目，避免超大值（如长视频 dataURL 封面）把内存撑爆。
 * 注意 estimateBytes 需对同一 value 返回稳定结果。
 */
export interface ByteBudgetCacheHooks<V> {
  /** 新条目入表前触发（适合在覆盖同 key 时先增加引用计数，避免误释放） */
  onInsert?: (value: V, key: string) => void
  /** 条目被替换、删除、淘汰或清空时触发（适合回收 Blob URL 等原生资源） */
  onEvict?: (value: V, key: string) => void
}

export class ByteBudgetCache<V> extends Map<string, V> {
  private readonly byteLimit: number
  private readonly estimateBytes: (value: V) => number
  private readonly onInsert?: (value: V, key: string) => void
  private readonly onEvict?: (value: V, key: string) => void
  private totalBytes = 0

  constructor(
    byteLimit: number,
    estimateBytes: (value: V) => number,
    hooks?: ByteBudgetCacheHooks<V>,
  ) {
    super()
    this.byteLimit = byteLimit
    this.estimateBytes = estimateBytes
    this.onInsert = hooks?.onInsert
    this.onEvict = hooks?.onEvict
  }

  get byteUsage(): number {
    return this.totalBytes
  }

  override get(key: string): V | undefined {
    const value = super.get(key)
    if (value !== undefined || super.has(key)) {
      super.delete(key)
      super.set(key, value as V)
    }
    return value
  }

  override set(key: string, value: V): this {
    const prev = super.get(key)
    this.onInsert?.(value, key)
    if (prev !== undefined) {
      this.totalBytes -= this.estimateBytes(prev)
      super.delete(key)
      this.onEvict?.(prev, key)
    }
    super.set(key, value)
    this.totalBytes += this.estimateBytes(value)
    while (this.totalBytes > this.byteLimit && this.size > 0) {
      const oldestKey = this.keys().next().value
      if (oldestKey === undefined) break
      this.delete(oldestKey)
    }
    return this
  }

  override delete(key: string): boolean {
    const prev = super.get(key)
    if (prev === undefined) {
      return false
    }
    this.totalBytes -= this.estimateBytes(prev)
    const deleted = super.delete(key)
    if (deleted) {
      this.onEvict?.(prev, key)
    }
    return deleted
  }

  override clear(): void {
    const entries = this.onEvict ? Array.from(this.entries()) : []
    super.clear()
    this.totalBytes = 0
    for (const [key, value] of entries) {
      this.onEvict?.(value, key)
    }
  }
}
