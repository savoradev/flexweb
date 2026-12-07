import { TypedArrayPool } from './MemoryGuard';

/**
 * SoftBodySolver (JBeam High-Frequency Float32 SoA Architecture)
 * --------------------------------------------------------------
 * High-frequency (10–12 substeps/frame) node-and-beam soft-body physics solver
 * modeled after BeamNG.drive's JBeam architecture:
 *
 *  - Pure contiguous Float32Array Structure-of-Arrays (SoA) layout for L1/L2 CPU
 *    cache throughput and strictly zero heap allocations inside `step()`.
 *  - Symplectic Euler + stabilized XPBD/Verlet position projection with per-substep
 *    velocity and impulse clamping (`maxSubstepSpeed = 96 m/s`), eliminating numerical
 *    explosions or "jelly" oscillations even on 250–320 km/h impacts.
 *  - True 3-state JBeam beams (`BEAM_STATE_ELASTIC`, `BEAM_STATE_PLASTIC`,
 *    `BEAM_STATE_BROKEN`) parameterized by `beamSpring`, `beamDamp`, `beamDeform`,
 *    and `beamStrength` with accordion crumple-zone buckling.
 *  - Surface Collision Triangles (`coltris`) preventing thin poles, barrier corners,
 *    and detached parts from clipping between lattice nodes.
 *  - O(1) Spatial Hash Grid broadphase support + progressive crusher rollers & pendulums.
 */

export const enum Zone {
  Cabin = 0,
  Longeron = 1,
  Crumple = 2,
  Fender = 3,
  Hood = 4,
  Trunk = 5,
  Bumper = 6,
  Hinge = 7,
  Latch = 8,
  Suspension = 9,
  EngineSubframe = 10,
}
export const ZONE_COUNT = 11;
export const ZONE_NAMES = [
  'Cabin',
  'Longerons',
  'Crumple',
  'Fenders',
  'Hood',
  'Trunk',
  'Bumpers',
  'Hinges',
  'Latches',
  'Suspension',
  'EngineSubframe',
];

export const BEAM_STATE_ELASTIC = 0;
export const BEAM_STATE_PLASTIC = 1;
export const BEAM_STATE_BROKEN = 2;

export interface ZoneParams {
  spring: number;           // beamSpring (N/m)
  damp: number;             // beamDamp (N*s/m)
  plasticThreshold: number; // elastic strain before permanent plastic deformation (beamDeform = k * threshold * L0)
  hardening: number;        // work-hardening growth per unit plastic strain
  breakStrain: number;      // strain threshold for clean structural break (0 = unbreakable)
}

/**
 * Realistic 4-tier JBeam stiffness hierarchy:
 *  1. Survival Cell (Cabin) & Rigid Engine Subframe >>
 *  2. Longerons & Triangulated Suspension >>
 *  3. Front/Rear Accordion Crumple Zones & Bumpers >>
 *  4. Outer Sheet-Metal (Fenders, Doors, Hood) + Hinges & Latches.
 */
export const DEFAULT_ZONES: ZoneParams[] = [
  /* 0: Cabin          */ { spring: 9.5e6, damp: 11000, plasticThreshold: 0.036, hardening: 0.55, breakStrain: 0 },
  /* 1: Longeron       */ { spring: 4.8e6, damp: 6200, plasticThreshold: 0.020, hardening: 0.35, breakStrain: 0 },
  /* 2: Crumple        */ { spring: 1.45e6, damp: 3400, plasticThreshold: 0.010, hardening: 0.16, breakStrain: 0 },
  /* 3: Fender         */ { spring: 1.05e6, damp: 2800, plasticThreshold: 0.010, hardening: 0.16, breakStrain: 0 },
  /* 4: Hood           */ { spring: 9.5e5, damp: 3200, plasticThreshold: 0.011, hardening: 0.18, breakStrain: 0 },
  /* 5: Trunk          */ { spring: 1.65e6, damp: 4800, plasticThreshold: 0.018, hardening: 0.25, breakStrain: 0 },
  /* 6: Bumper         */ { spring: 1.15e6, damp: 3600, plasticThreshold: 0.010, hardening: 0.18, breakStrain: 0 },
  /* 7: Hinge          */ { spring: 3.2e6, damp: 4500, plasticThreshold: 0.065, hardening: 0.0, breakStrain: 0.55 },
  /* 8: Latch          */ { spring: 1.35e6, damp: 3200, plasticThreshold: 0.045, hardening: 0.0, breakStrain: 0.24 },
  /* 9: Suspension     */ { spring: 5.5e6, damp: 5400, plasticThreshold: 0.052, hardening: 0.80, breakStrain: 0.38 },
  /* 10: EngineSubframe*/ { spring: 1.15e7, damp: 12500, plasticThreshold: 0.090, hardening: 1.00, breakStrain: 0 },
];

export const BEAM_BROKEN = 1;
export const BEAM_COLLIDE = 2;
export const BEAM_BREAKABLE = 4;
export const BEAM_HOOD_LONG = 8;
export const BEAM_UNBREAKABLE = 16;

export interface GroundSample { h: number; nx: number; ny: number; nz: number; mu: number; }

export const BOX_STRIDE = 13;
export const CYL_STRIDE = 6;
/** Roller stride: cx, cy, cz, halfW, radius, surfaceVz, minGapY */
export const ROLLER_STRIDE = 7;

