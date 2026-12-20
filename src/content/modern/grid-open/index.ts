/**
 * 新版网盘 · 网格视图「单击打开」
 *
 * 115 原生网格里单击 = 选中（视频 / 文件夹），只有双击才打开。本驱动把语义改成：
 *   点封面或文件名 = 打开（文件夹进入 / 图片开预览 / 视频走 115 播放器），
 *   其余区域保持原生语义：勾选框、星标、备注图标等小按钮各司其职，
 *   日期 / 留白等非热区交回 115 原生选中（外加 Ctrl / Shift 点击的原生多选）。
 *
 * 一、为什么代理 dblclick，而不是自己实现打开
 *   打开逻辑全部挂在 115 自己的 React `onDoubleClick` 上（卡片内层 `div.group`，
 *   函数体是 `() => { F || Q() }`，Q 就是官方 `on_folder_double_click` /
 *   `on_file_double_click`：文件夹走 SPA 跳转、图片开 115 图片预览、视频新标签打开
 *   `/players/video/...`）。自己实现等于把 115 的私有打开逻辑重抄一遍：
 *   播放器路径、SPA 路由、文件夹权限判断任何一处变动都会静默失效。
 *   代理一个真双击事件，行为永远跟官方一致。
 *
 * 二、怎么抢在「选中」之前
 *   115 的选中挂在卡片根节点的 React `onClick` 上（React 18 把监听器挂在根容器，
 *   冒泡阶段）。我们在 `document` 捕获阶段先拿到 click：
 *   不是要拦的点击就原样放行；要拦的点击先 preventDefault + stopPropagation
 *   掐掉这次「选中」，再对 `.group` 补发 dblclick 交给 115。
 *
 * 三、真实双击 = click → click → dblclick，两层都要去重
 *   第一次 click 我们就已经代理打开了一次；第二次 click 若再代理就是重复打开。
 *   所以同一张卡（`data-file-id`，缺失时退回元素本身）在 `GRID_OPEN_DEDUPE_MS` 内
 *   只真正打开一次；窗口内的后续点击**拦截但不打开**——既不能重复打开，
 *   也不能漏回成「选中」。
 *
 *   光靠 click 去重还不够：浏览器随后仍会派发一次**原生 dblclick**，它绕过 click
 *   直接打到 115 的 React `onDoubleClick` 上，等于又打开一次（视频会开两个标签页）。
 *   因此 document 捕获阶段另外挂一个 dblclick 监听，只在
 *   「目标落在 `.file-grid-item` 内 + 卡片键 === 当前 `lastOpenKey` + 仍在去重窗口内」
 *   这三条同时成立时 preventDefault + stopPropagation 掐掉这次打开；
 *   其它 dblclick 一律放行——开关关掉后必须彻底恢复原生行为。
 *
 *   反过来，我们自己代理派发的那次 dblclick 绝不能被掐：派发前 `lastOpenKey` /
 *   `lastOpenAt` 已经更新，不打标记必然被上面三条命中、直接吞掉。所以合成事件上带
 *   `GRID_OPEN_SYNTHETIC_FLAG`，dblclick 监听器见到标记立即 return。
 *
 * 四、放行清单的由来（2026-12 真实网格 DOM）
 *   卡片结构：`div.file-grid-item[data-file-id] > div.group > …`
 *     - `div.absolute.z-20:not(.drag-handle)`：左上角勾选框的遮罩层，内含 `input[type=checkbox]`
 *     - `div.drag-handle`：拖拽手柄（拖到文件夹 / 面包屑）
 *     - `div[class*="group-hover:flex"]`：悬停才出现的操作栏（下载 / 更多…）
 *     - 带内联 `icon_star_type` 的元素：星标图标（点它是切星标，不是选中）
 *     - 带内联 `icon_remarks` / `title="查看备注"` 的 span：备注图标（点它是看备注）
 *   勾了文件之后（`.file-grid-item input[type="checkbox"]:checked` 存在）说明用户正在多选，
 *   此时整卡都交回 115 原生「点哪选哪」，不然「勾了 A 再点 B」会直接进 B。
 *
 * 五、只认封面与文件名两个热区
 *   早期实现是「除放行清单外，整张卡任意位置都打开」，115 新增的备注小图标不在清单里，
 *   点击被误当成打开。现在改成白名单：只有封面区（`.group > div.flex.justify-center`）
 *   和文件名（`.group > .text-center span.overflow-hidden.whitespace-nowrap`）触发打开，
 *   其它位置一律不拦截。放行清单继续保留，负责封面区内部的星标、解压按钮等。
 */
import { getModernSettings, subscribeModernSettings } from '../settings'

