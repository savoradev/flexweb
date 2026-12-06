import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Material,
  Mesh,
  MeshStandardMaterial,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createSupercarProfile } from './CarProfile';
import {
  buildProceduralCar,
  buildWheelVisual,
  CarMaterials,
  createCarMaterials,
  createWheelGeometries,
  WheelGeometrySet,
} from './ProceduralCar';
import { isSharedProceduralTexture } from './ProceduralTextures';
import { MAX_AI_RACERS, RaceProgressEntry, RacingTrack, SplineProjection } from './RacingTrack';
import type { SoftBodyVehicle } from './SoftBodyVehicle';

export interface AiRacerPreset {
  id: string;
  name: string;
  paintHex: number;
  skill: number;
  lineBias: number;
}

export const AI_RACER_PRESETS: readonly AiRacerPreset[] = [
  { id: 'ai-solarix-x1', name: 'Solarix X1', paintHex: 0xff6b00, skill: 1.00, lineBias: -0.2 },
  { id: 'ai-apex-gtr', name: 'Apex GT-R', paintHex: 0x0ea5e9, skill: 0.96, lineBias: 0.35 },
  { id: 'ai-vortex-rs', name: 'Vortex RS', paintHex: 0x10b981, skill: 0.93, lineBias: -0.4 },
  { id: 'ai-solaris-v8', name: 'Solaris V8', paintHex: 0xef4444, skill: 0.90, lineBias: 0.25 },
];

export interface AiRacerState extends RaceProgressEntry {
  index: number;
  preset: AiRacerPreset;
  active: boolean;
  root: Group;
  wheelKnuckles: Group[];
  wheelSpinners: Group[];
  paintMat: MeshStandardMaterial;
  taillightMat: MeshStandardMaterial;
  x: number;
  y: number;
  z: number;
  prevX: number;
  prevY: number;
  prevZ: number;
  vx: number;
  vz: number;
  yaw: number;
  prevYaw: number;
  yawRate: number;
  speed: number;
  steerAngle: number;
  prevSteerAngle: number;
  wheelSpin: number;
  prevWheelSpin: number;
  pitch: number;
  prevPitch: number;
  roll: number;
  prevRoll: number;
  throttle: number;
  brake: number;
  splineIdx: number;
  prevSNorm: number;
  lap: number;
  nextCheckpoint: number;
  totalProgress: number;
  overtakeOffset: number;
  overtakeTimer: number;
}

interface SharedAiSupercarAssets {
  bodyParts: { geo: BufferGeometry; kind: 'paint' | 'trim' | 'glass' | 'chrome' | 'headlight' | 'taillight' }[];
  mats: CarMaterials;
  wheelGeo: WheelGeometrySet;
  frontAxleZ: number;
  rearAxleZ: number;
  trackHalf: number;
  wheelRadius: number;
}

export class AiRacerManager {
  readonly group = new Group();
  private readonly shared: SharedAiSupercarAssets;
  private readonly racers: AiRacerState[] = [];
  private readonly activeRacers: AiRacerState[] = [];
  private activeCount = 3;

  // Zero-GC reusable scratches
  private readonly projA: SplineProjection = {
    idx: 0, sNorm: 0, distAlong: 0, latOffset: 0,
    tanX: 0, tanZ: 1, nrmX: 1, nrmZ: 0, curv: 0, targetSpeed: 40, optOffset: 0,
  };
  private readonly projPlayer: SplineProjection = {
    idx: 0, sNorm: 0, distAlong: 0, latOffset: 0,
    tanX: 0, tanZ: 1, nrmX: 1, nrmZ: 0, curv: 0, targetSpeed: 40, optOffset: 0,
  };
  private playerHintIdx = -1;

  constructor(lowSpec: boolean) {
    this.group.name = 'flexwebAiRacers';
    this.shared = buildSharedSupercarAssets(lowSpec);

    for (let i = 0; i < MAX_AI_RACERS; i++) {
      const preset = AI_RACER_PRESETS[i % AI_RACER_PRESETS.length];
      const racer = this.createRacerInstance(i, preset);
      this.racers.push(racer);
      this.group.add(racer.root);
    }
    this.setActiveCount(3);
  }

