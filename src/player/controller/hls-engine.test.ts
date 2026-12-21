// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { masterBlobMemoryStore } from '../stream/stream-builder'

const { mockState, MockHls } = vi.hoisted(() => {
  const superLoadSpy = vi.fn()

  class BaseLoader {
    abort() {}
    destroy() {}
    load(context: { url: string }, config: unknown, callbacks: unknown) {
      superLoadSpy(context, config, callbacks)
    }
  }

  const state = {
    supported: true,
    instances: [] as Array<{
      config: Record<string, any>
      listeners: Map<string, Array<(...args: any[]) => void>>
      audioTracks: Array<{ id?: number | string, name?: string, lang?: string }>
      audioTrack: number
      loadSource: ReturnType<typeof vi.fn>
      attachMedia: ReturnType<typeof vi.fn>
      startLoad: ReturnType<typeof vi.fn>
      recoverMediaError: ReturnType<typeof vi.fn>
      destroy: ReturnType<typeof vi.fn>
      emit: (event: string, ...args: any[]) => void
    }>,
    superLoadSpy,
  }

  class FakeHls {
    static Events = {
      MEDIA_ATTACHED: 'hlsMediaAttached',
      AUDIO_TRACKS_UPDATED: 'hlsAudioTracksUpdated',
      AUDIO_TRACK_SWITCHED: 'hlsAudioTrackSwitched',
      MANIFEST_PARSED: 'hlsManifestParsed',
      ERROR: 'hlsError',
    }

    static ErrorTypes = {
      NETWORK_ERROR: 'networkError',
      MEDIA_ERROR: 'mediaError',
      OTHER_ERROR: 'otherError',
    }

    static DefaultConfig = {
      loader: BaseLoader,
    }

    static isSupported = vi.fn(() => state.supported)

    config: Record<string, any>
    listeners = new Map<string, Array<(...args: any[]) => void>>()
    audioTracks: Array<{ id?: number | string, name?: string, lang?: string }> = []
    audioTrack = 0
    loadSource = vi.fn()
    attachMedia = vi.fn()
    startLoad = vi.fn()
    recoverMediaError = vi.fn()
    destroy = vi.fn()

    constructor(config: Record<string, any>) {
      this.config = config
      state.instances.push(this)
    }

    on(event: string, fn: (...args: any[]) => void) {
      const list = this.listeners.get(event) ?? []
      list.push(fn)
      this.listeners.set(event, list)
    }

    emit(event: string, ...args: any[]) {
      for (const fn of this.listeners.get(event) ?? []) {
        fn(event, ...args)
      }
    }
  }

  return { mockState: state, MockBaseLoader: BaseLoader, MockHls: FakeHls }
})

vi.mock('hls.js', () => ({
  default: MockHls,
}))

import { HlsEngine } from './hls-engine'

