/**
 * 新版网盘列表 · 目录级 fid → pickCode 映射（多目录 LRU 缓存）
 *
 * 为什么需要：新版行元素只有 `data-file-id`，pickCode 挂在页面主世界的 React fiber 上，
 * ISOLATED 侧读不到；只能过一次 `FETCH_PLAYLIST`（后台带缓存）建映射。
 *
 * 「115播放」「下载」「看图」「解压」共用同一份映射，切目录只取一次数；
 * 使用 12 目录 LRU 缓存，进入子目录后再通过面包屑返回父目录 0ms 命中、零跨进程通信。
 */

/** 取数失败后的重试：基准间隔 × 第几次尝试，最多 3 次（后台还有缓存，触网很轻） */
export const FID_MAP_RETRY_BASE_MS = 1200
export const FID_MAP_MAX_ATTEMPTS = 3
/** 多目录 LRU 缓存上限，防长时间深逛网盘内存无限增长 */
export const FID_MAP_MAX_CACHED_DIRS = 12

/** 目录列表里网格封面/时长会用到的轻量元数据（目前只有视频总时长，单位秒） */
export interface FidItemMeta {
  duration: number
}

export interface FidMapLoad {
  map: Map<string, string>
  /** fid → 目录接口附带的轻量元数据（视频时长等）；调用方不关心可忽略 */
  meta?: Map<string, FidItemMeta>
  /** >0 表示稍后还会再试一次，调用方应安排复查 */
  retryIn: number
}

export interface FidMapLoaderOptions {
  retryBaseMs?: number
  maxAttempts?: number
  maxCachedDirs?: number
}

/**
 * 加载器是个函数（按 cid 取映射），并带 `peek` 用于同步读取已就绪的映射
 * —— 点击下载或同帧渲染悬浮菜单时先 peek，命中即 0ms 同步消费。
 */
export interface FidMapLoader {
  (cid: string): Promise<FidMapLoad>
  peek: (cid: string) => Map<string, string> | null
  /** 同步读取已就绪目录的元数据（网格时长角标等非必需场景用可选链兜住旧 mock） */
  peekMeta?: (cid: string) => Map<string, FidItemMeta> | null
}

interface DirItemLike {
  fid?: string | number
  /** 115 files 接口的 pickCode 字段（线上是 `pc`，类型定义里叫 `pick_code`，两者都兜） */
  pc?: string
  pick_code?: string
  /** 视频总时长（秒）；115 目录接口对视频文件返回 number，偶尔是字符串，统一转数字 */
  play_long?: string | number
}

interface CachedDir {
  map: Map<string, string>
  meta: Map<string, FidItemMeta>
}

interface RetryState {
  pending: Promise<CachedDir | null> | null
  attempts: number
  nextRetryAt: number
}

let lastCidSearch: string | null = null
let lastParsedCid = ''

/** 当前目录 cid（新版列表 URL 的 ?cid=） */
export function readPlaylistCid(doc: Document): string {
  const search = doc.defaultView?.location.search || ''
  if (search === lastCidSearch) return lastParsedCid
  lastCidSearch = search
  lastParsedCid = new URLSearchParams(search).get('cid') || ''
  return lastParsedCid
}

export function createFidMapLoader(doc: Document, options: FidMapLoaderOptions = {}): FidMapLoader {
  const retryBaseMs = options.retryBaseMs ?? FID_MAP_RETRY_BASE_MS
  const maxAttempts = options.maxAttempts ?? FID_MAP_MAX_ATTEMPTS
  const maxCachedDirs = options.maxCachedDirs ?? FID_MAP_MAX_CACHED_DIRS

  /** 已就绪目录 LRU 缓存（key = cid） */
  const cache = new Map<string, CachedDir>()
  /** 仅记录未就绪目录的在途请求与退避状态 */
  const states = new Map<string, RetryState>()

  const getCached = (targetCid: string): CachedDir | null => {
    const hit = cache.get(targetCid)
    if (!hit) return null
    // 刷新 LRU 热度
    cache.delete(targetCid)
    cache.set(targetCid, hit)
    return hit
  }

  const setCached = (targetCid: string, value: CachedDir): void => {
    if (cache.has(targetCid)) {
      cache.delete(targetCid)
    }
    else if (cache.size >= maxCachedDirs) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.set(targetCid, value)
    states.delete(targetCid)
  }

  const getState = (targetCid: string): RetryState => {
    let state = states.get(targetCid)
    if (!state) {
      state = { pending: null, attempts: 0, nextRetryAt: 0 }
      states.set(targetCid, state)
    }
    return state
  }

  const request = async (targetCid: string): Promise<CachedDir | null> => {
    if (typeof chrome === 'undefined' || !chrome?.runtime?.sendMessage) return null

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'FETCH_PLAYLIST',
        // all：列表页要覆盖非视频文件（下载直链），播放器那条路不带此参数仍只取视频
        data: { cid: targetCid, pickCode: '', all: true },
      }) as { list?: DirItemLike[], error?: string } | null

      // 后台明确报错 = 这次不可用，留给重试；只有拿到无错响应才算成功（空表也可能是空目录）
      if (!response || response.error) return null

      const map = new Map<string, string>()
      const meta = new Map<string, FidItemMeta>()
      for (const item of response?.list || []) {
        const fid = item?.fid != null ? String(item.fid) : ''
        if (!fid) continue
        const pickCode = item?.pc || item?.pick_code
        if (pickCode) map.set(fid, pickCode)
        const duration = Number(item?.play_long)
        if (Number.isFinite(duration) && duration > 0) {
          meta.set(fid, { duration })
        }
      }
      return { map, meta }
    }
    catch {
      return null
    }
  }

  const loader = (async (targetCid: string): Promise<FidMapLoad> => {
    if (!targetCid) return { map: new Map(), retryIn: 0 }

    const cached = getCached(targetCid)
    if (cached) return { map: cached.map, meta: cached.meta, retryIn: 0 }

    const state = getState(targetCid)
    if (!state.pending) {
      if (state.attempts >= maxAttempts) return { map: new Map(), meta: new Map(), retryIn: 0 }

      const wait = state.nextRetryAt - Date.now()
      if (wait > 0) return { map: new Map(), meta: new Map(), retryIn: wait }

      state.attempts += 1
      state.pending = request(targetCid).then((result) => {
        state.pending = null
        if (result) {
          setCached(targetCid, result)
          return result
        }
        state.nextRetryAt = Date.now() + retryBaseMs * state.attempts
        return null
      })
    }

    const result = await state.pending
    if (result) return { map: result.map, meta: result.meta, retryIn: 0 }
    if (state.attempts >= maxAttempts) return { map: new Map(), meta: new Map(), retryIn: 0 }
    return { map: new Map(), meta: new Map(), retryIn: Math.max(0, state.nextRetryAt - Date.now()) }
  }) as FidMapLoader

  loader.peek = (targetCid: string) => (targetCid ? getCached(targetCid)?.map ?? null : null)
  loader.peekMeta = (targetCid: string) => (targetCid ? getCached(targetCid)?.meta ?? null : null)
  // doc 保留参数与调用方签名一致
  void doc

  return loader
}
