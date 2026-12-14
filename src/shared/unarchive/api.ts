/**
 * 115 压缩包解压 · 纯接口层（新旧两版共用）
 *
 * 为什么放在 shared：解压全流程只有「HTTP 调用 + 轮询 + 建/删文件夹」，
 * 与页面版本无关。旧版 115 与新版 115 的核心文件接口是同一个 host
 * （`webapi.115.com/files`，实测新版页面仍在用），所以这套接口对两版都成立。
 * 旧版 `legacy/core/unarchive-actions.ts` 暂保持原样冻结，新版从这里接。
 *
 * 只依赖注入进来的 `request`，不碰 DOM、不碰 chrome.runtime，
 * 因此可在测试里直接喂假响应。
 *
 * 相比旧版多出来的三件事（都不注入就退化为旧版行为）：
 *   - 断点接管：提交成功即记录任务（SavedUnarchiveTask），重试时先接上云端任务
 *     收尾，不重建文件夹、不重复提交——115 的解压任务不可并发、不可中止。
 *   - 三重完成信号：percent ≥ 100 / unzip_status === 4 / 交付校验（目标文件夹
 *     条目数达标），进度停滞时不再干等。
 *   - 删原包前先确认解压结果落地，确认不了不删。
 */

import { isSecondaryVolume, stripArchiveExtension } from '../archive'

/** 一次 webapi 调用：有 body 走 POST，没有走 GET */
export type ArchiveRequest = <T = unknown>(url: string, body?: URLSearchParams) => Promise<T>

export const ARCHIVE_API_BASE = 'https://webapi.115.com'

/**
 * 单次解压轮询预算：前 120 次 × 1.5s（3 分钟）跟进 percent，
 * 之后放慢到 6s 再等 120 次（12 分钟）——同类实现（tang-to-115-assistant）
 * 用 80 次 × 10s ≈ 13 分钟，云端大包解压本来就以分钟计，percent 又常滞后。
 */
const MAX_PROGRESS_CHECKS = 240
const PROGRESS_DELAY_MS = 1500
/** 轮询过半后的放慢倍率 */
const LATE_PHASE_FACTOR = 4
/** 轮询连续失败容忍次数（网络抖动、偶发失败不立刻判死，约 9s） */
const MAX_POLL_ERRORS = 6
/** 进度停滞这么多轮后，开始穿插「交付校验」（约 15s） */
const STAGNANT_CHECK_START = 10
/** 停滞期间每这么多轮查一次交付（约 7.5s 一次） */
const STAGNANT_CHECK_EVERY = 5
/** 批量时两个压缩包之间留出的间隔，避免触发风控 */
export const BATCH_INTERVAL_MS = 600
/** 一次最多解压多少个，与旧版一致 */
export const MAX_BATCH_UNARCHIVE_FILES = 20

export interface UnarchiveFile {
  fileName: string
  pickCode: string
  /** 行元素的 data-file-id，用于解压完删原包 */
  fileId?: string
  /** 压缩包所在目录 cid */
  parentId?: string
}

export interface ExtractEntry {
  file_name?: string
  ico?: string
  file_category?: number
}

export interface UnarchiveResult {
  ok: boolean
  fileName: string
  message: string
  /** 原压缩包是否已按设置移入回收站（调用方据此做列表同步） */
  archiveDeleted?: boolean
}

/**
 * 一次解压任务的云端记录（按 pickCode 存）。
 *
 * 115 的解压任务**不可并发、不可中止**：刷新/关页只会断掉轮询，云端继续跑。
 * 把 extract_id 和目标文件夹记下来，下次点「解压」先接上它收尾，
 * 而不是重复建文件夹、重复提交（重复提交会被服务端拒绝）。
 */
export interface SavedUnarchiveTask {
  pickCode: string
  extractId: string
  /** 解压目标文件夹（解压前我们自己建的） */
  folderCid: string
  folderName: string
  /** 提交的条目数（文件 + 目录），交付校验的预期值 */
  expectedCount: number
  fileId?: string
  parentId?: string
  savedAt?: number
}

