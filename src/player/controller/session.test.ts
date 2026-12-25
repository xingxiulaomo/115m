// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlaybackSession } from './session'
import { MoveDialog } from '../ui/move-dialog'
import { loadBreadcrumbByCid } from '../adapters/playlist'
import { prepareQualitySource, revokeMasterHlsBlobUrl } from '../stream/stream-builder'
import { releaseCoverSession } from '../adapters/thumbnail'
import { saveQualityPreference } from '../services/history'
import { PLAYBACK_MODE_STORAGE_KEY } from '../services/playback-mode'
import { clearToast } from '../../shared/ui/toast'

vi.mock('../services/history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/history')>()
  return { ...actual, saveQualityPreference: vi.fn() }
})

vi.mock('../ui/move-dialog', () => {
  return {
    MoveDialog: vi.fn(),
  }
})

vi.mock('../adapters/playlist', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../adapters/playlist')>()
  return {
    ...actual,
    loadPlaylist: vi.fn().mockResolvedValue({ items: [], path: [] }),
    loadBreadcrumb: vi.fn().mockResolvedValue([{ cid: 'target-cid', name: '新目录' }]),
    loadBreadcrumbByCid: vi.fn().mockResolvedValue([{ cid: 'target-cid', name: '新目录' }]),
    fetchPlaylistProgressMap: vi.fn().mockResolvedValue({}),
  }
})

vi.mock('../stream/stream-builder', () => {
  return {
    resolvePlaybackSources: vi.fn(),
    prepareQualitySource: vi.fn(),
    revokeMasterHlsBlobUrl: vi.fn(),
  }
})

vi.mock('../adapters/files', () => {
  return {
    downloadVideo: vi.fn(),
    loadFavorite: vi.fn(),
    loadVideoMeta: vi.fn().mockResolvedValue(null),
    removeVideo: vi.fn(),
    setFavorite: vi.fn(),
  }
})

vi.mock('../adapters/subtitles', () => {
  return {
    loadSubtitleCues: vi.fn(),
    loadSubtitleList: vi.fn().mockResolvedValue([]),
  }
})

vi.mock('../adapters/thumbnail', () => {
  return {
    cancelPendingPreview: vi.fn(),
    getPreciseCover: vi.fn(),
    loadCoverWithPreview: vi.fn(),
    releaseCoverSession: vi.fn(),
    warmUpCoverSession: vi.fn(),
  }
})

vi.mock('../services/exit', () => {
  return {
    exitPlayer: vi.fn(),
  }
})

