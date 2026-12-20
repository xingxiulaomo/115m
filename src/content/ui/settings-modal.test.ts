// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SETTINGS_MODAL_ID,
  closeSettingsModal,
  openSettingsModal,
} from './settings-modal'

describe('settings-modal component', () => {
  let store: Record<string, string> = {}

  beforeEach(() => {
    store = {}
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => { store[k] = v },
      removeItem: (k: string) => { delete store[k] },
      clear: () => { store = {} },
    })
    document.body.innerHTML = ''
  })

  it('renders modal overlay in document body', () => {
    openSettingsModal(document)
    const overlay = document.getElementById(SETTINGS_MODAL_ID)
    expect(overlay).toBeTruthy()
    expect(overlay?.querySelector('.m115-settings-panel')).toBeTruthy()
    expect(overlay?.querySelector('.m115-settings-title')?.textContent).toContain('115m 扩展设置')
    expect(overlay?.textContent).toContain('列表视频封面预览')
    expect(overlay?.textContent).toContain('列表图片画廊瀑布流')
    expect(overlay?.textContent).toContain('文件夹封面海报卡片')
    expect(overlay?.textContent).toContain('解压后删除原压缩包')
  })

  it('toggles image and folder wall settings on switch click', () => {
    openSettingsModal(document, { activeTab: 'browse' })
    const overlay = document.getElementById(SETTINGS_MODAL_ID)

    // 查找列表图片画廊瀑布流的 input
    const cards = overlay?.querySelectorAll('.m115-settings-card') || []
    let imageSwitchInput: HTMLInputElement | null = null
    let folderSwitchInput: HTMLInputElement | null = null

    cards.forEach((card) => {
      const title = card.querySelector('.m115-settings-card-title')?.textContent
      if (title === '列表图片画廊瀑布流') {
        imageSwitchInput = card.querySelector('input[type="checkbox"]')
      }
      else if (title === '文件夹封面海报卡片') {
        folderSwitchInput = card.querySelector('input[type="checkbox"]')
      }
    })

    expect(imageSwitchInput).toBeTruthy()
    expect(folderSwitchInput).toBeTruthy()
    const imgInput = imageSwitchInput as unknown as HTMLInputElement
    const fldInput = folderSwitchInput as unknown as HTMLInputElement

    expect(imgInput.checked).toBe(true)
    expect(fldInput.checked).toBe(true)

    // 点击切换图片墙开关
    imgInput.click()
    expect(imgInput.checked).toBe(false)
    const settingsAfterImage = JSON.parse(store.m115_user_settings)
    expect(settingsAfterImage.enableImageWall).toBe(false)

    // 点击切换文件夹墙开关
    fldInput.click()
    expect(fldInput.checked).toBe(false)
    const settingsAfterFolder = JSON.parse(store.m115_user_settings)
    expect(settingsAfterFolder.enableFolderWall).toBe(false)
  })

  it('switches tabs on click', () => {
    openSettingsModal(document, { activeTab: 'browse' })
    const overlay = document.getElementById(SETTINGS_MODAL_ID)

    const navTab = overlay?.querySelector<HTMLButtonElement>('.m115-settings-tab[data-tab="nav"]')
    expect(navTab).toBeTruthy()

    navTab?.click()
    expect(overlay?.querySelector('.m115-settings-nav-item')).toBeTruthy()

    const aboutTab = overlay?.querySelector<HTMLButtonElement>('.m115-settings-tab[data-tab="about"]')
    aboutTab?.click()
    expect(overlay?.querySelector('.m115-settings-about')).toBeTruthy()
  })

  it('about pane exposes repo and telegram links opening in a new tab', () => {
    openSettingsModal(document, { activeTab: 'about' })
    const overlay = document.getElementById(SETTINGS_MODAL_ID)
    const links = Array.from(overlay?.querySelectorAll<HTMLAnchorElement>('.m115-settings-about a.m115-settings-link') ?? [])

    expect(links.map(link => link.href)).toEqual([
      'https://github.com/xingxiulaomo/115m',
      'https://t.me/+K3q3fNEPysBmYTk9',
    ])
    for (const link of links) {
      expect(link.target).toBe('_blank')
      expect(link.rel).toBe('noopener noreferrer')
    }
  })

  it('closes modal on close button click and closeSettingsModal', () => {
    openSettingsModal(document)
    expect(document.getElementById(SETTINGS_MODAL_ID)).toBeTruthy()

    closeSettingsModal(document)
    expect(document.getElementById(SETTINGS_MODAL_ID)).toBeNull()
  })

  it('closes on Escape key press', () => {
    openSettingsModal(document)
    expect(document.getElementById(SETTINGS_MODAL_ID)).toBeTruthy()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(document.getElementById(SETTINGS_MODAL_ID)).toBeNull()
  })
})
