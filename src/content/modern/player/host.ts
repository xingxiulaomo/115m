/**
 * 新版播放器宿主（覆盖层）
 *
 * 职责只有四件事：取参 → 建覆盖层 → 压制官方 video → 复用 115m 底座点火。
 * 播放器内部（stream / controller / ui）一行不动；所有差异通过 IgnitePlayerOptions 注入。
 */

import type { IgnitePlayerOptions } from '../../../player'
import { buildModernListUrl, buildModernPlayerUrl, type ModernPlayerRoute } from './route'
import { createOfficialVideoGuard } from './guard'
import { openModernTagDialog } from './tag-dialog'

export const MODERN_PLAYER_OVERLAY_ID = 'm115-modern-player'

export interface ModernPlayerHandle {
  overlay: HTMLElement | null
  destroy: () => void
}

export interface MountModernPlayerOptions {
  doc?: Document
  route: ModernPlayerRoute
  /** 底座的 ignitePlayer（由调用方动态 import，避免首屏加载播放器） */
  ignite: (options: IgnitePlayerOptions) => Promise<(() => void) | void>
  /** 覆盖默认的「关闭后回列表」 */
  onExit?: (cid: string) => void
  /** 切集写 URL 时通知外壳，避免被当成外部导航而重挂播放器 */
  onSelfNavigate?: (pickCode: string) => void
}

/** 覆盖层：挂在 body 下、固定全屏，不进入 React 树，重渲染清不掉 */
export function ensureModernPlayerOverlay(doc: Document): HTMLElement {
  const existing = doc.getElementById(MODERN_PLAYER_OVERLAY_ID)
  if (existing) return existing

  const overlay = doc.createElement('div')
  overlay.id = MODERN_PLAYER_OVERLAY_ID
  // 只用 inset 铺满：`width:100%` 会按「视口减滚动条」计算，与 100vw 差 15px 露白边
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:2147483000',
    'background:#000',
    'overflow:hidden',
  ].join(';')

  const parent = doc.body || doc.documentElement
  parent.appendChild(overlay)
  return overlay
}

/** 接管期间锁住页面滚动：消除滚动条，顺带阻止背景页面跟随滚动 */
export function lockPageScroll(doc: Document): () => void {
  const html = doc.documentElement
  const body = doc.body
  const prevHtml = html.style.overflow
  const prevBody = body.style.overflow

  html.style.overflow = 'hidden'
  if (body) body.style.overflow = 'hidden'

  return () => {
    html.style.overflow = prevHtml
    if (body) body.style.overflow = prevBody
  }
}

/**
 * 覆盖层尺寸兜底：直接按视口像素铺满。
 *
 * 为什么不只靠 CSS：官方页面 body 高度由内容决定（播放器页往往只有几百像素），
 * 一旦覆盖层的百分比尺寸落到 body 上，就会只占左上角一块。这里用 JS 写死像素，
 * 并跟随窗口 / 视觉视口 / 全屏变化，保证「打开就是网页全屏」这一个形态。
 */
export function fitOverlayToViewport(doc: Document, overlay: HTMLElement): () => void {
  const win = doc.defaultView
  if (!win) return () => {}

  const apply = () => {
    overlay.style.left = '0'
    overlay.style.top = '0'
    overlay.style.width = `${win.innerWidth}px`
    overlay.style.height = `${win.innerHeight}px`
  }

  apply()
  win.addEventListener('resize', apply)
  win.visualViewport?.addEventListener('resize', apply)
  doc.addEventListener('fullscreenchange', apply)

  return () => {
    win.removeEventListener('resize', apply)
    win.visualViewport?.removeEventListener('resize', apply)
    doc.removeEventListener('fullscreenchange', apply)
  }
}

/** 关闭后回列表：同源 SPA 历史可回退就 back，否则直接跳全部文件 */
export function backToModernList(doc: Document, cid?: string): void {
  const win = doc.defaultView
  if (!win) return

  const referrer = doc.referrer || ''
  const canGoBack = win.history.length > 1 && !!referrer && referrer.startsWith(win.location.origin)

  if (canGoBack) {
    win.history.back()
    return
  }
  win.location.assign(buildModernListUrl(cid))
}

export function mountModernPlayer(options: MountModernPlayerOptions): ModernPlayerHandle {
  const doc = options.doc ?? document
  const overlay = ensureModernPlayerOverlay(doc)
  const guard = createOfficialVideoGuard(doc, overlay)
  const unlockScroll = lockPageScroll(doc)
  const unfixSize = fitOverlayToViewport(doc, overlay)

  let destroyed = false
  let disposePlayer: (() => void) | null = null

  const handle: ModernPlayerHandle = {
    overlay,
    destroy() {
      if (destroyed) return
      destroyed = true
      disposePlayer?.()
      disposePlayer = null
      guard.destroy()
      unfixSize()
      unlockScroll()
      overlay.remove()
    },
  }

  const exit = (cid: string) => {
    // 先触发导航/后退离开播放器路由，此时不要立刻销毁覆盖层；
    // 覆盖层继续全黑遮挡页面，直到浏览器完成跳转/卸载，彻底消除「闪现官方原生播放器」
    if (options.onExit) {
      options.onExit(cid)
    }
    else {
      backToModernList(doc, cid)
    }

    // 延迟 800ms 或在页面离开时再做 DOM 清理；如果 back/assign 正在跳转，用户只会看到平滑过渡到列表
    setTimeout(() => {
      handle.destroy()
    }, 800)
  }

  void options.ignite({
    pickCode: options.route.pickCode,
    title: options.route.name || undefined,
    container: overlay,
    hydratePreferences: true,
    // 选集封面只用官方云端封面；缺失即占位，绝不抽帧
    playlistCoverMode: 'official',
    // 移动目标选择：不传 moveTargetPicker，统一走播放器自建移动弹窗（自建弹窗在移动瞬间直接产出权威目标路径，实现左上角面包屑瞬时同步）
    // 「标签」：115 播放页没有原生入口，用它的标签接口自绘弹窗（原生 TagModal 只在列表页 chunk 里）
    onTag: context => openModernTagDialog(doc, {
      fileId: context.fileId || options.route.fileId,
      name: context.name || options.route.name,
      labels: context.labels ?? [],
    }),
    buildUrl: (pickCode, navigateOptions) => {
      options.onSelfNavigate?.(pickCode)
      return buildModernPlayerUrl(pickCode, doc.defaultView?.location.search || '', {
        name: navigateOptions.title,
        fileId: navigateOptions.fileId,
      })
    },
    buildListUrl: cid => buildModernListUrl(cid),
    onExit: exit,
    onReady: () => {
      // 点火成功才彻底释放官方流；失败时保留给官方播放器兜底
      if (!destroyed) guard.releaseStreams()
    },
    onError: () => {
      guard.restore()
      handle.destroy()
    },
  }).then((dispose) => {
    if (typeof dispose !== 'function') return
    if (destroyed) {
      dispose()
      return
    }
    disposePlayer = dispose
  })

  return handle
}
