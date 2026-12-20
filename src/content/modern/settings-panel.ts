/**
 * 新版左侧导航设置面板
 *
 * 布局：左右双栏分组列表
 *   左栏「已启用」= 侧栏当前顺序（上下排列，序号即侧栏位置，可拖拽重排）
 *   右栏「未启用」= 目录里剩下的项（点行或开关即可启用，自动追加到末尾）
 *
 * 为什么不再用「双列卡片网格」：
 *   双列网格里顺序是「左→右、上→下」，序号 1 2 / 3 4 看起来像两套独立序列，
 *   拖拽时也分不清落点在另一列的前面还是后面。改成单列纵向列表后，
 *   顺序天然自洽，且 16 项排布不会出现单数行留下的空洞。
 *
 * 全部可点击控件使用 div[role=button]，避开 115 页面自带 Tailwind
 * `button{...}` 提权样式（会吃掉背景、边框与内边距）。
 */
import { NAV_CATALOG, getNavEntry } from '../../shared/nav/catalog'
import {
  DEFAULT_MODERN_SIDEBAR_ORDER,
  GRID_CARD_SIZES,
  GRID_CARD_SIZE_IDS,
  MAX_MODERN_SIDEBAR_ITEMS,
  MAX_QUICK_MENU_EXTRA,
  QUICK_MENU_EXTRA_CATALOG,
  QUICK_MENU_HIDEABLE,
  getModernSettings,
  updateModernSettings,
  type GridCardSize,
} from './settings'
import {
  EXTENSION_VERSION,
  PROJECT_REPO_URL,
  PROJECT_TELEGRAM_URL,
} from '../../shared/project-info'
import { Icons } from '../../shared/icons'

/** 固定基座：永远置顶、不可关闭、不可拖动 */
const PINNED_ID = 'wangpan'

