/**
 * 新版网盘列表 ·「115播放」入口
 *
 * 在行悬浮菜单最左侧插入一个按钮，用 **115 原生播放器**打开当前文件
 * （给需要官方播放器能力的场景用）。打开时带 `m115_native=1`，
 * 播放器外壳看到该参数就不接管。
 *
 * 只在 `content/modern` 内实现：旧版列表（iframe 那套）完全不碰。
 *
 * 取 pickCode 的方式：新版行元素只有 `data-file-id`，React fiber 挂在页面主世界，
 * ISOLATED 侧读不到；这里用一次 `FETCH_PLAYLIST`（后台、带缓存）建 fid→pc 映射。
 *
 * 几个必须守住的点（历史坑）：
 *   1. 映射按 **cid 分目录缓存**。切目录 URL 会变，旧映射对新目录一个都对不上，
 *      早期版本把首个 Promise 永久缓存，于是「切换目录按钮就消失，必须刷新」。
 *   2. 首次进入时 cid 可能还没写进 URL / 后台刚唤醒导致取数失败，所以**失败必须允许重试**
 *      （有限次数 + 退避，避免风控），早期版本失败即永久空表。
 *   3. 原生菜单的每个条目是一个 `div.relative.flex.items-center` 包着 button 和一条
 *      1px 竖线，按钮本身不是 group 的直接子元素。注入必须复刻整个条目结构，
 *      否则新按钮没有分割竖线、圆角也接不上。
 */

import { createFidMapLoader, readPlaylistCid, type FidMapLoader } from './list-fid-map'
import { normalizeMenuButtonTone, pickMenuEntry } from './native-menu-entry'
import { MODERN_MENU_GROUP_SELECTOR, subscribeModernDom, type ModernDomFlushContext } from './dom-observer-bus'

export { readPlaylistCid }

const BTN_ATTR = 'data-m115-native-play'
const PC_ATTR = 'data-m115-native-pc'
const NATIVE_PLAY_PARAM = 'm115_native'
/** 只在视频行出现入口 */
const VIDEO_EXT = /\.(mp4|mkv|mov|avi|wmv|flv|ts|m4v|webm|rmvb|mpg|mpeg|3gp)$/i
/** 官方「类型」列文本（如 `MP4 视频`）。115 可隐藏文件扩展名，此时只能靠它 */
const VIDEO_TYPE_TEXT = /视频\s*$/

export interface ModernNativePlayOptions {
  /** 与「下载」入口共用同一份映射；不传则本模块自建（测试与单独使用） */
  loadFidMap?: FidMapLoader
  retryBaseMs?: number
  maxAttempts?: number
}

/** 补一条与原生一致的 1px 竖线分割 */
function createDivider(doc: Document): HTMLElement {
  const divider = doc.createElement('div')
  divider.className = 'absolute right-0 top-1/2 transform -translate-y-1/2 bg-theme'
  divider.style.width = '1px'
  divider.style.height = '14px'
  return divider
}

/**
 * 复刻原生菜单条目：`div.relative.flex.items-center` > button + 分割竖线
 * （原生每个条目都带右边缘竖线，只有最后一个「更多」没有，这里插在最左，必须有）
 */
function buildButton(template: HTMLElement, pickCode: string, doc: Document): HTMLElement {
  const wrapper = template.cloneNode(true) as HTMLElement
  wrapper.setAttribute(BTN_ATTR, '1')
  wrapper.setAttribute(PC_ATTR, pickCode)
  wrapper.setAttribute('title', '使用 115 原生播放器播放')
  // 别让页面把我们当成原生动作（下载/分享…）处理
  wrapper.removeAttribute('data-menu-action')
  wrapper.removeAttribute('data-menu-label')

  const button = wrapper.querySelector('button')
  if (!button) return wrapper

  // 模板可能是原生的红色「删除」条目，颜色必须拉回常态蓝
  normalizeMenuButtonTone(button)

  // 模板里除了 button 只留一条分割线，其余节点清掉
  const extras = Array.from(wrapper.children).filter(el => el !== button)
  const divider = extras.find(el => el.tagName === 'DIV') as HTMLElement | undefined
  for (const el of extras) {
    if (el !== divider) el.remove()
  }
  if (!divider) wrapper.appendChild(createDivider(doc))

  button.style.borderRadius = '4px 0 0 4px'
  button.setAttribute('title', '使用 115 原生播放器播放')

  const svg = button.querySelector('svg')
  if (svg) {
    svg.innerHTML = '<path fill="#2777F8" fill-rule="nonzero" d="M6 3l11 7-11 7z"></path>'
  }
  const label = button.querySelector('span')
  if (label) label.textContent = '115播放'

  return wrapper
}

function openNativePlayer(button: HTMLElement): void {
  const pickCode = button.getAttribute(PC_ATTR)
  if (!pickCode) return

  const row = button.closest('.file-list-item')
  const name = row?.querySelector('.file-name-responsive')?.textContent?.trim() || ''
  const fid = row?.closest('[data-file-id]')?.getAttribute('data-file-id') || ''

  const params = new URLSearchParams()
  if (name) params.set('name', name)
  if (fid) params.set('fid', fid)
  params.set(NATIVE_PLAY_PARAM, '1')

  window.open(`https://115.com/players/video/${encodeURIComponent(pickCode)}?${params.toString()}`, '_blank', 'noopener')
}

