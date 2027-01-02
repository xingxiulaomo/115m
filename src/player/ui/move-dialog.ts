import dialogCss from './move-dialog.css?inline'
import { escapeHtml } from '../../shared/utils'
import { setPreferenceRaw } from '../../shared/preferences'
import { canUseRuntimeMessaging, getRuntimeApi } from '../runtime/runtime'
import {
  apiCreateFolder,
  apiFetchFolders,
  apiMoveFile,
  apiSearchFolders,
  type BreadcrumbItem,
  type FolderItem,
} from './move-dialog-api'

interface MoveDialogResult {
  moved: boolean
  targetCid?: string
  targetPath?: Array<{ cid: string, name: string }>
}

interface RecentMoveRecord {
  cid: string
  name: string
  path: string
  timestamp: number
}

const RECENT_MOVES_KEY = '115m_recent_moves'
const MAX_RECENT = 8

function getRecentMoves(): RecentMoveRecord[] {
  try {
    const raw = localStorage.getItem(RECENT_MOVES_KEY)
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

function saveRecentMove(record: Omit<RecentMoveRecord, 'timestamp'>) {
  const recent = getRecentMoves().filter(r => r.cid !== record.cid)
  recent.unshift({ ...record, timestamp: Date.now() })
  if (recent.length > MAX_RECENT) recent.length = MAX_RECENT
  setPreferenceRaw(RECENT_MOVES_KEY, JSON.stringify(recent))
}

export class MoveDialog {
  private fileId: string
  private currentCid: string
  private selectedCid: string | null = null
  private onMoved: () => void

  private maskEl!: HTMLElement
  private listEl!: HTMLElement
  private crumbsEl!: HTMLElement
  private searchInput!: HTMLInputElement
  private moveBtn!: HTMLButtonElement
  private newFolderRow!: HTMLElement
  private recentBarEl!: HTMLElement
  private folderCountEl!: HTMLElement

  private breadcrumbs: BreadcrumbItem[] = [{ cid: '0', name: '根目录' }]
  private folders: FolderItem[] = []
  private isSearching = false
  private isLoading = false
  private isCreatingFolder = false
  private closed = false
  private loadSeq = 0
  private searchTimer: ReturnType<typeof setTimeout> | null = null

  private resolvePromise?: (result: MoveDialogResult) => void

  constructor(fileId: string, initialCid: string, onMoved: () => void) {
    this.fileId = fileId
    this.currentCid = initialCid || '0'
    this.onMoved = onMoved
  }

  show(): Promise<MoveDialogResult> {
    return new Promise((resolve) => {
      this.resolvePromise = resolve
      this.mount()
      this.loadFolder(this.currentCid)
    })
  }

  private mount() {
    this.injectStyles()

    this.maskEl = document.createElement('div')
    this.maskEl.className = 'move-dialog-mask'
    this.maskEl.addEventListener('click', (e) => {
      if (e.target === this.maskEl) this.close({ moved: false })
    })

    const box = document.createElement('div')
    box.className = 'move-dialog-box m115-interactive'
    box.addEventListener('pointerdown', (e) => e.stopPropagation())
    box.addEventListener('mousedown', (e) => e.stopPropagation())
    box.addEventListener('click', (e) => e.stopPropagation())

    // ── Header ──
    const header = document.createElement('div')
    header.className = 'move-dialog-header'

    const headerLeft = document.createElement('div')
    headerLeft.className = 'move-dialog-header-left'
    headerLeft.innerHTML = `
      <h2>移动到</h2>
      <span class="move-dialog-folder-count">
        <span>当前目录下有：</span>
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"></path></svg>
        <b class="count-num">0</b>
        <span>个文件夹</span>
      </span>
    `
    this.folderCountEl = headerLeft.querySelector('.count-num') as HTMLElement

    const closeBtn = document.createElement('button')
    closeBtn.className = 'move-dialog-close'
    closeBtn.innerHTML = `<span>按ESC关闭</span> <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"></path><path d="m6 6 12 12"></path></svg>`
    closeBtn.addEventListener('click', () => this.close({ moved: false }))

    header.append(headerLeft, closeBtn)

    // ── Toolbar: 搜索 ──
    const toolbar = document.createElement('div')
    toolbar.className = 'move-dialog-toolbar'
    const searchWrap = document.createElement('div')
    searchWrap.className = 'move-dialog-search-wrap'
    searchWrap.innerHTML = `
      <span class="move-dialog-search-icon">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><path d="m21 21-4.3-4.3"></path></svg>
      </span>
    `
    this.searchInput = document.createElement('input')
    this.searchInput.className = 'move-dialog-search'
    this.searchInput.type = 'text'
    this.searchInput.placeholder = '搜索文件/文件夹'
    this.searchInput.addEventListener('input', () => {
      if (this.searchTimer !== null) clearTimeout(this.searchTimer)
      this.searchTimer = setTimeout(() => {
        this.searchTimer = null
        void this.onSearch()
      }, 300)
    })
    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.searchInput.value = ''
        this.exitSearchMode()
      }
    })
    searchWrap.appendChild(this.searchInput)
    toolbar.appendChild(searchWrap)

    // ── Recent Bar ──
    this.recentBarEl = document.createElement('div')
    this.recentBarEl.className = 'move-dialog-recent-bar'
    this.renderRecentBar()

    // ── Crumbs ──
    this.crumbsEl = document.createElement('div')
    this.crumbsEl.className = 'move-dialog-crumbs'

    // ── List Wrap ──
    const listWrap = document.createElement('div')
    listWrap.className = 'move-dialog-list-wrap'
    this.listEl = document.createElement('div')
    this.listEl.className = 'move-dialog-list'
    listWrap.appendChild(this.listEl)

    // ── New Folder Row ──
    this.newFolderRow = document.createElement('div')
    this.newFolderRow.className = 'move-dialog-newfolder'
    this.newFolderRow.style.display = 'none'
    const nfInput = document.createElement('input')
    nfInput.placeholder = '输入新文件夹名称'
    nfInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.createFolder(nfInput.value.trim())
      if (e.key === 'Escape') this.toggleNewFolder()
    })
    const nfConfirm = document.createElement('button')
    nfConfirm.className = 'move-dialog-btn primary'
    nfConfirm.textContent = '创建'
    nfConfirm.addEventListener('click', () => this.createFolder(nfInput.value.trim()))
    this.newFolderRow.append(nfInput, nfConfirm)

    // ── Footer ──
    const footer = document.createElement('div')
    footer.className = 'move-dialog-footer'

    const footerLeft = document.createElement('div')
    footerLeft.className = 'move-dialog-footer-left'
    const newFolderBtn = document.createElement('button')
    newFolderBtn.className = 'move-dialog-btn'
    newFolderBtn.textContent = '新建文件夹'
    newFolderBtn.addEventListener('click', () => this.toggleNewFolder())
    footerLeft.appendChild(newFolderBtn)

    const footerRight = document.createElement('div')
    footerRight.className = 'move-dialog-footer-right'
    const cancelBtn = document.createElement('button')
    cancelBtn.className = 'move-dialog-btn cancel'
    cancelBtn.textContent = '取消'
    cancelBtn.addEventListener('click', () => this.close({ moved: false }))

    this.moveBtn = document.createElement('button')
    this.moveBtn.className = 'move-dialog-btn primary'
    this.moveBtn.textContent = '移动到…'
    this.moveBtn.addEventListener('click', () => this.doMove())

    footerRight.append(cancelBtn, this.moveBtn)
    footer.append(footerLeft, footerRight)

    box.append(header, toolbar, this.recentBarEl, this.crumbsEl, this.newFolderRow, listWrap, footer)
    this.maskEl.appendChild(box)
    document.body.appendChild(this.maskEl)

    this.onKeyDown = this.onKeyDown.bind(this)
    window.addEventListener('keydown', this.onKeyDown)
  }

  private renderRecentBar() {
    const recents = getRecentMoves()
    if (!recents.length) {
      this.recentBarEl.style.display = 'none'
      return
    }
    this.recentBarEl.style.display = 'flex'
    this.recentBarEl.innerHTML = `<span class="move-dialog-recent-label">最近使用</span>`
    const list = document.createElement('div')
    list.className = 'move-dialog-recent-list'

    recents.forEach(r => {
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = `move-dialog-recent-chip ${r.cid === this.currentCid ? 'active' : ''}`
      chip.title = r.path || r.name
      chip.innerHTML = `
        <img src="/icons/types/folder.svg" alt="文件夹" style="width:20px;height:20px;object-fit:contain;" />
        <span>${escapeHtml(r.name)}</span>
      `
      chip.addEventListener('click', () => {
        this.loadFolder(r.cid)
      })
      list.appendChild(chip)
    })
    this.recentBarEl.appendChild(list)
  }

  private onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !this.isSearching) {
      this.close({ moved: false })
    }
  }

  private injectStyles() {
    if (document.getElementById('m115-move-dialog-style')) return
    const style = document.createElement('style')
    style.id = 'm115-move-dialog-style'
    style.textContent = dialogCss
    document.head.appendChild(style)
  }

  private async loadFolder(cid: string) {
    const seq = ++this.loadSeq
    this.isLoading = true
    this.currentCid = cid
    this.selectedCid = null
    this.renderCrumbs()
    this.renderLoading()
    this.updateMoveButtonLabel()

    const res = await apiFetchFolders(cid)
    if (this.closed || seq !== this.loadSeq) return
    this.isLoading = false

    if (res.error) {
      this.renderEmpty(res.error)
      return
    }

    this.folders = res.folders
    if (res.path.length > 0) {
      this.breadcrumbs = res.path
    } else if (cid === '0') {
      this.breadcrumbs = [{ cid: '0', name: '根目录' }]
    }
    if (this.folderCountEl) {
      this.folderCountEl.textContent = String(this.folders.length)
    }

    this.renderCrumbs()
    this.renderFolders()
    this.renderRecentBar()
    this.updateMoveButtonLabel()
  }

  private renderCrumbs() {
    this.crumbsEl.innerHTML = ''
    this.breadcrumbs.forEach((bc, idx) => {
      const isLast = idx === this.breadcrumbs.length - 1
      const isRoot = idx === 0

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = `move-dialog-crumb ${isLast ? 'current' : ''}`
      if (isRoot) {
        btn.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"></path><path d="M3 10a2 2 0 0 1 .7-1.5L11 3.5a2 2 0 0 1 2.6 0l7.3 6a2 2 0 0 1 .7 1.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg><span>根目录</span>`
      } else {
        btn.textContent = bc.name
      }

      if (!isLast) {
        btn.addEventListener('click', () => this.loadFolder(bc.cid))
      }
      this.crumbsEl.appendChild(btn)

      if (!isLast) {
        const sep = document.createElement('span')
        sep.className = 'move-dialog-crumb-sep'
        sep.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"></path></svg>`
        this.crumbsEl.appendChild(sep)
      }
    })
  }

  private renderFolders() {
    this.listEl.innerHTML = ''
    if (!this.folders.length) {
      this.renderEmpty('当前目录下没有子文件夹')
      return
    }

    const frag = document.createDocumentFragment()
    this.folders.forEach((folder) => {
      const item = document.createElement('div')
      item.className = 'move-dialog-item'
      item.innerHTML = `
        <div class="move-dialog-item-icon">
          <img src="/icons/types/folder.svg" alt="文件夹" style="width:40px;height:40px;object-fit:contain;" />
        </div>
        <div class="move-dialog-item-content">
          <span class="move-dialog-item-name" title="${escapeHtml(folder.name)}">${escapeHtml(folder.name)}</span>
          <div class="move-dialog-item-meta">文件夹</div>
        </div>
      `

      item.addEventListener('click', () => {
        void this.loadFolder(folder.cid)
      })

      frag.appendChild(item)
    })

    const footerTip = document.createElement('div')
    footerTip.className = 'move-dialog-loaded-all'
    footerTip.textContent = '已加载全部文件'
    frag.appendChild(footerTip)
    this.listEl.appendChild(frag)
  }

  private renderLoading() {
    this.listEl.innerHTML = `
      <div class="move-dialog-loading">
        <div class="move-dialog-spinner"></div>
        <span>加载中...</span>
      </div>
    `
  }

  private renderEmpty(tip: string) {
    this.listEl.innerHTML = `
      <div class="move-dialog-empty">
        <span>${escapeHtml(tip)}</span>
      </div>
    `
  }

  private updateMoveButtonLabel() {
    if (!this.moveBtn) return
    const targetCid = this.selectedCid || this.currentCid
    const targetName = this.getTargetName(targetCid)
    this.moveBtn.textContent = '移动到…'
    this.moveBtn.title = `移动到：${targetName}`
    this.moveBtn.disabled = false
  }

  private getTargetName(cid: string): string {
    const crumb = this.breadcrumbs.find(b => b.cid === cid)
    if (crumb) return crumb.name
    return '当前文件夹'
  }

  private toggleNewFolder() {
    this.isCreatingFolder = !this.isCreatingFolder
    this.newFolderRow.style.display = this.isCreatingFolder ? 'flex' : 'none'
    if (this.isCreatingFolder) {
      const input = this.newFolderRow.querySelector('input') as HTMLInputElement
      input.value = ''
      input.focus()
    }
  }

  private async createFolder(name: string) {
    if (!name) return
    const res = await apiCreateFolder(this.currentCid, name)
    if (res.ok) {
      this.toggleNewFolder()
      await this.loadFolder(this.currentCid)
    } else {
      alert(res.error || '创建文件夹失败')
    }
  }

  private async onSearch() {
    const val = this.searchInput.value.trim()
    if (!val) {
      this.exitSearchMode()
      return
    }
    const seq = ++this.loadSeq
    this.isSearching = true
    this.renderLoading()
    const results = await apiSearchFolders(val)
    if (this.closed || seq !== this.loadSeq) return
    this.folders = results
    this.renderFolders()
  }

  private exitSearchMode() {
    if (!this.isSearching) return
    this.isSearching = false
    this.loadFolder(this.currentCid)
  }

  private async doMove() {
    const targetCid = this.selectedCid || this.currentCid
    this.moveBtn.textContent = '移动中...'
    this.moveBtn.disabled = true

    const result = await apiMoveFile(this.fileId, targetCid)

    if (result.ok) {
      const targetName = this.getTargetName(targetCid)
      const pathStr = this.breadcrumbs.map(b => b.name).join(' > ')
      saveRecentMove({ cid: targetCid, name: targetName, path: pathStr })

      if (canUseRuntimeMessaging()) {
        getRuntimeApi()?.sendMessage({
          type: 'REQUEST_MOVE_REFRESH',
          data: { fileId: this.fileId },
        }).catch(() => {})
      }

      const targetPath = this.breadcrumbs.map(b => ({ cid: b.cid, name: b.name }))
      this.close({ moved: true, targetCid, targetPath })
      this.onMoved()
    } else {
      this.updateMoveButtonLabel()
      this.moveBtn.disabled = false
      alert(result.error || '移动失败')
    }
  }

  private close(result: MoveDialogResult) {
    if (this.closed) return
    this.closed = true
    this.loadSeq += 1
    if (this.searchTimer !== null) {
      clearTimeout(this.searchTimer)
      this.searchTimer = null
    }
    window.removeEventListener('keydown', this.onKeyDown)
    if (this.maskEl) {
      this.maskEl.remove()
    }
    if (this.resolvePromise) {
      const resolve = this.resolvePromise
      this.resolvePromise = undefined
      resolve(result)
    }
  }
}
