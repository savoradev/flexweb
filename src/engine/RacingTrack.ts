import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  RepeatWrapping,
  SRGBColorSpace,
  TorusGeometry,
  Vector2,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ArenaMapZone } from './CrashArena';
import type { LoadedModMap } from './ModMapLoader';
import { getAsphaltTextures, getConcreteTextures, isSharedProceduralTexture } from './ProceduralTextures';
import { BOX_STRIDE, GroundSample } from './SoftBodySolver';
import { SpatialBoundsItem, SpatialHashGrid } from './SpatialHashGrid';
import type { SoftBodyVehicle } from './SoftBodyVehicle';

export const MAX_AI_RACERS = 4;

export interface SplineProjection {
  idx: number;
  sNorm: number;
  distAlong: number;
  latOffset: number;
  tanX: number;
  tanZ: number;
  nrmX: number;
  nrmZ: number;
  curv: number;
  targetSpeed: number;
  optOffset: number;
}

export interface RaceProgressEntry {
  totalProgress: number;
}

export interface RaceHudState {
  active: boolean;
  position: number;
  totalRacers: number;
  lap: number;
  totalLaps: number;
  lapTimeSec: number;
  bestLapSec: number | null;
  lastLapSec: number | null;
  aiCount: number;
}

export interface GridSlotPose {
  x: number;
  z: number;
  yaw: number;
  splineIdx: number;
  sNorm: number;
}

const SPLINE_SAMPLES = 540;
const TRACK_HALF_WIDTH = 8.0;
const RUNOFF_HALF_WIDTH = 10.15;
const BARRIER_OFFSET = 10.35;
const WALL_HALF_THICK = 0.42;
const WALL_HALF_HEIGHT = 0.78;
const TOTAL_LAPS = 3;

/**
 * Control points for a smooth, non-self-intersecting ~1.65 km Grand Prix circuit:
 *  - Long Main Straight along X = 0 heading North (+Z), Start/Finish at Z ≈ +24
 *  - Turn 1–2 Fast Senna Esses
 *  - Turn 3 Curva Grande sweeping right-hander
 *  - East Back Straight heading South (-Z) into a heavy 150m/100m/50m braking zone
 *  - Turn 4 Tight Hairpin
 *  - Turn 5–6 Technical Infield Chicane
 *  - Turn 7 Fast Parabolica back onto the Main Straight
 */
const CIRCUIT_CONTROL_POINTS: [number, number][] = [
  [0, -135],
  [0, 0],
  [0, 145],
  [44, 240],
  [136, 224],
  [252, 276],
  [345, 192],
  [355, 8],
  [355, -182],
  [284, -264],
  [208, -172],
  [196, -8],
  [124, 42],
  [98, -96],
  [94, -234],
  [22, -248],
];

export class RacingTrack implements LoadedModMap {
  readonly id = 'racing-track';
  readonly name = 'Grand Prix Racing Circuit';
  readonly group = new Group();
  readonly boxes: Float32Array;
  readonly boxCount: number;
  readonly staticBoxCount: number;
  readonly boxGrid: SpatialHashGrid;
  readonly spawnX = 0;
  readonly spawnY = 0;
  readonly spawnZ = -18;
  readonly mapZones: ArenaMapZone[];

  readonly sampleCount = SPLINE_SAMPLES;
  readonly totalLength: number;
  readonly roadHalfWidth = TRACK_HALF_WIDTH;
  readonly barrierHalfWidth = BARRIER_OFFSET;

  readonly spX = new Float32Array(SPLINE_SAMPLES);
  readonly spZ = new Float32Array(SPLINE_SAMPLES);
  readonly tanX = new Float32Array(SPLINE_SAMPLES);
  readonly tanZ = new Float32Array(SPLINE_SAMPLES);
  readonly nrmX = new Float32Array(SPLINE_SAMPLES);
  readonly nrmZ = new Float32Array(SPLINE_SAMPLES);
  readonly curv = new Float32Array(SPLINE_SAMPLES);
  readonly cumDist = new Float32Array(SPLINE_SAMPLES);
  readonly optOffset = new Float32Array(SPLINE_SAMPLES);
  readonly targetSpeed = new Float32Array(SPLINE_SAMPLES);

  private activeAiCount = 3;
  private readonly aiVelX = new Float32Array(MAX_AI_RACERS);
  private readonly aiVelZ = new Float32Array(MAX_AI_RACERS);

  // Player lap & race tracking state
  private playerSplineHint = -1;
  private groundSplineHint = -1;
  private playerPrevSNorm = 0.96;
  private playerLap = 1;
  private playerNextCheckpoint = 1; // Sequential sectors: 1 (25%), 2 (50%), 3 (75%)
  private playerLapTime = 0;
  private playerBestLap: number | null = null;
  private playerLastLap: number | null = null;
  private playerTotalProgress = -0.04;
  private playerPosition = 1;
  private raceClock = 0;

  // Materials updated dynamically on weather / day-night switch (zero allocations)
  private trackAsphaltMat: MeshStandardMaterial | null = null;
  private lampHeadMat: MeshLambertMaterial | null = null;
  private lastWetness = -1;
  private lastNightFactor = -1;

  // Track procedural textures for full GPU cleanup on dispose()
  private readonly ownedTextures: CanvasTexture[] = [];

  // Reusable zero-GC scratch projection
  private readonly playerProjScratch: SplineProjection = {
    idx: 0,
    sNorm: 0,
    distAlong: 0,
    latOffset: 0,
    tanX: 0,
    tanZ: 1,
    nrmX: 1,
    nrmZ: 0,
    curv: 0,
    targetSpeed: 40,
    optOffset: 0,
  };

  constructor(lowSpec: boolean) {
    this.group.name = 'flexwebRacingTrack';

    // 1. Sample centripetal Catmull-Rom closed circuit & resample uniformly by arc length
    const denseN = 2880;
    const rawX = new Float32Array(denseN);
    const rawZ = new Float32Array(denseN);
    const rawCum = new Float32Array(denseN + 1);
    const cpCount = CIRCUIT_CONTROL_POINTS.length;

    for (let i = 0; i < denseN; i++) {
      const u = (i / denseN) * cpCount;
      const seg = Math.floor(u) % cpCount;
      const t = u - Math.floor(u);
      const p0 = CIRCUIT_CONTROL_POINTS[(seg - 1 + cpCount) % cpCount];
      const p1 = CIRCUIT_CONTROL_POINTS[seg];
      const p2 = CIRCUIT_CONTROL_POINTS[(seg + 1) % cpCount];
      const p3 = CIRCUIT_CONTROL_POINTS[(seg + 2) % cpCount];

      const t2 = t * t;
      const t3 = t2 * t;
      const rx =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const rz =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      rawX[i] = rx;
      rawZ[i] = rz;
    }

    let totalLen = 0;
    rawCum[0] = 0;
    for (let i = 1; i <= denseN; i++) {
      const a = i - 1;
      const b = i % denseN;
      totalLen += Math.hypot(rawX[b] - rawX[a], rawZ[b] - rawZ[a]);
      rawCum[i] = totalLen;
    }
    this.totalLength = totalLen;

    // Resample to SPLINE_SAMPLES uniform points
    const tmpX = new Float32Array(SPLINE_SAMPLES);
    const tmpZ = new Float32Array(SPLINE_SAMPLES);
    let rCursor = 0;
    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      const targetD = (i / SPLINE_SAMPLES) * totalLen;
      while (rCursor < denseN - 1 && rawCum[rCursor + 1] < targetD) rCursor++;
      const d0 = rawCum[rCursor];
      const d1 = rawCum[rCursor + 1];
      const f = d1 > d0 ? (targetD - d0) / (d1 - d0) : 0;
      const nextIdx = (rCursor + 1) % denseN;
      tmpX[i] = rawX[rCursor] + (rawX[nextIdx] - rawX[rCursor]) * f;
      tmpZ[i] = rawZ[rCursor] + (rawZ[nextIdx] - rawZ[rCursor]) * f;
    }

