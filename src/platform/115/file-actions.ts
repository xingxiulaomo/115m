import type { FileItem } from '../../lib/api/types'
import { runIn115MainWorld } from './main-world'

export async function fetchVideoInfoByPickCode(tabId: number, pickCode: string) {
  return await runIn115MainWorld({
    tabId,
    args: [`https://webapi.115.com/files/video?pickcode=${pickCode}&share_id=0&local=1`, 15_000],
    func: async (url: string, fetchTimeoutMs: number) => {
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function'
          ? (AbortSignal as any).timeout(fetchTimeoutMs)
          : undefined
        const res = await fetch(url, { credentials: 'include', signal })
        return await res.json()
      }
      catch (error) {
        return { state: false, error: String(error) }
      }
    },
  })
}

/**
 * 取目录列表
 *
 * @param all false（默认）= 只取视频（type=4，播放器选集用）；true = 全部文件（type=0，列表页直链下载用）
 *
 * 参数语义（实测逆向，勿随意合并删减）：
 *   - `cur=1` 只返回**当前层级**的文件；去掉后返回递归含子目录的全集。
 *     列表页（all=true）必须取递归全集：115 的「筛选」视图会递归列出子目录里的文件，
 *     映射若只有当前层，筛选行查不到 pickCode，悬浮菜单整排不注入（表现为「进筛选后失效」）。
 *   - 播放器选集（all=false）保持 `cur=1`：选集就是当前文件夹的直接子视频，行为不变。
 */
export async function fetchPlaylistIn115Page(tabId: number, cid: string, all = false, pathOnly = false): Promise<{ state?: boolean, data?: FileItem[], path?: Array<{ cid: string, name: string }>, error?: string } | undefined> {
  const query: Record<string, string> = {
    aid: '1', cid, offset: '0', limit: pathOnly ? '1' : '1150',
    show_dir: '0', nf: '', qid: '0', type: all ? '0' : '4',
    source: '', format: 'json', star: '', is_q: '',
    is_share: '', r_all: '1', o: 'file_name',
    asc: '1', natsort: '1',
  }
  if (!all) query.cur = '1'
  const params = new URLSearchParams(query)

  return await runIn115MainWorld({
    tabId,
    args: [`https://webapi.115.com/files?${params}`, 15_000],
    func: async (url: string, fetchTimeoutMs: number) => {
      try {
        const signal = typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function'
          ? (AbortSignal as any).timeout(fetchTimeoutMs)
          : undefined
        const res = await fetch(url, { credentials: 'include', signal })
        return await res.json()
      }
      catch (error) {
        return { state: false, error: String(error) }
      }
    },
  })
}

export async function deleteFileIn115Page(tabId: number, payload: { fileId: string, parentId: string }) {
  return await runIn115MainWorld({
    tabId,
    args: [payload],
    func: async (data: { fileId: string, parentId: string }) => {
      try {
        const body = new URLSearchParams({
          pid: data.parentId,
          'fid[0]': data.fileId,
        })
        const signal = typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function'
          ? (AbortSignal as any).timeout(15_000)
          : undefined
        const res = await fetch(`${location.protocol}//webapi.115.com/rb/delete`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal,
        })
        const text = await res.text()
        const parsed = text ? JSON.parse(text) : null
        return {
          ok: !!parsed?.state,
          error: parsed?.error || parsed?.message || (!res.ok ? `HTTP ${res.status}` : ''),
        }
      }
      catch (error) {
        return { ok: false, error: String(error) }
      }
    },
  })
}

export async function refreshListPageIn115Tab(tabId: number) {
  await runIn115MainWorld({
    tabId,
    args: [],
    func: () => {
      try {
        // 新版 115 SPA 官方暴露在 window 上的文件列表刷新方法（Zustand store 驱动）
        if (typeof (window as any).refreshAllFilesFileList === 'function') {
          void (window as any).refreshAllFilesFileList()
        }

        // 旧版 iframe 架构刷新
        const frame = document.querySelector('iframe[name="wangpan"]') as HTMLIFrameElement | null
        const win = frame ? (frame.contentWindow as any) : (window as any)
        if (win?.Core?.FileConfig?.DataAPI?.Refresh) {
          win.Core.FileConfig.DataAPI.Refresh()
        }
        else if ((window as any).Core?.FileConfig?.DataAPI?.Refresh) {
          ;(window as any).Core.FileConfig.DataAPI.Refresh()
        }
      }
      catch {
        // ignore per-tab refresh failures
      }
    },
  })
}
