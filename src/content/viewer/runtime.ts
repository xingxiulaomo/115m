/**
 * 查看器运行时判断（自洽，不依赖 legacy 的 runtime）
 */

import type { RuntimeContextInvalidatedResult } from './types'

export function isRuntimeContextInvalidatedResult(
  value: unknown,
): value is RuntimeContextInvalidatedResult {
  return (
    !!value
    && typeof value === 'object'
    && (value as RuntimeContextInvalidatedResult).runtimeContextInvalidated === true
  )
}
