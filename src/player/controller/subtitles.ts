/**
 * 115m 2.0 · 字幕控制器（Layer 2）
 * 持有已解析的字幕 cue，按播放时间取当前字幕文本。纯逻辑，不碰 DOM。
 */

import { findCueAt, type SubtitleCue } from '../services/subtitles'

export class SubtitleController {
  private cues: SubtitleCue[] = []

  setCues(cues: SubtitleCue[]): void {
    let sorted = true
    for (let i = 1; i < cues.length; i++) {
      const prev = cues[i - 1]
      const cur = cues[i]
      if (cur.start < prev.start || (cur.start === prev.start && cur.end < prev.end)) {
        sorted = false
        break
      }
    }
    this.cues = sorted ? cues : cues.slice().sort((a, b) => a.start - b.start || a.end - b.end)
  }

  clear(): void {
    this.cues = []
  }

  get hasCues(): boolean {
    return this.cues.length > 0
  }

  /** 返回指定时间点应显示的字幕文本（无则空串）。 */
  getTextAt(time: number): string {
    if (this.cues.length === 0) return ''
    return findCueAt(this.cues, time)?.text ?? ''
  }
}