/** 要去重的时间窗（毫秒）：真人双击两下间隔远小于它，慢速连点也不该被吃掉 */
export const GRID_OPEN_DEDUPE_MS = 600

/**
 * 「别拦我」选择器：命中就交回 115 原生（结构见文件头第四节）
 *
 * 保持成字符串常量，方便测试直接按清单断言行为。
 */

/**
 * 网格悬浮菜单 / 更多下拉的兜底判据
 *
 * 结构清单（`group-hover:flex` 等）是 2026-12 实测的类名，115 改一次类名就全线失效；
 * 而网格本身对菜单位置没有硬约束，菜单完全可能被 portal 到 body（列表就是这样）。
 * 所以再加一条与类名无关的判据：**目标落在某个操作菜单容器里**——
 * 含 `[data-menu-action]` / `button[data-menu-label]`，或 `div.fixed` 弹出层里任意按钮。
 * 这些节点出现在卡片里时，点击语义是「按按钮」，绝不能被当成「打开这张卡」。
 */
export const GRID_OPEN_MENU_SELECTOR = [
  '[data-menu-action]',
  '[data-menu-label]',
  'div.fixed button',
].join(', ')

export const GRID_OPEN_PASS_SELECTOR = [
  'input',
  'button',
  'a',
  'label',
  'select',
  'textarea',
  '.drag-handle',
  'div.absolute.z-20:not(.drag-handle)',
  '[class*="group-hover:"]',
  '[style*="icon_star_type"]',
  '[title="查看备注"]',
  '[style*="icon_remarks"]',
  '.m115-grid-unarchive',
  '.m115-grid-delete',
  '.m115-grid-move',
  GRID_OPEN_MENU_SELECTOR,
].join(', ')

/**
 * 单击打开白名单：只认封面区与文件名两个热区
 *
 * 封面区是 `.group` 下包住缩略图/文件夹图标的那层 `div.flex.justify-center`；
 * 文件名是文字区里带 `overflow-hidden` 的标题 span，同一行里的备注图标没有这个类，
 * 不会被误命中。用白名单而不是把所有小图标逐个塞进放行清单，115 以后再加新图标
 * 也不会再次被「单击打开」抢走点击。
 */
export const GRID_OPEN_HOTZONE_SELECTOR = [
  '.group > div.flex.justify-center',
  '.group > .text-center span.overflow-hidden.whitespace-nowrap',
].join(', ')

const GRID_ITEM_SELECTOR = '.file-grid-item'

/** 多选进行中的判据：任一卡片已有勾选项 */
const GRID_CHECKED_SELECTOR = '.file-grid-item input[type="checkbox"]:checked'

/**
 * 合成 dblclick 标记：我们代理出去的那次双击不能被自己的「掐原生双击」拦掉
 *
 * 用常量 + 两个小函数读写，避免魔法字符串散落在各处（与 image-viewer 的
 * `NATIVE_VIEWER_FLAG` 同一套路）。
 */
export const GRID_OPEN_SYNTHETIC_FLAG = '__m115GridOpenSynthetic'

type FlaggedEvent = Event & Record<string, unknown>

function markSynthetic(event: Event): void {
  (event as FlaggedEvent)[GRID_OPEN_SYNTHETIC_FLAG] = true
}

function isSynthetic(event: Event): boolean {
  return (event as FlaggedEvent)[GRID_OPEN_SYNTHETIC_FLAG] === true
}

/**
 * 每个文档只保留一个实例
 *
 * 重复 init（热更新 / 重复挂载）若叠加两套监听，一次点击会被代理两次、直接开两次，
 * 所以新实例先停掉旧实例。
 */
const activeInstances = new WeakMap<Document, () => void>()

/**
 * 这次点击是否该原样放行给 115 原生
 *
 * 只承认卡片内部的命中：卡片外层祖先身上的同名类（例如容器自己也可能带
 * `group-hover:` 这类类名）不能一票否决整张卡，否则单击会全线失效。
 */
function isPassTarget(target: Element | null, item: Element, group: Element | null): boolean {
  // 理论上 click 的 target 恒为元素；拿不到就按放行处理，绝不误拦
  if (!target) return true

  const hit = target.closest(GRID_OPEN_PASS_SELECTOR)
  if (!hit || hit === item || hit === group) return false
  return item.contains(hit)
}

/** 这次点击是否落在「封面」或「文件名」热区内（只认这两个位置，其它位置不拦截） */
function isHotTarget(target: Element | null, item: Element, group: Element | null): boolean {
  if (!target) return false

  const hit = target.closest(GRID_OPEN_HOTZONE_SELECTOR)
  if (!hit || hit === item || hit === group) return false
  return item.contains(hit)
}

