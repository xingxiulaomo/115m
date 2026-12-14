import { describe, expect, it } from 'vitest'
import {
  buildModernListUrl,
  buildModernPlayerUrl,
  isModernPlayerPath,
  parseModernPlayerRoute,
} from './route'

describe('新版播放器路由', () => {
  it('识别播放器路径，且要求带 pickCode', () => {
    expect(isModernPlayerPath('/players/video/e5al450bau63lzlpe')).toBe(true)
    expect(isModernPlayerPath('/players/video/')).toBe(false)
    expect(isModernPlayerPath('/storage/allfiles')).toBe(false)
    expect(isModernPlayerPath('/web/lixian/master/video/')).toBe(false)
  })

  it('解析 pickCode / name / fid', () => {
    const route = parseModernPlayerRoute(
      '/players/video/e5al450bau63lzlpe',
      '?name=%E6%B5%8B%E8%AF%95.mp4&fid=3539710748961801401&sort_field=user_ptime&sort_asc=0',
    )
    expect(route).toEqual({
      pickCode: 'e5al450bau63lzlpe',
      name: '测试.mp4',
      fileId: '3539710748961801401',
    })
  })

  it('非播放器路径返回 null', () => {
    expect(parseModernPlayerRoute('/storage/allfiles', '?name=a')).toBeNull()
    expect(parseModernPlayerRoute('/players/video/', '')).toBeNull()
  })

  it('解码 pickCode 的转义字符', () => {
    expect(parseModernPlayerRoute('/players/video/a%20b', '')?.pickCode).toBe('a b')
  })

  it('切集只替换 path 里的 pickCode，保留其它参数', () => {
    const url = buildModernPlayerUrl(
      'pc2',
      '?name=old.mp4&fid=f1&sort_field=user_ptime&sort_asc=0',
      { name: 'new.mp4', fileId: 'f2' },
    )
    expect(url).toBe('/players/video/pc2?name=new.mp4&fid=f2&sort_field=user_ptime&sort_asc=0')
  })

  it('关闭回列表：有 cid 带目录，没有回全部文件', () => {
    expect(buildModernListUrl('123')).toBe('/storage/allfiles?cid=123')
    expect(buildModernListUrl()).toBe('/storage/allfiles')
  })
})
