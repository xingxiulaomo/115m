import { getModernSettings, subscribeModernSettings, type ModernSettings } from './settings'
import {
  ensureModernSettingsBtn,
  injectModernPrehide,
  updateModernSelection,
} from './sidebar-chrome'
import { resolveNavEntries } from '../../shared/nav/catalog'
import { subscribeModernDom } from './dom-observer-bus'

export const MODERN_SIDEBAR_CONTAINER_ID = 'm115-modern-nav-list'

/**
 * 按用户保存的**顺序**渲染新版 72px 侧栏
 *
 * 关键：渲染顺序来自 settings.sidebarOrder（数组顺序即视觉顺序），
 * 而不是按固定常量表过滤，这样拖拽排序才能真正生效。
 */
export function renderModernSidebar(
  doc: Document = document,
  settings: Pick<ModernSettings, 'sidebarOrder'> = getModernSettings(),
) {
  const navContainer = doc.querySelector('aside.container-leftside nav') as HTMLElement | null
  if (!navContainer) return

  let customList = doc.getElementById(MODERN_SIDEBAR_CONTAINER_ID)
  if (!customList) {
    customList = doc.createElement('div')
    customList.id = MODERN_SIDEBAR_CONTAINER_ID
    navContainer.appendChild(customList)
  }
  else if (customList.parentElement !== navContainer) {
    navContainer.appendChild(customList)
  }

  // 始终占据 nav 首位，保证从顶部开始依次排列
  if (navContainer.firstElementChild !== customList) {
    navContainer.prepend(customList)
  }

  // 顺序驱动：按用户数组解析，未知 id 由 catalog 静默丢弃
  const entries = resolveNavEntries(settings.sidebarOrder)
  const orderSig = entries.map(e => e.id).join(',')

  if (customList.dataset.m115OrderSig !== orderSig || customList.childElementCount !== entries.length) {
    customList.innerHTML = ''
    customList.dataset.m115OrderSig = orderSig

    entries.forEach((item) => {
      const a = doc.createElement('a')
      a.className = 'm115-modern-nav-item'
      a.dataset.id = item.id
      a.href = item.href
      a.title = item.title

      const img = doc.createElement('img')
      img.className = 'm115-modern-nav-icon'
      img.src = item.icon
      img.alt = item.title

      const span = doc.createElement('span')
      span.className = 'm115-modern-nav-text'
      span.textContent = item.title

      a.appendChild(img)
      a.appendChild(span)

      customList!.appendChild(a)
    })
  }

  ensureModernSettingsBtn(doc)
  updateModernSelection(doc)
}

/**
 * 初始化新版左侧栏驱动
 */
export function initModernSidebar(doc: Document = document) {
  injectModernPrehide(doc)

  renderModernSidebar(doc, getModernSettings())

  subscribeModernSettings((settings) => {
    renderModernSidebar(doc, settings)
  })

  if (!doc.body.dataset.m115ModernSidebarObserved) {
    doc.body.dataset.m115ModernSidebarObserved = '1'
    const win = doc.defaultView ?? window
    let lastHref = win.location?.href || ''

    win.addEventListener('popstate', () => {
      lastHref = win.location?.href || ''
      updateModernSelection(doc)
    })

    const navigation = (win as unknown as { navigation?: EventTarget }).navigation
    navigation?.addEventListener?.('navigatesuccess', () => {
      lastHref = win.location?.href || ''
      updateModernSelection(doc)
    })

    const origPushState = win.history.pushState
    win.history.pushState = function (...args) {
      const res = origPushState.apply(this, args)
      lastHref = win.location?.href || ''
      updateModernSelection(doc)
      return res
    }

    subscribeModernDom(doc, () => {
      if (!doc.getElementById(MODERN_SIDEBAR_CONTAINER_ID)) {
        renderModernSidebar(doc, getModernSettings())
      }
      else {
        const href = win.location?.href || ''
        if (href !== lastHref) {
          lastHref = href
          updateModernSelection(doc)
        }
      }
      ensureModernSettingsBtn(doc)
    })
  }
}