describe('PlaybackSession - moveEpisode', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.history.replaceState(null, '', '/player/?pickcode=p1&cid=root')
  })

  it('移动当前正在播放的视频：保持正常播放，不切集、不退出，更新 cid 与面包屑，并从列表中移除且连播不断链', async () => {
    const fakeCore = {
      store: {
        subscribe: vi.fn(() => () => {}),
      },
      on: vi.fn(),
    } as any

    const session = new PlaybackSession(fakeCore, {
      pickCode: 'p1',
      cid: 'root',
      title: '第1集',
      fileSize: '100MB',
      isFavorite: false,
    })

    session.content.set({
      pickCode: 'p1',
      cid: 'root',
      playlist: [
        { pickCode: 'p1', fileId: 'f1', name: '第1集', cid: 'root' },
        { pickCode: 'p2', fileId: 'f2', name: '第2集', cid: 'root' },
      ],
    })

    const switchToSpy = vi.spyOn(session, 'switchTo').mockResolvedValue()

    vi.mocked(MoveDialog).mockImplementation(function () {
      return {
        show: vi.fn().mockResolvedValue({ moved: true, targetCid: 'folder-archive' }),
      } as any
    } as any)

    await session.moveEpisode('p1')

    // 移动瞬间绝不切集
    expect(switchToSpy).not.toHaveBeenCalled()

    // content 的 cid 已更新
    const content = session.content.get()
    expect(content.cid).toBe('folder-archive')

    // p1 已从播放列表中剔除，列表只剩 p2
    expect(content.playlist).toHaveLength(1)
    expect(content.playlist[0].pickCode).toBe('p2')

    // URL 中的 cid 已同步更新
    expect(new URLSearchParams(window.location.search).get('cid')).toBe('folder-archive')

    // 面包屑按目标 cid 重新拉取（不等 /files/video 的 parent_id 回填）
    expect(loadBreadcrumbByCid).toHaveBeenCalledWith('folder-archive')

    // 随后用户点击「下一集」：顺畅切到原来的下一集 p2
    session.next()
    expect(switchToSpy).toHaveBeenCalledWith('p2', { autoPlay: true, keepPlaylistOpen: true })
  })

  it('移动当前集：选择器给出的目标路径立刻生效，随后按 cid 校正', async () => {
    vi.mocked(loadBreadcrumbByCid).mockResolvedValueOnce([{ cid: 'cid-archive', name: '归档' }])
    const fakeCore = {
      store: { subscribe: vi.fn(() => () => {}) },
      on: vi.fn(),
    } as any

    const session = new PlaybackSession(fakeCore, {
      pickCode: 'p1',
      cid: 'root',
      title: '第1集',
      fileSize: '100MB',
      isFavorite: false,
      // 新版注入的原生选择器：移动成功且当场就能给出目标路径
      moveTargetPicker: {
        pick: vi.fn().mockResolvedValue({
          moved: true,
          targetCid: 'cid-archive',
          targetPath: [
            { cid: 'cid-root', name: '根目录' },
            { cid: 'cid-archive', name: '归档' },
          ],
        }),
      },
    })

    session.content.set({
      pickCode: 'p1',
      cid: 'root',
      playlist: [
        { pickCode: 'p1', fileId: 'f1', name: '第1集', cid: 'root' },
        { pickCode: 'p2', fileId: 'f2', name: '第2集', cid: 'root' },
      ],
      path: [{ cid: 'cid-root', name: '根目录' }],
    })

    await session.moveEpisode('p1')

    // 选择器返回的路径当场落地（不等任何接口）
    expect(session.content.get().path[session.content.get().path.length - 1]).toEqual({ cid: 'cid-archive', name: '归档' })
    expect(loadBreadcrumbByCid).toHaveBeenCalledWith('cid-archive')
  })

  it('移动非当前剧集：从播放列表中剔除，不影响当前播放', async () => {
    const fakeCore = {
      store: {
        subscribe: vi.fn(() => () => {}),
      },
      on: vi.fn(),
    } as any

    const session = new PlaybackSession(fakeCore, {
      pickCode: 'p1',
      cid: 'root',
      title: '第1集',
      fileSize: '100MB',
      isFavorite: false,
    })

    session.content.set({
      pickCode: 'p1',
      cid: 'root',
      playlist: [
        { pickCode: 'p1', fileId: 'f1', name: '第1集', cid: 'root' },
        { pickCode: 'p2', fileId: 'f2', name: '第2集', cid: 'root' },
      ],
    })

    const switchToSpy = vi.spyOn(session, 'switchTo').mockResolvedValue()

    vi.mocked(MoveDialog).mockImplementation(function () {
      return {
        show: vi.fn().mockResolvedValue({ moved: true, targetCid: 'folder-archive' }),
      } as any
    } as any)

    await session.moveEpisode('p2')

    // 绝不切集
    expect(switchToSpy).not.toHaveBeenCalled()

    // p2 已从播放列表中剔除
    const content = session.content.get()
    expect(content.playlist).toHaveLength(1)
    expect(content.playlist[0].pickCode).toBe('p1')
    expect(content.cid).toBe('root')
  })
})

