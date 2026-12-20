import {
  DEFAULT_SIDEBAR_IDS,
  getSettings,
  updateSettings,
} from '../../shared/settings'
import {
  PROJECT_REPO_LABEL,
  PROJECT_REPO_URL,
  PROJECT_TELEGRAM_LABEL,
  PROJECT_TELEGRAM_URL,
} from '../../shared/project-links'

export const SETTINGS_MODAL_ID = 'm115-settings-modal'
export const EXTENSION_VERSION = globalThis.chrome?.runtime?.getManifest?.()?.version || '2.0.6'

export interface SidebarNavOption {
  id: string
  title: string
  icon: string
  defaultEnabled: boolean
}

const ICON_BASE = 'https://115.com/icons'

export const NAV_OPTIONS: SidebarNavOption[] = [
  { id: 'upload', title: '最近上传', icon: `${ICON_BASE}/storage/channel_recent_upload.svg`, defaultEnabled: true },
  { id: 'star', title: '星标文件', icon: `${ICON_BASE}/storage_starredfiles.svg`, defaultEnabled: true },
  { id: 'recyclebin', title: '回收站', icon: `${ICON_BASE}/storage_recyclebin.svg`, defaultEnabled: true },
  { id: 'clouddownload', title: '云下载', icon: `${ICON_BASE}/storage_clouddownload.svg`, defaultEnabled: false },
  { id: 'receive', title: '最近接收', icon: `${ICON_BASE}/storage/channel_recent_receive.svg`, defaultEnabled: false },
  { id: 'tags', title: '文件标签', icon: `${ICON_BASE}/storage_filetags.svg`, defaultEnabled: false },
  { id: 'share', title: '链接分享', icon: `${ICON_BASE}/storage/channel_link_share.svg`, defaultEnabled: false },
]

export interface SettingsModalOptions {
  activeTab?: 'nav' | 'browse' | 'about'
  onSidebarChange?: (enabledIds: Set<string>) => void
}

export function closeSettingsModal(doc: Document) {
  const existing = doc.getElementById(SETTINGS_MODAL_ID)
  if (!existing) return
  existing.remove()
}

/**
 * 打开 115m 全局设置弹窗（极简现代布局，零滚动）
 */
