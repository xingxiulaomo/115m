/**
 * 新版网盘 · 解压运行时（列表与网格共用）
 *
 * 115 新版页面本身没有解压能力，我们补的这套跑在「云端任务」上：
 * 提交 → 云端解析 → 云端解压 → 新文件夹落地，任务不可并发，但可在等待时取消。
 * 所以运行时**必须是单例**：列表入口、网格入口、批量解压三处点下去，
 * 都要看到同一把 `running` 锁、同一份进度条、同一个结果 Toast。
 *
 * 本文件只负责「怎么解」：
 *   - fid 映射（`data-file-id` → pickCode）：列表行与网格卡片都是同一个 `[data-file-id]` 节点，
 *     所以 `resolveFile` 对两种视图通用；
 *   - 进度 / 密码 / 结果提示的文案与时序；
 *   - 云端任务记录的接续（刷新页面后重连上次的 extract_id）。
 *
 * 「入口长什么样」留在各自视图：
 *   - 列表：`list-unarchive.ts`（行悬浮菜单最左 + 顶部批量条）
 *   - 网格：`grid-unarchive.ts`（卡片悬浮菜单 + 勾选后顶部批量条 + 右键菜单）
 */

import {
  MAX_BATCH_UNARCHIVE_FILES,
  UnarchiveCancelledError,
  createUnarchiveApi,
  ARCHIVE_API_BASE,
  type SavedUnarchiveTask,
  type UnarchiveFile,
} from '../../shared/unarchive/api'
import { isArchiveFileName } from '../../shared/archive'
import { getModernSettings } from './settings'
import { readPlaylistCid, type FidMapLoader } from './list-fid-map'

// ---------------------------------------------------------------------------
// 任务记录：pickCode → 上次提交的云端解压任务
//
// 刷新/关页只会断掉轮询，云端任务还在跑（不可并发，但可取消）。把 extract_id
// 记下来，下次点「解压」先接上它收尾（含按设置删原包），而不是重复提交。
// 存储沿用设置仓库的老路子：localStorage 为主，chrome.storage.local 尽力镜像（读以 localStorage 为准）。
// ---------------------------------------------------------------------------

const UNARCHIVE_TASK_KEY = 'm115:modern:unarchive-tasks'

function loadUnarchiveTasks(): Record<string, SavedUnarchiveTask> {
  try {
    const raw = localStorage.getItem(UNARCHIVE_TASK_KEY)
    return raw ? JSON.parse(raw) as Record<string, SavedUnarchiveTask> : {}
  }
  catch {
    return {}
  }
}

function persistUnarchiveTasks(tasks: Record<string, SavedUnarchiveTask>): void {
  try {
    localStorage.setItem(UNARCHIVE_TASK_KEY, JSON.stringify(tasks))
  }
  catch { /* ignore */ }
  try {
    const c = (globalThis as { chrome?: { storage?: { local?: { set?: (items: Record<string, unknown>) => void } } } }).chrome
    c?.storage?.local?.set?.({ [UNARCHIVE_TASK_KEY]: tasks })
  }
  catch { /* ignore */ }
}

function saveUnarchiveTask(task: SavedUnarchiveTask): void {
  const tasks = loadUnarchiveTasks()
  tasks[task.pickCode] = task
  persistUnarchiveTasks(tasks)
}

function removeUnarchiveTask(pickCode: string): void {
  const tasks = loadUnarchiveTasks()
  if (!(pickCode in tasks)) return
  delete tasks[pickCode]
  persistUnarchiveTasks(tasks)
}

