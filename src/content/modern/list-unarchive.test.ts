// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initModernListUnarchive, isArchiveRow } from './list-unarchive'
import type { FidMapLoader } from './list-fid-map'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function makeFidMap(pairs: Array<[string, string]>): FidMapLoader {
  const map = new Map(pairs)
  return Object.assign(
    async () => ({ map, retryIn: 0 }),
    { peek: () => map },
  ) as FidMapLoader
}

/** 一行：文件名 + 悬浮菜单（原生结构：外层悬停容器 → 白底按钮组 → relative + button） */
function makeRow(fid: string, name: string, icon = 'zip', checked = false): HTMLElement {
  const row = document.createElement('div')
  row.className = 'file-list-item'
  row.setAttribute('data-file-id', fid)
  row.innerHTML = `
    <input type="checkbox" ${checked ? 'checked' : ''}>
    <img src="https://115.com/icons/types/${icon}.svg" alt="">
    <div class="file-name-responsive" title="${name}">${name}</div>
    <div class="group-hover:flex">
      <div class="flex items-center bg-white">
        <div class="relative flex items-center"><button type="button"><svg></svg><span>下载</span></button><div></div></div>
        <div class="relative flex items-center"><button type="button"><svg></svg><span>分享</span></button></div>
      </div>
    </div>
  `
  return row
}

/** 勾选后的顶部批量条 */
function makeBatchBar(): HTMLElement {
  const bar = document.createElement('div')
  bar.className = 'absolute top-0 left-0 right-0 bg-white z-10'
  bar.innerHTML = `
    <div class="flex items-center px-5 py-1">
      <div class="flex items-center flex-shrink-0 mr-2"><span>已选中 1 项</span></div>
      <div class="flex items-center bg-white overflow-hidden">
        <div class="relative flex items-center"><button type="button"><svg></svg><span>下载</span></button></div>
        <div class="relative flex items-center"><button type="button"><svg></svg><span>分享</span></button></div>
      </div>
      <button type="button">取消</button>
    </div>
  `
  return bar
}

/** 网格卡片：勾选框在 `.group > div.absolute.z-20` 里，文件名在文字区 span 上 */
function makeGridCard(fid: string, name: string, icon = 'zip', checked = false): HTMLElement {
  const card = document.createElement('div')
  card.className = 'file-grid-item'
  card.setAttribute('data-file-id', fid)
  card.innerHTML = `
    <div class="group relative cursor-pointer">
      <div class="absolute z-20"><input type="checkbox" ${checked ? 'checked' : ''}></div>
      <div class="drag-handle absolute z-20"></div>
      <div class="flex justify-center"><div class="relative"><img src="https://115.com/icons/types/${icon}.svg" alt=""></div></div>
      <div class="text-center">
        <div><div style="max-width:118px"><span class="overflow-hidden whitespace-nowrap" title="${name}">${name}</span></div></div>
      </div>
    </div>
  `
  return card
}

function mockChrome(): void {
  const sendMessage = vi.fn(async (message: { type?: string, data?: { url?: string } }) => {
    const url = message?.data?.url || ''
    const reply = (value: unknown) => ({ ok: true, status: 200, text: JSON.stringify(value) })

    if (url.includes('/files/add_extract_file?')) return reply({ data: { percent: 100 } })
    if (url.includes('/files/add_extract_file')) return reply({ data: { extract_id: 7 } })
    if (url.includes('/files/extract_info')) return reply({ data: { list: [{ file_name: 'a.jpg', file_category: 1 }] } })
    if (url.includes('/files/add')) return reply({ cid: '9001' })
    if (url.includes('/rb/delete')) return reply({ state: true })
    if (url.includes('/files?')) return reply({ data: [] })
    return reply({})
  })
  vi

    .stubGlobal('chrome', { runtime: { sendMessage } })
}

