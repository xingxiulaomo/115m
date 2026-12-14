// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { injectFileIn115MainWorld } from './main-world-upload'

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

function createFileInput(attrs?: { accept?: string, webkitdirectory?: boolean }): HTMLInputElement {
  const input = document.createElement('input')
  input.type = 'file'
  if (attrs?.accept) {
    input.accept = attrs.accept
  }
  if (attrs?.webkitdirectory) {
    input.webkitdirectory = true
  }
  document.body.appendChild(input)
  return input
}

describe('injectFileIn115MainWorld', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('不依赖混淆组件名，命中 onFolderDrop 且仅传 { files: [File] }', async () => {
    const input = createFileInput({ accept: '*/*' })
    const onFolderDrop = vi.fn()
    const payload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
    const base64 = btoa(String.fromCharCode(...payload))

    attachFiber(input, {
      type: 'input',
      memoizedProps: {},
      return: {
        type: { name: 'ew' }, // 模拟重新打包后的混淆名
        memoizedProps: {},
        return: {
          type: undefined, // 模拟匿名组件
          memoizedProps: { onFolderDrop },
          return: null,
        },
      },
    })

    const res = injectFileIn115MainWorld(base64, 'image/png', 'cover.png')
    expect(res).toEqual({ ok: true })
    expect(onFolderDrop).toHaveBeenCalledTimes(1)

    const arg = onFolderDrop.mock.calls[0][0] as { files: File[], items?: unknown }
    expect('items' in arg).toBe(false)
    expect(arg.items).toBeUndefined()
    expect(arg.files).toHaveLength(1)

    const file = arg.files[0]
    expect(file).toBeInstanceOf(File)
    expect(file.name).toBe('cover.png')
    expect(file.type).toBe('image/png')
    const restored = new Uint8Array(await file.arrayBuffer())
    expect(Array.from(restored)).toEqual(Array.from(payload))
  })

  it('仅存在 snake_case 的 on_folder_drop 时正常命中', () => {
    const input = createFileInput({ accept: '*/*' })
    const onFolderDrop = vi.fn()

    attachFiber(input, {
      type: 'input',
      return: {
        type: { name: 'tm' },
        pendingProps: { on_folder_drop: onFolderDrop },
        return: null,
      },
    })

    const res = injectFileIn115MainWorld(btoa('hello'), 'image/jpeg', 'photo.jpg')
    expect(res).toEqual({ ok: true })
    expect(onFolderDrop).toHaveBeenCalledTimes(1)
    const arg = onFolderDrop.mock.calls[0][0] as { files: File[] }
    expect(arg.files[0].name).toBe('photo.jpg')
  })

  it('跳过前置 .torrent / 无有效 Fiber 的 input，优先命中后续普通 file input', () => {
    const torrentInput = createFileInput({ accept: '.torrent' })
    const emptyInput = createFileInput({ webkitdirectory: true })
    const normalInput = createFileInput({ accept: '*/*' })

    const torrentDrop = vi.fn()
    const normalDrop = vi.fn()

    attachFiber(torrentInput, {
      type: 'input',
      return: { memoizedProps: { onFolderDrop: torrentDrop }, return: null },
    })
    attachFiber(emptyInput, {
      type: 'input',
      return: null,
    })
    attachFiber(normalInput, {
      type: 'input',
      return: { memoizedProps: { onFolderDrop: normalDrop }, return: null },
    })

    const res = injectFileIn115MainWorld(btoa('img'), 'image/webp', 'a.webp')
    expect(res).toEqual({ ok: true })
    expect(normalDrop).toHaveBeenCalledTimes(1)
    expect(torrentDrop).not.toHaveBeenCalled()
  })

  it('无任何 input[type="file"] 时通过 main 兜底起点命中 on_folder_drop', () => {
    const main = document.createElement('main')
    const child = document.createElement('div')
    main.appendChild(child)
    document.body.appendChild(main)

    const onFolderDrop = vi.fn()
    attachFiber(main, {
      type: 'main',
      return: {
        type: { name: 'tm' },
        memoizedProps: { on_folder_drop: onFolderDrop },
        return: null,
      },
    })

    const res = injectFileIn115MainWorld(btoa('abc'), 'image/png', 'main.png')
    expect(res).toEqual({ ok: true })
    expect(onFolderDrop).toHaveBeenCalledTimes(1)
  })

  it('同时存在 handle_files 与更上层 onFolderDrop 时优先走 onFolderDrop', () => {
    const input = createFileInput()
    const handleFiles = vi.fn()
    const onFolderDrop = vi.fn()

    attachFiber(input, {
      type: 'input',
      return: {
        memoizedProps: {
          uploaderMethodsRef: { current: { handle_files: handleFiles } },
        },
        return: {
          memoizedProps: { onFolderDrop },
          return: null,
        },
      },
    })

    const res = injectFileIn115MainWorld(btoa('123'), 'image/png', 'priority.png')
    expect(res).toEqual({ ok: true })
    expect(onFolderDrop).toHaveBeenCalledTimes(1)
    expect(handleFiles).not.toHaveBeenCalled()
  })

  it('全链路仅存在 handle_files 时自动回退调用 handle_files（保留 this 并兼容 DataTransfer）', () => {
    const input = createFileInput()
    const receivedThis: unknown[] = []
    const handleFiles = vi.fn(function (this: unknown, _files: FileList | File[]) {
      receivedThis.push(this)
    })
    const refCurrent = { handle_files: handleFiles }

    class MockDataTransfer {
      private list: File[] = []
      items = {
        add: (file: File) => {
          this.list.push(file)
        },
      }
      get files() {
        return this.list as unknown as FileList
      }
    }
    vi.stubGlobal('DataTransfer', MockDataTransfer)

    attachFiber(input, {
      type: 'input',
      return: {
        memoizedProps: {
          uploader_methods_ref: { current: refCurrent },
        },
        return: null,
      },
    })

    const res = injectFileIn115MainWorld(btoa('fallback'), 'image/gif', 'fb.gif')
    expect(res).toEqual({ ok: true })
    expect(handleFiles).toHaveBeenCalledTimes(1)
    expect(receivedThis[0]).toBe(refCurrent)
    const filesArg = handleFiles.mock.calls[0][0] as unknown as File[]
    expect(filesArg).toHaveLength(1)
    expect(filesArg[0].name).toBe('fb.gif')
  })

  it('无上传组件、回调抛错或 Fiber 存在自环时安全返回 { ok: false, error }', () => {
    // 1. 页面无 input 且无 main
    expect(injectFileIn115MainWorld(btoa('x'), 'image/png', 'x.png')).toEqual({
      ok: false,
      error: '未找到上传文件输入框（请确认处于 115 网盘文件列表页）',
    })

    // 2. Fiber 存在循环引用且无有效回调
    const input = createFileInput()
    const nodeA: MockFiber = { type: 'a', memoizedProps: {} }
    const nodeB: MockFiber = { type: 'b', memoizedProps: {}, return: nodeA }
    nodeA.return = nodeB
    attachFiber(input, nodeA)

    expect(injectFileIn115MainWorld(btoa('x'), 'image/png', 'x.png')).toEqual({
      ok: false,
      error: '未找到上传组件回调（115 页面结构可能已变更）',
    })

    // 3. 回调同步抛错
    const errInput = createFileInput({ accept: '*/*' })
    attachFiber(errInput, {
      type: 'input',
      return: {
        memoizedProps: {
          onFolderDrop: () => {
            throw new Error('uploader boom')
          },
        },
        return: null,
      },
    })

    expect(injectFileIn115MainWorld(btoa('x'), 'image/png', 'x.png')).toEqual({
      ok: false,
      error: 'uploader boom',
    })
  })

  it('支持通过 func.toString() 在隔离函数作用域中序列化执行（无外层闭包依赖）', () => {
    const input = createFileInput({ accept: '*/*' })
    const onFolderDrop = vi.fn()
    attachFiber(input, {
      type: 'input',
      return: {
        memoizedProps: { onFolderDrop },
        return: null,
      },
    })

    const serialized = injectFileIn115MainWorld.toString()
    const runner = new Function('b64', 'mime', 'name', `return (${serialized})(b64, mime, name)`)
    const res = runner(btoa('isolated'), 'image/png', 'iso.png')

    expect(res).toEqual({ ok: true })
    expect(onFolderDrop).toHaveBeenCalledTimes(1)
    expect((onFolderDrop.mock.calls[0][0] as { files: File[] }).files[0].name).toBe('iso.png')
  })
})