/** 渲染新版导航设置面板 */
export function renderModernNavPane(doc: Document, container: HTMLElement) {
  const state = getModernSettings()
  /** 当前已启用项的**有序**列表（全部文件恒在首位） */
  let order: string[] = ensurePinned(state.sidebarOrder)

  const pane = doc.createElement('div')
  pane.className = 'm115-settings-pane'

  // ---- 顶部工具条 ----
  const toolbar = doc.createElement('div')
  toolbar.className = 'm115-pane-toolbar'

  const heading = doc.createElement('div')
  heading.className = 'm115-pane-heading'

  const paneTitle = doc.createElement('span')
  paneTitle.className = 'm115-pane-title'
  paneTitle.textContent = '侧栏导航'

  const paneHint = doc.createElement('span')
  paneHint.className = 'm115-pane-hint'
  paneHint.textContent = '拖动 ⠿ 调整顺序，开关控制是否显示'
  heading.appendChild(paneTitle)
  heading.appendChild(paneHint)

  const resetBtn = doc.createElement('div')
  resetBtn.className = 'm115-pane-reset'
  resetBtn.setAttribute('role', 'button')
  resetBtn.tabIndex = 0
  resetBtn.textContent = '恢复默认'
  const doReset = () => {
    order = [...DEFAULT_MODERN_SIDEBAR_ORDER]
    updateModernSettings({ sidebarOrder: order })
    renderLists()
  }
  resetBtn.addEventListener('click', doReset)
  resetBtn.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    doReset()
  })

  toolbar.appendChild(heading)
  toolbar.appendChild(resetBtn)
  pane.appendChild(toolbar)

  // 已达上限提示（只在满额时出现）
  const notice = doc.createElement('div')
  notice.className = 'm115-pane-notice'
  notice.textContent = `侧栏最多 ${MAX_MODERN_SIDEBAR_ITEMS} 项（含「全部文件」），已达上限；先关掉一项再添加`
  notice.hidden = true
  pane.appendChild(notice)

  // ---- 双栏分组 ----
  const columns = doc.createElement('div')
  columns.className = 'm115-pane-columns'

  const enabledCol = doc.createElement('section')
  enabledCol.className = 'm115-pane-col'
  const disabledCol = doc.createElement('section')
  disabledCol.className = 'm115-pane-col is-secondary'

  const { head: enabledHead, count: enabledCount } = makeColHead(doc, '已启用')
  const { head: disabledHead, count: disabledCount } = makeColHead(doc, '未启用')

  const enabledList = doc.createElement('div')
  enabledList.className = 'm115-pane-list'
  const disabledList = doc.createElement('div')
  disabledList.className = 'm115-pane-list'

  enabledCol.appendChild(enabledHead)
  enabledCol.appendChild(enabledList)
  disabledCol.appendChild(disabledHead)
  disabledCol.appendChild(disabledList)

  columns.appendChild(enabledCol)
  columns.appendChild(disabledCol)
  pane.appendChild(columns)

  const persist = () => {
    updateModernSettings({ sidebarOrder: order })
  }

  /** 启用/停用后统一走这里：写盘 + 重绘列表 */
  const commit = (next: string[]) => {
    order = ensurePinned(next)
    persist()
    renderLists()
  }

  /** 是否已达侧栏项数上限 */
  const isAtLimit = () => order.length >= MAX_MODERN_SIDEBAR_ITEMS

  const buildSwitch = (entry: { id: string }, enabled: boolean, locked = false) => {
    const switchLabel = doc.createElement('label')
    switchLabel.className = 'm115-toggle-switch'
    const input = doc.createElement('input')
    input.type = 'checkbox'
    input.checked = enabled
    input.disabled = entry.id === PINNED_ID || locked
    const slider = doc.createElement('span')
    slider.className = 'm115-toggle-slider'
    switchLabel.appendChild(input)
    switchLabel.appendChild(slider)

    input.addEventListener('change', () => {
      if (entry.id === PINNED_ID) return
      if (input.checked) {
        if (isAtLimit()) {
          input.checked = false
          return
        }
        commit([...order, entry.id])
      }
      else {
        commit(order.filter(id => id !== entry.id))
      }
    })

    return switchLabel
  }

  const buildIcon = (icon: string) => {
    const el = doc.createElement('i')
    el.className = 'm115-settings-nav-icon'
    el.style.backgroundImage = `url("${icon}")`
    return el
  }

  const buildTitle = (title: string) => {
    const el = doc.createElement('span')
    el.className = 'm115-nav-title'
    el.textContent = title
    el.title = title
    return el
  }

  /** 已启用行：把手 + 序号 + 图标 + 标题 + 开关 */
  const renderEnabledRow = (
    entry: { id: string, title: string, icon: string },
    index: number,
  ) => {
    const isPinned = entry.id === PINNED_ID

    const row = doc.createElement('div')
    row.className = 'm115-nav-row is-enabled'
    row.dataset.id = entry.id
    if (isPinned) row.classList.add('is-pinned')

    const handle = doc.createElement('span')
    handle.className = 'm115-nav-handle'
    handle.textContent = '⠿'
    if (isPinned) {
      handle.classList.add('is-locked')
      handle.title = '固定置顶'
    }
    else {
      handle.title = '拖动调整顺序'
      row.draggable = true
    }
    row.appendChild(handle)

    // 序号 = 侧栏里的实际位置（固定基座不编号，其余从 1 开始）
    const num = doc.createElement('span')
    num.className = 'm115-nav-num'
    num.textContent = isPinned ? '' : String(index)
    row.appendChild(num)

    row.appendChild(buildIcon(entry.icon))
    row.appendChild(buildTitle(entry.title))
    row.appendChild(buildSwitch(entry, true))

    if (!isPinned) {
      row.addEventListener('dragstart', (event) => {
        event.dataTransfer?.setData('text/plain', entry.id)
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
        row.classList.add('is-dragging')
      })
      row.addEventListener('dragend', () => {
        row.classList.remove('is-dragging')
        clearDragOver(enabledList)
      })
      row.addEventListener('dragover', (event) => {
        const draggingId = draggingIdOf(enabledList)
        if (!draggingId || draggingId === entry.id) return
        event.preventDefault()
        clearDragOver(enabledList)
        row.classList.add('is-drag-over')
      })
      row.addEventListener('dragleave', () => {
        row.classList.remove('is-drag-over')
      })
      row.addEventListener('drop', (event) => {
        event.preventDefault()
        row.classList.remove('is-drag-over')
        const draggingId = event.dataTransfer?.getData('text/plain') || ''
        if (!draggingId || draggingId === entry.id) return
        commit(moveBefore(order, draggingId, entry.id))
      })
    }

    return row
  }

  /** 未启用行：图标 + 标题 + 开关（整行可点，点了就启用；满额时整行锁定） */
  const renderDisabledRow = (entry: { id: string, title: string, icon: string }) => {
    const locked = isAtLimit()

    const row = doc.createElement('div')
    row.className = 'm115-nav-row is-disabled'
    row.dataset.id = entry.id
    row.title = locked ? `已达上限 ${MAX_MODERN_SIDEBAR_ITEMS} 项，先关闭一项` : '点击启用'
    if (locked) row.classList.add('is-locked')

    row.appendChild(buildIcon(entry.icon))
    row.appendChild(buildTitle(entry.title))
    row.appendChild(buildSwitch(entry, false, locked))

    row.addEventListener('click', (event) => {
      if (locked) return
      const target = event.target as HTMLElement | null
      if (target?.closest('.m115-toggle-switch')) return
      commit([...order, entry.id])
    })

    return row
  }

  function renderLists() {
    const enabledSet = new Set(order)
    const enabledEntries = order
      .map(id => getNavEntry(id))
      .filter((entry): entry is NonNullable<typeof entry> => !!entry)
    const disabledEntries = NAV_CATALOG.filter(entry => !enabledSet.has(entry.id))

    enabledList.replaceChildren(
      ...enabledEntries.map((entry, index) => renderEnabledRow(entry, index)),
    )
    disabledList.replaceChildren(
      ...disabledEntries.map(entry => renderDisabledRow(entry)),
    )

    enabledCount.textContent = `${enabledEntries.length} / ${MAX_MODERN_SIDEBAR_ITEMS}`
    disabledCount.textContent = String(disabledEntries.length)
    disabledCol.classList.toggle('is-empty', disabledEntries.length === 0)
    columns.classList.toggle('is-single', disabledEntries.length === 0)
    notice.hidden = !isAtLimit()
  }

  // 拖到列表空白处 = 移到末尾
  enabledList.addEventListener('dragover', (event) => {
    if (!draggingIdOf(enabledList)) return
    if ((event.target as HTMLElement | null)?.closest('.m115-nav-row')) return
    event.preventDefault()
  })
  enabledList.addEventListener('drop', (event) => {
    if ((event.target as HTMLElement | null)?.closest('.m115-nav-row')) return
    event.preventDefault()
    const draggingId = event.dataTransfer?.getData('text/plain') || ''
    if (!draggingId) return
    const rest = order.filter(id => id !== draggingId)
    commit([...rest, draggingId])
  })

  renderLists()
  container.appendChild(pane)
}