/** World collision interface consumed by SoftBodySolver (implemented by CrashArena). */
export interface CollisionWorld {
  groundAt(x: number, z: number, out: GroundSample, refY?: number): void;
  readonly boxes: Float32Array | Float64Array;
  readonly boxCount: number;
  readonly cyls: Float32Array | Float64Array;
  readonly cylCount: number;
  readonly rollers?: Float32Array;
  readonly rollerCount?: number;
  readonly pressBoxIndex?: number;
  isPressBox?(boxIdx: number): boolean;
  /** Optional kinematic velocity query (vx, vy, vz) for pendulum hammers & moving obstacles. */
  getBoxVelocity?(boxIdx: number, outVel: Float32Array): boolean;
  /** O(1) Spatial Hash Grid broadphase hooks for 2 km × 2 km maps. */
  queryBoxes?(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number;
  queryCyls?(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number;
}

export interface SubstepForceProvider {
  /** Write external forces into solver.fx/fy/fz for this substep. */
  applySubstepForces(h: number): void;
}

export interface SolverBuildNode {
  x: number;
  y: number;
  z: number;
  mass: number;
  radius: number;
  group: number;
  friction: number;
}

export interface SolverBuildBeam {
  a: number;
  b: number;
  zone: Zone;
  flags: number;
  springScale?: number;
  dampScale?: number;
  plasticScale?: number;
  strengthScale?: number;
}

export interface SolverBuildColtri {
  a: number;
  b: number;
  c: number;
}

export class SoftBodySolver {
  readonly nodeCount: number;
  readonly beamCount: number;
  readonly coltriCount: number;
  readonly pool = new TypedArrayPool();

  /** High-frequency JBeam substep count (10 on 4 GB RAM tablets, 12 on desktop). */
  substeps = 12;
  iterations = 1;
  gravity = -9.81;
  restitution = 0.004;
  minRatio = 0.46;
  minRatioBumper = 0.80;
  minRatioEngine = 0.88;
  maxRatio = 1.32;
  airDamping = 0.014;
  /** Per-substep velocity ceiling (~345 km/h) preventing numerical blowup on extreme crashes. */
  maxSubstepSpeed = 96.0;
  zones: ZoneParams[];

  // ---- Contiguous Float32Array Node SoA ----
  readonly px: Float32Array; readonly py: Float32Array; readonly pz: Float32Array;
  readonly qx: Float32Array; readonly qy: Float32Array; readonly qz: Float32Array; // substep start
  readonly sx: Float32Array; readonly sy: Float32Array; readonly sz: Float32Array; // frame start (render interp)
  readonly vx: Float32Array; readonly vy: Float32Array; readonly vz: Float32Array;
  readonly fx: Float32Array; readonly fy: Float32Array; readonly fz: Float32Array;
  readonly mass: Float32Array; readonly invMass: Float32Array;
  readonly radius: Float32Array; readonly friction: Float32Array;
  readonly group: Uint8Array;
  /** 0 = attached/hinged soft-body node, 1 = active detached debris, 2 = sleeping detached debris */
  readonly nodeDetached: Uint8Array;

  // ---- Contacts (per node, per substep) ----
  readonly cnx: Float32Array; readonly cny: Float32Array; readonly cnz: Float32Array;
  readonly cvn: Float32Array; readonly cHit: Uint8Array; readonly cObstacle: Uint8Array;

  // ---- Contiguous Float32Array JBeam Beam SoA ----
  readonly beamA: Uint16Array; readonly beamB: Uint16Array;
  readonly restLength: Float32Array; readonly restLength0: Float32Array;
  /** Aliases kept for zero-copy compatibility with vehicle telemetry & snapshots. */
  readonly rest: Float32Array; readonly rest0: Float32Array;
  readonly beamSpring: Float32Array;
  readonly beamDamp: Float32Array; readonly damp: Float32Array;
  readonly beamDeform: Float32Array; readonly beamDeform0: Float32Array;
  readonly beamStrength: Float32Array;
  readonly compliance: Float32Array;
  readonly compDamp: Float32Array;
  readonly invRest0: Float32Array;
  readonly minLen: Float32Array;
  readonly maxLen: Float32Array;
  readonly yieldStrain: Float32Array; readonly yieldStrain0: Float32Array;
  readonly hardening: Float32Array; readonly breakStrain: Float32Array;
  readonly lambda: Float32Array;
  /** 3-state JBeam state per beam: 0 = ELASTIC, 1 = PLASTIC, 2 = BROKEN */
  readonly beamState: Uint8Array;
  readonly flags: Uint8Array; readonly flags0: Uint8Array;
  readonly zone: Uint8Array;

  // ---- Surface Collision Triangles (coltris — anti-clipping) ----
  readonly coltriA: Uint16Array;
  readonly coltriB: Uint16Array;
  readonly coltriC: Uint16Array;

  // ---- Telemetry ----
  readonly zoneDamage: Float32Array;
  readonly zoneCapacity: Float32Array;
  plasticWork = 0;
  peakImpact = 0;
  lastImpact = 0;
  brokenThisStep = 0;
  nanResets = 0;

  forceProvider: SubstepForceProvider | null = null;
  world: CollisionWorld | null = null;

  // Pre-allocated broadphase & scratch buffers
  private readonly activeBoxes: Int32Array;
  private readonly activeBoxIsPress: Uint8Array;
  private readonly activeCyls: Int32Array;
  private readonly boxCornersX: Float32Array;
  private readonly boxCornersZ: Float32Array;
  private readonly boxCornerY1: Float32Array;
  private boxCornerCount = 0;
  private activeBoxCount = 0;
  private activeCylCount = 0;
  private readonly kinVel = new Float32Array(3);
  private readonly ground: GroundSample = { h: 0, nx: 0, ny: 1, nz: 0, mu: 1 };
  private readonly collideBeams: Uint16Array;
  private collideBeamCount = 0;
  private readonly selfPairA: Uint16Array;
  private readonly selfPairB: Uint16Array;
  private readonly selfPairMinDist: Float32Array;
  private readonly selfPairMinDist2: Float32Array;
  private selfPairCount = 0;
  private selfColToggle = 0;

  constructor(
    nodes: SolverBuildNode[],
    beams: SolverBuildBeam[],
    zones: ZoneParams[] = DEFAULT_ZONES,
    coltris: SolverBuildColtri[] = [],
  ) {
    const n = nodes.length;
    const m = beams.length;
    const ct = coltris.length;
    const P = this.pool;
    this.nodeCount = n;
    this.beamCount = m;
    this.coltriCount = ct;
    this.zones = zones;

    this.px = P.f32(n); this.py = P.f32(n); this.pz = P.f32(n);
    this.qx = P.f32(n); this.qy = P.f32(n); this.qz = P.f32(n);
    this.sx = P.f32(n); this.sy = P.f32(n); this.sz = P.f32(n);
    this.vx = P.f32(n); this.vy = P.f32(n); this.vz = P.f32(n);
    this.fx = P.f32(n); this.fy = P.f32(n); this.fz = P.f32(n);
    this.mass = P.f32(n); this.invMass = P.f32(n);
    this.radius = P.f32(n); this.friction = P.f32(n); this.group = P.u8(n);
    this.nodeDetached = P.u8(n);
    this.cnx = P.f32(n); this.cny = P.f32(n); this.cnz = P.f32(n);
    this.cvn = P.f32(n); this.cHit = P.u8(n); this.cObstacle = P.u8(n);

    this.beamA = P.u16(m); this.beamB = P.u16(m);
    this.restLength = P.f32(m); this.restLength0 = P.f32(m);
    this.rest = this.restLength; this.rest0 = this.restLength0;
    this.beamSpring = P.f32(m);
    this.beamDamp = P.f32(m); this.damp = this.beamDamp;
    this.beamDeform = P.f32(m); this.beamDeform0 = P.f32(m);
    this.beamStrength = P.f32(m);
    this.compliance = P.f32(m);
    this.compDamp = P.f32(m);
    this.invRest0 = P.f32(m);
    this.minLen = P.f32(m);
    this.maxLen = P.f32(m);
    this.yieldStrain = P.f32(m); this.yieldStrain0 = P.f32(m);
    this.hardening = P.f32(m); this.breakStrain = P.f32(m);
    this.lambda = P.f32(m);
    this.beamState = P.u8(m);
    this.flags = P.u8(m); this.flags0 = P.u8(m); this.zone = P.u8(m);

    this.coltriA = P.u16(Math.max(1, ct));
    this.coltriB = P.u16(Math.max(1, ct));
    this.coltriC = P.u16(Math.max(1, ct));
    for (let t = 0; t < ct; t++) {
      this.coltriA[t] = coltris[t].a;
      this.coltriB[t] = coltris[t].b;
      this.coltriC[t] = coltris[t].c;
    }

    this.zoneDamage = P.f32(ZONE_COUNT);
    this.zoneCapacity = P.f32(ZONE_COUNT);
    this.activeBoxes = P.i32(128);
    this.activeBoxIsPress = P.u8(128);
    this.activeCyls = P.i32(128);
    this.boxCornersX = P.f32(256);
    this.boxCornersZ = P.f32(256);
    this.boxCornerY1 = P.f32(256);
    this.collideBeams = P.u16(m);

    for (let i = 0; i < n; i++) {
      const nd = nodes[i];
      this.px[i] = nd.x; this.py[i] = nd.y; this.pz[i] = nd.z;
      this.mass[i] = nd.mass;
      this.invMass[i] = nd.mass > 0 ? 1 / nd.mass : 0;
      this.radius[i] = nd.radius;
      this.friction[i] = nd.friction;
      this.group[i] = nd.group;
    }

    for (let j = 0; j < m; j++) {
      const b = beams[j];
      const z = zones[b.zone] ?? zones[0];
      this.beamA[j] = b.a; this.beamB[j] = b.b;
      const dx = nodes[b.b].x - nodes[b.a].x;
      const dy = nodes[b.b].y - nodes[b.a].y;
      const dz = nodes[b.b].z - nodes[b.a].z;
      const L = Math.sqrt(dx * dx + dy * dy + dz * dz);
      this.restLength[j] = L;
      this.restLength0[j] = L;
      this.invRest0[j] = L > 1e-7 ? 1 / L : 0;
      const minR = b.zone === Zone.EngineSubframe
        ? this.minRatioEngine
        : b.zone === Zone.Bumper
          ? this.minRatioBumper
          : (b.flags & BEAM_HOOD_LONG)
            ? 0.36
            : this.minRatio;
      this.minLen[j] = minR * L;
      this.maxLen[j] = this.maxRatio * L;

      const kSpring = z.spring * (b.springScale ?? 1);
      const cDamp = z.damp * (b.dampScale ?? 1);
      const yth = z.plasticThreshold * (b.plasticScale ?? 1);
      const brk = z.breakStrain * (b.strengthScale ?? 1);
      const isBreakable = brk > 0 && !(b.flags & BEAM_UNBREAKABLE);

      this.beamSpring[j] = kSpring;
      this.beamDamp[j] = cDamp;
      this.compliance[j] = 1 / kSpring;
      this.compDamp[j] = cDamp / kSpring;
      this.yieldStrain[j] = yth;
      this.yieldStrain0[j] = yth;
      this.beamDeform[j] = kSpring * yth * L;
      this.beamDeform0[j] = this.beamDeform[j];
      this.beamStrength[j] = isBreakable ? kSpring * brk * L : 0;
      this.hardening[j] = z.hardening;
      this.breakStrain[j] = isBreakable ? brk : 0;
      this.beamState[j] = BEAM_STATE_ELASTIC;

      const breakFlag = isBreakable ? BEAM_BREAKABLE : 0;
      this.flags[j] = b.flags | breakFlag;
      this.flags0[j] = this.flags[j];
      this.zone[j] = b.zone;
      this.zoneCapacity[b.zone] += L;
      if (b.flags & BEAM_COLLIDE) this.collideBeams[this.collideBeamCount++] = j;
    }

    // Precompute rest-safe inter-part & crumple self-collision pairs (zero GC in step(), zero rest overlap)
    const connected = new Uint8Array(n * n);
    for (let j = 0; j < m; j++) {
      const a = this.beamA[j];
      const b = this.beamB[j];
      connected[a * n + b] = 1;
      connected[b * n + a] = 1;
    }
    const tmpA: number[] = [];
    const tmpB: number[] = [];
    const tmpD: number[] = [];
    for (let i = 0; i < n; i++) {
      if (this.invMass[i] <= 0) continue;
      const xi = nodes[i].x, yi = nodes[i].y, zi = nodes[i].z;
      const ri = this.radius[i], gi = this.group[i];
      for (let j = i + 1; j < n; j++) {
        if (this.invMass[j] <= 0) continue;
        if (connected[i * n + j]) continue;
        const dx = nodes[j].x - xi;
        const dy = nodes[j].y - yi;
        const dz = nodes[j].z - zi;
        const d0 = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const sameGroup = gi === this.group[j];
        // Include ALL inter-part pairs + non-adjacent same-part crumple pairs (e.g. roof vs floor)
        if (sameGroup && d0 < 0.34) continue;
        // Front bumper rest-adjacent contacts with fenders/body must not push it sideways when steering/rolling
        if (!sameGroup && d0 < 0.6 && (gi === 3 || this.group[j] === 3)) continue;
        const targetDist = Math.min(0.28, (ri + this.radius[j]) * 0.72);
        const minDist = Math.min(targetDist, d0 * 0.88);
        if (minDist < 0.065) continue;
        tmpA.push(i);
        tmpB.push(j);
        tmpD.push(minDist);
      }
    }
    const pCount = tmpA.length;
    this.selfPairCount = pCount;
    this.selfPairA = P.u16(Math.max(1, pCount));
    this.selfPairB = P.u16(Math.max(1, pCount));
    this.selfPairMinDist = P.f32(Math.max(1, pCount));
    this.selfPairMinDist2 = P.f32(Math.max(1, pCount));
    for (let p = 0; p < pCount; p++) {
      this.selfPairA[p] = tmpA[p];
      this.selfPairB[p] = tmpB[p];
      this.selfPairMinDist[p] = tmpD[p];
      this.selfPairMinDist2[p] = tmpD[p] * tmpD[p];
    }

    this.snapshotStepStart();
  }

  /** Re-initialise all beams, detached flags & telemetry to factory condition (used by fast < 2 ms Reset). */
  resetBeams(): void {
    this.restLength.set(this.restLength0);
    this.yieldStrain.set(this.yieldStrain0);
    this.beamDeform.set(this.beamDeform0);
    this.flags.set(this.flags0);
    this.beamState.fill(BEAM_STATE_ELASTIC);
    this.lambda.fill(0);
    this.zoneDamage.fill(0);
    this.nodeDetached.fill(0);
    this.cHit.fill(0);
    this.cObstacle.fill(0);
    this.plasticWork = 0;
    this.peakImpact = 0;
    this.lastImpact = 0;
    this.brokenThisStep = 0;
  }

  snapshotStepStart(): void {
    this.sx.set(this.px); this.sy.set(this.py); this.sz.set(this.pz);
  }

  /** Advance one fixed step (dt = 1/60 s) with deterministic substepping for driving/drifting and high-speed crash subdivision above 180 km/h. */
  step(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const safeDt = Math.min(dt, 1 / 50);
    this.snapshotStepStart();
    this.broadphase();
    this.brokenThisStep = 0;
    this.lastImpact = 0;
    // Measure peak chassis speed to subdivide extreme high-speed (>180 / >198 km/h) impacts (zero GC)
    const nCheck = Math.min(this.nodeCount, 8);
    let maxV2 = 0;
    for (let i = 0; i < nCheck; i++) {
      const vx = this.vx[i], vy = this.vy[i], vz = this.vz[i];
      const v2 = vx * vx + vy * vy + vz * vz;
      if (Number.isFinite(v2) && v2 > maxV2) maxV2 = v2;
    }
    const steps = maxV2 > 3025 ? Math.max(this.substeps, 18) : maxV2 > 2500 ? Math.max(this.substeps, 14) : this.substeps;
    const h = safeDt / steps;
    for (let s = 0; s < steps; s++) this.substep(h, (s & 1) === 0);
  }

  private substep(h: number, runColtris: boolean): void {
    const n = this.nodeCount;
    const { px, py, pz, qx, qy, qz, sx, sy, sz, vx, vy, vz, fx, fy, fz, invMass, nodeDetached } = this;
    if (this.forceProvider) this.forceProvider.applySubstepForces(h);

    const g = this.gravity * h;
    const damp = 1 - this.airDamping * h;
    const maxV = this.maxSubstepSpeed;
    const maxV2 = maxV * maxV;

    // Symplectic Euler prediction with strict Number.isFinite guard & velocity ceiling
    for (let i = 0; i < n; i++) {
      let cpx = px[i], cpy = py[i], cpz = pz[i];
      if (!Number.isFinite(cpx) || !Number.isFinite(cpy) || !Number.isFinite(cpz)) {
        cpx = Number.isFinite(sx[i]) ? sx[i] : 0;
        cpy = Number.isFinite(sy[i]) ? sy[i] : 0.5;
        cpz = Number.isFinite(sz[i]) ? sz[i] : 0;
        px[i] = cpx; py[i] = cpy; pz[i] = cpz;
        vx[i] = 0; vy[i] = 0; vz[i] = 0;
        this.nanResets++;
      }
      qx[i] = cpx; qy[i] = cpy; qz[i] = cpz;

      if (nodeDetached[i] !== 0) {
        fx[i] = 0; fy[i] = 0; fz[i] = 0;
        continue;
      }

      const w = invMass[i];
      if (w > 0) {
        const wh = w * h;
        const fxi = Number.isFinite(fx[i]) ? fx[i] : 0;
        const fyi = Number.isFinite(fy[i]) ? fy[i] : 0;
        const fzi = Number.isFinite(fz[i]) ? fz[i] : 0;
        let nvx = (vx[i] + fxi * wh) * damp;
        let nvy = vy[i] + g + fyi * wh;
        let nvz = (vz[i] + fzi * wh) * damp;
        if (!Number.isFinite(nvx) || !Number.isFinite(nvy) || !Number.isFinite(nvz)) {
          nvx = 0; nvy = 0; nvz = 0;
          this.nanResets++;
        } else {
          const v2 = nvx * nvx + nvy * nvy + nvz * nvz;
          if (v2 > maxV2) {
            const s = maxV / Math.sqrt(v2);
            nvx *= s; nvy *= s; nvz *= s;
          }
        }
        vx[i] = nvx; vy[i] = nvy; vz[i] = nvz;
        px[i] = cpx + nvx * h;
        py[i] = cpy + nvy * h;
        pz[i] = cpz + nvz * h;
      }
      fx[i] = 0; fy[i] = 0; fz[i] = 0;
    }

    this.cHit.fill(0);
    this.cObstacle.fill(0);
    this.lambda.fill(0);
    for (let it = 0; it < this.iterations; it++) {
      this.solveBeams(h);
    }
    this.solveCollisions(h, runColtris);
    if (runColtris && (++this.selfColToggle & 1) === 0) this.solveSelfCollisions();

    // Stabilized Verlet velocity recovery + per-substep speed clamp + strict Number.isFinite guard
    const inv = 1 / h;
    const maxDisp = maxV * h;
    const maxDisp2 = maxDisp * maxDisp;
    for (let i = 0; i < n; i++) {
      if (nodeDetached[i] !== 0) continue;
      let dx = px[i] - qx[i];
      let dy = py[i] - qy[i];
      let dz = pz[i] - qz[i];
      if (
        !Number.isFinite(px[i]) || !Number.isFinite(py[i]) || !Number.isFinite(pz[i]) ||
        !Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)
      ) {
        px[i] = Number.isFinite(qx[i]) ? qx[i] : (Number.isFinite(sx[i]) ? sx[i] : 0);
        py[i] = Number.isFinite(qy[i]) ? qy[i] : (Number.isFinite(sy[i]) ? sy[i] : 0.5);
        pz[i] = Number.isFinite(qz[i]) ? qz[i] : (Number.isFinite(sz[i]) ? sz[i] : 0);
        vx[i] = 0; vy[i] = 0; vz[i] = 0;
        this.nanResets++;
        continue;
      }
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > maxDisp2) {
        const sc = maxDisp / Math.sqrt(d2);
        dx *= sc; dy *= sc; dz *= sc;
        px[i] = qx[i] + dx;
        py[i] = qy[i] + dy;
        pz[i] = qz[i] + dz;
      }
      vx[i] = dx * inv;
      vy[i] = dy * inv;
      vz[i] = dz * inv;
      // Gentle contact friction bleed on obstacle nodes (rebound is already killed cleanly in applyRestitution)
      if (this.cObstacle[i] && this.lastImpact > 2.5) {
        const rb = this.lastImpact > 32 ? 0.94 : 0.96;
        vx[i] *= rb;
        vy[i] *= rb * 0.98;
        vz[i] *= rb;
      }
    }
    this.applyRestitution();

    // Strict floor clamp for every attached vehicle node so no body panel, roof, hood, trunk, bumper, or door can ever sink below ground
    const world = this.world;
    if (world) {
      const gs = this.ground;
      const rad = this.radius;
      for (let i = 0; i < n; i++) {
        if (invMass[i] === 0 || nodeDetached[i] !== 0) continue;
        world.groundAt(px[i], pz[i], gs, py[i]);
        const minY = gs.h + rad[i];
        if (py[i] < minY) {
          py[i] = minY;
          if (vy[i] < 0) vy[i] = 0;
        }
      }
    }
  }

