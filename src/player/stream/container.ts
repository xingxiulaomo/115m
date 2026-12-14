/**
 * 播放容器能力判定（Layer 3 · 流媒体管道）
 *
 * 优先走无损直链，内核报错再降 115 HLS。
 * 不按扩展名提前判死，交给内核尝试，播不了由错误回退兜住。
 */

/**
 * 原生可播放容器的 MIME 映射（供 Vidstack native provider 提示类型）。
 *
 * 注意：这里必须是 **Vidstack 白名单认识** 的类型。Vidstack 的 provider 选择器只认
 * VIDEO_TYPES（video/mp4、video/webm、video/3gp、video/ogg、video/avi、video/mpeg）
 * 与 HLS/DASH 类型，声明成 `video/x-matroska` 会被判成「没有可用 provider」，
 * 直接抛 MEDIA_ERR_SRC_NOT_SUPPORTED（code 4，Failed to load resource）—— 实测踩过。
 * 容器真实格式由浏览器按字节嗅探，MIME 只是提示；实测 mkv 直链声明 video/mp4 可正常解封装播放。
 */
const NATIVE_MIME_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/mp4',
  mkv: 'video/mp4',
  avi: 'video/avi',
  webm: 'video/webm',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  aac: 'audio/aac',
  flac: 'audio/flac',
  wav: 'audio/wav',
  opus: 'audio/ogg',
}

/**
 * 从 URL 中提取扩展名（忽略 query / hash）。
 * 解析失败时回退为按字符串切分，保证永远不抛异常。
 */
export function getUrlExtension(url: string): string {
  if (!url) return ''
  let pathname: string
  try {
    pathname = new URL(url, 'https://115.com').pathname
  }
  catch {
    pathname = url.split(/[?#]/)[0] || ''
  }
  const last = pathname.split('/').pop() || ''
  const dot = last.lastIndexOf('.')
  if (dot < 0) return ''
  return last.slice(dot + 1).toLowerCase()
}

/**
 * 内核确定播不了的容器：裸 MPEG-TS 直接 NotSupportedError（no supported source）。
 * 这些容器跳过无损尝试，直接走 115 HLS（自建转封装只认 H.264+AAC）。
 * 其余容器（mkv / avi / flv / wmv…）先试无损，播不了再由错误回退降 115 HLS。
 */
const KERNEL_CANNOT_PLAY = new Set(['ts', 'm2ts', 'mts'])

export function isNativelyPlayableUrl(url: string): boolean {
  return !KERNEL_CANNOT_PLAY.has(getUrlExtension(url))
}

/** 推导原生源应声明的 MIME 类型（默认 video/mp4）。 */
export function getNativeMimeType(url: string): string {
  const ext = getUrlExtension(url)
  return NATIVE_MIME_TYPES[ext] || 'video/mp4'
}

/**
 * 内核播不了、但自有管线计划支持的容器。
 * TS 在前端 JS 软转封装 4K 60fps 会耗尽 CPU 导致丢帧；直连 115 原画 HLS 更稳。
 */
const OWN_PIPELINE_EXTENSIONS = new Set<string>([])

/** 是否交给「我们自己的管线」播放（而非内核原生）。 */
export function isOwnPipelineUrl(url: string): boolean {
  return OWN_PIPELINE_EXTENSIONS.has(getUrlExtension(url))
}

/**
 * 播放能力统一判定：内核能原生播 **或** 我们自己的管线能播。
 * 画质菜单与启动决策都用它 —— 否则 .ts 这类文件会被当成「点开必黑屏」而藏起无损项，
 * 只能退回 115 转码（转码一过期就彻底播不了）。
 */
export function isPlayableByUs(url: string): boolean {
  return isNativelyPlayableUrl(url) || isOwnPipelineUrl(url)
}
