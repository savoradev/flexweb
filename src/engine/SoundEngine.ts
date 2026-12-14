import type { VehicleTelemetry } from './SoftBodyVehicle';
import { ApexEngineSound, type ApexProfileId } from './ApexEngineSound';

export type EngineSoundProfileId = 'bmw_s55' | 'bmw_s58' | 'mclaren_p1' | 'lamborghini_svj' | 'gts_v8';
export type AudioSurfaceType = 'asphalt' | 'snow';

interface EngineAcousticProfile {
  id: EngineSoundProfileId;
  redlineRpm: number;
  /** Idle speed (Apex Acoustic Lab profile) — floor for the synthesized RPM. */
  idleRpm: number;
  /** Peak boost in bar (Apex profile); 0 = naturally aspirated. Scales turbo layer. */
  maxBoostBar: number;
  /**
   * Harmonic multipliers relative to crankshaft RPS (RPM / 60).
   * For an inline-6 (S55): 3 firing pulses per crank rev => f0 = (rpm / 60) * 3.0.
   * Dual detuned fundamental (3.0 & 3.018) + 1.5 sub-rumble + 6.0 metallic rasp harmonic.
   */
  orders: [number, number, number, number];
  /** Relative gain mix of the 4 combustion oscillators. */
  mix: [number, number, number, number];
  /** Oscillator waveforms for the 4 combustion voices. */
  waves: [OscillatorType, OscillatorType, OscillatorType, OscillatorType];
  /** Exhaust lowpass idle & full-load/redline cutoff (Hz). */
  lpMin: number;
  lpMax: number;
  /** Resonant exhaust character peak (Hz, Q, dB). */
  peakFreq: number;
  peakQ: number;
  peakGainDb: number;
  /** Twin-turbo spool frequency range (Hz), whistle gain, and filtered-noise spool gain. */
  turboMinHz: number;
  turboMaxHz: number;
  turboWhistleGain: number;
  turboNoiseGain: number;
  /** Electric / hybrid whine gain (McLaren P1 IPAS). */
  hybridGain: number;
  /** Off-throttle exhaust burbles/pops intensity & crisp pneumatic BOV flutter intensity. */
  popsIntensity: number;
  bovIntensity: number;
  /** Drive saturation into WaveShaperNode. */
  driveGain: number;
}

const PROFILES: Record<EngineSoundProfileId, EngineAcousticProfile> = {
  // BMW M4 F82 / M3 F80 — S55 3.0L Twin-Turbo Inline-6.
  // Parameters adapted from the Apex Acoustic Lab "F80" profile (idle 850,
  // redline 7400, maxBoost 1.35 bar, exhaust lp 780->2250 Hz, f1 peak
  // 215 Hz/+6.4 dB, downshift popChance 0.86) into this engine's oscillator
  // graph: 3 firing pulses/rev (f0 = rpm/60 * 3), dual detuned sawtooth rasp,
  // twin-turbo spool, BOV flutter and off-throttle burbles.
  bmw_s55: {
    id: 'bmw_s55',
    redlineRpm: 7400,
    idleRpm: 850,
    maxBoostBar: 1.35,
    orders: [1.5, 3.0, 3.018, 6.0],
    mix: [0.44, 0.62, 0.56, 0.24],
    waves: ['triangle', 'sawtooth', 'sawtooth', 'triangle'],
    lpMin: 380,
    lpMax: 2400,
    peakFreq: 215,
    peakQ: 2.2,
    peakGainDb: 6.4,
    turboMinHz: 2200,
    turboMaxHz: 5600,
    turboWhistleGain: 0.036,
    turboNoiseGain: 0.068,
    hybridGain: 0.0,
    popsIntensity: 0.86,
    bovIntensity: 0.92,
    driveGain: 2.15,
  },
  // BMW M4 Competition 2024 (G82) — S58 3.0L Twin-Turbo Inline-6.
  // Adapted from the Apex Acoustic Lab "M4" profile (idle 820, redline 7200,
  // maxBoost 1.75 bar, exhaust lp 680->1850 Hz stock, f1 peak 175 Hz/+6.8 dB,
  // downshift popChance 0.72): same inline-6 order as the S55 but smoother /
  // more muffled stock exhaust and stronger turbo layer.
  bmw_s58: {
    id: 'bmw_s58',
    redlineRpm: 7200,
    idleRpm: 820,
    maxBoostBar: 1.75,
    orders: [1.5, 3.0, 3.018, 6.0],
    mix: [0.46, 0.60, 0.52, 0.20],
    waves: ['triangle', 'sawtooth', 'sawtooth', 'triangle'],
    lpMin: 360,
    lpMax: 2100,
    peakFreq: 175,
    peakQ: 2.0,
    peakGainDb: 6.8,
    turboMinHz: 2000,
    turboMaxHz: 5200,
    turboWhistleGain: 0.032,
    turboNoiseGain: 0.062,
    hybridGain: 0.0,
    popsIntensity: 0.72,
    bovIntensity: 0.80,
    driveGain: 2.0,
  },
  // McLaren P1 — M838TQ 3.8L Twin-Turbo Flat-Plane V8 + IPAS Hybrid.
  // Adapted from the Apex Acoustic Lab "P1" profile (idle 950, redline 8300,
  // maxBoost 1.45 bar + IPAS, exhaust lp 920->2950 Hz, f1 peak 245 Hz/+6.2 dB,
  // downshift popChance 0.85).
  mclaren_p1: {
    id: 'mclaren_p1',
    redlineRpm: 8300,
    idleRpm: 950,
    maxBoostBar: 1.45,
    orders: [2.0, 4.0, 4.02, 8.0],
    mix: [0.36, 0.58, 0.48, 0.22],
    waves: ['triangle', 'sawtooth', 'sawtooth', 'triangle'],
    lpMin: 420,
    lpMax: 2900,
    peakFreq: 245,
    peakQ: 2.0,
    peakGainDb: 6.2,
    turboMinHz: 2400,
    turboMaxHz: 6000,
    turboWhistleGain: 0.045,
    turboNoiseGain: 0.072,
    hybridGain: 0.024,
    popsIntensity: 0.85,
    bovIntensity: 0.95,
    driveGain: 1.95,
  },
  // Lamborghini Aventador SVJ Roadster — L539 6.5L naturally-aspirated V12.
  // Oscillator fallback only (AudioWorklet blocked): the exact Apex
  // Acoustic Lab "SVJ" profile Hugo provided is the primary voice via
  // ApexEngineSound (idle 1050, redline 8500, no boost). V12 firing order
  // = 6 pulses/rev, bright open exhaust, no turbo layer.
  lamborghini_svj: {
    id: 'lamborghini_svj',
    redlineRpm: 8500,
    idleRpm: 1050,
    maxBoostBar: 0,
    orders: [3.0, 6.0, 6.03, 12.0],
    mix: [0.34, 0.58, 0.48, 0.20],
    waves: ['triangle', 'sawtooth', 'sawtooth', 'triangle'],
    lpMin: 460,
    lpMax: 3400,
    peakFreq: 265,
    peakQ: 2.0,
    peakGainDb: 6.0,
    turboMinHz: 0,
    turboMaxHz: 0,
    turboWhistleGain: 0.0,
    turboNoiseGain: 0.0,
    hybridGain: 0.0,
    popsIntensity: 0.80,
    bovIntensity: 0.0,
    driveGain: 1.9,
  },
  // Generic cross-plane V8 fallback. Used for cars with no Apex Acoustic Lab
  // profile — notably the Bugatti Chiron Top Edition (no exact profile
  // exists for it in the Apex file, so no fake "Chiron W16" / SVJ / ZL1
  // sound is claimed).
  gts_v8: {
    id: 'gts_v8',
    redlineRpm: 7200,
    idleRpm: 800,
    maxBoostBar: 0,
    orders: [1.0, 2.0, 2.012, 4.0],
    mix: [0.46, 0.60, 0.46, 0.16],
    waves: ['triangle', 'sawtooth', 'sawtooth', 'triangle'],
    lpMin: 210,
    lpMax: 1650,
    peakFreq: 145,
    peakQ: 2.0,
    peakGainDb: 8.5,
    turboMinHz: 0,
    turboMaxHz: 0,
    turboWhistleGain: 0.0,
    turboNoiseGain: 0.0,
    hybridGain: 0.0,
    popsIntensity: 0.60,
    bovIntensity: 0.0,
    driveGain: 1.75,
  },
};

