/**
 * 采集节奏控制器：把「设备实测采集间隔」翻译成「大屏推送周期」。
 *
 * 为什么不是写死 500ms：采集间隔由上位机的读取速度决定，写死会两头不合适——
 * 采集 1s 时 500ms 纯浪费，采集 100ms 时 500ms 又偏慢。这里按
 *   W = quantize(clamp(3 × 最快传感器间隔, 下限, 3000ms))
 * 跟随采集节奏，并对档位做滞回，避免实测抖动导致推送周期来回跳。
 *
 * 3 倍系数的含义：每帧约包含 2~3 个新采样，既不丢信息，也不会让屏幕数字每帧乱跳。
 */
export const CADENCE_BUCKETS = [500, 1000, 1500, 2000, 3000] as const;
const MAX_MS = 3000;
const MIN_MS = 500;
/** 点位较多时抬高下限，避免大屏一起高频重渲染 */
const BUSY_POINTS = 60;
const BUSY_MIN_MS = 1000;
/** 需要连续多少帧指向同一档位才真正切换 */
const HYSTERESIS_FRAMES = 3;

export class CadenceController {
  private current = MAX_MS;
  private candidate = MAX_MS;
  private streak = 0;
  private sampled = false;

  /** 是否已经拿到过实测采集间隔（拉模式适配器没有，调用方据此决定是否启用自适应） */
  get hasSample(): boolean { return this.sampled; }

  /** 用最快传感器间隔与当前点位数算出本帧推送周期 */
  update(fastestIntervalMs: number | null, pointCount: number): number {
    if (fastestIntervalMs && fastestIntervalMs > 0) this.sampled = true;
    const floor = pointCount > BUSY_POINTS ? BUSY_MIN_MS : MIN_MS;
    const wanted = fastestIntervalMs && fastestIntervalMs > 0
      ? Math.min(MAX_MS, Math.max(floor, Math.round(fastestIntervalMs * 3)))
      : MAX_MS; // 没有实测值（断链 / 未收到数据）时退回最保守档
    const bucket = CADENCE_BUCKETS.find(b => b >= wanted) ?? MAX_MS;

    if (bucket === this.candidate) this.streak += 1;
    else { this.candidate = bucket; this.streak = 1; }

    if (this.streak >= HYSTERESIS_FRAMES && bucket !== this.current) this.current = bucket;
    return this.current;
  }

  get intervalMs(): number { return this.current; }
}