/**
 * 新版「功能开关」页
 *
 * 侧栏导航是一块独立的编辑界面（拖拽排序 + 启用开关），
 * 跟「列表封面 / 大图查看器 / 压缩包解压」这类行为开关不是同一类东西，
 * 因此拆成标签页，各自只放自己的内容。悬浮菜单的芯片组内容多，也独立成页。
 */
export function renderModernFeaturePane(doc: Document, container: HTMLElement) {
  const pane = doc.createElement('div')
  pane.className = 'm115-settings-pane'

  pane.appendChild(renderListCoverSection(doc))
  pane.appendChild(renderGridCoverSection(doc))
  pane.appendChild(renderImageViewerSection(doc))
  pane.appendChild(renderUnarchiveSection(doc))

  container.appendChild(pane)
}

/**
 * 新版「悬浮菜单」页
 *
 * 行悬浮菜单的自定义配置独立成页：候选多（9 个动作 + 5 个可隐藏原生按钮），
 * 挤在「功能开关」里把页面拉得过长。
 */
export function renderModernQuickMenuPane(doc: Document, container: HTMLElement) {
  const pane = doc.createElement('div')
  pane.className = 'm115-settings-pane'

  pane.appendChild(renderQuickMenuSection(doc))

  container.appendChild(pane)
}

/**
 * 新版「关于」页
 *
 * 只放项目身份与对外入口：版本、技术底座、开源地址、交流群。
 * 外链一律新标签页打开，避免把 115 页面导航走。
 */
