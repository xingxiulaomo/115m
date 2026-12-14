/**
 * 115 新旧版本分流守卫 (Version Guard)
 * 判定当前页面是否运行在 115 新版 Next.js SPA 架构下
 */
export function isModern115(
  pathname?: string,
  doc?: Document,
): boolean {
  const currentPath = pathname ?? (typeof window !== 'undefined' ? window.location?.pathname || '' : '')

  // 1. 优先通过 URL 路由特征判断 (新版 SPA 统一采用 /storage/*, /notifications*, /life/* 等路径)
  if (
    currentPath.startsWith('/storage') ||
    currentPath.startsWith('/notifications') ||
    currentPath.startsWith('/life') ||
    currentPath.startsWith('/players/video/')
  ) {
    return true
  }

  // 2. 备用 DOM 标记判断 (新版独特的 72px 侧栏或 Tailwind 特征)
  const currentDoc = doc ?? (typeof document !== 'undefined' ? document : undefined)
  if (currentDoc?.querySelector?.('aside.container-leftside.w-\\[72px\\], .container-leftside.w-18')) {
    return true
  }

  return false
}