beforeEach(() => {
  document.body.innerHTML = ''
  globalThis.localStorage?.clear?.()
  window.history.replaceState({}, '', '/storage/allfiles?cid=800')
  mockChrome()
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('isArchiveRow', () => {
  it('按文件名后缀识别压缩包', () => {
    expect(isArchiveRow(makeRow('1', '照片.zip'))).toBe(true)
    expect(isArchiveRow(makeRow('2', '备份.rar'))).toBe(true)
    expect(isArchiveRow(makeRow('3', '普通文件.txt', 'txt'))).toBe(false)
  })

  it('扩展名被隐藏时按类型图标兜底', () => {
    const row = makeRow('4', '没有后缀的文件名', '7z')
    expect(isArchiveRow(row)).toBe(true)
  })
})

describe('initModernListUnarchive', () => {
  it('压缩包行的悬浮菜单最左多出「解压」', async () => {
    const row = makeRow('1', '照片.zip')
    document.body.appendChild(row)
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1']]) })
    await wait(80)

    const group = document.querySelector('.flex.items-center.bg-white') as HTMLElement
    const first = group.firstElementChild as HTMLElement
    expect(first.getAttribute('data-m115-unarchive')).toBe('1')
    expect(first.querySelector('span')?.textContent).toBe('解压')

    dispose()
  })

  it('非压缩包行不注入', async () => {
    document.body.appendChild(makeRow('2', '普通文件.txt', 'txt'))
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['2', 'pc2']]) })
    await wait(80)

    expect(document.querySelector('[data-m115-unarchive]')).toBeNull()
    dispose()
  })

  it('点击「解压」走完整流程并提示完成', async () => {
    document.body.appendChild(makeRow('1', '照片.zip'))
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1']]) })
    await wait(80)

    const button = document.querySelector('[data-m115-unarchive] button') as HTMLElement
    button.click()
    await wait(200)

    const toast = document.getElementById('m115-unarchive-toast')
    expect(toast?.textContent).toContain('解压完成')

    const calls = (chrome.runtime.sendMessage as unknown as { mock: { calls: unknown[][] } }).mock.calls
    const urls = calls.map(([arg]) => String((arg as { data?: { url?: string } })?.data?.url || ''))
    expect(urls.some(u => u.includes('/files/extract_info'))).toBe(true)
    expect(urls.some(u => u.includes('/files/add_extract_file'))).toBe(true)

    dispose()
  })

  it('勾选压缩包后顶部批量条出现「批量解压」', async () => {
    document.body.appendChild(makeRow('1', '照片.zip', 'zip', true))
    document.body.appendChild(makeBatchBar())
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1']]) })
    await wait(80)

    const entry = document.getElementById('m115-modern-batch-unarchive')
    expect(entry).not.toBeNull()
    expect(entry?.querySelector('span')?.textContent).toBe('批量解压')

    dispose()
  })

  it('没有勾选时不显示批量入口', async () => {
    document.body.appendChild(makeRow('1', '照片.zip'))
    document.body.appendChild(makeBatchBar())
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1']]) })
    await wait(80)

    expect(document.getElementById('m115-modern-batch-unarchive')).toBeNull()
    dispose()
  })

  it('勾选非压缩包（普通文件 / 文件夹）时不显示批量入口', async () => {
    document.body.appendChild(makeRow('2', '普通文件.txt', 'txt', true))
    document.body.appendChild(makeRow('3', '一个文件夹', 'folder', true))
    document.body.appendChild(makeBatchBar())
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['2', 'pc2']]) })
    await wait(80)

    expect(document.getElementById('m115-modern-batch-unarchive')).toBeNull()
    dispose()
  })

  it('文件夹 + 压缩包混选时不显示批量入口', async () => {
    document.body.appendChild(makeRow('1', '照片.zip', 'zip', true))
    document.body.appendChild(makeRow('3', '一个文件夹', 'folder', true))
    document.body.appendChild(makeBatchBar())
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1']]) })
    await wait(80)

    expect(document.getElementById('m115-modern-batch-unarchive')).toBeNull()
    dispose()
  })

  it('勾选的全是压缩包才显示批量入口', async () => {
    document.body.appendChild(makeRow('1', '照片.zip', 'zip', true))
    document.body.appendChild(makeRow('4', '备份.rar', 'rar', true))
    document.body.appendChild(makeBatchBar())
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1'], ['4', 'pc4']]) })
    await wait(80)

    expect(document.getElementById('m115-modern-batch-unarchive')).not.toBeNull()
    dispose()
  })

  it('网格卡片多选压缩包，顶部批量条同样出现「批量解压」', async () => {
    document.body.appendChild(makeGridCard('1', '照片.zip', 'zip', true))
    document.body.appendChild(makeGridCard('4', '备份.rar', 'rar', true))
    document.body.appendChild(makeBatchBar())
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1'], ['4', 'pc4']]) })
    await wait(80)

    const entry = document.getElementById('m115-modern-batch-unarchive')
    expect(entry).not.toBeNull()
    expect(entry?.querySelector('span')?.textContent).toBe('批量解压')

    dispose()
  })

  it('网格卡片勾选非压缩包（普通文件 / 文件夹）时不显示批量入口', async () => {
    document.body.appendChild(makeGridCard('2', '文档.pdf', 'pdf', true))
    document.body.appendChild(makeGridCard('3', '相册', 'folder', true))
    document.body.appendChild(makeBatchBar())
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['2', 'pc2']]) })
    await wait(80)

    expect(document.getElementById('m115-modern-batch-unarchive')).toBeNull()
    dispose()
  })

  it('网格卡片：文件夹 + 压缩包混选时不显示批量入口', async () => {
    document.body.appendChild(makeGridCard('1', '照片.zip', 'zip', true))
    document.body.appendChild(makeGridCard('3', '相册', 'folder', true))
    document.body.appendChild(makeBatchBar())
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1']]) })
    await wait(80)

    expect(document.getElementById('m115-modern-batch-unarchive')).toBeNull()
    dispose()
  })

  it('网格勾选压缩包后点「批量解压」，提交的是勾选的卡片节点', async () => {
    document.body.appendChild(makeGridCard('1', '照片.zip', 'zip', true))
    document.body.appendChild(makeBatchBar())
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1']]) })
    await wait(80)

    const button = document.querySelector('#m115-modern-batch-unarchive button') as HTMLElement
    expect(button).not.toBeNull()
    button.click()
    await wait(300)

    const calls = (chrome.runtime.sendMessage as unknown as { mock: { calls: unknown[][] } }).mock.calls
    const urls = calls.map(([arg]) => String((arg as { data?: { url?: string } })?.data?.url || ''))
    expect(urls.some(u => u.includes('/files/extract_info'))).toBe(true)

    dispose()
  })

  it('销毁时清掉注入的入口', async () => {
    document.body.appendChild(makeRow('1', '照片.zip'))
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1']]) })
    await wait(80)
    expect(document.querySelector('[data-m115-unarchive]')).not.toBeNull()

    dispose()
    expect(document.querySelector('[data-m115-unarchive]')).toBeNull()
  })

  it('虚拟列表行复用更换 data-file-id 时同步显示/隐藏解压按钮', async () => {
    const row = makeRow('1', '照片.zip')
    document.body.appendChild(row)
    const dispose = initModernListUnarchive(document, { loadFidMap: makeFidMap([['1', 'pc1']]) })
    await wait(80)

    const entry = row.querySelector('[data-m115-unarchive]') as HTMLElement
    expect(entry).not.toBeNull()
    expect(entry.style.display).toBe('')

    // React 复用行节点为普通文本文件
    row.setAttribute('data-file-id', '2')
    const nameEl = row.querySelector('.file-name-responsive')!
    nameEl.setAttribute('title', '说明.txt')
    nameEl.textContent = '说明.txt'
    row.querySelector('img')!.src = 'https://115.com/icons/types/txt.svg'
    document.body.appendChild(document.createElement('div'))
    await wait(80)

    expect(entry.style.display).toBe('none')

    // 再次复用回压缩包
    row.setAttribute('data-file-id', '3')
    nameEl.setAttribute('title', '归档.rar')
    nameEl.textContent = '归档.rar'
    row.querySelector('img')!.src = 'https://115.com/icons/types/rar.svg'
    document.body.appendChild(document.createElement('div'))
    await wait(80)

    expect(entry.style.display).toBe('')
    dispose()
  })
})