  private createRacerInstance(index: number, preset: AiRacerPreset): AiRacerState {
    const root = new Group();
    root.name = `aiRacer_${preset.id}`;

    const paintMat = this.shared.mats.paint.clone();
    paintMat.color.setHex(preset.paintHex);

    const taillightMat = this.shared.mats.taillight.clone();
    taillightMat.color.setHex(0x880008);
    taillightMat.emissive.setHex(0xff0812);
    taillightMat.emissiveIntensity = 2.0;

    for (let i = 0; i < this.shared.bodyParts.length; i++) {
      const bp = this.shared.bodyParts[i];
      let mat: Material = this.shared.mats.trim;
      if (bp.kind === 'paint') mat = paintMat;
      else if (bp.kind === 'glass') mat = this.shared.mats.glass;
      else if (bp.kind === 'chrome') mat = this.shared.mats.chrome;
      else if (bp.kind === 'headlight') mat = this.shared.mats.headlight;
      else if (bp.kind === 'taillight') mat = taillightMat;

      const mesh = new Mesh(bp.geo, mat);
      mesh.castShadow = bp.kind === 'paint' || bp.kind === 'trim';
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      root.add(mesh);
    }

    const wheelKnuckles: Group[] = [];
    const wheelSpinners: Group[] = [];
    const { frontAxleZ, rearAxleZ, trackHalf, wheelRadius } = this.shared;
    const coords: [number, number, boolean][] = [
      [trackHalf, frontAxleZ, true],
      [-trackHalf, frontAxleZ, false],
      [trackHalf, rearAxleZ, true],
      [-trackHalf, rearAxleZ, false],
    ];
    for (let w = 0; w < 4; w++) {
      const [hx, hz, left] = coords[w];
      const { knuckle, spinner } = buildWheelVisual(this.shared.wheelGeo, this.shared.mats, left);
      knuckle.position.set(hx, wheelRadius, hz);
      root.add(knuckle);
      wheelKnuckles.push(knuckle);
      wheelSpinners.push(spinner);
    }

    return {
      index,
      preset,
      active: true,
      root,
      wheelKnuckles,
      wheelSpinners,
      paintMat,
      taillightMat,
      x: 0,
      y: 0,
      z: 0,
      prevX: 0,
      prevY: 0,
      prevZ: 0,
      vx: 0,
      vz: 0,
      yaw: 0,
      prevYaw: 0,
      yawRate: 0,
      speed: 0,
      steerAngle: 0,
      prevSteerAngle: 0,
      wheelSpin: 0,
      prevWheelSpin: 0,
      pitch: 0,
      prevPitch: 0,
      roll: 0,
      prevRoll: 0,
      throttle: 0,
      brake: 0,
      splineIdx: 0,
      prevSNorm: 0.96,
      lap: 1,
      nextCheckpoint: 1,
      totalProgress: -0.04,
      overtakeOffset: 0,
      overtakeTimer: 0,
    };
  }

