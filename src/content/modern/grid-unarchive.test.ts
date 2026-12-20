// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./grid-hover-actions.css?inline', () => ({ default: '/* grid hover actions css */' }))

import { decorateGridCard, initModernGridUnarchive } from './grid-unarchive'
import { decorateGridDeleteButton, GRID_DELETE_ATTR } from './grid-quick-delete'
import { GRID_ACTIONS_ATTR, GRID_HOVER_ACTIONS_CSS } from './grid-hover-actions'
import { initModernGridOpen } from './grid-open'
import { resetModernSettings, updateModernSettings } from './settings'

const BTN = '[data-m115-grid-unarchive]'

interface CardParts {
  card: HTMLElement
  cover: HTMLElement
  name: HTMLElement
}

/** 搭一张与 115 真实结构同形的卡片（返回各部件，避免用宽松选择器误取） */
function mountCard(kind: 'archive' | 'file' | 'video' | 'image' | 'folder', fileId = 'f1'): CardParts {
  const name = {
    archive: '备份.zip',
    file: '文档.pdf',
    video: '片子.mp4',
    image: '照片.jpg',
    folder: '相册',
  }[kind]

  const cover = (() => {
    if (kind === 'image') return '<img src="https://thumb.115.com/a_200.jpg">'
    if (kind === 'video') return '<img src="https://cdnimg.115.com/cover/a_100.jpg">'
    if (kind === 'folder') {
      return '<img src="https://115.com/icons/types/folder.svg"><div class="absolute"><img src="https://thumb.115.com/cover_200.jpg"></div>'
    }
    return `<img src="https://115.com/icons/types/${kind === 'archive' ? 'zip' : 'pdf'}.svg">`
  })()

  document.body.innerHTML = `
    <div class="file-grid">
      <div class="file-grid-item" data-file-id="${fileId}">
        <div class="group relative cursor-pointer">
          <div class="absolute z-20"><input type="checkbox"></div>
          <div class="drag-handle absolute z-20"></div>
          <div class="flex justify-center"><div class="relative">${cover}</div></div>
          <div class="text-center">
            <div><div style="max-width:118px"><span class="overflow-hidden whitespace-nowrap" title="${name}">${name}</span></div></div>
          </div>
        </div>
      </div>
    </div>`

  const card = document.querySelector('.file-grid-item') as HTMLElement
  return {
    card,
    cover: card.querySelector('.flex.justify-center') as HTMLElement,
    name: card.querySelector('span.overflow-hidden') as HTMLElement,
  }
}

