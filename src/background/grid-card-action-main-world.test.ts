// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runGridCardActionIn115MainWorld } from './grid-card-action-main-world'

interface MockFiber {
  type?: unknown
  memoizedProps?: Record<string, unknown>
  pendingProps?: Record<string, unknown>
  return?: MockFiber | null
}

function attachFiber(el: Element, fiber: MockFiber, keySuffix = 'test') {
  Object.defineProperty(el, `__reactFiber$${keySuffix}`, {
    value: fiber,
    configurable: true,
    enumerable: true,
    writable: true,
  })
}

function mountCard(fileId: string, props: Record<string, unknown>) {
  const card = document.createElement('div')
  card.className = 'file-grid-item'
  card.setAttribute('data-file-id', fileId)
  const group = document.createElement('div')
  group.className = 'group relative cursor-pointer'
  card.appendChild(group)
  document.body.appendChild(card)
  attachFiber(group, {
    type: 'div',
    memoizedProps: {},
    return: {
      type: { name: 'card' },
      memoizedProps: props,
      return: null,
    },
  })
  return { card, group }
}

describe('runGridCardActionIn115MainWorld', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('delete：找到对应卡片的原生 handlers.on_delete 并以数组调用', () => {
    const file = { fid: 'f1', n: 'a.jpg' }
    const onDelete = vi.fn()
    mountCard('f1', { file, handlers: { on_delete: onDelete } })

    const res = runGridCardActionIn115MainWorld({ action: 'delete', fileId: 'f1' })

    expect(res).toEqual({ ok: true })
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onDelete).toHaveBeenCalledWith([file])
  })

  it('move：找到对应卡片的原生 handlers.on_move 并以数组调用', () => {
    const file = { fid: 'f1', n: 'a.jpg' }
    const onMove = vi.fn()
    mountCard('f1', { file, handlers: { on_move: onMove } })

    const res = runGridCardActionIn115MainWorld({ action: 'move', fileId: 'f1' })

    expect(res).toEqual({ ok: true })
    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onMove).toHaveBeenCalledWith([file])
  })

  it('多张卡片时只命中 data-file-id 对应的那一张', () => {
    const file1 = { fid: 'f1' }
    const file2 = { fid: 'f2' }
    const onDelete1 = vi.fn()
    const onDelete2 = vi.fn()
    mountCard('f1', { file: file1, handlers: { on_delete: onDelete1 } })
    mountCard('f2', { file: file2, handlers: { on_delete: onDelete2 } })

    const res = runGridCardActionIn115MainWorld({ action: 'delete', fileId: 'f2' })

    expect(res).toEqual({ ok: true })
    expect(onDelete1).not.toHaveBeenCalled()
    expect(onDelete2).toHaveBeenCalledWith([file2])
  })

  it('找不到卡片 / 缺少 ID / 缺少删除处理器时返回失败', () => {
    expect(runGridCardActionIn115MainWorld({ action: 'delete', fileId: '' })).toEqual({
      ok: false,
      error: '缺少文件 ID',
    })
    expect(runGridCardActionIn115MainWorld({ action: 'delete', fileId: 'missing' })).toEqual({
      ok: false,
      error: '未找到对应网格卡片',
    })

    mountCard('f1', { file: { fid: 'f1' }, handlers: {} })
    const res = runGridCardActionIn115MainWorld({ action: 'delete', fileId: 'f1' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(/不支持删除/)

    const moveRes = runGridCardActionIn115MainWorld({ action: 'move', fileId: 'f1' })
    expect(moveRes.ok).toBe(false)
    if (!moveRes.ok) expect(moveRes.error).toMatch(/不支持移动/)
  })

  it('卡片没有 fiber 状态时返回失败而不是抛错', () => {
    const card = document.createElement('div')
    card.className = 'file-grid-item'
    card.setAttribute('data-file-id', 'f1')
    card.innerHTML = '<div class="group"></div>'
    document.body.appendChild(card)

    const res = runGridCardActionIn115MainWorld({ action: 'delete', fileId: 'f1' })

    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toMatch(/无法读取卡片组件状态/)
  })
})
