import { clamp, lerp } from '../core/math';
import type { AudioTelemetry } from './telemetry';

/** Seconds a parameter takes to follow the game; hides the steps between frames. */
const GLIDE = 0.06;

interface NoiseVoice {
  filter: BiquadFilterNode;
  gain: GainNode;
}

/** Tone of the snow under the skis: filter frequency, sharpness and loudness. */
const SNOW_TONE = {
  powder: { freq: 900, q: 0.4, level: 0.3 },
  crust: { freq: 2100, q: 0.6, level: 0.5 },
  ice: { freq: 3600, q: 1.1, level: 0.55 },
  granite: { freq: 1500, q: 1.6, level: 0.8 },
  air: { freq: 900, q: 0.4, level: 0 },
} as const;

/**
 * Wind and snow synthesised from filtered noise, so the game needs no sound files. Rising wind is
 * what makes speed felt; the hiss of the skis tells the snow types and the edges apart.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private wind!: NoiseVoice;
  private rumble!: NoiseVoice;
  private snow!: NoiseVoice;
  private scrape!: NoiseVoice;
  private lastPole = 0;
  private lastLanding = 0;

  /** Must be called from a click, tap or key press: browsers keep audio locked until then. */
  start(): void {
    if (this.ctx) {
      void this.ctx.resume().catch(() => undefined);
      return;
    }
    if (typeof AudioContext === 'undefined') return;
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    this.wind = this.voice('bandpass', 0);
    this.rumble = this.voice('lowpass', 0.7);
    this.snow = this.voice('bandpass', 1.3);
    this.scrape = this.voice('highpass', 2.1);
    document.addEventListener('visibilitychange', () => {
      void (document.hidden ? ctx.suspend() : ctx.resume()).catch(() => undefined);
    });
  }

  private voice(type: BiquadFilterType, offset: number): NoiseVoice {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(this.master);
    src.start(0, offset);
    return { filter, gain };
  }

  private set(v: NoiseVoice, freq: number, q: number, level: number): void {
    const now = this.ctx!.currentTime;
    v.filter.frequency.setTargetAtTime(freq, now, GLIDE);
    v.filter.Q.setTargetAtTime(q, now, GLIDE);
    v.gain.gain.setTargetAtTime(level, now, GLIDE);
  }

  /** A short filtered burst: pole plants and landings. */
  private hit(freq: number, level: number, length: number): void {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(freq, now);
    filter.frequency.exponentialRampToValueAtTime(freq * 0.3, now + length);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + length);
    src.connect(filter).connect(gain).connect(this.master);
    src.start(now, Math.random() * 2, length + 0.05);
  }

  update(a: AudioTelemetry): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    this.master.gain.setTargetAtTime(a.muted ? 0 : a.masterVolume * 0.8, ctx.currentTime, 0.04);

    // In the air the snow falls silent and the wind takes over.
    // It keeps rising through a long fall: louder, sharper, and beating against the ears.
    const fall = a.grounded ? 0 : clamp(a.airTime / 0.85, 0, 1) * clamp((a.speedKmh - 60) / 160, 0, 1);
    const beat = 1 + fall * 0.22 * Math.sin(ctx.currentTime * 31) * Math.sin(ctx.currentTime * 7.3);
    const wind = a.windIntensity * (a.grounded ? 1 : 1.25);
    this.set(this.wind, a.windFreqHz + fall * 900, 0.7 + a.tuck * 0.5, wind * (0.55 + fall * 0.4) * beat);
    this.set(this.rumble, 120 + a.speedNorm * 160 + fall * 90, 0.5, (wind * wind * 0.7 + fall * 0.5) * beat + a.chatterIntensity * 0.22);

    const tone = SNOW_TONE[a.surface];
    const slide = a.grounded ? Math.pow(clamp(a.speedMs / 28, 0, 1), 0.7) : 0;
    this.set(this.snow, tone.freq * lerp(0.7, 1.35, slide), tone.q, tone.level * slide * (0.35 + 0.65 * a.carveIntensity));
    this.set(this.scrape, 1800 + tone.freq * 0.5, 0.5, tone.level * a.skidIntensity * clamp(a.speedMs / 6, 0, 1) * 0.5);

    if (a.polePulse > this.lastPole) this.hit(2600, 0.16, 0.12);
    if (a.landingPulse > this.lastLanding) this.hit(420, 0.35 + a.landingPulse * 0.6, 0.32);
    this.lastPole = a.polePulse;
    this.lastLanding = a.landingPulse;
  }
}
