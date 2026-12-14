// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PlayerCore } from './player-core'
import { loadVolumePreference, saveVolumePreference } from '../services/history'

describe('PlayerCore volume & muted persistence', () => {
  const store = new Map<string, string>()

  beforeEach(() => {
    store.clear()
    vi.stubGlobal('localStorage', {
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, val: string) => store.set(key, val)),
      removeItem: vi.fn((key: string) => store.delete(key)),
      clear: vi.fn(() => store.clear()),
    })
  })

  it('初始化时从 localStorage 读取音量与静音配置', () => {
    saveVolumePreference({ volume: 0.35, muted: true })

    const core = new PlayerCore()
    const state = core.store.get()

    expect(state.volume).toBe(0.35)
    expect(state.muted).toBe(true)
  })

  it('未配置时以默认配置初始化（0.6, false）', () => {
    const core = new PlayerCore()
    const state = core.store.get()

    expect(state.volume).toBe(0.6)
    expect(state.muted).toBe(false)
  })

  it('attach 挂载 video 元素时，将已保存的偏好同步到底层 video 属性', () => {
    saveVolumePreference({ volume: 0.4, muted: true })

    const root = document.createElement('div')
    const video = document.createElement('video')
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)

    expect(video.volume).toBe(0.4)
    expect(video.muted).toBe(true)
    expect(core.store.get().volume).toBe(0.4)
    expect(core.store.get().muted).toBe(true)
  })

  it('底层 video 触发 volumechange 时，自动更新 store 并持久化保存到 storage', () => {
    const root = document.createElement('div')
    const video = document.createElement('video')
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)

    core.setVolume(0.75)
    core.toggleMute()
    video.dispatchEvent(new Event('volumechange'))

    expect(core.store.get().volume).toBe(0.75)
    expect(core.store.get().muted).toBe(true)
    expect(loadVolumePreference()).toEqual({ volume: 0.75, muted: true })
  })

  it('setVolume 调至 0 时自动静音，大于 0 时若原本静音则自动解除静音', () => {
    const root = document.createElement('div')
    const video = document.createElement('video')
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)

    // 调为 0
    core.setVolume(0)
    expect(video.volume).toBe(0)
    expect(video.muted).toBe(true)

    // 从 0 调到 0.5，自动解除静音
    core.setVolume(0.5)
    expect(video.volume).toBe(0.5)
    expect(video.muted).toBe(false)
  })

  it('toggleMute 切换静音，且当音量为 0 时解除静音自动升至 0.2', () => {
    const root = document.createElement('div')
    const video = document.createElement('video')
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)

    // 当前正常音量 0.6，静音
    core.toggleMute()
    expect(video.muted).toBe(true)
    expect(video.volume).toBe(0.6)

    // 再次切换，解除静音
    core.toggleMute()
    expect(video.muted).toBe(false)
    expect(video.volume).toBe(0.6)

    // 当音量为 0 时静音
    core.setVolume(0)
    expect(video.muted).toBe(true)
    expect(video.volume).toBe(0)

    // 点击解除静音，音量自动安全提升到 0.2
    core.toggleMute()
    expect(video.muted).toBe(false)
    expect(video.volume).toBe(0.2)
  })

  it('adjustVolume 步进调节音量', () => {
    const root = document.createElement('div')
    const video = document.createElement('video')
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)
    core.setVolume(0.5)

    core.adjustVolume(0.05)
    expect(video.volume).toBeCloseTo(0.55)

    core.adjustVolume(-0.1)
    expect(video.volume).toBeCloseTo(0.45)
  })

  it('内核就绪流程把 video.volume 覆盖回 1（无用户标记）时，视为污染回滚且不存盘（Vidstack $props 默认值回归）', () => {
    saveVolumePreference({ volume: 0.4, muted: false })

    const root = document.createElement('div')
    const video = document.createElement('video')
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)
    expect(video.volume).toBe(0.4)

    // 模拟 Vidstack ready() 用 $props 默认值 1 覆盖底层 video（无 core.setVolume 标记）
    video.volume = 1
    video.dispatchEvent(new Event('volumechange'))

    expect(video.volume).toBe(0.4)
    expect(core.store.get().volume).toBe(0.4)
    expect(loadVolumePreference()).toEqual({ volume: 0.4, muted: false })
  })

  it('用户主动改音量后持久化，内核随后的覆盖被回滚到用户值', () => {
    saveVolumePreference({ volume: 0.4, muted: false })

    const root = document.createElement('div')
    const video = document.createElement('video')
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)

    // 用户拖动音量条到 0.55 → 持久化
    core.setVolume(0.55)
    video.dispatchEvent(new Event('volumechange'))
    expect(loadVolumePreference()).toEqual({ volume: 0.55, muted: false })

    // 内核随后覆盖为 1 → 回滚到用户值，localStorage 不被污染
    video.volume = 1
    video.dispatchEvent(new Event('volumechange'))
    expect(video.volume).toBe(0.55)
    expect(core.store.get().volume).toBe(0.55)
    expect(loadVolumePreference()).toEqual({ volume: 0.55, muted: false })
  })

  it('原生直链大文件 Seek 卡死看门狗：1.5s 未解出首帧直接确诊并触发降级', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 3600, writable: true })
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      // 装载原生直链（非 HLS）
      core.load('https://cdn.example.com/movie.mp4', 'video/mp4')

      // 模拟 seek 到 1000s
      core.seekTo(1000)

      // 模拟 Chromium 寻轨死锁状态：seeking=true, readyState=1
      Object.defineProperty(video, 'seeking', { value: true, configurable: true })
      Object.defineProperty(video, 'readyState', { value: 1, configurable: true })

      // 推进 1.4 秒，尚未超时
      vi.advanceTimersByTime(1400)
      expect(mediaErrorSpy).not.toHaveBeenCalled()

      // 推进至 1.6 秒，1.5s 极速初检触发超时降级通知
      vi.advanceTimersByTime(200)
      expect(mediaErrorSpy).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('原生直链正常 Seek 成功触发 seeked 时，清除看门狗不误报', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 3600, writable: true })
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      core.load('https://cdn.example.com/movie.mp4', 'video/mp4')
      core.seekTo(1000)

      // 模拟在 0.8 秒时成功完成 seek
      vi.advanceTimersByTime(800)
      Object.defineProperty(video, 'seeking', { value: false, configurable: true })
      Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
      video.dispatchEvent(new Event('seeked'))

      // 推进超过 2.5 秒
      vi.advanceTimersByTime(2000)
      expect(mediaErrorSpy).not.toHaveBeenCalled()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('原生直链播放中持续卡顿且缓冲零增长：1.2s 极速确诊并触发无感降级', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 3600, writable: true })
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      core.load('https://cdn.example.com/movie.mp4', 'video/mp4')

      // 处于播放状态中
      Object.defineProperty(video, 'paused', { value: false, configurable: true })
      Object.defineProperty(video, 'seeking', { value: false, configurable: true })
      Object.defineProperty(video, 'readyState', { value: 2, configurable: true })

      // 触发 waiting
      video.dispatchEvent(new Event('waiting'))

      // 推进 1.1 秒，尚未超时
      vi.advanceTimersByTime(1100)
      expect(mediaErrorSpy).not.toHaveBeenCalled()

      // 推进至 1.3 秒，零增长极速确诊降级
      vi.advanceTimersByTime(200)
      expect(mediaErrorSpy).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('原生直链播放中频发断续微顿（6s 内 2 次 waiting）极速确诊失血并降级', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 3600, writable: true })
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      core.load('https://cdn.example.com/movie.mp4', 'video/mp4')
      Object.defineProperty(video, 'paused', { value: false, configurable: true })
      Object.defineProperty(video, 'seeking', { value: false, configurable: true })

      // 第一次卡顿
      video.dispatchEvent(new Event('waiting'))
      vi.advanceTimersByTime(1000)
      expect(mediaErrorSpy).not.toHaveBeenCalled()

      // 第二次卡顿（在 6 秒内达到 2 次频发门槛，立即确诊）
      video.dispatchEvent(new Event('waiting'))
      expect(mediaErrorSpy).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('用户主动 pause 时清理卡顿看门狗与频发计数，不误伤暂停行为', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 3600, writable: true })
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      core.load('https://cdn.example.com/movie.mp4', 'video/mp4')
      Object.defineProperty(video, 'paused', { value: false, configurable: true })
      Object.defineProperty(video, 'seeking', { value: false, configurable: true })

      video.dispatchEvent(new Event('waiting'))
      vi.advanceTimersByTime(500)

      // 用户主动暂停
      Object.defineProperty(video, 'paused', { value: true, configurable: true })
      video.dispatchEvent(new Event('pause'))

      // 暂停后时间继续推进，不应触发任何报错
      vi.advanceTimersByTime(5000)
      expect(mediaErrorSpy).not.toHaveBeenCalled()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('原生无损直链黑屏看门狗：元数据已加载但无画面（videoWidth=0，350ms 仍未解出画面尺寸）极速确诊黑屏且不提前出声', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 3600, writable: true })
      const playSpy = vi.fn().mockResolvedValue(undefined)
      video.play = playSpy
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      Object.defineProperty(video, 'currentSrc', { value: 'https://cdn.example.com/movie.mkv', configurable: true })
      core.load('https://cdn.example.com/movie.mkv', 'video/mp4', true)

      // 模拟 MKV 音频解码成功，loadedmetadata 触发，但视频轨不可解码 (videoWidth === 0)
      Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
      Object.defineProperty(video, 'videoWidth', { value: 0, configurable: true })
      Object.defineProperty(video, 'videoHeight', { value: 0, configurable: true })

      video.dispatchEvent(new Event('loadedmetadata'))
      video.dispatchEvent(new Event('canplay'))

      // 视频宽高未就绪前，不提前出声（0 杂音）
      expect(playSpy).not.toHaveBeenCalled()

      // 推进 300ms，尚未达到 350ms 确诊时间
      vi.advanceTimersByTime(300)
      expect(mediaErrorSpy).not.toHaveBeenCalled()

      // 推进至 350ms，极速确诊黑屏并降级
      vi.advanceTimersByTime(50)
      expect(mediaErrorSpy).toHaveBeenCalledTimes(1)
      expect(mediaErrorSpy).toHaveBeenCalledWith('black-screen')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('原生无损直链正常解出画面（videoWidth>0），清除黑屏看门狗不误报并立即恢复起播', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 3600, writable: true })
      const playSpy = vi.fn().mockResolvedValue(undefined)
      video.play = playSpy
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      Object.defineProperty(video, 'currentSrc', { value: 'https://cdn.example.com/movie.mkv', configurable: true })
      core.load('https://cdn.example.com/movie.mkv', 'video/mp4', true)

      // 先处于元数据但尺寸为 0，暂缓出声
      Object.defineProperty(video, 'readyState', { value: 1, configurable: true })
      Object.defineProperty(video, 'videoWidth', { value: 0, configurable: true })
      Object.defineProperty(video, 'videoHeight', { value: 0, configurable: true })
      video.dispatchEvent(new Event('loadedmetadata'))
      expect(playSpy).not.toHaveBeenCalled()

      // 200ms 后画面正常解码出来了 (例如 1920x1080)
      vi.advanceTimersByTime(200)
      Object.defineProperty(video, 'videoWidth', { value: 1920, configurable: true })
      Object.defineProperty(video, 'videoHeight', { value: 1080, configurable: true })
      video.dispatchEvent(new Event('resize'))

      expect(playSpy).toHaveBeenCalledTimes(1)

      // 推进超过 350ms
      vi.advanceTimersByTime(1000)
      expect(mediaErrorSpy).not.toHaveBeenCalled()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('原生无损直链有宽高但 0 帧解码黑屏：持续播放 1.5s 且 totalVideoFrames=0 触发 zero-frames 降级', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 3600, writable: true })
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      core.load('https://cdn.example.com/hevc10bit.mkv', 'video/mp4', true)
      Object.defineProperty(video, 'paused', { value: false, configurable: true })
      Object.defineProperty(video, 'seeking', { value: false, configurable: true })
      Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
      Object.defineProperty(video, 'videoWidth', { value: 1920, configurable: true })
      Object.defineProperty(video, 'videoHeight', { value: 1080, configurable: true })
      let currentTime = 0
      Object.defineProperty(video, 'currentTime', {
        get: () => currentTime,
        set: (v: number) => { currentTime = v },
        configurable: true,
      })
      ;(video as any).getVideoPlaybackQuality = vi.fn(() => ({ totalVideoFrames: 0 }))

      // 开始播放，记录起点
      video.dispatchEvent(new Event('playing'))
      expect(mediaErrorSpy).not.toHaveBeenCalled()

      // 1s 时还没满 1.5s
      vi.advanceTimersByTime(1000)
      currentTime = 0.8
      video.dispatchEvent(new Event('timeupdate'))
      expect(mediaErrorSpy).not.toHaveBeenCalled()

      // 1.6s 且进度前进 >= 1s，仍为 0 帧 → 确诊 zero-frames
      vi.advanceTimersByTime(600)
      currentTime = 1.4
      video.dispatchEvent(new Event('timeupdate'))
      expect(mediaErrorSpy).toHaveBeenCalledWith('zero-frames')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('原生无损直链正常出帧（totalVideoFrames>0）时不误报 zero-frames', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 3600, writable: true })
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      Object.defineProperty(video, 'currentSrc', { value: 'https://cdn.example.com/movie.mkv', configurable: true })
      core.load('https://cdn.example.com/movie.mkv', 'video/mp4', true)
      Object.defineProperty(video, 'paused', { value: false, configurable: true })
      Object.defineProperty(video, 'seeking', { value: false, configurable: true })
      Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
      Object.defineProperty(video, 'videoWidth', { value: 1920, configurable: true })
      Object.defineProperty(video, 'videoHeight', { value: 1080, configurable: true })
      let currentTime = 0
      Object.defineProperty(video, 'currentTime', {
        get: () => currentTime,
        set: (v: number) => { currentTime = v },
        configurable: true,
      })
      ;(video as any).getVideoPlaybackQuality = vi.fn(() => ({ totalVideoFrames: 24 }))

      video.dispatchEvent(new Event('playing'))
      vi.advanceTimersByTime(2000)
      currentTime = 2.0
      video.dispatchEvent(new Event('timeupdate'))
      expect(mediaErrorSpy).not.toHaveBeenCalled()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('捕获阶段接住子元素 <source> 的非冒泡 error 事件；处于 HLS 时不误触发', () => {
    const root = document.createElement('div')
    const video = document.createElement('video')
    const source = document.createElement('source')
    video.appendChild(source)
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)

    const mediaErrorSpy = vi.fn()
    core.onMediaError(mediaErrorSpy)

    core.load('https://cdn.example.com/movie.mkv', 'video/mp4')
    source.dispatchEvent(new Event('error', { bubbles: false }))
    expect(mediaErrorSpy).toHaveBeenCalledTimes(1)
    expect(mediaErrorSpy).toHaveBeenCalledWith('media-error')

    // 切到 HLS 后，即便底层抛错也不应触发无损降级逻辑
    mediaErrorSpy.mockClear()
    core.load('https://cdn.example.com/master.m3u8', 'application/x-mpegurl')
    source.dispatchEvent(new Event('error', { bubbles: false }))
    video.dispatchEvent(new Event('error'))
    expect(mediaErrorSpy).not.toHaveBeenCalled()
  })

  it('后台标签页（document.hidden=true）挂起起播超时看门狗，切回前台后才开始 4s 计时', () => {
    vi.useFakeTimers()
    const hiddenDesc = Object.getOwnPropertyDescriptor(document, 'hidden')
    try {
      let isHidden = true
      Object.defineProperty(document, 'hidden', {
        get: () => isHidden,
        configurable: true,
      })

      const root = document.createElement('div')
      const video = document.createElement('video')
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      core.load('https://cdn.example.com/movie.mkv', 'video/mp4')
      Object.defineProperty(video, 'readyState', { value: 0, configurable: true })

      // 后台放 6 秒也不会误杀
      vi.advanceTimersByTime(6000)
      expect(mediaErrorSpy).not.toHaveBeenCalled()

      // 用户切到该标签页
      isHidden = false
      document.dispatchEvent(new Event('visibilitychange'))

      // 3.9s 仍未超时
      vi.advanceTimersByTime(3900)
      expect(mediaErrorSpy).not.toHaveBeenCalled()

      // 4.1s 真正起播超时才触发
      vi.advanceTimersByTime(200)
      expect(mediaErrorSpy).toHaveBeenCalledWith('startup-timeout')
    }
    finally {
      if (hiddenDesc) Object.defineProperty(document, 'hidden', hiddenDesc)
      else delete (document as any).hidden
      vi.useRealTimers()
    }
  })

  it('playbackStallTimer 提前恢复后不锁死，后续再次卡顿 1.2s 仍可正常确诊', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 3600, writable: true })
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      core.load('https://cdn.example.com/movie.mp4', 'video/mp4')
      Object.defineProperty(video, 'paused', { value: false, configurable: true })
      Object.defineProperty(video, 'seeking', { value: false, configurable: true })

      let readyState = 2
      Object.defineProperty(video, 'readyState', {
        get: () => readyState,
        configurable: true,
      })

      // 第一次 waiting，但 1.2s 时 readyState 已恢复至 4（提前 return）
      video.dispatchEvent(new Event('waiting'))
      readyState = 4
      vi.advanceTimersByTime(1250)
      expect(mediaErrorSpy).not.toHaveBeenCalled()

      // 等待超过 6s 窗口（使规则 A 不介入），测试规则 B 的 playbackStallTimer 是否被重置可用
      vi.advanceTimersByTime(6500)
      readyState = 2
      video.dispatchEvent(new Event('waiting'))

      vi.advanceTimersByTime(1250)
      expect(mediaErrorSpy).toHaveBeenCalledTimes(1)
      expect(mediaErrorSpy).toHaveBeenCalledWith('playback-stall')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('带断点起播期降级保留 startAt，同片换源 preserveProgress 期间不闪回 00:00', () => {
    const root = document.createElement('div')
    const video = document.createElement('video')
    Object.defineProperty(video, 'duration', { value: 3600, writable: true, configurable: true })
    let currentTime = 0
    Object.defineProperty(video, 'currentTime', {
      get: () => currentTime,
      set: (v: number) => { currentTime = v },
      configurable: true,
    })
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)

    // 带断点 1200s 起播，MKV 忽略 #t= 导致 video.currentTime 在 0.2s 处
    core.load('https://cdn.example.com/movie.mkv', 'video/mp4', true, 1200)
    currentTime = 0.2
    video.dispatchEvent(new Event('timeupdate'))
    expect(core.getEffectiveTime()).toBe(1200)

    // 模拟降级同片换源 preserveProgress: true
    core.setDuration(3600)
    core.load('blob:hls-master', 'application/x-mpegurl', true, 1200, { preserveProgress: true })
    expect(core.store.get().currentTime).toBe(1200)
    expect(core.store.get().duration).toBe(3600)

    // 换源初期底层瞬间触发 currentTime=0 的 timeupdate，不应把进度条闪回 0
    currentTime = 0
    video.dispatchEvent(new Event('timeupdate'))
    expect(core.store.get().currentTime).toBe(1200)
  })

  it('纯音频原生直链即使 videoWidth=0 也不触发黑屏看门狗', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      Object.defineProperty(video, 'duration', { value: 300, writable: true })
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      core.load('https://cdn.example.com/song.mp3', 'audio/mpeg')

      Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
      Object.defineProperty(video, 'videoWidth', { value: 0, configurable: true })
      Object.defineProperty(video, 'videoHeight', { value: 0, configurable: true })
      video.dispatchEvent(new Event('loadedmetadata'))

      vi.advanceTimersByTime(2000)
      expect(mediaErrorSpy).not.toHaveBeenCalled()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('原生无损直链初始加载起播超时（4s readyState < 2 连首帧未解出）极速确诊并降级', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      const video = document.createElement('video')
      root.appendChild(video)

      const core = new PlayerCore()
      core.attach(root)

      const mediaErrorSpy = vi.fn()
      core.onMediaError(mediaErrorSpy)

      core.load('https://cdn.example.com/movie.mkv', 'video/mp4')

      Object.defineProperty(video, 'readyState', { value: 0, configurable: true })

      // 推进 3.9 秒尚未超时
      vi.advanceTimersByTime(3900)
      expect(mediaErrorSpy).not.toHaveBeenCalled()

      // 推进至 4.1 秒，起播超时确诊降级
      vi.advanceTimersByTime(200)
      expect(mediaErrorSpy).toHaveBeenCalledTimes(1)
      expect(mediaErrorSpy).toHaveBeenCalledWith('startup-timeout')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('首播 <video> 尚未由 Vidstack 异步挂载前调用 load/restoreTime，挂载后 readyState=1 不打断 #t=，首帧就绪后自动补跳与坍塌救援', async () => {
    const root = document.createElement('div')
    const core = new PlayerCore()
    // 模拟首播 attach：此时还没有 <video>
    core.attach(root)
    expect(core.ready).toBe(false)

    // load 与 history.restore 在 <video> 挂载前就已同步执行
    core.load('https://cdn.example.com/movie.mp4', 'video/mp4', true, 1612)
    core.restoreTime(1612)
    expect(core.restoreWatchTarget).toBe(1612)

    // 模拟 Vidstack 异步插入 <video>
    const video = document.createElement('video')
    let duration = Number.NaN
    let readyState = 0
    let currentTime = 0
    Object.defineProperty(video, 'duration', { get: () => duration, configurable: true })
    Object.defineProperty(video, 'readyState', { get: () => readyState, configurable: true })
    Object.defineProperty(video, 'currentTime', {
      get: () => currentTime,
      set: (v: number) => { currentTime = v },
      configurable: true,
    })
    root.appendChild(video)
    // 等待 MutationObserver 微任务触发 bind(video)
    await Promise.resolve()
    expect(core.ready).toBe(true)

    // 关键：readyState=1（loadedmetadata/durationchange）阶段绝不手写 currentTime，避免打断 Chrome 原生 #t= 造成大文件死锁
    duration = 3600
    readyState = 1
    video.dispatchEvent(new Event('durationchange'))
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(currentTime).toBe(0)

    // 首帧就绪（readyState=2）：若内核正常落在了 1612，随后无 reload 坍塌回 0.1s → 看门狗立即拉回 1612
    readyState = 2
    currentTime = 1612
    video.dispatchEvent(new Event('loadeddata'))
    expect(currentTime).toBe(1612)

    currentTime = 0.1
    video.dispatchEvent(new Event('timeupdate'))
    expect(currentTime).toBe(1612)

    // 再次坍塌 → 仍能救援（之前 readyState<2 阶段未浪费次数）
    currentTime = 0
    video.dispatchEvent(new Event('canplay'))
    expect(currentTime).toBe(1612)

    core.destroy()
  })

  it('短断点（如 30s）在首帧就绪后内核坍塌回 0 同样救援，用户主动 seekTo(0) 后解除看门狗不再回拉', () => {
    const root = document.createElement('div')
    const video = document.createElement('video')
    let currentTime = 30
    Object.defineProperty(video, 'duration', { value: 600, configurable: true })
    Object.defineProperty(video, 'readyState', { value: 3, configurable: true })
    Object.defineProperty(video, 'currentTime', {
      get: () => currentTime,
      set: (v: number) => { currentTime = v },
      configurable: true,
    })
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)
    core.load('https://cdn.example.com/short.mp4', 'video/mp4', true, 30)
    video.dispatchEvent(new Event('loadeddata'))

    // 内核坍塌回 0 → 自动拉回 30s
    currentTime = 0
    video.dispatchEvent(new Event('timeupdate'))
    expect(currentTime).toBe(30)

    // 用户主动 seekTo(0) → 解除看门狗，后续停在 0.2s 绝不拉回 30s
    core.seekTo(0)
    expect(core.restoreWatchTarget).toBe(0)
    currentTime = 0.2
    video.dispatchEvent(new Event('timeupdate'))
    expect(currentTime).toBe(0.2)

    core.destroy()
  })

  it('换源/降级过渡期 video.play() 抛出 AbortError 不吞起播标记，新源 canplay 时自动重新起播', async () => {
    const root = document.createElement('div')
    const video = document.createElement('video')
    Object.defineProperty(video, 'currentSrc', { value: 'blob:hls-1', configurable: true })
    Object.defineProperty(video, 'paused', { value: true, configurable: true })
    Object.defineProperty(video, 'videoWidth', { value: 1920, configurable: true })
    Object.defineProperty(video, 'videoHeight', { value: 1080, configurable: true })

    const abortErr = Object.assign(new Error('interrupted by new load'), { name: 'AbortError' })
    const playSpy = vi.fn()
      .mockRejectedValueOnce(abortErr)
      .mockResolvedValueOnce(undefined)
    video.play = playSpy
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)
    core.load('blob:hls-1', 'application/x-mpegurl', true, 1200, { preserveProgress: true })

    // 第一次 loadedmetadata 时 play() 被切源打断抛 AbortError
    video.dispatchEvent(new Event('loadedmetadata'))
    await Promise.resolve()
    await Promise.resolve()
    expect(playSpy).toHaveBeenCalledTimes(1)

    // 新源真正 canplay 到来时必须重新起播
    video.dispatchEvent(new Event('canplay'))
    await Promise.resolve()
    expect(playSpy).toHaveBeenCalledTimes(2)

    core.destroy()
  })

  it('直驱原生 <video>：原生直链写入 #t= 断点，切 HLS 前清理直链 src，destroy 清空媒体源', () => {
    const root = document.createElement('div')
    const video = document.createElement('video')
    const pauseSpy = vi.fn()
    const loadSpy = vi.fn()
    video.pause = pauseSpy
    video.load = loadSpy
    root.appendChild(video)

    const core = new PlayerCore()
    core.attach(root)
    expect(core.ready).toBe(true)

    core.load('https://cdn.example.com/movie.mkv', 'video/mp4', true, 185.7)
    expect(video.src).toBe('https://cdn.example.com/movie.mkv#t=185')
    expect(loadSpy).toHaveBeenCalledTimes(1)

    // jsdom 无 MSE，切 HLS 时先暂停/重置直链再交由 HlsEngine 回退写入新源
    core.load('https://v.115.com/master.m3u8', 'application/x-mpegurl', true, 185)
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    expect(loadSpy).toHaveBeenCalledTimes(2)
    expect(video.src).toBe('https://v.115.com/master.m3u8')

    // 换源重置期 0x0 的 resize 不得误触发并吞掉 autoPlayPending
    const playSpy = vi.fn().mockResolvedValue(undefined)
    video.play = playSpy
    Object.defineProperty(video, 'videoWidth', { value: 0, configurable: true })
    Object.defineProperty(video, 'videoHeight', { value: 0, configurable: true })
    video.dispatchEvent(new Event('resize'))
    expect(playSpy).not.toHaveBeenCalled()

    // 新 HLS 首帧元数据就绪后正常起播
    video.dispatchEvent(new Event('loadedmetadata'))
    expect(playSpy).toHaveBeenCalledTimes(1)

    core.destroy()
    expect(pauseSpy).toHaveBeenCalledTimes(2)
    expect(video.hasAttribute('src')).toBe(false)
  })

  it('两段起播看门狗：仅有元数据或已缓冲时 4.1s 不误杀，6s 首帧就绪解除降级，满 8s 仍无首帧才降级', () => {
    vi.useFakeTimers()
    try {
      // 场景 1：已有元数据 (readyState = 1)，4.1s 不降级，6s 发出 loadeddata(readyState = 2) 后即使到 8.5s 也不降级
      const video1 = document.createElement('video')
      video1.load = vi.fn()
      video1.pause = vi.fn()
      Object.defineProperty(video1, 'readyState', { value: 1, writable: true, configurable: true })
      Object.defineProperty(video1, 'videoWidth', { value: 1920, configurable: true })
      Object.defineProperty(video1, 'videoHeight', { value: 1080, configurable: true })

      const core1 = new PlayerCore()
      const errors1: string[] = []
      core1.onMediaError(reason => errors1.push(reason))
      core1.attach(video1)
      core1.load('https://cdn.example.com/slow-metadata.mkv', 'video/mp4', false, 0)

      vi.advanceTimersByTime(4100)
      expect(errors1).toEqual([])

      vi.advanceTimersByTime(1900)
      Object.defineProperty(video1, 'readyState', { value: 2, writable: true, configurable: true })
      video1.dispatchEvent(new Event('loadeddata'))
      vi.advanceTimersByTime(2500)
      expect(errors1).toEqual([])
      core1.destroy()

      // 场景 2：已有缓冲推进 (buffered.length > 0)，4.1s 不误杀，到 8.1s 仍未解出首帧才触发 startup-timeout
      const video2 = document.createElement('video')
      video2.load = vi.fn()
      video2.pause = vi.fn()
      Object.defineProperty(video2, 'readyState', { value: 0, configurable: true })
      Object.defineProperty(video2, 'buffered', {
        value: { length: 1, start: () => 0, end: () => 2 },
        configurable: true,
      })

      const core2 = new PlayerCore()
      const errors2: string[] = []
      core2.onMediaError(reason => errors2.push(reason))
      core2.attach(video2)
      core2.load('https://cdn.example.com/slow-buffer.mkv', 'video/mp4', false, 0)

      vi.advanceTimersByTime(4100)
      expect(errors2).toEqual([])

      vi.advanceTimersByTime(4000)
      expect(errors2).toEqual(['startup-timeout'])
      core2.destroy()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('正常自动降级仅输出 console.info，不产生 console.warn 污染扩展错误面板', () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const video = document.createElement('video')
      video.load = vi.fn()
      video.pause = vi.fn()
      Object.defineProperty(video, 'readyState', { value: 0, configurable: true })

      const core = new PlayerCore()
      const errors: string[] = []
      core.onMediaError(reason => errors.push(reason))
      core.attach(video)
      core.load('https://cdn.example.com/dead.mkv', 'video/mp4', false, 0)

      vi.advanceTimersByTime(4100)
      expect(errors).toEqual(['startup-timeout'])
      expect(warnSpy).not.toHaveBeenCalled()
      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('[115m-v2] 原生直链起播超时'))
      core.destroy()
    }
    finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })
})