export function renderModernAboutPane(doc: Document, container: HTMLElement) {
  const pane = doc.createElement('div')
  pane.className = 'm115-settings-pane'

  const card = doc.createElement('section')
  card.className = 'm115-about-card'

  const hero = doc.createElement('div')
  hero.className = 'm115-about-hero'

  const name = doc.createElement('span')
  name.className = 'm115-about-name'
  name.textContent = '115m 前端增强扩展'

  const badge = doc.createElement('span')
  badge.className = 'm115-about-badge'
  badge.textContent = `v${EXTENSION_VERSION}`

  hero.appendChild(name)
  hero.appendChild(badge)

  const desc = doc.createElement('p')
  desc.className = 'm115-about-desc'
  desc.textContent = '为 115 网盘打造的现代化影院级流媒体播放与视觉套件'

  const specs = doc.createElement('div')
  specs.className = 'm115-about-specs'
  const specRows = [
    { label: '流媒体播放底座', value: '原生 HTML5 Video + hls.js' },
    { label: '高清大图查看器', value: '自研原生解耦架构（零外部依赖）' },
    { label: '作者', value: '老魔' },
  ]
  for (const row of specRows) {
    const r = doc.createElement('div')
    r.className = 'm115-about-spec-row'
    const l = doc.createElement('span')
    l.className = 'm115-about-spec-label'
    l.textContent = row.label
    const v = doc.createElement('span')
    v.className = 'm115-about-spec-value'
    v.textContent = row.value
    r.appendChild(l)
    r.appendChild(v)
    specs.appendChild(r)
  }

  /** 一格里两行：名称 + 域名，右上角外链箭头，点击整格新标签页打开 */
  const makeLink = (label: string, shortUrl: string, url: string) => {
    const link = doc.createElement('a')
    link.className = 'm115-about-link'
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'

    const head = doc.createElement('span')
    head.className = 'm115-about-link-head'

    const linkLabel = doc.createElement('span')
    linkLabel.className = 'm115-about-link-label'
    linkLabel.textContent = label

    const arrow = doc.createElement('span')
    arrow.className = 'm115-about-link-arrow'
    arrow.innerHTML = Icons.ExternalLink()

    head.appendChild(linkLabel)
    head.appendChild(arrow)

    const linkUrl = doc.createElement('span')
    linkUrl.className = 'm115-about-link-url'
    linkUrl.textContent = shortUrl

    link.appendChild(head)
    link.appendChild(linkUrl)
    return link
  }

  const links = doc.createElement('div')
  links.className = 'm115-about-links'
  links.appendChild(makeLink('开源地址', 'github.com', PROJECT_REPO_URL))
  links.appendChild(makeLink('电报交流群', 't.me', PROJECT_TELEGRAM_URL))

  card.appendChild(hero)
  card.appendChild(desc)
  card.appendChild(specs)
  card.appendChild(links)

  pane.appendChild(card)
  container.appendChild(pane)
}

export interface ModernSettingsTab {
  id: string
  label: string
  render: () => void
}

/**
 * 新版设置面板根容器：顶部标签页 + 内容区
 *
 * 内容区按当前标签的自然高度展示，切换时用高度过渡动画衔接，
 * 避免高度硬跳，同时不再为「防止跳尺寸」长期锁高、留下大块空白。
 */