export function openSettingsModal(doc: Document, options?: SettingsModalOptions) {
  closeSettingsModal(doc)

  const settings = getSettings()
  const enabledNavIds = new Set(settings.sidebarEnabledIds)
  let currentTab: 'nav' | 'browse' | 'about' = options?.activeTab || 'browse'

  const overlay = doc.createElement('div')
  overlay.id = SETTINGS_MODAL_ID
  overlay.className = 'm115-settings-overlay'

  const panel = doc.createElement('div')
  panel.className = 'm115-settings-panel'

  // 1. Header
  const header = doc.createElement('div')
  header.className = 'm115-settings-header'

  const titleGroup = doc.createElement('div')
  titleGroup.className = 'm115-settings-title-group'

  const title = doc.createElement('span')
  title.className = 'm115-settings-title'
  title.textContent = '115m 扩展设置'

  const badge = doc.createElement('span')
  badge.className = 'm115-settings-badge'
  badge.textContent = `v${EXTENSION_VERSION}`

  titleGroup.appendChild(title)
  titleGroup.appendChild(badge)

  const closeX = doc.createElement('button')
  closeX.type = 'button'
  closeX.className = 'm115-settings-close-btn'
  closeX.innerHTML = '&times;'
  closeX.title = '关闭 (Esc)'
  closeX.addEventListener('click', () => closeSettingsModal(doc))

  header.appendChild(titleGroup)
  header.appendChild(closeX)

  // 2. Tabs
  const tabsContainer = doc.createElement('div')
  tabsContainer.className = 'm115-settings-tabs'

  const tabs: Array<{ key: 'browse' | 'nav' | 'about', label: string }> = [
    { key: 'browse', label: '浏览体验' },
    { key: 'nav', label: '左侧导航' },
    { key: 'about', label: '关于扩展' },
  ]

  const body = doc.createElement('div')
  body.className = 'm115-settings-body'

  const renderPanes = () => {
    tabsContainer.querySelectorAll('.m115-settings-tab').forEach((tabEl) => {
      const key = (tabEl as HTMLElement).dataset.tab
      if (key === currentTab) tabEl.classList.add('is-active')
      else tabEl.classList.remove('is-active')
    })

    body.innerHTML = ''

    if (currentTab === 'browse') {
      renderBrowsePane(body)
    }
    else if (currentTab === 'nav') {
      renderNavPane(body)
    }
    else if (currentTab === 'about') {
      renderAboutPane(body)
    }
  }

  tabs.forEach((tab) => {
    const tabBtn = doc.createElement('button')
    tabBtn.type = 'button'
    tabBtn.className = 'm115-settings-tab'
    tabBtn.dataset.tab = tab.key
    tabBtn.textContent = tab.label
    tabBtn.addEventListener('click', () => {
      currentTab = tab.key
      renderPanes()
    })
    tabsContainer.appendChild(tabBtn)
  })

  // 创建紧凑设置行辅助函数
  const createSettingItem = (itemOpts: {
    title: string
    desc: string
    checked: boolean
    onChange: (checked: boolean) => void
  }) => {
    const row = doc.createElement('div')
    row.className = 'm115-settings-card m115-settings-row'

    const info = doc.createElement('div')
    info.className = 'm115-settings-card-info m115-settings-row-info'

    const titleEl = doc.createElement('div')
    titleEl.className = 'm115-settings-card-title m115-settings-row-title'
    titleEl.textContent = itemOpts.title

    const descEl = doc.createElement('div')
    descEl.className = 'm115-settings-card-desc m115-settings-row-desc'
    descEl.textContent = itemOpts.desc

    info.appendChild(titleEl)
    info.appendChild(descEl)

    const switchLabel = createToggleSwitch(doc, itemOpts.checked, itemOpts.onChange)

    row.appendChild(info)
    row.appendChild(switchLabel)
    return row
  }

  // 渲染【浏览体验】面板
  const renderBrowsePane = (container: HTMLElement) => {
    const pane = doc.createElement('div')
    pane.className = 'm115-settings-pane'

    // 分组 1：列表视觉与布局
    const visualGroup = doc.createElement('div')
    visualGroup.className = 'm115-settings-group'

    const visualTitle = doc.createElement('div')
    visualTitle.className = 'm115-settings-group-header'
    visualTitle.textContent = '列表视觉'
    visualGroup.appendChild(visualTitle)

    const visualBox = doc.createElement('div')
    visualBox.className = 'm115-settings-group-box'

    visualBox.appendChild(createSettingItem({
      title: '列表视频封面预览',
      desc: '鼠标悬停视频行时展示多帧截帧动态预览',
      checked: getSettings().enableVideoPreview,
      onChange: (checked) => updateSettings({ enableVideoPreview: checked }),
    }))

    visualBox.appendChild(createSettingItem({
      title: '列表图片画廊瀑布流',
      desc: '将列表中图片提取置顶为画廊网格（关闭则展示官方原生表格行）',
      checked: getSettings().enableImageWall,
      onChange: (checked) => updateSettings({ enableImageWall: checked }),
    }))

    visualBox.appendChild(createSettingItem({
      title: '文件夹封面海报卡片',
      desc: '将带封面的影视文件夹提取置顶为海报卡片（关闭则保留原生文件夹行）',
      checked: getSettings().enableFolderWall,
      onChange: (checked) => updateSettings({ enableFolderWall: checked }),
    }))

    visualGroup.appendChild(visualBox)
    pane.appendChild(visualGroup)

    // 分组 2：文件操作与自动化
    const actionGroup = doc.createElement('div')
    actionGroup.className = 'm115-settings-group'

    const actionTitle = doc.createElement('div')
    actionTitle.className = 'm115-settings-group-header'
    actionTitle.textContent = '文件操作'
    actionGroup.appendChild(actionTitle)

    const actionBox = doc.createElement('div')
    actionBox.className = 'm115-settings-group-box'

    actionBox.appendChild(createSettingItem({
      title: '解压后删除原压缩包',
      desc: '云端解压成功后，自动将原压缩包移至回收站（未成功不删除）',
      checked: getSettings().deleteArchiveAfterExtraction,
      onChange: (checked) => updateSettings({ deleteArchiveAfterExtraction: checked }),
    }))

    actionBox.appendChild(createSettingItem({
      title: '115原生播放器自动网页全屏',
      desc: '打开 115 原生播放页时自动点击网页全屏（默认关闭，避免遮挡原生转码及顶部选集按钮）',
      checked: getSettings().autoWebFullscreen,
      onChange: (checked) => updateSettings({ autoWebFullscreen: checked }),
    }))

    actionGroup.appendChild(actionBox)
    pane.appendChild(actionGroup)

    container.appendChild(pane)
  }

  // 渲染【左侧导航】面板（双列网格，一眼全览）
  const renderNavPane = (container: HTMLElement) => {
    const pane = doc.createElement('div')
    pane.className = 'm115-settings-pane'

    const toolbar = doc.createElement('div')
    toolbar.className = 'm115-settings-nav-toolbar'

    const tip = doc.createElement('span')
    tip.className = 'm115-settings-nav-tip'
    tip.textContent = '自定义网盘左侧边栏快捷入口'

    const resetBtn = doc.createElement('button')
    resetBtn.type = 'button'
    resetBtn.className = 'm115-settings-reset-btn'
    resetBtn.textContent = '恢复默认导航'
    resetBtn.addEventListener('click', () => {
      enabledNavIds.clear()
      DEFAULT_SIDEBAR_IDS.forEach(id => enabledNavIds.add(id))
      updateSettings({ sidebarEnabledIds: Array.from(enabledNavIds) })
      options?.onSidebarChange?.(enabledNavIds)
      renderPanes()
    })

    toolbar.appendChild(tip)
    toolbar.appendChild(resetBtn)
    pane.appendChild(toolbar)

    const grid = doc.createElement('div')
    grid.className = 'm115-settings-nav-grid'

    NAV_OPTIONS.forEach((item) => {
      const row = doc.createElement('div')
      row.className = 'm115-settings-nav-item'

      const main = doc.createElement('div')
      main.className = 'm115-settings-nav-main'

      const icon = doc.createElement('i')
      icon.className = 'm115-settings-nav-icon'
      icon.style.backgroundImage = `url("${item.icon}")`

      const titleSpan = doc.createElement('span')
      titleSpan.className = 'm115-settings-nav-title'
      titleSpan.textContent = item.title

      main.appendChild(icon)
      main.appendChild(titleSpan)

      const switchLabel = createToggleSwitch(
        doc,
        enabledNavIds.has(item.id),
        (checked) => {
          if (checked) enabledNavIds.add(item.id)
          else enabledNavIds.delete(item.id)

          const list = Array.from(enabledNavIds)
          updateSettings({ sidebarEnabledIds: list })
          options?.onSidebarChange?.(enabledNavIds)
        },
      )

      row.appendChild(main)
      row.appendChild(switchLabel)
      grid.appendChild(row)
    })

    pane.appendChild(grid)
    container.appendChild(pane)
  }

  // 渲染【关于】面板
  const renderAboutPane = (container: HTMLElement) => {
    const about = doc.createElement('div')
    about.className = 'm115-settings-about'

    const hero = doc.createElement('div')
    hero.className = 'm115-settings-about-hero'

    const name = doc.createElement('span')
    name.className = 'm115-settings-about-name'
    name.textContent = '115m 前端增强扩展'

    const sub = doc.createElement('span')
    sub.className = 'm115-settings-about-sub'
    sub.textContent = '为 115 网盘打造的现代化影院级流媒体播放与视觉套件'

    hero.appendChild(name)
    hero.appendChild(sub)

    const specs = doc.createElement('div')
    specs.className = 'm115-settings-about-specs'

    const specRows: Array<{ label: string, value: string, href?: string }> = [
      { label: '当前版本', value: `${EXTENSION_VERSION} (正式版)` },
      { label: '流媒体播放底座', value: '原生 HTML5 Video + hls.js（零框架直驱）' },
      { label: '高清大图查看器', value: '自研原生解耦架构 (零外部依赖)' },
      { label: '开源地址', value: PROJECT_REPO_LABEL, href: PROJECT_REPO_URL },
      { label: '电报交流群', value: PROJECT_TELEGRAM_LABEL, href: PROJECT_TELEGRAM_URL },
    ]

    specRows.forEach((row) => {
      const r = doc.createElement('div')
      r.className = 'm115-settings-spec-row'
      const l = doc.createElement('span')
      l.className = 'm115-settings-spec-label'
      l.textContent = row.label
      // 有 href 的行渲染成链接，统一新标签页打开
      const v = doc.createElement(row.href ? 'a' : 'span')
      v.className = row.href ? 'm115-settings-spec-value m115-settings-link' : 'm115-settings-spec-value'
      v.textContent = row.value || ''
      if (row.href) {
        v.setAttribute('href', row.href)
        v.setAttribute('target', '_blank')
        v.setAttribute('rel', 'noopener noreferrer')
      }
      r.appendChild(l)
      r.appendChild(v)
      specs.appendChild(r)
    })

    about.appendChild(hero)
    about.appendChild(specs)
    container.appendChild(about)
  }

  // 键盘 ESC 监听
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      closeSettingsModal(doc)
    }
  }

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) {
      closeSettingsModal(doc)
    }
  })

  // 绑定并初始渲染
  renderPanes()

  panel.appendChild(header)
  panel.appendChild(tabsContainer)
  panel.appendChild(body)
  overlay.appendChild(panel)

  doc.body.appendChild(overlay)
  doc.addEventListener('keydown', handleKeyDown, { once: true })
}

/**
 * 创建现代化 Toggle Switch 开关组件（微型胶囊）
 */
function createToggleSwitch(
  doc: Document,
  initialChecked: boolean,
  onChange: (checked: boolean) => void,
): HTMLLabelElement {
  const label = doc.createElement('label')
  label.className = 'm115-toggle-switch'

  const input = doc.createElement('input')
  input.type = 'checkbox'
  input.checked = initialChecked

  const slider = doc.createElement('span')
  slider.className = 'm115-toggle-slider'

  input.addEventListener('change', () => {
    onChange(input.checked)
  })

  label.appendChild(input)
  label.appendChild(slider)
  return label
}