describe('PlaybackSession - 自动连播', () => {
  function createSession() {
    const fakeCore = {
      store: { subscribe: vi.fn(() => () => {}) },
      onEnded: vi.fn(() => () => {}),
    } as any
    return new PlaybackSession(fakeCore, {
      pickCode: 'p1',
      cid: 'root',
      title: '第1集',
      fileSize: '100MB',
      isFavorite: false,
    })
  }

  it('播完自动切到下一集（续播策略交给云端断点决定）', () => {
    const session = createSession()
    session.content.set({
      pickCode: 'p1',
      playlist: [
        { pickCode: 'p1', fileId: 'f1', name: '第1集', cid: 'root' },
        { pickCode: 'p2', fileId: 'f2', name: '第2集', cid: 'root' },
      ],
    })
    const switchToSpy = vi.spyOn(session, 'switchTo').mockResolvedValue()

    ;(session as any).autoAdvance()

    expect(switchToSpy).toHaveBeenCalledWith('p2', { autoPlay: true, keepPlaylistOpen: true })
  })

  it('当前集移动后从列表移出：播完时仍能连播到原下一集', async () => {
    const session = createSession()
    session.content.set({
      pickCode: 'p1',
      cid: 'root',
      playlist: [
        { pickCode: 'p1', fileId: 'f1', name: '第1集', cid: 'root' },
        { pickCode: 'p2', fileId: 'f2', name: '第2集', cid: 'root' },
      ],
    })
    vi.mocked(MoveDialog).mockImplementation(function () {
      return {
        show: vi.fn().mockResolvedValue({ moved: true, targetCid: 'folder-archive' }),
      } as any
    } as any)

    await session.moveEpisode('p1')
    expect(session.content.get().playlist.some(e => e.pickCode === 'p1')).toBe(false)

    const switchToSpy = vi.spyOn(session, 'switchTo').mockResolvedValue()
    ;(session as any).autoAdvance()

    expect(switchToSpy).toHaveBeenCalledWith('p2', { autoPlay: true, keepPlaylistOpen: true })
  })

  it('已看完的集回写列表时清除进度条并标记 watched', () => {
    const session = createSession()
    ;(session as any).core = { store: { get: () => ({ currentTime: 100, duration: 100 }) } }
    session.content.set({
      pickCode: 'p1',
      playlist: [{ pickCode: 'p1', fileId: 'f1', name: '第1集', cid: 'root', progressSec: 22, progressPercent: 52 }],
    })

    ;(session as any).syncPlaylistProgress('p1')

    const item = session.content.get().playlist[0]
    expect(item.progressPercent).toBeUndefined()
    expect(item.progressSec).toBeUndefined()
    expect(item.watched).toBe(true)
  })

  it('未看完的集回写最新进度并清除 watched', () => {
    const session = createSession()
    ;(session as any).core = { store: { get: () => ({ currentTime: 50, duration: 100 }) } }
    session.content.set({
      pickCode: 'p1',
      playlist: [{ pickCode: 'p1', fileId: 'f1', name: '第1集', cid: 'root', watched: true }],
    })

    ;(session as any).syncPlaylistProgress('p1')

    const item = session.content.get().playlist[0]
    expect(item.progressPercent).toBe(50)
    expect(item.progressSec).toBe(50)
    expect(item.watched).toBeUndefined()
  })

  it('单集循环模式原地重播，不切集', () => {
    const session = createSession()
    const seekSpy = vi.fn()
    const playSpy = vi.fn()
    ;(session as any).core = { store: { get: vi.fn() }, seekTo: seekSpy, play: playSpy } as any
    session.content.set({
      pickCode: 'p1',
      mode: 'loop-one',
      playlist: [{ pickCode: 'p1', fileId: 'f1', name: '第1集', cid: 'root' }],
    })
    const switchToSpy = vi.spyOn(session, 'switchTo').mockResolvedValue()

    ;(session as any).autoAdvance()

    expect(seekSpy).toHaveBeenCalledWith(0)
    expect(playSpy).toHaveBeenCalled()
    expect(switchToSpy).not.toHaveBeenCalled()
  })
})