/**
 * SoundEngine
 * -----------
 * 100% procedural Web Audio API synthesizer with ZERO per-frame allocations:
 * all oscillators, looping noise buffer, waveshaper curves, and biquad filters
 * are pre-allocated once in `unlock()` and modulated via AudioParam scheduling
 * for locked 30–60 FPS on 4 GB RAM tablets.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineBusGain: GainNode | null = null;
  private effectsBusGain: GainNode | null = null;
  private cabinFilter: BiquadFilterNode | null = null;

  // Layer 1: Combustion bank (4 persistent oscillators -> drive -> waveshaper -> peak -> dynamic LP)
  private oscs: OscillatorNode[] = [];
  private oscGains: GainNode[] = [];
  private engineDriveGain: GainNode | null = null;
  private exhaustLowpass: BiquadFilterNode | null = null;
  private exhaustPeak: BiquadFilterNode | null = null;
  private engineOutGain: GainNode | null = null;

  // Layer 2: Twin-Turbo Spool (whistle osc + narrow-bandpass filtered noise) & Hybrid IPAS whine
  private turboOsc: OscillatorNode | null = null;
  private turboOscBp: BiquadFilterNode | null = null;
  private turboOscGain: GainNode | null = null;
  private turboNoiseFilter: BiquadFilterNode | null = null;
  private turboNoiseGain: GainNode | null = null;
  private hybridOsc: OscillatorNode | null = null;
  private hybridGain: GainNode | null = null;

  // Persistent looping white-noise source feeding BOV, pops, tire skid, gravel roll & crash layers
  private noiseSource: AudioBufferSourceNode | null = null;
  private bovFilter: BiquadFilterNode | null = null;
  private bovGain: GainNode | null = null;
  private popFilter: BiquadFilterNode | null = null;
  private popGain: GainNode | null = null;

  // Surface-aware tire skid (asphalt) + granular gravel/sand/snow rumble
  private tireFilter: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;
  private gravelFilter: BiquadFilterNode | null = null;
  private gravelGain: GainNode | null = null;

  // 3-layer physics-driven crash audio: sub-bass thud + metallic panel crunch + glass/trim shatter
  private crashNoiseFilter: BiquadFilterNode | null = null;
  private crashNoiseGain: GainNode | null = null;
  private crashSubOsc: OscillatorNode | null = null;
  private crashSubGain: GainNode | null = null;
  private shatterFilter: BiquadFilterNode | null = null;
  private shatterGain: GainNode | null = null;

  private profile: EngineAcousticProfile = PROFILES.gts_v8;
  // Apex Acoustic Lab physical DSP voice (P1 / M4-S58 / F80-S55). When ready
  // and a profile matches the car, it replaces the oscillator combustion
  // layer below; BOV/pops/tires/crash layers stay. Null profile (Chiron,
  // generic) = oscillator voice only.
  private readonly apex = new ApexEngineSound();
  private apexProfileId: ApexProfileId | null = null;
  private apexBoostBar = 0;
  private enabled = true;
  private unlocked = false;
  private masterVol = 0.75;
  private engineVol = 0.85;
  private effectsVol = 0.85;

  // Continuous zero-GC state
  private smoothedRpm = 850;
  private turboBoost = 0;
  private prevThrottle = 0;
  private peakThrottleRecent = 0;
  private prevShiftCount = 0;
  private prevBrokenBeams = 0;
  private popsRemaining = 0;
  private popCooldown = 0;
  private crashCooldown = 0;
  private revLimiterCooldown = 0;
  private rngState = 0x51a7c9e3;

  /** Fast zero-allocation PRNG in [-1, 1] for ±10% pitch/filter jitter. */
  private nextJitter(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return (x / 2147483648);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (on && this.ctx && this.ctx.state === 'suspended') {
      this.masterGain?.gain.setValueAtTime(0.0001, this.ctx.currentTime);
      void this.ctx.resume().then(() => this.applyVolumes());
      return;
    }
    this.applyVolumes();
  }

  setVolumes(master: number, engine: number, effects: number, muted: boolean): void {
    this.masterVol = Math.max(0, Math.min(1, master));
    this.engineVol = Math.max(0, Math.min(1, engine));
    this.effectsVol = Math.max(0, Math.min(1, effects));
    this.enabled = !muted;
    this.applyVolumes();
  }

  private applyVolumes(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const m = this.enabled ? this.masterVol * 0.58 : 0.0;
    this.masterGain?.gain.setTargetAtTime(m, t, 0.03);
    this.engineBusGain?.gain.setTargetAtTime(this.engineVol, t, 0.03);
    this.effectsBusGain?.gain.setTargetAtTime(this.effectsVol, t, 0.03);
  }

  /**
   * Apex Acoustic Lab mapping, by car name:
   *  - McLaren P1                -> P1 profile (M838TQ + IPAS)
   *  - BMW M4 Competition 2024   -> M4 profile (S58, G82)
   *  - Bavaria K4 GT             -> F80 profile (S55): the Bavaria uses the
   *    BMW M4 F82 model, and there is no standalone F82 car in the garage.
   *  - Bugatti Chiron and anything else -> generic GT-S V8 fallback (no
   *    exact Apex profile exists for it).
   * Order matters: specific matches run before the generic BMW rule, and the
   * Chiron fallback runs before it too.
   */
  setProfileFromCarName(name: string): void {
    let next: EngineAcousticProfile = PROFILES.gts_v8;
    let apexId: ApexProfileId | null = null;
    if (/lamborghini|aventador|svj/i.test(name)) {
      next = PROFILES.lamborghini_svj;
      apexId = 'SVJ';
    } else if (/solarix|x1|mclaren|\bp1\b/i.test(name)) {
      next = PROFILES.mclaren_p1;
      apexId = 'P1';
    } else if (/competition|g82|s58/i.test(name)) {
      next = PROFILES.bmw_s58;
      apexId = 'M4';
    } else if (/bavaria|k4|f82|f80|s55/i.test(name)) {
      next = PROFILES.bmw_s55;
      apexId = 'F80';
    } else if (/bugatti|chiron/i.test(name)) {
      next = PROFILES.gts_v8;
      apexId = null;
    } else if (/bmw|m4|csl/i.test(name)) {
      next = PROFILES.bmw_s55;
      apexId = 'F80';
    }
    this.profile = next;
    this.apexProfileId = apexId;
    this.apex.setProfile(apexId);
    this.applyProfileParams();
  }

  /** Cleanly mutes and resets all one-shot transients & counters on vehicle Respawn or Pause. */
  resetTransients(): void {
    this.popsRemaining = 0;
    this.popCooldown = 0;
    this.crashCooldown = 0;
    this.revLimiterCooldown = 0;
    this.turboBoost = 0;
    this.prevThrottle = 0;
    this.peakThrottleRecent = 0;
    this.prevBrokenBeams = 0;
    this.prevShiftCount = 0;
    if (!this.ctx || !this.unlocked) return;
    const t = this.ctx.currentTime;
    const silence = (g: GainNode | null) => {
      if (!g) return;
      g.gain.cancelScheduledValues(t);
      g.gain.setTargetAtTime(0.0001, t, 0.015);
    };
    silence(this.bovGain);
    silence(this.popGain);
    silence(this.crashNoiseGain);
    silence(this.crashSubGain);
    silence(this.shatterGain);
    silence(this.tireGain);
    silence(this.gravelGain);
    silence(this.turboOscGain);
    silence(this.turboNoiseGain);
  }

  /** Must be called from a user gesture (click / keydown / pointerdown). Pre-allocates all nodes once. */
  unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended' && this.enabled) {
        void this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;
    this.unlocked = true;

    const master = ctx.createGain();
    master.gain.value = this.enabled ? this.masterVol * 0.58 : 0.0;

    // Cabin muffling filter (20 kHz wide-open in exterior chase cam -> ~1450 Hz muffled in interior cockpit cam)
    const cabin = ctx.createBiquadFilter();
    cabin.type = 'lowpass';
    cabin.frequency.value = 18000;
    cabin.Q.value = 0.7;
    this.cabinFilter = cabin;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.knee.value = 12;
    comp.ratio.value = 6;
    comp.attack.value = 0.003;
    comp.release.value = 0.11;

    cabin.connect(master);
    master.connect(comp);
    comp.connect(ctx.destination);
    this.masterGain = master;

    const engineBus = ctx.createGain();
    engineBus.gain.value = this.engineVol;
    engineBus.connect(cabin);
    this.engineBusGain = engineBus;

    const effectsBus = ctx.createGain();
    effectsBus.gain.value = this.effectsVol;
    effectsBus.connect(cabin);
    this.effectsBusGain = effectsBus;

    // Apex physical DSP voice into the same engine bus (async worklet load;
    // oscillator voice covers until ready / if worklet is blocked).
    void this.apex.attach(ctx, engineBus);

    // 1. Layer 1 — Engine Combustion Bank -> Drive -> Asymmetric WaveShaper -> Resonant Peak -> Dynamic Lowpass
    const drive = ctx.createGain();
    drive.gain.value = this.profile.driveGain;
    const shaper = ctx.createWaveShaper();
    shaper.curve = buildExhaustCurve();
    shaper.oversample = '2x';

    const peak = ctx.createBiquadFilter();
    peak.type = 'peaking';
    peak.frequency.value = this.profile.peakFreq;
    peak.Q.value = this.profile.peakQ;
    peak.gain.value = this.profile.peakGainDb;

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = this.profile.lpMin;
    lp.Q.value = 1.35;

    const engOut = ctx.createGain();
    engOut.gain.value = 0.28;

    drive.connect(shaper);
    shaper.connect(peak);
    peak.connect(lp);
    lp.connect(engOut);
    engOut.connect(engineBus);

    this.engineDriveGain = drive;
    this.exhaustPeak = peak;
    this.exhaustLowpass = lp;
    this.engineOutGain = engOut;

    for (let i = 0; i < 4; i++) {
      const osc = ctx.createOscillator();
      osc.type = this.profile.waves[i];
      osc.frequency.value = 45 * (i + 1);
      const g = ctx.createGain();
      g.gain.value = this.profile.mix[i];
      osc.connect(g);
      g.connect(drive);
      osc.start();
      this.oscs.push(osc);
      this.oscGains.push(g);
    }

    // 2. Layer 2a — Twin-Turbo Spool Whistle Oscillator
    const turboOsc = ctx.createOscillator();
    turboOsc.type = 'sine';
    turboOsc.frequency.value = 2400;
    const turboOscBp = ctx.createBiquadFilter();
    turboOscBp.type = 'bandpass';
    turboOscBp.frequency.value = 2800;
    turboOscBp.Q.value = 3.2;
    const turboOscGain = ctx.createGain();
    turboOscGain.gain.value = 0.0;
    turboOsc.connect(turboOscBp);
    turboOscBp.connect(turboOscGain);
    turboOscGain.connect(engineBus);
    turboOsc.start();
    this.turboOsc = turboOsc;
    this.turboOscBp = turboOscBp;
    this.turboOscGain = turboOscGain;

    // 3. Hybrid IPAS Electric Whine (McLaren P1)
    const hybridOsc = ctx.createOscillator();
    hybridOsc.type = 'sine';
    hybridOsc.frequency.value = 420;
    const hybridGain = ctx.createGain();
    hybridGain.gain.value = 0.0;
    hybridOsc.connect(hybridGain);
    hybridGain.connect(engineBus);
    hybridOsc.start();
    this.hybridOsc = hybridOsc;
    this.hybridGain = hybridGain;

    // 4. Single persistent looping white-noise buffer (2 seconds) for turbo air, BOV, pops, tires, gravel & crashes
    const sampleRate = ctx.sampleRate;
    const bufLen = sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufLen, sampleRate);
    const data = noiseBuf.getChannelData(0);
    let seed = 987654321;
    for (let i = 0; i < bufLen; i++) {
      seed = (seed * 1664525 + 1013904223) | 0;
      data[i] = seed / 2147483648;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    noise.loop = true;

    // 4a. Layer 2b — Twin-Turbo Narrow-Bandpass Filtered Air Spool
    const turboNoiseFilter = ctx.createBiquadFilter();
    turboNoiseFilter.type = 'bandpass';
    turboNoiseFilter.frequency.value = 3000;
    turboNoiseFilter.Q.value = 6.5;
    const turboNoiseGain = ctx.createGain();
    turboNoiseGain.gain.value = 0.0;
    noise.connect(turboNoiseFilter);
    turboNoiseFilter.connect(turboNoiseGain);
    turboNoiseGain.connect(engineBus);
    this.turboNoiseFilter = turboNoiseFilter;
    this.turboNoiseGain = turboNoiseGain;

    // 4b. Blow-Off Valve ("psch-tu-tu-tu" pneumatic flutter) -> engineBus
    const bovFilter = ctx.createBiquadFilter();
    bovFilter.type = 'bandpass';
    bovFilter.frequency.value = 2800;
    bovFilter.Q.value = 3.1;
    const bovGain = ctx.createGain();
    bovGain.gain.value = 0.0;
    noise.connect(bovFilter);
    bovFilter.connect(bovGain);
    bovGain.connect(engineBus);
    this.bovFilter = bovFilter;
    this.bovGain = bovGain;

    // 4c. Layer 3 — Off-Throttle Exhaust Burbles & Pops (120–450 Hz) -> engineBus
    const popFilter = ctx.createBiquadFilter();
    popFilter.type = 'bandpass';
    popFilter.frequency.value = 240;
    popFilter.Q.value = 1.65;
    const popGain = ctx.createGain();
    popGain.gain.value = 0.0;
    noise.connect(popFilter);
    popFilter.connect(popGain);
    popGain.connect(engineBus);
    this.popFilter = popFilter;
    this.popGain = popGain;

    // 4d. Asphalt Tire Screech -> effectsBus
    const tireFilter = ctx.createBiquadFilter();
    tireFilter.type = 'bandpass';
    tireFilter.frequency.value = 1380;
    tireFilter.Q.value = 8.5;
    const tireGain = ctx.createGain();
    tireGain.gain.value = 0.0;
    noise.connect(tireFilter);
    tireFilter.connect(tireGain);
    tireGain.connect(effectsBus);
    this.tireFilter = tireFilter;
    this.tireGain = tireGain;

    // 4e. Surface-Aware Gravel / Sand / Snow Granular Roll & Spray -> effectsBus
    const gravelFilter = ctx.createBiquadFilter();
    gravelFilter.type = 'lowpass';
    gravelFilter.frequency.value = 380;
    gravelFilter.Q.value = 1.4;
    const gravelGain = ctx.createGain();
    gravelGain.gain.value = 0.0;
    noise.connect(gravelFilter);
    gravelFilter.connect(gravelGain);
    gravelGain.connect(effectsBus);
    this.gravelFilter = gravelFilter;
    this.gravelGain = gravelGain;

    // 4f. Crash Layer A — Metallic Panel Crunch / Scrape Noise -> effectsBus
    const crashFilter = ctx.createBiquadFilter();
    crashFilter.type = 'bandpass';
    crashFilter.frequency.value = 920;
    crashFilter.Q.value = 1.2;
    const crashGain = ctx.createGain();
    crashGain.gain.value = 0.0;
    noise.connect(crashFilter);
    crashFilter.connect(crashGain);
    crashGain.connect(effectsBus);
    this.crashNoiseFilter = crashFilter;
    this.crashNoiseGain = crashGain;

    // 4g. Crash Layer B — Low Sub-Bass Chassis Thud (55–95 Hz) -> effectsBus
    const crashSub = ctx.createOscillator();
    crashSub.type = 'triangle';
    crashSub.frequency.value = 72;
    const crashSubGain = ctx.createGain();
    crashSubGain.gain.value = 0.0;
    crashSub.connect(crashSubGain);
    crashSubGain.connect(effectsBus);
    crashSub.start();
    this.crashSubOsc = crashSub;
    this.crashSubGain = crashSubGain;

    // 4h. Crash Layer C — High-Frequency Glass / Trim Shatter Transient -> effectsBus
    const shatterFilter = ctx.createBiquadFilter();
    shatterFilter.type = 'bandpass';
    shatterFilter.frequency.value = 4800;
    shatterFilter.Q.value = 2.4;
    const shatterGain = ctx.createGain();
    shatterGain.gain.value = 0.0;
    noise.connect(shatterFilter);
    shatterFilter.connect(shatterGain);
    shatterGain.connect(effectsBus);
    this.shatterFilter = shatterFilter;
    this.shatterGain = shatterGain;

    noise.start();
    this.noiseSource = noise;

    this.applyProfileParams();
    this.applyVolumes();
    if (ctx.state === 'suspended' && this.enabled) {
      void ctx.resume();
    }
  }

  private applyProfileParams(): void {
    if (!this.ctx || !this.unlocked) return;
    const t = this.ctx.currentTime;
    const P = this.profile;
    for (let i = 0; i < this.oscs.length; i++) {
      this.oscs[i].type = P.waves[i];
      this.oscGains[i].gain.setTargetAtTime(P.mix[i], t, 0.05);
    }
    this.exhaustPeak?.frequency.setTargetAtTime(P.peakFreq, t, 0.05);
    this.exhaustPeak?.Q.setTargetAtTime(P.peakQ, t, 0.05);
    this.exhaustPeak?.gain.setTargetAtTime(P.peakGainDb, t, 0.05);
    this.engineDriveGain?.gain.setTargetAtTime(P.driveGain, t, 0.05);
  }

  /** Called once per animation frame. Zero heap allocations. */
  update(
    tel: VehicleTelemetry,
    dt: number,
    paused: boolean,
    timeScale: number,
    interiorCamera = false,
    surface: AudioSurfaceType = 'asphalt',
  ): void {
    if (!this.ctx || !this.unlocked || !this.enabled) return;
    const t = this.ctx.currentTime;

    if (paused || tel.mech?.engineStalled) {
      if (this.apex.ready && this.apexProfileId) {
        this.apex.update(tel.rpm, 0, 0, tel.speedKmh, false, interiorCamera, timeScale);
      }
      this.engineOutGain?.gain.setTargetAtTime(0.0, t, 0.035);
      this.turboOscGain?.gain.setTargetAtTime(0.0, t, 0.035);
      this.turboNoiseGain?.gain.setTargetAtTime(0.0, t, 0.035);
      this.hybridGain?.gain.setTargetAtTime(0.0, t, 0.035);
      if (paused) {
        this.tireGain?.gain.setTargetAtTime(0.0, t, 0.035);
        this.gravelGain?.gain.setTargetAtTime(0.0, t, 0.035);
        this.popsRemaining = 0;
      }
      return;
    }

    const P = this.profile;
    const clampedDt = Math.min(Math.max(dt, 0.004), 0.05);
    const rawRpm = Math.max(P.idleRpm - 100, Math.min(P.redlineRpm + 200, tel.rpm));
    const maxStep = Math.min(950, 13000 * clampedDt);
    const rpmDiff = rawRpm - this.smoothedRpm;
    this.smoothedRpm += Math.max(-maxStep, Math.min(maxStep, rpmDiff));
    const rpm = this.smoothedRpm;
    const rpmNorm = Math.max(0, Math.min(1, (rpm - 800) / (P.redlineRpm - 800)));
    const throttle = tel.throttle;
    const pitchScale = Math.max(0.35, Math.min(1.0, timeScale));

    const apexActive = this.apex.ready && this.apexProfileId !== null;

    // Cabin acoustic muffling: warm muffled cockpit interior vs crisp open exterior chase camera.
    // When the Apex voice is active it applies its own per-profile cabin
    // filter, so the shared one stays wide open to avoid double filtering.
    this.cabinFilter?.frequency.setTargetAtTime(!apexActive && interiorCamera ? 1450 : 18000, t, 0.06);

    if (apexActive) {
      // Apex physical DSP replaces the oscillator combustion/turbo/hybrid
      // layers. Boost is derived with the bench formula (telemetry has none):
      // target = throttle * maxBoost * clamp((rpm-1300)/3600), spool 5.2/9.5.
      const boostTarget =
        throttle * P.maxBoostBar * Math.max(0, Math.min(1, (rpm - 1300) / 3600));
      const spool = boostTarget > this.apexBoostBar ? 5.2 : 9.5;
      this.apexBoostBar += (boostTarget - this.apexBoostBar) * Math.min(1, clampedDt * spool);
      this.turboBoost = P.maxBoostBar > 0 ? this.apexBoostBar / P.maxBoostBar : 0;
      this.apex.update(rpm, throttle, this.apexBoostBar, tel.speedKmh, true, interiorCamera, timeScale);
      this.engineOutGain?.gain.setTargetAtTime(0.0, t, 0.03);
      this.turboOscGain?.gain.setTargetAtTime(0.0, t, 0.03);
      this.turboNoiseGain?.gain.setTargetAtTime(0.0, t, 0.03);
      this.hybridGain?.gain.setTargetAtTime(0.0, t, 0.03);
    } else {
    // Layer 1 — True Firing-Order Combustion Harmonics (S55 inline-6: f0 = (rpm / 60) * 3)
    const crankHz = (rpm / 60) * pitchScale;
    for (let i = 0; i < 4; i++) {
      const f = Math.max(24, crankHz * P.orders[i]);
      this.oscs[i].frequency.setTargetAtTime(f, t, 0.025);
    }
    // Metallic S55 rasp upper harmonic rises aggressively with throttle & revs
    const raspHarmonic = P.mix[3] * (0.35 + rpmNorm * 0.55 + throttle * 0.45);
    this.oscGains[3].gain.setTargetAtTime(raspHarmonic, t, 0.025);

    // Exhaust low-pass cutoff opens smoothly from ~280 Hz at idle to ~2800 Hz at full throttle/redline
    const loadOpen = 0.34 + 0.66 * throttle;
    const lpCutoff = P.lpMin + (P.lpMax - P.lpMin) * Math.pow(rpmNorm, 0.85) * loadOpen;
    this.exhaustLowpass?.frequency.setTargetAtTime(lpCutoff, t, 0.028);
    this.engineDriveGain?.gain.setTargetAtTime(P.driveGain * (0.72 + 0.68 * throttle + 0.42 * rpmNorm), t, 0.028);
    this.engineOutGain?.gain.setTargetAtTime(0.22 + 0.24 * throttle + 0.20 * rpmNorm, t, 0.028);

    // Layer 2 — Twin-Turbo Spool (whistle osc + narrow-bandpass filtered noise rising above 2,800 RPM)
    if (P.turboWhistleGain > 0 || P.turboNoiseGain > 0) {
      const boostRpm = Math.max(0, Math.min(1, (rpm - 2800) / Math.max(1200, P.redlineRpm - 2800)));
      const targetBoost = throttle * boostRpm;
      const spoolRate = targetBoost > this.turboBoost ? 4.0 : 6.2;
      this.turboBoost += (targetBoost - this.turboBoost) * Math.min(1, clampedDt * spoolRate);

      const turboHz = (P.turboMinHz + (P.turboMaxHz - P.turboMinHz) * this.turboBoost) * pitchScale;
      this.turboOsc?.frequency.setTargetAtTime(turboHz, t, 0.03);
      this.turboOscBp?.frequency.setTargetAtTime(Math.min(6800, turboHz), t, 0.03);
      const boostScale = Math.min(1.25, P.maxBoostBar / 1.35);
      this.turboOscGain?.gain.setTargetAtTime(P.turboWhistleGain * boostScale * this.turboBoost * (0.35 + 0.65 * throttle), t, 0.03);

      this.turboNoiseFilter?.frequency.setTargetAtTime(Math.min(6800, turboHz * 1.06), t, 0.03);
      this.turboNoiseGain?.gain.setTargetAtTime(P.turboNoiseGain * boostScale * this.turboBoost * (0.30 + 0.70 * throttle), t, 0.03);
    } else {
      this.turboOscGain?.gain.setTargetAtTime(0.0, t, 0.04);
      this.turboNoiseGain?.gain.setTargetAtTime(0.0, t, 0.04);
    }

    // McLaren P1 IPAS electric/hybrid whine
    if (this.hybridOsc && this.hybridGain) {
      if (P.hybridGain > 0) {
        const speedNorm = Math.min(1, tel.speedKmh / 220);
        const hybHz = (380 + speedNorm * 2100 + rpmNorm * 650) * pitchScale;
        const hybAmp = P.hybridGain * (0.25 + 0.75 * throttle) * (0.35 + 0.65 * Math.min(1, tel.speedKmh / 18 + throttle));
        this.hybridOsc.frequency.setTargetAtTime(hybHz, t, 0.03);
        this.hybridGain.gain.setTargetAtTime(hybAmp, t, 0.04);
      } else {
        this.hybridGain.gain.setTargetAtTime(0.0, t, 0.05);
      }
    }
    } // end oscillator voice (non-Apex)

    // Track recent peak throttle (decays gently over ~0.25s) to detect crisp lift-off from >0.6 to <0.15
    if (throttle > this.peakThrottleRecent) {
      this.peakThrottleRecent = throttle;
    } else {
      this.peakThrottleRecent = Math.max(throttle, this.peakThrottleRecent - clampedDt * 2.2);
    }

    // Upshift -> pneumatic BOV flutter + crisp exhaust shift crack
    if (tel.shiftCount !== this.prevShiftCount) {
      this.prevShiftCount = tel.shiftCount;
      if (this.turboBoost > 0.22 && P.bovIntensity > 0) {
        this.triggerBovFlutter(t, P.bovIntensity * Math.min(1, 0.45 + this.turboBoost * 0.7));
      }
      if (rpm > 3400 && P.popsIntensity > 0) {
        this.triggerPop(t, (0.42 + 0.35 * P.popsIntensity), 230 + this.nextJitter() * 75);
      }
    }

    // Sharp throttle lift (>0.60 -> <0.15):
    // - Above 3,500 RPM: crisp pneumatic twin-turbo BOV flutter/whoosh
    // - Above 3,200 RPM: randomized off-throttle exhaust burbles & pops (120–450 Hz)
    const sharpLift = this.peakThrottleRecent > 0.60 && throttle < 0.15 && this.prevThrottle >= 0.15;
    if (sharpLift) {
      if (rpm > 3500 && P.bovIntensity > 0 && this.turboBoost > 0.18) {
        this.triggerBovFlutter(t, P.bovIntensity * Math.min(1, 0.45 + this.turboBoost * 0.75));
      }
      if (rpm > 3200 && P.popsIntensity > 0.15) {
        const count = P.id === 'bmw_s55' || P.id === 'bmw_s58' ? 4 + (Math.abs(this.nextJitter()) > 0.45 ? 2 : 0) : 3;
        this.popsRemaining = count;
        this.popCooldown = 0.035;
      }
      this.peakThrottleRecent = throttle;
    }
    this.prevThrottle = throttle;

    // Layer 3 — Randomized Off-Throttle Burble & Pop Transients (120–450 Hz)
    if (this.popsRemaining > 0) {
      this.popCooldown -= clampedDt;
      if (this.popCooldown <= 0) {
        const freq = 260 + this.nextJitter() * 140; // ~120–400 Hz randomized crackle
        const amp = (0.38 + this.popsRemaining * 0.08 + this.nextJitter() * 0.07) * P.popsIntensity;
        this.triggerPop(t, Math.max(0.18, amp), Math.max(120, Math.min(450, freq)));
        this.popsRemaining--;
        this.popCooldown = 0.065 + Math.abs(this.nextJitter()) * 0.085;
      }
    }

    // Rev-limiter crack near redline
    if (this.revLimiterCooldown > 0) this.revLimiterCooldown -= clampedDt;
    if (rpm > P.redlineRpm - 200 && throttle > 0.55 && this.revLimiterCooldown <= 0) {
      this.triggerPop(t, 0.48, 310 + this.nextJitter() * 80);
      this.revLimiterCooldown = 0.095;
    }

    // Surface-Aware Tire Skid (asphalt) vs Granular Gravel / Sand / Snow Roll & Spray
    const speedGate = Math.min(1, tel.speedKmh / 12);
    const slipMag = Math.max(0, tel.maxTireSlip - 0.12);
    if (this.tireGain && this.tireFilter && this.gravelGain && this.gravelFilter) {
      if (surface === 'asphalt') {
        const screech = Math.min(1, slipMag * 2.5 + (tel.absActive ? 0.28 : 0)) * speedGate;
        this.tireFilter.frequency.setTargetAtTime(1180 + Math.min(680, tel.speedKmh * 4.5 + slipMag * 220), t, 0.035);
        this.tireGain.gain.setTargetAtTime(screech * 0.17, t, 0.03);
        this.gravelGain.gain.setTargetAtTime(0.0, t, 0.05);
      } else {
        // Snow: granular low-pass rumble & spray instead of asphalt screech
        const rollNorm = Math.min(1, tel.speedKmh / 95);
        const looseDrive = Math.min(1, rollNorm * 0.45 + slipMag * 2.2) * speedGate;
        const cutHz = 360 + rollNorm * 280;
        this.gravelFilter.frequency.setTargetAtTime(cutHz, t, 0.04);
        this.gravelGain.gain.setTargetAtTime(looseDrive * 0.22, t, 0.035);
        // Subtle muted tire scrub only on extreme slip
        this.tireGain.gain.setTargetAtTime(Math.min(1, slipMag * 0.6) * speedGate * 0.03, t, 0.04);
      }
    }

    // Physics-Driven 3-Layer Crash, Metal Deformation & Glass/Trim Shatter Audio
    if (this.crashCooldown > 0) this.crashCooldown -= clampedDt;
    const newBroken = Math.max(0, tel.brokenBeams - this.prevBrokenBeams);
    this.prevBrokenBeams = tel.brokenBeams;
    if ((tel.gForce > 3.8 || newBroken >= 2) && this.crashCooldown <= 0) {
      const severity = Math.min(1, Math.max((tel.gForce - 3.2) / 22, newBroken / 9));
      this.triggerCrash(t, severity, newBroken >= 2 || severity > 0.48);
      this.crashCooldown = 0.115 + Math.abs(this.nextJitter()) * 0.045;
    }
  }

  /** Crisp pneumatic twin-turbo Blow-Off Valve flutter/whoosh ("psch-tu-tu"). */
  private triggerBovFlutter(t: number, intensity: number): void {
    if (!this.bovGain || !this.bovFilter) return;
    const jitter = 1 + this.nextJitter() * 0.08;
    const peakAmp = 0.24 * intensity;
    this.bovFilter.frequency.cancelScheduledValues(t);
    this.bovFilter.frequency.setValueAtTime(3600 * jitter, t);
    this.bovFilter.frequency.exponentialRampToValueAtTime(1400 * jitter, t + 0.24);

    this.bovGain.gain.cancelScheduledValues(t);
    this.bovGain.gain.setValueAtTime(0.0001, t);
    // 3 rapid pneumatic flutter pulses
    this.bovGain.gain.linearRampToValueAtTime(peakAmp, t + 0.014);
    this.bovGain.gain.exponentialRampToValueAtTime(peakAmp * 0.22, t + 0.068);
    this.bovGain.gain.linearRampToValueAtTime(peakAmp * 0.72, t + 0.085);
    this.bovGain.gain.exponentialRampToValueAtTime(peakAmp * 0.16, t + 0.145);
    this.bovGain.gain.linearRampToValueAtTime(peakAmp * 0.42, t + 0.162);
    this.bovGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
  }

  private triggerPop(t: number, intensity: number, freq: number): void {
    if (!this.popGain || !this.popFilter) return;
    this.popFilter.frequency.setValueAtTime(freq, t);
    this.popGain.gain.cancelScheduledValues(t);
    this.popGain.gain.setValueAtTime(0.0001, t);
    this.popGain.gain.linearRampToValueAtTime(0.50 * intensity, t + 0.004);
    this.popGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.078);
  }

  /** Layered collision sound with ±10% pitch/filter jitter: sub-bass thud + metallic crunch + glass/trim shatter. */
  private triggerCrash(t: number, severity: number, triggerShatter: boolean): void {
    if (!this.crashNoiseGain || !this.crashNoiseFilter || !this.crashSubOsc || !this.crashSubGain) return;
    const j1 = 1 + this.nextJitter() * 0.10;
    const j2 = 1 + this.nextJitter() * 0.10;
    const dur = (0.16 + severity * 0.30) * (0.95 + Math.abs(this.nextJitter()) * 0.12);

    // Layer A: Metallic panel crunch & scrape burst
    this.crashNoiseFilter.frequency.cancelScheduledValues(t);
    this.crashNoiseFilter.frequency.setValueAtTime((1050 + severity * 680) * j1, t);
    this.crashNoiseFilter.frequency.exponentialRampToValueAtTime(240 * j1, t + dur);
    this.crashNoiseGain.gain.cancelScheduledValues(t);
    this.crashNoiseGain.gain.setValueAtTime(0.0001, t);
    this.crashNoiseGain.gain.linearRampToValueAtTime(0.58 * severity, t + 0.005);
    this.crashNoiseGain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    // Layer B: Low sub-bass chassis thud (55–95 Hz -> 30 Hz)
    const subStart = Math.max(55, Math.min(95, (64 + severity * 28) * j2));
    this.crashSubOsc.frequency.cancelScheduledValues(t);
    this.crashSubOsc.frequency.setValueAtTime(subStart, t);
    this.crashSubOsc.frequency.exponentialRampToValueAtTime(30, t + dur * 0.88);
    this.crashSubGain.gain.cancelScheduledValues(t);
    this.crashSubGain.gain.setValueAtTime(0.0001, t);
    this.crashSubGain.gain.linearRampToValueAtTime(0.72 * severity, t + 0.004);
    this.crashSubGain.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.92);

    // Layer C: High-frequency glass / trim shatter burst when breakThreshold triggers
    if (triggerShatter && this.shatterFilter && this.shatterGain) {
      const sDur = 0.14 + severity * 0.22;
      this.shatterFilter.frequency.cancelScheduledValues(t);
      this.shatterFilter.frequency.setValueAtTime((4400 + severity * 1400) * j2, t);
      this.shatterFilter.frequency.exponentialRampToValueAtTime(2400 * j1, t + sDur);
      this.shatterGain.gain.cancelScheduledValues(t);
      this.shatterGain.gain.setValueAtTime(0.0001, t);
      this.shatterGain.gain.linearRampToValueAtTime(0.32 * severity, t + 0.006);
      this.shatterGain.gain.exponentialRampToValueAtTime(0.0001, t + sDur);
    }
  }

  dispose(): void {
    this.apex.dispose();
    try {
      for (const o of this.oscs) o.stop();
      this.turboOsc?.stop();
      this.hybridOsc?.stop();
      this.noiseSource?.stop();
      this.crashSubOsc?.stop();
      void this.ctx?.close();
    } catch { /* ignore */ }
    this.oscs = [];
    this.oscGains = [];
    this.ctx = null;
    this.unlocked = false;
  }
}

function buildExhaustCurve(): Float32Array<ArrayBuffer> {
  const n = 512;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    // Asymmetric harmonic waveshaping for authentic metallic S55 inline-6 rasp & warmth
    curve[i] = Math.tanh(x * 2.8 + 0.28 * x * x - 0.12 * x * x * x);
  }
  return curve;
}