export interface UnarchiveApiOptions {
  request: ArchiveRequest
  baseUrl?: string
  /** 需要密码时向用户要密码；返回 null 表示跳过这个文件 */
  askPassword?: (fileName: string, attempt: number) => Promise<string | null>
  sleep?: (ms: number) => Promise<void>
  maxProgressChecks?: number
  progressDelayMs?: number
  /** 解压成功后是否删除原压缩包（由调用方读设置决定） */
  shouldDeleteArchive?: () => boolean
  /**
   * 进度回调，0–100。
   * phase = 'parse'：云端解析阶段（push_extract 的真实进度）；
   * phase = 'extract'：解压落盘阶段（add_extract_file 的 percent，可能滞后）。
   */
  onProgress?: (fileName: string, percent: number, phase?: 'parse' | 'extract') => void
  /**
   * 提交成功后记下任务（新版落 storage，见 SavedUnarchiveTask）。
   * 不注入就没有断点接管能力，行为与旧版一致。
   */
  onTaskSubmitted?: (task: SavedUnarchiveTask) => void
  /** 按 pickCode 找上次的任务记录；没有返回 null */
  loadPreviousTask?: (pickCode: string) => SavedUnarchiveTask | null
  /**
   * 交付校验：目标文件夹条目数是否已达预期（= 解压结果确实全部落地）。
   * 用途有二：进度长期停滞时的兜底完成信号；删原包前的落地确认。
   * 返回 null 表示判断不了（接口失败、预期为 0）。
   */
  checkDelivered?: (task: { folderCid: string, expectedCount: number }) => Promise<boolean | null>
}

export interface UnarchiveApi {
  unarchiveOne: (file: UnarchiveFile) => Promise<UnarchiveResult>
  unarchiveMany: (files: UnarchiveFile[]) => Promise<UnarchiveResult[]>
  readArchiveEntries: (pickCode: string) => Promise<ExtractEntry[]>
}