export function renderModernSettings(doc: Document, container: HTMLElement) {
  container.replaceChildren()

  const root = doc.createElement('div')
  root.className = 'm115-settings-root'

  const tabs = doc.createElement('div')
  tabs.className = 'm115-settings-tabs'
  tabs.setAttribute('role', 'tablist')

  const body = doc.createElement('div')
  body.className = 'm115-settings-tabbody'

  const items: ModernSettingsTab[] = [
    { id: 'nav', label: '侧栏导航', render: () => renderModernNavPane(doc, body) },
    { id: 'features', label: '功能开关', render: () => renderModernFeaturePane(doc, body) },
    { id: 'quickMenu', label: '悬浮菜单', render: () => renderModernQuickMenuPane(doc, body) },
    { id: 'about', label: '关于', render: () => renderModernAboutPane(doc, body) },
  ]

  const tabEls = new Map<string, HTMLElement>()

  /**
   * 切标签时的平滑过渡：量出旧高度 → 换内容 → 从旧高度过渡到新高度 → 复原 auto。
   * 首次渲染（面板还没进文档）无法测量，直接按内容展示。
   */
  const animateHeight = (from: number) => {
    if (!body.isConnected || from <= 0) return
    const to = body.offsetHeight
    if (to === from) return

    body.style.height = `${from}px`
    // 强制一次回流，确保过渡起点生效
    void body.offsetHeight
    body.style.height = `${to}px`

    const done = () => {
      body.style.height = ''
      body.removeEventListener('transitionend', done)
    }
    body.addEventListener('transitionend', done)
  }

  const show = (id: string) => {
    for (const [key, el] of tabEls) {
      const active = key === id
      el.classList.toggle('is-active', active)
      el.setAttribute('aria-selected', String(active))
    }

    const previousHeight = body.isConnected ? body.offsetHeight : 0
    // 先解绑上一次过渡可能残留的固定高度，量到的才是新内容的自然高度
    body.style.height = ''
    body.replaceChildren()
    items.find(item => item.id === id)?.render()
    animateHeight(previousHeight)
  }

  for (const item of items) {
    const tab = doc.createElement('div')
    tab.className = 'm115-settings-tab'
    tab.setAttribute('role', 'tab')
    tab.tabIndex = 0
    tab.textContent = item.label

    const activate = () => show(item.id)
    tab.addEventListener('click', activate)
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      activate()
    })

    tabEls.set(item.id, tab)
    tabs.appendChild(tab)
  }

  root.appendChild(tabs)
  root.appendChild(body)
  container.appendChild(root)
  show(items[0].id)
}

/**
 * 列表封面开关区块（新版独立功能，不与旧版预视图开关共用字段）
 *
 * 不复用 .m115-nav-row：那是导航项专用（带把手/序号/图标），
 * 这里只需要「标题 + 一行说明 + 开关」。
 */
function renderListCoverSection(doc: Document): HTMLElement {
  const section = doc.createElement('section')
  section.className = 'm115-pane-section'

  const head = doc.createElement('div')
  head.className = 'm115-pane-section-head'

  const title = doc.createElement('span')
  title.className = 'm115-pane-title'
  title.textContent = '列表封面'

  const hint = doc.createElement('span')
  hint.className = 'm115-pane-hint'
  hint.textContent = '原生封面按 4:3（横）/ 3:4（竖）两档铺满，高度不超过行高；文件夹加一圈黄卡'
  head.appendChild(title)
  head.appendChild(hint)

  const row = doc.createElement('div')
  row.className = 'm115-lc-row'

  const text = doc.createElement('div')
  text.className = 'm115-lc-text'

  const label = doc.createElement('span')
  label.className = 'm115-lc-label'
  label.textContent = '放大视频与文件夹封面'

  const note = doc.createElement('span')
  note.className = 'm115-lc-note'
  note.textContent = '关闭后恢复原生 32×32 小图'

  text.appendChild(label)
  text.appendChild(note)

  const switchLabel = doc.createElement('label')
  switchLabel.className = 'm115-toggle-switch'
  const input = doc.createElement('input')
  input.type = 'checkbox'
  input.checked = getModernSettings().listCover
  const slider = doc.createElement('span')
  slider.className = 'm115-toggle-slider'
  switchLabel.appendChild(input)
  switchLabel.appendChild(slider)

  input.addEventListener('change', () => {
    updateModernSettings({ listCover: input.checked })
  })

  row.appendChild(text)
  row.appendChild(switchLabel)
  section.appendChild(head)
  section.appendChild(row)
  return section
}

