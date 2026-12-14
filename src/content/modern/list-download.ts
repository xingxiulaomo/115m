/**
 * 新版网盘列表 · 行内「下载」改走直链
 *
 * 旧版（`content/legacy/core/download-intercept.ts`）就是把原生下载按钮换成直链下载：
 * 解析出真实地址后前台 `window.open`，让 IDM / aria2 之类的下载器能接管。
 * 新版照搬这套行为，底层复用同一份能力 `lib/pro-api#fetchBestDownloadResult`
 * （先走 Pro API，失败回退 Web API），只把「拦截哪颗按钮、pickCode 从哪来」换成本页面的方式。
 *
 * 不拦截的情况（原样交回 115 原生逻辑，避免把功能改坏）：
 *   - 有勾选（多选下载是打包 zip，单文件直链不适用）
 *   - 文件夹行（没有文件直链）
 *   - 已经拿到当前目录映射、但该 fid 不在表里（不是普通文件）
 */

import { fetchBestDownloadResult } from '../../lib/pro-api'
import { readPlaylistCid, type FidMapLoader } from './list-fid-map'

const DOWNLOAD_ENTRY_SELECTOR = '[data-menu-action="download"]'
const ROW_SELECTOR = '.file-list-item'

export interface ModernListDownloadOptions {
  loadFidMap: FidMapLoader
}

/** 向后台发消息（直链解析要借页面主世界的登录态取数），失败重试一次 */
async function sendRuntimeMessage<T = unknown>(message: unknown): Promise<T | null> {
  const runtime = typeof chrome !== 'undefined' ? chrome?.runtime : undefined
  if (!runtime?.sendMessage) return null

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await runtime.sendMessage(message) as T
      if (result !== undefined) return result
    }
    catch {
      // SW 冷启动时第一条消息可能直接抛错，重试一次即可
    }
    if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 300))
  }
  return null
}

/** 文件夹行：缩略图是官方文件夹图标，或类型列写着「文件夹」 */
export function isFolderRow(row: Element | null | undefined): boolean {
  if (!row) return false
  if (row.querySelector('img[src*="/folder."], img[src*="folder.svg"]')) return true
  return Array.from(row.querySelectorAll('.file-info-responsive'))
    .some(el => (el.textContent?.trim() || '') === '文件夹')
}

/** 是否有勾选（多选下载要交回原生打包） */
function hasCheckedRows(doc: Document): boolean {
  return !!doc.querySelector(`${ROW_SELECTOR} input[type="checkbox"]:checked`)
}

export function initModernListDownload(doc: Document, options: ModernListDownloadOptions): () => void {
  const { loadFidMap } = options
  const busy = new Set<Element>()

  const onClick = async (event: Event) => {
    const target = event.target as Element | null
    const entry = target?.closest?.(DOWNLOAD_ENTRY_SELECTOR) as HTMLElement | null
    if (!entry) return

    const row = entry.closest(ROW_SELECTOR)
    if (!row) return
    if (hasCheckedRows(doc)) return
    if (isFolderRow(row)) return

    const fid = row.closest('[data-file-id]')?.getAttribute('data-file-id') || ''
    const cid = readPlaylistCid(doc)
    if (!fid || !cid) return

    // 映射已就绪但查不到 = 不是可直链的文件，交回原生
    const known = loadFidMap.peek(cid)
    if (known && !known.get(fid)) return

    // 到这一步确定由我们接管
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()

    if (busy.has(entry)) return
    busy.add(entry)

    const button = entry.querySelector('button') as HTMLElement | null
    const prevOpacity = button?.style.opacity
    if (button) button.style.opacity = '0.5'

    try {
      const { map } = await loadFidMap(cid)
      const pickCode = map.get(fid)
      if (!pickCode) throw new Error('未获取到文件标识')

      const res = await fetchBestDownloadResult(sendRuntimeMessage, pickCode)
      const url = res?.url?.url
      if (!url) throw new Error('未获取到真实下载地址')

      // 前台打开直链（与旧版一致），IDM / aria2 等下载器会接管这次弹窗。
      // 解析耗时通常在 Chrome 的用户手势有效窗口内，实测可正常弹出，不需要先开空白页占位。
      doc.defaultView?.open?.(url, '_blank')
    }
    catch (error) {
      console.error('[115m] 解析下载直链失败:', error)
      const message = error instanceof Error ? error.message : String(error)
      doc.defaultView?.alert?.(`解析下载直链失败: ${message}`)
    }
    finally {
      busy.delete(entry)
      if (button) button.style.opacity = prevOpacity ?? ''
    }
  }

  // 捕获阶段挂一次即可：SPA 重渲染、行复用都不用重新绑定
  doc.addEventListener('click', onClick, true)
  return () => doc.removeEventListener('click', onClick, true)
}
