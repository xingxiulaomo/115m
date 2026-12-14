/**
 * 新版播放器 · 「设置标签」弹窗（原生观感）
 *
 * 外观 1:1 复刻 115 原生 `TagModal`：黑 20% 遮罩 + 模糊、白底圆角面板、居中标题、
 * 右上「按ESC关闭 ✕」、灰底页脚、蓝 600 确认按钮、原生 8 色色板。
 * 尺寸/内边距/字号与原生一致（宽 700、内容区最小高 400、标签块 54×36）。
 *
 * 为什么是复刻而不是直接渲染原生组件：`TagModal` 只被打进**网盘列表页**的 chunk
 * （模块 94358），播放页运行时不含该模块；强行加载列表页 chunk 等于赌 115 发版不换
 * 分包，代价与风险都高于这套纯样式复刻。接口仍是原生那三条，行为完全一致。
 *
 * 关键约束：
 * 1. 弹窗挂在 body、z-index 压过播放器覆盖层（2147483000），不进播放器 DOM 树；
 * 2. 接口失败只提示、不关窗，避免用户以为改成功；
 * 3. 没拿到 fileId 直接提示，不发请求。
 */

import type { OverlayTagItem, PlayerTagContext } from '../../../player/types/overlay-types'
import { showToast } from '../../../shared/ui/toast'
import { createTags, fetchTagList, setFileTags, TAG_COLORS } from './tag-api'

const DIALOG_Z_INDEX = 2147483002
const TOAST_Z_INDEX = DIALOG_Z_INDEX + 1
const UNTITLED = '设置标签'

/** 原生 Modal 的层级：`fixed inset-0 flex items-center justify-center` + bg-black/20 + bl */
function showDialogToast(doc: Document, message: string, variant: 'error' | 'default' = 'error'): void {
  showToast(doc, message, { variant, zIndex: TOAST_Z_INDEX })
}

/** 临时标签（还没提交到服务端）用 temp- 前缀区分 */
function isTemp(label: OverlayTagItem): boolean {
  return label.id.startsWith('temp-')
}

/** 原生：算术亮度高的颜色换深色字，其余白字 */
function chipTextColor(color?: string): string {
  if (!color || color === '#ffffff') return '#333'
  if (color === '#000' || color === '#000000') return '#333'
  const hex = color.replace('#', '')
  if (hex.length !== 6) return '#333'
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return luma > 0.72 ? '#333' : '#fff'
}

/** 候选标签底色：原生 `q(color)` —— 颜色 20% + 白 80% 的淡色 */
function chipTint(color?: string): string {
  if (!color || color === '#ffffff') return '#f5f5f5'
  if (color === '#000' || color === '#000000') return '#ffffff'
  const hex = color.replace('#', '')
  if (hex.length !== 6) return '#f5f5f5'
  const mix = (value: string) => Math.round(0.2 * Number.parseInt(value, 16) + 204)
  return `rgb(${mix(hex.slice(0, 2))}, ${mix(hex.slice(2, 4))}, ${mix(hex.slice(4, 6))})`
}

