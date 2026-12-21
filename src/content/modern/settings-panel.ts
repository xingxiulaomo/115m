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
  paneHint.textContent = '拖动 ⠿ 调整顺序，开关控制是否显示；全部文件固定置顶'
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
 * 只保留有真实权衡的偏好，并按使用场景分区（网格模式 / 压缩包解压）；
 * 纯增强（封面放大、时长角标、第二行小标识、自研看图器）默认生效，不再提供开关，
 * 对应设置键保留在 settings.ts，老用户存值继续尊重。
 *
 * 大图档自动使用 _800 高清封面（流量换清晰），因此不再单独设开关。
 */
export function renderModernFeaturePane(doc: Document, container: HTMLElement) {
  const pane = doc.createElement('div')
  pane.className = 'm115-settings-pane'

  pane.appendChild(renderGridModeSection(doc))
  pane.appendChild(renderUnarchiveSection(doc))

  container.appendChild(pane)
}

/** 一行开关：标题 + 一行说明 + 右侧开关（分区内部统一节奏） */
function createSwitchRow(
  doc: Document,
  labelText: string,
  noteText: string,
  checked: boolean,
  onChange: (next: boolean) => void,
): HTMLElement {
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

  input.addEventListener('change', () => onChange(input.checked))

  row.appendChild(text)
  row.appendChild(switchLabel)
  return row
}

/**
 * 网格模式：卡片尺寸 + 单击打开
 *
 * 尺寸档位说明兼任高清封面的说明书：大图档自动用 _800，切回原生自动回 _200。
 */
function renderGridModeSection(doc: Document): HTMLElement {
  const settings = getModernSettings()

  const section = doc.createElement('section')
  section.className = 'm115-pane-section'

  const head = doc.createElement('div')
  head.className = 'm115-pane-section-head'

  const title = doc.createElement('span')
  title.className = 'm115-pane-title'
  title.textContent = '网格模式'

  const hint = doc.createElement('span')
  hint.className = 'm115-pane-hint'
  hint.textContent = '卡片尺寸、单击打开；大图档自动使用高清封面'
  head.appendChild(title)
  head.appendChild(hint)

  // ---- 卡片尺寸档位：原生（贴原生）/ 大图 ----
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

  const sizeNoteOf = (id: GridCardSize) => {
    const preset = GRID_CARD_SIZES[id]
    const tier = id === 'large' ? '已自动使用高清封面' : '大图档才会使用高清封面'
    return `当前 ${preset.min} × ${preset.height}；${tier}`
  }
  sizeNote.textContent = sizeNoteOf(settings.gridCardSize)

  const seg = doc.createElement('div')
  seg.className = 'm115-size-seg'
  const segButtons = new Map<GridCardSize, HTMLDivElement>()

  for (const id of GRID_CARD_SIZE_IDS) {
    const preset = GRID_CARD_SIZES[id]
    const btn = doc.createElement('div')
    btn.className = 'm115-size-seg-btn'
    btn.setAttribute('role', 'button')
    btn.tabIndex = 0
    btn.textContent = preset.label
    btn.setAttribute('title', id === 'native'
      ? `原生 ${preset.min} × ${preset.height}，115 原生观感`
      : `${preset.label} ${preset.min} × ${preset.height}，自动使用高清封面`)
    if (id === settings.gridCardSize) btn.classList.add('is-active')
    segButtons.set(id, btn)

    const pick = () => {
      updateModernSettings({ gridCardSize: id })
      sizeNote.textContent = sizeNoteOf(id)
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

  section.appendChild(head)
  section.appendChild(sizeRow)
  section.appendChild(createSwitchRow(
    doc,
    '单击卡片直接打开',
    '勾选框与 Ctrl / Shift 点击仍是选中',
    settings.gridClickOpen,
    next => updateModernSettings({ gridClickOpen: next }),
  ))
  return section
}

/** 压缩包解压：解压成功后把原包移入回收站（破坏性偏好，保留开关） */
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

  section.appendChild(head)
  section.appendChild(createSwitchRow(
    doc,
    '解压后删除原压缩包',
    '解压完成后把原包移入回收站，30 天内可恢复',
    getModernSettings().deleteArchiveAfterExtraction,
    next => updateModernSettings({ deleteArchiveAfterExtraction: next }),
  ))
  return section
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
 * 只放项目身份与对外入口：名称、版本号、一句简介、开源地址与交流群。
 * 版本号自动取自 manifest（EXTENSION_VERSION），发版不用回来改这里。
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

  const version = doc.createElement('span')
  version.className = 'm115-about-version'
  version.textContent = `v${EXTENSION_VERSION}`

  hero.appendChild(name)
  hero.appendChild(version)

  const desc = doc.createElement('p')
  desc.className = 'm115-about-desc'
  desc.textContent = '为 115 网盘打造的现代化影院级流媒体播放与视觉套件'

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
    tab.dataset.id = item.id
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
 * 悬浮菜单快捷按钮区块
 *
 * 两组多选芯片：
 *   - 「隐藏原生按钮」：把悬浮菜单里用不上的原生按钮藏掉（下载/删除/更多不可藏）；
 *   - 「快捷按钮」：把「更多」下拉里的常用功能加进行悬浮菜单，点击转发原生动作，
 *     弹窗全是 115 自己的。
 *
 * 行宽有限（原生 8 颗按钮 ≈ 1085px 行宽），超出会被原生 overflow 裁掉，
 * 因此快捷按钮上限 MAX_QUICK_MENU_EXTRA：计数实时展示，选满后其余芯片锁定。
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
  hint.textContent = `快捷按钮走「更多」原生弹窗；行宽有限，最多 ${MAX_QUICK_MENU_EXTRA} 个，选满后其余锁定`
  head.appendChild(title)
  head.appendChild(hint)

  /** 一组芯片：切换后写回名单；带 cap 时展示实时计数，选满后锁住未选芯片 */
  const buildChipGroup = (
    label: string,
    catalog: ReadonlyArray<{ id: string, label: string }>,
    key: 'quickMenuHide' | 'quickMenuExtra',
    current: string[],
    commit: (next: string[]) => void,
    cap?: number,
  ): HTMLElement => {
    const wrap = doc.createElement('div')
    wrap.className = 'm115-chip-row'

    const head = doc.createElement('span')
    head.className = 'm115-chip-head'

    const name = doc.createElement('span')
    name.className = 'm115-chip-label'
    name.textContent = label
    head.appendChild(name)

    if (cap !== undefined) {
      const count = doc.createElement('span')
      count.className = 'm115-chip-count'
      count.textContent = `${current.length}/${cap}`
      head.appendChild(count)
    }
    wrap.appendChild(head)

    const chips = doc.createElement('div')
    chips.className = 'm115-chip-group'

    const atCap = cap !== undefined && current.length >= cap

    for (const entry of catalog) {
      const selected = current.includes(entry.id)
      const locked = atCap && !selected

      const chip = doc.createElement('div')
      chip.className = 'm115-chip'
      chip.setAttribute('role', 'button')
      chip.tabIndex = 0
      chip.textContent = entry.label
      chip.setAttribute('aria-pressed', String(selected))
      if (locked) {
        chip.classList.add('is-locked')
        chip.setAttribute('aria-disabled', 'true')
        chip.title = `最多 ${cap} 个，先去掉一个再选`
      }

      const toggle = () => {
        if (locked) return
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
      buildChipGroup('快捷按钮', QUICK_MENU_EXTRA_CATALOG, 'quickMenuExtra', settings.quickMenuExtra, commitExtra, MAX_QUICK_MENU_EXTRA),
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