  private solveBeams(h: number): void {
    const {
      px, py, pz, qx, qy, qz, invMass, nodeDetached, beamA, beamB,
      restLength, restLength0, invRest0, minLen, maxLen,
      beamSpring, beamDeform, beamStrength,
      compliance, compDamp, flags, beamState, lambda, yieldStrain,
      hardening, breakStrain, cObstacle, zone, zoneDamage,
    } = this;
    const h2 = h * h;
    const invH = 1 / h;
    const invH2 = 1 / h2;
    const m = this.beamCount;

    for (let j = 0; j < m; j++) {
      const fl = flags[j];
      if (fl & BEAM_BROKEN) continue;
      const a = beamA[j], b = beamB[j];
      if (nodeDetached[a] !== 0 || nodeDetached[b] !== 0) continue;
      const wa = cObstacle[a] ? invMass[a] * 0.15 : invMass[a];
      const wb = cObstacle[b] ? invMass[b] * 0.15 : invMass[b];
      const w = wa + wb;
      if (w === 0) continue;

      const pxa = px[a], pya = py[a], pza = pz[a];
      const pxb = px[b], pyb = py[b], pzb = pz[b];
      let dx = pxb - pxa, dy = pyb - pya, dz = pzb - pza;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (len < 1e-7) continue;
      const il = 1 / len;
      dx *= il; dy *= il; dz *= il;

      let L = restLength[j];
      const C = len - L;
      const alpha = compliance[j] * invH2;
      const gamma = compDamp[j] * invH;
      const vrel =
        ((pxb - qx[b]) - (pxa - qx[a])) * dx +
        ((pyb - qy[b]) - (pya - qy[a])) * dy +
        ((pzb - qz[b]) - (pza - qz[a])) * dz;

      // 1. Elastic trial force & JBeam 3-state check (ELASTIC -> PLASTIC -> BROKEN)
      const denomEl = w + alpha;
      const prevLam = lambda[j];
      let lamEl = prevLam + (-C - alpha * prevLam) / denomEl;
      const z = zone[j];
      // Protect only the steel survival cell (Cabin & Longeron) on light < 20 km/h curb taps;
      // bumpers, crumple boxes, fenders & hood can take realistic small permanent dents instead of bouncing back.
      const lowSpeedElasticBoost =
        !this.pressActive && this.lastImpact < 5.5 && (z === Zone.Cabin || z === Zone.Longeron)
          ? 1.35
          : 1.0;
      const deformCap = beamDeform[j] * lowSpeedElasticBoost * h2;
      let corr: number;

      if (lamEl <= deformCap && lamEl >= -deformCap) {
        // Fast elastic path (99% of beams on most substeps)
        lambda[j] = lamEl;
        const dlDamp = (-gamma * vrel) / ((1 + gamma) * w + alpha);
        corr = (lamEl - prevLam) + dlDamp;
      } else {
        const L0 = restLength0[j];
        const minL = minLen[j];
        const maxL = maxLen[j];
        const sign = lamEl > 0 ? 1 : -1;
        const absLam = Math.abs(lamEl);
        const excess = (absLam - deformCap) * denomEl;
        const oldL = L;
        // Progressive stamped-steel plasticity: converts actual over-yield strain into permanent set
        // without instantaneous low-speed collapse, ramping accordion buckling smoothly at medium/high impact speeds.
        const isHoodAxialBuckle = (fl & BEAM_HOOD_LONG) !== 0 && sign > 0;
        const isSheetPanel = z === Zone.Hood || z === Zone.Trunk;
        const buckleRelax = isHoodAxialBuckle
          ? 0.90
          : z === Zone.Hood
            ? 0.88
            : z === Zone.Trunk
              ? 0.86
              : (z === Zone.Crumple && sign > 0)
                ? 0.85
                : (z === Zone.Fender && sign > 0)
                  ? 0.80
                  : 0.72;
        const overRatio = Math.min(1.0, (absLam - deformCap) / (deformCap + 1e-9));
        const progRelax = Math.min(0.75, buckleRelax * (0.18 + overRatio * 0.45));
        // Progressive per-substep plastic flow: folds smoothly across multiple frames as cabin inertia
        // decelerates through the crumple zone, instead of snapping/stopping dead in 1-2 frames.
        L -= sign * (excess * 0.62 + (deformCap * progRelax * 0.35) * denomEl);
        if (L < minL) L = minL;
        else if (L > maxL) L = maxL;

        const plastic = Math.abs(L - oldL);
        if (plastic > 0) {
          restLength[j] = L;
          beamState[j] = BEAM_STATE_PLASTIC;
          const invL0 = invRest0[j];
          yieldStrain[j] += hardening[j] * (plastic * invL0);
          beamDeform[j] = beamSpring[j] * yieldStrain[j] * L0;
          zoneDamage[z] += plastic;
          this.plasticWork += (deformCap * invH2) * plastic;
        }
        // Constant-force automotive crush plateau: resists steadily while collapsing so the vehicle
        // absorbs kinetic energy smoothly over the full crumple stroke without springing back.
        lamEl = sign * deformCap * Math.max(0.26, 1 - progRelax * 0.52);

        if (fl & BEAM_BREAKABLE) {
          const invL0 = invRest0[j];
          const absDL0 = Math.abs(len - L0);
          const totalForce = beamSpring[j] * absDL0;
          const totalStrain = absDL0 * invL0;
          const plasticStrain = Math.abs(L - L0) * invL0;
          const strCap = beamStrength[j];
          const brkS = breakStrain[j];
          if (
            (strCap > 0 && totalForce > strCap) ||
            totalStrain > brkS ||
            plasticStrain > brkS * 0.55
          ) {
            flags[j] = fl | BEAM_BROKEN;
            beamState[j] = BEAM_STATE_BROKEN;
            this.brokenThisStep++;
            continue;
          }
        }

        lambda[j] = lamEl;
        // Moderate plastic damping: eliminates jelly springback while letting the crumple zone fold smoothly
        const gYield = gamma * (isSheetPanel ? 1.85 : 1.35);
        const dlDamp = (-gYield * vrel) / ((1 + gYield) * w + alpha);
        corr = (lamEl - prevLam) + dlDamp;
      }

      const newLen = len + w * corr;
      const minL = minLen[j];
      const maxL = maxLen[j];
      if (newLen < minL) corr += (minL - newLen) / w;
      else if (newLen > maxL) corr += (maxL - newLen) / w;

      const ca = wa * corr, cb = wb * corr;
      px[a] = pxa - dx * ca; py[a] = pya - dy * ca; pz[a] = pza - dz * ca;
      px[b] = pxb + dx * cb; py[b] = pyb + dy * cb; pz[b] = pzb + dz * cb;
    }
  }

