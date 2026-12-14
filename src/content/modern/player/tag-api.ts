/**
 * 新版播放器 · 115 文件标签接口
 *
 * 与 115 原生「设置标签」弹窗（网盘列表页里的 `TagModal`）用的是同一套端点：
 *   GET  /label/list          标签列表（`data.list`）
 *   POST /label/add_multi     批量新建标签（`name[]` = `名称\x07颜色`）
 *   POST /files/edit          `fid` + `file_label` = 标签 id 逗号串（覆盖式写入）
 *
 * 为什么自绘弹窗而不是直接用原生组件：`TagModal` 只被打进网盘列表页的 chunk，
 * 播放页的 webpack 运行时里根本没有这个模块（实测 442 个模块里搜不到 `TagModal`），
 * 硬去加载别的 chunk 既脆又等于每次发版都可能断，所以复用接口、自绘 UI。
 *
 * 请求全部走 `MAIN_WORLD_GET` / `MAIN_WORLD_FETCH`（页面主世界带登录态），
 * 与「移动到」的自建对话框同一条通道。
 */

import { sendRuntimeMessageSafe } from '../../../player/runtime/runtime'
import type { OverlayTagItem } from '../../../player/types/overlay-types'

interface MainWorldResponse {
  ok?: boolean
  text?: string
  error?: string
  status?: number
}

/** 115 新建标签时的内置色板（与原生弹窗完全一致） */
export const TAG_COLORS = ['#ffffff', '#FF4B30', '#F88C27', '#FFC132', '#43BA81', '#2671FC', '#8B69FF', '#ccc']

/** 名称与颜色之间的分隔符：原生用 `\x07`，颜色为空表示「无颜色」 */
const NAME_COLOR_SEP = '\u0007'

function parse<T>(res: MainWorldResponse | null): T | null {
  if (!res?.ok || !res.text) return null
  try {
    return JSON.parse(res.text) as T
  }
  catch {
    return null
  }
}

export function buildLabelListUrl(limit = 100, keyword = ''): string {
  const params = new URLSearchParams({
    offset: '0',
    limit: String(limit),
    sort: 'update_time',
    order: 'desc',
  })
  if (keyword) params.set('keyword', keyword)
  return `https://webapi.115.com/label/list?${params.toString()}`
}

/** `name[]=名称\x07颜色`，与原生 add_multi 的编码逐字节一致 */
export function buildAddLabelsBody(items: Array<{ name: string, color?: string }>): string {
  const params = new URLSearchParams()
  for (const item of items) {
    params.append('name[]', `${item.name}${NAME_COLOR_SEP}${item.color || ''}`)
  }
  return params.toString()
}

/** 覆盖式写入：`file_label` 为标签 id 逗号串，空串表示清空标签 */
export function buildSetLabelsBody(fileId: string, labelIds: string[]): string {
  const params = new URLSearchParams()
  params.append('fid', fileId)
  params.append('file_label', labelIds.join(','))
  return params.toString()
}

function mapLabel(entry: unknown): OverlayTagItem | null {
  if (!entry || typeof entry !== 'object') return null
  const item = entry as { id?: string | number, name?: string, color?: string }
  const id = String(item.id ?? '')
  const name = item.name || ''
  if (!id || !name) return null
  return { id, name, color: item.color || undefined }
}

export async function fetchTagList(keyword = ''): Promise<{ ok: boolean, list: OverlayTagItem[], error?: string }> {
  const res = await sendRuntimeMessageSafe<MainWorldResponse>({
    type: 'MAIN_WORLD_GET',
    data: { url: buildLabelListUrl(100, keyword) },
  })
  const json = parse<{ state?: boolean, error?: string, data?: { list?: unknown[] } }>(res)
  if (!json) return { ok: false, list: [], error: '网络请求失败' }
  if (!json.state) return { ok: false, list: [], error: json.error || '获取标签列表失败' }
  const list = (json.data?.list ?? []).map(mapLabel).filter((item): item is OverlayTagItem => item !== null)
  return { ok: true, list }
}

/** 新建标签；返回服务端给的正式标签（含 id），按名称索引 */
export async function createTags(items: Array<{ name: string, color?: string }>): Promise<{ ok: boolean, created: Map<string, OverlayTagItem>, error?: string }> {
  const created = new Map<string, OverlayTagItem>()
  if (!items.length) return { ok: true, created }

  const res = await sendRuntimeMessageSafe<MainWorldResponse>({
    type: 'MAIN_WORLD_FETCH',
    data: { url: 'https://webapi.115.com/label/add_multi', body: buildAddLabelsBody(items) },
  })
  const json = parse<{ state?: boolean, message?: string, data?: unknown[] }>(res)
  if (!json) return { ok: false, created, error: '网络请求失败' }
  if (!json.state) return { ok: false, created, error: json.message || '创建标签失败' }
  for (const entry of json.data ?? []) {
    const label = mapLabel(entry)
    if (label) created.set(label.name, label)
  }
  return { ok: true, created }
}

/** 覆盖式写文件标签（与原生「设置标签」确认时同一条接口） */
export async function setFileTags(fileId: string, labelIds: string[]): Promise<{ ok: boolean, error?: string }> {
  if (!fileId) return { ok: false, error: '缺少文件 id' }
  const res = await sendRuntimeMessageSafe<MainWorldResponse>({
    type: 'MAIN_WORLD_FETCH',
    data: { url: 'https://webapi.115.com/files/edit', body: buildSetLabelsBody(fileId, labelIds) },
  })
  const json = parse<{ state?: boolean, error?: string, error_msg?: string }>(res)
  if (!json) return { ok: false, error: '网络请求失败' }
  if (json.state) return { ok: true }
  return { ok: false, error: json.error || json.error_msg || '设置标签失败' }
}
