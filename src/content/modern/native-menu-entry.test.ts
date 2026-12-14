// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { normalizeMenuButtonTone, pickMenuEntry } from './native-menu-entry'

function buildGroup(inner: string): HTMLElement {
  const group = document.createElement('div')
  group.className = 'flex items-center bg-white'
  group.innerHTML = inner
  document.body.appendChild(group)
  return group
}

const downloadEntry = `
  <div class="relative flex items-center" data-menu-action="download" data-menu-label="下载">
    <button class="flex items-center text-xs hover:bg-[#F7F9FA] text-theme"><svg></svg><span>下载</span></button>
    <div style="width:1px;height:14px"></div>
  </div>`

const deleteEntry = `
  <div class="relative flex items-center" data-menu-action="delete" data-menu-label="删除">
    <button class="flex items-center text-xs hover:bg-red-50 text-red-600"><svg></svg><span>删除</span></button>
    <div style="width:1px;height:14px"></div>
  </div>`

describe('原生菜单条目的模板挑选', () => {
  it('优先选「下载」条目，即使红色「删除」排在它前面', () => {
    const group = buildGroup(deleteEntry + downloadEntry)
    const template = pickMenuEntry(group) as HTMLElement
    expect(template.getAttribute('data-menu-action')).toBe('download')
  })

  it('没有下载条目时退回第一个含按钮的条目', () => {
    const group = buildGroup(`<div class="relative flex items-center"><button><span>分享</span></button></div>${deleteEntry}`)
    const template = pickMenuEntry(group) as HTMLElement
    expect(template.textContent?.trim()).toBe('分享')
  })

  it('克隆红色「删除」条目后能把按钮拉回常态配色', () => {
    const group = buildGroup(deleteEntry + downloadEntry)
    const wrapper = (group.firstElementChild as HTMLElement).cloneNode(true) as HTMLElement
    const button = wrapper.querySelector('button') as HTMLElement

    expect(button.classList.contains('text-red-600')).toBe(true)
    normalizeMenuButtonTone(button)

    expect(button.classList.contains('text-red-600')).toBe(false)
    expect(button.classList.contains('hover:bg-red-50')).toBe(false)
    expect(button.classList.contains('text-theme')).toBe(true)
    expect(button.classList.contains('hover:bg-[#F7F9FA]')).toBe(true)
  })
})
