import type { M3u8Item } from '../lib/types'
import type { FileItem } from '../lib/api/types'

export interface NativePlayHistoryRecord {
  pickCode: string
  currentTime: number
  watchEnd?: boolean
}

export interface RuntimeSuccessResponse {
  success: true
}

export interface RuntimeMainWorldResponse {
  ok: boolean
  text: string
  status?: number
  error?: string
}

export type RuntimeDeleteFileResponse =
  | { ok: true }
  | { ok: false, error: string }

export interface FetchM3u8Response {
  list?: M3u8Item[]
  text?: string
  error?: string
}

export interface FetchM3u8TextResponse {
  text?: string
  error?: string
}

export type OpenTabResponse = RuntimeSuccessResponse & {
  deduped?: true
}

export interface SubtitleItem {
  sid: string
  title: string
  url: string
  type: string
  language?: string
  sha1?: string
}

/** 115 字幕接口原始响应（可能含 list / autoload / sub_list 多种形状，由播放器侧 normalize） */
export interface FetchSubtitlesResponse {
  data?: {
    list?: SubtitleItem[]
    autoload?: SubtitleItem
    sub_list?: SubtitleItem[]
    [key: string]: unknown
  }
  list?: SubtitleItem[]
  error?: string
}

export interface MsgSetCookie {
  type: 'SET_COOKIE'
  data: {
    name: string
    value: string
    path: string
    domain: string
    secure: boolean
    expirationDate: number
    sameSite: string
  }
}
export interface MsgGetNativeHistory {
  type: 'GET_NATIVE_HISTORY'
  data: { pickCode: string, shareId?: string }
}

export interface MsgGetNativeHistoryMap {
  type: 'GET_NATIVE_HISTORY_MAP'
  data: { pickCodes: string[], shareId?: string }
}

export interface MsgSetNativeHistory {
  type: 'SET_NATIVE_HISTORY'
  data: {
    pickCode: string
    currentTime: number
    definition?: number
    shareId?: string
    /** 是否已看完；对应 115 官方 `watch_end`（0:未完毕 1:完毕）。 */
    watchEnd?: boolean
  }
}

export interface MsgOpenTab {
  type: 'OPEN_TAB'
  url: string
}

export interface MsgCloseTab {
  type: 'CLOSE_TAB'
}

export interface MsgFetchM3u8 {
  type: 'FETCH_M3U8'
  data: { pickCode: string }
}

export interface MsgFetchM3u8Text {
  type: 'FETCH_M3U8_TEXT'
  data: { pickCode: string }
}

export interface MsgFetchSubtitles {
  type: 'FETCH_SUBTITLES'
  data: { pickCode: string }
}

export interface MsgMainWorldFetch {
  type: 'MAIN_WORLD_FETCH'
  data: { url: string, body: string, contentType?: string }
}

export interface MsgMainWorldGet {
  type: 'MAIN_WORLD_GET'
  data: { url: string }
}

export interface MsgFetchPlaylist {
  type: 'FETCH_PLAYLIST'
  data: {
    cid: string
    pickCode?: string
    /**
     * true = 取目录内**全部文件**（type=0），用于列表页「下载」直链；
     * 缺省仍只取视频（type=4），播放器选集依赖该行为，不要改默认值。
     */
    all?: boolean
    /**
     * true = 只要该目录的面包屑路径（`limit=1`，不拉整目录）。
     * 移动成功后用它校正路径，比按 pickCode 反查 parent_id 可靠（后者会滞后）。
     */
    pathOnly?: boolean
  }
}

export interface MsgDeleteFile {
  type: 'DELETE_FILE'
  data: {
    fileId: string
    parentId: string
    pickCode: string
  }
}

export interface MsgPing {
  type: 'PING'
}

export interface MsgFetchPlaylistResponse {
  list?: FileItem[]
  path?: Array<{ cid: string, name: string }>
  error?: string
}

export interface MsgRequestMoveRefresh {
  type: 'REQUEST_MOVE_REFRESH'
  data?: {
    fileId?: string
    pickCode?: string
  }
}

export interface MsgMoveRefreshed {
  type: 'MOVE_REFRESHED'
  data?: {
    fileId?: string
    pickCode?: string
  }
}

export interface MsgDeleteRefreshed {
  type: 'DELETE_REFRESHED'
  data: {
    fileId: string
    parentId: string
    pickCode: string
  }
}

export interface MsgFetchRemoteFile {
  type: 'FETCH_REMOTE_FILE'
  data: { url: string }
}

export type RuntimeFetchRemoteFileResponse =
  | { ok: true, dataBase64: string, mimeType: string, filename: string }
  | { ok: false, error: string }

