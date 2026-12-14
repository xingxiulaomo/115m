/**
 * 115 侧栏导航项目录（纯数据，零逻辑）
 *
 * 新旧两版共用的唯一事实来源：id / 标题 / 图标 / 路由。
 * 这里**不包含**任何顺序、启用状态、渲染逻辑——那些各自属于对应版本。
 */

export interface NavCatalogEntry {
  /** 稳定标识，一旦发布不可更改（用户配置里存的就是它） */
  id: string
  /** 显示名 */
  title: string
  /** 图标地址（115 官方 CDN 相对路径，自动跟随当前域名） */
  icon: string
  /** 点击后跳转的路由 */
  href: string
}

export const NAV_CATALOG: readonly NavCatalogEntry[] = [
  { id: 'wangpan', title: '全部文件', icon: '/icons/storage/channel_all_files.svg', href: '/storage/allfiles?cid=0&mode=wangpan' },
  { id: 'clouddownload', title: '云下载', icon: '/icons/storage/channel_cloud_download.svg', href: '/storage/clouddownload' },
  { id: 'star', title: '星标文件', icon: '/icons/storage/channel_starred_files.svg', href: '/storage/starredfiles' },
  { id: 'upload', title: '最近上传', icon: '/icons/storage/channel_recent_upload.svg', href: '/storage/recentupload' },
  { id: 'recyclebin', title: '回收站', icon: '/icons/storage/channel_recycle_bin.svg', href: '/storage/recyclebin' },
  { id: 'receive', title: '最近接收', icon: '/icons/storage/channel_recent_receive.svg', href: '/storage/recentreceive' },
  { id: 'operations', title: '最近操作', icon: '/icons/storage/channel_recent_operations.svg', href: '/storage/recentoperations' },
  { id: 'tags', title: '文件标签', icon: '/icons/storage/channel_file_tags.svg', href: '/storage/filetags' },
  { id: 'share', title: '链接分享', icon: '/icons/storage/channel_link_share.svg', href: '/storage/linkshare' },
  { id: 'local', title: '已下本地', icon: '/icons/storage/channel_local_download.svg', href: '/storage/localdownload' },
  { id: 'listen', title: '我听', icon: '/icons/storage/channel_my_listen.svg', href: '/storage/mylisten' },
  { id: 'watch', title: '我看', icon: '/icons/storage/channel_my_watch.svg', href: '/storage/mywatch' },
  { id: 'family', title: '家庭共享', icon: '/icons/storage/channel_family_share.svg', href: '/storage/familyshare' },
  { id: 'notes', title: '记事', icon: '/icons/popup/note.svg', href: '/storage/notes' },
  { id: 'album', title: '相册', icon: '/icons/popup/photo.svg', href: '/storage/album' },
  { id: 'wechat', title: '微信文件', icon: '/icons/popup/wechat.svg', href: '/storage/wechatbackup?tab=All' },
] as const

const BY_ID = new Map(NAV_CATALOG.map(entry => [entry.id, entry]))

/** 按 id 查目录项，未知 id 返回 undefined */
export function getNavEntry(id: string): NavCatalogEntry | undefined {
  return BY_ID.get(id)
}

/**
 * 按给定的 id 顺序解析成目录项数组
 * 未知 id 会被静默丢弃（配置里留了旧版本已删除的功能时不会崩）
 */
export function resolveNavEntries(ids: readonly string[]): NavCatalogEntry[] {
  const result: NavCatalogEntry[] = []
  for (const id of ids) {
    const entry = BY_ID.get(id)
    if (entry) result.push(entry)
  }
  return result
}
