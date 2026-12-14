/**
 * ApexEngineSound
 * ---------------
 * Physical engine-sound voice ported from Hugo's "Apex Acoustic Lab" bench
 * (apex_acoustic_lab_banc_acoustique_5_supercars_m_cars.html): the per-sample
 * ApexPhysicalEngineCore DSP runs in an AudioWorklet (audio thread, no cost
 * on the render/physics thread), followed by the bench's formant EQ +
 * dynamic load lowpass + cabin filter. Only the three profiles that match a
 * car in the game are wired: P1 (McLaren P1), M4 (BMW M4 Competition 2024 /
 * S58) and F80 (S55, on the Bavaria K4 GT which uses the BMW M4 F82 model),
 * stock exhaust (exhaustIdx 0), sport mode openness. Cars without an Apex
 * profile (Bugatti Chiron...)
 * never reach this module: SoundEngine keeps its generic oscillator voice
 * for them (the DSP's fallback branch would otherwise sound like an S55).
 * If AudioWorklet is unavailable/blocked, attach() resolves false and
 * SoundEngine keeps the oscillator voice for every car (no ScriptProcessor
 * fallback, to protect FPS).
 */

export type ApexProfileId = 'SVJ' | 'P1' | 'M4' | 'F80';

interface ApexEqProfile {
  idleRpm: number;
  redlineRpm: number;
  vmax: number;
  lpIdle: number;
  lpMax: number;
  lowFreq: number;
  lowGain: number;
  f1Freq: number;
  f1Gain: number;
  f2Freq: number;
  f2Gain: number;
  f3Freq: number;
  f3Gain: number;
  notchGain: number;
  cabinLpFreq: number;
  cabinBodyFreq: number;
  cabinBodyGain: number;
}

/** Stock-exhaust (index 0) formant EQ + cabin data from the Apex bench. */
const APEX_EQ: Record<ApexProfileId, ApexEqProfile> = {
  // Lamborghini Aventador SVJ — Apex bench exhaust index 0 (Gintani F1).
  SVJ: {
    idleRpm: 1050, redlineRpm: 8500, vmax: 354,
    lpIdle: 1450, lpMax: 4400, lowFreq: 125, lowGain: 5.5,
    f1Freq: 340, f1Gain: 4.8, f2Freq: 840, f2Gain: 7.4,
    f3Freq: 1720, f3Gain: 6.8, notchGain: -4.5,
    cabinLpFreq: 1550, cabinBodyFreq: 150, cabinBodyGain: 4.2,
  },
  P1: {
    idleRpm: 950, redlineRpm: 8300, vmax: 350,
    lpIdle: 920, lpMax: 2950, lowFreq: 112, lowGain: 7.6,
    f1Freq: 245, f1Gain: 6.2, f2Freq: 620, f2Gain: 5.8,
    f3Freq: 1480, f3Gain: 3.6, notchGain: -6.2,
    cabinLpFreq: 1480, cabinBodyFreq: 140, cabinBodyGain: 4.4,
  },
  M4: {
    idleRpm: 820, redlineRpm: 7200, vmax: 294,
    lpIdle: 680, lpMax: 1850, lowFreq: 95, lowGain: 10.5,
    f1Freq: 175, f1Gain: 6.8, f2Freq: 420, f2Gain: 3.2,
    f3Freq: 960, f3Gain: 1.0, notchGain: -8.5,
    cabinLpFreq: 980, cabinBodyFreq: 120, cabinBodyGain: 5.8,
  },
  F80: {
    idleRpm: 850, redlineRpm: 7400, vmax: 285,
    lpIdle: 780, lpMax: 2250, lowFreq: 105, lowGain: 8.6,
    f1Freq: 215, f1Gain: 6.4, f2Freq: 580, f2Gain: 5.4,
    f3Freq: 1260, f3Gain: 3.2, notchGain: -6.8,
    cabinLpFreq: 1180, cabinBodyFreq: 128, cabinBodyGain: 5.2,
  },
};

