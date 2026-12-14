import { resolvePlaybackBundle } from '../services/player-services'
import { callExtensionBridge } from '../runtime/bridge-client'
import { findVariantInMaster } from './playlist-url'
import { resolveM3u8Url } from '../../lib/m3u8-parser'
import { buildQualityOptions } from './quality'
import { getNativeMimeType } from './container'
import type { QualityOption } from '../types/types'

export interface PreparedPlaybackSource {
  src: string
  type: string
  label: string
  isBlob: boolean
}

/**
 * 内存 Map：暂存组装好的 Master Playlist 文本，供 Hls 自定义 pLoader 拦截读取，
 * 彻底绕过 115 页面对 blob: URL 发起 fetch/xhr 时的 CSP 封锁。
 */
export const masterBlobMemoryStore = new Map<string, string>()

/**
 * 将音视频分离的 115 HLS 流重新组装为带有音频轨道的 Master Playlist Blob
 */
export function buildMasterHlsBlobUrl(masterText: string, selectedUrl: string): string {
  if (!masterText || !/#EXT-X-MEDIA:TYPE=AUDIO/i.test(masterText)) {
    return selectedUrl
  }

  const lines = masterText.split(/\r?\n/)
  const audioTags = lines.filter(line => /#EXT-X-MEDIA:TYPE=AUDIO/i.test(line.trim()))
  if (audioTags.length === 0) {
    return selectedUrl
  }

  const { streamInf: matchedStreamInf, matchedUrl } = findVariantInMaster(masterText, selectedUrl)
  let streamInf = matchedStreamInf

  if (!streamInf.startsWith('#EXT-X-STREAM-INF')) {
    const groupId = audioTags[0].match(/GROUP-ID="([^"]+)"/i)?.[1] || 'Audio-Group'
    streamInf = `#EXT-X-STREAM-INF:BANDWIDTH=3000000,AUDIO="${groupId}",NAME="custom"`
  }
  else if (!/\bAUDIO=/i.test(streamInf)) {
    const groupId = audioTags[0].match(/GROUP-ID="([^"]+)"/i)?.[1] || 'Audio-Group'
    streamInf = `${streamInf},AUDIO="${groupId}"`
  }

  const absoluteAudioTags = audioTags.map(tag =>
    tag.replace(/URI="([^"]+)"/i, (_, uri) => `URI="${resolveM3u8Url(uri)}"`)
  )
  const targetVariantUrl = resolveM3u8Url(matchedUrl || selectedUrl)
  const wrapped = ['#EXTM3U', ...absoluteAudioTags, streamInf, targetVariantUrl].join('\n')
  const blobUrl = URL.createObjectURL(new Blob([wrapped], { type: 'application/vnd.apple.mpegurl' }))
  masterBlobMemoryStore.set(blobUrl, wrapped)
  return blobUrl
}

/** 释放自建 Master HLS Blob URL 与其内存映射 */
export function revokeMasterHlsBlobUrl(blobUrl: string | null | undefined): void {
  if (!blobUrl || !blobUrl.startsWith('blob:')) return
  masterBlobMemoryStore.delete(blobUrl)
  try {
    URL.revokeObjectURL(blobUrl)
  }
  catch {
    // 忽略不支持或已释放的 Blob
  }
}

const bridgeSender = async (message: unknown) => await callExtensionBridge(message)

/** 由单个 URL 构建可播放源：原画直链直传；HLS 拉取 master 合成音频轨 Blob。 */
async function buildPreparedSource(
  playUrl: string,
  pickCode: string,
  label = '',
  preloadedMasterText?: string,
): Promise<PreparedPlaybackSource> {
  if (!playUrl) {
    throw new Error('无效的播放源地址')
  }

  const isM3u8 = /\.m3u8/i.test(playUrl)
  if (!isM3u8) {
    return { src: playUrl, type: getNativeMimeType(playUrl), label: label || '原画直链', isBlob: false }
  }

  let finalUrl = playUrl
  let isBlob = false
  try {
    let text = preloadedMasterText
    if (!text) {
      const res = await callExtensionBridge<any>({
        type: 'FETCH_M3U8_TEXT',
        data: { pickCode },
      }, 12000)
      text = res && 'text' in res && res.text ? res.text : null
    }

    if (text) {
      const blobUrl = buildMasterHlsBlobUrl(text, playUrl)
      if (blobUrl !== playUrl) {
        finalUrl = blobUrl
        isBlob = true
      }
    }
  }
  catch (err) {
    console.warn('[115m-v2] 获取 Master M3U8 失败，回退使用原始切片地址', err)
  }

  return {
    src: finalUrl,
    type: 'application/x-mpegurl',
    label: label || 'HLS 转码流',
    isBlob,
  }
}

export interface PendingHlsOptions {
  options: QualityOption[]
  previewM3u8Url?: string
  masterText?: string
}

export interface ResolvedPlaybackSources {
  initial: PreparedPlaybackSource
  options: QualityOption[]
  qualityLabel: string
  previewM3u8Url?: string
  masterText?: string
  /** 无损先到先播时，后台补齐 HLS 清晰度与预览源的 Promise */
  pendingM3u8?: Promise<PendingHlsOptions>
}

function pickLowestQualityM3u8(m3u8List: Array<{ quality: number, url: string }> | undefined): string | undefined {
  if (!m3u8List || m3u8List.length === 0) return undefined
  return [...m3u8List].sort((a, b) => a.quality - b.quality)[0]?.url
}

/**
 * 解析播放源全集：首播源 + 全部可选画质（供清晰度切换）。
 */
export async function resolvePlaybackSources(pickCode: string): Promise<ResolvedPlaybackSources> {
  const bundle = await resolvePlaybackBundle(bridgeSender as never, pickCode)
  const { initialPlayback } = bundle
  const initial = await buildPreparedSource(
    initialPlayback.url,
    pickCode,
    initialPlayback.currentQualityLabel,
    bundle.masterText,
  )

  const options = buildQualityOptions(
    initialPlayback.url,
    bundle.ultraUrl,
    bundle.m3u8List,
    initialPlayback.currentQuality,
    initialPlayback.currentQualityLabel,
  )

  // 找一个最低清的转码切片给预览抽帧用（省带宽、抽帧最快）
  const previewM3u8 = pickLowestQualityM3u8(bundle.m3u8List)

  const pendingM3u8 = bundle.pendingM3u8
    ? bundle.pendingM3u8.then((res) => {
        const list = Array.isArray(res?.list) ? res.list : []
        return {
          options: buildQualityOptions(
            initialPlayback.url,
            bundle.ultraUrl,
            list,
            initialPlayback.currentQuality,
            initialPlayback.currentQualityLabel,
          ),
          previewM3u8Url: pickLowestQualityM3u8(list),
          masterText: res?.text,
        }
      })
    : undefined

  return {
    initial,
    options,
    qualityLabel: initialPlayback.currentQualityLabel,
    previewM3u8Url: previewM3u8,
    masterText: bundle.masterText,
    pendingM3u8,
  }
}

/** 按所选画质构建播放源（切清晰度用）。 */
export async function prepareQualitySource(
  option: QualityOption,
  pickCode: string,
  preloadedMasterText?: string,
): Promise<PreparedPlaybackSource> {
  return await buildPreparedSource(option.url, pickCode, option.label, preloadedMasterText)
}

