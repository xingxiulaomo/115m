/**
 * 115m 2.0 · 播放历史控制器（Layer 2）
 * 双层进度架构：
 * - 本地层：播放中每 5s 静默写 localStorage（零网络请求），刷新即精确恢复
 * - 云端层：只在关键点同步（拖拽结束 / 暂停 / 切换 / 播完 / 关页面），
 *   服务对象是 115 网盘列表的进度显示；云端写成功才标记本地 synced
 * - 崩溃兜底：restore 发现本地未同步 → 用本地恢复并校准云端
 */

import { PlayerCore } from './player-core'
import { loadHistory, saveHistory, type NativeHistoryRecord } from '../adapters/history'
import {
  isCompletedPlayback,
  loadLocalProgress,
  saveLocalProgress,
  markLocalSynced,
  clearLocalProgress,
} from '../services/history'
import { isPlayerDebugEnabled } from '../services/debug'

/** 进度链路诊断日志（仅 debug 门控开启时输出） */
function histLog(...args: unknown[]): void {
  if (isPlayerDebugEnabled()) console.log('[115m-hist]', ...args)
}

/** 本地心跳周期（纯 localStorage，无网络请求） */
const LOCAL_HEARTBEAT_MS = 5000
/** resolveResumeTime 与紧随其后的 restore 之间的快照复用窗口（免发重复 GET_NATIVE_HISTORY） */
const PREFETCH_HISTORY_TTL_MS = 5000

export interface HistoryMeta {
  pickCode: string
  fileName: string
}

export class HistoryController {
  private localTimer: ReturnType<typeof setTimeout> | null = null
  private lastLocalAt = 0
  private unsubscribe: (() => void) | null = null
  private unsubscribeEnded: (() => void) | null = null
  private unsubscribeSeeked: (() => void) | null = null
  private stopped = false
  private prefetchedCloud: { pickCode: string, record: NativeHistoryRecord | null, at: number } | null = null

  constructor(
    private readonly core: PlayerCore,
    private readonly getMeta: () => HistoryMeta,
  ) {}

  start(): void {
    this.stopped = false
    // 官方行为：ended 事件触发时立即单发播完上报，不等心跳
    this.unsubscribeEnded = this.core.onEnded(() => void this.flush())
    // seek 完成即关键点落库（点击进度条/拖拽/快捷键定位统一走这里）；
    // 拖拽过程中的连续 seeked 跳过，由拖拽结束后的最终 seeked 统一落库
    this.unsubscribeSeeked = this.core.onSeeked(() => {
      if (this.core.store.get().dragging) return
      void this.flush()
    })
    this.unsubscribe = this.core.store.subscribe((state, prev) => {
      // 暂停瞬间即时落库（关键点：关页签前进度不丢）
      if (state.paused && !prev.paused) {
        void this.flush()
        return
      }
      if (state.currentTime === prev.currentTime) return
      if (state.dragging) return
      this.scheduleLocal()
    })
  }

  stop(): void {
    this.stopped = true
    this.prefetchedCloud = null
    this.unsubscribe?.()
    this.unsubscribe = null
    this.unsubscribeEnded?.()
    this.unsubscribeEnded = null
    this.unsubscribeSeeked?.()
    this.unsubscribeSeeked = null
    if (this.localTimer) {
      clearTimeout(this.localTimer)
      this.localTimer = null
    }
  }

  /** 切集时重置本地心跳窗口，避免上一集的节奏影响新集。 */
  resetWindow(): void {
    this.lastLocalAt = 0
    if (this.localTimer) {
      clearTimeout(this.localTimer)
      this.localTimer = null
    }
  }

  /**
   * 起播前预取断点（与 restore 同一套优先级，但无副作用、不触发 seek）：
   * 1. 本地有未同步进度 → 本地值；2. 云端已看完 → 0（从头播）；3. 云端断点 → 云端值。
   * 供 load() 拼 `#t=` 媒体片段，让首次 Range 请求直接落在断点偏移。
   */
  async resolveResumeTime(pickCode: string): Promise<number> {
    try {
      const cloud = await loadHistory(pickCode)
      this.prefetchedCloud = { pickCode, record: cloud, at: Date.now() }
      const local = loadLocalProgress(pickCode)
      histLog('预取断点', { pickCode: pickCode.slice(0, 10), cloud, local })
      if (local && local.currentTime > 0 && local.updatedAt > local.syncedAt) {
        return local.currentTime
      }
      if (cloud?.watchEnd) return 0
      // 云端有断点用云端；云端读取失败/无记录（null）时，本地已同步进度也是有效断点（优于从头播）
      return cloud?.currentTime || local?.currentTime || 0
    }
    catch (error) {
      this.prefetchedCloud = null
      console.warn('[115m-v2] 断点预取失败，从头播', error)
      histLog('预取断点异常', error)
      return 0
    }
  }