  setActiveCount(count: number): void {
    const clamped = Math.max(0, Math.min(MAX_AI_RACERS, Math.floor(count)));
    this.activeCount = clamped;
    this.activeRacers.length = 0;
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      r.active = i < clamped;
      r.root.visible = r.active;
      if (r.active) this.activeRacers.push(r);
    }
  }

  getActiveCount(): number {
    return this.activeCount;
  }

  getRacers(): readonly AiRacerState[] {
    return this.activeRacers;
  }

  /** Spawns active AI cars on staggered F1/GT grid slots P1..P(activeCount) ahead of player. */
  resetToGrid(track: RacingTrack): void {
    track.setActiveAiCount(this.activeCount);
    this.playerHintIdx = -1;
    for (let i = 0; i < this.racers.length; i++) {
      const ai = this.racers[i];
      if (!ai.active) continue;
      const slot = track.getStartingGridSlot(i);
      ai.x = slot.x;
      ai.y = 0;
      ai.z = slot.z;
      ai.prevX = slot.x;
      ai.prevY = 0;
      ai.prevZ = slot.z;
      ai.vx = 0;
      ai.vz = 0;
      ai.yaw = slot.yaw;
      ai.prevYaw = slot.yaw;
      ai.yawRate = 0;
      ai.speed = 0;
      ai.steerAngle = 0;
      ai.prevSteerAngle = 0;
      ai.wheelSpin = 0;
      ai.prevWheelSpin = 0;
      ai.pitch = 0;
      ai.prevPitch = 0;
      ai.roll = 0;
      ai.prevRoll = 0;
      ai.throttle = 0;
      ai.brake = 0;
      ai.splineIdx = slot.splineIdx;
      ai.prevSNorm = slot.sNorm;
      ai.lap = 1;
      ai.nextCheckpoint = 1;
      ai.totalProgress = slot.sNorm - 1.0;
      ai.overtakeOffset = 0;
      ai.overtakeTimer = 0;

      track.updateAiColliderBox(i, ai.x, 0.58, ai.z, 0.96, 0.58, 2.26, ai.yaw, 0, 0);
      this.syncVisual(ai, 1);
    }
  }

  /** Fixed-step update: AI pathing, braking, barrier containment & physical two-way soft-body impacts. Zero heap allocations. */
  step(dt: number, track: RacingTrack, player: SoftBodyVehicle, headlightsOn: boolean): void {
    if (!Number.isFinite(dt) || dt <= 0 || this.activeCount === 0) return;
    const safeDt = Math.min(dt, 1 / 40);

    // Update shared AI headlight brightness smoothly when lights / night mode toggled
    const hlTarget = headlightsOn ? 3.2 : 0.65;
    if (Math.abs(this.shared.mats.headlight.emissiveIntensity - hlTarget) > 0.05) {
      this.shared.mats.headlight.emissiveIntensity = hlTarget;
      this.shared.mats.drl.emissiveIntensity = headlightsOn ? 4.2 : 2.2;
    }

    const F = player.getFrame();
    const pX = F[0];
    const pZ = F[2];
    const pVx = player.chassisVel[0];
    const pVz = player.chassisVel[2];
    this.playerHintIdx = track.projectToSpline(pX, pZ, this.playerHintIdx, this.projPlayer);

    const N = track.sampleCount;
    const ds = track.totalLength / N;
    const maxLatBarrier = track.barrierHalfWidth - 1.06;

    // 1. Update each active AI racer kinematics & racing line controller
    for (let i = 0; i < this.activeCount; i++) {
      const ai = this.racers[i];
      ai.prevX = ai.x;
      ai.prevY = ai.y;
      ai.prevZ = ai.z;
      ai.prevYaw = ai.yaw;
      ai.prevPitch = ai.pitch;
      ai.prevRoll = ai.roll;
      ai.prevSteerAngle = ai.steerAngle;
      ai.prevWheelSpin = ai.wheelSpin;

      ai.splineIdx = track.projectToSpline(ai.x, ai.z, ai.splineIdx, this.projA);

      // Sequential checkpoint / lap tracking
      const sNow = this.projA.sNorm;
      if (ai.nextCheckpoint === 1 && sNow >= 0.22 && sNow < 0.48) ai.nextCheckpoint = 2;
      else if (ai.nextCheckpoint === 2 && sNow >= 0.48 && sNow < 0.74) ai.nextCheckpoint = 3;
      else if (ai.nextCheckpoint === 3 && sNow >= 0.74 && sNow < 0.96) ai.nextCheckpoint = 4;
      else if (ai.nextCheckpoint === 4 && ai.prevSNorm > 0.85 && sNow < 0.15) {
        ai.lap++;
        ai.nextCheckpoint = 1;
      }
      ai.prevSNorm = sNow;
      const unwrappedS = ai.nextCheckpoint === 1 && sNow > 0.85 ? sNow - 1.0 : sNow;
      ai.totalProgress = (ai.lap - 1) + unwrappedS;

      // Check traffic directly ahead (player + other AI cars) for realistic overtaking & spacing
      let closestAheadDist = 999;
      let closestAheadLat = 0;

      // Player relative spline distance ahead
      let pDiff = this.projPlayer.distAlong - this.projA.distAlong;
      if (pDiff < -track.totalLength * 0.5) pDiff += track.totalLength;
      if (pDiff > track.totalLength * 0.5) pDiff -= track.totalLength;
      if (pDiff > 2.2 && pDiff < 24.0) {
        closestAheadDist = pDiff;
        closestAheadLat = this.projPlayer.latOffset;
      }

      // Other AI cars ahead
      for (let j = 0; j < this.activeCount; j++) {
        if (i === j) continue;
        const other = this.racers[j];
        const dxO = other.x - ai.x;
        const dzO = other.z - ai.z;
        const fwdDot = dxO * this.projA.tanX + dzO * this.projA.tanZ;
        if (fwdDot > 2.0 && fwdDot < closestAheadDist) {
          closestAheadDist = fwdDot;
          const otherLat = (other.x - track.spX[ai.splineIdx]) * track.nrmX[ai.splineIdx] +
            (other.z - track.spZ[ai.splineIdx]) * track.nrmZ[ai.splineIdx];
          closestAheadLat = otherLat;
        }
      }

      // Overtaking line modulation when blocked ahead on same line
      if (ai.overtakeTimer > 0) ai.overtakeTimer -= safeDt;
      if (closestAheadDist < 20.0 && Math.abs(closestAheadLat - (this.projA.optOffset + ai.overtakeOffset)) < 2.6) {
        if (ai.overtakeTimer <= 0) {
          // Pick wider side with more track space
          const spacePos = (track.roadHalfWidth - 1.8) - closestAheadLat;
          const spaceNeg = closestAheadLat - (-track.roadHalfWidth + 1.8);
          const dirSign = spacePos >= spaceNeg ? 1 : -1;
          ai.overtakeOffset = dirSign * 3.1;
          ai.overtakeTimer = 1.6;
        }
      } else {
        ai.overtakeOffset *= Math.exp(-2.0 * safeDt);
      }

      // Curvature-based cornering target speed lookup across upcoming apexes
      const idx4 = (ai.splineIdx + Math.max(1, Math.round(5 / ds))) % N;
      const idx14 = (ai.splineIdx + Math.max(2, Math.round(15 / ds))) % N;
      const idx28 = (ai.splineIdx + Math.max(4, Math.round(28 / ds))) % N;
      const idx42 = (ai.splineIdx + Math.max(6, Math.round(42 / ds))) % N;
      let vTarget = Math.min(
        track.targetSpeed[ai.splineIdx],
        track.targetSpeed[idx4],
        track.targetSpeed[idx14],
        track.targetSpeed[idx28],
        track.targetSpeed[idx42],
      ) * ai.preset.skill;

      // Respect tailgating buffer if pinned closely behind another car inside a tight zone
      if (closestAheadDist < 7.5 && Math.abs(closestAheadLat - this.projA.latOffset) < 2.1) {
        vTarget = Math.min(vTarget, Math.max(8.0, ai.speed * 0.72));
      }

      // Smooth throttle & brake modulation (realistic street/GT tire limits)
      const curSpd = Math.hypot(ai.vx, ai.vz);
      ai.speed = curSpd;
      const fwdX = Math.sin(ai.yaw);
      const fwdZ = Math.cos(ai.yaw);
      const leftX = Math.cos(ai.yaw);
      const leftZ = -Math.sin(ai.yaw);

      let vFwd = ai.vx * fwdX + ai.vz * fwdZ;
      let vLat = ai.vx * leftX + ai.vz * leftZ;

      let targetPitch = 0;
      if (vFwd < vTarget - 0.5) {
        ai.throttle = Math.min(1, (vTarget - vFwd) * 0.30);
        ai.brake = 0;
        const accel = (9.8 - Math.min(6.8, vFwd * 0.115)) * ai.throttle;
        vFwd += accel * safeDt;
        targetPitch = -0.022 * ai.throttle;
      } else if (vFwd > vTarget + 0.65) {
        ai.throttle = 0;
        ai.brake = Math.min(1, (vFwd - vTarget) * 0.26);
        const decel = 10.8 * ai.brake;
        vFwd = Math.max(0, vFwd - decel * safeDt);
        targetPitch = 0.036 * ai.brake;
      } else {
        ai.throttle = 0.15;
        ai.brake = 0;
        vFwd -= 0.25 * safeDt;
      }

      // Look-ahead pure pursuit steering with realistic rack speed & lateral grip ceiling
      const lookDist = Math.max(10.0, Math.min(28.0, 8.5 + vFwd * 0.50));
      const lookSteps = Math.max(1, Math.round(lookDist / ds));
      const lookIdx = (ai.splineIdx + lookSteps) % N;
      const desiredLat = Math.max(
        -track.roadHalfWidth + 1.65,
        Math.min(track.roadHalfWidth - 1.65, track.optOffset[lookIdx] + ai.preset.lineBias + ai.overtakeOffset),
      );
      const txPt = track.spX[lookIdx] + track.nrmX[lookIdx] * desiredLat;
      const tzPt = track.spZ[lookIdx] + track.nrmZ[lookIdx] * desiredLat;

      const targetYaw = Math.atan2(txPt - ai.x, tzPt - ai.z);
      let yawErr = targetYaw - ai.yaw;
      while (yawErr > Math.PI) yawErr -= Math.PI * 2;
      while (yawErr < -Math.PI) yawErr += Math.PI * 2;

      const maxSteer = Math.max(0.11, 0.42 - vFwd * 0.0058);
      const desiredSteer = Math.max(-maxSteer, Math.min(maxSteer, yawErr * 0.92));
      const steerLerp = 1 - Math.exp(-5.4 * safeDt);
      ai.steerAngle += (desiredSteer - ai.steerAngle) * steerLerp;

      // Physically bounded cornering yaw rate (~0.96g lateral tire grip limit — no arcade rails!)
      const wheelbase = 2.68;
      const maxCornerLatG = 9.4 * (0.94 + 0.08 * ai.preset.skill);
      const maxCornerYawRate = maxCornerLatG / Math.max(4.5, Math.abs(vFwd));
      const rawTargetYawRate = (vFwd / wheelbase) * Math.tan(ai.steerAngle);
      const targetYawRate = Math.max(-maxCornerYawRate, Math.min(maxCornerYawRate, rawTargetYawRate));
      const yawLerp = 1 - Math.exp(-5.8 * safeDt);
      ai.yawRate += (targetYawRate - ai.yawRate) * yawLerp;
      ai.yaw += ai.yawRate * safeDt;
      while (ai.yaw > Math.PI) ai.yaw -= Math.PI * 2;
      while (ai.yaw < -Math.PI) ai.yaw += Math.PI * 2;

      // Realistic lateral tire slip & scrub speed bleed when cornering near the grip limit
      const latAccel = Math.max(-11.5, Math.min(11.5, vFwd * ai.yawRate));
      const overGrip = Math.max(0, Math.abs(rawTargetYawRate) - maxCornerYawRate);
      if (overGrip > 0.02) {
        // Real front-end push / scrub bleeds forward speed and kicks slight lateral slip
        vFwd = Math.max(0, vFwd - Math.min(4.5, overGrip * 5.2) * safeDt);
        vLat -= Math.sign(ai.yawRate) * Math.min(2.2, overGrip * 2.4) * safeDt;
      }
      vLat *= Math.exp(-4.8 * safeDt);
      const targetRoll = Math.max(-0.085, Math.min(0.085, latAccel * 0.0052));
      ai.roll += (targetRoll - ai.roll) * (1 - Math.exp(-8.5 * safeDt));
      ai.pitch += (targetPitch - ai.pitch) * (1 - Math.exp(-8.5 * safeDt));

      const nFwdX = Math.sin(ai.yaw);
      const nFwdZ = Math.cos(ai.yaw);
      const nLeftX = Math.cos(ai.yaw);
      const nLeftZ = -Math.sin(ai.yaw);
      ai.vx = nFwdX * vFwd + nLeftX * vLat;
      ai.vz = nFwdZ * vFwd + nLeftZ * vLat;

      ai.x += ai.vx * safeDt;
      ai.z += ai.vz * safeDt;
      ai.wheelSpin += (vFwd * safeDt) / this.shared.wheelRadius;

      // Guardrail Barrier Containment
      ai.splineIdx = track.projectToSpline(ai.x, ai.z, ai.splineIdx, this.projA);
      const absLat = Math.abs(this.projA.latOffset);
      if (absLat > maxLatBarrier) {
        const sgn = this.projA.latOffset >= 0 ? 1 : -1;
        const pen = absLat - maxLatBarrier;
        ai.x -= this.projA.nrmX * sgn * pen;
        ai.z -= this.projA.nrmZ * sgn * pen;
        const vOut = ai.vx * (this.projA.nrmX * sgn) + ai.vz * (this.projA.nrmZ * sgn);
        if (vOut > 0) {
          ai.vx -= this.projA.nrmX * sgn * vOut * 1.25;
          ai.vz -= this.projA.nrmZ * sgn * vOut * 1.25;
          ai.vx *= 0.88;
          ai.vz *= 0.88;
        }
        // Gently align heading along track so AI never pins perpendicular to Armco
        const trackYaw = Math.atan2(this.projA.tanX, this.projA.tanZ);
        let dY = trackYaw - ai.yaw;
        while (dY > Math.PI) dY -= Math.PI * 2;
        while (dY < -Math.PI) dY += Math.PI * 2;
        ai.yaw += dY * 0.18;
      }
    }

    // 2. AI-vs-AI Multi-Circle Physical Collisions (zero GC)
    const circleOffsets = [-1.32, 0.0, 1.32];
    const circleR = 0.96;
    const minD = circleR * 2;
    const minD2 = minD * minD;
    for (let i = 0; i < this.activeCount; i++) {
      const a = this.racers[i];
      const afx = Math.sin(a.yaw);
      const afz = Math.cos(a.yaw);
      for (let j = i + 1; j < this.activeCount; j++) {
        const b = this.racers[j];
        const cdx = b.x - a.x;
        const cdz = b.z - a.z;
        if (cdx * cdx + cdz * cdz > 28) continue;

        const bfx = Math.sin(b.yaw);
        const bfz = Math.cos(b.yaw);
        for (let ca = 0; ca < 3; ca++) {
          const ax = a.x + afx * circleOffsets[ca];
          const az = a.z + afz * circleOffsets[ca];
          for (let cb = 0; cb < 3; cb++) {
            const bx = b.x + bfx * circleOffsets[cb];
            const bz = b.z + bfz * circleOffsets[cb];
            const dx = bx - ax;
            const dz = bz - az;
            const d2 = dx * dx + dz * dz;
            if (d2 >= minD2 || d2 < 1e-6) continue;

            const d = Math.sqrt(d2);
            const pen = minD - d;
            const nx = dx / d;
            const nz = dz / d;
            a.x -= nx * pen * 0.5;
            a.z -= nz * pen * 0.5;
            b.x += nx * pen * 0.5;
            b.z += nz * pen * 0.5;

            const rvx = b.vx - a.vx;
            const rvz = b.vz - a.vz;
            const relVn = rvx * nx + rvz * nz;
            if (relVn < 0) {
              const jImp = -0.68 * relVn;
              a.vx -= nx * jImp;
              a.vz -= nz * jImp;
              b.vx += nx * jImp;
              b.vz += nz * jImp;
              const armA = circleOffsets[ca];
              const armB = circleOffsets[cb];
              a.yawRate -= (afx * (nz * jImp) - afz * (nx * jImp)) * armA * 0.18;
              b.yawRate += (bfx * (nz * jImp) - bfz * (nx * jImp)) * armB * 0.18;
            }
          }
        }
      }
    }

    // 3. Two-Way AI-vs-Player Soft-Body Coupling & Dynamic Solver OBB Sync (zero GC)
    const S = player.solver;
    const { px, py, pz, vx, vz, radius, invMass, nodeDetached } = S;
    const nodeCount = S.nodeCount;
    let peakPlayerImpact = 0;

    for (let i = 0; i < this.activeCount; i++) {
      const ai = this.racers[i];
      const dxP = pX - ai.x;
      const dzP = pZ - ai.z;
      if (dxP * dxP + dzP * dzP < 6.5 * 6.5) {
        const c = Math.cos(ai.yaw);
        const s = Math.sin(ai.yaw);
        const halfW = 0.98;
        const halfL = 2.26;
        let recX = 0;
        let recZ = 0;
        let recTorque = 0;
        let hitNodes = 0;

        for (let n = 0; n < nodeCount; n++) {
          if (invMass[n] === 0 || nodeDetached[n] !== 0) continue;
          if (py[n] > 1.32) continue;

          const r = radius[n];
          const rx = px[n] - ai.x;
          const rz = pz[n] - ai.z;
          const lx = rx * c - rz * s;
          const lz = rx * s + rz * c;
          const hx = halfW + r;
          const hz = halfL + r;
          if (Math.abs(lx) >= hx || Math.abs(lz) >= hz) continue;

          const penX = lx >= 0 ? hx - lx : hx + lx;
          const penZ = lz >= 0 ? hz - lz : hz + lz;
          let nx = 0;
          let nz = 0;
          let pen = 0;
          if (penX < penZ) {
            const sg = lx >= 0 ? 1 : -1;
            nx = sg * c;
            nz = -sg * s;
            pen = penX;
          } else {
            const sg = lz >= 0 ? 1 : -1;
            nx = sg * s;
            nz = sg * c;
            pen = penZ;
          }
          pen = Math.min(0.42, pen);
          px[n] += nx * pen * 0.65;
          pz[n] += nz * pen * 0.65;

          const relVn = (vx[n] - ai.vx) * nx + (vz[n] - ai.vz) * nz;
          S.cHit[n] = 1;
          S.cObstacle[n] = 1;
          if (-relVn > peakPlayerImpact) peakPlayerImpact = -relVn;

          if (relVn < 0) {
            const jImp = -0.58 * relVn;
            vx[n] += nx * jImp;
            vz[n] += nz * jImp;
            recX -= nx * jImp;
            recZ -= nz * jImp;
            // Torque around AI car vertical Y axis (worldUp * ((r_local_world) x (-nx, -nz)))
            const wxOff = lx * c + lz * s;
            const wzOff = -lx * s + lz * c;
            recTorque += (wxOff * (-nz * jImp) - wzOff * (-nx * jImp)) * 0.08;
            hitNodes++;
          }
        }

        if (hitNodes > 0) {
          const share = Math.min(0.85, 0.22 + hitNodes * 0.035) / hitNodes;
          ai.vx += Math.max(-18, Math.min(18, recX * share));
          ai.vz += Math.max(-18, Math.min(18, recZ * share));
          ai.yawRate += Math.max(-4.5, Math.min(4.5, recTorque * share));
          // Slightly slow player center too only via node impulses already applied above
          void pVx;
          void pVz;
        }
      }

      // Clamp velocity fed into SoftBodySolver.getBoxVelocity below 5.6 m/s in X so AI cars
      // trigger balanced momentum collision rather than the arena's X-swinging pendulum hammer boost
      const clampedVx = Math.max(-5.5, Math.min(5.5, ai.vx));
      const clampedVz = Math.max(-5.5, Math.min(5.5, ai.vz));
      track.updateAiColliderBox(i, ai.x, 0.58, ai.z, 0.96, 0.58, 2.26, ai.yaw, clampedVx, clampedVz);
    }

    if (peakPlayerImpact > S.lastImpact) {
      S.lastImpact = peakPlayerImpact;
      if (peakPlayerImpact > S.peakImpact) S.peakImpact = peakPlayerImpact;
    }
  }

  /** Syncs 3D transforms, wheel rotations, steering & glowing brake lights with smooth sub-frame alpha interpolation. */
  render(alpha = 1, _frameDt = 0): void {
    const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
    for (let i = 0; i < this.activeCount; i++) {
      this.syncVisual(this.racers[i], a);
    }
  }

  private syncVisual(ai: AiRacerState, alpha: number): void {
    const x = ai.prevX + (ai.x - ai.prevX) * alpha;
    const y = ai.prevY + (ai.y - ai.prevY) * alpha;
    const z = ai.prevZ + (ai.z - ai.prevZ) * alpha;
    let dYaw = ai.yaw - ai.prevYaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    const yaw = ai.prevYaw + dYaw * alpha;
    const pitch = ai.prevPitch + (ai.pitch - ai.prevPitch) * alpha;
    const roll = ai.prevRoll + (ai.roll - ai.prevRoll) * alpha;
    const steer = ai.prevSteerAngle + (ai.steerAngle - ai.prevSteerAngle) * alpha;
    const spin = ai.prevWheelSpin + (ai.wheelSpin - ai.prevWheelSpin) * alpha;

    ai.root.position.set(x, y, z);
    ai.root.rotation.order = 'YXZ';
    ai.root.rotation.set(pitch, yaw, roll);

    for (let w = 0; w < 4; w++) {
      if (w < 2) ai.wheelKnuckles[w].rotation.y = steer;
      ai.wheelSpinners[w].rotation.x = spin;
    }

    const brakeGlow = 2.0 + ai.brake * 8.2;
    if (Math.abs(ai.taillightMat.emissiveIntensity - brakeGlow) > 0.08) {
      ai.taillightMat.emissiveIntensity = brakeGlow;
    }
  }

  dispose(): void {
    for (let i = 0; i < this.racers.length; i++) {
      const r = this.racers[i];
      r.root.removeFromParent();
      r.paintMat.dispose();
      r.taillightMat.dispose();
    }
    this.racers.length = 0;
    this.activeRacers.length = 0;

    for (let i = 0; i < this.shared.bodyParts.length; i++) {
      this.shared.bodyParts[i].geo.dispose();
    }
    this.shared.wheelGeo.tire.dispose();
    this.shared.wheelGeo.rim.dispose();
    this.shared.wheelGeo.disc.dispose();
    this.shared.wheelGeo.caliper.dispose();

    for (const mat of Object.values(this.shared.mats) as Material[]) {
      const sm = mat as MeshStandardMaterial;
      const texs = [sm.map, sm.normalMap, sm.roughnessMap];
      for (let t = 0; t < texs.length; t++) {
        const tx = texs[t];
        if (tx && !isSharedProceduralTexture(tx)) tx.dispose();
      }
      mat.dispose();
    }
    this.group.clear();
  }
}

