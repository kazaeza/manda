const MUTE_STORAGE_KEY = 'mandarin_max_muted';

const SOUND_NAMES = [
  'squish_soft',
  'stem_snap',
  'peel_rip_loop',
  'peel_break',
  'oil_spray',
  'pluck_01',
  'pluck_02',
  'pluck_03',
  'pluck_04',
  'gloss_ding',
  'reveal_bloom',
  'bite_juicy',
] as const;

type SoundName = (typeof SOUND_NAMES)[number];

const PLUCK_NAMES: readonly SoundName[] = ['pluck_01', 'pluck_02', 'pluck_03', 'pluck_04'];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private buffers = new Map<SoundName, AudioBuffer>();
  private preloadPromise: Promise<void> | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private unlocked = false;

  // Active peel loop state
  private peelLoopGain: GainNode | null = null;
  private peelLoopBufferSource: AudioBufferSourceNode | null = null;
  private peelLoopNoiseSource: AudioBufferSourceNode | null = null;
  private peelLoopFilter: BiquadFilterNode | null = null;
  private peelLoopStopTimer: number | null = null;

  constructor() {
    this.muted = this.readMutedFromStorage();
  }

  private readMutedFromStorage(): boolean {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
      }
    } catch {
      // Ignore storage access errors in restricted WebViews
    }
    return false;
  }

  private writeMutedToStorage(muted: boolean): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
      }
    } catch {
      // Ignore storage access errors in restricted WebViews
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) {
      return this.ctx;
    }
    if (typeof window === 'undefined') {
      return null;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      return null;
    }
    const ctx = new AudioCtx();
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 1;
    master.connect(ctx.destination);
    this.ctx = ctx;
    this.masterGain = master;
    return ctx;
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const length = ctx.sampleRate; // 1 second of white noise
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  /**
   * MUST be called synchronously inside the first pointerdown handler
   * for iOS Safari / MAX WebView audio unlock.
   */
  public unlock(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }

    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    if (!this.unlocked) {
      this.unlocked = true;
      try {
        // Silent 1-sample warm-up for strict iOS WebViews
        const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
        const src = ctx.createBufferSource();
        src.buffer = silent;
        src.connect(ctx.destination);
        src.start(0);
      } catch {
        // Ignore if context is not yet ready
      }
    }

    void this.preload();
  }

  public preload(): Promise<void> {
    if (this.preloadPromise) {
      return this.preloadPromise;
    }
    const ctx = this.ensureContext();
    if (!ctx || typeof fetch === 'undefined') {
      return Promise.resolve();
    }

    this.preloadPromise = Promise.all(
      SOUND_NAMES.map(async (name) => {
        try {
          const response = await fetch(`./audio/${name}.wav`);
          if (!response.ok) {
            return;
          }
          const arrayBuffer = await response.arrayBuffer();
          const decoded = await ctx.decodeAudioData(arrayBuffer);
          this.buffers.set(name, decoded);
        } catch {
          // Procedural fallback remains active if fetch or decode fails
        }
      })
    ).then(() => undefined);

    return this.preloadPromise;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    this.writeMutedToStorage(this.muted);
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.015);
    }
  }

  private playBuffer(name: SoundName, gainValue = 1.0, playbackRate = 1.0): boolean {
    if (this.muted) {
      return true;
    }
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) {
      return false;
    }
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const buffer = this.buffers.get(name);
    if (!buffer) {
      return false;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;

    const gain = ctx.createGain();
    gain.gain.value = clamp(gainValue, 0, 2);

    source.connect(gain);
    gain.connect(this.masterGain);
    source.start(ctx.currentTime);
    return true;
  }

  public playSquish(): void {
    if (this.muted) return;
    if (this.playBuffer('squish_soft', 0.4, 1.0)) return;
    this.synthSquish(0.4);
  }

  public playStemSnap(): void {
    if (this.muted) return;
    if (this.playBuffer('stem_snap', 0.9, 1.0)) return;
    this.synthStemSnap();
  }

  public startPeelLoop(): void {
    this.stopPeelLoopImmediate();
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const now = ctx.currentTime;
    const loopGain = ctx.createGain();
    loopGain.gain.setValueAtTime(0, now);
    loopGain.connect(this.masterGain);
    this.peelLoopGain = loopGain;

    const buffer = this.buffers.get('peel_rip_loop');
    if (buffer) {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.playbackRate.setValueAtTime(1.0, now);
      src.connect(loopGain);
      src.start(now);
      this.peelLoopBufferSource = src;
    } else {
      // 0-byte procedural fallback: filtered noise loop
      const src = ctx.createBufferSource();
      src.buffer = this.getNoiseBuffer(ctx);
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1800, now);
      filter.Q.setValueAtTime(1.4, now);

      src.connect(filter);
      filter.connect(loopGain);
      src.start(now);

      this.peelLoopNoiseSource = src;
      this.peelLoopFilter = filter;
    }
  }

  public updatePeelLoop(speedPxPerSec: number): void {
    if (!this.ctx || !this.peelLoopGain) return;
    const now = this.ctx.currentTime;
    const speed = Math.max(0, Number.isFinite(speedPxPerSec) ? speedPxPerSec : 0);
    const norm = clamp(speed / 900, 0, 1);

    const targetRate = clamp(0.75 + norm * (1.35 - 0.75), 0.75, 1.35);
    const targetGain = this.muted || speed <= 2 ? 0.0 : clamp(0.1 + norm * 0.6, 0.0, 0.7);

    this.peelLoopGain.gain.setTargetAtTime(targetGain, now, 0.045);

    if (this.peelLoopBufferSource) {
      this.peelLoopBufferSource.playbackRate.setTargetAtTime(targetRate, now, 0.045);
    } else if (this.peelLoopFilter) {
      this.peelLoopFilter.frequency.setTargetAtTime(1100 + norm * 1650, now, 0.045);
    }
  }

  public stopPeelLoop(): void {
    if (!this.ctx || !this.peelLoopGain) {
      this.stopPeelLoopImmediate();
      return;
    }
    const now = this.ctx.currentTime;
    this.peelLoopGain.gain.setTargetAtTime(0, now, 0.02);

    if (this.peelLoopStopTimer !== null) {
      window.clearTimeout(this.peelLoopStopTimer);
    }
    this.peelLoopStopTimer = window.setTimeout(() => {
      this.stopPeelLoopImmediate();
    }, 60);
  }

  private stopPeelLoopImmediate(): void {
    if (this.peelLoopStopTimer !== null) {
      window.clearTimeout(this.peelLoopStopTimer);
      this.peelLoopStopTimer = null;
    }
    if (this.peelLoopBufferSource) {
      try {
        this.peelLoopBufferSource.stop();
        this.peelLoopBufferSource.disconnect();
      } catch {
        // Already stopped
      }
      this.peelLoopBufferSource = null;
    }
    if (this.peelLoopNoiseSource) {
      try {
        this.peelLoopNoiseSource.stop();
        this.peelLoopNoiseSource.disconnect();
      } catch {
        // Already stopped
      }
      this.peelLoopNoiseSource = null;
    }
    if (this.peelLoopFilter) {
      this.peelLoopFilter.disconnect();
      this.peelLoopFilter = null;
    }
    if (this.peelLoopGain) {
      this.peelLoopGain.disconnect();
      this.peelLoopGain = null;
    }
  }

  public playPeelBreak(): void {
    if (this.muted) return;
    if (this.playBuffer('peel_break', 0.85, 1.0)) return;
    this.synthPeelBreak();
  }

  public playOilSpray(gainScale = 1.0): void {
    if (this.muted) return;
    const scale = clamp(gainScale, 0, 1.5);
    if (this.playBuffer('oil_spray', 0.85 * scale, 1.0)) return;
    this.synthOilSpray(scale);
  }

  public playPluck(): void {
    if (this.muted) return;
    const idx = Math.floor(Math.random() * PLUCK_NAMES.length);
    const name = PLUCK_NAMES[idx];
    const rate = 0.92 + Math.random() * (1.08 - 0.92);
    if (this.playBuffer(name, 0.85, rate)) return;
    this.synthPluck(rate);
  }

  public playGlossDing(): void {
    if (this.muted) return;
    if (this.playBuffer('gloss_ding', 0.85, 1.0)) return;
    this.synthGlossDing();
  }

  public playRevealBloom(): void {
    if (this.muted) return;
    if (this.playBuffer('reveal_bloom', 0.85, 1.0)) return;
    this.synthRevealBloom();
  }

  public playBiteJuicy(): void {
    if (this.muted) return;
    if (this.playBuffer('bite_juicy', 0.9, 1.0)) return;
    this.synthBiteJuicy();
  }

  // --- 0-byte Web Audio Procedural Fallbacks ---

  private synthSquish(gainValue: number): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.12);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(gainValue * 0.7, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.16);
  }

  private synthStemSnap(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    const noise = ctx.createBufferSource();
    noise.buffer = this.getNoiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2200, now);
    filter.Q.setValueAtTime(1.8, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    noise.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.13);
  }

  private synthPeelBreak(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.07);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.35, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  private synthOilSpray(gainScale: number): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    const noise = ctx.createBufferSource();
    noise.buffer = this.getNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(2800, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.45 * gainScale, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

    noise.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.25);
  }

  private synthPluck(rate: number): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(320 * rate, now);
    osc.frequency.exponentialRampToValueAtTime(560 * rate, now + 0.015);
    osc.frequency.exponentialRampToValueAtTime(240 * rate, now + 0.09);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.35, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  private synthGlossDing(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    for (const freq of [1046.5, 1318.5, 1568.0]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.18, now + 0.005);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.44);

      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.45);
    }
  }

  private synthRevealBloom(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    for (const freq of [349.23, 440.0, 523.25, 659.25]) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.12, now + 0.15);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.5);

      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.52);
    }
  }

  private synthBiteJuicy(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    const noise = ctx.createBufferSource();
    noise.buffer = this.getNoiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2400, now);
    filter.Q.setValueAtTime(1.2, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.45, now + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    noise.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.2);
  }
}

export const soundEngine = new SoundEngine();