/**
 * 是否视频行
 *
 * 旧版列表靠 115 自己写在行上的 `iv="1"` 判断，新版的 React 行没有这个属性，
 * 因此：先看文件名后缀，后缀被 115「隐藏扩展名」设置拿掉时，退回到官方类型列（`MP4 视频`）。
 */
export function isVideoRow(row: Element | null | undefined): boolean {
  if (!row) return false
  const name = row.querySelector('.file-name-responsive')?.textContent?.trim() || ''
  if (VIDEO_EXT.test(name)) return true
  return Array.from(row.querySelectorAll('.file-info-responsive'))
    .some(el => VIDEO_TYPE_TEXT.test(el.textContent?.trim() || ''))
}

type GroupPlayState = { fid: string, pc: string }

/** 给一个菜单组注入/更新入口（处理 React 虚拟列表行复用）；返回是否执行了注入 */
function decorateGroup(
  group: HTMLElement,
  fidMap: Map<string, string>,
  doc: Document,
  groupState: WeakMap<HTMLElement, GroupPlayState>,
): boolean {
  const row = group.closest('.file-list-item')
  const fid = row?.closest('[data-file-id]')?.getAttribute('data-file-id') || ''
  const prev = groupState.get(group)
  const existing = group.querySelector<HTMLElement>(`[${BTN_ATTR}]`)

  if (prev && prev.fid === fid) {
    if (prev.pc && existing) return false
    if (!prev.pc && !fidMap.has(fid)) return false
  }

  const targetPc = (fid && isVideoRow(row)) ? (fidMap.get(fid) || '') : ''

  if (existing) {
    if (targetPc) {
      existing.setAttribute(PC_ATTR, targetPc)
      existing.style.display = ''
      groupState.set(group, { fid, pc: targetPc })
    }
    else {
      // 避免 .remove() 触发 React removeChild 异常
      existing.style.display = 'none'
      existing.removeAttribute(PC_ATTR)
      groupState.set(group, { fid, pc: '' })
    }
    return false
  }

  if (!targetPc) {
    groupState.set(group, { fid, pc: '' })
    return false
  }

  const template = pickMenuEntry(group)
  if (!template) return false

  const first = group.firstElementChild as HTMLElement | null
  const wrapper = buildButton(template, targetPc, doc)
  group.insertBefore(wrapper, first)

  // 原来的第一个条目不再是最左，取消它的左圆角（圆角在它内部的 button 上）
  const firstButton = first?.querySelector('button') as HTMLElement | null
  if (firstButton) firstButton.style.borderRadius = '0'

  const button = wrapper.querySelector('button')
  button?.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    event.stopImmediatePropagation()
    openNativePlayer(wrapper)
  })
  // 旧版入口同样拦了 mousedown：行的拖拽/选中逻辑不能因为按到这个按钮就被触发
  button?.addEventListener('mousedown', (event) => {
    event.stopPropagation()
    event.stopImmediatePropagation()
  })

  groupState.set(group, { fid, pc: targetPc })
  return true
}

export function initModernNativePlay(doc: Document = document, options: ModernNativePlayOptions = {}): () => void {
  const loadFidMap = options.loadFidMap ?? createFidMapLoader(doc, {
    retryBaseMs: options.retryBaseMs,
    maxAttempts: options.maxAttempts,
  })

  let running = false
  let queued = false
  let disposed = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  const groupState = new WeakMap<HTMLElement, GroupPlayState>()

  const scheduleAfter = (ms: number) => {
    if (disposed || retryTimer) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      domSub.schedule()
    }, ms)
  }

  const decorateGroups = (groups: Iterable<HTMLElement>, map: Map<string, string>) => {
    if (!map.size) return
    for (const group of groups) {
      decorateGroup(group, map, doc, groupState)
    }
  }

  const runAsync = async () => {
    const cid = readPlaylistCid(doc)
    // 首页等非目录页（cid 还没写进 URL）不去取数，等 URL/DOM 变化自然会再来
    if (!cid) return

    const { map, retryIn } = await loadFidMap(cid)
    if (disposed) return
    // await 期间可能已经切到别的目录，旧目录结果丢弃
    if (readPlaylistCid(doc) !== cid) return

    if (map.size) {
      decorateGroups(doc.querySelectorAll<HTMLElement>(MODERN_MENU_GROUP_SELECTOR), map)
    }

    if (retryIn > 0) scheduleAfter(retryIn)
  }

  async function decorateAsync() {
    // 取数期间又有新行渲染：记一笔，等这轮结束后再补一遍，否则会漏
    if (running) {
      queued = true
      return
    }
    running = true
    try {
      do {
        queued = false
        await runAsync()
      } while (queued && !disposed)
    }
    finally {
      running = false
    }
  }

  const onFlush = (ctx: ModernDomFlushContext) => {
    if (disposed) return
    const cid = readPlaylistCid(doc)
    if (!cid) return
    // 快路径：目录映射已命中 LRU 缓存，同帧复用共享菜单组扫描结果，零微任务往返
    const cached = loadFidMap.peek(cid)
    if (cached) {
      decorateGroups(ctx.getMenuGroups(), cached)
      return
    }
    void decorateAsync()
  }

  const domSub = subscribeModernDom(doc, onFlush)
  domSub.schedule()
  // SPA 从首页点进目录时 cid 晚一拍写入 URL，补一次复查
  const bootTimer = setTimeout(() => domSub.schedule(), 600)

  return () => {
    disposed = true
    domSub.unsubscribe()
    clearTimeout(bootTimer)
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }
}
