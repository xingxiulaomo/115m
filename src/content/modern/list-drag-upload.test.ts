import { describe, expect, it } from 'vitest'
import { extractImageUrlFromTransfer, normalizeImageUrl } from './list-drag-upload'

describe('list-drag-upload', () => {
  it('正确从 HTML 的 img 标签中提取并转为 Twitter 原图', () => {
    const html = '<meta charset="utf-8"><img src="https://pbs.twimg.com/media/HWLo4M-aAAAoU9o?format=jpg&name=360x360" alt="img">'
    const url = extractImageUrlFromTransfer(html, '', '')
    expect(url).toBe('https://pbs.twimg.com/media/HWLo4M-aAAAoU9o?format=jpg&name=orig')
  })

  it('从 uri-list 提取图片链接', () => {
    const uriList = 'https://example.com/pic.png\r\nhttps://example.com/test'
    const url = extractImageUrlFromTransfer('', uriList, '')
    expect(url).toBe('https://example.com/pic.png')
  })

  it('从纯文本提取普通图片链接', () => {
    const text = 'https://example.com/banner.webp'
    const url = extractImageUrlFromTransfer('', '', text)
    expect(url).toBe('https://example.com/banner.webp')
  })

  it('非图片且非有效 URL 时返回 null', () => {
    const url = extractImageUrlFromTransfer('', '', 'hello world')
    expect(url).toBeNull()
  })

  it('推特 URL 原图正规化', () => {
    const input = 'https://pbs.twimg.com/media/test?format=png&name=small'
    expect(normalizeImageUrl(input)).toBe('https://pbs.twimg.com/media/test?format=png&name=orig')
  })
})