const APEX_DSP_CODE = `
        class ApexPhysicalEngineCore {
          constructor(sr) {
            this.sr = sr || 48000;
            this.dt = 1 / this.sr;
            this.rpm = 1050;
            this.targetRpm = 1050;
            this.load = 0;
            this.targetLoad = 0;
            this.boost = 0;
            this.targetBoost = 0;
            this.running = 0;
            this.cranking = 0;
            this.ignCut = 0;
            this.persp = 0; // 0=EXT, 1=WIN, 2=INT
            this.speedNorm = 0;

            // Continuous 4-stroke cycle phase (0..2*PI = 720 crank degrees)
            // Integer k multiplies cyclePhase so order = k / 2, guaranteeing 0 phase clicks!
            this.cyclePhase = 0;
            this.driftPhase1 = 0;
            this.driftPhase2 = 0;
            this.crankPhase = 0;

            // Per-firing smooth combustion pressure variance (eliminates synthetic organ tone!)
            this.lastFireIdxA = -1;
            this.lastFireIdxB = -1;
            this.fireVarA = 1.0;
            this.fireVarB = 1.0;
            this.fireVarATarget = 1.0;
            this.fireVarBTarget = 1.0;

            // Zero-feedback primary header delay buffer (512 samples ~ 10.6ms @ 48kHz)
            // Models true physical pipe-length difference between Bank A & Bank B with ZERO ringing
            this.MASK = 511;
            this.ptr = 0;
            this.hdrA = new Float32Array(512);
            this.hdrB = new Float32Array(512);

            // Clean aerodynamic exhaust gas rush & firing-synchronous tear filter states (post-saturation)
            this.airLp1 = 0; this.airLp2 = 0; this.airHp = 0;
            this.tearLp1 = 0; this.tearLp2 = 0; this.tearHp = 0;
            this.intakeLp = 0;

            // Supercharger (ZL1), Twin-Turbo Turbine (P1/M4/F80) & IPAS (P1) phase accumulators
            this.scP1 = 0; this.scP2 = 0;
            this.scLp = 0;
            this.turboP1 = 0; this.turboP2 = 0;
            this.ipasPhase = 0;

            // Discrete backfire shockwave state (triggered cleanly on lift-off / shift)
            this.popEnv = 0;
            this.popPhase = 0;
            this.popFreq = 120;
            this.popStrength = 0;
            this.popLp = 0;

            this.orders = [];
            this.cfg = null;
            this.setCar('SVJ', 0);
          }

          setCar(carId, exhaustIdx) {
            this.carId = carId;
            this.exhaustIdx = exhaustIdx || 0;
            this.hdrA.fill(0);
            this.hdrB.fill(0);
            this.popEnv = 0;

            // Order table format: [k (= 2 * engineOrder), baseAmp, loadAmp, rpmAmp, bankBPhaseRad, coastKeep]
            if (carId === 'SVJ') {
              // Lamborghini Aventador SVJ 6.5L 60° V12 L539
              // Raw muscular 6.5L V12 bark at low/mid RPM -> soaring vocal F1 scream at 5500-8700 RPM
              const gintani = exhaustIdx === 0;
              const capristo = exhaustIdx === 2;
              this.orders = [
                [2,  0.14, 0.08, -0.06, 0.45, 0.70],
                [3,  0.22, 0.12, -0.08, 0.35, 0.72],
                [6,  0.56, 0.34,  0.06, 0.14, 0.74],
                [9,  0.16, 0.18,  0.08, 0.85, 0.48],
                [12, 0.68, 0.64,  0.26, 0.09, 0.68],
                [18, 0.14, 0.28,  0.18, 0.52, 0.34],
                [24, 0.16, gintani ? 0.76 : (capristo ? 0.64 : 0.48), gintani ? 0.56 : 0.36, 0.15, 0.24],
                [30, 0.04, gintani ? 0.22 : 0.14, 0.16, 0.60, 0.14],
                [36, 0.04, gintani ? 0.40 : (capristo ? 0.30 : 0.20), gintani ? 0.34 : 0.20, 0.18, 0.10],
                [48, 0.01, gintani ? 0.15 : 0.08, 0.12, 0.24, 0.06]
              ];
              this.cfg = {
                hdrA: gintani ? 0.78 : 1.08,
                hdrB: gintani ? 1.12 : 1.52,
                xCouple: gintani ? 0.52 : 0.38,
                drive: gintani ? 1.52 : (capristo ? 1.64 : 1.38),
                asym: 0.15,
                airGain: 0.075,
                bankFireK: 6,
                bankPhaseOff: Math.PI / 6,
                pulseGain: gintani ? 0.58 : 0.48,
                pulseSharp: 2.6,
                fireVarAmt: 0.11,
                tearGain: gintani ? 0.24 : 0.18,
                tearAlpha: 0.28,
                intakeOrderK: 12,
                intakeGain: 0.28,
                idleRpm: 1050, redlineRpm: 8500, outGain: 0.58,
                scGain: 0, turboWhistleGain: 0, ipasGain: 0, lopeAmt: 0.0085
              };
            } else if (carId === 'M4') {
              // BMW M4 Competition G82 — S58 3.0L Inline-6 Bi-Turbo (Deep Baritone)
              const eqLen = exhaustIdx >= 1;
              this.orders = [
                [2,  0.34, 0.18, -0.08, 0.38, 0.78],
                [3,  0.86, 0.44, -0.06, 0.22, 0.80],
                [4,  0.18, 0.14,  0.02, 0.75, 0.62],
                [6,  0.82, 0.56,  0.18, eqLen ? 0.08 : 0.38, 0.74],
                [9,  0.16, 0.24,  0.12, 0.55, 0.44],
                [12, 0.14, eqLen ? 0.44 : 0.32, 0.22, 0.18, 0.30],
                [18, 0.03, eqLen ? 0.18 : 0.10, 0.12, 0.32, 0.16]
              ];
              this.cfg = {
                hdrA: 1.20,
                hdrB: eqLen ? 1.32 : 2.65,
                xCouple: eqLen ? 0.42 : 0.28,
                drive: 1.24,
                asym: 0.08,
                airGain: 0.06,
                bankFireK: 3, bankPhaseOff: 0.38, pulseGain: 0.22, pulseSharp: 1.8, fireVarAmt: 0.06, tearGain: 0.08, tearAlpha: 0.16,
                intakeOrderK: 6,
                intakeGain: 0.14,
                idleRpm: 820, redlineRpm: 7200, outGain: 0.64,
                scGain: 0, turboWhistleGain: 0.04, ipasGain: 0, lopeAmt: 0.004
              };
            } else if (carId === 'ZL1') {
              // Chevrolet Camaro ZL1 — LT4 6.2L Cross-Plane V8 Supercharged
              const corsa = exhaustIdx === 1;
              const longTube = exhaustIdx === 2;
              this.orders = [
                [2,  0.46, 0.26, -0.10, 1.57, 0.82],
                [3,  0.58, 0.34, -0.12, 2.35, 0.80],
                [4,  0.82, 0.54,  0.04, 0.78, 0.78],
                [5,  0.34, 0.28, -0.04, 1.92, 0.64],
                [6,  0.24, 0.24,  0.06, 0.90, 0.54],
                [7,  0.26, 0.26,  0.04, 2.15, 0.52],
                [8,  0.76, 0.66,  0.20, 0.22, 0.70],
                [12, 0.16, corsa || longTube ? 0.42 : 0.28, 0.18, 0.42, 0.30],
                [16, 0.06, corsa || longTube ? 0.26 : 0.14, 0.14, 0.28, 0.18]
              ];
              this.cfg = {
                hdrA: 1.45,
                hdrB: 2.15,
                xCouple: longTube ? 0.18 : 0.28,
                drive: longTube ? 1.52 : (corsa ? 1.46 : 1.36),
                asym: 0.12,
                airGain: 0.07,
                bankFireK: 4, bankPhaseOff: 1.15, pulseGain: 0.30, pulseSharp: 2.0, fireVarAmt: 0.09, tearGain: 0.10, tearAlpha: 0.18,
                intakeOrderK: 8,
                intakeGain: 0.16,
                idleRpm: 680, redlineRpm: 6500, outGain: 0.58,
                scGain: 0.24, turboWhistleGain: 0, ipasGain: 0, lopeAmt: 0.015
              };
            } else if (carId === 'P1') {
              // McLaren P1 — M838TQ 3.8L Flat-Plane 180° V8 Twin-Turbo + Roof Snorkel + IPAS
              const track = exhaustIdx >= 1;
              this.orders = [
                [2,  0.34, 0.18, -0.06, 0.32, 0.72],
                [3,  0.18, 0.12, -0.04, 1.10, 0.58],
                [4,  0.76, 0.54,  0.08, 0.18, 0.74],
                [6,  0.24, 0.26,  0.10, 0.62, 0.48],
                [8,  0.78, 0.68,  0.26, 0.12, 0.66],
                [10, 0.12, 0.22,  0.14, 0.74, 0.30],
                [12, 0.20, 0.38,  0.22, 0.38, 0.32],
                [16, 0.16, track ? 0.58 : 0.44, 0.34, 0.20, 0.22],
                [24, 0.04, track ? 0.28 : 0.16, 0.20, 0.28, 0.12]
              ];
              this.cfg = {
                hdrA: 0.96,
                hdrB: 1.38,
                xCouple: 0.34,
                drive: track ? 1.58 : 1.46,
                asym: 0.16,
                airGain: 0.11,
                bankFireK: 4,
                bankPhaseOff: Math.PI / 4,
                pulseGain: track ? 0.56 : 0.48,
                pulseSharp: 2.3,
                fireVarAmt: 0.12,
                tearGain: track ? 0.28 : 0.22,
                tearAlpha: 0.24,
                intakeOrderK: 8,
                intakeGain: 0.26,
                idleRpm: 950, redlineRpm: 8300, outGain: 0.58,
                scGain: 0, turboWhistleGain: 0.15, ipasGain: 0.045, lopeAmt: 0.009
              };
            } else {
              // BMW M4 F82 / M3 F80 — S55 3.0L Inline-6 Bi-Turbo (Raspy Metallic Character)
              const eqLen = exhaustIdx >= 1;
              this.orders = [
                [2,  0.26, 0.16, -0.06, 0.52, 0.72],
                [3,  0.74, 0.42, -0.04, eqLen ? 0.16 : 0.62, 0.76],
                [4,  0.20, 0.18,  0.04, 0.88, 0.56],
                [6,  0.80, 0.60,  0.22, eqLen ? 0.10 : 0.58, 0.72],
                [9,  0.18, 0.28,  0.16, 0.68, 0.40],
                [12, 0.18, eqLen ? 0.52 : 0.42, 0.28, 0.24, 0.26],
                [18, 0.05, eqLen ? 0.24 : 0.16, 0.16, 0.38, 0.14]
              ];
              this.cfg = {
                hdrA: 1.08,
                hdrB: eqLen ? 1.18 : 3.15,
                xCouple: eqLen ? 0.44 : 0.24,
                drive: 1.34,
                asym: 0.10,
                airGain: 0.065,
                bankFireK: 3, bankPhaseOff: 0.62, pulseGain: 0.26, pulseSharp: 2.0, fireVarAmt: 0.07, tearGain: 0.10, tearAlpha: 0.20,
                intakeOrderK: 6,
                intakeGain: 0.16,
                idleRpm: 850, redlineRpm: 7400, outGain: 0.62,
                scGain: 0, turboWhistleGain: 0.045, ipasGain: 0, lopeAmt: 0.005
              };
            }
          }

          triggerPop(strength, baseFreq) {
            this.popEnv = 1.0;
            this.popStrength = strength || 0.75;
            this.popFreq = baseFreq || 115;
            this.popPhase = 0;
          }

          render(outL, outR) {
            const len = outL.length;
            const cfg = this.cfg;
            const orders = this.orders;
            const nOrd = orders.length;
            const TWO_PI = 6.283185307179586;
            const dt = this.dt;

            const dSampA = Math.max(2, Math.min(480, Math.round((cfg.hdrA / 1000) * this.sr)));
            const dSampB = Math.max(2, Math.min(480, Math.round((cfg.hdrB / 1000) * this.sr)));
            const perspIntake = this.persp === 2 ? 1.55 : (this.persp === 1 ? 1.2 : 1.0);
            const perspSc = this.persp === 2 ? 2.15 : (this.persp === 1 ? 1.45 : 1.0);

            for (let i = 0; i < len; i++) {
              // Smooth audio-rate parameter interpolation
              this.rpm += (this.targetRpm - this.rpm) * 0.0045;
              this.load += (this.targetLoad - this.load) * 0.004;
              this.boost += (this.targetBoost - this.boost) * 0.003;

              if (this.running < 0.001 && this.cranking < 0.001 && this.popEnv < 0.001) {
                outL[i] = 0;
                outR[i] = 0;
                continue;
              }

              const rpmNorm = Math.max(0, Math.min(1, (this.rpm - cfg.idleRpm) / Math.max(1000, cfg.redlineRpm - cfg.idleRpm)));
              const rawLoad = Math.max(0, Math.min(1, this.load));
              const load = this.ignCut > 0.5 ? 0.02 : rawLoad;

              // Subtle organic idle cam-lope speed modulation
              this.driftPhase1 += 17.5 * dt;
              this.driftPhase2 += 29.3 * dt;
              if (this.driftPhase1 > TWO_PI) this.driftPhase1 -= TWO_PI;
              if (this.driftPhase2 > TWO_PI) this.driftPhase2 -= TWO_PI;
              const lopeFactor = (1 - rpmNorm * 0.85) * (1 - load * 0.6);
              const lopeMod = 1 + cfg.lopeAmt * lopeFactor * (Math.sin(this.driftPhase1) * 0.65 + Math.sin(this.driftPhase2) * 0.35);

              // Advance 4-stroke cycle phase (f_cycle = RPM / 120)
              const cycleHz = (this.rpm / 120) * lopeMod;
              this.cyclePhase += cycleHz * TWO_PI * dt;
              if (this.cyclePhase >= TWO_PI) this.cyclePhase -= TWO_PI;

              // Per-firing smooth combustion pressure variance (breaks static robotic symmetry!)
              const firePosA = (this.cyclePhase * cfg.bankFireK) / TWO_PI;
              const firePosB = ((this.cyclePhase * cfg.bankFireK) + cfg.bankPhaseOff) / TWO_PI;
              const idxA = Math.floor(firePosA);
              const idxB = Math.floor(firePosB);
              if (idxA !== this.lastFireIdxA) {
                this.lastFireIdxA = idxA;
                this.fireVarATarget = 1 + (Math.random() * 2 - 1) * cfg.fireVarAmt * (1.25 - rpmNorm * 0.45);
              }
              if (idxB !== this.lastFireIdxB) {
                this.lastFireIdxB = idxB;
                this.fireVarBTarget = 1 + (Math.random() * 2 - 1) * cfg.fireVarAmt * (1.25 - rpmNorm * 0.45);
              }
              this.fireVarA += (this.fireVarATarget - this.fireVarA) * 0.08;
              this.fireVarB += (this.fireVarBTarget - this.fireVarB) * 0.08;

              // Band-limited dual-bank harmonic order synthesis
              let bankA = 0;
              let bankB = 0;
              const coastMix = 1 - load;
              const slowDetune = 0.018 * Math.sin(this.driftPhase1 * 0.5);

              for (let j = 0; j < nOrd; j++) {
                const ord = orders[j];
                const k = ord[0];
                const freqHz = cycleHz * k;
                if (freqHz > 6800) continue; // Strict anti-aliasing ceiling
                const amp = Math.max(0, (ord[1] + ord[2] * load + ord[3] * rpmNorm) * (load + coastMix * ord[5]));
                if (amp > 0.001) {
                  const phA = this.cyclePhase * k;
                  const phB = phA + ord[4] + slowDetune * (j & 1 ? 1 : -1);
                  bankA += Math.sin(phA) * amp;
                  bankB += Math.sin(phB) * amp;
                }
              }

              // Smooth Band-Limited Raised-Cosine Exhaust Valve Pressure Pulses (Zero aliasing, real physical bark!)
              const cA = 0.5 + 0.5 * Math.cos(this.cyclePhase * cfg.bankFireK);
              const cB = 0.5 + 0.5 * Math.cos(this.cyclePhase * cfg.bankFireK + cfg.bankPhaseOff);
              const pulseEnvA = cA * cA * (0.4 + 0.6 * cA);
              const pulseEnvB = cB * cB * (0.4 + 0.6 * cB);
              const pGain = cfg.pulseGain * (0.35 + load * 0.65) * (1.1 - rpmNorm * 0.25);
              bankA = (bankA + (pulseEnvA - 0.32) * pGain) * this.fireVarA;
              bankB = (bankB + (pulseEnvB - 0.32) * pGain) * this.fireVarB;

              // Subtle mechanical compression pressure modulation during cranking
              if (this.cranking > 0.5) {
                this.crankPhase += 38 * dt;
                if (this.crankPhase > TWO_PI) this.crankPhase -= TWO_PI;
                const cPulse = 0.35 + 0.65 * Math.max(0, Math.sin(this.crankPhase));
                bankA *= cPulse * 0.65;
                bankB *= cPulse * 0.65;
              }

              // Zero-feedback physical primary header delay + X-Pipe coupling
              this.hdrA[this.ptr] = bankA;
              this.hdrB[this.ptr] = bankB;
              const delA = this.hdrA[(this.ptr - dSampA) & this.MASK];
              const delB = this.hdrB[(this.ptr - dSampB) & this.MASK];
              this.ptr = (this.ptr + 1) & this.MASK;

              const xc = cfg.xCouple;
              const pipeL = delA * (1 - xc * 0.5) + delB * (xc * 0.5);
              const pipeR = delB * (1 - xc * 0.5) + delA * (xc * 0.5);

              // Warm asymmetric exhaust manifold saturation (no harsh clipping!)
              const drv = cfg.drive * (0.72 + load * 0.45 + rpmNorm * 0.16);
              let sigL = Math.tanh((pipeL + cfg.asym * pipeL * pipeL) * drv);
              let sigR = Math.tanh((pipeR + cfg.asym * pipeR * pipeR) * drv);

              // Intake plenum / 12-ITB induction resonance (stronger on throttle & interior)
              const intWave = Math.sin(this.cyclePhase * cfg.intakeOrderK) * 0.6 + Math.sin(this.cyclePhase * cfg.intakeOrderK * 0.5) * 0.4;
              const intOut = intWave * cfg.intakeGain * (0.18 + load * 0.82) * (0.35 + rpmNorm * 0.65) * perspIntake;
              sigL += intOut;
              sigR += intOut;

              // Clean, smooth aerodynamic exhaust gas rush (post-saturation -> ZERO fuzz/crumble!)
              const w = Math.random() * 2 - 1;
              this.airLp1 += 0.14 * (w - this.airLp1);
              this.airLp2 += 0.14 * (this.airLp1 - this.airLp2);
              this.airHp += 0.015 * (this.airLp2 - this.airHp);
              const cleanAir = (this.airLp2 - this.airHp) * cfg.airGain * (0.15 + load * 0.85) * (0.25 + rpmNorm * 0.95);
              sigL += cleanAir;
              sigR += cleanAir;

              // Firing-Synchronous Exhaust Gas Tear (raw SVJ titanium rip & P1 twin-turbo snarl, ZERO crumble!)
              if (cfg.tearGain > 0) {
                const ta = cfg.tearAlpha * (0.65 + rpmNorm * 0.55);
                this.tearLp1 += ta * (w - this.tearLp1);
                this.tearLp2 += ta * (this.tearLp1 - this.tearLp2);
                this.tearHp += 0.032 * (this.tearLp2 - this.tearHp);
                const bandTear = this.tearLp2 - this.tearHp;
                const tearAmt = cfg.tearGain * (0.22 + load * 0.78) * (0.35 + rpmNorm * 0.85);
                sigL += bandTear * (0.25 + 0.75 * pulseEnvA) * tearAmt;
                sigR += bandTear * (0.25 + 0.75 * pulseEnvB) * tearAmt;
              }

              // Discrete Backfire Sub-Bass Shockwave & Exhaust Pressure Puff
              if (this.popEnv > 0.001) {
                this.popEnv *= 0.9985;
                const pHz = this.popFreq * (0.35 + 0.65 * this.popEnv);
                this.popPhase += TWO_PI * pHz * dt;
                const thump = Math.sin(this.popPhase) * this.popEnv * this.popEnv;
                this.popLp += 0.26 * (w * this.popEnv - this.popLp);
                const popOut = (thump * 0.75 + this.popLp * 0.55) * this.popStrength;
                sigL += popOut;
                sigR += popOut;
              }

              // Camaro ZL1: Multi-Rotor Eaton TVS 1.7L Supercharger Whine with Bypass Valve
              if (cfg.scGain > 0) {
                const scHz = Math.min(4600, (this.rpm / 60) * 9.4); // 4-lobe rotor @ 2.35x crank ratio
                this.scP1 += TWO_PI * scHz * dt;
                if (this.scP1 >= TWO_PI) this.scP1 -= TWO_PI;
                this.scP2 += TWO_PI * (scHz * 1.004) * dt;
                if (this.scP2 >= TWO_PI) this.scP2 -= TWO_PI;
                const scTone = Math.sin(this.scP1) * 0.55 + Math.sin(this.scP2) * 0.30 + Math.sin(this.scP1 * 2) * 0.15;
                this.scLp += 0.32 * (scTone - this.scLp);
                const bypassClosed = Math.max(0, Math.min(1, (rawLoad - 0.12) / 0.55));
                const boostNorm = Math.min(1, this.boost / 0.85);
                const scAmp = (0.015 + (0.52 * bypassClosed + 0.48 * boostNorm) * (0.28 + rpmNorm * 0.72)) * cfg.scGain * perspSc;
                const scOut = this.scLp * scAmp;
                sigL += scOut;
                sigR += scOut;
              }

              // Swept Twin-Turbo Jet-Turbine Whistle (Iconic on McLaren P1 roof snorkel & subtle on M4/F80)
              if (cfg.turboWhistleGain > 0 && this.boost > 0.05) {
                const bNorm = Math.min(1, this.boost / 1.45);
                const tHz = 1050 + bNorm * 2450 + rpmNorm * 420;
                this.turboP1 += TWO_PI * tHz * dt;
                if (this.turboP1 >= TWO_PI) this.turboP1 -= TWO_PI;
                this.turboP2 += TWO_PI * (tHz * 1.008) * dt;
                if (this.turboP2 >= TWO_PI) this.turboP2 -= TWO_PI;
                const tTone = Math.sin(this.turboP1) * 0.58 + Math.sin(this.turboP2) * 0.42;
                const tAmp = bNorm * bNorm * (0.35 + rawLoad * 0.65) * cfg.turboWhistleGain * perspIntake;
                sigL += tTone * tAmp;
                sigR += tTone * tAmp;
              }

              // McLaren P1: IPAS Hybrid Electric Torque-Fill Hum
              if (cfg.ipasGain > 0) {
                const ipHz = 360 + rpmNorm * 1350;
                this.ipasPhase += TWO_PI * ipHz * dt;
                if (this.ipasPhase >= TWO_PI) this.ipasPhase -= TWO_PI;
                const ipOut = Math.sin(this.ipasPhase) * cfg.ipasGain * (0.2 + rawLoad * 0.8) * perspIntake;
                sigL += ipOut;
                sigR += ipOut;
              }

              const envGain = (this.running > 0.5 ? 1 : (this.cranking > 0.5 ? 0.55 : 0)) * (this.ignCut > 0.5 ? 0.24 : 1.0) * cfg.outGain;
              outL[i] = Math.tanh(sigL * envGain);
              outR[i] = Math.tanh(sigR * envGain);
            }
          }
        }
`;

