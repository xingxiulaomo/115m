/**
 * 新版列表悬浮菜单 · 注入条目的公共复刻逻辑
 *
 * 「115播放」「115看图」「解压」三处都是「克隆一条原生菜单条目，改图标和文字，
 * 插到最左」。克隆省事，但会把原生条目的**颜色变体**一起带过来：
 *
 *   - 原生常态条目（下载/分享/移动…）是 `text-theme hover:bg-[#F7F9FA]`（蓝字）；
 *   - 原生「删除」条目是唯一带红的：`text-red-600 hover:bg-red-50`。
 *
 * 只要注入那一刻「删除」恰好是组里第一个含 button 的条目（115 重渲染行时会出现
 * 这种中间态），克隆出来的按钮就变成红字、悬停红底 —— 用户实测「勾选后我们加的
 * 入口文字全变红」，就是这个原因。所以这里做两道保险：
 *
 *   1. 模板优先认 `data-menu-action="download"`，拿不到再退回第一个含 button 的条目；
 *   2. 克隆完统一抹掉原生的红色调类、补回原生常态色（不依赖模板当下是不是红的）。
 */

/** 原生里唯一带红的「删除」条目用到的色调类；克隆后必须清掉 */
const RED_TONE_CLASSES = ['text-red-600', 'hover:bg-red-50', 'hover:bg-red-100']

/** 原生常态条目的色调类（蓝字 + 浅灰悬停底），与下载/分享等完全一致 */
const NEUTRAL_TONE_CLASSES = ['text-theme', 'hover:bg-[#F7F9FA]']

/**
 * 挑一条原生条目当模板。
 *
 * 优先「下载」：它是原生固定存在、样式最稳定的常态条目。
 * 退路才是「组里第一个含 button 的子元素」—— 只有在页面结构变动、下载条目缺失时用得上。
 */
export function pickMenuEntry(group: HTMLElement): HTMLElement | undefined {
  const download = group.querySelector<HTMLElement>('[data-menu-action="download"]')
  if (download?.querySelector('button')) return download

  return Array.from(group.children)
    .find(el => el.querySelector?.('button')) as HTMLElement | undefined
}

/**
 * 把克隆出来的按钮拉回原生常态配色。
 *
 * 直接改类名而不是写内联样式：原生 CSS 里已经有这批工具类，
 * 这样悬停底色、过渡动画仍由 115 自己维护。
 */
export function normalizeMenuButtonTone(button: HTMLElement): void {
  button.classList.remove(...RED_TONE_CLASSES)
  button.classList.add(...NEUTRAL_TONE_CLASSES)
}
