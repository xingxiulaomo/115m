import { isTransientFrameError, wait } from '../../shared/utils'
import { fetchWithTimeout } from '../../lib/promise'

export interface MainWorldTextResponse {
  ok: boolean
  text: string
  error?: string
}

/** 单次 115vod fetch 超时（毫秒）：防止弱网挂起阻塞整个串行队列 */
const VOD_FETCH_TIMEOUT_MS = 20_000

/**
 * 构造注入 MAIN world 的 fetch 函数体。
 * 注入函数必须完全自包含：chrome.scripting.executeScript 会序列化函数体并注入执行，
 * 闭包变量不会保留，故所有依赖（含 withHeaders）都必须作为函数参数随 args 传入。
 */
function createMainWorldFetchFunc() {
  return async (fetchUrl: string, fetchBody: string, requestContentType: string, fetchTimeoutMs: number, withHeaders: boolean) => {
    try {
      const isPost = fetchBody.length > 0
      const options: RequestInit = {
        method: isPost ? 'POST' : 'GET',
        credentials: 'include',
      }
      if (withHeaders) {
        options.headers = {
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest',
        }
      }
      if (isPost) {
        options.headers = {
          ...(options.headers as Record<string, string>),
          'Content-Type': requestContentType,
        }
        options.body = fetchBody
      }
      if (typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function') {
        options.signal = (AbortSignal as any).timeout(fetchTimeoutMs)
      }

      const res = await fetch(fetchUrl, options)
      const text = await res.text()
      return { ok: res.ok, text, status: res.status }
    }
    catch (error) {
      return { ok: false, text: '', status: 0, error: String(error) }
    }
  }
}

const MATCH_115_PAGE_URLS = [
  '*://115.com/*',
  '*://*.115.com/*',
]

const MATCH_115_PLAYER_URLS = [
  '*://115.com/web/lixian/master/video/*',
  '*://*.115.com/web/lixian/master/video/*',
  '*://115.com/players/video/*',
  '*://*.115.com/players/video/*',
]

async function queryTabsByUrls(urls: string[]) {
  const groups = await Promise.all(urls.map(url => chrome.tabs.query({ url })))
  const seen = new Set<number>()

  return groups.flat().filter((tab) => {
    if (!tab.id || seen.has(tab.id)) {
      return false
    }
    seen.add(tab.id)
    return true
  })
}

interface RunIn115MainWorldOptions<TArgs extends unknown[], TResult> {
  sender?: chrome.runtime.MessageSender
  tabId?: number
  frameId?: number
  args: TArgs
  func: (...args: TArgs) => Promise<TResult> | TResult
}

export async function find115TabId(sender?: chrome.runtime.MessageSender): Promise<number | undefined> {
  if (sender?.tab?.id && !sender.tab.discarded) {
    return sender.tab.id
  }
  const tabs = await query115Tabs()
  return tabs.find(tab => tab.id && !tab.discarded)?.id ?? tabs[0]?.id
}

export async function runIn115MainWorld<TArgs extends unknown[], TResult>(
  options: RunIn115MainWorldOptions<TArgs, TResult>,
): Promise<TResult | undefined> {
  const tabId = options.tabId ?? await find115TabId(options.sender)
  if (!tabId) {
    return undefined
  }

  let injected: chrome.scripting.InjectionResult<unknown>[]
  try {
    injected = await chrome.scripting.executeScript({
      target: options.frameId === undefined ? { tabId } : { tabId, frameIds: [options.frameId] },
      world: 'MAIN',
      func: options.func,
      args: options.args,
    })
  }
  catch (error) {
    if (!isTransientFrameError(error)) {
      throw error
    }
    await wait(500)
    injected = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: options.func,
      args: options.args,
    })
  }

  return injected?.[0]?.result as TResult | undefined
}

export async function fetchTextIn115MainWorld(
  sender: chrome.runtime.MessageSender | undefined,
  url: string,
  body?: string,
  contentType?: string,
): Promise<MainWorldTextResponse> {
  const safeBody = body ?? ''

  try {
    const result = await runIn115MainWorld({
      sender,
      args: [url, safeBody, contentType ?? 'application/x-www-form-urlencoded', VOD_FETCH_TIMEOUT_MS, false],
      func: createMainWorldFetchFunc(),
    })

    if (!result) {
      return { ok: false, text: '', error: 'no 115.com tab found' }
    }

    return result as MainWorldTextResponse
  }
  catch (error) {
    return { ok: false, text: '', error: String(error) }
  }
}

export async function query115Tabs() {
  return await queryTabsByUrls(MATCH_115_PAGE_URLS)
}

/**
 * 115.com 域内转码接口 fetch：background 直连 → 115.com 页内同源。
 * 只依赖 115.com 会话，不打开 115vod 页面。
 */
export async function fetchTextIn115Com(
  sender: chrome.runtime.MessageSender | undefined,
  url: string,
  body?: string,
  contentType?: string,
): Promise<MainWorldTextResponse> {
  const direct = await fetchTextDirectVod(url, body, contentType)
  if (direct.ok) return direct

  const mainWorld = await fetchTextIn115MainWorld(sender, url, body, contentType)
  if (mainWorld.ok) return mainWorld

  if (/failed to fetch|load failed/i.test(mainWorld.error || '')) {
    return { ok: false, text: '', error: '115 页面请求失败，请确认已登录 115 后重试' }
  }
  return mainWorld
}

async function fetchTextDirectVod(
  url: string,
  body?: string,
  contentType?: string,
): Promise<MainWorldTextResponse> {
  try {
    const safeBody = body ?? ''
    const isPost = safeBody.length > 0
    const headers: Record<string, string> = {
      Accept: 'application/json, text/javascript, */*; q=0.01',
    }
    if (isPost && contentType) {
      headers['Content-Type'] = contentType
    }

    const response = await fetchWithTimeout(url, {
      method: isPost ? 'POST' : 'GET',
      credentials: 'include',
      headers,
      body: isPost ? safeBody : undefined,
    }, VOD_FETCH_TIMEOUT_MS)
    const text = await response.text()
    return { ok: response.ok, text }
  }
  catch (error) {
    return { ok: false, text: '', error: String(error) }
  }
}

export async function queryPlayerTabs() {
  return await queryTabsByUrls(MATCH_115_PLAYER_URLS)
}