const APEX_WORKLET_CODE = `
${APEX_DSP_CODE}
class ApexWorkletProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.core = new ApexPhysicalEngineCore(sampleRate);
    this.port.onmessage = (e) => {
      const d = e.data;
      if (!d) return;
      if (d.type === 'car') this.core.setCar(d.carId, d.exhaustIdx);
      else if (d.type === 'state') {
        this.core.targetRpm = d.rpm;
        this.core.targetLoad = d.load;
        this.core.targetBoost = d.boost;
        this.core.running = d.running ? 1 : 0;
        this.core.cranking = d.cranking ? 1 : 0;
        this.core.ignCut = d.ignCut ? 1 : 0;
        this.core.persp = d.persp;
        this.core.speedNorm = d.speedNorm;
      } else if (d.type === 'pop') {
        this.core.triggerPop(d.strength, d.freq);
      }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0];
    if (out && out.length >= 2) this.core.render(out[0], out[1]);
    return true;
  }
}
registerProcessor('apex-physical-engine', ApexWorkletProcessor);
`;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export class ApexEngineSound {
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | null = null;
  private outGain: GainNode | null = null;
  private lowShelf: BiquadFilterNode | null = null;
  private f1: BiquadFilterNode | null = null;
  private f2: BiquadFilterNode | null = null;
  private f3: BiquadFilterNode | null = null;
  private harshNotch: BiquadFilterNode | null = null;
  private loadLp: BiquadFilterNode | null = null;
  private cabinLp: BiquadFilterNode | null = null;
  private cabinBody: BiquadFilterNode | null = null;
  private profileId: ApexProfileId | null = null;
  private attaching: Promise<boolean> | null = null;
  // Pre-allocated state message, mutated in place (postMessage still clones,
  // so sends are throttled to ~30 Hz / meaningful deltas in update()).
  private readonly stateMsg = {
    type: 'state', rpm: 850, load: 0, boost: 0,
    running: false, cranking: false, ignCut: false, persp: 0, speedNorm: 0,
  };
  private lastSentAt = 0;
  private lastSentRpm = -1;
  private lastSentLoad = -1;
  private lastSentRunning = false;
  private lastSentPersp = -1;

  get ready(): boolean {
    return this.node !== null;
  }

  get activeProfile(): ApexProfileId | null {
    return this.profileId;
  }

  /** Creates EQ chain + worklet in the existing context. False = keep oscillator voice. */
  attach(ctx: AudioContext, destination: AudioNode): Promise<boolean> {
    if (this.node) return Promise.resolve(true);
    if (this.attaching) return this.attaching;
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      return Promise.resolve(false);
    }
    this.ctx = ctx;
    this.attaching = (async () => {
      try {
        const mk = (type: BiquadFilterType, freq: number, q: number, gain = 0) => {
          const f = ctx.createBiquadFilter();
          f.type = type;
          f.frequency.value = freq;
          f.Q.value = q;
          f.gain.value = gain;
          return f;
        };
        this.lowShelf = mk('lowshelf', 120, 0.7, 6.0);
        this.f1 = mk('peaking', 320, 1.2, 4.5);
        this.f2 = mk('peaking', 840, 1.5, 6.5);
        this.f3 = mk('peaking', 1720, 1.8, 5.5);
        this.harshNotch = mk('peaking', 3100, 1.3, -5.5);
        this.loadLp = mk('lowpass', 2600, 0.7);
        this.cabinLp = mk('lowpass', 16000, 0.65);
        this.cabinBody = mk('peaking', 135, 1.1, 0);
        const safetyLp = mk('lowpass', 5200, 0.5);
        this.outGain = ctx.createGain();
        this.outGain.gain.value = 0;
        this.lowShelf.connect(this.f1).connect(this.f2).connect(this.f3)
          .connect(this.harshNotch).connect(this.loadLp).connect(this.cabinLp)
          .connect(this.cabinBody).connect(safetyLp).connect(this.outGain)
          .connect(destination);

        const blob = new Blob([APEX_WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
          await ctx.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        this.node = new AudioWorkletNode(ctx, 'apex-physical-engine', {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [2],
        });
        this.node.connect(this.lowShelf);
        if (this.profileId) {
          this.node.port.postMessage({ type: 'car', carId: this.profileId, exhaustIdx: 0 });
        }
        return true;
      } catch (err) {
        console.warn('[FlexWeb Audio] Apex worklet unavailable, keeping oscillator voice:', err);
        this.node = null;
        return false;
      } finally {
        this.attaching = null;
      }
    })();
    return this.attaching;
  }

  /** null = generic fallback car: Apex voice muted, nothing sent to the DSP. */
  setProfile(id: ApexProfileId | null): void {
    this.profileId = id;
    if (this.node && id) {
      this.node.port.postMessage({ type: 'car', carId: id, exhaustIdx: 0 });
    }
    if (!id && this.ctx && this.outGain) {
      this.outGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
    }
    this.lastSentAt = 0;
  }

  /**
   * Per-frame update from live telemetry. Scalars only, no allocations;
   * worklet state sends throttled (DSP smooths at sample rate).
   */
  update(
    rpm: number,
    throttle: number,
    boostBar: number,
    speedKmh: number,
    running: boolean,
    interior: boolean,
    timeScale: number,
  ): void {
    if (!this.ctx || !this.node || !this.profileId) return;
    const prof = APEX_EQ[this.profileId];
    const now = this.ctx.currentTime;
    const pitchScale = clamp(timeScale, 0.35, 1);
    const effRpm = Math.max(prof.idleRpm * 0.4, rpm * pitchScale);
    const persp = interior ? 2 : 0;

    const due = now - this.lastSentAt >= 1 / 30;
    const changed =
      Math.abs(effRpm - this.lastSentRpm) > 5 ||
      Math.abs(throttle - this.lastSentLoad) > 0.01 ||
      running !== this.lastSentRunning ||
      persp !== this.lastSentPersp;
    if (due || changed) {
      const m = this.stateMsg;
      m.rpm = effRpm;
      m.load = throttle;
      m.boost = boostBar;
      m.running = running;
      m.persp = persp;
      m.speedNorm = clamp(speedKmh / prof.vmax, 0, 1);
      this.node.port.postMessage(m);
      this.lastSentAt = now;
      this.lastSentRpm = effRpm;
      this.lastSentLoad = throttle;
      this.lastSentRunning = running;
      this.lastSentPersp = persp;
    }

    // Output gain: ramped (DSP envGain is binary) and calibrated against the
    // oscillator voice level in the shared engine bus.
    this.outGain?.gain.setTargetAtTime(running ? 0.55 : 0, now, 0.035);

    // Formant EQ + dynamic load lowpass (Apex bench formulas, sport openness).
    const rpmNorm = clamp((rpm - prof.idleRpm) / (prof.redlineRpm - prof.idleRpm), 0, 1);
    const set = (p: AudioParam | undefined, v: number, tc: number, min: number, max: number) => {
      p?.setTargetAtTime(clamp(v, min, max), now, tc);
    };
    set(this.lowShelf?.frequency, prof.lowFreq, 0.05, 50, 300);
    set(this.lowShelf?.gain, prof.lowGain + (1 - rpmNorm) * 1.5, 0.05, -6, 16);
    set(this.f1?.frequency, prof.f1Freq, 0.05, 100, 900);
    set(this.f1?.gain, prof.f1Gain + throttle * 1.5, 0.05, -6, 14);
    set(this.f2?.frequency, prof.f2Freq + rpmNorm * 140, 0.05, 250, 2000);
    set(this.f2?.gain, prof.f2Gain + throttle * 2.0, 0.05, -6, 14);
    set(this.f3?.frequency, prof.f3Freq + rpmNorm * 220, 0.05, 600, 3200);
    set(this.f3?.gain, prof.f3Gain + rpmNorm * throttle * 2.2, 0.05, -6, 14);
    set(this.harshNotch?.gain, prof.notchGain, 0.05, -14, 0);
    const lpTarget =
      (prof.lpIdle + (prof.lpMax - prof.lpIdle) * (0.28 * rpmNorm + 0.72 * throttle)) * 1.15;
    set(this.loadLp?.frequency, lpTarget, 0.03, 450, 6200);
    set(this.cabinLp?.frequency, interior ? prof.cabinLpFreq : 16000, 0.04, 500, 18000);
    set(this.cabinBody?.frequency, prof.cabinBodyFreq, 0.04, 60, 300);
    set(this.cabinBody?.gain, interior ? prof.cabinBodyGain : 0, 0.04, 0, 10);
  }

  dispose(): void {
    try { this.node?.disconnect(); } catch { /* ignore */ }
    try { this.outGain?.disconnect(); } catch { /* ignore */ }
    this.node = null;
    this.outGain = null;
    this.ctx = null;
  }
}
