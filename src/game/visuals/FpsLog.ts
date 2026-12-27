import type { QualitySettings } from './Quality';

export interface FpsLogSnapshot {
  quality: QualitySettings['level'];
  fpsAvg: number;
  fpsMin: number;
  width: number;
  height: number;
  pixelRatio: number;
  ssao: boolean;
  csmCascades: number;
  bloom: boolean;
}

/**
 * Step 304: When ?fpslog=1 is in the URL, after the world is running, sample
 * the frame-time counter for 20 seconds and console.info one JSON line.
 * ESTIMATE RX 580 1080p targets: Medium >= 50, High >= 50, Ultra >= 40.
 */
export class FpsLog {
  private readonly durationSec: number;
  private active = false;
  private done = false;
  private elapsed = 0;
  private frames = 0;
  private fpsMin = Infinity;

  constructor(durationSec = 20) {
    this.durationSec = durationSec;
  }

  static isRequested(): boolean {
    try {
      return new URLSearchParams(window.location.search).get('fpslog') === '1';
    } catch {
      return false;
    }
  }

  /** Begin (or restart) a 20 s sampling window once the world is running. */
  start(): void {
    this.done = false;
    this.elapsed = 0;
    this.frames = 0;
    this.fpsMin = Infinity;
    this.active = FpsLog.isRequested();
  }

  stop(): void {
    this.active = false;
  }

  /**
   * Feed each frame's rawDt (seconds) and the latest 0.5 s window FPS from Game.
   * Prints a single JSON line via console.info once 20 seconds have elapsed.
   */
  record(
    rawDt: number,
    windowFps: number,
    quality: QualitySettings,
    width: number,
    height: number,
    pixelRatio: number,
  ): void {
    if (!this.active || this.done) return;
    if (!Number.isFinite(rawDt) || rawDt <= 0 || rawDt > 1) return;
    this.elapsed += rawDt;
    this.frames++;
    if (windowFps > 0 && windowFps < this.fpsMin) {
      this.fpsMin = windowFps;
    }
    if (this.elapsed >= this.durationSec) {
      this.done = true;
      this.active = false;
      const fpsAvg = this.elapsed > 0 ? this.frames / this.elapsed : 0;
      const minVal = Number.isFinite(this.fpsMin) ? this.fpsMin : fpsAvg;
      const payload: FpsLogSnapshot = {
        quality: quality.level,
        fpsAvg: Math.round(fpsAvg * 10) / 10,
        fpsMin: Math.round(minVal * 10) / 10,
        width: Math.round(width),
        height: Math.round(height),
        pixelRatio: Math.round(pixelRatio * 100) / 100,
        ssao: quality.ssao,
        csmCascades: quality.csmCascades,
        bloom: quality.bloom,
      };
      console.info(JSON.stringify(payload));
    }
  }
}
