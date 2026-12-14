/**
 * 115 新版页面 MAIN world 上传注入逻辑
 *
 * 注意：`injectFileIn115MainWorld` 会被 `chrome.scripting.executeScript`
 * 通过 `func.toString()` 序列化并在页面主世界隔离执行，因此：
 * 1. 函数体内严禁引用任何模块级变量、常量或外部辅助函数；
 * 2. 避免使用可能被打包器拆出外部 helper 的语法（如数组展开）。
 */

export type MainWorldUploadResult =
  | { ok: true }
  | { ok: false, error: string }

interface UploaderMethodsHandle {
  handle_files?: (files: FileList | File[]) => unknown
}

interface UploaderMethodsRefLike {
  current?: UploaderMethodsHandle | null
}

interface FiberPropsLike {
  onFolderDrop?: (dataTransfer: { files: File[] }) => unknown
  on_folder_drop?: (dataTransfer: { files: File[] }) => unknown
  uploaderMethodsRef?: UploaderMethodsRefLike | null
  uploader_methods_ref?: UploaderMethodsRefLike | null
}

interface ReactFiberNodeLike {
  memoizedProps?: FiberPropsLike | null
  pendingProps?: FiberPropsLike | null
  return?: ReactFiberNodeLike | null
}

type FolderDropFn = (dataTransfer: { files: File[] }) => unknown
type HandleFilesFn = (files: FileList | File[]) => unknown

/**
 * 在 115 新版页面 MAIN world 中按语义 props 查找上传组件并注入文件。
 * 必须保持完全自包含，供 `chrome.scripting.executeScript` 序列化执行。
 */
export function injectFileIn115MainWorld(
  b64: string,
  mime: string,
  name: string,
): MainWorldUploadResult {
  try {
    const getFiber = (node: Element | null): ReactFiberNodeLike | null => {
      if (!node) return null
      const record = node as unknown as Record<string, unknown>
      const keys = Object.keys(record)
      for (let i = 0; i < keys.length; i++) {
        if (keys[i].indexOf('__reactFiber') === 0) {
          return (record[keys[i]] as ReactFiberNodeLike) || null
        }
      }
      return null
    }

    const extractHandleFiles = (props: FiberPropsLike | null | undefined): HandleFilesFn | null => {
      if (!props) return null
      const camelRef = props.uploaderMethodsRef
      if (camelRef && camelRef.current && typeof camelRef.current.handle_files === 'function') {
        return camelRef.current.handle_files.bind(camelRef.current)
      }
      const snakeRef = props.uploader_methods_ref
      if (snakeRef && snakeRef.current && typeof snakeRef.current.handle_files === 'function') {
        return snakeRef.current.handle_files.bind(snakeRef.current)
      }
      return null
    }

    const inputList = document.querySelectorAll('input[type="file"]')
    const primaryInputs: Element[] = []
    const secondaryInputs: Element[] = []
    for (let i = 0; i < inputList.length; i++) {
      const el = inputList[i] as HTMLInputElement
      if (!el.webkitdirectory && el.accept !== '.torrent') {
        primaryInputs.push(el)
      }
      else {
        secondaryInputs.push(el)
      }
    }

    const fallbackNodes: Element[] = []
    const mainEl = document.querySelector('main')
    if (mainEl) {
      fallbackNodes.push(mainEl)
      if (mainEl.firstElementChild) {
        fallbackNodes.push(mainEl.firstElementChild)
      }
    }
    const fileRowEl = document.querySelector('[data-file-id]')
    if (fileRowEl) {
      fallbackNodes.push(fileRowEl)
    }

    const rawCandidates = primaryInputs.concat(secondaryInputs, fallbackNodes)
    const candidates: Element[] = []
    for (let i = 0; i < rawCandidates.length; i++) {
      const el = rawCandidates[i]
      if (candidates.indexOf(el) === -1) {
        candidates.push(el)
      }
    }

    let folderDropFn: FolderDropFn | null = null
    let fallbackHandleFilesFn: HandleFilesFn | null = null

    for (let i = 0; i < candidates.length; i++) {
      let fiber = getFiber(candidates[i])
      const visited = new Set<ReactFiberNodeLike>()
      let depth = 0

      while (fiber && depth < 200) {
        if (visited.has(fiber)) break
        visited.add(fiber)

        const props = fiber.memoizedProps || fiber.pendingProps
        if (props) {
          if (typeof props.onFolderDrop === 'function') {
            folderDropFn = props.onFolderDrop
            break
          }
          if (typeof props.on_folder_drop === 'function') {
            folderDropFn = props.on_folder_drop
            break
          }
          if (!fallbackHandleFilesFn) {
            fallbackHandleFilesFn = extractHandleFiles(props)
          }
        }

        fiber = fiber.return || null
        depth++
      }

      if (folderDropFn) break
    }

    if (!folderDropFn && !fallbackHandleFilesFn) {
      if (inputList.length === 0) {
        return { ok: false, error: '未找到上传文件输入框（请确认处于 115 网盘文件列表页）' }
      }
      return { ok: false, error: '未找到上传组件回调（115 页面结构可能已变更）' }
    }

    const binary = atob(b64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    const file = new File([bytes], name, {
      type: mime,
      lastModified: Date.now(),
    })

    if (folderDropFn) {
      // 必须仅传 { files: [file] } 而不附带 items，防止 115 走 webkitGetAsEntry() 解析为空文件列表
      folderDropFn({ files: [file] })
      return { ok: true }
    }

    if (fallbackHandleFilesFn) {
      let filesPayload: FileList | File[] = [file]
      if (typeof DataTransfer === 'function') {
        try {
          const dt = new DataTransfer()
          dt.items.add(file)
          filesPayload = dt.files
        }
        catch {
          filesPayload = [file]
        }
      }
      fallbackHandleFilesFn(filesPayload)
      return { ok: true }
    }

    return { ok: false, error: '未找到上传组件回调' }
  }
  catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    }
  }
}
