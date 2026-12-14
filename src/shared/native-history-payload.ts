/**
 * 115 官方播放记录（files/history）写请求组包。
 * 后台 bridge 与播放器页面直连快速通道共用，保证两通道语义逐字节一致。
 *
 * 官方语义：
 * - 播完上报 time=0（断点归零，下次从头播）+ definition=1 + watch_end=1
 * - 观看中上报 time=当前秒 + definition=0，不带 watch_end 字段
 *   （服务端缺省 = 未看完；重看已看完会被服务端自动降级 watch_end=0）
 */
export interface NativeHistoryWriteParams {
  pickCode: string
  currentTime: number
  definition?: number
  shareId?: string
  watchEnd?: boolean
}

export function normalizeShareId(shareId?: string): string {
  return shareId && shareId !== '0' ? shareId : '0'
}

export function buildHistoryPostBody(params: NativeHistoryWriteParams): URLSearchParams {
  const completed = params.watchEnd === true
  const body = new URLSearchParams({
    op: 'update',
    pick_code: params.pickCode,
    time: completed ? '0' : String(Math.max(0, Math.floor(params.currentTime || 0))),
    definition: String(completed ? 1 : params.definition ?? 0),
    category: '1',
    share_id: normalizeShareId(params.shareId),
  })
  if (completed) body.set('watch_end', '1')
  return body
}
