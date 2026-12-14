/**
 * 115 图片 CDN 的档位 URL（零接口、零额外签名）
 *
 * 实测（thumb.115.com，同一张 2160×2880 的图）：
 *   `_100`  100×133    4.5 KB  ← 列表缩略图，本来就在浏览器缓存里
 *   `_200`  200×267     14 KB
 *   `_800`  800×1067   168 KB
 *   `_0`    2160×2880  1.6 MB  ← 原图，且是 baseline JPEG（不能渐进渲染）
 *
 * 后缀换掉即可，`s` / `t` 签名对四个档位通用，所以不需要解析 302、不需要请求接口。
 */

export type ImageVariantSize = '100' | '200' | '800' | '0'

/** 列表里已在显示的尺寸：打开查看器的第一帧用它，0 请求 */
export const VARIANT_THUMB: ImageVariantSize = '100'
/** 中图：绝大多数屏幕全屏观看已足够 */
export const VARIANT_LARGE: ImageVariantSize = '800'
/** 原图：只在放大或长停留时补 */
export const VARIANT_FULL: ImageVariantSize = '0'

/** 是否 115 缩略图服务（只有它支持多档位，别的图不能乱改后缀） */
export function isThumbServiceUrl(url: string): boolean {
  return /(^|\/\/)thumb\.115\.com\//.test(url)
}

/**
 * 把图片 URL 换成指定档位。
 *
 * 只动**最后一段** `_数字`（后面紧跟 `?`、`.` 或字符串结尾）。
 * 文件名本身可能带 `IMG_2024` 这种下划线数字，若替换成它是第一个匹配就会
 * 拼出一个 404 的 URL——浏览器随即在画面上画出"图挂了"的占位框。
 *
 * 非 115 缩略图域名的 URL 原样返回，调用方无需判断来源。
 */
export function withImageVariant(url: string, size: ImageVariantSize): string {
  if (!url || !isThumbServiceUrl(url)) return url

  const matches = [...url.matchAll(/_(\d+)(?=[?.]|$)/g)]
  if (!matches.length) return url

  const last = matches[matches.length - 1]
  const start = last.index ?? 0
  return `${url.slice(0, start)}_${size}${url.slice(start + last[0].length)}`
}
