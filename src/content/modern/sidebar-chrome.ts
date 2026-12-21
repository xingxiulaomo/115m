import { openModernSettingsPanel } from './settings-modal'
import settingsCss from '../../shared/ui/modal-shell.css?inline'

export const MODERN_PREHIDE_ID = 'm115-modern-sidebar-prehide'
export const MODERN_SETTINGS_CSS_ID = 'm115-modern-settings-css'
export const MODERN_SIDEBAR_CONTAINER_ID = 'm115-modern-nav-list'
export const MODERN_SETTINGS_BTN_ID = 'm115-modern-settings-btn'

/**
 * 注入新版专属样式：
 *   1. 设置面板 CSS（新版独立注入，不依赖旧版 home-styles）
 *   2. 防闪烁样式：阻断 420px 遮挡大浮层、隐藏原生推广组件、重置 nav 布局
 */
export function injectModernPrehide(doc: Document = document) {
  if (!doc.getElementById(MODERN_SETTINGS_CSS_ID)) {
    const settingsStyle = doc.createElement('style')
    settingsStyle.id = MODERN_SETTINGS_CSS_ID
    settingsStyle.textContent = settingsCss
    doc.head?.appendChild(settingsStyle)
  }

  if (doc.getElementById(MODERN_PREHIDE_ID)) return
  const style = doc.createElement('style')
  style.id = MODERN_PREHIDE_ID
  style.textContent = `
    /* 彻底消除 420px 遮挡主视口的大浮层（只针对存储导航浮层，绝不触碰用户卡片） */
    .container-leftside .relative.flex-1 > .absolute.left-full {
      display: none !important;
      pointer-events: none !important;
      visibility: hidden !important;
    }

    /* 仅隐藏底部 VIP 升级黄金推广卡片（严格保留用户头像、昵称与VIP角标） */
    .container-leftside .btn-golden {
      display: none !important;
    }

    /* 隐藏帮助与客户端下载推广按钮 */
    .container-leftside button:has(img[src*="sidebar_help"]),
    .container-leftside button:has(img[src*="client"]) {
      display: none !important;
    }

    /* 隐藏原生预设的存储、通知、生活等直接子链接（由 115m 平铺容器独立接管） */
    .container-leftside nav > a {
      display: none !important;
    }

    /* 消除 nav 容器的多余间距与原生 gap 占位，让平铺项从顶部开始 */
    .container-leftside nav {
      padding: 8px 8px 0 8px !important;
      gap: 4px !important;
      justify-content: flex-start !important;
      margin-top: 0 !important;
    }

    /* 115m 新版导航列表与图标样式 */
    #${MODERN_SIDEBAR_CONTAINER_ID} {
      display: flex;
      flex-direction: column;
      gap: 6px;
      width: 100%;
      padding: 0 4px;
      /* 项数接近上限 + 窗口偏矮时自身滚动，绝不压到底部设置按钮与头像区 */
      max-height: 100%;
      min-height: 0;
      overflow-y: auto;
      overflow-x: hidden;
      scrollbar-width: none;
    }

    #${MODERN_SIDEBAR_CONTAINER_ID}::-webkit-scrollbar {
      width: 0;
      height: 0;
    }

    /* 滚动容器里的导航项禁止被压缩，否则项数一多每项都在缩水 */
    #${MODERN_SIDEBAR_CONTAINER_ID} > * {
      flex: 0 0 auto;
    }

    .m115-modern-nav-item {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      width: 100%;
      padding: 8px 2px;
      border-radius: 8px;
      cursor: pointer;
      text-decoration: none;
      color: #6F8396;
      transition: background-color 0.15s ease, color 0.15s ease;
      position: relative;
    }

    .m115-modern-nav-item:hover {
      background-color: #ffffff;
      color: #2563eb;
    }

    .m115-modern-nav-item.is-active {
      background-color: #ffffff;
      color: #2563eb;
      font-weight: 600;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
    }

    .m115-modern-nav-icon {
      width: 22px;
      height: 22px;
      margin-bottom: 3px;
      object-fit: contain;
    }

    .m115-modern-nav-text {
      font-size: 11px;
      line-height: 1.2;
      white-space: nowrap;
      text-align: center;
    }

    /* 底部 115m 设置按钮项 */
    .m115-modern-settings-btn {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      width: 100%;
      padding: 8px 2px;
      border-radius: 8px;
      cursor: pointer;
      background: transparent;
      border: none;
      color: #6F8396;
      transition: all 0.15s ease;
    }

    .m115-modern-settings-btn:hover {
      background-color: #ffffff;
      color: #2563eb;
    }
  `
  doc.head?.appendChild(style)
}

/**
 * 刷新高亮激活项
 */
export function updateModernSelection(doc: Document = document) {
  const currentPath = window.location.pathname
  const currentSearch = window.location.search

  doc.querySelectorAll<HTMLElement>('.m115-modern-nav-item').forEach((el) => {
    const href = el.getAttribute('href') || ''
    const [itemPath] = href.split('?')

    const isActive = href.includes('?') && href.includes('allfiles')
      ? currentPath.startsWith('/storage/allfiles') && (currentSearch.includes('cid=') || currentSearch === '' || currentSearch.includes('mode=wangpan'))
      : currentPath.startsWith(itemPath) && itemPath !== '/'

    el.classList.toggle('is-active', isActive)
  })
}

/**
 * 确保底部 115m 设置按钮常驻在用户头像上方，且刻意避开头像区域以保留原生悬浮菜单
 */
export function ensureModernSettingsBtn(doc: Document = document) {
  if (doc.getElementById(MODERN_SETTINGS_BTN_ID)) return

  const bottomArea = doc.querySelector('aside.container-leftside .flex-col > .flex-shrink-0:last-child') ||
                     doc.querySelector('aside.container-leftside .flex-shrink-0:last-child')
  if (!bottomArea) return

  if (!bottomArea.querySelector('.m115-modern-settings-btn')) {
    const settingsBtn = doc.createElement('button')
    settingsBtn.id = MODERN_SETTINGS_BTN_ID
    settingsBtn.type = 'button'
    settingsBtn.className = 'm115-modern-settings-btn'
    settingsBtn.title = '115m 设置'
    settingsBtn.innerHTML = `
      <img class="m115-modern-nav-icon" src="https://115.com/icons/life/life_settings.svg" alt="设置">
      <span class="m115-modern-nav-text">设置</span>
    `
    // 采用捕获阶段 + stopPropagation，避开 React 合成的冒泡拦截
    settingsBtn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      openModernSettingsPanel(doc)
    }, true)

    // 头像资料区的顶层容器（含头像、年费VIP标识、昵称、升级VIP按钮）
    const profileWrapper = bottomArea.querySelector(':scope > div > div.relative')?.parentElement as HTMLElement | null
    if (profileWrapper) {
      profileWrapper.parentElement?.insertBefore(settingsBtn, profileWrapper)
    }
    else {
      const userProfileDiv = bottomArea.querySelector('div.relative')
      if (userProfileDiv?.parentElement) {
        userProfileDiv.parentElement.insertBefore(settingsBtn, userProfileDiv)
      }
      else {
        bottomArea.prepend(settingsBtn)
      }
    }
  }
}