/** 网格视图开关：封面放大 + 单击直接打开（网格模式专属，与列表封面互不影响） */
function renderGridCoverSection(doc: Document): HTMLElement {
  const section = doc.createElement('section')
  section.className = 'm115-pane-section'

  const head = doc.createElement('div')
  head.className = 'm115-pane-section-head'

  const title = doc.createElement('span')
  title.className = 'm115-pane-title'
  title.textContent = '网格封面'

  const hint = doc.createElement('span')
  hint.className = 'm115-pane-hint'
  hint.textContent = '网格卡片尺寸、封面铺满、封面角标与单击打开；列表封面不受影响'
  head.appendChild(title)
  head.appendChild(hint)

  /** 一行开关（复用列表封面那套 .m115-lc-* 结构，两行视觉完全一致） */
  const createRow = (
    labelText: string,
    noteText: string,
    checked: boolean,
    onChange: (next: boolean) => void,
  ) => {
    const row = doc.createElement('div')
    row.className = 'm115-lc-row'

    const text = doc.createElement('div')
    text.className = 'm115-lc-text'

    const label = doc.createElement('span')
    label.className = 'm115-lc-label'
    label.textContent = labelText

    const note = doc.createElement('span')
    note.className = 'm115-lc-note'
    note.textContent = noteText

    text.appendChild(label)
    text.appendChild(note)

    const switchLabel = doc.createElement('label')
    switchLabel.className = 'm115-toggle-switch'
    const input = doc.createElement('input')
    input.type = 'checkbox'
    input.checked = checked
    const slider = doc.createElement('span')
    slider.className = 'm115-toggle-slider'
    switchLabel.appendChild(input)
    switchLabel.appendChild(slider)

    input.addEventListener('change', () => {
      onChange(input.checked)
    })

    row.appendChild(text)
    row.appendChild(switchLabel)
    return row
  }

  section.appendChild(head)

  // ---- 卡片尺寸档位：紧凑（贴原生）/ 标准 / 大图 ----
  const sizeRow = doc.createElement('div')
  sizeRow.className = 'm115-lc-row'

  const sizeText = doc.createElement('div')
  sizeText.className = 'm115-lc-text'
  const sizeLabel = doc.createElement('span')
  sizeLabel.className = 'm115-lc-label'
  sizeLabel.textContent = '卡片尺寸'
  const sizeNote = doc.createElement('span')
  sizeNote.className = 'm115-lc-note'
  sizeText.appendChild(sizeLabel)
  sizeText.appendChild(sizeNote)

  const currentSize = getModernSettings().gridCardSize
  const presetOf = (id: GridCardSize) => GRID_CARD_SIZES[id]
  sizeNote.textContent = `当前 ${presetOf(currentSize).min} × ${presetOf(currentSize).height}`

  const seg = doc.createElement('div')
  seg.className = 'm115-size-seg'
  const segButtons = new Map<GridCardSize, HTMLDivElement>()

  for (const id of GRID_CARD_SIZE_IDS) {
    const preset = presetOf(id)
    const btn = doc.createElement('div')
    btn.className = 'm115-size-seg-btn'
    btn.setAttribute('role', 'button')
    btn.tabIndex = 0
    btn.textContent = preset.label
    btn.setAttribute('title', id === 'native'
      ? `原生 ${preset.min} × ${preset.height}，115 原生观感`
      : `${preset.label} ${preset.min} × ${preset.height}`)
    if (id === currentSize) btn.classList.add('is-active')
    segButtons.set(id, btn)

    const pick = () => {
      updateModernSettings({ gridCardSize: id })
      sizeNote.textContent = `当前 ${preset.min} × ${preset.height}`
      for (const [otherId, other] of segButtons) {
        other.classList.toggle('is-active', otherId === id)
      }
    }
    btn.addEventListener('click', pick)
    btn.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      pick()
    })
    seg.appendChild(btn)
  }

  sizeRow.appendChild(sizeText)
  sizeRow.appendChild(seg)
  section.appendChild(sizeRow)

  section.appendChild(createRow(
    '放大网格封面并铺满卡片',
    '关闭后恢复原生 64×64 小图；文件夹仍保留左下角小徽章便于辨认',
    getModernSettings().gridCover,
    next => updateModernSettings({ gridCover: next }),
  ))
  section.appendChild(createRow(
    '大图档使用高清封面',
    '仅「大图」尺寸档生效；_800 体积约为默认的 12 倍',
    getModernSettings().gridCoverHd,
    next => updateModernSettings({ gridCoverHd: next }),
  ))
  section.appendChild(createRow(
    '单击卡片直接打开',
    '勾选框与 Ctrl / Shift 点击仍是选中',
    getModernSettings().gridClickOpen,
    next => updateModernSettings({ gridClickOpen: next }),
  ))
  section.appendChild(createRow(
    '显示视频时长与观看进度角标',
    '封面右下角显示时长；有播放记录的追加蓝色观看进度',
    getModernSettings().gridVideoBadge,
    next => updateModernSettings({ gridVideoBadge: next }),
  ))
  section.appendChild(createRow(
    '标签/备注小标识移到第二行',
    '关闭后恢复 115 原生：与文件名同一行',
    getModernSettings().gridBadgeOnSecondLine,
    next => updateModernSettings({ gridBadgeOnSecondLine: next }),
  ))
  return section
}

