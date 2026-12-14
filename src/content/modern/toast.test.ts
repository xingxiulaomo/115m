// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { initModernToast } from './toast'

describe('initModernToast', () => {
  it('正确注入胶囊 Toast 样式并在清理时移除', () => {
    const cleanup = initModernToast(document)
    const styleEl = document.getElementById('m115-modern-toast-style')
    expect(styleEl).not.toBeNull()
    expect(styleEl?.textContent).toContain('border-radius: 9999px')

    cleanup()
    expect(document.getElementById('m115-modern-toast-style')).toBeNull()
  })
})