describe('PlaybackSession - 画质偏好记忆与丝滑降级托底', () => {
  beforeEach(() => {
    vi.mocked(saveQualityPreference).mockClear()
    vi.mocked(prepareQualitySource).mockReset()
    vi.mocked(revokeMasterHlsBlobUrl).mockClear()
    clearToast()
  })

  function createSession(options?: { effectiveTime?: number, currentTime?: number, quality?: string, hasHlsOption?: boolean }) {
    const effectiveTime = options?.effectiveTime ?? 0
    const currentTime = options?.currentTime ?? 0
    const core = {
      load: vi.fn(),
      store: { subscribe: vi.fn(() => () => {}), get: vi.fn(() => ({ currentTime })) },
      onEnded: vi.fn(() => () => {}),
      restoreTime: vi.fn(),
      getEffectiveTime: vi.fn(() => effectiveTime),
    } as any
    const session = new PlaybackSession(core, {
      pickCode: 'p1',
      cid: 'root',
      title: '第1集',
      fileSize: '100MB',
      isFavorite: false,
    })
    ;(session as any).qualityOptions = options?.hasHlsOption === false
      ? [{ label: '无损', quality: 9999, url: 'u-lossless' }]
      : [
          { label: '无损', quality: 9999, url: 'u-lossless' },
          { label: '115原画', quality: 9999, url: 'u-hls.m3u8' },
        ]
    session.content.set({ pickCode: 'p1', quality: options?.quality ?? '无损' })
    return { session, core }
  }

  it('用户手动切换成功后写入偏好并保留当前播放进度与 preserveProgress', async () => {
    vi.mocked(prepareQualitySource).mockResolvedValue({ src: 'blob:hls-1', type: 'application/x-mpegurl', label: '115原画', isBlob: true })
    const { session, core } = createSession({ effectiveTime: 420 })
    await session.setQuality('115原画', true)
    expect(saveQualityPreference).toHaveBeenCalledWith('p1', '115原画', 9999)
    expect(core.load).toHaveBeenCalledWith('blob:hls-1', 'application/x-mpegurl', true, 420, { preserveProgress: true })
  })

  it('自动降级（默认参数）不写偏好', async () => {
    vi.mocked(prepareQualitySource).mockResolvedValue({ src: 'v.mp4', type: 'video/mp4', label: '115原画', isBlob: false })
    const { session } = createSession()
    await session.setQuality('115原画')
    expect(saveQualityPreference).not.toHaveBeenCalled()
  })

  it('fallBackToHls 触发永久性故障（default/black-screen/zero-frames/media-error）时将 115原画 存入偏好', async () => {
    vi.mocked(prepareQualitySource).mockResolvedValue({ src: 'blob:hls-1', type: 'application/x-mpegurl', label: '115原画', isBlob: true })
    const { session, core } = createSession({ effectiveTime: 185 })
    ;(session as any).currentMasterText = '#EXTM3U\n#MOCK'
    ;(session as any).fallBackToHls('black-screen')
    await Promise.resolve()
    expect(prepareQualitySource).toHaveBeenCalledWith(
      { label: '115原画', quality: 9999, url: 'u-hls.m3u8' },
      'p1',
      '#EXTM3U\n#MOCK',
    )
    expect(core.load).toHaveBeenCalledWith('blob:hls-1', 'application/x-mpegurl', true, 185, { preserveProgress: true })
    expect(saveQualityPreference).toHaveBeenCalledWith('p1', '115原画', 9999)
    expect(document.querySelector('.m115-toast')?.textContent).toBe('无损编码暂不支持，已自动切换为 115原画')

    // 默认参数同样视作永久性错误写入偏好
    vi.mocked(saveQualityPreference).mockClear()
    const { session: session2 } = createSession()
    ;(session2 as any).fallBackToHls()
    await Promise.resolve()
    expect(saveQualityPreference).toHaveBeenCalledWith('p1', '115原画', 9999)
  })

  it('fallBackToHls 触发临时性卡顿（playback-stall/startup-timeout）时降级切换但不永久写入偏好', async () => {
    vi.mocked(prepareQualitySource).mockResolvedValue({ src: 'blob:hls-1', type: 'application/x-mpegurl', label: '115原画', isBlob: true })
    for (const reason of ['playback-stall', 'startup-timeout'] as const) {
      vi.mocked(saveQualityPreference).mockClear()
      const { session, core } = createSession({ effectiveTime: 66 })
      ;(session as any).fallBackToHls(reason)
      await Promise.resolve()
      expect(core.load).toHaveBeenCalledWith('blob:hls-1', 'application/x-mpegurl', true, 66, { preserveProgress: true })
      expect(saveQualityPreference).not.toHaveBeenCalled()
      expect(document.querySelector('.m115-toast')?.textContent).toBe('无损加载较慢，已自动切换为 115原画')
    }
  })

  it('当前画质已是 115原画 时忽略 fallBackToHls，不重复切流也不弹假提示', async () => {
    const { session, core } = createSession({ quality: '115原画' })
    ;(session as any).fallBackToHls('media-error')
    await Promise.resolve()
    expect(prepareQualitySource).not.toHaveBeenCalled()
    expect(core.load).not.toHaveBeenCalled()
    expect(document.querySelector('.m115-toast')).toBeNull()
  })

  it('无可用 HLS 备选时弹出明确提示 Toast 而非静默黑屏', () => {
    const { session, core } = createSession({ hasHlsOption: false })
    ;(session as any).fallBackToHls('black-screen')
    expect(core.load).not.toHaveBeenCalled()
    expect(document.querySelector('.m115-toast')?.textContent).toBe('无损画质浏览器暂不支持解码，且云端转码尚未就绪')
  })

  it('手动切回无损时重置降级开关并回收旧 Blob URL，再次报错仍可托底降级', async () => {
    vi.mocked(prepareQualitySource)
      .mockResolvedValueOnce({ src: 'blob:hls-old', type: 'application/x-mpegurl', label: '115原画', isBlob: true })
      .mockResolvedValueOnce({ src: 'u-lossless', type: 'video/mp4', label: '无损', isBlob: false })
      .mockResolvedValueOnce({ src: 'blob:hls-new', type: 'application/x-mpegurl', label: '115原画', isBlob: true })

    const { session, core } = createSession({ effectiveTime: 300 })
    // 1. 降级到 115原画（创建 blob:hls-old）
    ;(session as any).fallBackToHls('black-screen')
    await Promise.resolve()
    expect(session.content.get().quality).toBe('115原画')

    // 2. 用户手动切回无损 → 回收 blob:hls-old，且允许后续再次触发降级
    await session.setQuality('无损', true)
    expect(revokeMasterHlsBlobUrl).toHaveBeenCalledWith('blob:hls-old')
    expect(session.content.get().quality).toBe('无损')

    // 3. 无损再次报错，重新托底回 115原画
    ;(session as any).fallBackToHls('black-screen')
    await Promise.resolve()
    expect(core.load).toHaveBeenLastCalledWith('blob:hls-new', 'application/x-mpegurl', true, 300, { preserveProgress: true })
  })

  it('无损快路径起播后，后台 pendingM3u8 尚未落定时触发降级会等待补全再切 115原画', async () => {
    vi.mocked(prepareQualitySource).mockResolvedValue({ src: 'blob:hls-bg', type: 'application/x-mpegurl', label: '115原画', isBlob: true })
    const { session, core } = createSession({ effectiveTime: 42, hasHlsOption: false })

    let resolveM3u8!: (v: any) => void
    const pendingM3u8 = new Promise<any>((resolve) => { resolveM3u8 = resolve })
    ;(session as any).applySources({
      initial: { src: 'u-lossless', type: 'video/mp4', label: '无损', isBlob: false },
      options: [{ label: '无损', quality: 9999, url: 'u-lossless' }],
      qualityLabel: '无损',
      pendingM3u8,
    }, 'p1')

    // M3U8 尚未回来时无损报错：不立刻报无备选，而是等待 pendingM3u8
    ;(session as any).fallBackToHls('black-screen')
    expect(document.querySelector('.m115-toast')).toBeNull()
    expect(core.load).not.toHaveBeenCalled()

    // M3U8 后台返回后自动完成无缝降级
    resolveM3u8({
      options: [
        { label: '无损', quality: 9999, url: 'u-lossless' },
        { label: '115原画', quality: 9999, url: 'u-hls.m3u8' },
      ],
      previewM3u8Url: 'u-hls-low.m3u8',
      masterText: '#EXTM3U',
    })
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(core.load).toHaveBeenCalledWith('blob:hls-bg', 'application/x-mpegurl', true, 42, { preserveProgress: true })
    expect(session.content.get().quality).toBe('115原画')
  })

  it('destroy 时释放常驻抽帧会话防止内存残留', () => {
    vi.mocked(releaseCoverSession).mockClear()
    const { session } = createSession()
    session.destroy()
    expect(releaseCoverSession).toHaveBeenCalledTimes(1)
  })
})