export interface MsgUploadFileInMainWorld {
  type: 'UPLOAD_FILE_IN_MAIN_WORLD'
  data: {
    base64: string
    mimeType: string
    filename: string
  }
}

export interface MsgFetchAndUploadRemoteFile {
  type: 'FETCH_AND_UPLOAD_REMOTE_FILE'
  data: { url: string }
}

export type RuntimeUploadFileInMainWorldResponse =
  | { ok: true }
  | { ok: false, error: string }

/** 网格视图顶部工具栏：文件列表排序状态 */
export interface GridToolbarSortConfig {
  field: string
  asc: boolean
}

export interface GridToolbarState {
  sortField: string
  sortAsc: boolean
  /** null = 115 未限制排序字段（普通目录默认全部可排） */
  sortableFields: string[] | null
  /** 时间列排序字段：user_utime / user_ptime / user_otime / star_time */
  timeSortField: string
  /** 时间列显示名：修改时间 / 创建时间 / 最后打开时间 / 星标时间 */
  timeLabel: string
  fileCount: number
  folderCount: number
  selectedCount: number
  allSelected: boolean
}

export type GridToolbarControlRequest =
  | { action: 'state' }
  | { action: 'sort', field: string, asc: boolean }
  | { action: 'select_all', selectAll: boolean }

export type GridToolbarControlResponse =
  | { ok: true, action: 'state', state: GridToolbarState }
  | { ok: true, action: 'sort', sortConfig: GridToolbarSortConfig }
  | { ok: true, action: 'select_all', selectAll: boolean }
  | { ok: false, error: string }

export interface MsgGridToolbarControl {
  type: 'GRID_TOOLBAR_CONTROL'
  data: GridToolbarControlRequest
}

/** 网格卡片悬停快捷动作（复用 115 原生删除确认 / 移动文件选择器） */
export interface GridCardActionRequest {
  action: 'delete' | 'move'
  fileId: string
}

export type GridCardActionResponse =
  | { ok: true }
  | { ok: false, error: string }

export interface MsgGridCardAction {
  type: 'GRID_CARD_ACTION'
  data: GridCardActionRequest
}

export type RuntimeMessage =
  | MsgSetCookie
  | MsgGetNativeHistory
  | MsgGetNativeHistoryMap
  | MsgSetNativeHistory
  | MsgOpenTab
  | MsgCloseTab
  | MsgFetchM3u8
  | MsgFetchM3u8Text
  | MsgFetchSubtitles
  | MsgMainWorldFetch
  | MsgMainWorldGet
  | MsgFetchPlaylist
  | MsgDeleteFile
  | MsgPing
  | MsgRequestMoveRefresh
  | MsgFetchRemoteFile
  | MsgUploadFileInMainWorld
  | MsgFetchAndUploadRemoteFile
  | MsgGridToolbarControl
  | MsgGridCardAction

export interface RuntimeMessageResponseMap {
  PING: { pong: true }
  SET_COOKIE: RuntimeSuccessResponse
  OPEN_TAB: OpenTabResponse
  CLOSE_TAB: RuntimeSuccessResponse
  GET_NATIVE_HISTORY: NativePlayHistoryRecord | null
  GET_NATIVE_HISTORY_MAP: Record<string, NativePlayHistoryRecord>
  SET_NATIVE_HISTORY: { success: boolean }
  FETCH_M3U8: FetchM3u8Response
  FETCH_M3U8_TEXT: FetchM3u8TextResponse
  FETCH_SUBTITLES: FetchSubtitlesResponse
  FETCH_PLAYLIST: MsgFetchPlaylistResponse
  MAIN_WORLD_FETCH: RuntimeMainWorldResponse
  MAIN_WORLD_GET: RuntimeMainWorldResponse
  DELETE_FILE: RuntimeDeleteFileResponse
  REQUEST_MOVE_REFRESH: RuntimeSuccessResponse
  FETCH_REMOTE_FILE: RuntimeFetchRemoteFileResponse
  UPLOAD_FILE_IN_MAIN_WORLD: RuntimeUploadFileInMainWorldResponse
  FETCH_AND_UPLOAD_REMOTE_FILE: RuntimeUploadFileInMainWorldResponse
  GRID_TOOLBAR_CONTROL: GridToolbarControlResponse
  GRID_CARD_ACTION: GridCardActionResponse
}

export type RuntimeMessageResponse<T extends RuntimeMessage> =
  T['type'] extends keyof RuntimeMessageResponseMap
    ? RuntimeMessageResponseMap[T['type']]
    : unknown