/** 自研大图查看器开关 */
function renderImageViewerSection(doc: Document): HTMLElement {
  const section = doc.createElement('section')
  section.className = 'm115-pane-section'

  const head = doc.createElement('div')
  head.className = 'm115-pane-section-head'

  const title = doc.createElement('span')
  title.className = 'm115-pane-title'
  title.textContent = '大图查看器'

  const hint = doc.createElement('span')
  hint.className = 'm115-pane-hint'
  hint.textContent = '先用列表里的小图铺底秒开，再分级补清晰图；放大时才拉原图'
  head.appendChild(title)
  head.appendChild(hint)

  const row = doc.createElement('div')
  row.className = 'm115-lc-row'

  const text = doc.createElement('div')
  text.className = 'm115-lc-text'

  const label = doc.createElement('span')
  label.className = 'm115-lc-label'
  label.textContent = '用 115m 看图器打开图片'

  const note = doc.createElement('span')
  note.className = 'm115-lc-note'
  note.textContent = '关闭后使用 115 原生看图器'

  text.appendChild(label)
  text.appendChild(note)

  const switchLabel = doc.createElement('label')
  switchLabel.className = 'm115-toggle-switch'
  const input = doc.createElement('input')
  input.type = 'checkbox'
  input.checked = getModernSettings().imageViewer
  const slider = doc.createElement('span')
  slider.className = 'm115-toggle-slider'
  switchLabel.appendChild(input)
  switchLabel.appendChild(slider)

  input.addEventListener('change', () => {
    updateModernSettings({ imageViewer: input.checked })
  })

  row.appendChild(text)
  row.appendChild(switchLabel)
  section.appendChild(head)
  section.appendChild(row)
  return section
}

/** 压缩包解压开关（与旧版同名行为：解压成功后把原包移入回收站） */
function renderUnarchiveSection(doc: Document): HTMLElement {
  const section = doc.createElement('section')
  section.className = 'm115-pane-section'

  const head = doc.createElement('div')
  head.className = 'm115-pane-section-head'

  const title = doc.createElement('span')
  title.className = 'm115-pane-title'
  title.textContent = '压缩包解压'

  const hint = doc.createElement('span')
  hint.className = 'm115-pane-hint'
  hint.textContent = '压缩包行的悬浮菜单可直接解压，勾选多个后顶部出现「批量解压」'
  head.appendChild(title)
  head.appendChild(hint)

  const row = doc.createElement('div')
  row.className = 'm115-lc-row'

  const text = doc.createElement('div')
  text.className = 'm115-lc-text'

  const label = doc.createElement('span')
  label.className = 'm115-lc-label'
  label.textContent = '解压后删除原压缩包'

  const note = doc.createElement('span')
  note.className = 'm115-lc-note'
  note.textContent = '解压完成后把原包移入回收站'

  text.appendChild(label)
  text.appendChild(note)

  const switchLabel = doc.createElement('label')
  switchLabel.className = 'm115-toggle-switch'
  const input = doc.createElement('input')
  input.type = 'checkbox'
  input.checked = getModernSettings().deleteArchiveAfterExtraction
  const slider = doc.createElement('span')
  slider.className = 'm115-toggle-slider'
  switchLabel.appendChild(input)
  switchLabel.appendChild(slider)

  input.addEventListener('change', () => {
    updateModernSettings({ deleteArchiveAfterExtraction: input.checked })
  })

  row.appendChild(text)
  row.appendChild(switchLabel)
  section.appendChild(head)
  section.appendChild(row)
  return section
}

/**
 * 悬浮菜单快捷按钮区块
 *
 * 两组多选芯片：
 *   - 「隐藏原生按钮」：把悬浮菜单里用不上的原生按钮藏掉（下载/删除/更多不可藏）；
 *   - 「快捷按钮」：把「更多」下拉里的常用功能加进行悬浮菜单，点击转发原生动作，
 *     弹窗全是 115 自己的。
 *
 * 行宽有限（原生 8 颗按钮 ≈ 1085px 行宽），超出会被原生 overflow 裁掉，
 * 因此快捷按钮按 MAX_QUICK_MENU_EXTRA 截断，提示里也把话说透。
 */
