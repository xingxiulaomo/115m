// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initModernListScroll, loadScrollMap, saveScrollMap } from './list-scroll'

/** jsdom 没有布局，scrollHeight / clientHeight 需要按场景手工钉值 */
function mockMetrics(box: HTMLElement, scrollHeight: number, clientHeight: number) {
  Object.defineProperty(box, 'scrollHeight', { value: scrollHeight, configurable: true })
  Object.defineProperty(box, 'clientHeight', { value: clientHeight, configurable: true })
}

function buildListBox(): HTMLElement {
  const box = document.createElement('div')
  box.className = 'file-list-wrap'
  document.body.appendChild(box)
  return box
}

/** 走 MutationObserver 通道通知一次（模拟 SPA 导航重渲染） */
function pokeMutation() {
  const poke = document.createElement('div')
  document.body.appendChild(poke)
  poke.remove()
}

/** 复刻面包屑条：段包装的直接文本以 / 开头（分隔符是文本节点），是识别签名 */
function buildBreadcrumb(): HTMLElement {
  const strip = document.createElement('div')
  strip.className = 'flex items-center gap-2 overflow-hidden flex-nowrap'
  strip.innerHTML = `
    <div class="flex items-center gap-2 flex-shrink-0"><button>根目录</button></div>
    <div class="flex items-center gap-2 flex-shrink-0">/存储<button>存储</button></div>
    <div class="flex items-center gap-2 flex-shrink-0">/视频<button>视频</button></div>`
  document.body.appendChild(strip)
  return strip
}

const clickEl = (el: Element) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }))

const wait = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms))

