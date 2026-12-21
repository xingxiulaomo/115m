import { startModernRuntimeWatch } from './runtime-watch'
import { initModernSidebar } from './sidebar'
import { initModernListCover } from './list-cover'
import { initModernGridCover } from './grid-cover'
import { initModernGridOpen } from './grid-open'
import { initModernGridToolbar } from './grid-toolbar'
import { initModernGridSizePill } from './grid-size-pill'
import { initModernGridQuickDelete } from './grid-quick-delete'
import { initModernGridQuickMove } from './grid-quick-move'
import { initModernGridUnarchive } from './grid-unarchive'
import { createFidMapLoader } from './list-fid-map'
import { initModernNativePlay } from './list-native-play'
import { initModernListDownload } from './list-download'
import { initModernImageViewer } from './image-viewer'
import { initModernNativeImageMenu } from './list-native-image'
import { initModernListUnarchive } from './list-unarchive'
import { initModernQuickMenu } from './list-quick-menu'
import { initModernListSync } from './list-sync'
import { initModernListScroll } from './list-scroll'
import { initModernDragUpload } from './list-drag-upload'
import { initModernToast } from './toast'
import { calibrateUnsyncedProgress } from '../../player/adapters/history'

/**
 * 115 新版 SPA 专属驱动入口
 */
export function initModern(doc: Document = document) {
  // 0. 扩展重载看护：旧页面立刻提示「扩展已更新，点击刷新页面」（与旧版一致）
  startModernRuntimeWatch()
  // 崩溃兜底（与旧版一致）：把「本地已写、云端没写上」的播放进度校准回云端
  //（通常 0~1 条），保证突然关浏览器后刷新新版网盘列表，「观看至X%」也准确
  void calibrateUnsyncedProgress()
  // 1. 初始化 72px 极简左侧栏与设置面板
  initModernSidebar(doc)
  // 1.5 目录级 fid→pickCode / 视频时长元数据：列表行与网格共用，切目录只取一次数
  const loadFidMap = createFidMapLoader(doc)
  // 2. 列表视频封面放大（只吃原生云端封面，不抽帧）
  initModernListCover(doc)
  // 2.5 网格视图封面放大：卡片 168×224 + 封面铺满 + 缩略图 `_100` 升 `_200` + 视频时长角标
  initModernGridCover(doc, { loadFidMap })
  // 2.6 网格视图单击打开：点封面或文件名 = 打开（代理 115 原生双击），其余位置保持原生语义
  initModernGridOpen(doc)
  // 2.7 网格视图顶部工具栏：全选当前页 + 四字段排序（对齐列表顶栏，排序走原生 FileList 回调）
  initModernGridToolbar(doc)
  // 2.75 网格模式视图切换下方「原生 / 大图」尺寸胶囊：只改 gridCardSize，封面档位随设置联动
  initModernGridSizePill(doc)
  // 2.8 网格卡片悬停「删除」胶囊：走原生 on_delete 确认框，快捷删除到回收站
  initModernGridQuickDelete(doc)
  // 2.9 网格卡片左下角「移动到…」：走原生 on_move 文件选择器（压缩包让位给解压）
  initModernGridQuickMove(doc)
  // 4. 行悬浮菜单注入「115播放」（走 115 原生播放器）
  initModernNativePlay(doc, { loadFidMap })
  // 5. 行悬浮菜单「下载」改走直链（与旧版一致，可被 IDM/aria2 接管）
  initModernListDownload(doc, { loadFidMap })
  // 6. 图片点击改用 115m 大图查看器（渐进加载，拦截原生那 1.6MB 原图）
  initModernImageViewer(doc, { loadFidMap })
  // 6.5 网格视图「解压」悬浮按钮：只给压缩包卡片补一颗角标，补上网格模式缺失的解压入口
  initModernGridUnarchive(doc, { loadFidMap })
  // 7. 图片行悬浮菜单最左加「115看图」，需要原生能力时走 115 官方看图器
  initModernNativeImageMenu(doc)
  // 8. 压缩包解压：行菜单「解压」+ 勾选后的顶部「批量解压」（新版 115 本身没有解压）
  initModernListUnarchive(doc, { loadFidMap })
  // 8.5 悬浮菜单快捷按钮：隐藏不用的原生按钮（默认分享），把「更多」里的
  //     常用功能（默认标签/备注）加进行悬浮菜单，点击转发原生弹窗
  initModernQuickMenu(doc)
  // 9. 监听跨 Tab / 播放器发出的移动与删除广播，实时同步网盘列表行
  initModernListSync(doc)
  // 10. 滚动位置记忆：面包屑/浏览器返回恢复离开时的位置，进新目录仍回顶（会话级按 cid 记录）
  initModernListScroll(doc)
  // 11. 网页图片/链接直接拖拽上传：拦截非文件 drop，后台下载原图并唤起原生上传
  initModernDragUpload(doc)
  // 12. 全局 Toast 重塑：将官方 170px 巨大遮挡橙色方块改造为现代顶部轻量胶囊
  initModernToast(doc)
}
