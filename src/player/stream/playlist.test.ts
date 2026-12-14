import { describe, expect, it } from 'vitest'
import { normalizePlaylistItems } from './playlist'

describe('normalizePlaylistItems', () => {
  it('maps raw playlist items into overlay items', () => {
    expect(normalizePlaylistItems([
      {
        fid: '1',
        fc: 0,
        fn: '视频A',
        fl: 0,
        fp: '',
        fs: 2048,
        fm: '',
        ic: '',
        pick_code: 'pc1',
        s: 2048,
        m: 1,
        iv: 1,
        play_long: 100,
        sha: 'sha1',
        u: 'https://cdnimg.115.com/x/cover/a.jpg',
      },
    ])).toEqual([
      {
        pickCode: 'pc1',
        fileId: '1',
        name: '视频A',
        size: '2.00 KB',
        isMarked: true,
        duration: 100,
        sha: 'sha1',
        cid: '',
        coverUrl: 'https://cdnimg.115.com/x/cover/a.jpg',
      },
    ])
  })

  it('iv 为 1 但未星标（m 为 0）时不应被误判为星标', () => {
    const [item] = normalizePlaylistItems([{
      fid: '10',
      fc: 0,
      fn: '未星标视频.mp4',
      fl: 0,
      fp: '',
      fs: 1024,
      fm: '',
      ic: '',
      pc: 'pc10',
      pick_code: 'pc10',
      n: '未星标视频.mp4',
      s: 1024,
      m: 0,
      iv: 1,
    }])
    expect(item.isMarked).toBe(false)
  })

  it('官方未生成封面时 coverUrl 为空串', () => {
    const [item] = normalizePlaylistItems([{
      fid: '2',
      fc: 0,
      fn: '无封面.mp4',
      fl: 0,
      fp: '',
      fs: 1,
      fm: '',
      ic: '',
      pc: 'pc2',
      pick_code: 'pc2',
      n: '无封面.mp4',
      s: 1,
    }])
    expect(item.coverUrl).toBe('')
  })

  it('把列表接口的 fl 标签数组映射成 labels，形状不对时留空', () => {
    const [withLabels] = normalizePlaylistItems([{
      fid: '3',
      fc: 0,
      fn: '带标签.mp4',
      fp: '',
      fs: 1,
      fm: '',
      ic: '',
      pick_code: 'pc3',
      pc: 'pc3',
      n: '带标签.mp4',
      s: 1,
      fl: [{ id: 9, name: '停更', color: '#FFC132' }, { id: 10, name: '追更' }],
    }])
    expect(withLabels.labels).toEqual([
      { id: '9', name: '停更', color: '#FFC132' },
      { id: '10', name: '追更' },
    ])

    // 接口有时给 0（计数）或残缺数据：一律当作「没有标签」
    const [noLabels] = normalizePlaylistItems([{
      fid: '4',
      fc: 0,
      fn: 'x.mp4',
      fp: '',
      fs: 1,
      fm: '',
      ic: '',
      pick_code: 'pc4',
      pc: 'pc4',
      n: 'x.mp4',
      s: 1,
      fl: 0,
    }])
    expect(noLabels.labels).toBeUndefined()
  })
})