export function openModernTagDialog(doc: Document, context: PlayerTagContext): Promise<OverlayTagItem[] | null> {
  doc.getElementById('m115-tag-dialog')?.remove()

  const toast = (message: string, variant: 'error' | 'default' = 'error') => showDialogToast(doc, message, variant)

  if (!context.fileId) {
    toast('拿不到文件 id，无法设置标签')
    return Promise.resolve(null)
  }

  let settled = false
  let finish: (value: OverlayTagItem[] | null) => void = () => {}
  const done = new Promise<OverlayTagItem[] | null>((resolve) => {
    finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
  })

  const selected: OverlayTagItem[] = [...(context.labels ?? [])]
  let allLabels: OverlayTagItem[] = []
  let keyword = ''
  let pickingColor = ''
  let saving = false
  let loading = true
  let loadError = ''

  // ── 遮罩（原生：bg-black/20 + backdrop-blur-sm） ─────────────────────────────
  const root = doc.createElement('div')
  root.id = 'm115-tag-dialog'
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-modal', 'true')
  root.setAttribute('aria-label', UNTITLED)
  root.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:' + DIALOG_Z_INDEX,
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'background:rgba(0,0,0,0.2)',
    'backdrop-filter:blur(4px)',
    'font-family:system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    '-webkit-font-smoothing:antialiased',
  ].join(';')

  // ── 面板（原生：白底 rounded-lg shadow-xl、宽 700、max-h 90vh） ──────────────
  const panel = doc.createElement('div')
  panel.style.cssText = [
    'width:700px',
    'max-width:calc(100vw - 32px)',
    'max-height:90vh',
    'display:flex',
    'flex-direction:column',
    'position:relative',
    'overflow:hidden',
    'background:#fff',
    'border-radius:8px',
    'box-shadow:0 20px 25px -5px rgba(0,0,0,0.10), 0 8px 10px -6px rgba(0,0,0,0.10)',
    'color:#111',
  ].join(';')
  panel.onclick = event => event.stopPropagation()
  root.appendChild(panel)

  // ── 头部（原生：居中标题 + 右上「按ESC关闭 ✕」） ────────────────────────────
  const header = doc.createElement('div')
  header.style.cssText = 'position:relative;display:flex;align-items:center;justify-content:center;height:56px;border-bottom:1px solid #e5e7eb;background:#fff;flex:none;'

  const title = doc.createElement('div')
  title.textContent = UNTITLED
  title.style.cssText = 'font-size:16px;font-weight:500;color:#111827;'

  const closeBtn = doc.createElement('button')
  closeBtn.type = 'button'
  closeBtn.setAttribute('aria-label', '关闭')
  closeBtn.style.cssText = 'position:absolute;top:50%;right:16px;transform:translateY(-50%);display:flex;align-items:center;gap:6px;border:none;background:transparent;color:#9ca3af;font-size:14px;cursor:pointer;padding:4px 6px;border-radius:6px;'
  closeBtn.onmouseenter = () => { closeBtn.style.color = '#4b5563' }
  closeBtn.onmouseleave = () => { closeBtn.style.color = '#9ca3af' }
  const escText = doc.createElement('span')
  escText.textContent = '按ESC关闭'
  const closeIcon = doc.createElement('span')
  closeIcon.textContent = '✕'
  closeIcon.style.cssText = 'font-size:15px;line-height:1;'
  closeBtn.append(escText, closeIcon)

  header.append(title, closeBtn)

  // ── 内容区（原生：p-6 + minHeight 400） ─────────────────────────────────────
  const bodyEl = doc.createElement('div')
  bodyEl.style.cssText = 'padding:24px;min-height:400px;overflow:auto;'

  /** 已选标签行 */
  const selectedRow = doc.createElement('div')
  selectedRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px;align-items:center;min-height:36px;'

  /** 输入行 */
  const inputRow = doc.createElement('div')
  inputRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-bottom:16px;'

  const inputEl = doc.createElement('input')
  inputEl.type = 'text'
  inputEl.placeholder = '输入标签名...'
  inputEl.style.cssText = 'width:96px;padding:8px 16px;font-size:14px;color:#6b7280;background:#fff;border:1px dashed #d1d5db;border-radius:8px;outline:none;transition:border-color .15s;'
  inputEl.onfocus = () => { inputEl.style.borderColor = '#3b82f6' }
  inputEl.onblur = () => { inputEl.style.borderColor = '#d1d5db' }

  inputRow.appendChild(inputEl)

  /** 新建预览 + 色板（输入非空时出现，与原生一致） */
  const createArea = doc.createElement('div')
  createArea.style.cssText = 'display:none;'

  const colorRow = doc.createElement('div')
  colorRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:40px;justify-content:center;padding:16px;margin-bottom:24px;border-top:1px solid #EDEEEF;border-bottom:1px solid #EDEEEF;'

  const createRow = doc.createElement('div')
  createRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;margin-bottom:24px;'

  createArea.append(colorRow, createRow)

  /** 候选标签区 */
  const listArea = doc.createElement('div')
  const statusEl = doc.createElement('div')
  statusEl.style.cssText = 'font-size:13px;color:#6b7280;padding:4px 0;'
  const listRow = doc.createElement('div')
  listRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;'
  listArea.append(statusEl, listRow)

  bodyEl.append(selectedRow, inputRow, createArea, listArea)

  // ── 页脚（原生：border-t + bg-gray-50 + 右对齐两个按钮） ─────────────────────
  const footer = doc.createElement('div')
  footer.style.cssText = 'display:flex;justify-content:flex-end;gap:12px;padding:16px 24px;border-top:1px solid #e5e7eb;background:#f9fafb;flex:none;'

  const cancelBtn = doc.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.textContent = '取消'
  cancelBtn.style.cssText = 'padding:8px 24px;font-size:14px;color:#374151;background:#fff;border:1px solid #d1d5db;border-radius:8px;cursor:pointer;'
  cancelBtn.onmouseenter = () => { cancelBtn.style.background = '#f9fafb' }
  cancelBtn.onmouseleave = () => { cancelBtn.style.background = '#fff' }

  const confirmBtn = doc.createElement('button')
  confirmBtn.type = 'button'
  confirmBtn.textContent = '确认'
  confirmBtn.style.cssText = 'padding:8px 24px;font-size:14px;color:#fff;background:#2563eb;border:none;border-radius:8px;cursor:pointer;'
  confirmBtn.onmouseenter = () => { if (!saving) confirmBtn.style.background = '#1d4ed8' }
  confirmBtn.onmouseleave = () => { if (!saving) confirmBtn.style.background = '#2563eb' }

  footer.append(cancelBtn, confirmBtn)
  panel.append(header, bodyEl, footer)

  // ── 组件 ────────────────────────────────────────────────────────────────────
  /** 已选标签块：有色取原色，无色 #e9e9e9；带 × 移除 */
  function selectedChip(label: OverlayTagItem): HTMLElement {
    const colored = !!label.color && label.color !== '#ffffff'
    const chip = doc.createElement('div')
    const bg = colored ? (label.color === '#000' || label.color === '#000000' ? '#fff' : label.color) : '#e9e9e9'
    const bordered = colored && (label.color === '#000' || label.color === '#000000')
    chip.style.cssText = [
      'display:flex',
      'align-items:center',
      'min-width:54px',
      'height:36px',
      'padding:0 12px',
      'border-radius:4px',
      `background:${bg}`,
      `border:${bordered ? '1px solid #EDEEEF' : 'none'}`,
      'box-sizing:border-box',
      'cursor:move',
      'user-select:none',
    ].join(';')
    if (isTemp(label)) chip.title = '新标签，点确认后创建'

    const text = doc.createElement('span')
    text.textContent = label.name
    text.style.cssText = `font-size:14px;font-weight:normal;pointer-events:none;color:${colored ? chipTextColor(label.color) : '#333'};`

    const remove = doc.createElement('button')
    remove.type = 'button'
    remove.textContent = '×'
    remove.style.cssText = `margin-left:8px;font-size:20px;line-height:1;border:none;background:transparent;padding:0;cursor:pointer;color:${colored ? chipTextColor(label.color) : '#9ca3af'};`
    remove.onclick = (event) => {
      event.stopPropagation()
      const index = selected.findIndex(item => item.id === label.id)
      if (index >= 0) selected.splice(index, 1)
      render()
    }

    chip.append(text, remove)
    return chip
  }

  /** 候选标签块：淡色底 + 灰边，点一下加入；已选中的直接跳过渲染 */
  function suggestionChip(label: OverlayTagItem): HTMLElement {
    const chip = doc.createElement('button')
    chip.type = 'button'
    chip.style.cssText = [
      'min-width:54px',
      'height:36px',
      'padding:0 12px',
      'border-radius:4px',
      'border:1px solid #EDEEEF',
      `background:${chipTint(label.color)}`,
      `color:${label.color || '#333'}`,
      'font-size:14px',
      'cursor:pointer',
      'transition:opacity .15s',
    ].join(';')
    chip.textContent = label.name
    chip.onmouseenter = () => { chip.style.opacity = '0.8' }
    chip.onmouseleave = () => { chip.style.opacity = '1' }
    chip.onclick = () => {
      selected.push(label)
      render()
    }
    return chip
  }

  function render(): void {
    // 已选
    selectedRow.innerHTML = ''
    if (!selected.length) {
      const empty = doc.createElement('span')
      empty.textContent = '还没有标签'
      empty.style.cssText = 'font-size:13px;color:#9ca3af;'
      selectedRow.appendChild(empty)
    }
    for (const label of selected) selectedRow.appendChild(selectedChip(label))

    // 输入态
    const typed = keyword.trim()
    createArea.style.display = typed ? '' : 'none'
    if (typed) {
      colorRow.innerHTML = ''
      for (const color of TAG_COLORS) {
        const dot = doc.createElement('button')
        dot.type = 'button'
        dot.title = color === '#ffffff' ? '无颜色' : color
        dot.style.cssText = [
          'width:16px',
          'height:16px',
          'border-radius:50%',
          'cursor:pointer',
          'padding:0',
          `background:${color}`,
          `border:1px solid ${pickingColor === color ? '#3b82f6' : '#d1d5db'}`,
        ].join(';')
        dot.onclick = () => {
          pickingColor = color
          render()
        }
        colorRow.appendChild(dot)
      }

      createRow.innerHTML = ''
      const preview = doc.createElement('button')
      preview.type = 'button'
      preview.textContent = typed
      preview.style.cssText = [
        'min-width:54px',
        'height:36px',
        'padding:0 12px',
        'border-radius:4px',
        'border:1px solid #EDEEEF',
        `background:${pickingColor ? chipTint(pickingColor) : '#f5f5f5'}`,
        `color:${pickingColor || '#333'}`,
        'font-size:14px',
        'cursor:pointer',
      ].join(';')
      preview.title = '点一下把这个名字加成新标签'
      preview.onclick = addTyped
      createRow.appendChild(preview)

      // 同名候选（原生也会列出搜索结果）直接点选
      for (const label of allLabels.filter(item => item.name.includes(typed) && !selected.some(s => s.id === item.id)).slice(0, 8)) {
        createRow.appendChild(suggestionChip(label))
      }
    }

    // 候选
    listRow.innerHTML = ''
    if (loading) {
      statusEl.textContent = '加载中...'
      return
    }
    if (loadError) {
      statusEl.textContent = loadError
    }
    else if (!keyword.trim()) {
      statusEl.textContent = ''
    }
    const rest = allLabels.filter(label => !selected.some(item => item.id === label.id))
      .filter(label => !keyword.trim() || label.name.includes(keyword.trim()))
    if (!rest.length) {
      const empty = doc.createElement('span')
      empty.textContent = allLabels.length ? '没有更多标签了' : '还没有标签，输入名字即可创建'
      empty.style.cssText = 'font-size:13px;color:#9ca3af;'
      listRow.appendChild(empty)
    }
    for (const label of rest) listRow.appendChild(suggestionChip(label))

    confirmBtn.disabled = saving
    confirmBtn.style.opacity = saving ? '0.5' : '1'
    confirmBtn.style.cursor = saving ? 'not-allowed' : 'pointer'
  }

  function addTyped(): void {
    const name = keyword.trim()
    if (!name) return
    if (selected.some(item => item.name === name)) {
      toast('这个标签已经选上了')
      return
    }
    // 已有同名标签就直接选它，不重复创建
    const existing = allLabels.find(item => item.name === name)
    if (existing) {
      selected.push(existing)
    }
    else {
      selected.push({ id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name, color: pickingColor || undefined })
    }
    keyword = ''
    inputEl.value = ''
    pickingColor = ''
    render()
    inputEl.focus()
  }

  inputEl.oninput = () => {
    keyword = inputEl.value
    render()
  }
  inputEl.onkeydown = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      addTyped()
    }
  }

  function close(saved: OverlayTagItem[] | null = null): void {
    doc.removeEventListener('keydown', onKeydown, true)
    root.remove()
    finish(saved)
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.stopPropagation()
      close()
    }
  }

  closeBtn.onclick = () => close()
  cancelBtn.onclick = () => close()
  root.onclick = event => {
    if (event.target === root) close()
  }
  doc.addEventListener('keydown', onKeydown, true)

  confirmBtn.onclick = () => {
    if (saving) return
    void (async () => {
      saving = true
      render()

      let final = selected
      const temps = selected.filter(isTemp)
      if (temps.length) {
        const created = await createTags(temps.map(label => ({ name: label.name, color: label.color })))
        if (!created.ok) {
          saving = false
          render()
          toast(created.error || '创建标签失败')
          return
        }
        final = selected.map((label) => {
          if (!isTemp(label)) return label
          return created.created.get(label.name) ?? label
        })
      }

      if (final.some(isTemp)) {
        saving = false
        render()
        toast('新标签未创建成功，请重试')
        return
      }

      const result = await setFileTags(context.fileId, final.map(label => label.id))
      saving = false
      if (!result.ok) {
        render()
        toast(result.error || '设置标签失败')
        return
      }
      close(final)
    })()
  }

  render()
  doc.body.appendChild(root)
  inputEl.focus()

  void fetchTagList().then((result) => {
    loading = false
    if (!result.ok) loadError = result.error || '获取标签列表失败'
    else allLabels = result.list
    render()
  })

  return done
}