  /** O(1) Spatial Hash Grid broadphase (excludes distant detached parts so chassis AABB stays tight). */
  private broadphase(): void {
    const world = this.world;
    this.activeBoxCount = 0;
    this.activeCylCount = 0;
    this.boxCornerCount = 0;
    if (!world) return;

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const det = this.nodeDetached;
    for (let i = 0; i < this.nodeCount; i++) {
      if (det[i] !== 0) continue;
      const x = this.px[i], z = this.pz[i];
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    if (!Number.isFinite(minX)) return;
    const pad = 3.2;
    minX -= pad; maxX += pad; minZ -= pad; maxZ += pad;

    const B = world.boxes;
    if (world.queryBoxes) {
      this.activeBoxCount = world.queryBoxes(minX, minZ, maxX, maxZ, this.activeBoxes, 128);
    } else {
      for (let k = 0; k < world.boxCount && this.activeBoxCount < 128; k++) {
        const o = k * BOX_STRIDE;
        if (B[o + 10] < minX || B[o + 9] > maxX || B[o + 12] < minZ || B[o + 11] > maxZ) continue;
        this.activeBoxes[this.activeBoxCount++] = k;
      }
    }

    const Cy = world.cyls;
    if (world.queryCyls) {
      this.activeCylCount = world.queryCyls(minX, minZ, maxX, maxZ, this.activeCyls, 128);
    } else {
      for (let k = 0; k < world.cylCount && this.activeCylCount < 128; k++) {
        const o = k * CYL_STRIDE;
        const r = Cy[o + 2];
        if (Cy[o] + r < minX || Cy[o] - r > maxX || Cy[o + 1] + r < minZ || Cy[o + 1] - r > maxZ) continue;
        this.activeCyls[this.activeCylCount++] = k;
      }
    }

    // Cache isPress flag & precompute vertical corner edges of nearby non-press boxes once per frame
    for (let a = 0; a < this.activeBoxCount; a++) {
      const boxIdx = this.activeBoxes[a];
      const isPress = world.isPressBox
        ? world.isPressBox(boxIdx)
        : (world.pressBoxIndex !== undefined && boxIdx === world.pressBoxIndex);
      this.activeBoxIsPress[a] = isPress ? 1 : 0;
      if (isPress || this.boxCornerCount + 4 > 256) continue;
      const o = boxIdx * BOX_STRIDE;
      const hx = B[o + 3], hy = B[o + 4], hz = B[o + 5];
      if (hx > 40 || hz > 40) continue; // skip straight perimeter walls (no sharp corner poke)
      const cx = B[o], cy = B[o + 1], cz = B[o + 2];
      const c = B[o + 6], s = B[o + 7];
      const topY = cy + hy;
      for (let sx = -1; sx <= 1; sx += 2) {
        for (let sz = -1; sz <= 1; sz += 2) {
          const lx = sx * Math.max(0.05, hx - 0.06);
          const lz = sz * Math.max(0.05, hz - 0.06);
          const idx = this.boxCornerCount++;
          this.boxCornersX[idx] = cx + lx * c + lz * s;
          this.boxCornersZ[idx] = cz - lx * s + lz * c;
          this.boxCornerY1[idx] = topY;
        }
      }
    }

    // Check once per frame whether the vehicle is near any crusher roller
    this.nearRollers = false;
    const rollers = world.rollers;
    const rollerCount = world.rollerCount ?? 0;
    if (rollers && rollerCount > 0) {
      for (let rIdx = 0; rIdx < rollerCount; rIdx++) {
        const ro = rIdx * ROLLER_STRIDE;
        const rcx = rollers[ro], rcz = rollers[ro + 2];
        const hw = rollers[ro + 3] + 2.0, rad = rollers[ro + 4] + 2.0;
        if (rcx + hw >= minX && rcx - hw <= maxX && rcz + rad >= minZ && rcz - rad <= maxZ) {
          this.nearRollers = true;
          break;
        }
      }
    }
  }

  /** Records a contact and applies position-based Coulomb friction (penetration > 0 strictly enforced). */
  private contact(i: number, nx: number, ny: number, nz: number, pen: number, mu: number, obstacle: number): void {
    if (!(pen > 0)) return;
    const { px, py, pz, qx, qy, qz, vx, vy, vz } = this;
    const preVn = vx[i] * nx + vy[i] * ny + vz[i] * nz;
    const dvx = px[i] - qx[i], dvy = py[i] - qy[i], dvz = pz[i] - qz[i];
    const dispN = dvx * nx + dvy * ny + dvz * nz;
    px[i] += nx * pen; py[i] += ny * pen; pz[i] += nz * pen;
    const tx = dvx - dispN * nx, ty = dvy - dispN * ny, tz = dvz - dispN * nz;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (tl > 1e-9) {
      const fmu = mu * this.friction[i];
      const maxStatic = fmu * 1.1 * pen;
      const k = tl < maxStatic ? 1 : Math.min(1, (fmu * pen) / tl);
      px[i] -= tx * k; py[i] -= ty * k; pz[i] -= tz * k;
    }
    if (!this.cHit[i] || (obstacle && !this.cObstacle[i]) || preVn < this.cvn[i]) {
      this.cnx[i] = nx; this.cny[i] = ny; this.cnz[i] = nz;
      this.cvn[i] = preVn;
    }
    this.cHit[i] = 1;
    if (obstacle) this.cObstacle[i] = 1;
  }

  private nearRollers = false;
  private pressActive = false;

  private solveCollisions(h: number, runColtris: boolean): void {
    const world = this.world;
    if (!world) return;
    const { px, py, pz, qx, qy, qz, radius, invMass, nodeDetached } = this;
    const gs = this.ground;
    const B = world.boxes, Cy = world.cyls;
    const rollers = this.nearRollers ? world.rollers : undefined;
    const rollerCount = rollers ? (world.rollerCount ?? 0) : 0;

    let hammerShoveX = 0, hammerShoveY = 0, hammerShoveZ = 0, hammerHits = 0;
    let pressCrushedNodes = 0;
    this.pressActive = false;

    for (let i = 0; i < this.nodeCount; i++) {
      if (invMass[i] === 0 || nodeDetached[i] !== 0) continue;
      const r = radius[i];

      // 1. Analytical + spatial-hashed ground (ramps, spiral stunt ramp, sine waves, cobbles, stairs)
      world.groundAt(px[i], pz[i], gs, py[i]);
      const dg = (py[i] - gs.h) * gs.ny - r;
      if (dg < 0) {
        const pen = Math.min(-dg, 1.4);
        this.contact(i, gs.nx, gs.ny, gs.nz, pen, gs.mu, 0);
        if (-dg > 0.25 && this.vy[i] > 2.0) this.vy[i] = 2.0;
      }

      // 2. Swept + Oriented Boxes (NCAP barriers, walls, hydraulic presses, pendulum hammers, guardrails, containers)
      for (let a = 0; a < this.activeBoxCount; a++) {
        const boxIdx = this.activeBoxes[a];
        const o = boxIdx * BOX_STRIDE;
        const bcx = B[o], bcy = B[o + 1], bcz = B[o + 2];
        const c = B[o + 6], s = B[o + 7];
        const rx = px[i] - bcx, ry = py[i] - bcy, rz = pz[i] - bcz;
        const lx = rx * c - rz * s;
        const lz = rx * s + rz * c;
        const hx = B[o + 3] + r, hy = B[o + 4] + r, hz = B[o + 5] + r;

        const qrx = qx[i] - bcx, qry = qy[i] - bcy, qrz = qz[i] - bcz;
        const qlx = qrx * c - qrz * s;
        const qlz = qrx * s + qrz * c;

        let inside = lx <= hx && lx >= -hx && ry <= hy && ry >= -hy && lz <= hz && lz >= -hz;

        // Swept 3D slab check: catches fast nodes tunneling completely through thin walls/guardrails in 1 substep
        let sweptHitAxis = -1;
        let sweptHitSign = 0;
        if (!inside && ((qlx < -hx && lx > hx) || (qlx > hx && lx < -hx) || (qlz < -hz && lz > hz) || (qlz > hz && lz < -hz))) {
          const dlx = lx - qlx, dry = ry - qry, dlz = lz - qlz;
          let tMin = 0, tMax = 1;
          let hitAx = 0, hitSg = 1;
          let slabOk = true;

          if (Math.abs(dlx) < 1e-8) {
            if (qlx < -hx || qlx > hx) slabOk = false;
          } else {
            const invD = 1 / dlx;
            let t1 = (-hx - qlx) * invD, t2 = (hx - qlx) * invD;
            let s1 = -1;
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s1 = 1; }
            if (t1 > tMin) { tMin = t1; hitAx = 0; hitSg = s1; }
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) slabOk = false;
          }
          if (slabOk) {
            if (Math.abs(dlz) < 1e-8) {
              if (qlz < -hz || qlz > hz) slabOk = false;
            } else {
              const invD = 1 / dlz;
              let t1 = (-hz - qlz) * invD, t2 = (hz - qlz) * invD;
              let s1 = -1;
              if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s1 = 1; }
              if (t1 > tMin) { tMin = t1; hitAx = 2; hitSg = s1; }
              if (t2 < tMax) tMax = t2;
              if (tMin > tMax) slabOk = false;
            }
          }
          if (slabOk) {
            if (Math.abs(dry) < 1e-8) {
              if (qry < -hy || qry > hy) slabOk = false;
            } else {
              const invD = 1 / dry;
              let t1 = (-hy - qry) * invD, t2 = (hy - qry) * invD;
              let s1 = -1;
              if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s1 = 1; }
              if (t1 > tMin) { tMin = t1; hitAx = 1; hitSg = s1; }
              if (t2 < tMax) tMax = t2;
              if (tMin > tMax) slabOk = false;
            }
          }
          if (slabOk && tMin <= 1 && tMax >= 0) {
            inside = true;
            sweptHitAxis = hitAx;
            sweptHitSign = hitSg;
          }
        }

