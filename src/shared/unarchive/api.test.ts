import { describe, expect, it, vi } from 'vitest'
import { createUnarchiveApi, MAX_BATCH_UNARCHIVE_FILES, UnarchiveCancelledError, formatExtractStatus } from './api'
import type { ArchiveRequest, ExtractEntry, UnarchiveFile } from './api'

const FILE: UnarchiveFile = {
  fileName: '相册.zip',
  pickCode: 'pc1',
  fileId: '111',
  parentId: '900',
}

interface MockState {
  /** 让 extract_info 前 N 次抛错，用来模拟加密包 */
  extractInfoFailures?: number
  /** 让进度轮询前 N 次抛错（模拟网络抖动 / 云端查无任务） */
  pollFailures?: number
  /** 让提交解压任务抛错（模拟 115 的「不可并发」拒绝） */
  submitError?: string
  /** 解析预热的 extract_status 序列（不填 = 已解析完成，秒过） */
  parseStatuses?: Array<{ unzip_status?: number, progress?: number }>
  /** 解析状态查询返回空 data（模拟没有解析任务） */
  parseNoStatus?: boolean
  /** extract_info 分页序列（不填 = 单页 a.jpg） */
  entryPages?: Array<{ list: ExtractEntry[], next_marker?: string }>
  /** 解压进度序列 */
  percents?: number[]
  /** 取消任务抛错（模拟云端已结束 / 取消失败） */
  cancelError?: string
  createdAt?: string
  existingFolders?: string[]
}

function makeRequest(state: MockState = {}) {
  const calls: Array<{ url: string, body?: string }> = []
  let extractInfoTries = 0
  let extractInfoPage = 0
  let pollTries = 0
  let parseTries = 0
  let percentIndex = 0

  const request: ArchiveRequest = async <T>(url: string, body?: URLSearchParams): Promise<T> => {
    calls.push({ url, body: body?.toString() })
    const json = (value: unknown) => value as T

    if (url.includes('/files/cancel_extract_task')) {
      if (state.cancelError) throw new Error(state.cancelError)
      return json({ state: true })
    }
    if (url.includes('/files/add_extract_file?')) {
      pollTries += 1
      if (state.pollFailures && pollTries <= state.pollFailures) throw new Error('任务不存在')
      const percents = state.percents ?? [0, 45, 100]
      const percent = percents[Math.min(percentIndex, percents.length - 1)]
      percentIndex += 1
      return json({ data: { percent } })
    }
    if (url.includes('/files/add_extract_file')) {
      if (state.submitError) throw new Error(state.submitError)
      return json({ data: { extract_id: 42 } })
    }
    if (url.includes('/files/extract_info')) {
      extractInfoTries += 1
      if (state.extractInfoFailures && extractInfoTries <= state.extractInfoFailures) {
        // 真实调用方（list-unarchive 的 archiveRequest）会把 state:false 转成异常
        throw new Error('压缩包已加密')
      }
      if (state.entryPages) {
        const page = state.entryPages[Math.min(extractInfoPage, state.entryPages.length - 1)]
        extractInfoPage += 1
        return json({ data: page })
      }
      return json({ data: { list: [{ file_name: 'a.jpg', file_category: 1 }] } })
    }
    if (url.includes('/files/push_extract?')) {
      parseTries += 1
      if (state.parseNoStatus) return json({ data: {} })
      const statuses = state.parseStatuses
      if (statuses?.length) {
        const st = statuses[Math.min(parseTries - 1, statuses.length - 1)]
        return json({ data: { extract_status: st } })
      }
      return json({ data: { extract_status: { unzip_status: 4, progress: 100 } } })
    }
    if (url.includes('/files/push_extract')) {
      return json({ state: true })
    }
    if (url.includes('/files/add')) {
      return json({ cid: state.createdAt ?? '555' })
    }
    if (url.includes('/rb/delete')) {
      return json({ state: true })
    }
    if (url.includes('/files?')) {
      return json({ data: (state.existingFolders ?? []).map(n => ({ n })) })
    }
    return json({})
  }

  return { request, calls }
}

const noSleep = async () => {}

function makeApi(state: MockState = {}, extra: Parameters<typeof createUnarchiveApi>[0] extends infer O
  ? Partial<Omit<O, 'request'>> : never = {}) {
  const { request, calls } = makeRequest(state)
  const api = createUnarchiveApi({ request, sleep: noSleep, ...extra })
  return { api, calls }
}