describe('新版列表滚动位置记忆', () => {
  let box: HTMLElement
  let dispose: (() => void) | null = null

  beforeEach(() => {
    document.body.innerHTML = ''
    sessionStorage.clear()
    window.history.replaceState({}, '', '/storage/allfiles?cid=C1')
    box = buildListBox()
    mockMetrics(box, 2000, 600)
  })

  afterEach(() => {
    dispose?.()
    dispose = null
  })

  it('滚动事件按当时 URL 的 cid 持续落账，合并写入 sessionStorage', async () => {
    dispose = initModernListScroll(document, { flushDelayMs: 10 })
    box.scrollTop = 500
    box.dispatchEvent(new Event('scroll'))
    await wait(40)

    expect(loadScrollMap(sessionStorage).get('C1')).toBe(500)
  })

  it('切目录后旧目录位置保留；面包屑点击返回才恢复', async () => {
    dispose = initModernListScroll(document, { flushDelayMs: 10 })
    // 在 C1 滚到 500
    box.scrollTop = 500
    box.dispatchEvent(new Event('scroll'))
    await wait(40)

    // 导航到 C2：原生把滚动条复位为 0（复刻原生行为）
    window.history.replaceState({}, '', '/storage/allfiles?cid=C2')
    pokeMutation()
    await wait(40)
    box.scrollTop = 0
    box.dispatchEvent(new Event('scroll'))
    await wait(40)
    expect(loadScrollMap(sessionStorage).get('C1')).toBe(500)

    // 没有面包屑点击（模拟点文件夹进入 C1）：不恢复，保持顶部
    window.history.replaceState({}, '', '/storage/allfiles?cid=C1')
    pokeMutation()
    await wait(80)
    expect(box.scrollTop).toBe(0)

    // 面包屑点击返回 C1：恢复 500
    const strip = buildBreadcrumb()
    window.history.replaceState({}, '', '/storage/allfiles?cid=C2')
    pokeMutation()
    await wait(40)
    clickEl(strip.querySelector('button')!)
    window.history.replaceState({}, '', '/storage/allfiles?cid=C1')
    pokeMutation()
    await wait(80)
    expect(box.scrollTop).toBe(500)
  })

  it('进入没有记忆的新目录：不干预，保持顶部', async () => {
    dispose = initModernListScroll(document, { flushDelayMs: 10 })
    box.scrollTop = 500
    box.dispatchEvent(new Event('scroll'))
    await wait(40)

    window.history.replaceState({}, '', '/storage/allfiles?cid=C2')
    pokeMutation()
    await wait(40)
    // 原生把滚动条复位为 0（jsdom 无布局，需手动复刻）
    box.scrollTop = 0
    box.dispatchEvent(new Event('scroll'))
    await wait(80)
    // 扩展没有 C2 的记忆，不会去动滚动条
    expect(box.scrollTop).toBe(0)
  })

  it('整页加载（F5）后恢复当前目录的位置', async () => {
    saveScrollMap(new Map([['C1', 500]]), sessionStorage)
    dispose = initModernListScroll(document, { flushDelayMs: 10 })
    await wait(80)
    expect(box.scrollTop).toBe(500)
  })

  it('原生单跳归零不覆盖旧记忆（用户滚动必然逐帧经过中间值）', async () => {
    dispose = initModernListScroll(document, { flushDelayMs: 10 })
    box.scrollTop = 500
    box.dispatchEvent(new Event('scroll'))
    // 原生切目录复位：一帧内直接归 0
    box.scrollTop = 0
    box.dispatchEvent(new Event('scroll'))
    await wait(40)
    expect(loadScrollMap(sessionStorage).get('C1')).toBe(500)
  })

  it('落位后原生迟到复位归 0：守护窗口内重新落位', async () => {
    saveScrollMap(new Map([['C1', 500]]), sessionStorage)
    dispose = initModernListScroll(document, { restoreTimeoutMs: 1000, flushDelayMs: 10 })
    await wait(80)
    expect(box.scrollTop).toBe(500)
    // 模拟原生迟到的「回顶」复位
    box.scrollTop = 0
    box.dispatchEvent(new Event('scroll'))
    await wait(80)
    expect(box.scrollTop).toBe(500)
  })

  it('目录内容变短：超时后钳到能到的最大位置', async () => {
    saveScrollMap(new Map([['C3', 5000]]), sessionStorage)
    window.history.replaceState({}, '', '/storage/allfiles?cid=C3')
    mockMetrics(box, 1000, 600)
    dispose = initModernListScroll(document, { restoreTimeoutMs: 80, flushDelayMs: 10 })
    await wait(200)
    expect(box.scrollTop).toBe(400)
  })

  it('等待数据期间用户自己滚动了：放弃干预', async () => {
    saveScrollMap(new Map([['C4', 800]]), sessionStorage)
    window.history.replaceState({}, '', '/storage/allfiles?cid=C4')
    mockMetrics(box, 600, 600) // 数据未到位：不可滚
    dispose = initModernListScroll(document, { restoreTimeoutMs: 500, flushDelayMs: 10 })
    // 数据未到位时用户向下滚了一段（原生钳到 0，这里模拟离开 0 的中间态）
    box.scrollTop = 120
    box.dispatchEvent(new Event('scroll'))
    await wait(120)
    mockMetrics(box, 3000, 600) // 数据随后到位
    await wait(600)
    expect(box.scrollTop).toBe(120)
  })

  it('按目录 LRU 上限 100 条，淘汰最旧', async () => {
    dispose = initModernListScroll(document, { flushDelayMs: 10 })
    for (let i = 0; i <= 100; i++) {
      window.history.replaceState({}, '', `/storage/allfiles?cid=K${i}`)
      box.scrollTop = i
      box.dispatchEvent(new Event('scroll'))
    }
    await wait(40)

    const saved = loadScrollMap(sessionStorage)
    expect(saved.size).toBe(100)
    expect(saved.has('K0')).toBe(false)
    expect(saved.get('K100')).toBe(100)
  })

  it('面包屑点击后又点了别处：意图作废，不恢复', async () => {
    saveScrollMap(new Map([['C1', 500]]), sessionStorage)
    window.history.replaceState({}, '', '/storage/allfiles?cid=C2')
    dispose = initModernListScroll(document, { flushDelayMs: 10 })
    await wait(40)

    const strip = buildBreadcrumb()
    // 误点面包屑后又点了列表行（行在列表容器内，绝不能算返回）
    clickEl(strip.querySelector('button')!)
    const row = document.createElement('div')
    row.className = 'file-list-item'
    box.appendChild(row)
    clickEl(row)
    window.history.replaceState({}, '', '/storage/allfiles?cid=C1')
    pokeMutation()
    await wait(80)
    expect(box.scrollTop).toBe(0)
  })

  it('loadScrollMap 容忍坏数据', () => {
    sessionStorage.setItem('m115_modern_scroll_map', '{oops')
    expect(loadScrollMap(sessionStorage).size).toBe(0)
    sessionStorage.setItem('m115_modern_scroll_map', '[["C1","x"],["C2",30]]')
    const map = loadScrollMap(sessionStorage)
    expect(map.size).toBe(1)
    expect(map.get('C2')).toBe(30)
  })

  it('isBreadcrumbClick 命中 .file-list-item 时立即返回 false，不被误判为面包屑', async () => {
    const { isBreadcrumbClick } = await import('./list-scroll')
    const fakeWrap = document.createElement('div')
    fakeWrap.innerHTML = '<div>/假</div><div>/面包</div><div>/屑</div>'
    const row = document.createElement('div')
    row.className = 'file-list-item'
    const child = document.createElement('span')
    row.appendChild(child)
    fakeWrap.appendChild(row)
    document.body.appendChild(fakeWrap)

    expect(isBreadcrumbClick(child)).toBe(false)
  })
})