/**
 * 启动新版网格「单击打开」
 *
 * @returns 清理函数（移除监听与设置订阅；重复调用无副作用）
 */
export function initModernGridOpen(doc: Document = document): () => void {
  activeInstances.get(doc)?.()

  let running = false
  let onClick: ((event: MouseEvent) => void) | null = null
  let onDblclick: ((event: MouseEvent) => void) | null = null
  /** 去重窗口状态：上一次真正打开的卡片键与时间点（局部变量，不挂 window） */
  let lastOpenKey: string | Element | null = null
  let lastOpenAt = 0

  const handleClick = (event: MouseEvent) => {
    // 非左键 / 带修饰键：保留原生多选手势（Ctrl 点选、Shift 连选）
    if (event.button !== 0) return
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    // 别人已经拦过的点击不再二次加工（例如布局里的其它拦截器）
    if (event.defaultPrevented) return

    const target = event.target as Element | null
    const item = target?.closest?.(GRID_ITEM_SELECTOR) ?? null
    if (!item) return

    const group = item.querySelector<HTMLElement>(':scope > .group')
    if (isPassTarget(target, item, group)) return
    // 只认封面与文件名两个热区：备注图标、日期、留白等一律原样交给 115
    if (!isHotTarget(target, item, group)) return

    // 多选进行中：整卡放行，保持 115 原生「点哪选哪」
    if (doc.querySelector(GRID_CHECKED_SELECTOR)) return

    const key = item.getAttribute('data-file-id') || item
    const now = Date.now()
    const repeated = key === lastOpenKey && now - lastOpenAt < GRID_OPEN_DEDUPE_MS

    // 拦截这次 click = 不给 115 的 onClick 选中；窗口内重复点击也只拦不开
    event.preventDefault()
    event.stopPropagation()
    if (repeated) return

    lastOpenKey = key
    lastOpenAt = now

    // 代理双击（detail: 2 让 115 / React 侧看到的是正常双击）。
    // 必须带合成标记：此时 lastOpenKey / lastOpenAt 已更新，下面 handleDblclick 的
    // 去重条件会立刻命中，不加标记就会被自己吞掉、一次都打不出去。
    const synthetic = new MouseEvent('dblclick', {
      bubbles: true,
      cancelable: true,
      detail: 2,
    })
    markSynthetic(synthetic)
    ;(group ?? item).dispatchEvent(synthetic)
  }

  /**
   * 掐掉「真实双击的第二次打开」
   *
   * 浏览器在两次 click 之后还会派发原生 dblclick，它绕过 click 去重直打 115 的
   * React `onDoubleClick`。只拦「刚由我们打开过的那张卡、且仍在窗口内」这一次，
   * 其它 dblclick（别的卡、开关关掉后的原生行为）全部放行。
   */
  const handleDblclick = (event: MouseEvent) => {
    // 我们自己代理的那次：放行，否则打开会被自己拦掉
    if (isSynthetic(event)) return

    const target = event.target as Element | null
    const item = target?.closest?.(GRID_ITEM_SELECTOR) ?? null
    if (!item) return

    const key = item.getAttribute('data-file-id') || item
    if (key !== lastOpenKey) return
    if (Date.now() - lastOpenAt >= GRID_OPEN_DEDUPE_MS) return

    event.preventDefault()
    event.stopPropagation()
  }

  const start = () => {
    if (running) return
    running = true
    onClick = handleClick
    onDblclick = handleDblclick
    // 捕获阶段：React 的 onClick 挂在根容器的冒泡阶段，这里一定更早
    doc.addEventListener('click', onClick, true)
    // 同样捕获阶段：一定要早于 115 的 onDoubleClick，才能把这次双击掐死
    doc.addEventListener('dblclick', onDblclick, true)
  }

  const stop = () => {
    if (!running) return
    running = false
    if (onClick) doc.removeEventListener('click', onClick, true)
    if (onDblclick) doc.removeEventListener('dblclick', onDblclick, true)
    onClick = null
    onDblclick = null
    // 关掉开关后重新打开，不该继承上一轮的 600ms 窗口
    lastOpenKey = null
    lastOpenAt = 0
  }

  const apply = (enabled: boolean) => {
    if (enabled === running) return
    if (enabled) start()
    else stop()
  }

  apply(getModernSettings().gridClickOpen)
  const unsubscribe = subscribeModernSettings(settings => apply(settings.gridClickOpen))

  const dispose = () => {
    unsubscribe()
    apply(false)
    if (activeInstances.get(doc) === dispose) activeInstances.delete(doc)
  }

  activeInstances.set(doc, dispose)
  return dispose
}