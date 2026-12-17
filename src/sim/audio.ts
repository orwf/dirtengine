import { MATERIALS, type MaterialId } from './materials';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineOsc: OscillatorNode | null = null;
  private engineSubOsc: OscillatorNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private hydraulicOsc: OscillatorNode | null = null;
  private hydraulicGain: GainNode | null = null;
  private scrapeSource: AudioBufferSourceNode | null = null;
  private scrapeFilter: BiquadFilterNode | null = null;
  private scrapeGain: GainNode | null = null;
  private muted = false;
  private lastImpactMs = 0;
  private started = false;

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.35, this.ctx.currentTime, 0.04);
    }
  }

  public ensureStarted(): void {
    if (this.started || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.35;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Diesel engine oscillator + sub-harmonic rumble
      const engFilter = ctx.createBiquadFilter();
      engFilter.type = 'lowpass';
      engFilter.frequency.value = 140;
      engFilter.Q.value = 2.2;

      const engGain = ctx.createGain();
      engGain.gain.value = 0.0;
      engFilter.connect(engGain);
      engGain.connect(master);

      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = 42;
      osc1.connect(engFilter);
      osc1.start();

      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = 21;
      osc2.connect(engFilter);
      osc2.start();

      this.engineOsc = osc1;
      this.engineSubOsc = osc2;
      this.engineFilter = engFilter;
      this.engineGain = engGain;

      // Hydraulic pump whine
      const hydGain = ctx.createGain();
      hydGain.gain.value = 0;
      const hydFilter = ctx.createBiquadFilter();
      hydFilter.type = 'bandpass';
      hydFilter.frequency.value = 420;
      hydFilter.Q.value = 3.0;
      hydFilter.connect(hydGain);
      hydGain.connect(master);

      const hydOsc = ctx.createOscillator();
      hydOsc.type = 'triangle';
      hydOsc.frequency.value = 280;
      hydOsc.connect(hydFilter);
      hydOsc.start();
      this.hydraulicOsc = hydOsc;
      this.hydraulicGain = hydGain;

      // Continuous filtered noise buffer for dirt scraping
      const bufferSize = ctx.sampleRate * 2;
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i += 1) {
        data[i] = Math.random() * 2 - 1;
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buffer;
      noise.loop = true;

      const scrapeFilter = ctx.createBiquadFilter();
      scrapeFilter.type = 'bandpass';
      scrapeFilter.frequency.value = 380;
      scrapeFilter.Q.value = 1.4;

      const scrapeGain = ctx.createGain();
      scrapeGain.gain.value = 0;

      noise.connect(scrapeFilter);
      scrapeFilter.connect(scrapeGain);
      scrapeGain.connect(master);
      noise.start();

      this.scrapeSource = noise;
      this.scrapeFilter = scrapeFilter;
      this.scrapeGain = scrapeGain;
      this.started = true;
    } catch {
      // Ignore Web Audio errors in headless environments
    }
  }

  public suspend(): void {
    if (this.ctx && this.ctx.state === 'running') {
      void this.ctx.suspend();
    }
  }

  public resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public update(params: {
    active: boolean;
    speed: number;
    throttle: number;
    hydraulicMoving: boolean;
    digLoad: number; // 0..1.5
    isDigging: boolean;
    material: MaterialId;
    isRockStrike: boolean;
  }): void {
    if (!this.started || !this.ctx) return;
    if (this.ctx.state === 'suspended' && params.active) {
      void this.ctx.resume();
    }
    const now = this.ctx.currentTime;

    if (!params.active || this.muted) {
      this.engineGain?.gain.setTargetAtTime(0, now, 0.08);
      this.hydraulicGain?.gain.setTargetAtTime(0, now, 0.08);
      this.scrapeGain?.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    // Engine pitch & lugging down when digging resistance is high
    const lugFactor = Math.max(0.68, 1 - params.digLoad * 0.24);
    const rpmBase = (38 + Math.min(1, params.speed * 0.14) * 32 + params.throttle * 18) * lugFactor;
    this.engineOsc?.frequency.setTargetAtTime(rpmBase, now, 0.06);
    this.engineSubOsc?.frequency.setTargetAtTime(rpmBase * 0.5, now, 0.06);
    this.engineFilter?.frequency.setTargetAtTime(125 + params.throttle * 130 + params.digLoad * 90, now, 0.06);
    this.engineGain?.gain.setTargetAtTime(0.11 + params.throttle * 0.08 + params.digLoad * 0.06, now, 0.06);

    // Hydraulic pump hum
    const hydLevel = params.hydraulicMoving ? 0.035 + params.digLoad * 0.04 : 0;
    const hydFreq = 260 + (params.hydraulicMoving ? 75 : 0) - params.digLoad * 65;
    this.hydraulicOsc?.frequency.setTargetAtTime(hydFreq, now, 0.05);
    this.hydraulicGain?.gain.setTargetAtTime(hydLevel, now, 0.05);

    // Granular soil scraping noise
    const scrapeLevel = params.isDigging ? Math.min(0.24, 0.04 + params.digLoad * 0.18) : 0;
    const materialFreq =
      params.material === MATERIALS.SAND
        ? 620
        : params.material === MATERIALS.GRAVEL
          ? 920
          : params.material === MATERIALS.ROCK
            ? 1450
            : params.material === MATERIALS.CLAY
              ? 260
              : 380;
    this.scrapeFilter?.frequency.setTargetAtTime(materialFreq, now, 0.04);
    this.scrapeGain?.gain.setTargetAtTime(scrapeLevel, now, 0.04);

    if (params.isRockStrike) {
      this.playRockImpact(params.digLoad);
    }
  }

  public playRockImpact(intensity = 0.7): void {
    if (!this.started || !this.ctx || !this.masterGain || this.muted) return;
    const nowMs = performance.now();
    if (nowMs - this.lastImpactMs < 160) return;
    this.lastImpactMs = nowMs;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(165 + Math.random() * 40, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.14);

    gain.gain.setValueAtTime(Math.min(0.32, 0.14 + intensity * 0.18), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public playDumpThud(amount = 0.5): void {
    if (!this.started || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.18);
    gain.gain.setValueAtTime(Math.min(0.22, 0.08 + amount * 0.14), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.21);
  }

  public dispose(): void {
    try {
      this.engineOsc?.stop();
      this.engineSubOsc?.stop();
      this.hydraulicOsc?.stop();
      this.scrapeSource?.stop();
      void this.ctx?.close();
    } catch {
      // Ignore cleanup errors
    }
    this.started = false;
  }
}