describe('PlaybackSession - 播放列表进度按需懒水合', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('去重、单批封顶 25 条、已水合不重复拉取，且不覆盖本地 syncPlaylistProgress', async () => {
    const { fetchPlaylistProgressMap } = await import('../adapters/playlist')
    vi.mocked(fetchPlaylistProgressMap).mockResolvedValue({
      p1: { currentTime: 90, watchEnd: false },
      p2: { currentTime: 30, watchEnd: false },
      p3: { currentTime: 100, watchEnd: true },
    })

    const fakeCore = {
      store: {
        subscribe: vi.fn(() => () => {}),
        get: vi.fn(() => ({ currentTime: 55, duration: 100 })),
      },
      onEnded: vi.fn(() => () => {}),
    } as any

    const session = new PlaybackSession(fakeCore, {
      pickCode: 'p1',
      cid: 'root',
      title: '第1集',
      fileSize: '100MB',
      isFavorite: false,
    })

    const manyItems = Array.from({ length: 30 }, (_, i) => ({
      pickCode: `p${i + 1}`,
      fileId: `f${i + 1}`,
      name: `第${i + 1}集`,
      cid: 'root',
      duration: 100,
    }))
    session.content.set({ pickCode: 'p1', playlist: manyItems })

    // 本地已同步 p1，不应被云端旧进度覆盖或重复查询
    ;(session as any).syncPlaylistProgress('p1')
    expect(session.content.get().playlist[0].progressSec).toBe(55)

    // 传入 30 个（含重复与 p1），应排除 p1 且单批截断至 25 个
    const batchArg = [...manyItems.map(i => i.pickCode), 'p2', 'p3']
    session.hydratePlaylistProgress(batchArg)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(fetchPlaylistProgressMap).toHaveBeenCalledTimes(1)
    const queried = vi.mocked(fetchPlaylistProgressMap).mock.calls[0][0]
    expect(queried).toHaveLength(25)
    expect(queried).not.toContain('p1')

    // p1 保持本地 55s；p2 增量写入 30s；p3 标记 watched
    const updated = session.content.get().playlist
    expect(updated[0].progressSec).toBe(55)
    expect(updated[1].progressSec).toBe(30)
    expect(updated[2].watched).toBe(true)

    // 已水合过的 p2/p3 再次传入不再发请求，仅剩未水合的后几项
    session.hydratePlaylistProgress(['p2', 'p3', 'p27', 'p28'])
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fetchPlaylistProgressMap).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchPlaylistProgressMap).mock.calls[1][0]).toEqual(['p27', 'p28'])
  })
})