  /**
   * 读取并恢复断点。恢复优先级：
   * 1. 本地有未同步进度（崩溃/断网导致关键点没跑完，本地是最后真相）
   *    → 用本地恢复，并校准云端（保证网盘列表刷新后准确）
   * 2. 云端已看完（原生播放器/其他设备写的，云端权威）→ 清本地旧断点，从头播
   * 3. 云端断点（含原生播放器写入的新值）→ 按云端恢复
   */
  async restore(pickCode: string): Promise<void> {
    try {
      let cloud: NativeHistoryRecord | null
      const cached = this.prefetchedCloud
      if (cached && cached.pickCode === pickCode && Date.now() - cached.at <= PREFETCH_HISTORY_TTL_MS) {
        // 单次消费刚刚 resolveResumeTime 拉回的云端结果，消除首播/切集重复请求
        this.prefetchedCloud = null
        cloud = cached.record
      }
      else {
        cloud = await loadHistory(pickCode)
      }
      const local = loadLocalProgress(pickCode)
      histLog('恢复断点', { pickCode: pickCode.slice(0, 10), cloud, local })
      if (local && local.currentTime > 0 && local.updatedAt > local.syncedAt) {
        this.core.restoreTime(local.currentTime)
        await this.calibrate(pickCode, local.currentTime)
        return
      }
      if (cloud?.watchEnd) {
        clearLocalProgress(pickCode)
        return
      }
      // 云端读取失败（null）时退而求其次用本地进度，避免闪回 0 重播
      const resume = cloud?.currentTime || local?.currentTime || 0
      histLog('恢复跳转', { resume })
      if (resume) this.core.restoreTime(resume)
    }
    catch (error) {
      console.warn('[115m-v2] 断点续播读取失败', error)
      histLog('恢复断点异常', error)
    }
  }

  /**
   * 关键点落库（拖拽结束 / 暂停 / 切换 / 播完 / 关页面前调用）：
   * 本地必写；云端写成功才标记 synced。播完按官方终态上报 time=0 + watch_end=1
   * （云端置 watch_end=1 显示已看完，断点归零下次从头播）。
   */
  async flush(): Promise<void> {
    const { pickCode } = this.getMeta()
    const state = this.core.store.get()
    if (!pickCode || !state.duration || state.duration <= 0) return
    // 断点坍塌看门狗守护中且位置已坍塌回起点：此帧进度不可信，不上报（防 2s 覆盖真实断点）
    if (this.core.restoreWatchTarget > 0 && state.currentTime < 1) return
    const completed = isCompletedPlayback(state.currentTime, state.duration)
    // 播完上报 time=0；观看中上报必须有有效位置
    if (!completed && (!state.currentTime || state.currentTime <= 0)) return
    histLog('关键点落库', {
      pickCode: pickCode.slice(0, 10),
      time: Math.round(state.currentTime),
      dur: Math.round(state.duration),
      ratio: +(state.currentTime / state.duration).toFixed(3),
      completed,
    })
    if (completed) clearLocalProgress(pickCode)
    else saveLocalProgress(pickCode, state.currentTime)
    try {
      const ok = await saveHistory({
        pickCode,
        currentTime: completed ? 0 : state.currentTime,
        duration: state.duration,
        watchEnd: completed,
      })
      histLog('云端上报', { ok, watchEnd: completed })
      if (ok && !completed) markLocalSynced(pickCode)
    }
    catch {
      // 忽略落库错误：本地已有，未同步状态会被 restore / 列表页校准兜底
    }
  }

  /** 崩溃兜底：把未同步的本地进度校准到云端（不标记已看完）。 */
  private async calibrate(pickCode: string, currentTime: number): Promise<void> {
    try {
      const ok = await saveHistory({
        pickCode,
        currentTime,
        duration: this.core.store.get().duration || 0,
        watchEnd: false,
      })
      if (ok) markLocalSynced(pickCode)
    }
    catch {
      // 校准失败不阻塞播放，留待下次 restore 或列表页校准重试
    }
  }

  /** 本地心跳：播放中每 5s 静默写 localStorage（零网络请求），随时刷新都能精确恢复。 */
  private scheduleLocal(): void {
    if (this.stopped) return
    if (this.localTimer) return
    const elapsed = Date.now() - this.lastLocalAt
    const write = () => {
      this.localTimer = null
      this.lastLocalAt = Date.now()
      const state = this.core.store.get()
      if (state.paused || state.dragging) return
      if (!state.currentTime || state.currentTime <= 0) return
      // 坍塌看门狗守护中：坍塌帧不写本地（防 2s 覆盖真实断点，等看门狗复位后再写）
      if (this.core.restoreWatchTarget > 0 && state.currentTime < 1) return
      saveLocalProgress(this.getMeta().pickCode, state.currentTime)
    }
    if (elapsed >= LOCAL_HEARTBEAT_MS) {
      write()
      return
    }
    this.localTimer = setTimeout(write, LOCAL_HEARTBEAT_MS - elapsed)
  }
}