        if (!inside) continue;

        const isPress = this.activeBoxIsPress[a] === 1;

        if (isPress) {
          // Clean plastic roof/cabin crush down to 0.68 m with heavy damping so nodes never pinch into the floor or jitter afterward
          const pressBottom = bcy - B[o + 4];
          const minPressY = gs.h + 0.68;
          const targetY = Math.max(minPressY, pressBottom - r * 0.35);
          if (py[i] > targetY) {
            const excess = Math.min(0.06, py[i] - targetY);
            py[i] -= excess * 0.55;
            if (this.vy[i] > -0.15) this.vy[i] = -0.15;
            this.cObstacle[i] = 1;
            pressCrushedNodes++;
          }
          this.vx[i] *= 0.72;
          this.vy[i] *= 0.65;
          this.vz[i] *= 0.72;
          continue;
        }

        const hasBottom = bcy - B[o + 4] > gs.h + 0.25;
        let pen = 0, ax = 0, sg = 1;

        if (sweptHitAxis >= 0) {
          ax = sweptHitAxis;
          sg = sweptHitSign;
          pen = ax === 0 ? (sg > 0 ? hx - lx : hx + lx) : ax === 2 ? (sg > 0 ? hz - lz : hz + lz) : (sg > 0 ? hy - ry : hy + ry);
        } else {
          // Prefer the entry face crossed from substep-start `q` so deep high-speed hits never flip out the back face!
          let foundEntry = false;
          let entryPen = Infinity;
          if (qlx >= hx - 0.02 && hx - lx < entryPen) { entryPen = hx - lx; ax = 0; sg = 1; foundEntry = true; }
          if (qlx <= -hx + 0.02 && hx + lx < entryPen) { entryPen = hx + lx; ax = 0; sg = -1; foundEntry = true; }
          if (qlz >= hz - 0.02 && hz - lz < entryPen) { entryPen = hz - lz; ax = 2; sg = 1; foundEntry = true; }
          if (qlz <= -hz + 0.02 && hz + lz < entryPen) { entryPen = hz + lz; ax = 2; sg = -1; foundEntry = true; }
          if (qry >= hy - 0.02 && hy - ry < entryPen) { entryPen = hy - ry; ax = 1; sg = 1; foundEntry = true; }
          if (hasBottom && qry <= -hy + 0.02 && hy + ry < entryPen) { entryPen = hy + ry; ax = 1; sg = -1; foundEntry = true; }

          if (foundEntry && entryPen > 0 && entryPen < 1.25) {
            pen = entryPen;
          } else {
            pen = hx - lx; ax = 0; sg = 1;
            let p2 = hx + lx; if (p2 < pen) { pen = p2; ax = 0; sg = -1; }
            p2 = hz - lz; if (p2 < pen) { pen = p2; ax = 2; sg = 1; }
            p2 = hz + lz; if (p2 < pen) { pen = p2; ax = 2; sg = -1; }
            p2 = hy - ry; if (p2 < pen) { pen = p2; ax = 1; sg = 1; }
            if (hasBottom) {
              p2 = hy + ry;
              if (p2 < pen) { pen = p2; ax = 1; sg = -1; }
            }
          }
        }
        pen = Math.min(Math.max(0, pen), 1.25);