    // Rotate spline index so index 0 sits at Start/Finish line near (x = 0, z = +24) heading North
    let startIdx = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      const dx = tmpX[i];
      const dz = tmpZ[i] - 24;
      const d2 = dx * dx + dz * dz;
      const nextI = (i + 1) % SPLINE_SAMPLES;
      if (tmpZ[nextI] > tmpZ[i] && d2 < bestD2) {
        bestD2 = d2;
        startIdx = i;
      }
    }

    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      const srcI = (startIdx + i) % SPLINE_SAMPLES;
      this.spX[i] = tmpX[srcI];
      this.spZ[i] = tmpZ[srcI];
      this.cumDist[i] = (i / SPLINE_SAMPLES) * totalLen;
    }

    // Tangents & right-hand lateral normals
    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      const prev = (i - 1 + SPLINE_SAMPLES) % SPLINE_SAMPLES;
      const next = (i + 1) % SPLINE_SAMPLES;
      const dx = this.spX[next] - this.spX[prev];
      const dz = this.spZ[next] - this.spZ[prev];
      const len = Math.hypot(dx, dz) || 1;
      const tx = dx / len;
      const tz = dz / len;
      this.tanX[i] = tx;
      this.tanZ[i] = tz;
      // Left (+X when heading North +Z) or right normal:
      // Let's keep right-hand normal consistent with tan=(0,1): nrm = (1, 0) (so latOffset > 0 is +X / left side of car heading North)
      this.nrmX[i] = tz;
      this.nrmZ[i] = -tx;
    }

    // Signed curvature & 5-point smoothing
    const rawCurv = new Float32Array(SPLINE_SAMPLES);
    const ds = totalLen / SPLINE_SAMPLES;
    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      const prev = (i - 2 + SPLINE_SAMPLES) % SPLINE_SAMPLES;
      const next = (i + 2) % SPLINE_SAMPLES;
      const dtx = this.tanX[next] - this.tanX[prev];
      const dtz = this.tanZ[next] - this.tanZ[prev];
      // Signed rate along nrm: positive curvature = turning toward +nrm
      rawCurv[i] = (dtx * this.nrmX[i] + dtz * this.nrmZ[i]) / (4 * ds);
    }
    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      let sum = 0;
      for (let k = -3; k <= 3; k++) {
        sum += rawCurv[(i + k + SPLINE_SAMPLES) % SPLINE_SAMPLES];
      }
      this.curv[i] = sum / 7;
    }

    // Optimal racing line & physics speed profile (cornering grip limit + forward/backward accel/braking passes)
    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      const c = this.curv[i];
      const absC = Math.abs(c);
      // Swing slightly outside before entry, hit inner apex curb, run wide on exit
      const lookBackC = this.curv[(i - 7 + SPLINE_SAMPLES) % SPLINE_SAMPLES];
      const lookFwdC = this.curv[(i + 7) % SPLINE_SAMPLES];
      let line = 0;
      if (absC > 0.004) {
        // Inside apex
        line = Math.sign(c) * Math.min(4.8, absC * 260);
      } else if (Math.abs(lookFwdC) > 0.006) {
        // Swing wide before corner entry
        line = -Math.sign(lookFwdC) * Math.min(4.2, Math.abs(lookFwdC) * 190);
      } else if (Math.abs(lookBackC) > 0.006) {
        // Drift wide on exit
        line = -Math.sign(lookBackC) * Math.min(4.2, Math.abs(lookBackC) * 190);
      }
      this.optOffset[i] = line;

      const maxLatAccel = 9.4; // m/s^2 (~0.96g realistic tire cornering limit)
      const vCorner = absC > 0.0025 ? Math.sqrt(maxLatAccel / absC) : 54;
      this.targetSpeed[i] = Math.max(13.5, Math.min(54.0, vCorner));
    }

    // Backward braking propagation & forward acceleration cap around closed loop (2 passes)
    const maxBrakeDecel = 9.8; // m/s^2 realistic threshold braking
    const maxAccel = 7.6; // m/s^2 realistic pull
    for (let pass = 0; pass < 2; pass++) {
      for (let i = SPLINE_SAMPLES - 1; i >= 0; i--) {
        const next = (i + 1) % SPLINE_SAMPLES;
        const vNext = this.targetSpeed[next];
        const vLim = Math.sqrt(vNext * vNext + 2 * maxBrakeDecel * ds);
        if (vLim < this.targetSpeed[i]) this.targetSpeed[i] = vLim;
      }
      for (let i = 0; i < SPLINE_SAMPLES; i++) {
        const prev = (i - 1 + SPLINE_SAMPLES) % SPLINE_SAMPLES;
        const vPrev = this.targetSpeed[prev];
        const vLim = Math.sqrt(vPrev * vPrev + 2 * maxAccel * ds);
        if (vLim < this.targetSpeed[i]) this.targetSpeed[i] = vLim;
      }
    }

    // 2. Pack barrier boxes + MAX_AI_RACERS dynamic AI collider slots
    const barrierPairs = Math.floor(SPLINE_SAMPLES / 2); // 180 segments * 2 sides = 360 static boxes
    this.staticBoxCount = barrierPairs * 2;
    this.boxCount = this.staticBoxCount + MAX_AI_RACERS;
    this.boxes = new Float32Array(this.boxCount * BOX_STRIDE);

    const staticBounds: SpatialBoundsItem[] = [];
    for (let p = 0; p < barrierPairs; p++) {
      const i0 = (p * 2) % SPLINE_SAMPLES;
      const i1 = (p * 2 + 2) % SPLINE_SAMPLES;
      const cx0 = this.spX[i0], cz0 = this.spZ[i0];
      const cx1 = this.spX[i1], cz1 = this.spZ[i1];
      const nxMid = 0.5 * (this.nrmX[i0] + this.nrmX[i1]);
      const nzMid = 0.5 * (this.nrmZ[i0] + this.nrmZ[i1]);
      const nLen = Math.hypot(nxMid, nzMid) || 1;
      const unx = nxMid / nLen;
      const unz = nzMid / nLen;

      const midX = 0.5 * (cx0 + cx1);
      const midZ = 0.5 * (cz0 + cz1);
      const segDx = cx1 - cx0;
      const segDz = cz1 - cz0;
      const segLen = Math.hypot(segDx, segDz) || 1;
      const ftx = segDx / segLen;
      const ftz = segDz / segLen;

      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        const sgn = sideIdx === 0 ? 1 : -1;
        const offDist = BARRIER_OFFSET + WALL_HALF_THICK;
        const bx = midX + unx * sgn * offDist;
        const bz = midZ + unz * sgn * offDist;
        const dxS = this.spX[i1] + this.nrmX[i1] * sgn * offDist - (this.spX[i0] + this.nrmX[i0] * sgn * offDist);
        const dzS = this.spZ[i1] + this.nrmZ[i1] * sgn * offDist - (this.spZ[i0] + this.nrmZ[i0] * sgn * offDist);
        const wallLen = Math.hypot(dxS, dzS) || segLen;
        const tx = dxS / wallLen || ftx;
        const tz = dzS / wallLen || ftz;

        const hx = WALL_HALF_THICK;
        const hy = WALL_HALF_HEIGHT;
        const hz = wallLen * 0.54; // slight overlap avoids corner gaps
        // Local +Z aligned with (tx, tz) => cos(yaw) = tz, sin(yaw) = tx
        const c = tz;
        const s = tx;
        const ex = Math.abs(c) * hx + Math.abs(s) * hz;
        const ez = Math.abs(s) * hx + Math.abs(c) * hz;

        const boxIdx = p * 2 + sideIdx;
        const o = boxIdx * BOX_STRIDE;
        this.boxes[o] = bx;
        this.boxes[o + 1] = hy;
        this.boxes[o + 2] = bz;
        this.boxes[o + 3] = hx;
        this.boxes[o + 4] = hy;
        this.boxes[o + 5] = hz;
        this.boxes[o + 6] = c;
        this.boxes[o + 7] = s;
        this.boxes[o + 8] = 0.28; // low-snag Armco rail slide friction
        this.boxes[o + 9] = bx - ex;
        this.boxes[o + 10] = bx + ex;
        this.boxes[o + 11] = bz - ez;
        this.boxes[o + 12] = bz + ez;

        staticBounds.push({
          minX: bx - ex,
          maxX: bx + ex,
          minZ: bz - ez,
          maxZ: bz + ez,
        });
      }
    }
    this.boxGrid = new SpatialHashGrid(staticBounds, 14, 1024);
    this.setActiveAiCount(this.activeAiCount);

    // 3. Sector quick-jump pins for aerial Overhead Map (M)
    const p1 = this.sampleAtSNorm(0);
    const p2 = this.sampleAtSNorm(0.22);
    const p3 = this.sampleAtSNorm(0.55);
    const p4 = this.sampleAtSNorm(0.80);
    this.mapZones = [
      {
        num: 1,
        id: 'gp-grid',
        label: '1. Start / Finish Grid & Pit Straight',
        markerX: p1.x,
        markerZ: p1.z,
        spawnX: 0,
        spawnZ: -16,
        teleportX: 0,
        teleportZ: -16,
        yaw: 0,
        defaultSpeedKmh: 0,
        category: 'suspension',
      },
      {
        num: 2,
        id: 'gp-esses',
        label: '2. Turn 1–3 Senna Esses & Curva Grande',
        markerX: p2.x,
        markerZ: p2.z,
        spawnX: p2.x,
        spawnZ: p2.z,
        teleportX: p2.x,
        teleportZ: p2.z,
        yaw: Math.atan2(p2.tanX, p2.tanZ),
        defaultSpeedKmh: 110,
        category: 'suspension',
      },
      {
        num: 3,
        id: 'gp-hairpin',
        label: '3. Back Straight & Turn 4 Hairpin',
        markerX: p3.x,
        markerZ: p3.z,
        spawnX: p3.x,
        spawnZ: p3.z,
        teleportX: p3.x,
        teleportZ: p3.z,
        yaw: Math.atan2(p3.tanX, p3.tanZ),
        defaultSpeedKmh: 90,
        category: 'suspension',
      },
      {
        num: 4,
        id: 'gp-chicane',
        label: '4. Infield Chicane & Parabolica',
        markerX: p4.x,
        markerZ: p4.z,
        spawnX: p4.x,
        spawnZ: p4.z,
        teleportX: p4.x,
        teleportZ: p4.z,
        yaw: Math.atan2(p4.tanX, p4.tanZ),
        defaultSpeedKmh: 100,
        category: 'suspension',
      },
    ];

    // 4. Build polished, batched & GPU-instanced track environment
    this.buildVisuals(lowSpec);
  }

  private sampleAtSNorm(sNorm: number): { x: number; z: number; tanX: number; tanZ: number } {
    const wrapped = ((sNorm % 1) + 1) % 1;
    const idx = Math.floor(wrapped * SPLINE_SAMPLES) % SPLINE_SAMPLES;
    return {
      x: this.spX[idx],
      z: this.spZ[idx],
      tanX: this.tanX[idx],
      tanZ: this.tanZ[idx],
    };
  }

  /** Returns staggered F1/GT starting grid pose for slot `slotIdx` behind Start/Finish (slot 0 = Pole). */
  getStartingGridSlot(slotIdx: number): GridSlotPose {
    const clamped = Math.max(0, Math.min(8, slotIdx));
    const backDist = 11.0 + clamped * 7.8;
    const ds = this.totalLength / SPLINE_SAMPLES;
    const stepBack = Math.round(backDist / ds);
    const idx = ((SPLINE_SAMPLES - stepBack) % SPLINE_SAMPLES + SPLINE_SAMPLES) % SPLINE_SAMPLES;
    const latSign = clamped % 2 === 0 ? -1 : 1;
    const lat = latSign * 2.35;
    return {
      x: this.spX[idx] + this.nrmX[idx] * lat,
      z: this.spZ[idx] + this.nrmZ[idx] * lat,
      yaw: Math.atan2(this.tanX[idx], this.tanZ[idx]),
      splineIdx: idx,
      sNorm: idx / SPLINE_SAMPLES,
    };
  }

  setActiveAiCount(count: number): void {
    this.activeAiCount = Math.max(0, Math.min(MAX_AI_RACERS, Math.floor(count)));
    for (let i = this.activeAiCount; i < MAX_AI_RACERS; i++) {
      this.aiVelX[i] = 0;
      this.aiVelZ[i] = 0;
      const o = (this.staticBoxCount + i) * BOX_STRIDE;
      this.boxes[o] = 1e6;
      this.boxes[o + 1] = -100;
      this.boxes[o + 2] = 1e6;
      this.boxes[o + 3] = 0;
      this.boxes[o + 4] = 0;
      this.boxes[o + 5] = 0;
      this.boxes[o + 9] = 1e6;
      this.boxes[o + 10] = -1e6;
      this.boxes[o + 11] = 1e6;
      this.boxes[o + 12] = -1e6;
    }
  }

  /** Updates dynamic OBB slot for AI racer `aiIndex` (`0..MAX_AI_RACERS-1`) so player soft-body nodes collide physically. */
  updateAiColliderBox(
    aiIndex: number,
    cx: number,
    cy: number,
    cz: number,
    hx: number,
    hy: number,
    hz: number,
    yaw: number,
    vx: number,
    vz: number,
  ): void {
    if (aiIndex < 0 || aiIndex >= this.activeAiCount) return;
    this.aiVelX[aiIndex] = vx;
    this.aiVelZ[aiIndex] = vz;
    const o = (this.staticBoxCount + aiIndex) * BOX_STRIDE;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const ex = Math.abs(c) * hx + Math.abs(s) * hz;
    const ez = Math.abs(s) * hx + Math.abs(c) * hz;
    this.boxes[o] = cx;
    this.boxes[o + 1] = cy;
    this.boxes[o + 2] = cz;
    this.boxes[o + 3] = hx;
    this.boxes[o + 4] = hy;
    this.boxes[o + 5] = hz;
    this.boxes[o + 6] = c;
    this.boxes[o + 7] = s;
    this.boxes[o + 8] = 0.34;
    this.boxes[o + 9] = cx - ex;
    this.boxes[o + 10] = cx + ex;
    this.boxes[o + 11] = cz - ez;
    this.boxes[o + 12] = cz + ez;
  }

  getBoxVelocity(boxIdx: number, outVel: Float32Array): boolean {
    const aiIdx = boxIdx - this.staticBoxCount;
    if (aiIdx >= 0 && aiIdx < this.activeAiCount) {
      outVel[0] = this.aiVelX[aiIdx];
      outVel[1] = 0;
      outVel[2] = this.aiVelZ[aiIdx];
      return true;
    }
    return false;
  }

  queryBoxes(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number {
    let count = this.boxGrid.queryAABB(minX, minZ, maxX, maxZ, out, maxOut);
    for (let i = 0; i < this.activeAiCount && count < maxOut; i++) {
      const boxIdx = this.staticBoxCount + i;
      const o = boxIdx * BOX_STRIDE;
      if (
        this.boxes[o + 10] < minX ||
        this.boxes[o + 9] > maxX ||
        this.boxes[o + 12] < minZ ||
        this.boxes[o + 11] > maxZ
      ) {
        continue;
      }
      out[count++] = boxIdx;
    }
    return count;
  }

  /** Fast O(1)/local-window spline projection (strictly zero heap allocations). */
  projectToSpline(x: number, z: number, hintIdx: number, out: SplineProjection): number {
    let bestIdx = 0;
    let bestD2 = Infinity;

    if (hintIdx >= 0 && hintIdx < SPLINE_SAMPLES) {
      for (let off = -18; off <= 18; off++) {
        const i = (hintIdx + off + SPLINE_SAMPLES) % SPLINE_SAMPLES;
        const dx = x - this.spX[i];
        const dz = z - this.spZ[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
    }

    // Full fallback if far away or uninitialized
    if (bestD2 > 42 * 42) {
      bestD2 = Infinity;
      for (let i = 0; i < SPLINE_SAMPLES; i += 6) {
        const dx = x - this.spX[i];
        const dz = z - this.spZ[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
      const center = bestIdx;
      for (let off = -6; off <= 6; off++) {
        const i = (center + off + SPLINE_SAMPLES) % SPLINE_SAMPLES;
        const dx = x - this.spX[i];
        const dz = z - this.spZ[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
    }

    const dx = x - this.spX[bestIdx];
    const dz = z - this.spZ[bestIdx];
    const tx = this.tanX[bestIdx];
    const tz = this.tanZ[bestIdx];
    const nx = this.nrmX[bestIdx];
    const nz = this.nrmZ[bestIdx];
    const along = dx * tx + dz * tz;
    const latOffset = dx * nx + dz * nz;

    let distAlong = this.cumDist[bestIdx] + along;
    while (distAlong < 0) distAlong += this.totalLength;
    while (distAlong >= this.totalLength) distAlong -= this.totalLength;

    out.idx = bestIdx;
    out.distAlong = distAlong;
    out.sNorm = distAlong / this.totalLength;
    out.latOffset = latOffset;
    out.tanX = tx;
    out.tanZ = tz;
    out.nrmX = nx;
    out.nrmZ = nz;
    out.curv = this.curv[bestIdx];
    out.targetSpeed = this.targetSpeed[bestIdx];
    out.optOffset = this.optOffset[bestIdx];
    return bestIdx;
  }

  /** Fast O(1) ground surface query: smooth high-grip circuit tarmac vs runoff/infield turf. */
  groundAt(x: number, z: number, out: GroundSample, _refY?: number): void {
    out.h = 0;
    out.nx = 0;
    out.ny = 1;
    out.nz = 0;

    // Ultra-fast O(1) path: if close to cached spline point (well inside track ribbon), skip full scan
    const hint = this.groundSplineHint;
    if (hint >= 0) {
      const dx0 = x - this.spX[hint];
      const dz0 = z - this.spZ[hint];
      if (dx0 * dx0 + dz0 * dz0 < 48) {
        const lat = Math.abs(dx0 * this.nrmX[hint] + dz0 * this.nrmZ[hint]);
        out.mu = lat <= TRACK_HALF_WIDTH + 0.4 ? 1.00 : lat <= RUNOFF_HALF_WIDTH + 0.5 ? 0.78 : 0.58;
        return;
      }
    }

    this.groundSplineHint = this.projectToSpline(x, z, this.groundSplineHint, this.playerProjScratch);
    const absLat = Math.abs(this.playerProjScratch.latOffset);
    if (absLat <= TRACK_HALF_WIDTH + 0.4) {
      out.mu = 1.00;
    } else if (absLat <= RUNOFF_HALF_WIDTH + 0.5) {
      out.mu = 0.78;
    } else {
      out.mu = 0.58;
    }
  }

  resetRaceState(): void {
    this.playerSplineHint = -1;
    this.groundSplineHint = -1;
    this.playerPrevSNorm = 0.96;
    this.playerLap = 1;
    this.playerNextCheckpoint = 1;
    this.playerLapTime = 0;
    this.playerBestLap = null;
    this.playerLastLap = null;
    this.playerTotalProgress = -0.04;
    this.playerPosition = 1;
    this.raceClock = 0;
  }

  updateRaceProgress(dt: number, playerVehicle: SoftBodyVehicle, racers: readonly RaceProgressEntry[]): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.raceClock += dt;
    this.playerLapTime += dt;

    const F = playerVehicle.getFrame();
    this.playerSplineHint = this.projectToSpline(F[0], F[2], this.playerSplineHint, this.playerProjScratch);
    const s = this.playerProjScratch.sNorm;

    // Sequential anti-shortcut checkpoints at 25%, 50%, 75%
    if (this.playerNextCheckpoint === 1 && s >= 0.22 && s < 0.48) {
      this.playerNextCheckpoint = 2;
    } else if (this.playerNextCheckpoint === 2 && s >= 0.48 && s < 0.74) {
      this.playerNextCheckpoint = 3;
    } else if (this.playerNextCheckpoint === 3 && s >= 0.74 && s < 0.96) {
      this.playerNextCheckpoint = 4;
    } else if (this.playerNextCheckpoint === 4 && this.playerPrevSNorm > 0.85 && s < 0.15) {
      // Completed valid full lap crossing Start/Finish!
      const completedTime = this.playerLapTime;
      if (completedTime > 8.0) {
        this.playerLastLap = completedTime;
        if (this.playerBestLap === null || completedTime < this.playerBestLap) {
          this.playerBestLap = completedTime;
        }
      }
      this.playerLapTime = 0;
      this.playerLap = Math.min(TOTAL_LAPS + 1, this.playerLap + 1);
      this.playerNextCheckpoint = 1;
    }
    this.playerPrevSNorm = s;

    // Signed pre-start handling so cars parked behind Start/Finish rank accurately by grid slot
    const unwrappedS = this.playerNextCheckpoint === 1 && s > 0.85 ? s - 1.0 : s;
    this.playerTotalProgress = (this.playerLap - 1) + unwrappedS;

    let pos = 1;
    for (let i = 0; i < racers.length; i++) {
      if (racers[i].totalProgress > this.playerTotalProgress) pos++;
    }
    this.playerPosition = pos;
  }

  getHudState(aiCount: number): RaceHudState {
    return {
      active: true,
      position: this.playerPosition,
      totalRacers: 1 + aiCount,
      lap: Math.min(TOTAL_LAPS, this.playerLap),
      totalLaps: TOTAL_LAPS,
      lapTimeSec: this.playerLapTime,
      bestLapSec: this.playerBestLap,
      lastLapSec: this.playerLastLap,
      aiCount,
    };
  }

  setWetness(wetness: number): void {
    const w = Math.max(0, Math.min(1, wetness));
    if (!this.trackAsphaltMat || Math.abs(w - this.lastWetness) < 0.002) return;
    this.lastWetness = w;
    this.trackAsphaltMat.roughness = 0.94 - w * 0.76;
    this.trackAsphaltMat.metalness = w * 0.12;
    this.trackAsphaltMat.envMapIntensity = 0.08 + w * 1.15;
    const tint = 1.0 - w * 0.30;
    this.trackAsphaltMat.color.setRGB(tint, tint, tint);
    const ns = 0.30 - w * 0.15;
    this.trackAsphaltMat.normalScale.set(ns, ns);
  }

  setNightFactor(nightFactor: number): void {
    const n = Math.max(0, Math.min(1, nightFactor));
    if (!this.lampHeadMat || Math.abs(n - this.lastNightFactor) < 0.005) return;
    this.lastNightFactor = n;
    this.lampHeadMat.emissiveIntensity = 0.08 + n * 3.4;
  }

  // ================================================================ Visual Track Builder (Low Draw Calls, Crisp Detail)

  private buildVisuals(lowSpec: boolean): void {
    const g = this.group;
    const maxAniso = lowSpec ? 1 : 4;
    const asphaltPack = getAsphaltTextures(lowSpec);
    const concretePack = getConcreteTextures(lowSpec);

    // 1. Realistic Motorsport Circuit Terrain (desaturated earth/gravel/dry turf + sculpted 3D perimeter hills)
    const groundTex = new CanvasTexture(makeGrassNoiseCanvas(lowSpec ? 256 : 512));
    groundTex.wrapS = groundTex.wrapT = RepeatWrapping;
    groundTex.repeat.set(160, 160);
    groundTex.colorSpace = SRGBColorSpace;
    groundTex.anisotropy = maxAniso;
    this.ownedTextures.push(groundTex);

    const terrainMat = new MeshStandardMaterial({
      map: groundTex,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.06,
    });
    const terrain = new Mesh(new PlaneGeometry(2600, 2600), terrainMat);
    terrain.rotation.x = -Math.PI / 2;
    terrain.position.set(175, 0, 10);
    terrain.receiveShadow = true;
    g.add(terrain);

    // Sculpted 3D rolling horizon hills ring around the circuit perimeter (1 draw call, zero green void)
    {
      const radialSegs = 64;
      const ringRadii = [340, 440, 620, 920];
      const hPos: number[] = [];
      const hCol: number[] = [];
      const hIdx: number[] = [];
      const tmpC = new Color();
      for (let r = 0; r < ringRadii.length; r++) {
        const rad = ringRadii[r];
        for (let i = 0; i <= radialSegs; i++) {
          const ang = (i / radialSegs) * Math.PI * 2;
          const wx = 175 + Math.cos(ang) * rad;
          const wz = 10 + Math.sin(ang) * rad;
          let wy = -0.15;
          if (r === 1) {
            wy = 4.5 + Math.sin(ang * 3 + 0.4) * 3.2 + Math.cos(ang * 5 - 0.8) * 2.1;
          } else if (r === 2) {
            wy = 22.0 + Math.sin(ang * 4 + 1.1) * 11.0 + Math.cos(ang * 7 + 0.3) * 6.5;
          } else if (r === 3) {
            wy = 54.0 + Math.sin(ang * 3 - 0.5) * 22.0 + Math.cos(ang * 6 + 1.7) * 12.0;
          }
          hPos.push(wx, wy, wz);
          const elev = Math.min(1, Math.max(0, wy / 58));
          // Muted warm European mountain slate / dry alpine hillside palette
          tmpC.setRGB(
            0.22 + elev * 0.14,
            0.24 + elev * 0.12,
            0.23 + elev * 0.15,
          );
          hCol.push(tmpC.r, tmpC.g, tmpC.b);
        }
      }
      const stride = radialSegs + 1;
      for (let r = 0; r < ringRadii.length - 1; r++) {
        for (let i = 0; i < radialSegs; i++) {
          const a = r * stride + i;
          const b = (r + 1) * stride + i;
          const c = (r + 1) * stride + (i + 1);
          const d = r * stride + (i + 1);
          hIdx.push(a, c, b, a, d, c);
        }
      }
      const hillGeo = new BufferGeometry();
      hillGeo.setAttribute('position', new Float32BufferAttribute(hPos, 3));
      hillGeo.setAttribute('color', new Float32BufferAttribute(hCol, 3));
      hillGeo.setIndex(hIdx);
      hillGeo.computeVertexNormals();
      const hillMat = new MeshLambertMaterial({ vertexColors: true });
      const hillMesh = new Mesh(hillGeo, hillMat);
      hillMesh.frustumCulled = false;
      g.add(hillMesh);
    }

    // 2. Smooth 6-Column Asphalt Ribbon with Vertex-Colored Racing Groove & Mipmapped Grain (1 draw call)
    {
      const cols = 6; // -TRACK_HALF_WIDTH -> +TRACK_HALF_WIDTH
      const pos: number[] = [];
      const uvs: number[] = [];
      const vcol: number[] = [];
      const idx: number[] = [];

      const laneW = TRACK_HALF_WIDTH * 2;
      const vRepeatScale = 1 / 6.0;
      const tmpC = new Color();

      for (let i = 0; i <= SPLINE_SAMPLES; i++) {
        const si = i % SPLINE_SAMPLES;
        const cx = this.spX[si];
        const cz = this.spZ[si];
        const nx = this.nrmX[si];
        const nz = this.nrmZ[si];
        const opt = this.optOffset[si];
        const vCoord = (i / SPLINE_SAMPLES) * this.totalLength * vRepeatScale;

        for (let j = 0; j <= cols; j++) {
          const uFrac = j / cols;
          const lat = -TRACK_HALF_WIDTH + uFrac * laneW;
          pos.push(cx + nx * lat, 0.015, cz + nz * lat);
          uvs.push(uFrac * 2.5, vCoord);

          // Rubbered dark racing groove along optOffset
          const distOpt = Math.abs(lat - opt);
          const groove = Math.exp(-(distOpt * distOpt) / 6.5);
          const shade = 0.96 - groove * 0.18;
          tmpC.setRGB(shade, shade, shade * 1.01);
          vcol.push(tmpC.r, tmpC.g, tmpC.b);
        }
      }
      const stride = cols + 1;
      for (let i = 0; i < SPLINE_SAMPLES; i++) {
        for (let j = 0; j < cols; j++) {
          const a = i * stride + j;
          const b = (i + 1) * stride + j;
          const c = (i + 1) * stride + (j + 1);
          const d = i * stride + (j + 1);
          idx.push(a, d, c, a, c, b);
        }
      }
      const roadGeo = new BufferGeometry();
      roadGeo.setAttribute('position', new Float32BufferAttribute(pos, 3));
      roadGeo.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
      roadGeo.setAttribute('color', new Float32BufferAttribute(vcol, 3));
      roadGeo.setIndex(idx);
      roadGeo.computeVertexNormals();

      this.trackAsphaltMat = new MeshStandardMaterial({
        map: asphaltPack.map,
        normalMap: asphaltPack.normalMap,
        normalScale: new Vector2(0.30, 0.30),
        roughnessMap: asphaltPack.roughnessMap,
        vertexColors: true,
        roughness: 0.94,
        metalness: 0.0,
        envMapIntensity: 0.08,
      });
      const roadMesh = new Mesh(roadGeo, this.trackAsphaltMat);
      roadMesh.receiveShadow = true;
      g.add(roadMesh);
    }

    // 3. Gravel / Run-off Shoulder Ribbon outside Asphalt Edge (1 draw call)
    {
      const runoffGeos: BufferGeometry[] = [];
      for (const sgn of [-1, 1] as const) {
        const innerOff = TRACK_HALF_WIDTH - 0.1;
        const outerOff = RUNOFF_HALF_WIDTH + 0.55;
        const raw = this.buildSplineStripGeometry(innerOff * sgn, outerOff * sgn, 0.008, sgn > 0, 1.0);
        runoffGeos.push(prepForMerge(raw));
        raw.dispose();
      }
      const mergedRunoff = mergeGeometries(runoffGeos, false);
      runoffGeos.forEach((rg) => rg.dispose());
      if (mergedRunoff) {
        const runoffMat = new MeshStandardMaterial({
          color: 0x3b4048,
          map: asphaltPack.map,
          roughness: 0.96,
          metalness: 0.02,
          envMapIntensity: 0.06,
        });
        const runoffMesh = new Mesh(mergedRunoff, runoffMat);
        runoffMesh.receiveShadow = true;
        g.add(runoffMesh);
      }
    }

    // 4. Crisp White Track Edge Lines & Starting Grid Boxes (1 draw call)
    {
      const whiteGeos: BufferGeometry[] = [];
      for (const sgn of [-1, 1] as const) {
        const o0 = sgn * (TRACK_HALF_WIDTH - 0.36);
        const o1 = sgn * (TRACK_HALF_WIDTH - 0.14);
        const raw = this.buildSplineStripGeometry(Math.min(o0, o1), Math.max(o0, o1), 0.024, false, 1.0);
        whiteGeos.push(prepForMerge(raw));
        raw.dispose();
      }

      // 5 Staggered Starting Grid Boxes along Main Straight
      const m4 = new Matrix4();
      const q = new Quaternion();
      const e = new Euler();
      const s = new Vector3(1, 1, 1);
      const p = new Vector3();
      for (let slot = 0; slot < 5; slot++) {
        const pose = this.getStartingGridSlot(slot);
        const boxFrontZ = 2.4;
        const boxHalfW = 1.18;
        // Front bar & left/right sidelines
        const frontBar = new PlaneGeometry(boxHalfW * 2, 0.22);
        frontBar.rotateX(-Math.PI / 2);
        frontBar.translate(0, 0, boxFrontZ);
        const sideL = new PlaneGeometry(0.18, 1.6);
        sideL.rotateX(-Math.PI / 2);
        sideL.translate(-boxHalfW + 0.09, 0, boxFrontZ - 0.8);
        const sideR = new PlaneGeometry(0.18, 1.6);
        sideR.rotateX(-Math.PI / 2);
        sideR.translate(boxHalfW - 0.09, 0, boxFrontZ - 0.8);

        e.set(0, pose.yaw, 0);
        q.setFromEuler(e);
        p.set(pose.x, 0.026, pose.z);
        m4.compose(p, q, s);
        for (const piece of [frontBar, sideL, sideR]) {
          piece.applyMatrix4(m4);
          whiteGeos.push(prepForMerge(piece));
          piece.dispose();
        }
      }

      const mergedWhite = mergeGeometries(whiteGeos, false);
      whiteGeos.forEach((wg) => wg.dispose());
      if (mergedWhite) {
        const whiteMesh = new Mesh(
          mergedWhite,
          new MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.88, metalness: 0.0, envMapIntensity: 0.06 }),
        );
        whiteMesh.receiveShadow = true;
        g.add(whiteMesh);
      }
    }

    // 5. Red-and-White Serrated Apex Curbs on All Corners (1 draw call)
    {
      const curbTex = new CanvasTexture(makeApexCurbCanvas());
      curbTex.wrapS = curbTex.wrapT = RepeatWrapping;
      curbTex.colorSpace = SRGBColorSpace;
      curbTex.anisotropy = maxAniso;
      this.ownedTextures.push(curbTex);

      const pos: number[] = [];
      const uvs: number[] = [];
      const idx: number[] = [];
      const ds = this.totalLength / SPLINE_SAMPLES;
      const curbW = 1.28;

      const emitCurbRun = (startI: number, endI: number, sgn: number) => {
        const len = endI - startI;
        if (len < 3) return;
        const baseV = pos.length / 3;
        for (let k = 0; k <= len; k++) {
          const si = (startI + k + SPLINE_SAMPLES) % SPLINE_SAMPLES;
          const cx = this.spX[si];
          const cz = this.spZ[si];
          const nx = this.nrmX[si];
          const nz = this.nrmZ[si];
          const inOff = sgn * (TRACK_HALF_WIDTH - 0.12);
          const outOff = sgn * (TRACK_HALF_WIDTH - 0.12 + curbW);
          const v = (k * ds) / 2.2;
          // Slightly beveled inner & raised outer edge
          pos.push(cx + nx * inOff, 0.025, cz + nz * inOff);
          uvs.push(0, v);
          pos.push(cx + nx * outOff, 0.075, cz + nz * outOff);
          uvs.push(1, v);
        }
        for (let k = 0; k < len; k++) {
          const a = baseV + k * 2;
          const b = baseV + (k + 1) * 2;
          const c = b + 1;
          const d = a + 1;
          if (sgn > 0) idx.push(a, d, c, a, c, b);
          else idx.push(a, b, c, a, c, d);
        }
      };

      for (const sgn of [-1, 1] as const) {
        let runStart = -1;
        for (let i = 0; i < SPLINE_SAMPLES; i++) {
          const isInnerCorner = this.curv[i] * sgn > 0.0042;
          const nextCurv = this.curv[(i + 4) % SPLINE_SAMPLES] * sgn < -0.005;
          const isOuterExit = nextCurv && Math.abs(this.curv[i]) > 0.003;
          const active = isInnerCorner || isOuterExit;
          if (active && runStart < 0) runStart = i;
          else if (!active && runStart >= 0) {
            emitCurbRun(Math.max(0, runStart - 1), Math.min(SPLINE_SAMPLES - 1, i + 1), sgn);
            runStart = -1;
          }
        }
        if (runStart >= 0) {
          emitCurbRun(Math.max(0, runStart - 1), SPLINE_SAMPLES - 1, sgn);
        }
      }

      if (idx.length > 0) {
        const curbGeo = new BufferGeometry();
        curbGeo.setAttribute('position', new Float32BufferAttribute(pos, 3));
        curbGeo.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
        curbGeo.setIndex(idx);
        curbGeo.computeVertexNormals();
        const curbMesh = new Mesh(
          curbGeo,
          new MeshStandardMaterial({
            map: curbTex,
            roughness: 0.72,
            metalness: 0.05,
            side: DoubleSide,
            envMapIntensity: 0.14,
          }),
        );
        curbMesh.receiveShadow = true;
        g.add(curbMesh);
      }
    }

    // 6. Checkered Start/Finish Strip, Overhead Gantry & Braking Distance Marker Boards (150m/100m/50m)
    {
      const sfTex = new CanvasTexture(makeCheckerboardCanvas());
      sfTex.colorSpace = SRGBColorSpace;
      sfTex.wrapS = RepeatWrapping;
      sfTex.wrapT = RepeatWrapping;
      sfTex.repeat.set(8, 2);
      sfTex.anisotropy = maxAniso;
      this.ownedTextures.push(sfTex);

      const sfPlane = new PlaneGeometry(TRACK_HALF_WIDTH * 1.94, 2.2);
      sfPlane.rotateX(-Math.PI / 2);
      sfPlane.rotateY(Math.atan2(this.tanX[0], this.tanZ[0]));
      sfPlane.translate(this.spX[0], 0.028, this.spZ[0]);
      const sfMesh = new Mesh(
        sfPlane,
        new MeshStandardMaterial({ map: sfTex, roughness: 0.85, metalness: 0.05 }),
      );
      sfMesh.receiveShadow = true;
      g.add(sfMesh);

      // Overhead Start/Finish Gantry + Pit Lane Wall Structure
      const gantrySteelGeos: BufferGeometry[] = [];
      const gantryYaw = Math.atan2(this.tanX[0], this.tanZ[0]);
      const gQuat = new Quaternion().setFromEuler(new Euler(0, gantryYaw, 0));
      const gMat = new Matrix4();
      const pushGantryBox = (lx: number, ly: number, lz: number, sx: number, sy: number, sz: number) => {
        const b = new BoxGeometry(sx, sy, sz);
        const wp = new Vector3(lx, ly, lz).applyQuaternion(gQuat).add(new Vector3(this.spX[0], 0, this.spZ[0]));
        gMat.compose(wp, gQuat, new Vector3(1, 1, 1));
        gantrySteelGeos.push(prepForMerge(b, gMat));
        b.dispose();
      };

      const spanHalf = BARRIER_OFFSET + 0.5;
      pushGantryBox(-spanHalf, 3.3, 0, 0.55, 6.6, 0.65);
      pushGantryBox(spanHalf, 3.3, 0, 0.55, 6.6, 0.65);
      pushGantryBox(0, 6.45, 0, spanHalf * 2 + 0.9, 0.72, 0.75);

      // Concrete Pit Wall & Pit Canopy beside the Main Straight (-X outer side)
      const pitWallGeo = new BoxGeometry(0.48, 1.15, 110);
      pitWallGeo.translate(-BARRIER_OFFSET - 0.5, 0.575, 12);
      gantrySteelGeos.push(prepForMerge(pitWallGeo));
      pitWallGeo.dispose();
      const pitCanopyRoof = new BoxGeometry(6.8, 0.28, 76);
      pitCanopyRoof.translate(-BARRIER_OFFSET - 4.6, 4.4, 16);
      gantrySteelGeos.push(prepForMerge(pitCanopyRoof));
      pitCanopyRoof.dispose();
      for (let pz = -18; pz <= 48; pz += 16.5) {
        const col = new BoxGeometry(0.32, 4.4, 0.32);
        col.translate(-BARRIER_OFFSET - 7.6, 2.2, pz);
        gantrySteelGeos.push(prepForMerge(col));
        col.dispose();
      }

      const gantrySteel = mergeGeometries(gantrySteelGeos, false);
      gantrySteelGeos.forEach((gg) => gg.dispose());
      if (gantrySteel) {
        const steelMesh = new Mesh(
          gantrySteel,
          new MeshStandardMaterial({ color: 0x334155, metalness: 0.72, roughness: 0.38 }),
        );
        steelMesh.castShadow = !lowSpec;
        steelMesh.receiveShadow = true;
        g.add(steelMesh);
      }

      // Start/Finish Banner & 150m / 100m / 50m Braking Marker Boards Atlas (1 draw call)
      const signAtlasTex = new CanvasTexture(makeRaceSignAtlasCanvas());
      signAtlasTex.colorSpace = SRGBColorSpace;
      signAtlasTex.anisotropy = maxAniso;
      this.ownedTextures.push(signAtlasTex);

      const signGeos: BufferGeometry[] = [];
      // Overhead GP banner front + back
      const addGantrySign = (rotY: number, zOff: number) => {
        const pl = new PlaneGeometry(13.5, 1.45);
        // UV quadrant top half (cell 0: Start/Finish banner)
        const uv = pl.getAttribute('uv');
        uv.setXY(0, 0.01, 0.99);
        uv.setXY(1, 0.99, 0.99);
        uv.setXY(2, 0.01, 0.52);
        uv.setXY(3, 0.99, 0.52);
        pl.rotateY(rotY);
        const wp = new Vector3(0, 6.45, zOff).applyQuaternion(gQuat).add(new Vector3(this.spX[0], 0, this.spZ[0]));
        gMat.compose(wp, gQuat, new Vector3(1, 1, 1));
        signGeos.push(prepForMerge(pl, gMat));
        pl.dispose();
      };
      addGantrySign(Math.PI, -0.40);
      addGantrySign(0, 0.40);

      // Braking Distance Marker Boards (150m, 100m, 50m) before major braking zones
      const brakingApexIndices: number[] = [];
      for (let i = 0; i < SPLINE_SAMPLES; i++) {
        const prevSpd = this.targetSpeed[(i - 2 + SPLINE_SAMPLES) % SPLINE_SAMPLES];
        const nextSpd = this.targetSpeed[(i + 2) % SPLINE_SAMPLES];
        if (this.targetSpeed[i] < 29 && prevSpd > this.targetSpeed[i] && nextSpd >= this.targetSpeed[i] - 0.1) {
          if (brakingApexIndices.every((idxPrev) => Math.abs(idxPrev - i) > 28)) {
            brakingApexIndices.push(i);
          }
        }
      }

      const ds = this.totalLength / SPLINE_SAMPLES;
      const postGeos: BufferGeometry[] = [];
      const boardDists: [number, number][] = [
        [150, 1], // cell 1: 150m
        [100, 2], // cell 2: 100m
        [50, 3],  // cell 3: 50m
      ];

      for (const apexIdx of brakingApexIndices) {
        const sideSign = this.curv[apexIdx] > 0 ? -1 : 1; // place on outer approach shoulder
        for (const [meters, cell] of boardDists) {
          const stepsBack = Math.round(meters / ds);
          const bi = ((apexIdx - stepsBack) % SPLINE_SAMPLES + SPLINE_SAMPLES) % SPLINE_SAMPLES;
          const bx = this.spX[bi] + this.nrmX[bi] * sideSign * (BARRIER_OFFSET - 0.45);
          const bz = this.spZ[bi] + this.nrmZ[bi] * sideSign * (BARRIER_OFFSET - 0.45);
          const bYaw = Math.atan2(this.tanX[bi], this.tanZ[bi]);
          const bQ = new Quaternion().setFromEuler(new Euler(0, bYaw, 0));

          const post = new BoxGeometry(0.10, 1.85, 0.10);
          gMat.compose(new Vector3(bx, 0.92, bz), bQ, new Vector3(1, 1, 1));
          postGeos.push(prepForMerge(post, gMat));
          post.dispose();

          const brd = new PlaneGeometry(1.15, 0.82);
          const u0 = (cell - 1) / 3 + 0.01;
          const u1 = cell / 3 - 0.01;
          const uv = brd.getAttribute('uv');
          uv.setXY(0, u0, 0.48);
          uv.setXY(1, u1, 0.48);
          uv.setXY(2, u0, 0.02);
          uv.setXY(3, u1, 0.02);
          // Face oncoming cars (approaching from behind -> rotateY PI)
          brd.rotateY(Math.PI);
          gMat.compose(new Vector3(bx, 1.55, bz), bQ, new Vector3(1, 1, 1));
          signGeos.push(prepForMerge(brd, gMat));
          brd.dispose();
        }
      }

      if (signGeos.length > 0) {
        const mergedSigns = mergeGeometries(signGeos, false);
        signGeos.forEach((sg) => sg.dispose());
        if (mergedSigns) {
          const signMesh = new Mesh(
            mergedSigns,
            new MeshBasicMaterial({ map: signAtlasTex, toneMapped: false, side: DoubleSide }),
          );
          g.add(signMesh);
        }
      }

      // 5 Start Lights Pods under gantry
      const lightGeo = new CylinderGeometry(0.16, 0.16, 0.12, 12);
      lightGeo.rotateX(Math.PI / 2);
      const redPods: BufferGeometry[] = [];
      for (let lp = -2; lp <= 2; lp++) {
        const clone = lightGeo.clone();
        const wp = new Vector3(lp * 0.65, 5.75, -0.35).applyQuaternion(gQuat).add(new Vector3(this.spX[0], 0, this.spZ[0]));
        gMat.compose(wp, gQuat, new Vector3(1, 1, 1));
        redPods.push(prepForMerge(clone, gMat));
        clone.dispose();
      }
      lightGeo.dispose();
      const mergedPods = mergeGeometries(redPods, false);
      redPods.forEach((rp) => rp.dispose());
      if (mergedPods) {
        const podMesh = new Mesh(
          mergedPods,
          new MeshBasicMaterial({ color: 0x22c55e, toneMapped: false }),
        );
        g.add(podMesh);
      }

      if (postGeos.length > 0) {
        const mergedPosts = mergeGeometries(postGeos, false);
        postGeos.forEach((pg) => pg.dispose());
        if (mergedPosts) {
          g.add(new Mesh(mergedPosts, new MeshLambertMaterial({ color: 0x64748b })));
        }
      }
    }

    // 7. Continuous Steel Armco Guardrails (merged static) + GPU Instanced Support Posts
    {
      const railPos: number[] = [];
      const railUvs: number[] = [];
      const railIdx: number[] = [];
      const postMats: Matrix4[] = [];
      const m4 = new Matrix4();
      const q = new Quaternion();
      const e = new Euler();
      const s = new Vector3(1, 1, 1);

      for (const sgn of [-1, 1] as const) {
        const baseV = railPos.length / 3;
        for (let i = 0; i <= SPLINE_SAMPLES; i++) {
          const si = i % SPLINE_SAMPLES;
          const rx = this.spX[si] + this.nrmX[si] * sgn * BARRIER_OFFSET;
          const rz = this.spZ[si] + this.nrmZ[si] * sgn * BARRIER_OFFSET;
          railPos.push(rx, 0.36, rz, rx, 0.78, rz);
          railUvs.push(i * 0.5, 0, i * 0.5, 1);

          if (i < SPLINE_SAMPLES && (i & 1) === 0) {
            const yaw = Math.atan2(this.tanX[si], this.tanZ[si]);
            e.set(0, yaw, 0);
            q.setFromEuler(e);
            m4.compose(new Vector3(rx + this.nrmX[si] * sgn * 0.16, 0.45, rz + this.nrmZ[si] * sgn * 0.16), q, s);
            postMats.push(m4.clone());
          }
        }
        for (let i = 0; i < SPLINE_SAMPLES; i++) {
          const a = baseV + i * 2;
          const b = baseV + (i + 1) * 2;
          const c = b + 1;
          const d = a + 1;
          railIdx.push(a, b, c, a, c, d);
        }
      }
      const railGeo = new BufferGeometry();
      railGeo.setAttribute('position', new Float32BufferAttribute(railPos, 3));
      railGeo.setAttribute('uv', new Float32BufferAttribute(railUvs, 2));
      railGeo.setIndex(railIdx);
      railGeo.computeVertexNormals();
      const railMat = new MeshStandardMaterial({
        color: 0x94a3b8,
        map: concretePack.map,
        metalness: 0.78,
        roughness: 0.36,
        side: DoubleSide,
      });
      const railMesh = new Mesh(railGeo, railMat);
      railMesh.receiveShadow = true;
      g.add(railMesh);

      if (postMats.length > 0) {
        const postInst = new InstancedMesh(
          new BoxGeometry(0.14, 0.90, 0.16),
          new MeshLambertMaterial({ color: 0x475569 }),
          postMats.length,
        );
        for (let i = 0; i < postMats.length; i++) postInst.setMatrixAt(i, postMats[i]);
        postInst.receiveShadow = true;
        postInst.frustumCulled = true;
        postInst.computeBoundingSphere();
        g.add(postInst);
      }
    }

    // 8. Red & White Corner Tire Barrier Stacks (1 InstancedMesh) + Trackside Floodlight Poles (2 InstancedMeshes)
    {
      const tyreMats: Matrix4[] = [];
      const tyreColors: Color[] = [];
      const poleMats: Matrix4[] = [];
      const headMats: Matrix4[] = [];
      const m4 = new Matrix4();
      const q = new Quaternion();
      const e = new Euler();
      const s = new Vector3(1, 1, 1);

      for (let i = 0; i < SPLINE_SAMPLES; i++) {
        // Tire stacks on outer apex run-off of strong bends
        if (Math.abs(this.curv[i]) > 0.0062 && i % 2 === 0) {
          const outerSgn = this.curv[i] > 0 ? -1 : 1;
          const tx = this.spX[i] + this.nrmX[i] * outerSgn * (BARRIER_OFFSET - 0.58);
          const tz = this.spZ[i] + this.nrmZ[i] * outerSgn * (BARRIER_OFFSET - 0.58);
          const col = ((i >> 1) & 1) === 0 ? new Color(0xdc2626) : new Color(0xf8fafc);
          for (let lvl = 0; lvl < 2; lvl++) {
            m4.makeTranslation(tx, 0.17 + lvl * 0.32, tz);
            tyreMats.push(m4.clone());
            tyreColors.push(col);
          }
        }

        // Tall trackside light poles every 16 spline segments (~73 m)
        if (i % 16 === 0) {
          const pSgn = ((i / 16) & 1) === 0 ? 1 : -1;
          const px = this.spX[i] + this.nrmX[i] * pSgn * (BARRIER_OFFSET + 1.25);
          const pz = this.spZ[i] + this.nrmZ[i] * pSgn * (BARRIER_OFFSET + 1.25);
          const pYaw = Math.atan2(this.nrmX[i] * -pSgn, this.nrmZ[i] * -pSgn);
          e.set(0, pYaw, 0);
          q.setFromEuler(e);
          m4.compose(new Vector3(px, 4.2, pz), q, s);
          poleMats.push(m4.clone());

          const hx = px + this.nrmX[i] * -pSgn * 0.95;
          const hz = pz + this.nrmZ[i] * -pSgn * 0.95;
          m4.compose(new Vector3(hx, 8.35, hz), q, s);
          headMats.push(m4.clone());
        }
      }

      if (tyreMats.length > 0) {
        const tyreGeo = new TorusGeometry(0.32, 0.13, 8, 14);
        tyreGeo.rotateX(Math.PI / 2);
        const tyreInst = new InstancedMesh(
          tyreGeo,
          new MeshLambertMaterial({ color: 0xffffff }),
          tyreMats.length,
        );
        for (let i = 0; i < tyreMats.length; i++) {
          tyreInst.setMatrixAt(i, tyreMats[i]);
          tyreInst.setColorAt(i, tyreColors[i]);
        }
        if (tyreInst.instanceColor) tyreInst.instanceColor.needsUpdate = true;
        tyreInst.receiveShadow = true;
        tyreInst.frustumCulled = true;
        tyreInst.computeBoundingSphere();
        g.add(tyreInst);
      }

      if (poleMats.length > 0) {
        const poleInst = new InstancedMesh(
          new CylinderGeometry(0.10, 0.14, 8.4, 8),
          new MeshLambertMaterial({ color: 0x64748b }),
          poleMats.length,
        );
        for (let i = 0; i < poleMats.length; i++) poleInst.setMatrixAt(i, poleMats[i]);
        poleInst.frustumCulled = true;
        poleInst.computeBoundingSphere();
        g.add(poleInst);

        this.lampHeadMat = new MeshLambertMaterial({
          color: 0x334155,
          emissive: 0xffe4b5,
          emissiveIntensity: 0.08,
        });
        const headInst = new InstancedMesh(
          new BoxGeometry(0.75, 0.16, 1.5),
          this.lampHeadMat,
          headMats.length,
        );
        for (let i = 0; i < headMats.length; i++) headInst.setMatrixAt(i, headMats[i]);
        headInst.frustumCulled = true;
        headInst.computeBoundingSphere();
        g.add(headInst);
      }
    }

    // 9. Modern GP Main Grandstand, Race Control Tower & InstancedMesh Trackside Conifer Trees (4 draw calls total)
    {
      const archGeos: BufferGeometry[] = [];
      const glassGeos: BufferGeometry[] = [];
      const pushBox = (arr: BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0) => {
        const b = new BoxGeometry(sx, sy, sz);
        if (rx !== 0) b.rotateZ(rx);
        b.translate(x, y, z);
        arr.push(prepForMerge(b));
        b.dispose();
      };

      // Main Grandstand along East (+X) side of Start/Finish Straight
      const gsX = BARRIER_OFFSET + 13.5;
      for (let tier = 0; tier < 5; tier++) {
        pushBox(archGeos, gsX + tier * 2.1, 1.4 + tier * 1.15, 10, 2.0, 1.0, 96);
      }
      // Grandstand back wall & cantilevered motorsport roof
      pushBox(archGeos, gsX + 10.6, 5.8, 10, 0.7, 11.6, 98);
      pushBox(archGeos, gsX + 4.8, 12.2, 10, 13.5, 0.45, 98, -0.09);
      for (let pz = -34; pz <= 54; pz += 14.5) {
        pushBox(archGeos, gsX + 9.8, 6.2, pz, 0.45, 12.0, 0.45);
      }
      // VIP Glass Skybox along top of Grandstand
      pushBox(glassGeos, gsX + 8.6, 9.2, 10, 2.4, 2.8, 86);

      // Modern Race Control Tower on West (-X) Pit Complex
      const rcX = -BARRIER_OFFSET - 9.5;
      pushBox(archGeos, rcX, 5.5, 22, 6.4, 11.0, 12.0);
      pushBox(archGeos, rcX, 11.6, 22, 7.6, 0.55, 13.5);
      pushBox(glassGeos, rcX + 2.8, 8.8, 22, 1.2, 3.2, 11.2);

      // Paved Paddock Apron behind Pit Lane
      const paddock = new BoxGeometry(22, 0.06, 132);
      paddock.translate(-BARRIER_OFFSET - 13.5, 0.03, 12);
      archGeos.push(prepForMerge(paddock));
      paddock.dispose();

      const mergedArch = mergeGeometries(archGeos, false);
      archGeos.forEach((ag) => ag.dispose());
      if (mergedArch) {
        const archMesh = new Mesh(
          mergedArch,
          new MeshStandardMaterial({
            color: 0x2b3441,
            map: concretePack.map,
            roughness: 0.78,
            metalness: 0.22,
          }),
        );
        archMesh.receiveShadow = true;
        g.add(archMesh);
      }

      const mergedGlass = mergeGeometries(glassGeos, false);
      glassGeos.forEach((gg) => gg.dispose());
      if (mergedGlass) {
        const glassMesh = new Mesh(
          mergedGlass,
          new MeshStandardMaterial({
            color: 0x0f172a,
            roughness: 0.14,
            metalness: 0.85,
            envMapIntensity: 1.4,
          }),
        );
        g.add(glassMesh);
      }

      // Instanced Trackside Cypress / Pine Trees framing the circuit & corners (2 draw calls total)
      const trunkMats: Matrix4[] = [];
      const foliageMats: Matrix4[] = [];
      const foliageColors: Color[] = [];
      const m4 = new Matrix4();
      const q = new Quaternion();
      const sVec = new Vector3();
      const pVec = new Vector3();
      let tSeed = 4242;
      const tRnd = () => ((tSeed = (tSeed * 16807) % 2147483647) / 2147483647);

      const treeStep = lowSpec ? 9 : 6;
      for (let i = 0; i < SPLINE_SAMPLES; i += treeStep) {
        // Skip directly in front of main straight grandstand & pit lane
        if (Math.abs(this.spX[i]) < 24 && this.spZ[i] > -55 && this.spZ[i] < 85) continue;
        for (const sgn of [-1, 1] as const) {
          if (tRnd() < 0.35) continue;
          const distOut = BARRIER_OFFSET + 8.5 + tRnd() * 24.0;
          const tx = this.spX[i] + this.nrmX[i] * sgn * distOut;
          const tz = this.spZ[i] + this.nrmZ[i] * sgn * distOut;
          // Ensure tree is not accidentally inside another nearby track loop
          let tooClose = false;
          for (let k = 0; k < SPLINE_SAMPLES; k += 12) {
            const dx = tx - this.spX[k];
            const dz = tz - this.spZ[k];
            if (dx * dx + dz * dz < (BARRIER_OFFSET + 4.5) * (BARRIER_OFFSET + 4.5)) {
              tooClose = true;
              break;
            }
          }
          if (tooClose) continue;
          const hScale = 0.8 + tRnd() * 0.85;
          const wScale = 0.85 + tRnd() * 0.45;
          pVec.set(tx, 1.35 * hScale, tz);
          sVec.set(wScale, hScale, wScale);
          m4.compose(pVec, q, sVec);
          trunkMats.push(m4.clone());

          pVec.set(tx, 4.4 * hScale, tz);
          sVec.set(wScale, hScale, wScale);
          m4.compose(pVec, q, sVec);
          foliageMats.push(m4.clone());
          const shade = 0.72 + tRnd() * 0.35;
          foliageColors.push(new Color(0.16 * shade, 0.25 * shade, 0.17 * shade));
        }
      }

      if (trunkMats.length > 0) {
        const trunkInst = new InstancedMesh(
          new CylinderGeometry(0.16, 0.24, 2.7, 6),
          new MeshLambertMaterial({ color: 0x3b2f26 }),
          trunkMats.length,
        );
        for (let i = 0; i < trunkMats.length; i++) trunkInst.setMatrixAt(i, trunkMats[i]);
        trunkInst.frustumCulled = true;
        trunkInst.computeBoundingSphere();
        g.add(trunkInst);

        const foliageInst = new InstancedMesh(
          new CylinderGeometry(0.18, 1.75, 5.4, 7),
          new MeshLambertMaterial({ color: 0xffffff }),
          foliageMats.length,
        );
        for (let i = 0; i < foliageMats.length; i++) {
          foliageInst.setMatrixAt(i, foliageMats[i]);
          foliageInst.setColorAt(i, foliageColors[i]);
        }
        if (foliageInst.instanceColor) foliageInst.instanceColor.needsUpdate = true;
        foliageInst.frustumCulled = true;
        foliageInst.computeBoundingSphere();
        g.add(foliageInst);
      }
    }
  }

  private buildSplineStripGeometry(
    lat0: number,
    lat1: number,
    y: number,
    flipWinding: boolean,
    uvScale: number,
  ): BufferGeometry {
    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    const ds = this.totalLength / SPLINE_SAMPLES;

    for (let i = 0; i <= SPLINE_SAMPLES; i++) {
      const si = i % SPLINE_SAMPLES;
      const cx = this.spX[si];
      const cz = this.spZ[si];
      const nx = this.nrmX[si];
      const nz = this.nrmZ[si];
      const v = (i * ds) / Math.max(0.5, 4.0 * uvScale);
      pos.push(cx + nx * lat0, y, cz + nz * lat0);
      uvs.push(0, v);
      pos.push(cx + nx * lat1, y, cz + nz * lat1);
      uvs.push(1, v);
    }
    for (let i = 0; i < SPLINE_SAMPLES; i++) {
      const a = i * 2;
      const b = (i + 1) * 2;
      const c = b + 1;
      const d = a + 1;
      if (flipWinding) idx.push(a, b, c, a, c, d);
      else idx.push(a, d, c, a, c, b);
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  dispose(): void {
    for (let i = 0; i < this.ownedTextures.length; i++) {
      this.ownedTextures[i].dispose();
    }
    this.ownedTextures.length = 0;

    this.group.traverse((obj) => {
      const m = obj as Mesh;
      if (!m.isMesh) return;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (let i = 0; i < mats.length; i++) {
        const sm = mats[i] as MeshStandardMaterial;
        const texs = [sm.map, sm.normalMap, sm.roughnessMap];
        for (let k = 0; k < texs.length; k++) {
          const tx = texs[k];
          if (tx && !isSharedProceduralTexture(tx)) tx.dispose();
        }
        sm.dispose();
      }
    });
    this.group.clear();
  }
}

function prepForMerge(geo: BufferGeometry, mat4?: Matrix4): BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (mat4) g.applyMatrix4(mat4);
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

function makeGrassNoiseCanvas(size: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  let seed = 7331;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const twoPi = Math.PI * 2;
  for (let y = 0; y < size; y++) {
    const ny = (y / size) * twoPi;
    for (let x = 0; x < size; x++) {
      const nx = (x / size) * twoPi;
      // Seamless multi-frequency organic variation (desaturated dry earth, gravel & muted European turf — zero flat green)
      const macro =
        Math.sin(nx * 2 + ny) * 0.45 +
        Math.cos(nx - ny * 2) * 0.35 +
        Math.sin((nx + ny) * 4) * 0.20;
      const micro = (rnd() - 0.5) * 22;
      const idx = (y * size + x) * 4;
      const r = 74 + macro * 13 + micro * 0.85;
      const g = 78 + macro * 11 + micro * 0.85;
      const b = 64 + macro * 9 + micro * 0.75;
      img.data[idx] = Math.max(20, Math.min(255, r));
      img.data[idx + 1] = Math.max(20, Math.min(255, g));
      img.data[idx + 2] = Math.max(20, Math.min(255, b));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function makeApexCurbCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 64, 64, 64);
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillRect(0, 0, 6, 128);
  return c;
}

function makeCheckerboardCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const cell = 32;
  for (let r = 0; r < 4; r++) {
    for (let k = 0; k < 4; k++) {
      ctx.fillStyle = (r + k) % 2 === 0 ? '#f8fafc' : '#09090b';
      ctx.fillRect(k * cell, r * cell, cell, cell);
    }
  }
  return c;
}

function makeRaceSignAtlasCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;

  // Top half: Start / Finish Gantry Banner
  ctx.fillStyle = '#09090b';
  ctx.fillRect(0, 0, 512, 128);
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, 0, 512, 10);
  ctx.fillRect(0, 118, 512, 10);
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 34px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('FLEXWEB GP CIRCUIT · START / FINISH', 256, 64);

  // Bottom half (3 cells): 150m, 100m, 50m braking marker boards
  const labels = [
    { txt: '150', bg: '#065f46', accent: '#34d399' },
    { txt: '100', bg: '#78350f', accent: '#fbbf24' },
    { txt: '50', bg: '#7f1d1d', accent: '#f87171' },
  ];
  const cellW = 512 / 3;
  for (let i = 0; i < 3; i++) {
    const x0 = i * cellW;
    ctx.fillStyle = '#09090b';
    ctx.fillRect(x0 + 4, 132, cellW - 8, 120);
    ctx.fillStyle = labels[i].bg;
    ctx.fillRect(x0 + 8, 136, cellW - 16, 112);
    ctx.strokeStyle = labels[i].accent;
    ctx.lineWidth = 4;
    ctx.strokeRect(x0 + 10, 138, cellW - 20, 108);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 54px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(labels[i].txt, x0 + cellW * 0.5, 194);
  }
  return c;
}