function renderQuickMenuSection(doc: Document): HTMLElement {
  const section = doc.createElement('section')
  section.className = 'm115-pane-section'

  const head = doc.createElement('div')
  head.className = 'm115-pane-section-head'

  const title = doc.createElement('span')
  title.className = 'm115-pane-title'
  title.textContent = '悬浮菜单'

  const hint = doc.createElement('span')
  hint.className = 'm115-pane-hint'
  hint.textContent = `快捷按钮走「更多」原生弹窗；行宽有限，最多 ${MAX_QUICK_MENU_EXTRA} 个，超宽会被裁掉`
  head.appendChild(title)
  head.appendChild(hint)

  /** 一组芯片：切换后写回名单 */
  const buildChipGroup = (
    label: string,
    catalog: ReadonlyArray<{ id: string, label: string }>,
    key: 'quickMenuHide' | 'quickMenuExtra',
    current: string[],
    commit: (next: string[]) => void,
  ): HTMLElement => {
    const wrap = doc.createElement('div')
    wrap.className = 'm115-chip-row'

    const name = doc.createElement('span')
    name.className = 'm115-chip-label'
    name.textContent = label
    wrap.appendChild(name)

    const chips = doc.createElement('div')
    chips.className = 'm115-chip-group'

    for (const entry of catalog) {
      const chip = doc.createElement('div')
      chip.className = 'm115-chip'
      chip.setAttribute('role', 'button')
      chip.tabIndex = 0
      chip.textContent = entry.label
      chip.setAttribute('aria-pressed', String(current.includes(entry.id)))

      const toggle = () => {
        const list = getModernSettings()[key]
        const next = list.includes(entry.id)
          ? list.filter(id => id !== entry.id)
          : [...list, entry.id]
        commit(next)
      }
      chip.addEventListener('click', toggle)
      chip.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        toggle()
      })
      chips.appendChild(chip)
    }

    wrap.appendChild(chips)
    return wrap
  }

  const commitHide = (next: string[]) => {
    updateModernSettings({ quickMenuHide: next })
    renderChips()
  }
  const commitExtra = (next: string[]) => {
    updateModernSettings({ quickMenuExtra: next })
    renderChips()
  }

  const slot = doc.createElement('div')
  const renderChips = () => {
    const settings = getModernSettings()
    slot.replaceChildren(
      buildChipGroup('隐藏原生', QUICK_MENU_HIDEABLE, 'quickMenuHide', settings.quickMenuHide, commitHide),
      buildChipGroup('快捷按钮', QUICK_MENU_EXTRA_CATALOG, 'quickMenuExtra', settings.quickMenuExtra, commitExtra),
    )
  }
  renderChips()

  section.appendChild(head)
  section.appendChild(slot)
  return section
}

/** 分组标题 + 数量胶囊 */
function makeColHead(doc: Document, label: string) {
  const head = doc.createElement('div')
  head.className = 'm115-pane-col-head'

  const title = doc.createElement('span')
  title.className = 'm115-pane-col-title'
  title.textContent = label

  const count = doc.createElement('span')
  count.className = 'm115-pane-col-count'
  count.textContent = '0'

  head.appendChild(title)
  head.appendChild(count)
  return { head, count }
}

function draggingIdOf(list: HTMLElement): string | null {
  return list.querySelector('.is-dragging')?.getAttribute('data-id') ?? null
}

function clearDragOver(list: HTMLElement) {
  list.querySelectorAll('.is-drag-over').forEach(el => el.classList.remove('is-drag-over'))
}

/** 保证全部文件永远在首位 */
function ensurePinned(order: readonly string[]): string[] {
  const rest = order.filter(id => id !== PINNED_ID)
  return [PINNED_ID, ...rest]
}

/** 把 sourceId 移动到 targetId 之前（保持其他项相对顺序） */
export function moveBefore(order: readonly string[], sourceId: string, targetId: string): string[] {
  if (sourceId === targetId) return [...order]
  const next = order.filter(id => id !== sourceId)
  const targetIndex = next.indexOf(targetId)
  if (targetIndex === -1) return [...order]
  next.splice(targetIndex, 0, sourceId)
  return ensurePinned(next)
}