describe('HlsEngine', () => {
  beforeEach(() => {
    mockState.supported = true
    mockState.instances.length = 0
    mockState.superLoadSpy.mockReset()
    MockHls.isSupported.mockClear()
    masterBlobMemoryStore.clear()
  })

  afterEach(() => {
    masterBlobMemoryStore.clear()
  })

  it('严格先 attachMedia 待 MEDIA_ATTACHED 后再 loadSource，并透传断点与缓冲配置', () => {
    const engine = new HlsEngine()
    const video = document.createElement('video')

    engine.attach(video, 'https://v.115.com/master.m3u8', { startPosition: 125.9 })

    expect(mockState.instances).toHaveLength(1)
    const hls = mockState.instances[0]
    expect(hls.config.startPosition).toBe(125)
    expect(hls.config.enableWorker).toBe(true)
    expect(hls.config.maxBufferLength).toBe(20)
    expect(hls.config.maxMaxBufferLength).toBe(40)
    expect(hls.config.backBufferLength).toBe(20)
    expect(hls.config.fragLoadingTimeOut).toBeUndefined()
    expect(hls.config.fragLoadPolicy?.default?.maxTimeToFirstByteMs).toBe(10_000)
    expect(hls.config.fragLoadPolicy?.default?.maxLoadTimeMs).toBe(90_000)
    expect(hls.config.manifestLoadPolicy?.default?.maxLoadTimeMs).toBe(20_000)

    // 显式禁用的无用控制器，且保留 audioTrackController
    expect('audioTrackController' in hls.config).toBe(false)
    for (const disabledKey of [
      'subtitleStreamController',
      'subtitleTrackController',
      'timelineController',
      'emeController',
      'cmcdController',
      'contentSteeringController',
      'iframeController',
      'id3TrackController',
      'interstitialsController',
      'fpsController',
    ]) {
      expect(hls.config).toHaveProperty(disabledKey, undefined)
    }
    expect(hls.config.enableID3MetadataCues).toBe(false)
    expect(hls.config.enableInterstitialPlayback).toBe(false)

    const fakeXhr = { withCredentials: false } as XMLHttpRequest
    hls.config.xhrSetup(fakeXhr)
    expect(fakeXhr.withCredentials).toBe(true)

    // MediaSource 未打开前不抢跑 loadSource
    expect(hls.attachMedia).toHaveBeenCalledWith(video)
    expect(hls.loadSource).not.toHaveBeenCalled()

    // MEDIA_ATTACHED 触发后再 loadSource
    hls.emit(MockHls.Events.MEDIA_ATTACHED)
    expect(hls.loadSource).toHaveBeenCalledWith('https://v.115.com/master.m3u8')

    engine.destroy()
    expect(hls.destroy).toHaveBeenCalledTimes(1)
  })

  it('MEDIA_ATTACHED 到来前若已 destroy，则不再触发过期实例的 loadSource', () => {
    const engine = new HlsEngine()
    const video = document.createElement('video')

    engine.attach(video, 'https://v.115.com/old.m3u8')
    const hls = mockState.instances[0]
    engine.destroy()
    hls.emit(MockHls.Events.MEDIA_ATTACHED)
    expect(hls.loadSource).not.toHaveBeenCalled()
  })

  it('MasterBlobPlaylistLoader 微任务异步拦截内存 Master Blob 并穿透 CSP，abort 可取消，普通 URL 回退父类', async () => {
    const engine = new HlsEngine()
    const video = document.createElement('video')
    const blobUrl = 'blob:https://115.com/mock-master-1'
    const m3u8Text = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000\nhttps://v.115.com/1080p.m3u8'
    masterBlobMemoryStore.set(blobUrl, m3u8Text)

    engine.attach(video, blobUrl)
    const hls = mockState.instances[0]
    const LoaderCtor = hls.config.pLoader as new (cfg: unknown) => {
      load: (context: { url: string }, config: unknown, callbacks: unknown) => void
      abort: () => void
    }
    const loader = new LoaderCtor(hls.config)

    const onSuccess = vi.fn()
    loader.load({ url: blobUrl }, {}, { onSuccess })
    // 异步微任务回调，避免同步重入 PlaylistLoader
    expect(onSuccess).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(onSuccess).toHaveBeenCalledTimes(1)
    expect(onSuccess.mock.calls[0][0]).toEqual({ url: blobUrl, data: m3u8Text })
    expect(mockState.superLoadSpy).not.toHaveBeenCalled()

    // abort 后取消微任务回传
    const onAbortedSuccess = vi.fn()
    loader.load({ url: blobUrl }, {}, { onSuccess: onAbortedSuccess })
    loader.abort()
    await Promise.resolve()
    expect(onAbortedSuccess).not.toHaveBeenCalled()

    loader.load({ url: 'https://v.115.com/1080p.m3u8' }, { timeout: 1000 }, { onSuccess })
    expect(mockState.superLoadSpy).toHaveBeenCalledTimes(1)
    expect(mockState.superLoadSpy.mock.calls[0][0]).toEqual({ url: 'https://v.115.com/1080p.m3u8' })

    engine.destroy()
  })

  it('同步多音轨并在 selectAudioTrack 时切换活动音轨', () => {
    const engine = new HlsEngine()
    const video = document.createElement('video')
    const onAudioTracksChange = vi.fn()

    engine.attach(video, 'https://v.115.com/master.m3u8', { onAudioTracksChange })
    const hls = mockState.instances[0]
    hls.audioTracks = [
      { id: 0, name: '国语', lang: 'zh' },
      { id: 1, name: '英语', lang: 'en' },
    ]
    hls.audioTrack = 0
    hls.emit(MockHls.Events.AUDIO_TRACKS_UPDATED)

    expect(onAudioTracksChange).toHaveBeenLastCalledWith(
      [
        { id: '0', label: '国语' },
        { id: '1', label: '英语' },
      ],
      '0',
    )

    expect(engine.selectAudioTrack('1')).toBe(true)
    expect(hls.audioTrack).toBe(1)
    expect(onAudioTracksChange).toHaveBeenLastCalledWith(
      [
        { id: '0', label: '国语' },
        { id: '1', label: '英语' },
      ],
      '1',
    )
    expect(engine.selectAudioTrack('99')).toBe(false)

    engine.destroy()
  })

  it('致命网络/媒体错误分别最多自愈 2 次，非致命错误不触发恢复，耗尽后触发 onFatalError', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const engine = new HlsEngine()
      const video = document.createElement('video')
      const onFatalError = vi.fn()
      engine.attach(video, 'https://v.115.com/master.m3u8', { onFatalError })
      const hls = mockState.instances[0]

      hls.emit(MockHls.Events.ERROR, { fatal: false, type: MockHls.ErrorTypes.NETWORK_ERROR })
      expect(hls.startLoad).not.toHaveBeenCalled()
      expect(onFatalError).not.toHaveBeenCalled()

      hls.emit(MockHls.Events.ERROR, { fatal: true, type: MockHls.ErrorTypes.NETWORK_ERROR, details: 'fragLoadError' })
      hls.emit(MockHls.Events.ERROR, { fatal: true, type: MockHls.ErrorTypes.NETWORK_ERROR, details: 'fragLoadError' })
      expect(onFatalError).not.toHaveBeenCalled()
      hls.emit(MockHls.Events.ERROR, { fatal: true, type: MockHls.ErrorTypes.NETWORK_ERROR, details: 'fragLoadTimeOut' })
      expect(hls.startLoad).toHaveBeenCalledTimes(2)
      expect(onFatalError).toHaveBeenCalledTimes(1)
      expect(onFatalError).toHaveBeenLastCalledWith({
        type: MockHls.ErrorTypes.NETWORK_ERROR,
        details: 'fragLoadTimeOut',
      })

      hls.emit(MockHls.Events.ERROR, { fatal: true, type: MockHls.ErrorTypes.MEDIA_ERROR, details: 'bufferAppendError' })
      hls.emit(MockHls.Events.ERROR, { fatal: true, type: MockHls.ErrorTypes.MEDIA_ERROR, details: 'bufferAppendError' })
      hls.emit(MockHls.Events.ERROR, { fatal: true, type: MockHls.ErrorTypes.MEDIA_ERROR, details: 'bufferStalledError' })
      expect(hls.recoverMediaError).toHaveBeenCalledTimes(2)
      expect(onFatalError).toHaveBeenCalledTimes(2)

      engine.destroy()
    }
    finally {
      warnSpy.mockRestore()
    }
  })

  it('不支持 MSE 时回退原生 video.src，重复 attach 自动销毁上一实例', () => {
    const engine = new HlsEngine()
    const video = document.createElement('video')

    engine.attach(video, 'https://v.115.com/a.m3u8')
    const first = mockState.instances[0]
    engine.attach(video, 'https://v.115.com/b.m3u8')
    expect(first.destroy).toHaveBeenCalledTimes(1)
    expect(mockState.instances).toHaveLength(2)

    mockState.supported = false
    engine.attach(video, 'https://v.115.com/safari.m3u8')
    expect(mockState.instances[1].destroy).toHaveBeenCalledTimes(1)
    expect(video.src).toBe('https://v.115.com/safari.m3u8')
  })
})
