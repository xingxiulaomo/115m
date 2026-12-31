// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { confirmCancelUnarchiveTask } from './unarchive-core'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('confirmCancelUnarchiveTask', () => {
  it('默认「继续等待」返回 false，二次确认后才返回 true', async () => {
    const first = confirmCancelUnarchiveTask(document, '相册.zip')
    expect(document.querySelector('.m115-unarchive-mask')).toBeTruthy()
    document.querySelector<HTMLButtonElement>('.m115-unarchive-cancel')!.click()
    await expect(first).resolves.toBe(false)
    expect(document.querySelector('.m115-unarchive-mask')).toBeNull()

    const second = confirmCancelUnarchiveTask(document, '相册.zip')
    document.querySelector<HTMLButtonElement>('.m115-unarchive-confirm')!.click()
    await expect(second).resolves.toBe(true)
  })

  it('Escape / Enter 都按继续等待处理，避免误触取消', async () => {
    for (const key of ['Escape', 'Enter']) {
      const pending = confirmCancelUnarchiveTask(document, '相册.zip')
      document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      await expect(pending).resolves.toBe(false)
    }
  })
})