describe('createUnarchiveApi', () => {
  it('完整走一遍：建文件夹 → 读条目 → 提交 → 轮询到 100', async () => {
    const { api, calls } = makeApi()

    const result = await api.unarchiveOne(FILE)

    expect(result.ok).toBe(true)
    expect(result.message).toBe('解压完成')
    expect(calls.some(c => c.url.includes('/files/add'))).toBe(true)
    expect(calls.some(c => c.url.includes('/files/extract_info'))).toBe(true)
    expect(calls.some(c => c.url.includes('/files/add_extract_file') && c.body?.includes('pc1'))).toBe(true)
  })

  it('目标文件夹重名时自动追加序号', async () => {
    const { api, calls } = makeApi({ existingFolders: ['相册', '相册 (1)'] })

    await api.unarchiveOne(FILE)

    const create = calls.find(c => c.url.includes('/files/add') && c.body)
    const name = new URLSearchParams(create?.body ?? '').get('cname')
    expect(name).toBe('相册 (2)')
  })

  it('加密包：问密码 → 校验 → 重新读条目', async () => {
    const askPassword = vi.fn(async () => 'secret')
    const { api, calls } = makeApi({ extractInfoFailures: 1 }, { askPassword })

    const result = await api.unarchiveOne(FILE)

    expect(askPassword).toHaveBeenCalledTimes(1)
    expect(result.ok).toBe(true)
    const push = calls.find(c => c.url.includes('/files/push_extract') && c.body)
    expect(push?.body).toContain('secret')
  })

  it('用户跳过密码：抛错且不建文件夹、不发删除（读条目前置，不留垃圾）', async () => {
    const askPassword = vi.fn(async () => null)
    const { api, calls } = makeApi({ extractInfoFailures: 1 }, { askPassword })

    await expect(api.unarchiveOne(FILE)).rejects.toThrow('压缩包已加密')

    expect(askPassword).toHaveBeenCalledTimes(1)
    expect(calls.some(c => c.url.includes('/files/add'))).toBe(false)
    expect(calls.some(c => c.url.includes('/rb/delete'))).toBe(false)
  })

  it('分卷包直接跳过，不发任何请求', async () => {
    const { api, calls } = makeApi()

    const result = await api.unarchiveOne({ ...FILE, fileName: '大包.part02.rar' })

    expect(result.ok).toBe(false)
    expect(result.message).toContain('分卷')
    expect(calls).toHaveLength(0)
  })

  it('开启删除原包时解压完删掉压缩包', async () => {
    const { api, calls } = makeApi({}, { shouldDeleteArchive: () => true })

    const result = await api.unarchiveOne(FILE)

    expect(result.message).toContain('原压缩包已移入回收站')
    expect(result.archiveDeleted).toBe(true)
    const del = calls.find(c => c.url.includes('/rb/delete') && c.body)
    expect(del?.body).toContain('111')
  })

  it('解压前先预热解析：未启动时 POST 启动，解析没完成不提交任务，解析进度走 parse 相位', async () => {
    const onProgress = vi.fn()
    const { api, calls } = makeApi({
      parseStatuses: [
        { unzip_status: 0, progress: 0 },
        { unzip_status: 1, progress: 30 },
        { unzip_status: 4, progress: 100 },
      ],
    }, { onProgress })

    const result = await api.unarchiveOne(FILE)

    expect(result.message).toBe('解压完成')
    // 首次 GET 发现未启动 → POST push_extract 启动解析，之后才读 extract_info
    const warmIdx = calls.findIndex(c => c.url.includes('/files/push_extract') && c.body)
    const infoIdx = calls.findIndex(c => c.url.includes('/files/extract_info'))
    expect(warmIdx).toBeGreaterThanOrEqual(0)
    expect(warmIdx < infoIdx).toBe(true)
    expect(onProgress).toHaveBeenCalledWith('相册.zip', 30, 'parse')
    expect(onProgress).toHaveBeenCalledWith('相册.zip', 0, 'extract')
  })

  it('解析状态拿不到：预热不阻塞，照常走完整流程', async () => {
    const { api } = makeApi({ parseNoStatus: true })

    const result = await api.unarchiveOne(FILE)

    expect(result.message).toBe('解压完成')
  })

  it('加密包：解析状态 6 就直接要密码，提交 secret 后继续，不再傻等超时', async () => {
    const askPassword = vi.fn(async () => 'secret')
    const onProgress = vi.fn()
    const { api, calls } = makeApi({
      parseStatuses: [
        { unzip_status: 6, progress: 0 },
        { unzip_status: 4, progress: 100 },
      ],
    }, { askPassword, onProgress })

    const result = await api.unarchiveOne(FILE)

    expect(result.ok).toBe(true)
    expect(askPassword).toHaveBeenCalledTimes(1)
    const push = calls.find(c => c.url.includes('/files/push_extract') && c.body)
    expect(push?.body).toContain('secret')
    const pushIdx = calls.findIndex(c => c.url.includes('/files/push_extract') && c.body)
    const infoIdx = calls.findIndex(c => c.url.includes('/files/extract_info'))
    expect(pushIdx).toBeGreaterThanOrEqual(0)
    expect(pushIdx < infoIdx).toBe(true)
    expect(onProgress).toHaveBeenCalledWith('相册.zip', 100, 'parse')
  })

  it('加密包：用户跳过密码立即报「压缩包已加密」，不建文件夹', async () => {
    const askPassword = vi.fn(async () => null)
    const { api, calls } = makeApi({
      parseStatuses: [{ unzip_status: 6, progress: 0 }],
    }, { askPassword })

    await expect(api.unarchiveOne(FILE)).rejects.toThrow('压缩包已加密')

    expect(calls.some(c => c.url.includes('/files/add') && !c.url.includes('extract'))).toBe(false)
    expect(calls.some(c => c.url.includes('/files/extract_info'))).toBe(false)
  })

  it('不支持的压缩格式：status=7 立即报错，不拖到超时', async () => {
    const { api, calls } = makeApi({
      parseStatuses: [{ unzip_status: 7, progress: 0 }],
    })

    await expect(api.unarchiveOne(FILE)).rejects.toThrow('不支持此压缩格式')
    expect(calls.some(c => c.url.includes('/files/extract_info'))).toBe(false)
    expect(calls.some(c => c.url.includes('/files/add') && !c.url.includes('extract'))).toBe(false)
  })

  it('云端准备失败：启动后仍为 status=2/3 立即报错', async () => {
    const { api, calls } = makeApi({
      parseStatuses: [
        { unzip_status: 3, progress: 0 },
        { unzip_status: 2, progress: 0 },
      ],
    })

    await expect(api.unarchiveOne(FILE)).rejects.toThrow('云端解压准备失败')
    // 首次 status=3 需要 POST 启动；启动后 status=2 判失败
    expect(calls.filter(c => c.url.includes('/files/push_extract') && c.body)).toHaveLength(1)
    expect(calls.some(c => c.url.includes('/files/extract_info'))).toBe(false)
  })

  it('压缩包条目分页：按 next_marker 读全并全部提交', async () => {
    const { api, calls } = makeApi({
      entryPages: [
        { list: [{ file_name: 'a.jpg', file_category: 1 }], next_marker: 'm2' },
        { list: [{ file_name: 'b.jpg', file_category: 1 }] },
      ],
    })

    const result = await api.unarchiveOne(FILE)

    expect(result.ok).toBe(true)
    const infoCalls = calls.filter(c => c.url.includes('/files/extract_info'))
    expect(infoCalls).toHaveLength(2)
    expect(infoCalls[0].url).not.toContain('next_marker')
    expect(infoCalls[1].url).toContain('next_marker=m2')
    const submit = calls.find(c => c.url.includes('/files/add_extract_file') && c.body)
    expect(submit?.body).toContain('a.jpg')
    expect(submit?.body).toContain('b.jpg')
  })

  it('压缩包条目分页标记重复：报错防死循环', async () => {
    const { api } = makeApi({
      entryPages: [
        { list: [{ file_name: 'a.jpg', file_category: 1 }], next_marker: 'm2' },
        { list: [{ file_name: 'b.jpg', file_category: 1 }], next_marker: 'm2' },
      ],
    })

    await expect(api.unarchiveOne(FILE)).rejects.toThrow('分页重复')
  })

  it('没有 fileId 时回退查目录拿 fid', async () => {
    const { request, calls } = makeRequest()
    const original = request
    const api = createUnarchiveApi({
      request: (async <T>(url: string, body?: URLSearchParams): Promise<T> => {
        if (url.includes('/files?') && !url.includes('/files/add')) {
          return { data: [{ pc: 'pc1', fid: '777' }] } as T
        }
        return original<T>(url, body)
      }) as ArchiveRequest,
      sleep: noSleep,
      shouldDeleteArchive: () => true,
    })

    await api.unarchiveOne({ fileName: '相册.zip', pickCode: 'pc1', parentId: '900' })

    const del = calls.find(c => c.url.includes('/rb/delete') && c.body)
    expect(del?.body).toContain('777')
  })

  it('提交成功即记录任务（extract_id / 目标文件夹 / 条目数）', async () => {
    const onTaskSubmitted = vi.fn()
    const { api } = makeApi({}, { onTaskSubmitted })

    await api.unarchiveOne(FILE)

    expect(onTaskSubmitted).toHaveBeenCalledWith(expect.objectContaining({
      pickCode: 'pc1',
      extractId: '42',
      folderCid: '555',
      expectedCount: 1,
      fileId: '111',
      parentId: '900',
    }))
  })

  it('进度停滞但文件已落地：交付校验兜底判完成', async () => {
    const checkDelivered = vi.fn(async () => true)
    const { api, calls } = makeApi({ percents: [20] }, { checkDelivered })

    const result = await api.unarchiveOne(FILE)

    expect(result.message).toBe('解压完成')
    expect(checkDelivered).toHaveBeenCalled()
    // 交付校验是停滞 10 轮后才开始穿插的，前面的轮次是真实等待
    expect(calls.filter(c => c.url.includes('/files/add_extract_file?')).length).toBeGreaterThanOrEqual(11)
  })

  it('开启删除原包但解压结果未能确认：保留原包不删', async () => {
    const { api, calls } = makeApi({}, { shouldDeleteArchive: () => true, checkDelivered: async () => false })

    const result = await api.unarchiveOne(FILE)

    expect(result.message).toContain('原包未删除')
    expect(calls.some(c => c.url.includes('/rb/delete') && c.body)).toBe(false)
  })

  it('中断后重试：接上云端任务收尾，不重建文件夹、不重复提交', async () => {
    const { api, calls } = makeApi({ percents: [100] }, {
      shouldDeleteArchive: () => true,
      loadPreviousTask: () => ({
        pickCode: 'pc1', extractId: '42', folderCid: '555', folderName: '相册', expectedCount: 1,
      }),
      checkDelivered: async () => true,
    })

    const result = await api.unarchiveOne(FILE)

    expect(result.ok).toBe(true)
    expect(result.message).toContain('已接上之前的解压任务')
    expect(result.message).toContain('原压缩包已移入回收站')
    expect(result.archiveDeleted).toBe(true)
    // 不建文件夹、不重新读条目、不重新提交（提交是带 body 的 POST）
    expect(calls.some(c => c.url.includes('/files/add') && c.body)).toBe(false)
    expect(calls.some(c => c.url.includes('/files/extract_info'))).toBe(false)
    const del = calls.find(c => c.url.includes('/rb/delete') && c.body)
    expect(del?.body).toContain('111')
  })

  it('接上时云端仍在解压：接管进度等待到完成', async () => {
    const onProgress = vi.fn()
    const { api } = makeApi({ percents: [40, 100] }, {
      onProgress,
      loadPreviousTask: () => ({
        pickCode: 'pc1', extractId: '42', folderCid: '555', folderName: '相册', expectedCount: 1,
      }),
      checkDelivered: async () => true,
    })

    const result = await api.unarchiveOne(FILE)

    expect(result.message).toBe('已接上之前的解压任务：解压完成')
    expect(onProgress).toHaveBeenCalled()
  })

  it('任务记录已失效（云端查无）：回退全新流程', async () => {
    const { api, calls } = makeApi({ pollFailures: 1 }, {
      loadPreviousTask: () => ({
        pickCode: 'pc1', extractId: '42', folderCid: '555', folderName: '相册', expectedCount: 1,
      }),
    })

    const result = await api.unarchiveOne(FILE)

    expect(result.message).toBe('解压完成')
    expect(calls.some(c => c.url.includes('/files/extract_info'))).toBe(true)
  })

  it('重复提交被 115 拒绝：报错带「不可并发」提示，并清掉刚建的空文件夹', async () => {
    const { api, calls } = makeApi({ submitError: '已有相同的解压任务在执行' })

    await expect(api.unarchiveOne(FILE)).rejects.toThrow('不可并发')

    expect(calls.some(c => c.url.includes('/rb/delete') && c.body)).toBe(true)
  })

  it('cancelTask 调用 115 取消接口并带 extract_id', async () => {
    const { api, calls } = makeApi()

    await api.cancelTask('42')

    const cancel = calls.find(c => c.url.includes('/files/cancel_extract_task'))
    expect(cancel?.body).toContain('extract_id=42')
  })

  it('取消后 abort：立刻停止轮询并清理空文件夹', async () => {
    const controller = new AbortController()
    let aborted = false
    const { api, calls } = makeApi({}, {
      onProgress: (_fileName, _percent, phase) => {
        if (phase === 'extract' && !aborted) {
          aborted = true
          controller.abort()
        }
      },
    })

    await expect(api.unarchiveOne(FILE, { signal: controller.signal }))
      .rejects.toBeInstanceOf(UnarchiveCancelledError)

    expect(calls.some(c => c.url.includes('/files/add_extract_file?'))).toBe(true)
    // 取消后把刚建的空文件夹清掉，不留垃圾
    expect(calls.some(c => c.url.includes('/rb/delete') && c.body)).toBe(true)
  })

  it('onTaskActive 在提交成功后回调当前任务（供 UI 取消）', async () => {
    const onTaskActive = vi.fn()
    const { api } = makeApi({}, { onTaskActive })

    await api.unarchiveOne(FILE)

    expect(onTaskActive).toHaveBeenCalledWith(expect.objectContaining({
      pickCode: 'pc1',
      extractId: '42',
      folderName: '相册',
    }))
  })

  it('轮询网络抖动：连续失败几次不中断，恢复后照常完成', async () => {
    const { api } = makeApi({ pollFailures: 3 })

    const result = await api.unarchiveOne(FILE)

    expect(result.message).toBe('解压完成')
  })

  it('轮询到超时：不报错，提示任务已记住可接上', async () => {
    const { api } = makeApi({ percents: [20] }, { checkDelivered: async () => false })

    const result = await api.unarchiveOne(FILE)

    expect(result.ok).toBe(true)
    expect(result.message).toContain('已记住任务')
    expect(result.message).toContain('接上')
  })

  it('批量：逐个跑，失败不影响后面的', async () => {
    const { api } = makeApi()
    const results = await api.unarchiveMany([
      { ...FILE, fileName: 'a.zip' },
      { ...FILE, fileName: 'b.part02.rar' },
      { ...FILE, fileName: 'c.rar' },
    ])

    expect(results).toHaveLength(3)
    expect(results[0].ok).toBe(true)
    expect(results[1].ok).toBe(false)
    expect(results[2].ok).toBe(true)
  })

  it('批量上限与旧版一致', () => {
    expect(MAX_BATCH_UNARCHIVE_FILES).toBe(20)
  })

  it('unarchiveMany 同目录批量解压只拉取 1 次目录列表并连续避重名', async () => {
    const { api, calls } = makeApi()
    const results = await api.unarchiveMany([
      { ...FILE, pickCode: 'pc1', fileId: '1', fileName: '相册.zip' },
      { ...FILE, pickCode: 'pc2', fileId: '2', fileName: '相册.rar' },
      { ...FILE, pickCode: 'pc3', fileId: '3', fileName: '相册.7z' },
    ])

    expect(results.every(r => r.ok)).toBe(true)
    const listCalls = calls.filter(c => c.url.includes('/files?') && !c.url.includes('/files/add'))
    expect(listCalls).toHaveLength(1)

    const createdNames = calls
      .filter(c => c.url.includes('/files/add') && !c.url.includes('extract') && c.body)
      .map(c => new URLSearchParams(c.body!).get('cname'))
    expect(createdNames).toEqual(['相册', '相册 (1)', '相册 (2)'])
  })
})

describe('formatExtractStatus', () => {
  it('三种状态文案', () => {
    expect(formatExtractStatus(0)).toContain('已接收')
    expect(formatExtractStatus(66)).toContain('66%')
    expect(formatExtractStatus(100)).toContain('收尾')
  })
})