function buildSharedSupercarAssets(lowSpec: boolean): SharedAiSupercarAssets {
  const P = createSupercarProfile();
  const mats = createCarMaterials(0xff6b00, lowSpec);
  mats.headlight.color.setHex(0xe8f4ff);
  mats.headlight.emissive.setHex(0xdbeafe);
  mats.headlight.emissiveIntensity = 1.1;
  mats.drl.emissiveIntensity = 2.6;
  mats.taillight.color.setHex(0x880008);
  mats.taillight.emissive.setHex(0xff0812);
  mats.taillight.emissiveIntensity = 2.2;

  const rawParts = buildProceduralCar(P, mats);
  const paintGeos: BufferGeometry[] = [];
  const trimGeos: BufferGeometry[] = [];
  const glassGeos: BufferGeometry[] = [];
  const chromeGeos: BufferGeometry[] = [];
  const headlightGeos: BufferGeometry[] = [];
  const taillightGeos: BufferGeometry[] = [];

  for (let i = 0; i < rawParts.length; i++) {
    const rp = rawParts[i];
    // Skip hidden engine/radiator/interior geometry on AI cars to keep triangle count minimal
    if (
      rp.name.startsWith('engine') ||
      rp.name.startsWith('radiator') ||
      rp.name === 'interior' ||
      rp.name === 'underbody'
    ) {
      rp.mesh.geometry.dispose();
      continue;
    }
    const g = toMergeable(rp.mesh.geometry);
    rp.mesh.geometry.dispose();
    if (rp.mesh.material === mats.paint) paintGeos.push(g);
    else if (rp.mesh.material === mats.glass) glassGeos.push(g);
    else if (rp.mesh.material === mats.chrome) chromeGeos.push(g);
    else if (rp.mesh.material === mats.headlight || rp.mesh.material === mats.drl) headlightGeos.push(g);
    else if (rp.mesh.material === mats.taillight) taillightGeos.push(g);
    else trimGeos.push(g);
  }

  // Add sleek sculpted GT carbon rear wing & swan-neck pylons to every AI supercar
  const wingBlade = new BoxGeometry(1.74, 0.036, 0.25);
  wingBlade.rotateX(0.11);
  wingBlade.translate(0, P.beltY(-P.halfL + 0.35) + 0.28, -P.halfL + 0.16);
  trimGeos.push(toMergeable(wingBlade));
  wingBlade.dispose();

  for (const sgn of [-1, 1] as const) {
    const pylon = new BoxGeometry(0.032, 0.26, 0.14);
    pylon.rotateX(-0.22);
    pylon.translate(sgn * 0.44, P.beltY(-P.halfL + 0.35) + 0.14, -P.halfL + 0.24);
    trimGeos.push(toMergeable(pylon));
    pylon.dispose();

    const endplate = new BoxGeometry(0.028, 0.17, 0.32);
    endplate.translate(sgn * 0.87, P.beltY(-P.halfL + 0.35) + 0.26, -P.halfL + 0.16);
    trimGeos.push(toMergeable(endplate));
    endplate.dispose();
  }

  // Center F1 rain LED bar in rear diffuser
  const rainLed = new BoxGeometry(0.14, 0.055, 0.04);
  rainLed.translate(0, 0.26, -P.halfL + 0.01);
  taillightGeos.push(toMergeable(rainLed));
  rainLed.dispose();

  const bodyParts: SharedAiSupercarAssets['bodyParts'] = [];
  const pushMerged = (
    geos: BufferGeometry[],
    kind: SharedAiSupercarAssets['bodyParts'][number]['kind'],
  ) => {
    if (geos.length === 0) return;
    const merged = mergeGeometries(geos, false);
    for (let i = 0; i < geos.length; i++) geos[i].dispose();
    if (merged) bodyParts.push({ geo: merged, kind });
  };

  pushMerged(paintGeos, 'paint');
  pushMerged(trimGeos, 'trim');
  pushMerged(glassGeos, 'glass');
  pushMerged(chromeGeos, 'chrome');
  pushMerged(headlightGeos, 'headlight');
  pushMerged(taillightGeos, 'taillight');

  const wheelGeo = createWheelGeometries(P.wheelRadius, P.wheelWidth);
  return {
    bodyParts,
    mats,
    wheelGeo,
    frontAxleZ: P.frontAxleZ,
    rearAxleZ: P.rearAxleZ,
    trackHalf: P.trackHalf,
    wheelRadius: P.wheelRadius,
  };
}

function toMergeable(geo: BufferGeometry): BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  const count = g.getAttribute('position').count;
  if (!g.getAttribute('uv')) {
    g.setAttribute('uv', new Float32BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal' && key !== 'uv') {
      g.deleteAttribute(key);
    }
  }
  return g;
}
