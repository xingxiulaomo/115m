/**
 * 新版播放器路由解析（纯函数，可单测）
 *
 * 新版 115 播放器路由：`/players/video/<pickCode>?name=<文件名>&fid=<文件id>&sort_*`
 * 与旧版 `/web/lixian/master/video/?pickCode=` 完全不同，但 pickCode 语义一致。
 */

export const MODERN_PLAYER_PREFIX = '/players/video/'

export interface ModernPlayerRoute {
  pickCode: string
  name: string
  fileId: string
}

/** 是否为新版播放器页（必须有 pickCode，`/players/video/` 本身不算） */
export function isModernPlayerPath(pathname: string): boolean {
  if (!pathname.startsWith(MODERN_PLAYER_PREFIX)) return false
  return pathname.slice(MODERN_PLAYER_PREFIX.length).split('/')[0].length > 0
}

export function parseModernPlayerRoute(pathname: string, search: string): ModernPlayerRoute | null {
  if (!isModernPlayerPath(pathname)) return null

  const rawPickCode = pathname.slice(MODERN_PLAYER_PREFIX.length).split('/')[0]
  let pickCode = rawPickCode
  try {
    pickCode = decodeURIComponent(rawPickCode)
  }
  catch {
    // 非法转义按原样使用
  }
  if (!pickCode) return null

  const params = new URLSearchParams(search || '')
  return {
    pickCode,
    name: params.get('name') || '',
    fileId: params.get('fid') || '',
  }
}

/**
 * 切集时写回的新版 URL：替换 path 里的 pickCode，并同步 name / fid，其余参数原样保留。
 * （旧版由 `buildNavigateToVideoUrl` 处理，两者互不影响。）
 */
export function buildModernPlayerUrl(
  pickCode: string,
  search: string,
  options: { name?: string, fileId?: string } = {},
): string {
  const params = new URLSearchParams(search || '')
  if (options.name) params.set('name', options.name)
  if (options.fileId) params.set('fid', options.fileId)
  const query = params.toString()
  return `${MODERN_PLAYER_PREFIX}${encodeURIComponent(pickCode)}${query ? `?${query}` : ''}`
}

/** 关闭播放器回列表的落点（拿不到 cid 时回「全部文件」） */
export function buildModernListUrl(cid?: string): string {
  return cid ? `/storage/allfiles?cid=${encodeURIComponent(cid)}` : '/storage/allfiles'
}