describe('网格解压按钮：只给压缩包', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('压缩包卡片插入按钮', () => {
    const { card } = mountCard('archive')
    expect(decorateGridCard(card)).toBe(true)
    expect(card.querySelector(BTN)).not.toBeNull()
  })

  it('注入的 CSS 不得含 :scope（样式表里 :scope 等于 :root，拼进去整份规则失效）', () => {
    expect(GRID_HOVER_ACTIONS_CSS).not.toContain(':scope')
  })

  it('普通文件 / 视频 / 图片 / 文件夹一律不插', () => {
    for (const kind of ['file', 'video', 'image', 'folder'] as const) {
      const { card } = mountCard(kind)
      expect(decorateGridCard(card)).toBe(false)
      expect(card.querySelector(BTN)).toBeNull()
    }
  })

  it('按钮挂在卡片底部操作容器里（.group 直接子级），不压名字与大小', () => {
    const { card } = mountCard('archive')
    decorateGridCard(card)
    const group = card.querySelector('.group')
    const button = card.querySelector(BTN) as HTMLElement
    expect(button.parentElement?.hasAttribute(GRID_ACTIONS_ATTR)).toBe(true)
    expect(button.parentElement?.parentElement).toBe(group)
    expect(button.closest('.text-center')).toBeNull()
    // 图标取 115 原生「更多 → 文件筛选 → 压缩包」同款 14×14 图标
    expect(button.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 14 14')
    expect(button.querySelector('svg path')?.getAttribute('d')).toContain('M5.156 1c.28 0')
  })

  it('与删除按钮共用底部操作容器：解压在左、删除在右', () => {
    const { card } = mountCard('archive')
    decorateGridCard(card)
    decorateGridDeleteButton(card)

    const container = card.querySelector(`[${GRID_ACTIONS_ATTR}]`) as HTMLElement
    expect(container).not.toBeNull()
    expect(Array.from(container.children).map(el => el.tagName)).toEqual(['BUTTON', 'BUTTON'])
    expect(container.children[0].hasAttribute('data-m115-grid-unarchive')).toBe(true)
    expect(container.children[1].hasAttribute(GRID_DELETE_ATTR)).toBe(true)
  })

  it('幂等：同一张卡重复调和不再重复插入', () => {
    const { card } = mountCard('archive')
    expect(decorateGridCard(card)).toBe(true)
    expect(decorateGridCard(card)).toBe(false)
    expect(card.querySelectorAll(BTN)).toHaveLength(1)
  })

  it('虚拟列表复用：节点换成非压缩包后按钮被摘掉', () => {
    const { card, cover, name } = mountCard('archive')
    decorateGridCard(card)
    expect(card.querySelector(BTN)).not.toBeNull()

    // 同一个 DOM 节点被复用去展示普通文件
    ;(cover.firstElementChild as HTMLElement).innerHTML = '<img src="https://115.com/icons/types/pdf.svg">'
    name.textContent = '文档.pdf'
    name.setAttribute('title', '文档.pdf')

    expect(decorateGridCard(card)).toBe(true)
    expect(card.querySelector(BTN)).toBeNull()
  })

  it('文件名被「隐藏扩展名」设置拿掉时，用压缩包图标兜底判定', () => {
    const { card, name } = mountCard('archive')
    name.textContent = '备份'
    name.setAttribute('title', '备份')

    expect(decorateGridCard(card)).toBe(true)
  })
})

describe('与单击打开共存', () => {
  beforeEach(() => {
    updateModernSettings({ gridClickOpen: true })
  })

  afterEach(() => {
    document.body.innerHTML = ''
    resetModernSettings()
  })

  it('点解压按钮不会代理成「打开卡片」', () => {
    const { card } = mountCard('archive')
    decorateGridCard(card)
    const group = card.querySelector('.group') as HTMLElement
    const opened = vi.fn()
    group.addEventListener('dblclick', opened)

    const off = initModernGridOpen(document)
    try {
      const button = card.querySelector(BTN) as HTMLElement
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
      expect(opened).not.toHaveBeenCalled()
    }
    finally {
      off()
    }
  })

  it('按钮之外的区域仍然单击即打开', () => {
    const { card, cover } = mountCard('archive')
    decorateGridCard(card)
    const group = card.querySelector('.group') as HTMLElement
    const opened = vi.fn()
    group.addEventListener('dblclick', opened)

    const off = initModernGridOpen(document)
    try {
      cover.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
      expect(opened).toHaveBeenCalledTimes(1)
    }
    finally {
      off()
    }
  })
})

describe('点击进入解压运行时', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('点解压按钮 → 取 pickCode → 没拿到时提示（而不是打开卡片）', async () => {
    mountCard('archive')
    const peek = vi.fn(() => null)
    const loadFidMap = Object.assign(
      vi.fn(async () => ({ map: new Map<string, string>(), retryIn: 0 })),
      { peek },
    )

    const off = initModernGridUnarchive(document, { loadFidMap })
    try {
      const button = document.querySelector(BTN) as HTMLElement
      expect(button).not.toBeNull()
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))

      expect(peek).toHaveBeenCalled()
      await vi.waitFor(() => {
        const toast = document.getElementById('m115-unarchive-toast')
        expect(toast?.textContent).toContain('暂时拿不到文件标识')
      })
    }
    finally {
      off()
    }
  })
})
