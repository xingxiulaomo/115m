// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { renderModernSettings } from './settings-panel'

function mount(): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  renderModernSettings(document, container)
  return container
}

function openTab(container: HTMLElement, label: string): void {
  const tab = Array.from(container.querySelectorAll<HTMLElement>('.m115-settings-tab'))
    .find(el => el.textContent === label)
  tab?.click()
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('新版设置 · 关于页', () => {
  it('标签页含「关于」，点击后渲染版本与作者', () => {
    const container = mount()
    const labels = Array.from(container.querySelectorAll('.m115-settings-tab')).map(el => el.textContent)
    expect(labels).toContain('关于')

    openTab(container, '关于')
    expect(container.querySelector('.m115-about-name')?.textContent).toBe('115m 前端增强扩展')
    expect(container.querySelector('.m115-about-badge')?.textContent).toMatch(/^v/)
    expect(container.querySelector('.m115-about-specs')?.textContent).toContain('老魔')
  })

  it('开源地址与电报群都是新标签页外链', () => {
    const container = mount()
    openTab(container, '关于')

    const links = Array.from(container.querySelectorAll<HTMLAnchorElement>('.m115-about-link'))
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      'https://github.com/xingxiulaomo/115m',
      'https://t.me/+K3q3fNEPysBmYTk9',
    ])
    for (const link of links) {
      expect(link.target).toBe('_blank')
      expect(link.rel).toBe('noopener noreferrer')
      expect(link.querySelector('.m115-about-link-label')?.textContent).toBeTruthy()
    }
  })
})