/** 等待时长文案：<1 分钟显示秒，之后显示分钟 */
function formatWaited(ms: number): string {
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))} 秒`
  return `${Math.floor(ms / 60000)} 分钟`
}

/**
 * 收尾同步：走后台的官方刷新链路（主世界 `refreshAllFilesFileList`），
 * 新文件夹立刻出现、被删的原包立刻消失——与旧版解压完刷新原生列表同款体验。
 *
 * 新版是 React 虚拟列表，严禁 `node.remove()` 行级移除（React 协调时白屏），
 * 整列表刷新是唯一安全的同步方式（见 list-sync.ts 的铁律注释）。
 */
function syncListAfterUnarchive(): void {
  void sendMessage({ type: 'REQUEST_MOVE_REFRESH' })
}

async function sendMessage<T = unknown>(message: unknown): Promise<T | null> {
  const runtime = typeof chrome !== 'undefined' ? chrome?.runtime : undefined
  if (!runtime?.sendMessage) return null
  try {
    return await runtime.sendMessage(message) as T
  }
  catch {
    return null
  }
}

/** 走页面主世界取数（带登录态），与列表/下载用的是同一条通道 */
async function archiveRequest<T>(url: string, body?: URLSearchParams): Promise<T> {
  const res = await sendMessage<MainWorldResponse>({
    type: body ? 'MAIN_WORLD_FETCH' : 'MAIN_WORLD_GET',
    data: body ? { url, body: body.toString() } : { url },
  })

  if (!res?.ok) throw new Error(res?.error || `接口请求失败${res?.status ? `(${res.status})` : ''}`)
  if (!res.text) throw new Error('接口返回为空')

  const json = JSON.parse(res.text)
  if (json?.state === false) {
    throw new Error(json.message || json.error || `接口失败${json.code ? `(${json.code})` : ''}`)
  }
  return json as T
}

type MainWorldResponse = { ok?: boolean, text?: string, error?: string, status?: number } | null

// ---------------------------------------------------------------------------
// 通知与密码框：115 蓝白原生风（白底 + 官方蓝 #2777f8 + 顶部语义色条）
//
// UI 定性铁律：挂在 115 官方页面上的组件（注入菜单、通知、弹窗）一律贴近
// 官方蓝白原生风；只有我们自研的独立界面（看图器、播放器）才用黑曜石深色风。
// ---------------------------------------------------------------------------

export interface UnarchiveToastOptions {
  title: string
  detail?: string
  /** 0–100；null 表示不确定进度 */
  percent?: number | null
  duration?: number
  /** 顶部色条语义：info 蓝 / success 绿 / warning 橙 / error 红 */
  tone?: 'info' | 'success' | 'warning' | 'error'
  action?: { label: string, onClick: () => void }
}

function ensureToastStyle(doc: Document): void {
  if (doc.getElementById('m115-unarchive-style')) return
  const style = doc.createElement('style')
  style.id = 'm115-unarchive-style'
  style.textContent = `
    #m115-unarchive-toast {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 2147483000;
      width: min(320px, calc(100vw - 40px));
      padding: 12px 14px 13px;
      box-sizing: border-box;
      border: 1px solid rgba(15, 23, 42, .1);
      border-top: 3px solid #2777f8;
      border-radius: 12px;
      background: #fff;
      color: #1f2329;
      font-size: 12.5px;
      line-height: 1.5;
      box-shadow: 0 12px 32px rgba(15, 23, 42, .14);
      opacity: 0;
      transform: translateY(8px);
      pointer-events: none;
      transition: opacity .18s cubic-bezier(.16, 1, .3, 1), transform .18s cubic-bezier(.16, 1, .3, 1);
    }
    #m115-unarchive-toast[data-tone="success"] { border-top-color: #00b578; }
    #m115-unarchive-toast[data-tone="warning"] { border-top-color: #ff8f1f; }
    #m115-unarchive-toast[data-tone="error"] { border-top-color: #fa5151; }
    #m115-unarchive-toast.is-shown {
      opacity: 1;
      transform: translateY(0);
      pointer-events: auto;
    }
    #m115-unarchive-toast .m115-unarchive-toast-title {
      font-weight: 600;
      letter-spacing: .2px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    #m115-unarchive-toast .m115-unarchive-toast-detail {
      margin-top: 3px;
      color: #8f959e;
      font-size: 12px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    #m115-unarchive-toast .m115-unarchive-toast-track {
      position: absolute;
      left: 14px;
      right: 14px;
      bottom: 6px;
      height: 2px;
      border-radius: 2px;
      background: #eef1f5;
      overflow: hidden;
    }
    #m115-unarchive-toast .m115-unarchive-toast-fill {
      height: 100%;
      width: 0;
      border-radius: inherit;
      background: #2777f8;
      transition: width .3s linear;
    }
    #m115-unarchive-toast .m115-unarchive-toast-action {
      margin-top: 8px;
      padding: 0;
      border: none;
      background: none;
      color: #2777f8;
      font-size: 12px;
      cursor: pointer;
    }
    #m115-unarchive-toast .m115-unarchive-toast-action:hover { color: #5592fa; }

    .m115-unarchive-mask {
      position: fixed;
      inset: 0;
      z-index: 2147483001;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(15, 23, 42, .45);
      backdrop-filter: blur(3px);
    }
    .m115-unarchive-dialog {
      width: min(380px, calc(100vw - 48px));
      padding: 18px 18px 14px;
      box-sizing: border-box;
      border: 1px solid rgba(15, 23, 42, .1);
      border-radius: 14px;
      background: #fff;
      color: #1f2329;
      font-size: 13px;
      box-shadow: 0 24px 60px rgba(15, 23, 42, .18);
    }
    .m115-unarchive-dialog h3 {
      margin: 0 0 6px;
      font-size: 14px;
      font-weight: 600;
    }
    .m115-unarchive-dialog p {
      margin: 0 0 12px;
      color: #8f959e;
      font-size: 12px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-all;
    }
    .m115-unarchive-dialog input {
      width: 100%;
      height: 34px;
      padding: 0 10px;
      box-sizing: border-box;
      border: 1px solid #e2e6ec;
      border-radius: 8px;
      background: #f7f8fa;
      color: #1f2329;
      font-size: 13px;
      outline: none;
    }
    .m115-unarchive-dialog input:focus { border-color: #2777f8; background: #fff; }
    .m115-unarchive-dialog .m115-unarchive-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 14px;
    }
    .m115-unarchive-dialog button {
      height: 30px;
      padding: 0 14px;
      border-radius: 8px;
      border: 1px solid #e2e6ec;
      background: #fff;
      color: #5a6068;
      font-size: 12.5px;
      cursor: pointer;
    }
    .m115-unarchive-dialog button:hover { background: #f5f6f8; }
    .m115-unarchive-dialog button.m115-unarchive-confirm {
      border-color: transparent;
      background: #2777f8;
      color: #fff;
    }
    .m115-unarchive-dialog button.m115-unarchive-confirm:hover { background: #4a8dfa; }
    .m115-unarchive-dialog button.m115-unarchive-danger {
      border-color: transparent;
      background: #fa5151;
    }
    .m115-unarchive-dialog button.m115-unarchive-danger:hover { background: #ff6b6b; }

    .m115-batch-unarchive-entry span { white-space: nowrap; }
  `
  doc.head?.appendChild(style)
}

export function showUnarchiveToast(doc: Document, options: UnarchiveToastOptions): void {
  ensureToastStyle(doc)
  let toast = doc.getElementById('m115-unarchive-toast')
  if (!toast) {
    toast = doc.createElement('div')
    toast.id = 'm115-unarchive-toast'
    toast.innerHTML = `
      <div class="m115-unarchive-toast-title"></div>
      <div class="m115-unarchive-toast-detail"></div>
      <button class="m115-unarchive-toast-action" type="button"></button>
      <div class="m115-unarchive-toast-track"><div class="m115-unarchive-toast-fill"></div></div>
    `
    doc.body.appendChild(toast)
  }

  const titleEl = toast.querySelector<HTMLElement>('.m115-unarchive-toast-title')!
  const detailEl = toast.querySelector<HTMLElement>('.m115-unarchive-toast-detail')!
  const actionEl = toast.querySelector<HTMLButtonElement>('.m115-unarchive-toast-action')!
  const trackEl = toast.querySelector<HTMLElement>('.m115-unarchive-toast-track')!
  const fillEl = toast.querySelector<HTMLElement>('.m115-unarchive-toast-fill')!

  titleEl.textContent = options.title
  detailEl.textContent = options.detail || ''
  detailEl.style.display = options.detail ? '' : 'none'
  toast.dataset.tone = options.tone || 'info'

  if (typeof options.percent === 'number') {
    trackEl.style.display = ''
    fillEl.style.width = `${Math.max(0, Math.min(100, options.percent))}%`
  }
  else {
    trackEl.style.display = 'none'
  }

  actionEl.onclick = null
  if (options.action) {
    actionEl.style.display = ''
    actionEl.textContent = options.action.label
    actionEl.onclick = (event) => {
      event.preventDefault()
      options.action?.onClick()
    }
  }
  else {
    actionEl.style.display = 'none'
  }

  toast.classList.add('is-shown')
  const timer = Number(toast.getAttribute('data-timer') || '0')
  if (timer) clearTimeout(timer)

  const duration = options.duration ?? 4000
  if (duration > 0) {
    const next = window.setTimeout(() => toast?.classList.remove('is-shown'), duration)
    toast.setAttribute('data-timer', String(next))
  }
  else {
    // 常驻：任务进行中
    toast.removeAttribute('data-timer')
  }
}

export function hideUnarchiveToast(doc: Document): void {
  doc.getElementById('m115-unarchive-toast')?.classList.remove('is-shown')
}

/** 密码输入（单个与批量共用；返回 null = 跳过这个文件） */
export function askUnarchivePassword(doc: Document, fileName: string, attempt: number): Promise<string | null> {
  ensureToastStyle(doc)

  return new Promise<string | null>((resolve) => {
    const mask = doc.createElement('div')
    mask.className = 'm115-unarchive-mask'
    const dialog = doc.createElement('div')
    dialog.className = 'm115-unarchive-dialog'
    dialog.innerHTML = `
      <h3>压缩包需要密码</h3>
      <p></p>
      <input type="password" autocomplete="off" placeholder="输入密码">
      <div class="m115-unarchive-actions">
        <button type="button" class="m115-unarchive-cancel">跳过</button>
        <button type="button" class="m115-unarchive-confirm">解压</button>
      </div>
    `
    mask.appendChild(dialog)
    doc.body.appendChild(mask)

    const titleEl = dialog.querySelector('h3')!
    const descEl = dialog.querySelector('p')!
    const input = dialog.querySelector('input')!
    const cancelBtn = dialog.querySelector<HTMLButtonElement>('.m115-unarchive-cancel')!
    const confirmBtn = dialog.querySelector<HTMLButtonElement>('.m115-unarchive-confirm')!

    if (attempt > 1) titleEl.textContent = '密码不正确，请重试'
    descEl.textContent = fileName

    const close = (value: string | null) => {
      doc.removeEventListener('keydown', onKey, true)
      mask.remove()
      resolve(value)
    }
    const submit = () => close(input.value)

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        close(null)
      }
      else if (event.key === 'Enter') {
        event.preventDefault()
        event.stopImmediatePropagation()
        submit()
      }
    }

    cancelBtn.addEventListener('click', () => close(null))
    confirmBtn.addEventListener('click', submit)
    doc.addEventListener('keydown', onKey, true)

    input.focus()
  })
}

/** 取消云端解压任务的二次确认（默认按钮是「继续等待」，避免误触不可恢复的操作） */
export function confirmCancelUnarchiveTask(doc: Document, fileName: string): Promise<boolean> {
  ensureToastStyle(doc)

  return new Promise<boolean>((resolve) => {
    const mask = doc.createElement('div')
    mask.className = 'm115-unarchive-mask'
    const dialog = doc.createElement('div')
    dialog.className = 'm115-unarchive-dialog'
    dialog.innerHTML = `
      <h3>取消解压任务？</h3>
      <p></p>
      <div class="m115-unarchive-actions">
        <button type="button" class="m115-unarchive-cancel">继续等待</button>
        <button type="button" class="m115-unarchive-confirm m115-unarchive-danger">取消任务</button>
      </div>
    `
    mask.appendChild(dialog)
    doc.body.appendChild(mask)

    const descEl = dialog.querySelector('p')!
    const cancelBtn = dialog.querySelector<HTMLButtonElement>('.m115-unarchive-cancel')!
    const confirmBtn = dialog.querySelector<HTMLButtonElement>('.m115-unarchive-confirm')!
    descEl.textContent = `${fileName}\n取消后云端任务无法恢复；已产出的文件会保留，可稍后重新解压。`

    const close = (value: boolean) => {
      doc.removeEventListener('keydown', onKey, true)
      mask.remove()
      resolve(value)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Enter') {
        event.preventDefault()
        event.stopImmediatePropagation()
        close(false)
      }
    }

    cancelBtn.addEventListener('click', () => close(false))
    confirmBtn.addEventListener('click', () => close(true))
    doc.addEventListener('keydown', onKey, true)
    cancelBtn.focus()
  })
}

// ---------------------------------------------------------------------------
// 行 / 卡片通用：文件名与压缩包判定
//
// 列表行与网格卡片都是 `[data-file-id]` 节点，只有文件名节点不同：
//   列表 `.file-name-responsive`、网格 `span.overflow-hidden.whitespace-nowrap[title]`
// 网格那条通吃列表（列表文件名同样带 title），所以判定顺序是「网格节点 → 列表节点」。
// ---------------------------------------------------------------------------

/** 节点上的完整文件名：新版会把长名字截断，完整名只在 `title` 里 */
export function getNodeFileName(node: HTMLElement | null | undefined): string {
  if (!node) return ''
  const nameEl = node.querySelector<HTMLElement>(
    '.file-name-responsive, span.overflow-hidden.whitespace-nowrap[title]',
  )
  const title = nameEl?.getAttribute('title')?.trim()
  if (title) return title
  const text = nameEl?.textContent?.trim()
  if (text) return text
  return ''
}

/** 压缩包判定：文件名后缀为主，图标为兜底（115 有些视图不显示扩展名） */
export function isArchiveNode(node: HTMLElement | null | undefined): boolean {
  if (!node) return false
  const name = getNodeFileName(node)
  if (name && isArchiveFileName(name)) return true
  const icon = node.querySelector<HTMLImageElement>('img[src*="/icons/types/"]')?.getAttribute('src') || ''
  return /(zip|rar|7z|tar|gz|tgz|bz2|xz)\.svg/i.test(icon)
}

/** 节点是否文件夹（缩略图是官方文件夹图标） */
export function isFolderNode(node: HTMLElement | null | undefined): boolean {
  return Boolean(node?.querySelector('img[src*="/icons/types/folder"], img[src*="/folder."], img[src*="folder.svg"]'))
}

// ---------------------------------------------------------------------------
// 解压运行时（单例）
// ---------------------------------------------------------------------------

/**
 * 已在跑的卡片集合
 *
 * 网格 / 列表入口是**捕获阶段**监听：必须同步把动作认下来（否则事件继续冒泡到 115 与
 * 「单击打开」代理），所以重入判断、置忙都得在点击那一刻同步完成，不能等
 * `resolveFile` 的 await 回来——那之前 `running` 还是 false，快速双击会并发出两次任务。
 */
const inFlightNodes = new WeakSet<HTMLElement>()

export interface UnarchiveRuntimeOptions {
  doc: Document
  loadFidMap: FidMapLoader
}

/** 从 fid 映射里取 pickCode（切目录只取一次，失败会自己重试） */
async function resolveFile(
  doc: Document,
  loadFidMap: FidMapLoader,
  node: HTMLElement,
): Promise<UnarchiveFile | null> {
  const fid = node.getAttribute('data-file-id') || ''
  if (!fid) return null
  const fileName = getNodeFileName(node)
  if (!fileName || !isArchiveFileName(fileName)) return null

  const cid = readPlaylistCid(doc)
  const known = loadFidMap.peek(cid)?.get(fid)
  if (known) return { fileName, pickCode: known, fileId: fid, parentId: cid }

  const { map } = await loadFidMap(cid)
  const pickCode = map.get(fid)
  if (!pickCode) return null
  return { fileName, pickCode, fileId: fid, parentId: cid }
}

export interface UnarchiveRuntime {
  /** 解单个压缩包（入参是 `[data-file-id]` 节点：列表行或网格卡片均可） */
  runOne: (node: HTMLElement) => Promise<void>
  /** 批量解压（同样接受两类节点） */
  runBatch: (nodes: HTMLElement[]) => Promise<void>
  /** 是否已有任务在跑（入口可据此显示禁用态） */
  isRunning: () => boolean
  /** 卸载：撤掉通知并解开单例 */
  dispose: () => void
}

interface RuntimeState {
  runtime: UnarchiveRuntime
  refs: number
}

const runtimeMap = new WeakMap<Document, RuntimeState>()

/**
 * 取当前文档的解压运行时
 *
 * 列表与网格共用一份（`running` 锁、进度 Toast、密码框都是同一套）；
 * 引用计数归零才真正释放，避免一个视图卸载把另一个视图的入口打死。
 */
export function acquireUnarchiveRuntime(options: UnarchiveRuntimeOptions): UnarchiveRuntime {
  const { doc, loadFidMap } = options
  const existing = runtimeMap.get(doc)
  if (existing) {
    existing.refs += 1
    return existing.runtime
  }

  let running = false
  let runningName = ''

  // 当前可取消的云端任务（新提交 / 接上旧任务后由 API 层回调设置）
  let activeTask: SavedUnarchiveTask | null = null
  let abortController: AbortController | null = null
  let cancelling = false
  let noticePauseUntil = 0

  // 进度检测：解析/解压两阶段分开计时，同一个百分比停留太久时把话说透
  let lastPercent = -1
  let lastPhase: 'parse' | 'extract' | undefined
  let lastChangeAt = 0
  let lastDeliveredCount = -1
  let runStartedAt = 0

  const api = createUnarchiveApi({
    request: archiveRequest,
    askPassword: (fileName, attempt) => askUnarchivePassword(doc, fileName, attempt),
    shouldDeleteArchive: () => getModernSettings().deleteArchiveAfterExtraction,
    onProgress: (_fileName, percent, phase) => {
      if (!running || cancelling || Date.now() < noticePauseUntil) return
      const now = Date.now()
      if (percent !== lastPercent || phase !== lastPhase) {
        lastPercent = percent
        lastPhase = phase
        lastChangeAt = now
      }
      const slow = percent < 100 && now - lastChangeAt > 45000
        ? `\n云端处理较慢（已等待 ${formatWaited(now - runStartedAt)}），可继续等待，也可取消任务`
        : ''
      const stage = phase === 'parse' ? '云端解析' : '云端处理'
      showUnarchiveToast(doc, {
        title: `正在解压：${runningName}`,
        detail: percent >= 100
          // 解析阶段的 100 = 解析完成（预热秒过的包会瞬间报 100），不是收尾
          ? phase === 'parse' ? '解析完成，正在提交解压…' : '正在收尾…'
          : percent > 0
            ? `${stage} ${Math.round(percent)}%${slow}`
            : phase === 'parse' ? '正在推起云端解析…' : `云端已接收任务${slow}`,
        percent,
        action: runningCancelAction(percent),
        duration: 0,
      })
    },
    onTaskSubmitted: saveUnarchiveTask,
    onTaskActive: (task) => {
      activeTask = task
    },
    loadPreviousTask: pickCode => loadUnarchiveTasks()[pickCode] || null,
    checkDelivered: async ({ folderCid, expectedCount }) => {
      if (!expectedCount) return null
      try {
        const params = new URLSearchParams({
          aid: '1',
          cid: folderCid,
          offset: '0',
          limit: '2',
          show_dir: '1',
          format: 'json',
        })
        const json = await archiveRequest<{ count?: number, data?: unknown[] }>(`${ARCHIVE_API_BASE}/files?${params}`)
        const count = json.count ?? json.data?.length ?? 0
        // percent 滞后时，这里给的是唯一可信的落地进度（0 = 还没吐文件，也报一次让用户有底）
        if (running && !cancelling && Date.now() >= noticePauseUntil && count !== lastDeliveredCount && count < expectedCount) {
          lastDeliveredCount = count
          showUnarchiveToast(doc, {
            title: `正在解压：${runningName}`,
            detail: count > 0
              ? `云端进度上报滞后 · 已落地 ${count}/${expectedCount} 个文件`
              : `云端进度上报滞后 · 文件还没开始落地（共 ${expectedCount} 个）`,
            percent: lastPercent,
            action: runningCancelAction(lastPercent),
            duration: 0,
          })
        }
        return count >= expectedCount
      }
      catch {
        return null
      }
    },
  })

  /** 进行中的 Toast 动作：可取消时提供「取消任务」，完成收尾阶段不再给取消入口 */
  function runningCancelAction(percent: number): { label: string, onClick: () => void } | undefined {
    if (!activeTask || cancelling || percent >= 100) return undefined
    return { label: '取消任务', onClick: () => { void confirmAndCancel() } }
  }

  /** 二次确认后取消云端任务：先请求 115 取消成功，再中止本地轮询并移除任务记录 */
  async function confirmAndCancel(): Promise<void> {
    const task = activeTask
    if (!task || cancelling) return

    const confirmed = await confirmCancelUnarchiveTask(doc, task.folderName)
    if (!confirmed || cancelling || activeTask !== task) return

    cancelling = true
    showUnarchiveToast(doc, {
      title: '正在取消解压任务',
      detail: task.folderName,
      percent: lastPercent >= 0 ? lastPercent : 0,
      duration: 0,
    })

    try {
      await api.cancelTask(task.extractId)
      removeUnarchiveTask(task.pickCode)
      if (activeTask === task) {
        abortController?.abort()
        showUnarchiveToast(doc, {
          title: '已取消解压任务',
          detail: task.folderName,
          tone: 'warning',
          duration: 6000,
        })
      }
    }
    catch (error) {
      cancelling = false
      noticePauseUntil = Date.now() + 5000
      showUnarchiveToast(doc, {
        title: '取消任务失败',
        detail: `${task.folderName}\n${error instanceof Error ? error.message : String(error)}`,
        tone: 'error',
        duration: 6000,
      })
    }
  }

  const runOne = async (node: HTMLElement) => {
    if (running || inFlightNodes.has(node)) {
      showUnarchiveToast(doc, { title: '已有解压任务正在运行', detail: '请等当前任务结束', tone: 'warning' })
      return
    }

    // 同步置忙（见 inFlightNodes 注释）：resolveFile 期间再点同一张卡不会再起一份
    inFlightNodes.add(node)
    const file = await resolveFile(doc, loadFidMap, node)
    if (!file) {
      inFlightNodes.delete(node)
      showUnarchiveToast(doc, { title: '暂时拿不到文件标识', detail: '请稍后重试，或刷新页面', tone: 'warning' })
      return
    }

    running = true
    runningName = file.fileName
    activeTask = null
    abortController = new AbortController()
    cancelling = false
    noticePauseUntil = 0
    lastPercent = -1
    lastPhase = undefined
    lastDeliveredCount = -1
    lastChangeAt = Date.now()
    runStartedAt = Date.now()
    showUnarchiveToast(doc, { title: `正在解压：${file.fileName}`, detail: '请不要关闭页面', percent: 0, duration: 0 })

    try {
      const result = await api.unarchiveOne(file, { signal: abortController.signal })
      if (result.ok) syncListAfterUnarchive()
      showUnarchiveToast(doc, {
        title: result.message,
        detail: file.fileName,
        tone: 'success',
        action: { label: '手动刷新', onClick: () => location.reload() },
        duration: 8000,
      })
    }
    catch (error) {
      // 取消成功的 Toast 已经由 confirmAndCancel 展示，这里不要覆盖成「解压失败」
      if (error instanceof UnarchiveCancelledError) return
      showUnarchiveToast(doc, {
        title: '解压失败',
        detail: `${file.fileName}\n${error instanceof Error ? error.message : String(error)}`,
        tone: 'error',
        duration: 9000,
      })
    }
    finally {
      running = false
      runningName = ''
      activeTask = null
      abortController = null
      cancelling = false
      inFlightNodes.delete(node)
    }
  }

  const runBatch = async (nodes: HTMLElement[]) => {
    if (running) {
      showUnarchiveToast(doc, { title: '已有解压任务正在运行', detail: '请等当前任务结束', tone: 'warning' })
      return
    }
    if (nodes.length > MAX_BATCH_UNARCHIVE_FILES) {
      showUnarchiveToast(doc, { title: `一次最多解压 ${MAX_BATCH_UNARCHIVE_FILES} 个`, detail: '请减少勾选数量', tone: 'warning' })
      return
    }

    const files: UnarchiveFile[] = []
    for (const node of nodes) {
      const file = await resolveFile(doc, loadFidMap, node)
      if (file) files.push(file)
    }
    if (!files.length) {
      showUnarchiveToast(doc, { title: '暂时拿不到文件标识', detail: '请稍后重试', tone: 'warning' })
      return
    }

    running = true
    activeTask = null
    abortController = new AbortController()
    cancelling = false
    noticePauseUntil = 0
    lastPercent = -1
    lastPhase = undefined
    lastDeliveredCount = -1
    lastChangeAt = Date.now()
    runStartedAt = Date.now()
    showUnarchiveToast(doc, { title: `准备解压 ${files.length} 个压缩包`, detail: '请保持页面打开', percent: 0, duration: 0 })

    try {
      const results = await api.unarchiveMany(files, { signal: abortController.signal })
      const success = results.filter(item => item.ok).length
      const failed = results.length - success
      if (success > 0) syncListAfterUnarchive()
      const detail = failed
        ? results.filter(item => !item.ok).map(item => `${item.fileName}：${item.message}`).join('\n')
        : '全部完成，列表已同步'
      showUnarchiveToast(doc, {
        title: `解压完成：成功 ${success} 个${failed ? `，失败 ${failed} 个` : ''}`,
        detail,
        tone: success === 0 ? 'error' : failed ? 'warning' : 'success',
        action: { label: '手动刷新', onClick: () => location.reload() },
        duration: 12000,
      })
    }
    catch (error) {
      if (error instanceof UnarchiveCancelledError) return
      showUnarchiveToast(doc, {
        title: '解压失败',
        detail: error instanceof Error ? error.message : String(error),
        tone: 'error',
        duration: 9000,
      })
    }
    finally {
      running = false
      runningName = ''
      activeTask = null
      abortController = null
      cancelling = false
    }
  }

  ensureToastStyle(doc)

  const runtime: UnarchiveRuntime = {
    runOne,
    runBatch,
    isRunning: () => running,
    dispose() {
      const state = runtimeMap.get(doc)
      if (!state || state.runtime !== runtime) return
      state.refs -= 1
      if (state.refs > 0) return
      runtimeMap.delete(doc)
      hideUnarchiveToast(doc)
    },
  }

  runtimeMap.set(doc, { runtime, refs: 1 })
  return runtime
}
