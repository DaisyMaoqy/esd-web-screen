/**
 * 大屏报警音：按等级用 WebAudio 现场合成，不依赖任何音频文件（内网 / 离线部署也能响）。
 *
 * 三级区分靠「音高 + 节奏」两件事，现场不看屏也能听出等级：
 *   一级(黄) 784Hz 单响，每 3.0s 一次
 *   二级(橙) 988Hz 连响两声，每 2.0s 一轮
 *   三级(红) 1319Hz 连响三声，每 1.2s 一轮（最急、最高）
 *
 * 浏览器自动播放策略要求先有用户交互，所以第一次点击/按键时调用 `unlock()` 解锁，
 * 之后 `play()` 才能出声。音频上下文复用同一个，避免每次报警新建实例。
 */
export type SoundLevel = 1 | 2 | 3;

interface Note { freq: number; dur: number; gap: number }

const PATTERN: Record<SoundLevel, { notes: Note[]; repeatMs: number }> = {
  1: { notes: [{ freq: 784, dur: 0.18, gap: 0 }], repeatMs: 3000 },
  2: { notes: [{ freq: 988, dur: 0.16, gap: 0.09 }, { freq: 988, dur: 0.16, gap: 0 }], repeatMs: 2000 },
  3: {
    notes: [
      { freq: 1319, dur: 0.13, gap: 0.08 },
      { freq: 1319, dur: 0.13, gap: 0.08 },
      { freq: 1319, dur: 0.13, gap: 0 },
    ],
    repeatMs: 1200,
  },
};

/** 蜂鸣器音色偏硬，用方波 + 低增益，长时间响也不刺耳 */
const TONE_TYPE: OscillatorType = 'square';
const GAIN = 0.07;

class AlarmSound {
  private ctx: AudioContext | null = null;
  private unlocked = false;

  /** 用户交互后调用一次，返回是否已可出声 */
  async unlock(): Promise<boolean> {
    try {
      if (!this.ctx) {
        const Ctor = window.AudioContext
          ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return false;
        this.ctx = new Ctor();
      }
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      this.unlocked = this.ctx.state === 'running';
      return this.unlocked;
    } catch {
      return false;
    }
  }

  /** 是否已解锁（未解锁时 play 静默跳过，不报错） */
  get ready(): boolean {
    return this.unlocked;
  }

  /** 播一轮该等级的报警音；重复节奏由调用方的定时器负责 */
  play(level: SoundLevel): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const p = PATTERN[level];
    let t = ctx.currentTime + 0.01;
    for (const n of p.notes) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = TONE_TYPE;
      osc.frequency.value = n.freq;
      // 8~12ms 起音，避免爆音；指数收尾更接近蜂鸣器"嘀"的手感
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(GAIN, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + n.dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + n.dur + 0.02);
      t += n.dur + n.gap;
    }
  }

  /** 该等级的重复周期（ms） */
  repeatMs(level: SoundLevel): number {
    return PATTERN[level].repeatMs;
  }
}

export const alarmSound = new AlarmSound();