interface ExtractStatusPayload {
  data?: {
    list?: ExtractEntry[]
    extract_id?: number | string
    percent?: number
    extract_status?: { unzip_status?: number, progress?: number }
  }
  state?: boolean
  message?: string
  code?: number
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** 解压进度文案（与旧版一致） */
export function formatExtractStatus(percent: number): string {
  if (percent >= 100) return '正在收尾，即将完成'
  if (percent > 0) return `云端处理中 ${Math.round(percent)}%`
  return '云端已接收任务，正在处理'
}

/**
 * 建一个不重名的文件夹（同名就追加 (1)(2)…）。
 * 先列目录再建，避免和已有文件夹撞名。
 */
async function createUniqueFolder(
  request: ArchiveRequest,
  base: string,
  parentCid: string,
  baseName: string,
  existingNamesCache?: Map<string, Set<string>>,
): Promise<{ cid: string, name: string }> {
  let existing = existingNamesCache?.get(parentCid)
  if (!existing) {
    const params = new URLSearchParams({
      aid: '1',
      cid: parentCid,
      offset: '0',
      limit: '1150',
      show_dir: '1',
      nf: '',
      qid: '0',
      type: '0',
      source: '',
      format: 'json',
      star: '',
      is_q: '',
      is_share: '',
      r_all: '1',
      o: 'file_name',
      asc: '1',
      cur: '1',
      natsort: '1',
    })
    const listed = await request<{ data?: Array<{ n?: string }> }>(`${base}/files?${params}`)
    existing = new Set((listed.data || []).map(item => item.n || '').filter(Boolean))
    existingNamesCache?.set(parentCid, existing)
  }

  let name = baseName
  let index = 1
  while (existing.has(name)) {
    name = `${baseName} (${index})`
    index += 1
  }

  const body = new URLSearchParams({ pid: parentCid, cname: name })
  const created = await request<{ cid?: string, file_id?: string }>(`${base}/files/add`, body)
  const cid = created.cid || created.file_id
  if (!cid) throw new Error('创建文件夹失败')
  existing.add(name)
  return { cid, name }
}

/** 只拿文件夹的条目总数（count），limit=2 的轻量请求；判断不了返回 null */
async function countFolderItems(
  request: ArchiveRequest,
  base: string,
  cid: string,
): Promise<number | null> {
  try {
    const params = new URLSearchParams({
      aid: '1',
      cid,
      offset: '0',
      limit: '2',
      show_dir: '1',
      format: 'json',
    })
    const list = await request<{ count?: number, data?: unknown[] }>(`${base}/files?${params}`)
    const count = list.count ?? list.data?.length
    return typeof count === 'number' ? count : null
  }
  catch {
    return null
  }
}

/** 解压失败时把刚建的空文件夹清掉，不留垃圾（目录数查不清时不动手，宁可留） */
async function deleteEmptyFolder(
  request: ArchiveRequest,
  base: string,
  parentCid: string,
  folderCid: string,
): Promise<boolean> {
  const count = await countFolderItems(request, base, folderCid)
  if (count === null || count > 0) return false

  const body = new URLSearchParams({ pid: parentCid })
  body.append('fid[0]', folderCid)
  await request(`${base}/rb/delete`, body)
  return true
}

/** 读压缩包内的条目；加密包会失败，由上层走密码流程 */
async function readArchiveEntries(
  request: ArchiveRequest,
  base: string,
  pickCode: string,
): Promise<ExtractEntry[]> {
  const params = new URLSearchParams({
    pick_code: pickCode,
    file_name: '',
    paths: '文件',
    page_count: '999',
  })
  const json = await request<ExtractStatusPayload>(`${base}/files/extract_info?${params}`)
  const list = json.data?.list || []
  if (!list.length) throw new Error('压缩包内容为空或无法读取')
  return list
}

/** 提交密码并等云端校验通过 */
async function unlockWithPassword(
  options: Required<Pick<UnarchiveApiOptions, 'request' | 'sleep'>> & {
    base: string
    pickCode: string
    password: string
    maxChecks: number
    progressDelayMs: number
  },
): Promise<void> {
  const { request, base, pickCode, password, sleep, maxChecks, progressDelayMs } = options
  const body = new URLSearchParams({ pick_code: pickCode, secret: password })
  await request(`${base}/files/push_extract`, body)

  for (let i = 0; i < maxChecks; i++) {
    const json = await request<ExtractStatusPayload>(
      `${base}/files/push_extract?pick_code=${encodeURIComponent(pickCode)}`,
    )
    const status = json.data?.extract_status?.unzip_status
    const progress = json.data?.extract_status?.progress || 0
    if (status === 4 || progress >= 100) return
    await sleep(progressDelayMs)
  }

  throw new Error('密码验证超时，请稍后重试')
}

/**
 * 预热云端解析：先 POST 一把 push_extract（空密码）把解析任务推起来，
 * 再等 extract_status 到 4/100。
 *
 * 为什么要有这步：解压任务提交后 percent 长时间停滞的根因是云端还在
 * 「解析」压缩包（建索引）——参照实现（tang-to-115-assistant）提交解压前
 * 必做同样的预热，解析过的包（二次解压、官方已扫过的）这里秒过，
 * 首次解压的大包则把真实进度在解析阶段就报给用户，而不是卡在假 20%。
 *
 * 非阻塞设计：推不动/查不到状态/超时都直接放行，不让预热挡住主流程。
 */
async function warmArchiveParse(
  request: ArchiveRequest,
  base: string,
  pickCode: string,
  opts: {
    sleep: (ms: number) => Promise<void>
    maxChecks: number
    progressDelayMs: number
    onPercent?: (percent: number) => void
  },
): Promise<void> {
  const { sleep, maxChecks, progressDelayMs, onPercent } = opts

  try {
    await request(`${base}/files/push_extract`, new URLSearchParams({ pick_code: pickCode, secret: '' }))
  }
  catch { /* 无需解析/已加密的包推不动，不拦路 */ }

  for (let i = 0; i < maxChecks; i++) {
    let status: { unzip_status?: number, progress?: number } | undefined
    try {
      const json = await request<ExtractStatusPayload>(
        `${base}/files/push_extract?pick_code=${encodeURIComponent(pickCode)}`,
      )
      status = json.data?.extract_status
    }
    catch {
      return // 查不到状态：可能没有解析任务，直接放行
    }
    if (!status) return

    const progress = status.progress || 0
    onPercent?.(progress)
    if (status.unzip_status === 4 || progress >= 100) return

    await sleep(progressDelayMs)
  }
  // 解析等待超时也不拦路：提交解压任务后云端自己会串行完成
}

/** 提交解压任务，返回 extract_id */
async function submitExtract(
  request: ArchiveRequest,
  base: string,
  file: UnarchiveFile,
  targetCid: string,
  entries: ExtractEntry[],
): Promise<string> {
  const body = new URLSearchParams()
  body.set('pick_code', file.pickCode)
  body.set('to_pid', targetCid)
  body.set('paths', '文件')

  for (const entry of entries) {
    const name = entry.file_name || ''
    if (!name) continue
    const isDir = entry.ico === 'folder' || entry.file_category === 0
    body.append(isDir ? 'extract_dir[]' : 'extract_file[]', name)
  }

  const json = await request<ExtractStatusPayload>(`${base}/files/add_extract_file`, body)
  const extractId = json.data?.extract_id
  if (!extractId) throw new Error('提交解压任务失败')
  return String(extractId)
}

/**
 * 轮询响应里可用的完成信号：percent 到 100，或 unzip_status === 4
 * （密码轮询 push_extract 用的就是这套状态码，兼容 percent 不动的返回）
 */
function readPollStatus(json: ExtractStatusPayload): { percent: number, unzipStatus?: number } {
  return {
    percent: json.data?.percent || 0,
    unzipStatus: json.data?.extract_status?.unzip_status,
  }
}

function isExtractDone(status: { percent: number, unzipStatus?: number }): boolean {
  return status.percent >= 100 || status.unzipStatus === 4
}

/**
 * 轮询解压进度，直到完成或超时
 *
 * 完成信号三重（任一即可）：
 *   1. percent ≥ 100（主信号）
 *   2. unzip_status === 4（状态码兜底）
 *   3. 交付校验：目标文件夹条目数达到预期（进度长期停滞时的实证兜底）
 *
 * 轮询连续失败 MAX_POLL_ERRORS 次以内视为网络抖动，不中断任务。
 */
async function waitExtractDone(
  request: ArchiveRequest,
  base: string,
  extractId: string,
  opts: {
    sleep: (ms: number) => Promise<void>
    maxChecks: number
    progressDelayMs: number
    onPercent?: (percent: number) => void
    checkDelivered?: () => Promise<boolean | null>
  },
): Promise<{ done: boolean, message: string }> {
  const { sleep, maxChecks, progressDelayMs, onPercent, checkDelivered } = opts

  let lastPercent = -1
  let stagnant = 0
  let errors = 0

  for (let i = 0; i < maxChecks; i++) {
    // 前半程跟得紧（percent 正常时几分钟内完成），后半程放慢长等
    const delay = i < maxChecks / 2 ? progressDelayMs : progressDelayMs * LATE_PHASE_FACTOR

    let json: ExtractStatusPayload
    try {
      json = await request<ExtractStatusPayload>(
        `${base}/files/add_extract_file?extract_id=${encodeURIComponent(extractId)}`,
      )
      errors = 0
    }
    catch (error) {
      errors += 1
      if (errors > MAX_POLL_ERRORS) throw error
      await sleep(delay)
      continue
    }

    const status = readPollStatus(json)
    onPercent?.(status.percent)
    if (isExtractDone(status)) return { done: true, message: '解压完成' }

    stagnant = status.percent === lastPercent ? stagnant + 1 : 0
    lastPercent = status.percent

    // 进度长期不动：别干等 percent，隔几轮看一眼目标文件夹是否已经落地
    if (checkDelivered && stagnant >= STAGNANT_CHECK_START && i % STAGNANT_CHECK_EVERY === 0) {
      const delivered = await checkDelivered().catch(() => null)
      if (delivered) return { done: true, message: '解压完成' }
    }

    await sleep(delay)
  }

  // 超时前最后做一次交付校验，别错过「已完成但 percent 不动」的任务
  if (checkDelivered) {
    try {
      if (await checkDelivered()) return { done: true, message: '解压完成' }
    }
    catch { /* 判断不了就按超时处理 */ }
  }

  return {
    done: false,
    message: '任务已提交，云端仍在解压（不可中止）。已记住任务，稍后再点「解压」会自动接上进度并收尾',
  }
}

/** 拿压缩包自己的 fid（行上没有 fileId 时回退查一次目录） */
async function resolveArchiveFileId(
  request: ArchiveRequest,
  base: string,
  file: UnarchiveFile,
  parentCid: string,
): Promise<string | undefined> {
  if (file.fileId) return file.fileId
  try {
    const params = new URLSearchParams({
      aid: '1',
      cid: parentCid,
      offset: '0',
      limit: '1150',
      show_dir: '0',
      format: 'json',
    })
    const json = await request<{ data?: Array<{ pc?: string, fid?: string, file_id?: string }> }>(
      `${base}/files?${params}`,
    )
    const match = (json.data || []).find(entry => entry.pc === file.pickCode)
    return match?.fid || match?.file_id
  }
  catch {
    return undefined
  }
}

async function deleteArchiveFile(
  request: ArchiveRequest,
  base: string,
  parentCid: string,
  fileId: string,
): Promise<void> {
  const body = new URLSearchParams({ pid: parentCid })
  body.append('fid[0]', fileId)
  await request(`${base}/rb/delete`, body)
}


export function createUnarchiveApi(options: UnarchiveApiOptions): UnarchiveApi {
  const {
    request,
    baseUrl = ARCHIVE_API_BASE,
    askPassword,
    sleep = defaultSleep,
    maxProgressChecks = MAX_PROGRESS_CHECKS,
    progressDelayMs = PROGRESS_DELAY_MS,
    shouldDeleteArchive,
    onProgress,
    onTaskSubmitted,
    loadPreviousTask,
    checkDelivered,
  } = options

  /** 读条目；需要密码时向用户要，拿到后重新读 */
  const readEntriesWithPassword = async (file: UnarchiveFile): Promise<ExtractEntry[]> => {
    try {
      return await readArchiveEntries(request, baseUrl, file.pickCode)
    }
    catch (firstError) {
      if (!askPassword) throw firstError

      for (let attempt = 1; attempt <= 2; attempt++) {
        const password = await askPassword(file.fileName, attempt)
        if (password == null) throw firstError

        try {
          await unlockWithPassword({
            request,
            base: baseUrl,
            pickCode: file.pickCode,
            password,
            sleep,
            maxChecks: maxProgressChecks,
            progressDelayMs,
          })
          return await readArchiveEntries(request, baseUrl, file.pickCode)
        }
        catch (passwordError) {
          // 最后一轮仍失败就把错抛出去，让用户看到原因
          if (attempt === 2) throw passwordError
        }
      }
      throw firstError
    }
  }

  /**
   * 接上上次提交的云端任务（刷新/关页中断后的重试路径）。
   *
   * 返回 null 表示接不上（记录失效、云端查无），调用方走全新流程。
   */
  const adoptPreviousTask = async (
    file: UnarchiveFile,
    prev: SavedUnarchiveTask,
    parentCid: string,
  ): Promise<UnarchiveResult | null> => {
    let status: { percent: number, unzipStatus?: number }
    try {
      const json = await request<ExtractStatusPayload>(
        `${baseUrl}/files/add_extract_file?extract_id=${encodeURIComponent(prev.extractId)}`,
      )
      if (json?.state === false) return null
      status = readPollStatus(json)
    }
    catch {
      return null
    }

    const delivered = async (): Promise<boolean | null> => {
      if (!checkDelivered || !prev.expectedCount) return null
      return checkDelivered({ folderCid: prev.folderCid, expectedCount: prev.expectedCount })
    }

    let message: string
    if (isExtractDone(status)) {
      message = '解压完成'
    }
    else {
      // 云端还在解压：接管进度等待，不新建文件夹、不重复提交
      onProgress?.(file.fileName, status.percent, 'extract')
      const wait = await waitExtractDone(request, baseUrl, prev.extractId, {
        sleep,
        maxChecks: maxProgressChecks,
        progressDelayMs,
        onPercent: percent => onProgress?.(file.fileName, percent, 'extract'),
        checkDelivered: delivered,
      })
      if (!wait.done) return { ok: true, fileName: file.fileName, message: wait.message }
      message = wait.message
    }

    // 任务显示完成：再实证一下文件真的落地了。
    // 没落地（用户手动删了输出文件夹等）就当记录失效，重走全新流程。
    const landed = await delivered().catch(() => null)
    if (landed === false) return null

    if (shouldDeleteArchive?.()) {
      try {
        const fileId = file.fileId || prev.fileId
          || await resolveArchiveFileId(request, baseUrl, file, parentCid)
        if (fileId) {
          await deleteArchiveFile(request, baseUrl, parentCid, fileId)
          return { ok: true, archiveDeleted: true, fileName: file.fileName, message: `已接上之前的解压任务：${message}，原压缩包已移入回收站` }
        }
      }
      catch {
        return { ok: true, fileName: file.fileName, message: `已接上之前的解压任务：${message}（原压缩包删除失败）` }
      }
    }

    return { ok: true, fileName: file.fileName, message: `已接上之前的解压任务：${message}` }
  }

  const unarchiveOneWithCache = async (
    file: UnarchiveFile,
    existingNamesCache?: Map<string, Set<string>>,
  ): Promise<UnarchiveResult> => {
    if (isSecondaryVolume(file.fileName)) {
      return { ok: false, fileName: file.fileName, message: '疑似分卷文件，已跳过' }
    }

    const parentCid = file.parentId || readCidFromLocation()

    // 0) 上次提交过任务：先尝试接上——不重建文件夹、不重复提交（解压任务不可并发）
    const prev = loadPreviousTask?.(file.pickCode)
    if (prev?.extractId) {
      const adopted = await adoptPreviousTask(file, prev, parentCid)
      if (adopted) return adopted
    }

    // 0.5) 预热云端解析：把真实进度在解析阶段就报出去，解析过的包这里秒过
    await warmArchiveParse(request, baseUrl, file.pickCode, {
      sleep,
      maxChecks: maxProgressChecks,
      progressDelayMs,
      onPercent: percent => onProgress?.(file.fileName, percent, 'parse'),
    })

    // 1) 读条目（加密包在这里问密码），失败时还没建任何东西，不留垃圾
    const entries = await readEntriesWithPassword(file)
    const expectedCount = entries.filter(entry => (entry.file_name || '').length > 0).length

    const folder = await createUniqueFolder(
      request,
      baseUrl,
      parentCid,
      stripArchiveExtension(file.fileName),
      existingNamesCache,
    )

    try {
      let extractId: string
      try {
        extractId = await submitExtract(request, baseUrl, file, folder.cid, entries)
      }
      catch (error) {
        const deleted = await deleteEmptyFolder(request, baseUrl, parentCid, folder.cid).catch(() => false)
        if (deleted) existingNamesCache?.get(parentCid)?.delete(folder.name)
        // 重复提交会被 115 拒（解压任务不可并发），把出路告诉用户
        const msg = error instanceof Error ? error.message : String(error)
        const hint = /解压|任务|并发/.test(msg)
          ? '（115 的解压任务不可并发；稍后再点「解压」会自动接上云端进度）'
          : ''
        throw new Error(`${msg}${hint}`, { cause: error })
      }

      // 记录任务先行：等待途中刷新/关页，下次点「解压」仍能接上
      onTaskSubmitted?.({
        pickCode: file.pickCode,
        extractId,
        folderCid: folder.cid,
        folderName: folder.name,
        expectedCount,
        fileId: file.fileId,
        parentId: parentCid,
        savedAt: Date.now(),
      })

      const { done, message } = await waitExtractDone(request, baseUrl, extractId, {
        sleep,
        maxChecks: maxProgressChecks,
        progressDelayMs,
        onPercent: percent => onProgress?.(file.fileName, percent, 'extract'),
        checkDelivered: checkDelivered
          ? () => checkDelivered({ folderCid: folder.cid, expectedCount })
          : undefined,
      })

      if (done && shouldDeleteArchive?.()) {
        // 删原包前确认解压结果真的落地了（校验不了的按原样走）
        const confirmed = checkDelivered
          ? await checkDelivered({ folderCid: folder.cid, expectedCount }).catch(() => null)
          : true

        if (confirmed === false) {
          return { ok: true, fileName: file.fileName, message: `${message}（未能确认解压结果，原包未删除）` }
        }

        try {
          const fileId = await resolveArchiveFileId(request, baseUrl, file, parentCid)
          if (fileId) {
            await deleteArchiveFile(request, baseUrl, parentCid, fileId)
            return { ok: true, archiveDeleted: true, fileName: file.fileName, message: `${message}，原压缩包已移入回收站` }
          }
        }
        catch {
          return { ok: true, fileName: file.fileName, message: `${message}（原压缩包删除失败）` }
        }
      }

      return { ok: true, fileName: file.fileName, message }
    }
    catch (error) {
      // 失败时清掉刚建的空文件夹
      const deleted = await deleteEmptyFolder(request, baseUrl, parentCid, folder.cid).catch(() => false)
      if (deleted) existingNamesCache?.get(parentCid)?.delete(folder.name)
      throw error
    }
  }

  const unarchiveOne = (file: UnarchiveFile): Promise<UnarchiveResult> => unarchiveOneWithCache(file)

  const unarchiveMany = async (files: UnarchiveFile[]): Promise<UnarchiveResult[]> => {
    const batchFolderNames = new Map<string, Set<string>>()
    const results: UnarchiveResult[] = []
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      try {
        results.push(await unarchiveOneWithCache(file, batchFolderNames))
      }
      catch (error) {
        results.push({
          ok: false,
          fileName: file.fileName,
          message: error instanceof Error ? error.message : String(error),
        })
      }
      if (i < files.length - 1) await sleep(BATCH_INTERVAL_MS)
    }
    return results
  }

  return {
    unarchiveOne,
    unarchiveMany,
    readArchiveEntries: (pickCode: string) => readArchiveEntries(request, baseUrl, pickCode),
  }
}

function readCidFromLocation(): string {
  try {
    return new URLSearchParams(location.search).get('cid') || '0'
  }
  catch {
    return '0'
  }
}

