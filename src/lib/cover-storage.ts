/**
 * 视频封面持久层纯存储治理工具
 *
 * 严格零重型依赖（不引入 clipper / demuxer / m3u8-parser / videoThumbnail），
 * 专供 Background Service Worker 与 videoThumbnail 共用，避免将抽帧引擎打进 SW。
 */
import { CACHE_VERSION } from './cache-schema'

export const COVER_STORAGE_CAP_BYTES = 1024 * 1024 * 1024
export const COVER_KEY_RE = /^115m_(covers|cover|timeline)_/
export const COVER_TS_INDEX_KEY = '115m-cover-ts-index'

const ENFORCE_BATCH_SIZE = 20

type StorageAreaWithGetKeys = {
  getKeys?: () => Promise<string[]>
}

let indexWriteChain: Promise<void> = Promise.resolve()

function enqueueIndexTask<T>(task: () => Promise<T>): Promise<T> {
  const run = indexWriteChain.then(task, task)
  indexWriteChain = run.then(() => undefined, () => undefined)
  return run
}

function getLocalStorageArea(storageArea?: chrome.storage.StorageArea | null): chrome.storage.StorageArea | null {
  if (storageArea !== undefined) return storageArea
  const area = (globalThis as { chrome?: { storage?: { local?: chrome.storage.StorageArea } } })?.chrome?.storage?.local
  return area ?? null
}

function getDeterministicCoverKeys(pickCode: string): string[] {
  return [
    `115m_timeline_${CACHE_VERSION}_${pickCode}`,
    `115m_covers_${CACHE_VERSION}_default_${pickCode}_5`,
    `115m_covers_${CACHE_VERSION}_default_${pickCode}_1`,
    `115m_covers_${CACHE_VERSION}_list-v3_${pickCode}_5`,
    `115m_covers_${CACHE_VERSION}_list-v3_${pickCode}_1`,
  ]
}

async function readCoverIndex(area: chrome.storage.StorageArea): Promise<Record<string, number>> {
  const indexEntry = await area.get(COVER_TS_INDEX_KEY) as Record<string, unknown> | undefined
  const raw = indexEntry?.[COVER_TS_INDEX_KEY]
  if (!raw || typeof raw !== 'object') return {}
  return { ...(raw as Record<string, number>) }
}

/** 列出 storage 中的全部键名；运行环境不支持 chrome.storage.StorageArea.getKeys() 时返回 null。 */
export async function listStorageKeys(area: chrome.storage.StorageArea): Promise<string[] | null> {
  const getKeys = (area as unknown as StorageAreaWithGetKeys).getKeys
  if (typeof getKeys !== 'function') return null
  const keys = await getKeys.call(area)
  return Array.isArray(keys) ? keys : null
}

/**
 * 仅从持久层清理指定 pickCode 的全部封面缓存（绝不调用 area.get(null) 全量读盘）。
 * 支持 Chrome 130+ getKeys() 快路径；不支持时回落为时间戳索引 + 当前版本已知确定键。
 */
export async function purgeVideoCachesFromStorage(
  pickCode: string,
  storageArea?: chrome.storage.StorageArea | null,
): Promise<void> {
  if (!pickCode) return
  const area = getLocalStorageArea(storageArea)
  if (!area) return

  try {
    await enqueueIndexTask(async () => {
      const index = await readCoverIndex(area)
      const allKeys = await listStorageKeys(area)

      let stale: string[]
      if (allKeys) {
        stale = allKeys.filter(key => key.startsWith('115m_') && key.includes(pickCode))
      }
      else {
        const fromIndex = Object.keys(index).filter(key => key.startsWith('115m_') && key.includes(pickCode))
        stale = Array.from(new Set([...fromIndex, ...getDeterministicCoverKeys(pickCode)]))
      }

      if (stale.length > 0 && typeof area.remove === 'function') {
        await area.remove(stale)
      }

      let indexChanged = false
      for (const key of stale) {
        if (key in index) {
          delete index[key]
          indexChanged = true
        }
      }
      for (const key of Object.keys(index)) {
        if (key.startsWith('115m_') && key.includes(pickCode)) {
          delete index[key]
          indexChanged = true
        }
      }
      if (indexChanged && typeof area.set === 'function') {
        await area.set({ [COVER_TS_INDEX_KEY]: index })
      }
    })
  }
  catch {
    // 清理失败不致命
  }
}

/** 串行记录封面写入时间戳，防止并发写封面丢失索引条目。 */
export async function noteCoverWrite(storageArea: chrome.storage.StorageArea, cacheKey: string): Promise<void> {
  if (!storageArea || !cacheKey) return
  await enqueueIndexTask(async () => {
    const index = await readCoverIndex(storageArea)
    index[cacheKey] = Date.now()
    await storageArea.set({ [COVER_TS_INDEX_KEY]: index })
  })
}

/**
 * 封面持久层总量硬顶治理：超 1GB 时按最旧写入时间分批淘汰至 80% 以下，
 * 全程只操作键名与字节总量，绝不调用 area.get(null) 反序列化值。
 */
export async function enforceCoverStorageCap(storageArea?: chrome.storage.StorageArea | null): Promise<void> {
  try {
    const area = getLocalStorageArea(storageArea)
    if (!area || typeof area.getBytesInUse !== 'function') return
    const bytes = await area.getBytesInUse(null)
    if (bytes <= COVER_STORAGE_CAP_BYTES) return

    await enqueueIndexTask(async () => {
      const latestBytes = await area.getBytesInUse(null)
      if (latestBytes <= COVER_STORAGE_CAP_BYTES) return

      const index = await readCoverIndex(area)
      const allKeys = await listStorageKeys(area)
      const keys = (allKeys ?? Object.keys(index)).filter(key => COVER_KEY_RE.test(key))
      if (keys.length === 0) return

      // 无时间戳的旧版遗留项视为最旧，优先淘汰
      keys.sort((a, b) => (index[a] ?? 0) - (index[b] ?? 0))
      const target = latestBytes * 0.8
      let indexChanged = false

      for (let i = 0; i < keys.length; i += ENFORCE_BATCH_SIZE) {
        const batch = keys.slice(i, i + ENFORCE_BATCH_SIZE)
        if (batch.length === 0) break
        await area.remove(batch)
        for (const key of batch) {
          if (key in index) {
            delete index[key]
            indexChanged = true
          }
        }
        const remaining = await area.getBytesInUse(null)
        if (remaining <= target) break
      }

      if (indexChanged && typeof area.set === 'function') {
        await area.set({ [COVER_TS_INDEX_KEY]: index })
      }
    })
  }
  catch {
    // 容量治理失败不致命
  }
}