        let nx = 0, ny = 0, nz = 0;
        if (ax === 0) { nx = sg * c; nz = -sg * s; }
        else if (ax === 2) { nx = sg * s; nz = sg * c; }
        else ny = sg;

        // Transfer kinematic velocity from swinging pendulum hammers & moving barriers + zero snagging
        let boxFriction = B[o + 8];
        if (world.getBoxVelocity && world.getBoxVelocity(boxIdx, this.kinVel)) {
          const kvx = this.kinVel[0], kvy = this.kinVel[1], kvz = this.kinVel[2];
          const relN = (kvx - this.vx[i]) * nx + (kvy - this.vy[i]) * ny + (kvz - this.vz[i]) * nz;
          if (relN > 0) {
            const isPendulum = Math.abs(kvy) > 0.05 || Math.abs(kvx) > 6.0;
            if (isPendulum) {
              const push = Math.min(relN * 1.65, 28.0) * h;
              px[i] += nx * push; py[i] += ny * push; pz[i] += nz * push;
              const kick = Math.min(relN * 1.15, 22.0);
              this.vx[i] += nx * kick + kvx * 0.55;
              this.vy[i] += Math.max(0, ny * kick * 0.35 + 0.85);
              this.vz[i] += nz * kick + kvz * 0.55;
              hammerShoveX += kvx;
              hammerShoveY += Math.max(0, kvy * 0.35 + 1.2);
              hammerShoveZ += kvz;
              hammerHits++;
              boxFriction = 0.05;
            } else {
              this.vx[i] += nx * relN * 0.5;
              this.vz[i] += nz * relN * 0.5;
            }
          }
        }
        this.contact(i, nx, ny, nz, pen, boxFriction, 1);
      }

      // 3. Slow Progressive Crusher Rollers (horizontal steel drums rotating above ground)
      if (rollers && rollerCount > 0) {
        for (let rIdx = 0; rIdx < rollerCount; rIdx++) {
          const ro = rIdx * ROLLER_STRIDE;
          const rcx = rollers[ro], rcy = rollers[ro + 1], rcz = rollers[ro + 2];
          const halfW = rollers[ro + 3], R = rollers[ro + 4] + r;
          if (Math.abs(px[i] - rcx) > halfW + r) continue;
          const dy = py[i] - rcy;
          const dz = pz[i] - rcz;
          const d2 = dy * dy + dz * dz;
          if (d2 >= R * R) continue;
          const minFloor = gs.h + rollers[ro + 6];
          const d = Math.sqrt(d2) || 1e-5;
          const ny = dy / d, nz = dz / d;
          const rawPen = R - d;
          if (ny < -0.15 && py[i] <= minFloor) {
            continue;
          }
          const pen = Math.min(0.016, rawPen);
          this.contact(i, 0, ny, nz, pen, 0.72, 1);
          const feedVz = rollers[ro + 5];
          if (feedVz !== 0) {
            pz[i] += (feedVz - this.vz[i]) * 0.12 * h;
          }
        }
      }

      // 4. Swept Vertical Cylinders (high-strength steel poles, bollards, lamp posts, tyres)
      for (let a = 0; a < this.activeCylCount; a++) {
        const o = this.activeCyls[a] * CYL_STRIDE;
        const y0 = Cy[o + 3], y1 = Cy[o + 4];
        if (py[i] < y0 - r && qy[i] < y0 - r) continue;
        if (py[i] > y1 + r && qy[i] > y1 + r) continue;
        const cx = Cy[o], cz = Cy[o + 1];
        const R = Cy[o + 2] + r;

        // Closest point on 2D substep segment q -> p to pole center (cx, cz)
        const sxSeg = px[i] - qx[i], szSeg = pz[i] - qz[i];
        const segLen2 = sxSeg * sxSeg + szSeg * szSeg;
        let nearX = px[i], nearZ = pz[i];
        if (segLen2 > 1e-6) {
          const tSeg = Math.max(0, Math.min(1, ((cx - qx[i]) * sxSeg + (cz - qz[i]) * szSeg) / segLen2));
          nearX = qx[i] + sxSeg * tSeg;
          nearZ = qz[i] + szSeg * tSeg;
        }
        const nDx = nearX - cx, nDz = nearZ - cz;
        if (nDx * nDx + nDz * nDz >= R * R) continue;
        if (py[i] < y0 - r || py[i] > y1 + r) continue;

        // Orient ejection normal from approach side `q` if `p` crossed near/past pole center
        const dx = px[i] - cx, dz = pz[i] - cz;
        const qDx = qx[i] - cx, qDz = qz[i] - cz;
        if (dx * qDx + dz * qDz < 0 || dx * dx + dz * dz < 1e-6) {
          const qd = Math.sqrt(qDx * qDx + qDz * qDz) || 1;
          const nx = qDx / qd, nz = qDz / qd;
          const proj = dx * nx + dz * nz;
          const penR = Math.min(1.1, R - proj);
          this.contact(i, nx, 0, nz, penR, Cy[o + 5], 1);
          continue;
        }
        const d = Math.sqrt(dx * dx + dz * dz) || 1e-6;
        const penR = Math.min(1.1, R - d);
        const penTop = y1 + r - py[i];
        if (penTop > 0 && penTop < penR && qy[i] >= y1) this.contact(i, 0, 1, 0, penTop, Cy[o + 5], 1);
        else this.contact(i, dx / d, 0, dz / d, penR, Cy[o + 5], 1);
      }

      // 5. Post-obstacle ground floor guarantee (only needed when an obstacle pushed this node)
      if (this.cObstacle[i]) {
        const dgPost = (py[i] - gs.h) * gs.ny - r;
        if (dgPost < 0) {
          const penPost = -dgPost > 0.35 ? 0.08 : -dgPost;
          this.contact(i, gs.nx, gs.ny, gs.nz, penPost, gs.mu, 0);
          if (this.vy[i] < 0) this.vy[i] *= 0.2;
        }
      }
    }

    // Whole-chassis lateral launch transfer when struck by a swinging pendulum hammer (zero GC)
    if (hammerHits > 0) {
      const invHits = 1 / hammerHits;
      const shoveGain = Math.min(0.42, hammerHits * 0.028);
      const sx = hammerShoveX * invHits * shoveGain;
      const sy = Math.min(2.2, hammerShoveY * invHits * shoveGain * 0.45);
      const sz = hammerShoveZ * invHits * shoveGain;
      for (let i = 0; i < this.nodeCount; i++) {
        if (invMass[i] === 0 || nodeDetached[i] !== 0) continue;
        this.vx[i] += sx;
        this.vy[i] += sy;
        this.vz[i] += sz;
      }
    }

    // Post-press stability damping: bleed off residual elastic spring energy across the crushed chassis so it never jitters
    if (pressCrushedNodes > 0) {
      this.pressActive = true;
      for (let i = 0; i < this.nodeCount; i++) {
        if (invMass[i] === 0 || nodeDetached[i] !== 0) continue;
        this.vx[i] *= 0.90;
        this.vy[i] *= 0.85;
        this.vz[i] *= 0.90;
      }
    }

    // 6. Beam-vs-Cylinder edge catch
    if (this.activeCylCount > 0) {
      const { beamA, beamB, flags } = this;
      for (let k = 0; k < this.collideBeamCount; k++) {
        const j = this.collideBeams[k];
        if (flags[j] & BEAM_BROKEN) continue;
        const a = beamA[j], b = beamB[j];
        if (nodeDetached[a] !== 0 || nodeDetached[b] !== 0) continue;
        for (let q = 0; q < this.activeCylCount; q++) {
          const o = this.activeCyls[q] * CYL_STRIDE;
          const cx = Cy[o], cz = Cy[o + 1], R = Cy[o + 2] + 0.06;
          const ex = px[b] - px[a], ez = pz[b] - pz[a];
          const ee = ex * ex + ez * ez;
          if (ee < 1e-8) continue;
          const t = ((cx - px[a]) * ex + (cz - pz[a]) * ez) / ee;
          if (t <= 0.02 || t >= 0.98) continue;
          const yy = py[a] + (py[b] - py[a]) * t;
          if (yy < Cy[o + 3] || yy > Cy[o + 4]) continue;
          const rx = px[a] + ex * t - cx, rz = pz[a] + ez * t - cz;
          const d2 = rx * rx + rz * rz;
          if (d2 >= R * R) continue;
          const d = Math.sqrt(d2) || 1e-6;
          const pen = Math.min(0.16, R - d);
          const nx = rx / d, nz = rz / d;
          const wa = invMass[a] * (1 - t), wb = invMass[b] * t;
          const s = pen / ((1 - t) * wa + t * wb + 1e-12);
          px[a] += nx * s * wa; pz[a] += nz * s * wa;
          px[b] += nx * s * wb; pz[b] += nz * s * wb;
          this.markContact(a, nx, nz); this.markContact(b, nx, nz);
        }
      }
    }

    // 7. Surface Collision Triangles (`coltris`) vs Poles & Sharp Barrier Corners (Anti-Clipping)
    if (runColtris && this.coltriCount > 0 && (this.activeCylCount > 0 || this.boxCornerCount > 0)) {
      this.solveColtris(Cy);
    }
  }

  /**
   * Resolves surface triangle (`coltri`) penetration against vertical cylinders and
   * sharp offset-barrier vertical corners using exact 2D Voronoi barycentric closest-point
   * projection. Prevents poles and barrier edges from poking between lattice nodes.
   */
  private solveColtris(Cy: Float32Array | Float64Array): void {
    const { px, py, pz, qx, qz, invMass, nodeDetached, coltriA, coltriB, coltriC, coltriCount } = this;
    const skinPad = 0.055;

    for (let t = 0; t < coltriCount; t++) {
      const a = coltriA[t], b = coltriB[t], c = coltriC[t];
      if (nodeDetached[a] !== 0 || nodeDetached[b] !== 0 || nodeDetached[c] !== 0) continue;
      const wa = invMass[a], wb = invMass[b], wc = invMass[c];
      if (wa + wb + wc === 0) continue;

      const ax = px[a], az = pz[a];
      const bx = px[b], bz = pz[b];
      const cxT = px[c], czT = pz[c];

      // Guard against stretched detached-part triangles
      const e1x = bx - ax, e1z = bz - az;
      const e2x = cxT - ax, e2z = czT - az;
      if (e1x * e1x + e1z * e1z > 3.2 || e2x * e2x + e2z * e2z > 3.2) continue;

      const minTx = ax < bx ? (ax < cxT ? ax : cxT) : (bx < cxT ? bx : cxT);
      const maxTx = ax > bx ? (ax > cxT ? ax : cxT) : (bx > cxT ? bx : cxT);
      const minTz = az < bz ? (az < czT ? az : czT) : (bz < czT ? bz : czT);
      const maxTz = az > bz ? (az > czT ? az : czT) : (bz > czT ? bz : czT);

      // A) Poles / Bollards vs Coltri
      for (let q = 0; q < this.activeCylCount; q++) {
        const o = this.activeCyls[q] * CYL_STRIDE;
        const pcx = Cy[o], pcz = Cy[o + 1];
        const Reff = Cy[o + 2] + skinPad;
        if (pcx + Reff < minTx || pcx - Reff > maxTx || pcz + Reff < minTz || pcz - Reff > maxTz) continue;
        this.resolvePointVsColtri2D(a, b, c, pcx, pcz, Cy[o + 3], Cy[o + 4], Reff, px, py, pz, qx, qz, wa, wb, wc);
      }

      // B) Sharp Offset-Barrier Corners vs Coltri
      for (let q = 0; q < this.boxCornerCount; q++) {
        const bcx = this.boxCornersX[q], bcz = this.boxCornersZ[q];
        const Reff = 0.085;
        if (bcx + Reff < minTx || bcx - Reff > maxTx || bcz + Reff < minTz || bcz - Reff > maxTz) continue;
        this.resolvePointVsColtri2D(a, b, c, bcx, bcz, 0, this.boxCornerY1[q], Reff, px, py, pz, qx, qz, wa, wb, wc);
      }
    }
  }

  private resolvePointVsColtri2D(
    a: number, b: number, c: number,
    ox: number, oz: number, y0: number, y1: number, Reff: number,
    px: Float32Array, py: Float32Array, pz: Float32Array,
    qx: Float32Array, qz: Float32Array,
    wa: number, wb: number, wc: number,
  ): void {
    const ax = px[a], az = pz[a];
    const bx = px[b], bz = pz[b];
    const cx = px[c], cz = pz[c];

    // Ericson closest-point on 2D triangle (ax,az)-(bx,bz)-(cx,cz) to (ox,oz)
    const abx = bx - ax, abz = bz - az;
    const acx = cx - ax, acz = cz - az;
    const apx = ox - ax, apz = oz - az;
    const d1 = abx * apx + abz * apz;
    const d2 = acx * apx + acz * apz;

    let u = 1, v = 0, w = 0;
    if (d1 <= 0 && d2 <= 0) {
      u = 1; v = 0; w = 0;
    } else {
      const bpx = ox - bx, bpz = oz - bz;
      const d3 = abx * bpx + abz * bpz;
      const d4 = acx * bpx + acz * bpz;
      if (d3 >= 0 && d4 <= d3) {
        u = 0; v = 1; w = 0;
      } else {
        const vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0) {
          v = d1 / (d1 - d3 || 1); u = 1 - v; w = 0;
        } else {
          const cpx = ox - cx, cpz = oz - cz;
          const d5 = abx * cpx + abz * cpz;
          const d6 = acx * cpx + acz * cpz;
          if (d6 >= 0 && d5 <= d6) {
            u = 0; v = 0; w = 1;
          } else {
            const vb = d5 * d2 - d1 * d6;
            if (vb <= 0 && d2 >= 0 && d6 <= 0) {
              w = d2 / (d2 - d6 || 1); u = 1 - w; v = 0;
            } else {
              const va = d3 * d6 - d5 * d4;
              if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
                const tEdge = (d4 - d3) / ((d4 - d3) + (d5 - d6) || 1);
                u = 0; v = 1 - tEdge; w = tEdge;
              } else {
                const denom = 1 / (va + vb + vc || 1);
                v = vb * denom;
                w = vc * denom;
                u = 1 - v - w;
              }
            }
          }
        }
      }
    }

    const qy = u * py[a] + v * py[b] + w * py[c];
    if (qy < y0 - 0.04 || qy > y1 + 0.04) return;

    const nearX = u * ax + v * bx + w * cx;
    const nearZ = u * az + v * bz + w * cz;
    let rx = nearX - ox;
    let rz = nearZ - oz;
    const dist2 = rx * rx + rz * rz;
    if (dist2 >= Reff * Reff) return;

    let d = Math.sqrt(dist2);
    if (d < 1e-4) {
      // Fallback to substep-start barycentric point to prevent tunneling inversion
      rx = (u * qx[a] + v * qx[b] + w * qx[c]) - ox;
      rz = (u * qz[a] + v * qz[b] + w * qz[c]) - oz;
      d = Math.sqrt(rx * rx + rz * rz) || 1;
    }
    const nx = rx / d, nz = rz / d;
    const pen = Math.min(0.14, Reff - (dist2 < 1e-8 ? 0 : d));
    const denomW = u * u * wa + v * v * wb + w * w * wc;
    if (denomW < 1e-12) return;
    const s = pen / denomW;

    px[a] += nx * (s * u * wa); pz[a] += nz * (s * u * wa);
    px[b] += nx * (s * v * wb); pz[b] += nz * (s * v * wb);
    px[c] += nx * (s * w * wc); pz[c] += nz * (s * w * wc);
    if (u > 0.1) this.markContact(a, nx, nz);
    if (v > 0.1) this.markContact(b, nx, nz);
    if (w > 0.1) this.markContact(c, nx, nz);
  }

  private markContact(i: number, nx: number, nz: number): void {
    const preVn = this.vx[i] * nx + this.vz[i] * nz;
    if (!this.cHit[i] || preVn < this.cvn[i]) {
      this.cnx[i] = nx; this.cny[i] = 0; this.cnz[i] = nz;
      this.cvn[i] = Math.min(0, preVn);
    }
    this.cHit[i] = 1;
    this.cObstacle[i] = 1;
  }

  /**
   * Zero-GC inter-part & crumple self-collision pass.
   * Prevents hood, fenders, doors, bumpers, trunk, roof, and engine bay
   * from passing through each other during impacts, rollovers, or crusher compression.
   */
  private solveSelfCollisions(): void {
    const count = this.selfPairCount;
    if (count === 0) return;
    const {
      selfPairA, selfPairB, selfPairMinDist, selfPairMinDist2,
      px, py, pz, invMass, nodeDetached,
    } = this;

    for (let p = 0; p < count; p++) {
      const a = selfPairA[p];
      const b = selfPairB[p];
      if (nodeDetached[a] !== 0 || nodeDetached[b] !== 0) continue;
      const dx = px[b] - px[a];
      const dy = py[b] - py[a];
      const dz = pz[b] - pz[a];
      const d2 = dx * dx + dy * dy + dz * dz;
      const minD2 = selfPairMinDist2[p];
      if (d2 >= minD2 || d2 < 1e-10) continue;

      const wa = invMass[a];
      const wb = invMass[b];
      const wSum = wa + wb;
      if (wSum <= 0) continue;

      const d = Math.sqrt(d2);
      const rawPen = selfPairMinDist[p] - d;
      const pen = rawPen > 0.055 ? 0.055 : rawPen;
      const corr = (pen * 0.72) / (d * wSum);

      const cx = dx * corr;
      const cy = dy * corr;
      const cz = dz * corr;
      px[a] -= cx * wa;
      py[a] -= cy * wa;
      pz[a] -= cz * wa;
      px[b] += cx * wb;
      py[b] += cy * wb;
      pz[b] += cz * wb;
    }
  }

  /** Clamp post-contact normal velocity to -e * v_pre and bleed off whole-chassis elastic springback along the obstacle normal. */
  private applyRestitution(): void {
    const e = this.restitution;
    const { vx, vy, vz, cnx, cny, cnz, cvn, cHit, cObstacle, invMass, nodeDetached } = this;
    const n = this.nodeCount;
    let impact = this.lastImpact;
    let obsHits = 0;
    let sumNx = 0, sumNy = 0, sumNz = 0;
    for (let i = 0; i < n; i++) {
      if (!cHit[i]) continue;
      const pre = cvn[i];
      const nx = cnx[i], ny = cny[i], nz = cnz[i];
      const vn = vx[i] * nx + vy[i] * ny + vz[i] * nz;
      const target = pre < -0.5 ? -e * pre : 0;
      if (vn > target) {
        const d = target - vn;
        vx[i] += nx * d; vy[i] += ny * d; vz[i] += nz * d;
      }
      if (cObstacle[i]) {
        obsHits++;
        sumNx += nx; sumNy += ny; sumNz += nz;
        if (-pre > impact) impact = -pre;
      } else if (-pre > 4.8) {
        // Heavy ground slam / rollover roof impact feeds metallic crunch sound, sparks & telemetry
        const gImpact = (-pre - 1.2) * 1.15;
        if (gImpact > impact) impact = gImpact;
      }
    }

    // Whole-chassis inelastic crash absorption: while obstacle nodes are in contact, bleed off
    // elastic spring recoil along the outward wall normal (and vertical hop on horizontal walls)
    // so the 1.5-ton steel chassis plants heavily into the barrier instead of bouncing like rubber.
    if (obsHits > 0 && impact > 2.2) {
      const nLen = Math.sqrt(sumNx * sumNx + sumNy * sumNy + sumNz * sumNz);
      if (nLen > 1e-4) {
        const invL = 1 / nLen;
        const anx = sumNx * invL, any = sumNy * invL, anz = sumNz * invL;
        const isWallHit = Math.abs(any) < 0.45;
        // Stronger rebound kill on high-speed hits; preserves tangential wall-scraping freely
        const reboundKill = impact > 14 ? 0.52 : impact > 6 ? 0.42 : 0.34;
        for (let i = 0; i < n; i++) {
          if (invMass[i] === 0 || nodeDetached[i] !== 0) continue;
          const vnOut = vx[i] * anx + vy[i] * any + vz[i] * anz;
          if (vnOut > 0.15) {
            const cut = vnOut * reboundKill;
            vx[i] -= anx * cut;
            vy[i] -= any * cut;
            vz[i] -= anz * cut;
          }
          // Prevent unreal upward hop during horizontal wall/pole crashes
          if (isWallHit && vy[i] > 0.6) {
            vy[i] *= 0.84;
          }
        }
      }
    }

    this.lastImpact = impact;
    if (impact > this.peakImpact) this.peakImpact = impact;
  }

  /** Normalised 0..1 damage estimate per zone. */
  zoneDamageRatio(z: Zone): number {
    const cap = this.zoneCapacity[z];
    if (cap <= 0) return 0;
    return Math.min(1, this.zoneDamage[z] / (cap * 0.055));
  }
}