describe('PlaybackSession - switchTo 切集时序', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.history.replaceState(null, '', '/players/video/p1')
  })

  function createSwitchSession() {
    const fakeCore = {
      load: vi.fn(),
      setDuration: vi.fn(),
      setRate: vi.fn(),
      store: {
        subscribe: vi.fn(() => () => {}),
        get: vi.fn(() => ({ currentTime: 10, duration: 100 })),
      },
      onEnded: vi.fn(() => () => {}),
      onMediaError: vi.fn(() => () => {}),
    } as any

    const session = new PlaybackSession(fakeCore, {
      pickCode: 'p1',
      cid: 'root',
      title: '第1集',
      fileSize: '100MB',
      isFavorite: false,
    })
    session.content.set({
      pickCode: 'p1',
      cid: 'root',
      playlist: [
        { pickCode: 'p1', fileId: 'f1', name: '第1集', cid: 'root', duration: 100 },
        { pickCode: 'p2', fileId: 'f2', name: '第2集', cid: 'root', duration: 200 },
      ],
    })
    return { session, fakeCore }
  }

  it('先释放旧集抽帧会话再预热新集，且先切 pickCode 再查新集收藏状态', async () => {
    const { resolvePlaybackSources } = await import('../stream/stream-builder')
    const { loadFavorite } = await import('../adapters/files')
    const { releaseCoverSession, warmUpCoverSession } = await import('../adapters/thumbnail')

    const callOrder: string[] = []
    vi.mocked(releaseCoverSession).mockImplementation(() => {
      callOrder.push('release')
    })
    vi.mocked(warmUpCoverSession).mockImplementation((pc: string) => {
      callOrder.push(`warm:${pc}`)
    })
    vi.mocked(resolvePlaybackSources).mockResolvedValue({
      initial: { src: 'https://cdn/p2.mp4', type: 'video/mp4', label: '无损', isBlob: false },
      options: [{ label: '无损', quality: 9999, url: 'https://cdn/p2.mp4' }],
      qualityLabel: '无损',
      previewM3u8Url: 'https://cdn/p2-low.m3u8',
    })
    vi.mocked(loadFavorite).mockResolvedValue(true)

    const { session, fakeCore } = createSwitchSession()
    vi.spyOn(session.history, 'flush').mockResolvedValue()
    vi.spyOn(session.history, 'resolveResumeTime').mockResolvedValue(0)
    vi.spyOn(session.history, 'restore').mockResolvedValue()

    await session.switchTo('p2')

    expect(callOrder).toEqual(['release', 'warm:p2'])
    expect(loadFavorite).toHaveBeenCalledWith('p2')
    expect(session.content.get().pickCode).toBe('p2')
    expect(session.content.get().isFavorite).toBe(true)
    expect(fakeCore.load).toHaveBeenCalledTimes(1)
  })

  it('切集等待播放源期间会话被销毁，则不再挂载新视频', async () => {
    const { resolvePlaybackSources } = await import('../stream/stream-builder')
    const { warmUpCoverSession } = await import('../adapters/thumbnail')

    let resolveSources!: (v: any) => void
    vi.mocked(resolvePlaybackSources).mockImplementation(() => new Promise((resolve) => {
      resolveSources = resolve
    }))

    const { session, fakeCore } = createSwitchSession()
    vi.spyOn(session.history, 'flush').mockResolvedValue()
    vi.spyOn(session.history, 'resolveResumeTime').mockResolvedValue(0)

    const switching = session.switchTo('p2')
    await new Promise(resolve => setTimeout(resolve, 0))
    session.destroy()

    resolveSources({
      initial: { src: 'https://cdn/p2.mp4', type: 'video/mp4', label: '无损', isBlob: false },
      options: [],
      qualityLabel: '无损',
    })
    await switching

    expect(fakeCore.load).not.toHaveBeenCalled()
    expect(warmUpCoverSession).not.toHaveBeenCalled()
  })

  it('switchTo 异步落库旧集进度，不被 flush 网络耗时阻塞新集播放源拉取', async () => {
    const { resolvePlaybackSources } = await import('../stream/stream-builder')
    vi.mocked(resolvePlaybackSources).mockResolvedValue({
      initial: { src: 'https://cdn/p2.mp4', type: 'video/mp4', label: '无损', isBlob: false },
      options: [],
      qualityLabel: '无损',
    })
    const { loadFavorite } = await import('../adapters/files')
    vi.mocked(loadFavorite).mockResolvedValue(false)

    const { session, fakeCore } = createSwitchSession()
    // 模拟 flush 永不 resolve（慢网），新集加载与挂载必须正常完成
    vi.spyOn(session.history, 'flush').mockImplementation(() => new Promise(() => {}))
    vi.spyOn(session.history, 'resolveResumeTime').mockResolvedValue(0)
    vi.spyOn(session.history, 'restore').mockResolvedValue()

    await session.switchTo('p2')

    expect(resolvePlaybackSources).toHaveBeenCalledWith('p2')
    expect(fakeCore.load).toHaveBeenCalledTimes(1)
    expect(session.content.get().pickCode).toBe('p2')
  })

  it('start 仅请求一次 loadVideoMeta 同时同步时长与收藏状态，不再重复调用 loadFavorite', async () => {
    const { resolvePlaybackSources } = await import('../stream/stream-builder')
    const { loadFavorite, loadVideoMeta } = await import('../adapters/files')
    vi.mocked(resolvePlaybackSources).mockResolvedValue({
      initial: { src: 'https://cdn/p1.mp4', type: 'video/mp4', label: '无损', isBlob: false },
      options: [],
      qualityLabel: '无损',
    })
    vi.mocked(loadVideoMeta).mockResolvedValue({ isMark: true, duration: 320, fileSizeBytes: 1024 })

    const fakeCore = {
      load: vi.fn(),
      setDuration: vi.fn(),
      setRate: vi.fn(),
      store: {
        subscribe: vi.fn(() => () => {}),
        get: vi.fn(() => ({ duration: 0, currentTime: 0 })),
      },
      onEnded: vi.fn(() => () => {}),
      onMediaError: vi.fn(() => () => {}),
    } as any

    const session = new PlaybackSession(fakeCore, {
      pickCode: 'p1',
      cid: 'root',
      title: '第1集',
      fileSize: '100MB',
      isFavorite: false,
    })
    vi.spyOn(session.history, 'resolveResumeTime').mockResolvedValue(0)
    vi.spyOn(session.history, 'start').mockImplementation(() => {})
    vi.spyOn(session.history, 'restore').mockResolvedValue()

    await session.start()
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(loadVideoMeta).toHaveBeenCalledTimes(1)
    expect(loadVideoMeta).toHaveBeenCalledWith('p1')
    expect(loadFavorite).not.toHaveBeenCalled()
    expect(fakeCore.setDuration).toHaveBeenCalledWith(320)
    expect(session.content.get().isFavorite).toBe(true)
    session.destroy()
  })

  it('慢字幕加载返回晚于关闭字幕或切集后，被 epoch 丢弃不覆写当前字幕状态', async () => {
    const { loadSubtitleCues, loadSubtitleList } = await import('../adapters/subtitles')

    let resolveCues!: (cues: any[]) => void
    vi.mocked(loadSubtitleCues).mockImplementationOnce(() => new Promise((r) => { resolveCues = r }))

    const setCues = vi.fn()
    const clearSubtitles = vi.fn()
    const fakeCore = {
      load: vi.fn(),
      setDuration: vi.fn(),
      setRate: vi.fn(),
      store: { subscribe: vi.fn(() => () => {}), get: vi.fn(() => ({ duration: 100, currentTime: 0 })) },
      onEnded: vi.fn(() => () => {}),
      onMediaError: vi.fn(() => () => {}),
    } as any

    const session = new PlaybackSession(fakeCore, {
      pickCode: 'p1',
      cid: 'root',
      title: '第1集',
      fileSize: '100MB',
      isFavorite: false,
    })
    ;(session as any).subtitles = { setCues, clear: clearSubtitles }
    ;(session as any).subtitleItems = [
      { sid: 's1', title: '中文', url: 'https://cdn/1.srt', type: 'srt' },
      { sid: 's2', title: '英文', url: 'https://cdn/2.srt', type: 'srt' },
    ]
    session.content.set({ pickCode: 'p1', subtitle: 's0' })

    const loadingSub = session.setSubtitle('s1')
    // 加载过程中用户直接关闭字幕
    await session.setSubtitle('')
    resolveCues([{ start: 1, end: 2, text: '过时字幕' }])
    await loadingSub

    expect(setCues).not.toHaveBeenCalled()
    expect(session.content.get().subtitle).toBe('')

    // 从 '' 发起加载 s1（慢）紧接切向 s2（快）：s1 晚归绝不能覆盖 s2
    let resolveS1!: (cues: any[]) => void
    vi.mocked(loadSubtitleCues)
      .mockImplementationOnce(() => new Promise((r) => { resolveS1 = r }))
      .mockResolvedValueOnce([{ start: 1, end: 2, text: '字幕二' }])

    const pS1 = session.setSubtitle('s1')
    await session.setSubtitle('s2')
    resolveS1([{ start: 1, end: 2, text: '迟到字幕一' }])
    await pS1

    expect(setCues).toHaveBeenCalledTimes(1)
    expect(setCues).toHaveBeenLastCalledWith([{ start: 1, end: 2, text: '字幕二' }])
    expect(session.content.get().subtitle).toBe('s2')

    // 快速切集后，上一集的 loadSubtitles 晚归不覆盖新集列表
    let resolveList!: (list: any[]) => void
    vi.mocked(loadSubtitleList).mockImplementationOnce(() => new Promise((r) => { resolveList = r }))
    const p1List = (session as any).loadSubtitles('p1')
    session.content.set({ pickCode: 'p2', subtitles: [{ sid: 's2', title: '新集字幕' }] })
    resolveList([{ sid: 's1', title: '旧集字幕', url: 'https://cdn/old.srt', type: 'srt' }])
    await p1List

    expect(session.content.get().subtitles).toEqual([{ sid: 's2', title: '新集字幕' }])
  })
})

describe('PlaybackSession - 播放模式记忆', () => {
  function createSession() {
    const fakeCore = {
      store: { subscribe: vi.fn(() => () => {}) },
      onEnded: vi.fn(() => () => {}),
    } as any
    return new PlaybackSession(fakeCore, {
      pickCode: 'p1',
      cid: 'root',
      title: '第1集',
      fileSize: '100MB',
      isFavorite: false,
    })
  }

  afterEach(() => {
    localStorage.removeItem(PLAYBACK_MODE_STORAGE_KEY)
  })

  it('默认顺序播放；setMode 写入存储，新会话恢复上次模式', () => {
    localStorage.removeItem(PLAYBACK_MODE_STORAGE_KEY)
    const first = createSession()
    expect(first.content.get().mode).toBe('sequence')

    first.setMode('loop-all')
    expect(localStorage.getItem(PLAYBACK_MODE_STORAGE_KEY)).toBe('loop-all')
    expect(first.content.get().mode).toBe('loop-all')

    const second = createSession()
    expect(second.content.get().mode).toBe('loop-all')

    second.setMode('loop-one')
    expect(createSession().content.get().mode).toBe('loop-one')
  })
})
