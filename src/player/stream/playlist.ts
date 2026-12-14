import type { FileItem } from '../../lib/api/types'
import { formatFileSize } from '../../shared/utils'
import type { OverlayPlaylistItem, OverlayTagItem } from '../types/overlay-types'

type RawPlaylistItem = Omit<FileItem, 'fl'> & {
  pc?: string
  file_id?: string
  m?: number
  play_long?: number
  n?: string
  /** 官方云端封面（cdnimg.115.com） */
  u?: string
  /** 文件标签；接口给数组，类型里 `fl` 是数字（计数），这里按实际数据兜住两种形状 */
  fl?: unknown
}

function mapLabels(raw: unknown): OverlayTagItem[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const labels: OverlayTagItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as { id?: string | number, name?: string, color?: string }
    const id = String(item.id ?? '')
    const name = item.name || ''
    if (!id || !name) continue
    labels.push(item.color ? { id, name, color: item.color } : { id, name })
  }
  return labels
}

export function normalizePlaylistItems(
  list: RawPlaylistItem[],
): OverlayPlaylistItem[] {
  return list
    .filter(item => !!(item.pc || item.pick_code))
    .map(item => {
      const size = item.s || item.fs || 0
      return {
        pickCode: item.pc || item.pick_code,
        fileId: String(item.fid || item.file_id || item.cid || ''),
        name: item.n || item.fn || '',
        size: size > 0 ? formatFileSize(size) : '',
        isMarked: item.m === 1,
        duration: item.play_long || 0,
        sha: item.sha || '',
        cid: item.cid || item.pid || '',
        // 仅映射数据；是否使用由宿主通过 playlistCoverMode 决定（旧版仍走抽帧）
        coverUrl: item.u || '',
        labels: mapLabels(item.fl),
      }
    })
}
