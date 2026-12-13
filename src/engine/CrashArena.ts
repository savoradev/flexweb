import {
  BackSide, BoxGeometry, BufferGeometry, CanvasTexture, Color, ConeGeometry, CylinderGeometry, DoubleSide, Euler,
  ExtrudeGeometry, Float32BufferAttribute, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial,
  PlaneGeometry, Quaternion, RepeatWrapping, RingGeometry, Shape, SRGBColorSpace, TorusGeometry, Vector2, Vector3,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BOX_STRIDE, CYL_STRIDE, ROLLER_STRIDE, CollisionWorld, GroundSample, SoftBodySolver, SURFACE_FX_ASPHALT, SURFACE_FX_DIRT, SURFACE_FX_ICE } from './SoftBodySolver';
import { getConcreteTextures, getProvingGroundConcreteSlabTextures, isSharedProceduralTexture } from './ProceduralTextures';
import { getCachedLambertMaterial, getCachedStandardMaterial } from './MaterialRegistry';
import { SpatialBoundsItem, SpatialHashGrid } from './SpatialHashGrid';
import type { LoadedModMap } from './ModMapLoader';

/** Y coordinate of the underground pure-white studio showroom floor (far below the y = 0 map). */
export const STUDIO_SHOWROOM_Y = -90;

/**
 * CrashArena (GridMap V2 — 2 km × 2 km Multi-Zone Proving Ground)
 * ---------------------------------------------------------------
 * 2,000 m × 2,000 m (4,000,000 m²) interconnected soft-body proving ground
 * engineered for < 40 total WebGL draw calls and O(1) SpatialHashGrid queries:
 *
 *  1. Crash-Test Lab (Haute Vitesse):
 *     500 m acceleration strip (z = -240 → +260) with 400m/300m/200m/100m/50m
 *     stencils, 3 live radar speed gantries displaying real trap speed in km/h,
 *     100% NCAP barrier, 40% & 25% offset barriers, 30° angled steel wall,
 *     high-strength steel poles, and bollards.
 *  2. Hydraulic Press & Crushers Zone (Northeast):
 *     Double heavy vertical hydraulic press, 4 synchronized swinging pendulum
 *     hammers with real 3D kinematic impulse transfer, and 3 slow progressive
 *     crusher rollers (progressive roof crush without ejection).
 *  3. Endurance & Suspension Circuit (West):
 *     Sinusoidal waves & chatter bars, analytical irregular cobblestones
 *     (Belgian pavé), giant concrete staircase, drift slalom chicane,
 *     and a 270° Asphalt-style helical spiral stunt ramp with landing pad.
 *  4. Mega-Ramps & Jump Canyon (South):
 *     Calibrated 15°, 25°, and 35° launch ramps, giant Mega-Ramp jumping across
 *     a sunken canyon onto a wide sloped landing ramp, plus a Bullseye target.
 *  5. Urban / Light Industrial District (Southeast):
 *     2 drive-through industrial hangars, 28 stacked corrugated shipping
 *     containers, yieldable W-beam highway guardrails, and a large 56 m radius
 *     drift & T-bone roundabout.
 */

interface Ramp { x: number; z: number; yaw: number; len: number; w: number; h: number; baseY?: number; }
interface ElevatedDeck { x: number; z: number; yaw: number; len: number; w: number; y: number; thick: number; }
interface Bump { x0: number; x1: number; z0: number; z1: number; h: number; kind: 'sine' | 'step' | 'plate'; rampLen?: number; color: number; metal?: boolean; }
interface Patch { x0: number; x1: number; z0: number; z1: number; mu: number; color: number; rough: number; name: string; }

interface DynamicBarrier {
  boxIndex: number;
  x0: number; z0: number; yaw0: number;
  x: number; z: number; yaw: number;
  vx: number; vz: number; omega: number;
  tilt: number; vTilt: number;
  hx: number; hy: number; hz: number;
  guardrail: boolean;
  sleepState?: boolean;
}

interface DynamicCone {
  x0: number; z0: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  tiltX: number; tiltZ: number;
  vTiltX: number; vTiltZ: number;
  sleepState?: boolean;
}

interface DynamicBarrel {
  x0: number; z0: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  tiltX: number; tiltZ: number;
  vTiltX: number; vTiltZ: number;
  sleepState?: boolean;
}

interface PendulumHammer {
  boxIndex: number;
  pivotX: number;
  pivotY: number;
  pivotZ: number;
  armLen: number;
  phase: number;
  freq: number;
  ampRad: number;
  vx: number;
  vy: number;
  theta: number;
}

export interface CrashTestPreset {
  id: string;
  label: string;
  x: number; z: number; yaw: number; speedKmh: number;
  lateral?: boolean;
  category?: 'crash' | 'suspension';
}

export interface ArenaMapZone {
  num: number;
  id: string;
  label: string;
  markerX: number;
  markerZ: number;
  spawnX: number;
  spawnZ: number;
  teleportX: number;
  teleportZ: number;
  yaw: number;
  defaultSpeedKmh: number;
  lateral?: boolean;
  category: 'crash' | 'suspension';
}

// Asphalt Unite-Style 270° Spiral Stunt Ramp constants (Northwest open arena)
// θ ∈ [0, 1.5π]: enters heading North (+Z) at (SPIRAL_CX + R, SPIRAL_CZ), climbs 270° CCW,
// and launches East (+X) from (SPIRAL_CX, SPIRAL_CZ - R) over the entry runway onto a wide landing ramp!
const SPIRAL_CX = -255;
const SPIRAL_CZ = 230;
const SPIRAL_R_IN = 30;
const SPIRAL_R_OUT = 46;
const SPIRAL_MAX_H = 13.5;
const SPIRAL_SPAN = 1.5 * Math.PI;

// Perimeter Banked Speedway 4 corners (C1-tangent with straightaways along ±866 m)
const SPEEDWAY_OFF = 752;
const SPEEDWAY_R_IN = 100;
const SPEEDWAY_R_OUT = 128;
const SPEEDWAY_BANK_H = 4.8;

// Northeast 360° Banked Drift Bowl (flush West gate at theta = PI opening to East Spine Ave)
const BOWL_CX = 660;
const BOWL_CZ = 560;
const BOWL_R_IN = 52;
const BOWL_R_OUT = 102;
const BOWL_MAX_H = 6.2;

const SPIRAL_TMP = new Float64Array(3);
const ANALYTIC_TMP = new Float64Array(3);

/**
 * Shared zero-allocation analytical height & partial derivatives (dh/dTheta, dh/dr) for the 270° spiral stunt ramp.
 * Writes [h, dhDTheta, dhDr] into `out`. Identical math is used by `groundAt()` and `spiralRampGeometry()`.
 */
function evalSpiralDeckInto(theta: number, r: number, out: Float64Array): void {
  const s = Math.max(0, Math.min(1, theta / SPIRAL_SPAN));
  // C1-continuous climb: smooth zero-slope quadratic entry (s < 0.16), steady climb, subtle kicker at lip
  let baseU: number;
  let dBaseDs: number;
  if (s < 0.16) {
    const k = 1 / (2 * 0.16 * (1 - 0.08));
    baseU = k * s * s;
    dBaseDs = 2 * k * s;
  } else {
    const slope = 1 / (1 - 0.08);
    baseU = slope * (s - 0.08);
    dBaseDs = slope;
  }
  const hClimb = SPIRAL_MAX_H * baseU;
  const dhClimbDs = SPIRAL_MAX_H * dBaseDs;

  // Radial profile u ∈ [0, 1] (0 = inner edge, 1 = outer edge):
  // Smooth inward banking mid-spiral (up to ~14°) transitioning into a corkscrew roll-kicker at the exit lip (s > 0.82)
  const u = Math.max(0, Math.min(1, (r - SPIRAL_R_IN) / (SPIRAL_R_OUT - SPIRAL_R_IN)));
  const invW = 1 / (SPIRAL_R_OUT - SPIRAL_R_IN);
  const bankEnv = Math.sin(Math.PI * s); // 0 at entry & exit, 1 at mid-spiral
  const dBankEnvDs = Math.PI * Math.cos(Math.PI * s);
  const bankAmp = 2.6 * bankEnv;
  const dBankAmpDs = 2.6 * dBankEnvDs;

  // Asphalt-style subtle outer-lip barrel-roll kicker on the final 18% of the spiral
  let kickerAmp = 0;
  let dKickerDs = 0;
  if (s > 0.82) {
    const t = (s - 0.82) / 0.18;
    const smooth = t * t * (3 - 2 * t);
    const dSmoothDt = 6 * t * (1 - t);
    kickerAmp = 1.65 * smooth;
    dKickerDs = (1.65 / 0.18) * dSmoothDt;
  }

  out[0] = hClimb + bankAmp * u * u + kickerAmp * u * u;
  out[1] = (dhClimbDs + (dBankAmpDs + dKickerDs) * u * u) / SPIRAL_SPAN;
  out[2] = 2 * (bankAmp + kickerAmp) * u * invW;
}

/** Zero-allocation analytical height & world gradient [h, dhdx, dhdz] for all 4 banked perimeter speedway corners. */
function evalSpeedwayBankAt(x: number, z: number, out: Float64Array): boolean {
  const ax = x >= 0 ? x : -x;
  const az = z >= 0 ? z : -z;
  if (ax < SPEEDWAY_OFF || az < SPEEDWAY_OFF) return false;
  const sx = x >= 0 ? 1 : -1;
  const sz = z >= 0 ? 1 : -1;
  const rx = ax - SPEEDWAY_OFF;
  const rz = az - SPEEDWAY_OFF;
  const r2 = rx * rx + rz * rz;
  if (r2 < (SPEEDWAY_R_IN - 0.5) * (SPEEDWAY_R_IN - 0.5) || r2 > (SPEEDWAY_R_OUT + 1.0) * (SPEEDWAY_R_OUT + 1.0)) {
    return false;
  }
  const r = Math.sqrt(r2) || 1;
  const invW = 1 / (SPEEDWAY_R_OUT - SPEEDWAY_R_IN);
  const uRaw = (r - SPEEDWAY_R_IN) * invW;
  const u = uRaw <= 0 ? 0 : uRaw >= 1 ? 1 : uRaw;
  const cosP = rx / r;
  const sinP = rz / r;
  const s2 = 2 * sinP * cosP;
  const c2 = cosP * cosP - sinP * sinP;
  const env = s2 * s2;
  const dEnvDPhi = 4 * s2 * c2;

  const h = SPEEDWAY_BANK_H * env * u * u;
  const dhDr = uRaw > 0 && uRaw < 1 ? SPEEDWAY_BANK_H * env * 2 * u * invW : 0;
  const dhDPhi = SPEEDWAY_BANK_H * dEnvDPhi * u * u;
  const dhDrx = dhDr * cosP - (dhDPhi / r) * sinP;
  const dhDrz = dhDr * sinP + (dhDPhi / r) * cosP;
  out[0] = h;
  out[1] = sx * dhDrx;
  out[2] = sz * dhDrz;
  return true;
}

/** Zero-allocation analytical height & world gradient [h, dhdx, dhdz] for the 360° NE Banked Drift Bowl. */
function evalBowlDeckAt(x: number, z: number, out: Float64Array): boolean {
  if (
    x < BOWL_CX - BOWL_R_OUT - 1 || x > BOWL_CX + BOWL_R_OUT + 1 ||
    z < BOWL_CZ - BOWL_R_OUT - 1 || z > BOWL_CZ + BOWL_R_OUT + 1
  ) return false;
  const rx = x - BOWL_CX;
  const rz = z - BOWL_CZ;
  const r2 = rx * rx + rz * rz;
  if (r2 <= BOWL_R_IN * BOWL_R_IN) {
    out[0] = 0; out[1] = 0; out[2] = 0;
    return true;
  }
  if (r2 > (BOWL_R_OUT + 1.0) * (BOWL_R_OUT + 1.0)) return false;
  const r = Math.sqrt(r2) || 1;
  const invW = 1 / (BOWL_R_OUT - BOWL_R_IN);
  const uRaw = (r - BOWL_R_IN) * invW;
  const u = uRaw >= 1 ? 1 : uRaw;

  const dTheta = Math.atan2(-rz / r, -rx / r);
  const absD = dTheta < 0 ? -dTheta : dTheta;
  let gateEnv = 1;
  let dGateDTheta = 0;
  if (absD <= 0.16) {
    gateEnv = 0;
  } else if (absD < 0.44) {
    const t = (absD - 0.16) / 0.28;
    gateEnv = t * t * (3 - 2 * t);
    dGateDTheta = ((dTheta >= 0 ? 1 : -1) * (6 * t * (1 - t))) / 0.28;
  }

  const h = BOWL_MAX_H * u * u * gateEnv;
  const dhDr = uRaw < 1 ? BOWL_MAX_H * 2 * u * invW * gateEnv : 0;
  const dhDTheta = BOWL_MAX_H * u * u * dGateDTheta;
  const cosT = rx / r;
  const sinT = rz / r;
  out[0] = h;
  out[1] = dhDr * cosT - (dhDTheta / r) * sinT;
  out[2] = dhDr * sinT + (dhDTheta / r) * cosT;
  return true;
}

// Sunken Jump Canyon bounds (South Mega-Ramp zone)
const CANYON_X0 = -45;
const CANYON_X1 = 45;
const CANYON_Z0 = -606;
const CANYON_Z1 = -542;
const CANYON_FLOOR_Y = 0;

export class CrashArena implements CollisionWorld {
  boxes: Float32Array;
  readonly cyls: Float32Array;
  readonly rollers: Float32Array;
  readonly rollerCount = 0;
  boxCount = 0;
  cylCount = 0;
  private readonly stockBoxes: Float32Array;
  private readonly stockBoxCount: number;
  private readonly stockCylCount: number;
  private stockMapZones: ArenaMapZone[] = [];
  private customMap: LoadedModMap | null = null;
  readonly ramps: Ramp[] = [];
  readonly decks: ElevatedDeck[] = [];
  readonly bumps: Bump[] = [];
  readonly patches: Patch[] = [];
  /** 2,000 m × 2,000 m (2 km × 2 km) proving ground half-extent. */
  readonly asphaltHalf = 1000;
  readonly group = new Group();

  /** Quick presets (1..9 keyboard shortcuts + Main Menu live crash showcase). */
  readonly presets: CrashTestPreset[] = [
    { id: 'wall', label: 'Frontal NCAP Wall', x: 0, z: 224, yaw: 0, speedKmh: 72, category: 'crash' },
    { id: 'offset', label: '40% Offset Barrier', x: -18 + 1.1 + 0.94 - 0.75, z: 224, yaw: 0, speedKmh: 76, category: 'crash' },
    { id: 'pole', label: 'Center Steel Pole', x: 16, z: 224, yaw: 0, speedKmh: 68, category: 'crash' },
    { id: 'bollard', label: 'Urban Bollards', x: 30, z: 224, yaw: 0, speedKmh: 58, category: 'crash' },
    { id: 'side', label: 'Side Pole Sled', x: 46, z: 261.75, yaw: Math.PI / 2, speedKmh: 42, lateral: true, category: 'crash' },
    { id: 'ramp', label: '25° Launch Ramp', x: -24, z: -295, yaw: Math.PI, speedKmh: 98, category: 'suspension' },
    { id: 'small-overlap', label: '25% Small Overlap', x: -32 + 0.7 + 0.94 - 0.47, z: 224, yaw: 0, speedKmh: 78, category: 'crash' },
    { id: 'angled', label: '30° Angled Steel Wall', x: 64, z: 224, yaw: 0, speedKmh: 75, category: 'crash' },
    { id: 'suspension', label: 'Endurance Suspension', x: -180, z: -235, yaw: 0, speedKmh: 48, category: 'suspension' },
  ];

  /** Numbered stations across all zones on the Overhead Map (swapped dynamically for custom map mods). */
  mapZones: ArenaMapZone[] = [
    // Zone 1: High-Speed Crash-Test Lab (z = -240 -> +260)
    { num: 1, id: 'wall', label: '1. Full-Width NCAP Wall (500m Runway)', markerX: 0, markerZ: 260, spawnX: 0, spawnZ: 80, teleportX: 0, teleportZ: -180, yaw: 0, defaultSpeedKmh: 120, category: 'crash' },
    { num: 2, id: 'offset', label: '2. 40% Offset Deformable Barrier', markerX: -18, markerZ: 260, spawnX: -16.71, spawnZ: 140, teleportX: -16.71, teleportZ: 185, yaw: 0, defaultSpeedKmh: 95, category: 'crash' },
    { num: 3, id: 'small-overlap', label: '3. 25% Small Overlap Barrier', markerX: -32, markerZ: 260, spawnX: -30.83, spawnZ: 140, teleportX: -30.83, teleportZ: 185, yaw: 0, defaultSpeedKmh: 95, category: 'crash' },
    { num: 4, id: 'pole', label: '4. High-Strength Steel Pole', markerX: 16, markerZ: 260, spawnX: 16, spawnZ: 150, teleportX: 16, teleportZ: 195, yaw: 0, defaultSpeedKmh: 85, category: 'crash' },
    { num: 5, id: 'bollard', label: '5. Concrete Urban Bollards', markerX: 30, markerZ: 260, spawnX: 30, spawnZ: 155, teleportX: 30, teleportZ: 200, yaw: 0, defaultSpeedKmh: 75, category: 'crash' },
    { num: 6, id: 'side', label: '6. Side-Impact Pole Sled', markerX: 46, markerZ: 260, spawnX: 46, spawnZ: 261.75, teleportX: 46, teleportZ: 220, yaw: Math.PI / 2, defaultSpeedKmh: 46, lateral: true, category: 'crash' },
    { num: 7, id: 'angled', label: '7. 30° Angled Steel Wall', markerX: 64, markerZ: 260, spawnX: 64, spawnZ: 155, teleportX: 64, teleportZ: 195, yaw: 0, defaultSpeedKmh: 90, category: 'crash' },

    // Zone 2: Hydraulic Press & Pendulum Hammers (Northeast)
    { num: 8, id: 'double-press', label: '8. Heavy Double Hydraulic Press', markerX: 195, markerZ: 158, spawnX: 195, spawnZ: 112, teleportX: 195, teleportZ: 150, yaw: 0, defaultSpeedKmh: 55, category: 'crash' },
    { num: 9, id: 'pendulums', label: '9. Synchronized Pendulum Hammers', markerX: 245, markerZ: 154, spawnX: 245, spawnZ: 92, teleportX: 245, teleportZ: 105, yaw: 0, defaultSpeedKmh: 65, category: 'crash' },

    // Zone 3: Endurance & Suspension Circuit (West)
    { num: 10, id: 'sine-whoops', label: '10. Sinusoidal Waves & Chatter Bars', markerX: -180, markerZ: -60, spawnX: -180, spawnZ: -235, teleportX: -180, teleportZ: -225, yaw: 0, defaultSpeedKmh: 55, category: 'suspension' },
    { num: 11, id: 'cobbles-stairs', label: '11. Cobblestones & Giant Staircase', markerX: -255, markerZ: -120, spawnX: -230, spawnZ: -235, teleportX: -280, teleportZ: -220, yaw: 0, defaultSpeedKmh: 48, category: 'suspension' },
    { num: 12, id: 'spiral-ramp', label: '12. Asphalt Spiral Stunt Ramp', markerX: -255, markerZ: 268, spawnX: -217, spawnZ: 125, teleportX: -217, teleportZ: 140, yaw: 0, defaultSpeedKmh: 165, category: 'suspension' },

    // Zone 4: Mega-Ramps & Jump Canyon (South)
    { num: 13, id: 'triple-ramps', label: '13. 15° / 25° / 35° Ramps & Bullseye', markerX: -24, markerZ: -355, spawnX: -24, spawnZ: -265, teleportX: 68, teleportZ: -275, yaw: Math.PI, defaultSpeedKmh: 115, category: 'suspension' },
    { num: 14, id: 'mega-canyon', label: '14. Mega-Ramp & Canyon Jump', markerX: 0, markerZ: -565, spawnX: 0, spawnZ: -410, teleportX: 0, teleportZ: -425, yaw: Math.PI, defaultSpeedKmh: 165, category: 'suspension' },

    // Zone 5: Urban / Light Industrial District (Southeast)
    { num: 15, id: 'roundabout', label: '15. Drift Roundabout & Guardrails', markerX: 380, markerZ: -220, spawnX: 255, spawnZ: -206, teleportX: 310, teleportZ: -206, yaw: Math.PI / 2, defaultSpeedKmh: 105, category: 'crash' },
    { num: 16, id: 'industrial', label: '16. Drive-Through Hangars & Containers', markerX: 390, markerZ: -380, spawnX: 260, spawnZ: -285, teleportX: 395, teleportZ: -310, yaw: Math.PI, defaultSpeedKmh: 125, category: 'crash' },

    // Zone 6: Extended Extreme Crash-Test Stations (#17 – #22)
    { num: 17, id: 'steel-wedge', label: '17. Steel V-Wedge Splitter', markerX: 92, markerZ: 260, spawnX: 92, spawnZ: 150, teleportX: 92, teleportZ: 195, yaw: 0, defaultSpeedKmh: 130, category: 'crash' },
    { num: 18, id: 'bridge-drop', label: '18. High-Speed Jump Wall Slam', markerX: -95, markerZ: 175, spawnX: -95, spawnZ: 55, teleportX: -95, teleportZ: 100, yaw: 0, defaultSpeedKmh: 120, category: 'crash' },
    { num: 19, id: 'bollard-corridor', label: '19. Staggered Steel Bollard Gauntlet', markerX: 112, markerZ: 220, spawnX: 112, spawnZ: 130, teleportX: 112, teleportZ: 165, yaw: 0, defaultSpeedKmh: 110, category: 'crash' },
    { num: 20, id: 'ramp-wall-east', label: '20. Airborne Ramp-to-Wall Slam', markerX: 46, markerZ: 108, spawnX: 46, spawnZ: -25, teleportX: 46, teleportZ: 15, yaw: 0, defaultSpeedKmh: 125, category: 'crash' },
    { num: 21, id: 'cliff-drop', label: '21. Heavy Cliff Drop & Suspension Slam', markerX: -125, markerZ: -355, spawnX: -125, spawnZ: -245, teleportX: -125, teleportZ: -285, yaw: Math.PI, defaultSpeedKmh: 110, category: 'suspension' },
    { num: 22, id: 'demolition-gauntlet', label: '22. Demolition Blocks & Ramp Gauntlet', markerX: -46, markerZ: 74, spawnX: -46, spawnZ: -30, teleportX: -46, teleportZ: 15, yaw: 0, defaultSpeedKmh: 135, category: 'crash' },
    { num: 23, id: 'roll-slalom', label: '23. Low-Clearance Roll-Slalom Bumps', markerX: -380, markerZ: -80, spawnX: -380, spawnZ: -235, teleportX: -380, teleportZ: -225, yaw: 0, defaultSpeedKmh: 52, category: 'suspension' },
    { num: 24, id: 'highspeed-crests', label: '24. High-Speed Undulation & Rebound Lane', markerX: -430, markerZ: -80, spawnX: -430, spawnZ: -235, teleportX: -430, teleportZ: -225, yaw: 0, defaultSpeedKmh: 115, category: 'suspension' },

    // Zone 7: New Stunt, Drift & Crash Expansions (#25 – #28)
    { num: 25, id: 'drift-chicane', label: '25. Drift Slalom & Barrier Chicane', markerX: -330, markerZ: -80, spawnX: -330, spawnZ: -235, teleportX: -330, teleportZ: -225, yaw: 0, defaultSpeedKmh: 95, category: 'suspension' },
    { num: 26, id: 'drift-gymkhana', label: '26. Open-Tarmac Drift & Gymkhana Pad', markerX: 255, markerZ: 0, spawnX: 255, spawnZ: -52, teleportX: 255, teleportZ: -45, yaw: 0, defaultSpeedKmh: 90, category: 'suspension' },
    { num: 27, id: 'north-crash-yard', label: '27. North Container & Pillar Crash Yard', markerX: 0, markerZ: 380, spawnX: 0, spawnZ: 295, teleportX: 0, teleportZ: 305, yaw: 0, defaultSpeedKmh: 120, category: 'crash' },
    { num: 28, id: 'sw-stunt-corridor', label: '28. Southwest Speed-Run & Twin Stunt Jumps', markerX: -276, markerZ: -385, spawnX: -276, spawnZ: -285, teleportX: -276, teleportZ: -295, yaw: Math.PI, defaultSpeedKmh: 135, category: 'suspension' },

    // Zone 8: Full-Map Speedway, Touge & Extreme North Complex (#29 – #35)
    { num: 29, id: 'banked-speedway', label: '29. Banked Perimeter Speedway (NE Corner)', markerX: 830, markerZ: 830, spawnX: 866, spawnZ: 480, teleportX: 866, teleportZ: 540, yaw: 0, defaultSpeedKmh: 210, category: 'suspension' },
    { num: 30, id: 'nw-touge', label: '30. Northwest Touge Drift Circuit', markerX: -665, markerZ: 635, spawnX: -665, spawnZ: 495, teleportX: -665, teleportZ: 515, yaw: 0, defaultSpeedKmh: 110, category: 'suspension' },
    { num: 31, id: 'north-skyway', label: '31. North Skyway Viaduct & Underpass', markerX: -230, markerZ: 595, spawnX: -230, spawnZ: 465, teleportX: -230, teleportZ: 470, yaw: 0, defaultSpeedKmh: 135, category: 'suspension' },
    { num: 32, id: 'north-funnel', label: '32. North Extreme Funnel & Sawtooth Lab', markerX: 0, markerZ: 675, spawnX: 0, spawnZ: 520, teleportX: 0, teleportZ: 550, yaw: 0, defaultSpeedKmh: 150, category: 'crash' },
    { num: 33, id: 'north-tabletops', label: '33. North Table-Top Triple Jump Line', markerX: 245, markerZ: 635, spawnX: 195, spawnZ: 470, teleportX: 195, teleportZ: 485, yaw: 0, defaultSpeedKmh: 145, category: 'suspension' },
    { num: 34, id: 'ne-drift-bowl', label: '34. Northeast 360° Banked Drift Bowl', markerX: 660, markerZ: 560, spawnX: 525, spawnZ: 560, teleportX: 545, teleportZ: 560, yaw: Math.PI * 0.5, defaultSpeedKmh: 115, category: 'suspension' },
    { num: 35, id: 'ne-stunt-deck', label: '35. Northeast Multi-Level Stunt Deck', markerX: 445, markerZ: 300, spawnX: 445, spawnZ: 185, teleportX: 445, teleportZ: 205, yaw: 0, defaultSpeedKmh: 100, category: 'suspension' },

    // Zone 9: East Drift Skidpad, Twin Tunnels & SE Circuits (#36 – #39)
    { num: 36, id: 'east-skidpad', label: '36. West Triple-Surface Drift Skidpad', markerX: 695, markerZ: 0, spawnX: 545, spawnZ: 0, teleportX: 565, teleportZ: 0, yaw: Math.PI * 0.5, defaultSpeedKmh: 95, category: 'suspension' },
    { num: 37, id: 'east-tunnels', label: '37. West Twin Highway Tunnels & Overpass', markerX: 690, markerZ: -320, spawnX: 640, spawnZ: -450, teleportX: 640, teleportZ: -435, yaw: 0, defaultSpeedKmh: 145, category: 'crash' },
    { num: 38, id: 'se-drift-circuit', label: '38. Southeast Technical Drift Circuit', markerX: 665, markerZ: -660, spawnX: 555, spawnZ: -515, teleportX: 555, teleportZ: -545, yaw: Math.PI, defaultSpeedKmh: 115, category: 'suspension' },
    { num: 39, id: 'se-sky-bridge', label: '39. Southeast Sky-Bridge Jump Arena', markerX: 300, markerZ: -665, spawnX: 240, spawnZ: -495, teleportX: 240, teleportZ: -515, yaw: Math.PI, defaultSpeedKmh: 155, category: 'suspension' },

    // Zone 10: Far West Hills, SW Rallycross, South Overpass & Central Split-Mu (#40 – #44)
    { num: 40, id: 'west-mega-hills', label: '40. Far East Mega-Hills & Roller Valley', markerX: -530, markerZ: -40, spawnX: -530, spawnZ: -455, teleportX: -530, teleportZ: -435, yaw: 0, defaultSpeedKmh: 115, category: 'suspension' },
    { num: 41, id: 'west-pyramids', label: '41. East Cross-Axle Twister & Pyramid Stairs', markerX: -690, markerZ: -60, spawnX: -690, spawnZ: -455, teleportX: -690, teleportZ: -435, yaw: 0, defaultSpeedKmh: 90, category: 'suspension' },
    { num: 42, id: 'sw-rallycross', label: '42. Southwest Mixed-Surface Rallycross', markerX: -660, markerZ: -660, spawnX: -540, spawnZ: -520, teleportX: -540, teleportZ: -555, yaw: Math.PI, defaultSpeedKmh: 120, category: 'suspension' },
    { num: 43, id: 'south-overpass', label: '43. South Overpass Jump & Steel Splitter', markerX: -295, markerZ: -655, spawnX: -255, spawnZ: -500, teleportX: -255, teleportZ: -525, yaw: Math.PI, defaultSpeedKmh: 155, category: 'crash' },
    { num: 44, id: 'central-split-mu', label: '44. Central Split-Mu ABS/ESC & Wall-Tap Pad', markerX: 150, markerZ: -55, spawnX: 150, spawnZ: -200, teleportX: 150, teleportZ: -185, yaw: 0, defaultSpeedKmh: 110, category: 'suspension' },
  ];

  private boxList: number[][] = [];
  private cylList: number[][] = [];
  private readonly steelBoxIndices = new Set<number>();
  private readonly dynamicBoxIndices = new Set<number>();
  private readonly pressBoxSet = new Set<number>();
  private readonly pendulumByBox = new Map<number, PendulumHammer>();
  private readonly dynBarrierByBox = new Map<number, DynamicBarrier>();
  private readonly hangarWallIndices = new Set<number>();
  private readonly containerBoxIndices: { idx: number; color: number }[] = [];
  private readonly lampPostIndices = new Set<number>();

  // O(1) CSR Spatial Hash Grids (zero allocations during queries)
  private readonly staticBoxGrid: SpatialHashGrid;
  private readonly staticBoxIds: Int32Array;
  private readonly dynamicBoxIds: Int32Array;
  private readonly cylGrid: SpatialHashGrid;
  private readonly bumpGrid: SpatialHashGrid;
  private readonly rampGrid: SpatialHashGrid;
  private readonly deckGrid: SpatialHashGrid;
  private readonly patchGrid: SpatialHashGrid;

  // Dynamic machinery & prop state
  private simTime = 0;
  private readonly pressBoxIds: number[] = [];
  private readonly pendulums: PendulumHammer[] = [];
  private readonly dynBarriers: DynamicBarrier[] = [];
  private readonly dynCones: DynamicCone[] = [];
  private readonly dynBarrels: DynamicBarrel[] = [];
  private readonly dynBlocks: DynamicBarrel[] = [];

  // Batched dynamic InstancedMeshes (all animated obstacles in just 7 draw calls!)
  private dynJerseyMesh: InstancedMesh | null = null;
  private dynJerseyMap: number[] = [];
  private dynGuardrailMesh: InstancedMesh | null = null;
  private dynGuardrailMap: number[] = [];
  private dynConeMesh: InstancedMesh | null = null;
  private dynBarrelMesh: InstancedMesh | null = null;
  private dynBlockMesh: InstancedMesh | null = null;
  private dynHazardMachineryMesh: InstancedMesh | null = null; // 2 press heads + 4 pendulum heads
  private dynSteelMachineryMesh: InstancedMesh | null = null;  // 4 press pistons + 4 pendulum arms + 3 crusher rollers
  private rollerSpin = 0;

  // Live Radar Speed Gantry CanvasTexture (zero-alloc throttled redraw)
  private radarCanvas: HTMLCanvasElement | null = null;
  private radarCtx: CanvasRenderingContext2D | null = null;
  private radarTex: CanvasTexture | null = null;
  private lastRadarKmh = -1;

  // Zero-alloc scratch transforms
  private readonly tmpMat = new Matrix4();
  private readonly tmpPos = new Vector3();
  private readonly tmpQuat = new Quaternion();
  private readonly tmpEuler = new Euler();
  private readonly tmpScale = new Vector3(1, 1, 1);
  private asphaltMat: MeshStandardMaterial | null = null;
  private lampHeadMat: MeshLambertMaterial | null = null;
  private lastWetness = -1;
  private lastNightFactor = -1;
  private readonly puddleUniforms = {
    uPuddleWet: { value: 0 },
    uPuddleTime: { value: 0 },
  };

  /** Advance rain puddle ripple animation (zero allocations). */
  tickPuddles(dt: number): void {
    if (this.puddleUniforms.uPuddleWet.value > 0.02) {
      this.puddleUniforms.uPuddleTime.value = (this.puddleUniforms.uPuddleTime.value + dt) % 1000;
    }
  }

  /** Dynamically form reflective rain puddles, lower asphalt roughness & boost wet reflections. */
  setWetness(wetness: number): void {
    const w = Math.max(0, Math.min(1, wetness));
    this.customMap?.setWetness?.(w);
    this.puddleUniforms.uPuddleWet.value = w;
    if (!this.asphaltMat || Math.abs(w - this.lastWetness) < 0.002) return;
    this.lastWetness = w;
    this.asphaltMat.roughness = 1.0 - w * 0.56; // 1.0 dry -> 0.44 damp surround (puddles drop to 0.03 in shader)
    this.asphaltMat.metalness = w * 0.08;
    this.asphaltMat.envMapIntensity = 0.14 + w * 1.45;
    const tint = 1.0 - w * 0.24;
    this.asphaltMat.color.setRGB(tint, tint, tint);
    const ns = 0.65 - w * 0.22;
    this.asphaltMat.normalScale.set(ns, ns);
  }

  /** Dynamically illuminate roadside arena streetlamps in Night Mode with zero allocations. */
  setNightFactor(nightFactor: number): void {
    const n = Math.max(0, Math.min(1, nightFactor));
    this.customMap?.setNightFactor?.(n);
    if (!this.lampHeadMat || Math.abs(n - this.lastNightFactor) < 0.005) return;
    this.lastNightFactor = n;
    this.lampHeadMat.emissiveIntensity = 0.06 + n * 3.14;
  }

  /** Fast O(1) check whether (x, z) lies on a wet asphalt / puddle patch. */
  isWetPatchAt(x: number, z: number): boolean {
    if (this.customMap) return false;
    const cell = this.patchGrid.cellAt(x, z);
    if (cell < 0) return false;
    const start = this.patchGrid.cellStart[cell];
    const end = start + this.patchGrid.cellCount[cell];
    for (let k = start; k < end; k++) {
      const p = this.patches[this.patchGrid.cellItems[k]];
      if (p.mu <= 0.56 && x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1) return true;
    }
    return false;
  }

  constructor() {
    // ================================================================
    // ZONE 1: HIGH-SPEED CRASH-TEST LAB (x in [-80, +80], z = -240 -> +260)
    // ================================================================
    // 100% Full Frontal NCAP Wall, 40% Offset Honeycomb, 25% Small Overlap
    this.addBox(0, 1.15, 260, 6.8, 1.15, 0.9, 0, 0.72);
    this.addBox(-18, 0.9, 260, 1.1, 0.9, 1.1, 0, 0.72);
    this.addBox(-32, 0.95, 260, 0.7, 0.95, 1.1, 0, 0.76);

    // High-strength steel poles & urban bollards
    this.addCyl(16, 260, 0.15, 0, 6.8, 0.42);
    for (let i = 0; i < 7; i++) this.addCyl(26.4 + i * 1.2, 260, 0.105, 0, 1.05, 0.5);
    this.addCyl(46, 260, 0.15, 0, 6.8, 0.42);

    // 30-degree angled steel deflection wall
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(64, 1.2, 260, 3.8, 1.2, 0.5, 0.52, 0.44);

    // Movable concrete Jersey barrier chicane along main runway flank
    for (let i = 0; i < 8; i++) {
      const bx = -7.5 - (i % 4) * 2.8;
      const bz = 150 + i * 5.2;
      const byaw = 0.42;
      const bIdx = this.boxList.length;
      this.dynamicBoxIndices.add(bIdx);
      this.addBox(bx, 0.42, bz, 0.30, 0.42, 1.35, byaw, 0.55);
      this.dynBarriers.push({
        boxIndex: bIdx, x0: bx, z0: bz, yaw0: byaw, x: bx, z: bz, yaw: byaw,
        vx: 0, vz: 0, omega: 0, tilt: 0, vTilt: 0, hx: 0.30, hy: 0.42, hz: 1.35, guardrail: false,
      });
    }

    // 24 Movable construction cones along radar trap & roundabout entry
    for (let i = 0; i < 12; i++) {
      const side = i % 2 === 0 ? -4.2 : 4.2;
      const cz = 110 + Math.floor(i / 2) * 22;
      this.dynCones.push({ x0: side, z0: cz, x: side, y: 0, z: cz, vx: 0, vy: 0, vz: 0, tiltX: 0, tiltZ: 0, vTiltX: 0, vTiltZ: 0 });
    }
    for (let i = 0; i < 12; i++) {
      const cx = 24.5 + (i % 3) * 5.5;
      const cz = 232 + Math.floor(i / 3) * 5.5;
      this.dynCones.push({ x0: cx, z0: cz, x: cx, y: 0, z: cz, vx: 0, vy: 0, vz: 0, tiltX: 0, tiltZ: 0, vTiltX: 0, vTiltZ: 0 });
    }

    // ================================================================
    // ZONE 2: HYDRAULIC PRESS, PENDULUM HAMMERS & CRUSHER ROLLERS (x in [175, 315], z in [90, 210])
    // ================================================================
    // A. Double Heavy Vertical Hydraulic Press at x = 195, z = 148 & z = 162
    for (const pz of [148, 162]) {
      const pIdx = this.boxList.length;
      this.pressBoxIds.push(pIdx);
      this.pressBoxSet.add(pIdx);
      this.dynamicBoxIndices.add(pIdx);
      this.addBox(195, 2.4, pz, 1.55, 0.55, 0.92, 0, 0.68);
      // Gantry support legs (solid steel)
      this.steelBoxIndices.add(this.boxList.length);
      this.addBox(191.6, 2.6, pz, 0.28, 2.6, 0.28, 0, 0.5);
      this.steelBoxIndices.add(this.boxList.length);
      this.addBox(198.4, 2.6, pz, 0.28, 2.6, 0.28, 0, 0.5);
    }

    // B. 4 Synchronized Swinging Pendulum Hammers along x = 245, z = 126..174
    for (let i = 0; i < 4; i++) {
      const pz = 126 + i * 16;
      const bIdx = this.boxList.length;
      this.dynamicBoxIndices.add(bIdx);
      this.addBox(245, 1.15, pz, 0.85, 0.62, 0.72, 0, 0.52);
      const pend: PendulumHammer = {
        boxIndex: bIdx,
        pivotX: 245,
        pivotY: 7.4,
        pivotZ: pz,
        armLen: 6.25,
        phase: i * Math.PI * 0.75, // alternating synchronized gauntlet
        freq: 1.72,
        ampRad: 0.72,
        vx: 0,
        vy: 0,
        theta: 0,
      };
      this.pendulums.push(pend);
      this.pendulumByBox.set(bIdx, pend);
      // Overhead A-frame gantry columns outside lane
      this.steelBoxIndices.add(this.boxList.length);
      this.addBox(238.5, 3.7, pz, 0.3, 3.7, 0.3, 0, 0.5);
      this.steelBoxIndices.add(this.boxList.length);
      this.addBox(251.5, 3.7, pz, 0.3, 3.7, 0.3, 0, 0.5);
    }

    this.rollers = new Float32Array(0);

    // ================================================================
    // ZONE 3: ENDURANCE & SUSPENSION CIRCUIT (West: x in [-450, -160], z in [-240, +285])
    // ================================================================
    // Lane A (x = -180): Low-clearance steel chatter bars + smooth sinusoidal whoops + gentle alternating moguls
    for (let i = 0; i < 14; i++) {
      const z0 = -215 + i * 2.4;
      this.bumps.push({ x0: -183.2, x1: -176.8, z0, z1: z0 + 0.72, h: 0.048, kind: 'sine', color: 0x94a3b8, metal: true });
    }
    for (let i = 0; i < 10; i++) {
      const z0 = -165 + i * 7.6;
      this.bumps.push({ x0: -183.2, x1: -176.8, z0, z1: z0 + 5.2, h: 0.13, kind: 'sine', color: 0xd97706 });
    }
    for (let i = 0; i < 14; i++) {
      const z0 = -75 + i * 5.4;
      const left = i % 2 === 0;
      this.bumps.push({
        x0: left ? -180.1 : -183.2,
        x1: left ? -176.8 : -179.9,
        z0,
        z1: z0 + 3.4,
        h: 0.115,
        kind: 'sine',
        color: left ? 0xeab308 : 0x64748b,
        metal: true,
      });
    }
    for (let i = 0; i < 4; i++) {
      const z0 = 15 + i * 19;
      this.bumps.push({ x0: -183.2, x1: -176.8, z0, z1: z0 + 11.0, h: 0.14 + i * 0.025, kind: 'step', rampLen: 5.5, color: 0x64748b });
    }

    // Lane B (x = -230, z = -220..+60): Irregular Belgian Cobblestones (analytical in groundAt + visual patch)
    this.patches.push({ x0: -234.5, x1: -225.5, z0: -220, z1: 60, mu: 0.86, color: 0x57534e, rough: 0.95, name: 'Cobblestones' });

    // Lane C (x = -280, z = -205..-85): Bumper-Safe Ascending & Descending Concrete Staircase (10 low steps up, deck, 10 steps down)
    // Handled analytically in groundAt + visual step meshes!

    // Lane D (x = -330, z = -220..+60): High-Speed Drift Slalom & Jersey Barrier Chicane (replaces removed articulation ditches)
    for (let i = 0; i < 8; i++) {
      const cz = -195 + i * 32;
      const side = (i & 1) === 0 ? -1 : 1;
      // Alternating concrete chicane blocks with generous 7 m drift gate width
      this.addBox(-330 + side * 4.6, 0.55, cz, 2.2, 0.55, 0.65, side * 0.22, 0.68);
      this.addCyl(-330 + side * 2.1, cz, 0.45, 0, 1.05, 0.85); // apex tire stack
      this.dynCones.push({
        x0: -330 - side * 4.8, z0: cz + 14, x: -330 - side * 4.8, y: 0, z: cz + 14,
        vx: 0, vy: 0, vz: 0, tiltX: 0, tiltZ: 0, vTiltX: 0, vTiltZ: 0,
      });
    }

    // Lane E (x = -380, z = -210..+45): Low-Clearance Asymmetric Roll-Slalom Speed Humps (flexes anti-roll bars cleanly)
    for (let i = 0; i < 16; i++) {
      const z0 = -210 + i * 15.0;
      const left = i % 2 === 0;
      this.bumps.push({
        x0: left ? -380.2 : -383.8,
        x1: left ? -376.2 : -379.8,
        z0,
        z1: z0 + 3.6,
        h: 0.085,
        kind: 'sine',
        color: left ? 0xf59e0b : 0x38bdf8,
      });
    }

    // Lane F (x = -430, z = -210..+45): High-Speed Long-Wave Compression & Crest Undulations (100–140 km/h rebound test)
    for (let i = 0; i < 7; i++) {
      const z0 = -210 + i * 36.0;
      this.bumps.push({
        x0: -434.0,
        x1: -426.0,
        z0,
        z1: z0 + 22.0,
        h: 0.28,
        kind: 'sine',
        color: 0x475569,
      });
    }

    // ---- Asphalt Unite-Style 270° Spiral Stunt Ramp Colliders (Outer Guardrails, Support Piers & Landing Ramp) ----
    const spiralWallSegs = 27;
    for (let s = 0; s < spiralWallSegs; s++) {
      const a0 = (SPIRAL_SPAN * s) / spiralWallSegs;
      const a1 = (SPIRAL_SPAN * (s + 1)) / spiralWallSegs;
      const am = 0.5 * (a0 + a1);
      const Rw = SPIRAL_R_OUT + 0.45;
      const wx = SPIRAL_CX + Math.cos(am) * Rw;
      const wz = SPIRAL_CZ + Math.sin(am) * Rw;
      evalSpiralDeckInto(am, SPIRAL_R_OUT, SPIRAL_TMP);
      const hDeck = SPIRAL_TMP[0];
      const segHalfL = Rw * Math.sin((a1 - a0) * 0.54);
      const yaw = Math.atan2(-Math.sin(am), Math.cos(am));
      this.steelBoxIndices.add(this.boxList.length);
      this.addBox(wx, hDeck + 0.65, wz, 0.35, 0.85, segHalfL, yaw, 0.32);
    }
    // Underneath cylindrical concrete support piers (solid collision so cars can drive under cleanly without clipping)
    for (let p = 1; p <= 8; p++) {
      const ang = (SPIRAL_SPAN * p) / 8.2;
      evalSpiralDeckInto(ang, SPIRAL_R_IN + 2.5, SPIRAL_TMP);
      const hIn = SPIRAL_TMP[0];
      evalSpiralDeckInto(ang, SPIRAL_R_OUT - 2.5, SPIRAL_TMP);
      const hOut = SPIRAL_TMP[0];
      if (hIn > 1.4) {
        this.addCyl(SPIRAL_CX + Math.cos(ang) * (SPIRAL_R_IN + 2.5), SPIRAL_CZ + Math.sin(ang) * (SPIRAL_R_IN + 2.5), 1.05, 0, hIn - 0.15, 0.65);
      }
      if (hOut > 1.4) {
        this.addCyl(SPIRAL_CX + Math.cos(ang) * (SPIRAL_R_OUT - 2.5), SPIRAL_CZ + Math.sin(ang) * (SPIRAL_R_OUT - 2.5), 1.05, 0, hOut - 0.15, 0.65);
      }
    }
    // Wide sloped landing ramp east of the spiral exit lip (car flies East over the entry runway at x = -217 and lands smoothly!)
    this.ramps.push({ x: -145, z: 192, yaw: -Math.PI * 0.5, len: 40.0, w: 18.0, h: 8.6 });

    // ================================================================
    // FILLED OPEN-SPACE ZONES (Zero empty dead stretches, 100% batched/instanced)
    // ================================================================
    // A. Open-Tarmac Drift & Gymkhana Pad (East-Central: x in [165, 345], z in [-55, 55])
    //    Two wide figure-8 apex tire islands + knockable barrels + central stunt jump
    for (const [ix, iz] of [[215, 0], [295, 0]] as const) {
      this.addCyl(ix, iz, 2.2, 0, 1.35, 0.85);
      for (let t = 0; t < 6; t++) {
        const a = (t / 6) * Math.PI * 2;
        this.addCyl(ix + Math.cos(a) * 3.1, iz + Math.sin(a) * 3.1, 0.45, 0, 0.95, 0.9);
      }
    }
    // Central drift-pad twin crossover stunt jump
    this.ramps.push({ x: 255, z: -26, yaw: 0, len: 12.0, w: 7.0, h: 2.6 });
    this.ramps.push({ x: 255, z: 26, yaw: Math.PI, len: 12.0, w: 7.0, h: 2.6 });
    // Drift pad perimeter apex cones (knockable InstancedMesh)
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      this.dynCones.push({
        x0: 215 + Math.cos(a) * 24, z0: Math.sin(a) * 24,
        x: 215 + Math.cos(a) * 24, y: 0, z: Math.sin(a) * 24,
        vx: 0, vy: 0, vz: 0, tiltX: 0, tiltZ: 0, vTiltX: 0, vTiltZ: 0,
      });
    }

    // B. North Container & Pillar Crash Yard (North of NCAP lab: x in [-110, 110], z in [325, 435])
    const northPalette = [0x1d4ed8, 0xb91c1c, 0xd97706, 0x15803d, 0x334155];
    const northContainers: [number, number, number, number, number][] = [
      [-68, 1.3, 350, 0.18, northPalette[0]],
      [-68, 3.9, 350, 0.18, northPalette[2]],
      [-32, 1.3, 388, -0.22, northPalette[1]],
      [34, 1.3, 355, -0.15, northPalette[3]],
      [34, 3.9, 355, -0.15, northPalette[4]],
      [74, 1.3, 392, 0.25, northPalette[0]],
    ];
    for (const [cx, cy, cz, yaw, col] of northContainers) {
      this.containerBoxIndices.push({ idx: this.boxList.length, color: col });
      this.addBox(cx, cy, cz, 1.25, 1.3, 6.1, yaw, 0.55);
    }
    // North yard concrete NCAP-style angled crash walls & steel pillars with clean approach lanes
    this.addBox(0, 1.35, 415, 5.5, 1.35, 1.0, 0, 0.72);
    this.addBox(-52, 1.2, 422, 4.2, 1.2, 0.9, 0.35, 0.72);
    this.addBox(54, 1.2, 422, 4.2, 1.2, 0.9, -0.35, 0.72);
    for (let i = 0; i < 5; i++) {
      this.addCyl(-18 + i * 9, 368, 0.32, 0, 3.2, 0.5);
    }
    this.ramps.push({ x: 0, z: 332, yaw: 0, len: 14.0, w: 8.0, h: 3.4 });

    // C. Southwest Speed-Run Chicane & Twin Stunt Jump Corridor (x in [-350, -210], z in [-485, -300])
    this.ramps.push({ x: -260, z: -345, yaw: Math.PI, len: 14.5, w: 7.0, h: 3.9 });
    this.ramps.push({ x: -292, z: -345, yaw: Math.PI, len: 14.5, w: 7.0, h: 3.9 });
    this.ramps.push({ x: -276, z: -445, yaw: 0, len: 18.0, w: 12.0, h: 3.6 });
    // Angled impact blocks & chicane flanking the southwest corridor
    for (let i = 0; i < 4; i++) {
      const side = (i & 1) === 0 ? -1 : 1;
      this.addBox(-330 + side * 5.2, 0.9, -320 - i * 40, 2.8, 0.9, 0.8, side * 0.28, 0.72);
    }
    this.addBox(-225, 1.25, -430, 4.5, 1.25, 0.95, -0.32, 0.72);

    // ================================================================
    // ZONE 4: MEGA-RAMPS, 15°/25°/35° LAUNCHERS & JUMP CANYON (South: z in [-720, -320])
    // ================================================================
    // 1. Calibrated 15°, 25°, 35° launch ramps facing South (yaw = Math.PI)
    this.ramps.push({ x: -48, z: -330, yaw: Math.PI, len: 14.0, w: 6.0, h: 3.75 }); // 15° launch
    this.ramps.push({ x: -48, z: -418, yaw: 0, len: 16.0, w: 7.0, h: 3.4 });        // 15° landing
    this.ramps.push({ x: -24, z: -330, yaw: Math.PI, len: 13.0, w: 6.0, h: 6.06 }); // 25° launch
    this.ramps.push({ x: -24, z: -422, yaw: 0, len: 18.0, w: 7.5, h: 5.2 });        // 25° landing
    this.ramps.push({ x: 24, z: -330, yaw: Math.PI, len: 11.5, w: 6.0, h: 8.05 });  // 35° sky launch
    this.ramps.push({ x: 24, z: -420, yaw: 0, len: 18.0, w: 8.0, h: 6.2 });         // 35° landing

    // 2. Bullseye Target Jump Ramp (x = +68, launching onto concentric Bullseye at z = -430)
    this.ramps.push({ x: 68, z: -330, yaw: Math.PI, len: 13.5, w: 6.0, h: 4.6 });

    // 3. Giant Mega-Ramp + Canyon Jump Basin (x = 0, z = -495 -> -655)
    this.ramps.push({ x: 0, z: -512, yaw: Math.PI, len: 30.0, w: 12.0, h: 9.4 });   // Mega launch ramp (lip at z = -542)
    this.ramps.push({ x: 0, z: -648, yaw: 0, len: 42.0, w: 15.0, h: 8.8 });         // Wide sloped landing ramp (lip at z = -606)

    // Cushion tyre wall south of landing zone
    for (let i = 0; i < 14; i++) this.addCyl(-13 + i * 2.0, -700, 0.42, 0, 1.1, 0.9);

    // ================================================================
    // ZONE 5: URBAN / LIGHT INDUSTRIAL DISTRICT (Southeast: x in [200, 620], z in [-480, -60])
    // ================================================================
    // 1. Large Drift & T-Bone Roundabout at (380, -220): raised curbed island + central steel monument
    this.addCyl(380, -220, 22.0, 0, 0.34, 0.78);
    this.addCyl(380, -220, 2.4, 0, 7.5, 0.5);
    // Lamp posts ringing roundabout outer perimeter (R = 58 m)
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      this.lampPostIndices.add(this.cylList.length);
      this.addCyl(380 + Math.cos(a) * 58, -220 + Math.sin(a) * 58, 0.12, 0, 6.4, 0.42);
    }

    // 2. Deformable / Yieldable W-Beam Highway Guardrails lining East Avenue (z = -200..-240, x = 140..310)
    for (let i = 0; i < 12; i++) {
      const gx = 150 + i * 13.5;
      for (const gz of [-196, -244]) {
        const bIdx = this.boxList.length;
        this.dynamicBoxIndices.add(bIdx);
        this.addBox(gx, 0.48, gz, 6.2, 0.48, 0.18, 0, 0.45);
        this.dynBarriers.push({
          boxIndex: bIdx, x0: gx, z0: gz, yaw0: 0, x: gx, z: gz, yaw: 0,
          vx: 0, vz: 0, omega: 0, tilt: 0, vTilt: 0, hx: 6.2, hy: 0.48, hz: 0.18, guardrail: true,
        });
      }
    }

    // 3. 2 Drive-Through Industrial Hangars (open North/South portals, solid left/right walls)
    const addDriveThroughHangar = (hx: number, hz: number, width: number, height: number, length: number) => {
      const wallThick = 0.65;
      for (const side of [-1, 1]) {
        this.hangarWallIndices.add(this.boxList.length);
        this.addBox(hx + side * (width * 0.5), height * 0.5, hz, wallThick, height * 0.5, length * 0.5, 0, 0.78);
      }
    };
    addDriveThroughHangar(260, -370, 18, 8.2, 54);
    addDriveThroughHangar(500, -370, 18, 8.2, 54);

    // 4. 28 Stacked Shipping Containers (x in [335, 455], z in [-445, -330])
    const containerPalette = [0x1d4ed8, 0xb91c1c, 0x15803d, 0xd97706, 0x334155];
    const containerPlacements: [number, number, number, number, number][] = [
      // Chicane corridor (ground level + second-tier stacks)
      [355, 1.3, -345, 0, containerPalette[0]],
      [355, 3.9, -345, 0, containerPalette[1]],
      [372, 1.3, -362, 0.18, containerPalette[2]],
      [372, 3.9, -362, 0.18, containerPalette[3]],
      [352, 1.3, -382, -0.15, containerPalette[4]],
      [376, 1.3, -402, 0, containerPalette[1]],
      [376, 3.9, -402, 0, containerPalette[0]],
      [355, 1.3, -422, 0.22, containerPalette[3]],
      // Container yard stacks
      [410, 1.3, -350, Math.PI / 2, containerPalette[2]],
      [410, 3.9, -350, Math.PI / 2, containerPalette[0]],
      [410, 1.3, -356, Math.PI / 2, containerPalette[1]],
      [410, 1.3, -385, 0, containerPalette[4]],
      [410, 3.9, -385, 0, containerPalette[3]],
      [416, 1.3, -385, 0, containerPalette[0]],
      [442, 1.3, -365, 0.35, containerPalette[1]],
      [442, 3.9, -365, 0.35, containerPalette[2]],
      [442, 1.3, -405, -0.28, containerPalette[3]],
      [442, 3.9, -405, -0.28, containerPalette[4]],
      [392, 1.3, -432, Math.PI / 2, containerPalette[0]],
      [392, 3.9, -432, Math.PI / 2, containerPalette[1]],
      [428, 1.3, -432, Math.PI / 2, containerPalette[2]],
      [428, 3.9, -432, Math.PI / 2, containerPalette[3]],
      [332, 1.3, -370, 0, containerPalette[0]],
      [332, 1.3, -398, 0, containerPalette[2]],
      [466, 1.3, -370, 0, containerPalette[4]],
      [466, 3.9, -370, 0, containerPalette[1]],
      [466, 1.3, -398, 0, containerPalette[3]],
      [466, 1.3, -426, 0, containerPalette[0]],
    ];
    for (const [cx, cy, cz, cyaw, col] of containerPlacements) {
      const idx = this.boxList.length;
      this.containerBoxIndices.push({ idx, color: col });
      this.addBox(cx, cy, cz, 1.25, 1.3, 6.1, cyaw, 0.62);
    }

    // Roadside lamp posts along central 500m Crash-Test Lab avenue
    for (let i = 0; i < 14; i++) {
      this.lampPostIndices.add(this.cylList.length);
      this.addCyl(86, -210 + i * 34, 0.12, 0, 6.4, 0.42);
    }

    // Surface friction test patches (Wet Asphalt, Gravel, Ice)
    this.patches.push({ x0: 18, x1: 42, z0: -110, z1: -30, mu: 0.52, color: 0x1e293b, rough: 0.14, name: 'Wet asphalt' });
    this.patches.push({ x0: -52, x1: -24, z0: -110, z1: -40, mu: 0.58, color: 0x78716c, rough: 0.98, name: 'Gravel' });
    this.patches.push({ x0: 52, x1: 112, z0: -120, z1: -40, mu: 0.15, color: 0xcbd5e1, rough: 0.08, name: 'Ice' });

    // ================================================================
    // CLEAN INTERACTIVE CRASH PROPS (Focused at test zones — open central runway!)
    // ================================================================
    // Movable Physics Crash Barrels (18 drums at test zones only)
    const addBarrelCluster = (cx: number, cz: number, rows: number) => {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c <= r; c++) {
          const bx = cx + (c - r * 0.5) * 0.85;
          const bz = cz + r * 0.80;
          this.dynBarrels.push({
            x0: bx, z0: bz, x: bx, y: 0, z: bz,
            vx: 0, vy: 0, vz: 0, tiltX: 0, tiltZ: 0, vTiltX: 0, vTiltZ: 0,
          });
        }
      }
    };
    addBarrelCluster(380, -182, 3);  // 6 barrels drift roundabout
    addBarrelCluster(395, -335, 3);  // 6 barrels industrial yard
    addBarrelCluster(-46, 66, 3);    // 6 barrels at Station #22 demolition gauntlet

    // High-Speed Launch Ramps & Angled Concrete Walls for Stations #20 & #22
    this.ramps.push({ x: 46, z: 45, yaw: 0, len: 13.5, w: 6.2, h: 3.1 });
    this.ramps.push({ x: -46, z: 45, yaw: 0, len: 13.5, w: 6.2, h: 3.1 });
    this.addBox(46, 1.1, 108, 4.2, 1.1, 0.85, 0.35, 0.72);
    this.addBox(-46, 1.1, 108, 4.2, 1.1, 0.85, -0.35, 0.72);

    // 16 Knockable Crash-Test Checkerboard Blocks (placed strictly at Stations #20 & #22)
    const addBlockWall = (cx: number, cz: number, cols: number, rows: number) => {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const bx = cx + (c - (cols - 1) * 0.5) * 0.92;
          const bz = cz + r * 0.92;
          this.dynBlocks.push({
            x0: bx, z0: bz, x: bx, y: 0, z: bz,
            vx: 0, vy: 0, vz: 0, tiltX: 0, tiltZ: 0, vTiltX: 0, vTiltZ: 0,
          });
        }
      }
    };
    addBlockWall(46, 74, 4, 2);      // 8 blocks at Station #20
    addBlockWall(-46, 74, 4, 2);     // 8 blocks at Station #22

    // 8. Extended Extreme Crash-Test Stations (#17 – #21)
    // Station #17: Razor-Sharp Steel V-Wedge Splitter at (92, 260)
    const wedgeL = this.boxList.length;
    this.steelBoxIndices.add(wedgeL);
    this.addBox(91.0, 1.15, 261.8, 0.35, 1.15, 2.4, -0.44, 0.45);
    const wedgeR = this.boxList.length;
    this.steelBoxIndices.add(wedgeR);
    this.addBox(93.0, 1.15, 261.8, 0.35, 1.15, 2.4, 0.44, 0.45);
    this.addCyl(92.0, 259.6, 0.22, 0, 2.3, 0.4); // sharp steel nose pillar

    // Station #18: High-Speed Jump Ramp launching straight into a 5.5m Concrete Wall at (-95, 175)
    this.ramps.push({ x: -95, z: 132, yaw: 0, len: 16.0, w: 6.4, h: 3.6 });
    this.addBox(-95, 2.8, 175, 5.2, 2.8, 1.1, 0, 0.72);

    // Station #19: Staggered High-Strength Steel Bollard & Pillar Corridor at (112, 180..240)
    for (let i = 0; i < 8; i++) {
      const bz = 182 + i * 7.5;
      const offset = (i & 1) === 0 ? -1.45 : 1.45;
      this.addCyl(112 + offset, bz, 0.24, 0, 2.4, 0.48);
    }
    this.addBox(112, 1.2, 248, 4.4, 1.2, 0.9, 0, 0.72); // end stop wall

    // Station #21: Heavy Cliff Drop & Suspension Bottom-Out Slam at (-125, -310 -> -365)
    this.ramps.push({ x: -125, z: -315, yaw: Math.PI, len: 22.0, w: 7.4, h: 5.4 });
    this.addBox(-125, 1.3, -395, 6.0, 1.3, 1.0, 0, 0.72); // catch wall after hard drop

    // ================================================================
    // ZONE 8: FULL-MAP PERIMETER BANKED SPEEDWAY & NORTH COMPLEX (#29 – #35)
    // ================================================================
    // #29 Banked Perimeter Speedway Outer Retaining Walls (corners at (±752, ±752) + straightaway walls)
    const speedwayWallSegs = 12;
    for (const sx of [-1, 1] as const) {
      for (const sz of [-1, 1] as const) {
        for (let s = 0; s < speedwayWallSegs; s++) {
          const a0 = (Math.PI * 0.5 * s) / speedwayWallSegs;
          const a1 = (Math.PI * 0.5 * (s + 1)) / speedwayWallSegs;
          const am = 0.5 * (a0 + a1);
          const rWall = SPEEDWAY_R_OUT + 0.65;
          const rx = Math.cos(am) * rWall;
          const rz = Math.sin(am) * rWall;
          const wx = sx * (SPEEDWAY_OFF + rx);
          const wz = sz * (SPEEDWAY_OFF + rz);
          const s2 = Math.sin(2 * am);
          const hCorner = SPEEDWAY_BANK_H * s2 * s2;
          const wallTop = hCorner + 1.4;
          const segHalfL = rWall * Math.sin((a1 - a0) * 0.54);
          // Normal points radially outward (sx*cos, sz*sin); tangent determines box yaw
          const tx = -sx * Math.sin(am);
          const tz = sz * Math.cos(am);
          const yaw = Math.atan2(tx, tz);
          this.addBox(wx, wallTop * 0.5, wz, 0.45, wallTop * 0.5, segHalfL, yaw, 0.55);
        }
      }
    }
    // Perimeter Speedway straight outer retaining walls (flush outside ±882 m)
    this.addBox(0, 0.9, 882.5, 750, 0.9, 0.55, 0, 0.55);
    this.addBox(0, 0.9, -882.5, 750, 0.9, 0.55, 0, 0.55);
    this.addBox(882.5, 0.9, 0, 0.55, 0.9, 750, 0, 0.55);
    this.addBox(-882.5, 0.9, 0, 0.55, 0.9, 750, 0, 0.55);

    // #30 Northwest Touge Hairpin & Drift Circuit (x in [-815, -495], z in [470, 800])
    const tougeWalls: [number, number, number, number][] = [
      [-790, 520, -0.52, 8.5],
      [-540, 558, 0.52, 8.5],
      [-790, 645, -0.52, 8.5],
      [-540, 695, 0.52, 8.5],
      [-665, 792, 0.0, 14.0],
      [-735, 745, -0.78, 7.0],
      [-595, 745, 0.78, 7.0],
    ];
    for (const [wx, wz, wyaw, hx] of tougeWalls) {
      this.addBox(wx, 1.05, wz, hx, 1.05, 0.65, wyaw, 0.65);
    }
    this.patches.push({ x0: -735, x1: -605, z0: 610, z1: 660, mu: 0.50, color: 0x1e293b, rough: 0.14, name: 'Touge Wet Corner' });

    // #31 North Skyway Highway Viaduct & Underpass (x = -230, z = 480..710, plus E-W underpass at z = 595)
    this.ramps.push({ x: -230, z: 480, yaw: 0, len: 55, w: 16, h: 6.4 });
    this.decks.push({ x: -230, z: 595, yaw: 0, len: 120, w: 16, y: 6.4, thick: 0.72 });
    this.ramps.push({ x: -230, z: 710, yaw: Math.PI, len: 55, w: 16, h: 6.4 });
    // Viaduct concrete support piers outside East-West underpass tunnel (leaves z in [560, 630] wide open!)
    for (const pz of [538, 556, 634, 652]) {
      this.addBox(-237.4, 2.85, pz, 0.65, 2.85, 0.85, 0, 0.7);
      this.addBox(-222.6, 2.85, pz, 0.65, 2.85, 0.85, 0, 0.7);
    }
    // Elevated bridge deck steel guardrails (strictly above 6.4 m deck so underpass cars pass underneath unobstructed!)
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(-237.7, 6.88, 595, 0.25, 0.48, 60, 0, 0.45);
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(-222.3, 6.88, 595, 0.25, 0.48, 60, 0, 0.45);
    // West end crash barrier along the E-W underpass cross-road
    this.addBox(-350, 1.25, 595, 0.9, 1.25, 6.5, 0, 0.72);

    // #32 Far North Extreme Funnel & Sawtooth Crash Lab (x in [-95, +95], z in [500, 805])
    // Center (x = 0): Narrowing Concrete Compression Funnel leading into heavy NCAP backstop
    this.addBox(-6.0, 1.35, 668, 0.85, 1.35, 18.0, 0.24, 0.72);
    this.addBox(6.0, 1.35, 668, 0.85, 1.35, 18.0, -0.24, 0.72);
    this.addBox(0, 1.4, 765, 6.8, 1.4, 1.1, 0, 0.72);
    // West (x = -52): Sawtooth Angled Concrete & Steel Barrier Gauntlet
    for (let i = 0; i < 4; i++) {
      const sgn = (i & 1) === 0 ? 1 : -1;
      this.addBox(-52 + sgn * 3.6, 1.2, 590 + i * 48, 4.2, 1.2, 0.8, sgn * 0.52, 0.65);
    }
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(-53.0, 1.25, 768, 0.35, 1.25, 2.4, -0.44, 0.45);
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(-51.0, 1.25, 768, 0.35, 1.25, 2.4, 0.44, 0.45);
    // East (x = +52): Twin Low-Clearance Roof-Shearing Steel Overhang Portals + Backstop
    for (const pz of [625, 695]) {
      this.steelBoxIndices.add(this.boxList.length);
      this.addBox(46.0, 1.35, pz, 0.45, 1.35, 0.45, 0, 0.5);
      this.steelBoxIndices.add(this.boxList.length);
      this.addBox(58.0, 1.35, pz, 0.45, 1.35, 0.45, 0, 0.5);
      this.steelBoxIndices.add(this.boxList.length);
      this.addBox(52.0, 1.62, pz, 6.4, 0.32, 0.9, 0, 0.45);
    }
    this.addBox(52, 1.3, 768, 5.5, 1.3, 1.0, 0, 0.72);

    // #33 North Table-Top Triple Jump Lines (x = 195 and x = 295, z in [510, 775])
    for (const lx of [195, 295]) {
      this.ramps.push({ x: lx, z: 510, yaw: 0, len: 22, w: 18, h: 4.6 });
      this.decks.push({ x: lx, z: 562, yaw: 0, len: 60, w: 18, y: 4.6, thick: 0.65 });
      this.ramps.push({ x: lx, z: 614, yaw: Math.PI, len: 22, w: 18, h: 4.6 });
      for (const pz of [536, 562, 588]) {
        this.addBox(lx - 8.2, 1.98, pz, 0.65, 1.98, 0.65, 0, 0.7);
        this.addBox(lx + 8.2, 1.98, pz, 0.65, 1.98, 0.65, 0, 0.7);
      }

      this.ramps.push({ x: lx, z: 642, yaw: 0, len: 24, w: 18, h: 6.4 });
      this.decks.push({ x: lx, z: 701, yaw: 0, len: 70, w: 18, y: 6.4, thick: 0.65 });
      this.ramps.push({ x: lx, z: 760, yaw: Math.PI, len: 24, w: 18, h: 6.4 });
      for (const pz of [670, 701, 732]) {
        this.addBox(lx - 8.2, 2.88, pz, 0.65, 2.88, 0.65, 0, 0.7);
        this.addBox(lx + 8.2, 2.88, pz, 0.65, 2.88, 0.65, 0, 0.7);
      }
    }

    // #34 Northeast 360° Banked Drift Bowl (center (660, 560), outer retaining wall segments outside West gate)
    const bowlWallSegs = 24;
    for (let s = 0; s < bowlWallSegs; s++) {
      const a0 = (Math.PI * 2 * s) / bowlWallSegs;
      const a1 = (Math.PI * 2 * (s + 1)) / bowlWallSegs;
      const am = 0.5 * (a0 + a1);
      const dTheta = Math.atan2(Math.sin(am - Math.PI), Math.cos(am - Math.PI));
      if (Math.abs(dTheta) < 0.28) continue; // wide flat West entrance gate facing East Spine Ave
      const rW = BOWL_R_OUT + 0.65;
      const wx = BOWL_CX + Math.cos(am) * rW;
      const wz = BOWL_CZ + Math.sin(am) * rW;
      const wallTop = BOWL_MAX_H + 1.5;
      const segHalfL = rW * Math.sin((a1 - a0) * 0.54);
      const yaw = Math.atan2(-Math.sin(am), Math.cos(am));
      this.addBox(wx, wallTop * 0.5, wz, 0.45, wallTop * 0.5, segHalfL, yaw, 0.55);
    }

    // #35 Northeast Multi-Level Stunt Deck (x = 445, z = 226..374)
    this.ramps.push({ x: 445, z: 226, yaw: 0, len: 36, w: 14, h: 4.6 });
    this.decks.push({ x: 445, z: 300, yaw: 0, len: 76, w: 46, y: 4.6, thick: 0.65 });
    this.ramps.push({ x: 445, z: 374, yaw: Math.PI, len: 36, w: 14, h: 4.6 });
    // Level 2 sky-deck + upper access ramp + off-roof stunt jump lip
    this.ramps.push({ x: 458, z: 270, yaw: 0, len: 28, w: 10, h: 4.4, baseY: 4.6 });
    this.decks.push({ x: 458, z: 316, yaw: 0, len: 36, w: 18, y: 9.0, thick: 0.55 });
    this.ramps.push({ x: 458, z: 324, yaw: 0, len: 10, w: 10, h: 2.2, baseY: 9.0 });
    // Drive-through support columns under Level 1
    for (const cx of [424, 466]) {
      for (const cz of [266, 300, 334]) {
        this.addBox(cx, 1.98, cz, 0.7, 1.98, 0.7, 0, 0.7);
      }
    }
    // Level 1 perimeter safety curbs (above y = 4.6 m, leaving entry/exit portals open)
    this.addBox(422.4, 5.05, 300, 0.35, 0.45, 37.5, 0, 0.6);
    this.addBox(467.6, 5.05, 300, 0.35, 0.45, 37.5, 0, 0.6);

    // ================================================================
    // ZONE 9: EAST DRIFT SKIDPAD, TWIN TUNNELS & SE CIRCUITS (#36 – #39)
    // ================================================================
    // #36 East Triple-Surface Drift Skidpad (x in [580, 825], z in [-145, +145])
    this.patches.push({ x0: 580, x1: 685, z0: -130, z1: 130, mu: 0.50, color: 0x1e293b, rough: 0.14, name: 'Skidpad Wet' });
    this.patches.push({ x0: 695, x1: 805, z0: -130, z1: 130, mu: 0.16, color: 0xcbd5e1, rough: 0.08, name: 'Skidpad Ice' });
    for (const wz of [-90, 0, 90]) {
      this.addBox(820, 1.05, wz, 0.75, 1.05, 12.0, 0, 0.65);
    }

    // #37 East Twin Highway Box Tunnels & Cross Overpass (x in [568, 812], z in [-400, -240])
    for (const tx of [640, 740]) {
      this.addBox(tx - 10, 3.1, -320, 0.85, 3.1, 75, 0, 0.75);
      this.addBox(tx + 10, 3.1, -320, 0.85, 3.1, 75, 0, 0.75);
      this.decks.push({ x: tx, z: -320, yaw: 0, len: 150, w: 21.7, y: 6.2, thick: 0.65 });
    }
    // Cross-Overpass bridging above both tunnels (along z = -320, x = 568..812)
    this.ramps.push({ x: 568, z: -320, yaw: Math.PI * 0.5, len: 60, w: 18, h: 6.5 });
    this.decks.push({ x: 690, z: -320, yaw: Math.PI * 0.5, len: 124, w: 18, y: 6.5, thick: 0.62 });
    this.ramps.push({ x: 812, z: -320, yaw: -Math.PI * 0.5, len: 60, w: 18, h: 6.5 });
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(690, 6.95, -328.6, 62, 0.45, 0.28, 0, 0.45);
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(690, 6.95, -311.4, 62, 0.45, 0.28, 0, 0.45);

    // #38 Southeast Technical Drift Circuit & Twin Concrete Industrial Warehouses (x in [510, 815], z in [-800, -515])
    for (const wx of [555, 775]) {
      this.addBox(wx - 11.4, 3.8, -660, 0.75, 3.8, 35, 0, 0.75);
      this.addBox(wx + 11.4, 3.8, -660, 0.75, 3.8, 35, 0, 0.75);
      this.decks.push({ x: wx, z: -660, yaw: 0, len: 70, w: 24.3, y: 7.6, thick: 0.65 });
    }
    this.addBox(665, 1.15, -522, 16, 1.15, 0.7, 0, 0.65);
    this.addBox(665, 1.15, -792, 16, 1.15, 0.7, 0, 0.65);
    this.addBox(665, 1.15, -660, 12, 1.15, 1.2, 0.42, 0.68);

    // #39 Southeast Sky-Bridge Mega-Jump Arena (x = 240 and x = 360, z in [-565, -795])
    for (const jx of [240, 360]) {
      this.ramps.push({ x: jx, z: -565, yaw: Math.PI, len: 32, w: 14, h: 7.4 });
      this.decks.push({ x: jx, z: -665, yaw: 0, len: 64, w: 20, y: 5.8, thick: 0.65 });
      this.ramps.push({ x: jx, z: -742, yaw: 0, len: 45, w: 20, h: 5.8 });
      for (const pz of [-638, -665, -692]) {
        this.addBox(jx - 9.1, 2.58, pz, 0.7, 2.58, 0.7, 0, 0.7);
        this.addBox(jx + 9.1, 2.58, pz, 0.7, 2.58, 0.7, 0, 0.7);
      }
      this.addBox(jx, 1.3, -795, 7.5, 1.3, 1.0, 0, 0.72);
    }

    // ================================================================
    // ZONE 10: FAR WEST HILLS, SW RALLYCROSS, SOUTH OVERPASS & SPLIT-MU (#40 – #44)
    // ================================================================
    // #40 Far West Mega-Hills & Roller Valley (x = -530, z = -390..+280)
    for (let i = 0; i < 10; i++) {
      const z0 = -390 + i * 64;
      this.bumps.push({ x0: -538, x1: -522, z0, z1: z0 + 34, h: 1.65, kind: 'sine', color: 0x475569 });
    }

    // #41 West Cross-Axle Twister & Giant Pyramid Stairs (x = -610, -690, -770)
    this.patches.push({ x0: -622, x1: -598, z0: -410, z1: 290, mu: 0.60, color: 0x78716c, rough: 0.96, name: 'Twister Gravel' });
    for (let i = 0; i < 18; i++) {
      const z0 = -390 + i * 36;
      const left = (i & 1) === 0;
      this.bumps.push({
        x0: left ? -610.2 : -618.0,
        x1: left ? -602.0 : -609.8,
        z0,
        z1: z0 + 11.0,
        h: 0.24,
        kind: 'sine',
        color: left ? 0xd97706 : 0x64748b,
      });
    }
    // Giant Stepped Pyramid Terraces along x = -690 (3 full pyramids up & down, peaking at y = 2.6 m)
    for (let p = 0; p < 3; p++) {
      const pz = -340 + p * 210;
      this.ramps.push({ x: -690, z: pz, yaw: 0, len: 26, w: 16, h: 2.6 });
      this.decks.push({ x: -690, z: pz + 52, yaw: 0, len: 52, w: 16, y: 2.6, thick: 2.6 });
      this.ramps.push({ x: -690, z: pz + 104, yaw: Math.PI, len: 26, w: 16, h: 2.6 });
    }
    // Far West S-Curve Concrete Chicane Corridor (x = -770, z = -390..+270)
    for (let i = 0; i < 10; i++) {
      const side = (i & 1) === 0 ? -1 : 1;
      this.addBox(-770 + side * 6.2, 1.05, -360 + i * 64, 4.2, 1.05, 0.75, side * 0.36, 0.68);
    }

    // #42 Southwest Mixed-Surface Rallycross Circuit (x in [-815, -505], z in [-805, -515])
    this.patches.push({ x0: -805, x1: -755, z0: -780, z1: -535, mu: 0.58, color: 0x78716c, rough: 0.96, name: 'Rally Gravel' });
    this.patches.push({ x0: -750, x1: -545, z0: -805, z1: -755, mu: 0.50, color: 0x1e293b, rough: 0.14, name: 'Rally Wet Hairpin' });
    this.ramps.push({ x: -780, z: -618, yaw: Math.PI, len: 18, w: 16, h: 2.8 });
    this.decks.push({ x: -780, z: -656, yaw: 0, len: 40, w: 16, y: 2.8, thick: 2.8 });
    this.ramps.push({ x: -780, z: -694, yaw: 0, len: 18, w: 16, h: 2.8 });
    this.addBox(-785, 1.05, -785, 8.0, 1.05, 0.7, -0.58, 0.68);
    this.addBox(-545, 1.05, -785, 8.0, 1.05, 0.7, 0.58, 0.68);

    // #43 South Overpass Bridge Jump & Steel Splitter Gauntlet (x in [-435, -155], z in [-805, -520])
    this.ramps.push({ x: -425, z: -655, yaw: Math.PI * 0.5, len: 50, w: 16, h: 5.6 });
    this.decks.push({ x: -295, z: -655, yaw: Math.PI * 0.5, len: 160, w: 16, y: 5.6, thick: 0.62 });
    this.ramps.push({ x: -165, z: -655, yaw: -Math.PI * 0.5, len: 50, w: 16, h: 5.6 });
    for (const px of [-370, -295, -220]) {
      this.addBox(px, 2.48, -662.2, 0.7, 2.48, 0.7, 0, 0.7);
      this.addBox(px, 2.48, -647.8, 0.7, 2.48, 0.7, 0, 0.7);
    }
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(-295, 6.05, -662.7, 80, 0.45, 0.25, 0, 0.45);
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(-295, 6.05, -647.3, 80, 0.45, 0.25, 0, 0.45);
    // Twin jump ramps launching South OVER the overpass bridge!
    this.ramps.push({ x: -335, z: -590, yaw: Math.PI, len: 22, w: 12, h: 7.2 });
    this.ramps.push({ x: -255, z: -590, yaw: Math.PI, len: 22, w: 12, h: 7.2 });
    // South Steel V-Splitter & catch wall beyond bridge
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(-256.0, 1.25, -756, 0.35, 1.25, 2.5, -0.44, 0.45);
    this.steelBoxIndices.add(this.boxList.length);
    this.addBox(-254.0, 1.25, -756, 0.35, 1.25, 2.5, 0.44, 0.45);
    this.addBox(-335, 1.35, -768, 6.5, 1.35, 1.0, 0, 0.72);

    // #44 Central Split-Mu ABS/ESC Braking Strip & Central-West Drift Wall-Tap Lane
    this.patches.push({ x0: 132, x1: 150, z0: -175, z1: 65, mu: 0.48, color: 0x1e293b, rough: 0.14, name: 'Split-Mu Wet' });
    this.patches.push({ x0: 150, x1: 168, z0: -175, z1: 65, mu: 0.16, color: 0xcbd5e1, rough: 0.08, name: 'Split-Mu Ice' });
    for (const wz of [-140, -60, 20]) {
      this.addBox(-148, 1.0, wz, 0.6, 1.0, 7.5, 0.15, 0.65);
      this.addBox(-110, 1.0, wz + 28, 0.6, 1.0, 7.5, -0.15, 0.65);
    }

    // ================================================================
    // 2,000 m × 2,000 m PERIMETER BOUNDARY WALLS
    // ================================================================
    const L = this.asphaltHalf;
    this.addBox(0, 1.4, L + 1, L + 2, 1.4, 1.0, 0, 0.6);
    this.addBox(0, 1.4, -L - 1, L + 2, 1.4, 1.0, 0, 0.6);
    this.addBox(L + 1, 1.4, 0, 1.0, 1.4, L + 2, 0, 0.6);
    this.addBox(-L - 1, 1.4, 0, 1.0, 1.4, L + 2, 0, 0.6);

    // Solid concrete back walls on freestanding launch/landing ramps (skip bridge-connected ramps)
    // so driving into the tall vertical back face crashes solidly instead of launching into the air.
    for (let i = 0; i < this.ramps.length; i++) {
      const r = this.ramps[i];
      if (r.h < 0.85) continue;
      const s = Math.sin(r.yaw), c = Math.cos(r.yaw);
      const topX = r.x + s * (r.len + 0.6);
      const topZ = r.z + c * (r.len + 0.6);
      const topY = (r.baseY ?? 0) + r.h;
      let meetsDeck = false;
      for (let dIdx = 0; dIdx < this.decks.length; dIdx++) {
        const dk = this.decks[dIdx];
        if (Math.abs(dk.y - topY) > 0.65) continue;
        const ddx = topX - dk.x, ddz = topZ - dk.z;
        const dc = Math.cos(dk.yaw), ds = Math.sin(dk.yaw);
        const alongD = ddx * ds + ddz * dc;
        const latD = ddx * dc - ddz * ds;
        if (Math.abs(alongD) <= dk.len * 0.5 + 1.2 && Math.abs(latD) <= dk.w * 0.5 + 1.2) {
          meetsDeck = true;
          break;
        }
      }
      if (meetsDeck) continue;
      const wallDist = r.len - 0.28;
      const wallH = r.h - 0.14;
      const bx = r.x + s * wallDist;
      const bz = r.z + c * wallDist;
      this.addBox(bx, (r.baseY ?? 0) + wallH * 0.5, bz, r.w * 0.5 - 0.06, wallH * 0.5, 0.28, r.yaw, 0.85);
    }

    // Pack contiguous Float32Array collision buffers
    this.boxes = new Float32Array(this.boxList.length * BOX_STRIDE);
    for (let i = 0; i < this.boxList.length; i++) this.boxes.set(this.boxList[i], i * BOX_STRIDE);
    this.boxCount = this.boxList.length;

    this.cyls = new Float32Array(this.cylList.length * CYL_STRIDE);
    for (let i = 0; i < this.cylList.length; i++) this.cyls.set(this.cylList[i], i * CYL_STRIDE);
    this.cylCount = this.cylList.length;

    for (let i = 0; i < this.dynBarriers.length; i++) {
      this.dynBarrierByBox.set(this.dynBarriers[i].boxIndex, this.dynBarriers[i]);
    }

    // Build O(1) CSR Spatial Hash Grids for boxes, cylinders, bumps, ramps, elevated decks, and patches
    const staticBounds: SpatialBoundsItem[] = [];
    const staticIds: number[] = [];
    const dynIds: number[] = [];
    for (let k = 0; k < this.boxCount; k++) {
      if (this.dynamicBoxIndices.has(k)) {
        dynIds.push(k);
      } else {
        const o = k * BOX_STRIDE;
        staticIds.push(k);
        staticBounds.push({
          minX: this.boxes[o + 9],
          maxX: this.boxes[o + 10],
          minZ: this.boxes[o + 11],
          maxZ: this.boxes[o + 12],
        });
      }
    }
    this.staticBoxIds = new Int32Array(staticIds);
    this.dynamicBoxIds = new Int32Array(dynIds);
    this.staticBoxGrid = new SpatialHashGrid(staticBounds, 16, 1152);

    const cylBounds: SpatialBoundsItem[] = [];
    for (let k = 0; k < this.cylCount; k++) {
      const o = k * CYL_STRIDE;
      const r = this.cyls[o + 2];
      cylBounds.push({
        minX: this.cyls[o] - r,
        maxX: this.cyls[o] + r,
        minZ: this.cyls[o + 1] - r,
        maxZ: this.cyls[o + 1] + r,
      });
    }
    this.cylGrid = new SpatialHashGrid(cylBounds, 16, 1152);

    const bumpBounds: SpatialBoundsItem[] = this.bumps.map((b) => ({
      minX: b.x0, maxX: b.x1, minZ: b.z0, maxZ: b.z1,
    }));
    this.bumpGrid = new SpatialHashGrid(bumpBounds, 8, 1152);

    const rampBounds: SpatialBoundsItem[] = this.ramps.map((r) => {
      const c = Math.cos(r.yaw);
      const s = Math.sin(r.yaw);
      const hl = r.len * 0.5;
      const hw = r.w * 0.5;
      const cx = r.x + s * hl;
      const cz = r.z + c * hl;
      const ex = Math.abs(s) * hl + Math.abs(c) * hw + 0.25;
      const ez = Math.abs(c) * hl + Math.abs(s) * hw + 0.25;
      return { minX: cx - ex, maxX: cx + ex, minZ: cz - ez, maxZ: cz + ez };
    });
    this.rampGrid = new SpatialHashGrid(rampBounds, 16, 1152);

    const deckBounds: SpatialBoundsItem[] = this.decks.map((d) => {
      const c = Math.cos(d.yaw);
      const s = Math.sin(d.yaw);
      const hl = d.len * 0.5;
      const hw = d.w * 0.5;
      const ex = Math.abs(s) * hl + Math.abs(c) * hw + 0.25;
      const ez = Math.abs(c) * hl + Math.abs(s) * hw + 0.25;
      return { minX: d.x - ex, maxX: d.x + ex, minZ: d.z - ez, maxZ: d.z + ez };
    });
    this.deckGrid = new SpatialHashGrid(deckBounds, 16, 1152);

    // Keep the Grid / Proving Ground floor clean uniform asphalt (no grey/brown colored surface patches or false dirt zones)
    this.patches.length = 0;
    const patchBounds: SpatialBoundsItem[] = this.patches.map((p) => ({
      minX: p.x0, maxX: p.x1, minZ: p.z0, maxZ: p.z1,
    }));
    this.patchGrid = new SpatialHashGrid(patchBounds, 32, 1152);
    this.stockBoxes = this.boxes;
    this.stockBoxCount = this.boxCount;
    this.stockCylCount = this.cylCount;
    this.stockMapZones = this.mapZones;
  }

  /** Switches active collision & visual layout between the stock Proving Ground and a custom Map Mod. */
  setCustomMap(mod: LoadedModMap | null): void {
    this.customMap = mod;
    if (mod) {
      this.boxes = mod.boxes;
      this.boxCount = mod.boxCount;
      this.cylCount = 0;
      this.mapZones = mod.mapZones;
      this.group.visible = false;
    } else {
      this.boxes = this.stockBoxes;
      this.boxCount = this.stockBoxCount;
      this.cylCount = this.stockCylCount;
      this.mapZones = this.stockMapZones;
      this.group.visible = true;
    }
  }

  getActiveCustomMap(): LoadedModMap | null {
    return this.customMap;
  }

  private addBox(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw: number, mu: number): void {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const ex = Math.abs(c) * hx + Math.abs(s) * hz;
    const ez = Math.abs(s) * hx + Math.abs(c) * hz;
    this.boxList.push([cx, cy, cz, hx, hy, hz, c, s, mu, cx - ex, cx + ex, cz - ez, cz + ez]);
  }

  private addCyl(cx: number, cz: number, r: number, y0: number, y1: number, mu: number): void {
    this.cylList.push([cx, cz, r, y0, y1, mu]);
  }

  // ================================================================ O(1) CollisionWorld hooks

  isPressBox(boxIdx: number): boolean {
    if (this.customMap) return false;
    return this.pressBoxSet.has(boxIdx);
  }

  getBoxVelocity(boxIdx: number, outVel: Float32Array): boolean {
    if (this.customMap) {
      return this.customMap.getBoxVelocity ? this.customMap.getBoxVelocity(boxIdx, outVel) : false;
    }
    const pend = this.pendulumByBox.get(boxIdx);
    if (pend) {
      outVel[0] = pend.vx;
      outVel[1] = pend.vy;
      outVel[2] = 0;
      return true;
    }
    const bar = this.dynBarrierByBox.get(boxIdx);
    if (bar && Math.abs(bar.vx) + Math.abs(bar.vz) > 0.04) {
      outVel[0] = bar.vx;
      outVel[1] = 0;
      outVel[2] = bar.vz;
      return true;
    }
    return false;
  }

  private readonly gridTmp = new Int32Array(128);

  queryBoxes(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number {
    if (this.customMap) {
      return this.customMap.queryBoxes(minX, minZ, maxX, maxZ, out, maxOut);
    }
    const statFound = this.staticBoxGrid.queryAABB(minX, minZ, maxX, maxZ, this.gridTmp, Math.min(128, maxOut));
    let count = 0;
    for (let i = 0; i < statFound && count < maxOut; i++) {
      out[count++] = this.staticBoxIds[this.gridTmp[i]];
    }
    const B = this.boxes;
    const dyn = this.dynamicBoxIds;
    for (let i = 0; i < dyn.length && count < maxOut; i++) {
      const k = dyn[i];
      const o = k * BOX_STRIDE;
      if (B[o + 10] < minX || B[o + 9] > maxX || B[o + 12] < minZ || B[o + 11] > maxZ) continue;
      out[count++] = k;
    }
    return count;
  }

  queryCyls(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number {
    if (this.customMap) return 0;
    return this.cylGrid.queryAABB(minX, minZ, maxX, maxZ, out, maxOut);
  }

  // ================================================================ Dynamic obstacles & Radar

  resetDynamic(): void {
    if (this.customMap) return;
    // Reset hydraulic press to top-dead-center (2.92 m) so respawning at Station #8 never traps the vehicle
    this.simTime = (Math.PI * 0.5) / 0.9;
    for (let p = 0; p < this.pressBoxIds.length; p++) {
      const bIdx = this.pressBoxIds[p];
      const wave = 0.5 + 0.5 * Math.sin(this.simTime * 0.9 + p * 1.3);
      this.boxes[bIdx * BOX_STRIDE + 1] = 1.27 + wave * 1.65;
    }
    for (let i = 0; i < this.pendulums.length; i++) {
      const P = this.pendulums[i];
      const arg = this.simTime * P.freq + P.phase;
      const theta = Math.sin(arg) * P.ampRad;
      const dThetaDt = Math.cos(arg) * P.freq * P.ampRad;
      P.theta = theta;
      const s = Math.sin(theta), c = Math.cos(theta);
      const hx = P.pivotX + P.armLen * s;
      const hy = P.pivotY - P.armLen * c;
      P.vx = P.armLen * c * dThetaDt;
      P.vy = P.armLen * s * dThetaDt;
      const o = P.boxIndex * BOX_STRIDE;
      this.boxes[o] = hx;
      this.boxes[o + 1] = hy;
      this.boxes[o + 9] = hx - this.boxes[o + 3];
      this.boxes[o + 10] = hx + this.boxes[o + 3];
    }
    this.syncMachineryVisuals();

    for (let i = 0; i < this.dynBarriers.length; i++) {
      const b = this.dynBarriers[i];
      b.x = b.x0; b.z = b.z0; b.yaw = b.yaw0;
      b.vx = 0; b.vz = 0; b.omega = 0;
      b.tilt = 0; b.vTilt = 0;
      b.sleepState = false;
      this.syncBarrierBox(b);
    }
    for (let i = 0; i < this.dynCones.length; i++) {
      const c = this.dynCones[i];
      c.x = c.x0; c.y = 0; c.z = c.z0;
      c.vx = 0; c.vy = 0; c.vz = 0;
      c.tiltX = 0; c.tiltZ = 0; c.vTiltX = 0; c.vTiltZ = 0;
      c.sleepState = false;
    }
    for (let i = 0; i < this.dynBarrels.length; i++) {
      const b = this.dynBarrels[i];
      b.x = b.x0; b.y = 0; b.z = b.z0;
      b.vx = 0; b.vy = 0; b.vz = 0;
      b.tiltX = 0; b.tiltZ = 0; b.vTiltX = 0; b.vTiltZ = 0;
      b.sleepState = false;
    }
    for (let i = 0; i < this.dynBlocks.length; i++) {
      const b = this.dynBlocks[i];
      b.x = b.x0; b.y = 0; b.z = b.z0;
      b.vx = 0; b.vy = 0; b.vz = 0;
      b.tiltX = 0; b.tiltZ = 0; b.vTiltX = 0; b.vTiltZ = 0;
      b.sleepState = false;
    }
    this.syncDynamicVisuals(true, true, true, true);
  }

  private syncBarrierBox(b: DynamicBarrier): void {
    if (!Number.isFinite(b.x) || !Number.isFinite(b.z) || !Number.isFinite(b.yaw) || !Number.isFinite(b.tilt)) {
      b.x = b.x0; b.z = b.z0; b.yaw = b.yaw0;
      b.vx = 0; b.vz = 0; b.omega = 0;
      b.tilt = 0; b.vTilt = 0;
    }
    const o = b.boxIndex * BOX_STRIDE;
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    const ex = Math.abs(c) * b.hx + Math.abs(s) * b.hz;
    const ez = Math.abs(s) * b.hx + Math.abs(c) * b.hz;
    const B = this.boxes;
    B[o] = b.x;
    B[o + 1] = b.hy * (1 - Math.abs(Math.sin(b.tilt)) * 0.35);
    B[o + 2] = b.z;
    B[o + 6] = c;
    B[o + 7] = s;
    B[o + 9] = b.x - ex;
    B[o + 10] = b.x + ex;
    B[o + 11] = b.z - ez;
    B[o + 12] = b.z + ez;
  }

  /** Updates the live LED speed radar gantries on the 500m runway (throttled integer redraw, zero allocations). */
  updateRadarDisplay(carX: number, carZ: number, speedKmh: number): void {
    if (!this.radarCtx || !this.radarTex || !this.radarCanvas) return;
    if (Math.abs(carX) > 42 || carZ < -250 || carZ > 270) return;
    const rounded = Math.min(999, Math.max(0, Math.round(speedKmh)));
    if (rounded === this.lastRadarKmh) return;
    this.lastRadarKmh = rounded;

    const ctx = this.radarCtx;
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, 256, 64);
    ctx.strokeStyle = rounded >= 150 ? '#ef4444' : rounded >= 90 ? '#f59e0b' : '#38bdf8';
    ctx.lineWidth = 3;
    ctx.strokeRect(3, 3, 250, 58);
    ctx.fillStyle = rounded >= 150 ? '#fca5a5' : rounded >= 90 ? '#fde047' : '#7dd3fc';
    ctx.font = '900 36px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${rounded} KM/H`, 128, 34);
    this.radarTex.needsUpdate = true;
  }

  /** Steps dynamic machinery & props with distant-zone sleeping. Strictly zero heap allocations. */
  updateDynamic(dt: number, solver: SoftBodySolver): void {
    if (this.customMap) return;
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.simTime += dt;
    const px = solver.px, py = solver.py, pz = solver.pz;
    const vx = solver.vx, vz = solver.vz;
    const nCount = solver.nodeCount;
    const carX = nCount > 0 && Number.isFinite(px[0]) ? px[0] : 0;
    const carZ = nCount > 0 && Number.isFinite(pz[0]) ? pz[0] : 0;

    // 1. Zone 2 Heavy Machinery (Double Press + 4 Pendulum Hammers + 3 Crusher Rollers)
    //    Active when vehicle is within 240 m of Zone 2 (or on initial frame).
    const nearMachinery = (carX - 245) * (carX - 245) + (carZ - 152) * (carZ - 152) < 240 * 240;
    if (nearMachinery || this.simTime < 0.1) {
      // Double Hydraulic Press (staggered phase)
      for (let p = 0; p < this.pressBoxIds.length; p++) {
        const bIdx = this.pressBoxIds[p];
        const wave = 0.5 + 0.5 * Math.sin(this.simTime * 0.9 + p * 1.3);
        const pressCy = 1.27 + wave * 1.65; // bottom descends cleanly to 0.72 m to crush roof & cabin without floorpan glitching
        this.boxes[bIdx * BOX_STRIDE + 1] = pressCy;
      }

      // 4 Synchronized Pendulum Hammers
      for (let i = 0; i < this.pendulums.length; i++) {
        const P = this.pendulums[i];
        const arg = this.simTime * P.freq + P.phase;
        const theta = Math.sin(arg) * P.ampRad;
        const dThetaDt = Math.cos(arg) * P.freq * P.ampRad;
        P.theta = theta;
        const s = Math.sin(theta), c = Math.cos(theta);
        const hx = P.pivotX + P.armLen * s;
        const hy = P.pivotY - P.armLen * c;
        P.vx = P.armLen * c * dThetaDt;
        P.vy = P.armLen * s * dThetaDt;

        const o = P.boxIndex * BOX_STRIDE;
        const B = this.boxes;
        B[o] = hx;
        B[o + 1] = hy;
        B[o + 9] = hx - B[o + 3];
        B[o + 10] = hx + B[o + 3];
      }

      this.rollerSpin += dt * 2.55;
      this.syncMachineryVisuals();
    }

    // 2. Movable Concrete Jersey Barriers & Deformable W-Beam Highway Guardrails (80m spatial sleep)
    const SLEEP_DIST_SQ = 80 * 80;
    let barriersDirty = false;
    for (let i = 0; i < this.dynBarriers.length; i++) {
      const b = this.dynBarriers[i];
      const dCarX = b.x - carX, dCarZ = b.z - carZ;
      const dist2 = dCarX * dCarX + dCarZ * dCarZ;
      const shouldSleep = dist2 > SLEEP_DIST_SQ;
      if (Boolean(b.sleepState) !== shouldSleep) {
        b.sleepState = shouldSleep;
        if (!b.guardrail) barriersDirty = true;
      }
      if (shouldSleep) continue;

      const nearCar = dist2 < (b.guardrail ? 16 * 16 : 10 * 10);

      if (nearCar) {
        const cosY = Math.cos(b.yaw), sinY = Math.sin(b.yaw);
        const padX = b.hx + 0.45, padZ = b.hz + 0.45;
        for (let n = 0; n < nCount; n += 2) {
          if (py[n] > 1.15) continue;
          const rx = px[n] - b.x, rz = pz[n] - b.z;
          const lx = rx * cosY - rz * sinY;
          const lz = rx * sinY + rz * cosY;
          if (Math.abs(lx) > padX || Math.abs(lz) > padZ) continue;
          const rvx = vx[n] - b.vx, rvz = vz[n] - b.vz;
          const spd = Math.sqrt(rvx * rvx + rvz * rvz);
          if (spd > 1.4) {
            const dx = b.x - px[n], dz = b.z - pz[n];
            const invD = 1 / (Math.sqrt(dx * dx + dz * dz) || 1);
            const nx = dx * invD, nz = dz * invD;
            const vn = rvx * nx + rvz * nz;
            if (vn > 0.5) {
              const impScale = b.guardrail ? 0.14 : 0.24;
              const imp = Math.min(b.guardrail ? 3.2 : 5.0, vn * impScale);
              b.vx += nx * imp;
              b.vz += nz * imp;
              b.omega += (dx * rvz - dz * rvx) * (b.guardrail ? 0.012 : 0.042);
              b.vTilt += imp * (b.guardrail ? 0.55 : 0.40);
            }
          }
        }
      }

      if (Math.abs(b.vx) > 0.01 || Math.abs(b.vz) > 0.01 || Math.abs(b.omega) > 0.004 || (!b.guardrail && Math.abs(b.tilt) > 0.005) || Math.abs(b.vTilt) > 0.005) {
        b.x += b.vx * dt;
        b.z += b.vz * dt;
        b.yaw += b.omega * dt;
        // Guardrails have post-yield ground anchor resistance; Jersey blocks slide with Coulomb drag
        if (b.guardrail) {
          b.vx += (b.x0 - b.x) * 1.4 * dt;
          b.vz += (b.z0 - b.z) * 1.4 * dt;
        }
        const drag = Math.exp((b.guardrail ? -5.5 : -3.6) * dt);
        b.vx *= drag;
        b.vz *= drag;
        b.omega *= Math.exp(-4.5 * dt);
        if (!b.guardrail && Math.abs(b.tilt) < 0.72) {
          b.vTilt -= b.tilt * 14 * dt;
        }
        b.vTilt *= Math.exp(-4.8 * dt);
        b.tilt = Math.max(-1.35, Math.min(1.35, b.tilt + b.vTilt * dt));
        this.syncBarrierBox(b);
        barriersDirty = true;
      }
    }

    // 3. Movable Construction Cones (80m spatial culling & physics sleep)
    let conesDirty = false;
    for (let i = 0; i < this.dynCones.length; i++) {
      const c = this.dynCones[i];
      const dCarX = c.x - carX, dCarZ = c.z - carZ;
      const dist2 = dCarX * dCarX + dCarZ * dCarZ;
      const shouldSleep = dist2 > SLEEP_DIST_SQ;
      if (Boolean(c.sleepState) !== shouldSleep) {
        c.sleepState = shouldSleep;
        conesDirty = true;
      }
      if (shouldSleep) continue;

      if (dist2 < 64) {
        for (let n = 0; n < nCount; n += 3) {
          if (py[n] > 0.85) continue;
          const dx = c.x - px[n], dz = c.z - pz[n];
          const d2 = dx * dx + dz * dz;
          if (d2 < 0.55 * 0.55 && d2 > 1e-4) {
            const invD = 1 / Math.sqrt(d2);
            const nx = dx * invD, nz = dz * invD;
            const spd = Math.sqrt(vx[n] * vx[n] + vz[n] * vz[n]);
            const kick = Math.max(2.2, Math.min(15, spd * 0.85));
            c.vx = nx * kick + vx[n] * 0.35;
            c.vz = nz * kick + vz[n] * 0.35;
            c.vy = Math.max(c.vy, Math.min(4.5, kick * 0.32));
            c.vTiltX += nz * kick * 1.4;
            c.vTiltZ -= nx * kick * 1.4;
            break;
          }
        }
      }
      if (c.y > 0 || Math.abs(c.vx) > 0.01 || Math.abs(c.vy) > 0.01 || Math.abs(c.vz) > 0.01 || Math.abs(c.vTiltX) > 0.01 || Math.abs(c.vTiltZ) > 0.01) {
        c.vy -= 9.81 * dt;
        c.x += c.vx * dt;
        c.y += c.vy * dt;
        c.z += c.vz * dt;
        if (c.y < 0) {
          c.y = 0;
          c.vy = Math.abs(c.vy) > 0.6 ? -c.vy * 0.32 : 0;
          const gDrag = Math.exp(-5.2 * dt);
          c.vx *= gDrag; c.vz *= gDrag; c.vTiltX *= gDrag; c.vTiltZ *= gDrag;
        }
        c.tiltX = Math.max(-1.55, Math.min(1.55, c.tiltX + c.vTiltX * dt));
        c.tiltZ = Math.max(-1.55, Math.min(1.55, c.tiltZ + c.vTiltZ * dt));
        conesDirty = true;
      }
    }

    // 4. Movable Physics Crash Barrels (80m spatial culling & zero-GC rigid body scatter)
    let barrelsDirty = false;
    for (let i = 0; i < this.dynBarrels.length; i++) {
      const b = this.dynBarrels[i];
      const bdx = b.x - carX, bdz = b.z - carZ;
      const dist2 = bdx * bdx + bdz * bdz;
      const shouldSleep = dist2 > SLEEP_DIST_SQ;
      if (Boolean(b.sleepState) !== shouldSleep) {
        b.sleepState = shouldSleep;
        barrelsDirty = true;
      }
      if (shouldSleep) continue;

      if (dist2 < 22 * 22) {
        for (let n = 0; n < nCount; n += 2) {
          if (py[n] > 1.15) continue;
          const dx = b.x - px[n], dz = b.z - pz[n];
          const d2 = dx * dx + dz * dz;
          if (d2 < 0.72 * 0.72 && d2 > 1e-4) {
            const invD = 1 / Math.sqrt(d2);
            const nx = dx * invD, nz = dz * invD;
            const spd = Math.sqrt(vx[n] * vx[n] + vz[n] * vz[n]);
            const kick = Math.max(2.6, Math.min(16.5, spd * 0.78));
            b.vx = nx * kick + vx[n] * 0.30;
            b.vz = nz * kick + vz[n] * 0.30;
            b.vy = Math.max(b.vy, Math.min(5.2, kick * 0.30));
            b.vTiltX += nz * kick * 1.15;
            b.vTiltZ -= nx * kick * 1.15;
            break;
          }
        }
      }
      if (b.y > 0 || Math.abs(b.vx) > 0.01 || Math.abs(b.vy) > 0.01 || Math.abs(b.vz) > 0.01 || Math.abs(b.vTiltX) > 0.01 || Math.abs(b.vTiltZ) > 0.01) {
        b.vy -= 9.81 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.z += b.vz * dt;
        if (b.y < 0) {
          b.y = 0;
          b.vy = Math.abs(b.vy) > 0.65 ? -b.vy * 0.36 : 0;
          const gDrag = Math.exp(-3.8 * dt);
          b.vx *= gDrag; b.vz *= gDrag; b.vTiltX *= gDrag; b.vTiltZ *= gDrag;
        }
        b.tiltX = Math.max(-1.57, Math.min(1.57, b.tiltX + b.vTiltX * dt));
        b.tiltZ = Math.max(-1.57, Math.min(1.57, b.tiltZ + b.vTiltZ * dt));
        barrelsDirty = true;
      }
    }

    // 5. Knockable Crash-Test Checkerboard Blocks (80m spatial culling & zero-GC scatter)
    let blocksDirty = false;
    for (let i = 0; i < this.dynBlocks.length; i++) {
      const b = this.dynBlocks[i];
      const bdx = b.x - carX, bdz = b.z - carZ;
      const dist2 = bdx * bdx + bdz * bdz;
      const shouldSleep = dist2 > SLEEP_DIST_SQ;
      if (Boolean(b.sleepState) !== shouldSleep) {
        b.sleepState = shouldSleep;
        blocksDirty = true;
      }
      if (shouldSleep) continue;

      if (dist2 < 22 * 22) {
        for (let n = 0; n < nCount; n += 2) {
          if (py[n] > 1.15) continue;
          const dx = b.x - px[n], dz = b.z - pz[n];
          const d2 = dx * dx + dz * dz;
          if (d2 < 0.78 * 0.78 && d2 > 1e-4) {
            const invD = 1 / Math.sqrt(d2);
            const nx = dx * invD, nz = dz * invD;
            const spd = Math.sqrt(vx[n] * vx[n] + vz[n] * vz[n]);
            const kick = Math.max(2.4, Math.min(15.0, spd * 0.72));
            b.vx = nx * kick + vx[n] * 0.28;
            b.vz = nz * kick + vz[n] * 0.28;
            b.vy = Math.max(b.vy, Math.min(4.8, kick * 0.28));
            b.vTiltX += nz * kick * 1.1;
            b.vTiltZ -= nx * kick * 1.1;
            break;
          }
        }
      }
      if (b.y > 0 || Math.abs(b.vx) > 0.01 || Math.abs(b.vy) > 0.01 || Math.abs(b.vz) > 0.01 || Math.abs(b.vTiltX) > 0.01 || Math.abs(b.vTiltZ) > 0.01) {
        b.vy -= 9.81 * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.z += b.vz * dt;
        if (b.y < 0) {
          b.y = 0;
          b.vy = Math.abs(b.vy) > 0.65 ? -b.vy * 0.30 : 0;
          const gDrag = Math.exp(-4.2 * dt);
          b.vx *= gDrag; b.vz *= gDrag; b.vTiltX *= gDrag; b.vTiltZ *= gDrag;
        }
        b.tiltX = Math.max(-1.57, Math.min(1.57, b.tiltX + b.vTiltX * dt));
        b.tiltZ = Math.max(-1.57, Math.min(1.57, b.tiltZ + b.vTiltZ * dt));
        blocksDirty = true;
      }
    }

    if (barriersDirty || conesDirty || barrelsDirty || blocksDirty) {
      this.syncDynamicVisuals(barriersDirty, conesDirty, barrelsDirty, blocksDirty);
    }
  }

  private syncMachineryVisuals(): void {
    if (this.dynHazardMachineryMesh) {
      let idx = 0;
      // 2 Press heads
      for (let p = 0; p < this.pressBoxIds.length; p++) {
        const o = this.pressBoxIds[p] * BOX_STRIDE;
        this.tmpPos.set(this.boxes[o], this.boxes[o + 1], this.boxes[o + 2]);
        this.tmpQuat.identity();
        this.tmpScale.set(3.1, 1.1, 1.84);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.dynHazardMachineryMesh.setMatrixAt(idx++, this.tmpMat);
      }
      // 4 Pendulum hammer heads
      for (let i = 0; i < this.pendulums.length; i++) {
        const P = this.pendulums[i];
        const o = P.boxIndex * BOX_STRIDE;
        this.tmpPos.set(this.boxes[o], this.boxes[o + 1], this.boxes[o + 2]);
        this.tmpEuler.set(0, 0, P.theta);
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpScale.set(1.7, 1.24, 1.44);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.dynHazardMachineryMesh.setMatrixAt(idx++, this.tmpMat);
      }
      this.dynHazardMachineryMesh.instanceMatrix.needsUpdate = true;
    }

    if (this.dynSteelMachineryMesh) {
      let idx = 0;
      // 4 Press hydraulic pistons (2 per press)
      for (let p = 0; p < this.pressBoxIds.length; p++) {
        const o = this.pressBoxIds[p] * BOX_STRIDE;
        const pressCy = this.boxes[o + 1];
        const pz = this.boxes[o + 2];
        const rodH = Math.max(0.2, 5.1 - (pressCy + 0.55));
        const rodY = pressCy + 0.55 + rodH * 0.5;
        for (const dx of [-0.85, 0.85]) {
          this.tmpPos.set(195 + dx, rodY, pz);
          this.tmpQuat.identity();
          this.tmpScale.set(0.24, rodH, 0.24);
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.dynSteelMachineryMesh.setMatrixAt(idx++, this.tmpMat);
        }
      }
      // 4 Pendulum swing arms
      for (let i = 0; i < this.pendulums.length; i++) {
        const P = this.pendulums[i];
        const midX = P.pivotX + Math.sin(P.theta) * (P.armLen * 0.5);
        const midY = P.pivotY - Math.cos(P.theta) * (P.armLen * 0.5);
        this.tmpPos.set(midX, midY, P.pivotZ);
        this.tmpEuler.set(0, 0, P.theta);
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpScale.set(0.16, P.armLen, 0.16);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.dynSteelMachineryMesh.setMatrixAt(idx++, this.tmpMat);
      }
      // 3 Rotating Crusher Rollers (horizontal cylinders oriented along X)
      for (let r = 0; r < this.rollerCount; r++) {
        const ro = r * ROLLER_STRIDE;
        this.tmpPos.set(this.rollers[ro], this.rollers[ro + 1], this.rollers[ro + 2]);
        this.tmpEuler.set(this.rollerSpin, 0, Math.PI / 2, 'ZYX');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        const d = this.rollers[ro + 4] * 2;
        this.tmpScale.set(d, this.rollers[ro + 3] * 2, d);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.dynSteelMachineryMesh.setMatrixAt(idx++, this.tmpMat);
      }
      this.dynSteelMachineryMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private syncDynamicVisuals(updateBarriers = true, updateCones = true, updateBarrels = true, updateBlocks = true): void {
    if (updateBarriers) {
      if (this.dynJerseyMesh) {
        for (let k = 0; k < this.dynJerseyMap.length; k++) {
          const b = this.dynBarriers[this.dynJerseyMap[k]];
          this.tmpPos.set(b.x, b.hy * (1 - Math.abs(Math.sin(b.tilt)) * 0.35), b.z);
          this.tmpEuler.set(0, b.yaw, b.tilt, 'YXZ');
          this.tmpQuat.setFromEuler(this.tmpEuler);
          if (b.sleepState) {
            this.tmpScale.set(0, 0, 0);
          } else {
            this.tmpScale.set(1, 1, 1);
          }
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.dynJerseyMesh.setMatrixAt(k, this.tmpMat);
        }
        this.dynJerseyMesh.instanceMatrix.needsUpdate = true;
      }
      if (this.dynGuardrailMesh) {
        for (let k = 0; k < this.dynGuardrailMap.length; k++) {
          const b = this.dynBarriers[this.dynGuardrailMap[k]];
          this.tmpPos.set(b.x, b.hy, b.z);
          this.tmpEuler.set(b.tilt * 0.65, b.yaw, 0, 'YXZ');
          this.tmpQuat.setFromEuler(this.tmpEuler);
          this.tmpScale.set(1, 1, 1);
          this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          this.dynGuardrailMesh.setMatrixAt(k, this.tmpMat);
        }
        this.dynGuardrailMesh.instanceMatrix.needsUpdate = true;
      }
    }
    if (updateCones && this.dynConeMesh) {
      for (let i = 0; i < this.dynCones.length; i++) {
        const c = this.dynCones[i];
        if (c.sleepState) {
          this.tmpScale.set(0, 0, 0);
        } else {
          this.tmpScale.set(1, 1, 1);
        }
        this.tmpPos.set(c.x, c.y + 0.34 * Math.cos(Math.min(1.4, Math.hypot(c.tiltX, c.tiltZ))) + 0.08, c.z);
        this.tmpEuler.set(c.tiltX, 0, c.tiltZ, 'XYZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.dynConeMesh.setMatrixAt(i, this.tmpMat);
      }
      this.dynConeMesh.instanceMatrix.needsUpdate = true;
    }
    if (updateBarrels && this.dynBarrelMesh) {
      for (let i = 0; i < this.dynBarrels.length; i++) {
        const b = this.dynBarrels[i];
        if (b.sleepState) {
          this.tmpScale.set(0, 0, 0);
        } else {
          this.tmpScale.set(1, 1, 1);
        }
        const tiltMag = Math.min(1.57, Math.hypot(b.tiltX, b.tiltZ));
        const cy = b.y + 0.46 * Math.cos(tiltMag) + 0.30 * Math.sin(tiltMag);
        this.tmpPos.set(b.x, cy, b.z);
        this.tmpEuler.set(b.tiltX, 0, b.tiltZ, 'XYZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.dynBarrelMesh.setMatrixAt(i, this.tmpMat);
      }
      this.dynBarrelMesh.instanceMatrix.needsUpdate = true;
    }
    if (updateBlocks && this.dynBlockMesh) {
      for (let i = 0; i < this.dynBlocks.length; i++) {
        const b = this.dynBlocks[i];
        if (b.sleepState) {
          this.tmpScale.set(0, 0, 0);
        } else {
          this.tmpScale.set(1, 1, 1);
        }
        this.tmpPos.set(b.x, b.y + 0.38, b.z);
        this.tmpEuler.set(b.tiltX, 0, b.tiltZ, 'XYZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.dynBlockMesh.setMatrixAt(i, this.tmpMat);
      }
      this.dynBlockMesh.instanceMatrix.needsUpdate = true;
    }
  }

  // ================================================================ O(1) Analytical + Spatial-Hashed Terrain (`groundAt`)

  groundAt(x: number, z: number, out: GroundSample, refY?: number): void {
    if (this.customMap) {
      this.customMap.groundAt(x, z, out, refY);
      return;
    }
    out.h = 0; out.nx = 0; out.ny = 1; out.nz = 0;
    const L = this.asphaltHalf;
    out.mu = x > L || x < -L || z > L || z < -L ? 0.55 : 1.0;
    out.fx = out.mu < 0.8 ? SURFACE_FX_DIRT : SURFACE_FX_ASPHALT; // dirt outside the apron, asphalt on it

    // 1. Sunken Jump Canyon (South Zone 4: x in [-45, +45], z in [-606, -542])
    if (z > CANYON_Z0 && z < CANYON_Z1 && x > CANYON_X0 && x < CANYON_X1) {
      out.h = CANYON_FLOOR_Y;
      out.mu = 0.72;
      return;
    }

    // 2. O(1) Surface friction patches
    const pCell = this.patchGrid.cellAt(x, z);
    if (pCell >= 0) {
      const pStart = this.patchGrid.cellStart[pCell];
      const pEnd = pStart + this.patchGrid.cellCount[pCell];
      for (let k = pStart; k < pEnd; k++) {
        const p = this.patches[this.patchGrid.cellItems[k]];
        if (x >= p.x0 && x <= p.x1 && z >= p.z0 && z <= p.z1) {
          out.mu = p.mu;
          // Low-mu patches are ice/wet (pale spray, no rubber marks), mid = dirt/gravel
          out.fx = p.mu < 0.35 ? SURFACE_FX_ICE : p.mu < 0.8 ? SURFACE_FX_DIRT : SURFACE_FX_ASPHALT;
          break;
        }
      }
    }

    // 2b. Perimeter Banked Speedway Corners (C1-tangent with straightaways at ±866 m)
    if ((x >= SPEEDWAY_OFF || x <= -SPEEDWAY_OFF) && (z >= SPEEDWAY_OFF || z <= -SPEEDWAY_OFF)) {
      if (evalSpeedwayBankAt(x, z, ANALYTIC_TMP)) {
        const h = ANALYTIC_TMP[0];
        if (h > out.h) {
          const dhdx = ANALYTIC_TMP[1];
          const dhdz = ANALYTIC_TMP[2];
          const inv = 1 / Math.sqrt(1 + dhdx * dhdx + dhdz * dhdz);
          out.h = h;
          out.nx = -dhdx * inv;
          out.ny = inv;
          out.nz = -dhdz * inv;
          out.mu = 1.06;
          return;
        }
      }
    }

    // 2c. Northeast 360° Banked Drift Bowl (flush West gate entrance)
    if (x >= 556 && x <= 764 && z >= 456 && z <= 664) {
      if (evalBowlDeckAt(x, z, ANALYTIC_TMP)) {
        const h = ANALYTIC_TMP[0];
        const dhdx = ANALYTIC_TMP[1];
        const dhdz = ANALYTIC_TMP[2];
        const inv = 1 / Math.sqrt(1 + dhdx * dhdx + dhdz * dhdz);
        out.h = h;
        out.nx = -dhdx * inv;
        out.ny = inv;
        out.nz = -dhdz * inv;
        out.mu = 1.04;
        return;
      }
    }

    // 3. Zone 3 Endurance Circuit & Spiral Stunt Ramp analytical surfaces (West: x in [-450, -165])
    if (x >= -450 && x <= -165) {
      // 3a. Asphalt Unite-Style 270° Spiral Stunt Ramp (zero-allocation analytical deck)
      if (z >= SPIRAL_CZ - SPIRAL_R_OUT - 1 && z <= SPIRAL_CZ + SPIRAL_R_OUT + 1 && x >= SPIRAL_CX - SPIRAL_R_OUT - 1 && x <= SPIRAL_CX + SPIRAL_R_OUT + 1) {
        const rx = x - SPIRAL_CX, rz = z - SPIRAL_CZ;
        const r2 = rx * rx + rz * rz;
        if (r2 >= (SPIRAL_R_IN - 0.5) * (SPIRAL_R_IN - 0.5) && r2 <= (SPIRAL_R_OUT + 0.8) * (SPIRAL_R_OUT + 0.8)) {
          let theta = Math.atan2(rz, rx);
          if (theta < 0) theta += Math.PI * 2;
          if (theta >= 0 && theta <= SPIRAL_SPAN) {
            const r = Math.sqrt(r2) || 1;
            evalSpiralDeckInto(theta, r, SPIRAL_TMP);
            const h = SPIRAL_TMP[0];
            if (refY === undefined || h <= 2.4 || refY >= h - 1.15) {
              const dhDTheta = SPIRAL_TMP[1];
              const dhDr = SPIRAL_TMP[2];
              const cosT = rx / r, sinT = rz / r;
              const dhdx = dhDr * cosT - (dhDTheta / r) * sinT;
              const dhdz = dhDr * sinT + (dhDTheta / r) * cosT;
              const inv = 1 / Math.sqrt(1 + dhdx * dhdx + dhdz * dhdz);
              out.h = h;
              out.nx = -dhdx * inv;
              out.ny = inv;
              out.nz = -dhdz * inv;
              out.mu = 1.06;
              return;
            }
          }
        }
      }

      // 3b. Irregular Belgian Cobblestones (Lane B: x in [-234.5, -225.5], z in [-220, +60])
      if (x >= -234.5 && x <= -225.5 && z >= -220 && z <= 60) {
        const edgeFade = Math.min(1, (z + 220) * 0.25, (60 - z) * 0.25);
        const kx1 = 9.2, kz1 = 10.5;
        const s1 = Math.sin(x * kx1), c1 = Math.cos(x * kx1);
        const s2 = Math.sin(z * kz1), c2 = Math.cos(z * kz1);
        const s3 = Math.sin((x + z) * 5.3), c3 = Math.cos((x + z) * 5.3);
        const rawH = 0.024 * s1 * c2 + 0.014 * s3 + 0.026;
        const dhdx = edgeFade * (0.024 * kx1 * c1 * c2 + 0.014 * 5.3 * c3);
        const dhdz = edgeFade * (-0.024 * kz1 * s1 * s2 + 0.014 * 5.3 * c3);
        const inv = 1 / Math.sqrt(1 + dhdx * dhdx + dhdz * dhdz);
        out.h = rawH * edgeFade;
        out.nx = -dhdx * inv;
        out.ny = inv;
        out.nz = -dhdz * inv;
        out.mu = 0.86;
        return;
      }

      // 3c. Bumper-Safe Ascending & Descending Concrete Staircase (Lane C: x in [-284, -276], z in [-200, -96])
      if (x >= -284 && x <= -276 && z >= -200 && z <= -96) {
        const stepRun = 3.6;
        const stepRise = 0.09;
        const stepsCount = 10;
        const relZ = z - (-200);
        let h = 0, dhdz = 0;
        if (relZ < stepsCount * stepRun) {
          const idx = Math.floor(relZ / stepRun);
          const frac = (relZ - idx * stepRun) / stepRun;
          const rampFrac = Math.min(1, frac / 0.35);
          h = (idx + rampFrac) * stepRise;
          dhdz = frac < 0.35 ? stepRise / (stepRun * 0.35) : 0;
        } else if (relZ <= stepsCount * stepRun + 32) {
          h = stepsCount * stepRise;
        } else {
          const downZ = (-96) - z;
          const idx = Math.max(0, Math.floor(downZ / stepRun));
          const frac = (downZ - idx * stepRun) / stepRun;
          const rampFrac = Math.min(1, frac / 0.35);
          h = (idx + rampFrac) * stepRise;
          dhdz = frac < 0.35 ? -stepRise / (stepRun * 0.35) : 0;
        }
        const inv = 1 / Math.sqrt(1 + dhdz * dhdz);
        out.h = h;
        out.nx = 0; out.ny = inv; out.nz = -dhdz * inv;
        out.mu = 0.92;
        return;
      }
    }

    // 3d. Map-Wide O(1) Spatial-Hashed Bumps, Mega-Hills, Moguls & Chatter Bars
    const bCell = this.bumpGrid.cellAt(x, z);
    if (bCell >= 0) {
      const start = this.bumpGrid.cellStart[bCell];
      const end = start + this.bumpGrid.cellCount[bCell];
      for (let k = start; k < end; k++) {
        const b = this.bumps[this.bumpGrid.cellItems[k]];
        if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
        if (b.kind === 'sine') {
          const u = (z - b.z0) / (b.z1 - b.z0);
          const h = b.h * 0.5 * (1 - Math.cos(2 * Math.PI * u));
          if (h > out.h) {
            const dhdz = (b.h * Math.PI / (b.z1 - b.z0)) * Math.sin(2 * Math.PI * u);
            const inv = 1 / Math.sqrt(1 + dhdz * dhdz);
            out.h = h; out.nx = 0; out.ny = inv; out.nz = -dhdz * inv;
            out.mu = Math.min(out.mu, b.metal ? 0.78 : 0.92);
          }
        } else {
          const rLen = b.rampLen ?? 4.0;
          const dz = z - b.z0;
          if (dz < rLen) {
            const slope = b.h / rLen;
            const h = dz * slope;
            if (h > out.h) {
              const inv = 1 / Math.sqrt(1 + slope * slope);
              out.h = h; out.nx = 0; out.ny = inv; out.nz = -slope * inv;
              out.mu = Math.min(out.mu, b.metal ? 0.78 : 0.92);
            }
          } else if (b.h > out.h) {
            out.h = b.h; out.nx = 0; out.ny = 1; out.nz = 0;
            out.mu = Math.min(out.mu, b.metal ? 0.78 : 0.92);
          }
        }
      }
    }

    // 4. O(1) Spatial-Hashed Launch Ramps & Landing Ramps
    const rCell = this.rampGrid.cellAt(x, z);
    if (rCell >= 0) {
      const start = this.rampGrid.cellStart[rCell];
      const end = start + this.rampGrid.cellCount[rCell];
      for (let k = start; k < end; k++) {
        const r = this.ramps[this.rampGrid.cellItems[k]];
        const dx = x - r.x, dz = z - r.z;
        const c = Math.cos(r.yaw), s = Math.sin(r.yaw);
        const along = dx * s + dz * c;
        const lat = dx * c - dz * s;
        if (along < 0 || along > r.len || lat < -r.w * 0.5 || lat > r.w * 0.5) continue;
        const slope = r.h / r.len;
        const baseY = r.baseY ?? 0;
        const h = baseY + along * slope;
        // Prevent ground-level vehicles hitting the tall back/side wall of a ramp from teleporting onto the top deck
        if (refY !== undefined && h > baseY + 0.65 && refY < h - 0.55) continue;
        if (h > out.h) {
          out.h = h;
          const inv = 1 / Math.sqrt(1 + slope * slope);
          out.nx = -s * slope * inv; out.ny = inv; out.nz = -c * slope * inv;
          out.mu = Math.min(out.mu, 0.92);
        }
      }
    }

    // 5. O(1) Spatial-Hashed Elevated Bridge Decks, Tunnels, Overpasses & Table-Tops (supports driving under!)
    const dCell = this.deckGrid.cellAt(x, z);
    if (dCell >= 0) {
      const start = this.deckGrid.cellStart[dCell];
      const end = start + this.deckGrid.cellCount[dCell];
      for (let k = start; k < end; k++) {
        const d = this.decks[this.deckGrid.cellItems[k]];
        if (refY !== undefined && d.y > 2.2 && refY < d.y - 1.35) continue;
        const dx = x - d.x, dz = z - d.z;
        const c = Math.cos(d.yaw), s = Math.sin(d.yaw);
        const along = dx * s + dz * c;
        const lat = dx * c - dz * s;
        if (Math.abs(along) > d.len * 0.5 || Math.abs(lat) > d.w * 0.5) continue;
        if (d.y > out.h) {
          out.h = d.y;
          out.nx = 0; out.ny = 1; out.nz = 0;
          out.mu = 0.94;
        }
      }
    }
  }

  // ================================================================ Ultra-Batched GPU Visuals (< 30 arena draw calls!)

  buildVisuals(lowSpec: boolean): Group {
    const g = this.group;
    const texSize = lowSpec ? 256 : 512;

    // 1. 2,000 m × 2,000 m Sun-Bleached Concrete Slab Proving Ground (1 draw call)
    const slabPack = getProvingGroundConcreteSlabTextures(lowSpec);
    slabPack.map.repeat.set(340, 340);
    slabPack.normalMap.repeat.set(340, 340);
    slabPack.roughnessMap.repeat.set(340, 340);
    this.asphaltMat = new MeshStandardMaterial({
      color: 0xffffff,
      map: slabPack.map,
      normalMap: slabPack.normalMap,
      normalScale: new Vector2(0.65, 0.65),
      roughnessMap: slabPack.roughnessMap,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.14,
    });
    // Procedural reflective rain puddles + animated raindrop ripples (100% mobile mediump safe)
    this.asphaltMat.onBeforeCompile = (shader) => {
      shader.uniforms.uPuddleWet = this.puddleUniforms.uPuddleWet;
      shader.uniforms.uPuddleTime = this.puddleUniforms.uPuddleTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vPuddleWorld;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nvPuddleWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uPuddleWet;
           uniform float uPuddleTime;
           varying vec3 vPuddleWorld;
           float pHash(vec2 p) {
             vec3 p3 = fract(vec3(p.xyx) * 0.1031);
             p3 += dot(p3, p3.yzx + 33.33);
             return fract((p3.x + p3.y) * p3.z);
           }
           float pNoise(vec2 p) {
             vec2 i = floor(p);
             vec2 f = fract(p);
             vec2 u = f * f * (3.0 - 2.0 * f);
             return mix(
               mix(pHash(i), pHash(i + vec2(1.0, 0.0)), u.x),
               mix(pHash(i + vec2(0.0, 1.0)), pHash(i + vec2(1.0, 1.0)), u.x),
               u.y
             );
           }
           float puddleMaskAt(vec2 wp, float wet) {
             if (wet < 0.04) return 0.0;
             float n1 = pNoise(wp * 0.085);
             float n2 = pNoise(wp * 0.23 + vec2(7.3, 4.1));
             float f = n1 * 0.68 + n2 * 0.32;
             float thresh = mix(0.84, 0.44, wet);
             return smoothstep(thresh, thresh + 0.075, f);
           }`,
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           float pMask = puddleMaskAt(vPuddleWorld.xz, uPuddleWet);
           if (pMask > 0.001) {
             // Darkened wet rim + deep mirror-like water tint inside puddles
             float wetRim = smoothstep(0.0, 0.25, pMask);
             diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.42 + vec3(0.02, 0.035, 0.05), pMask * 0.82);
             diffuseColor.rgb *= (1.0 - wetRim * 0.14);
           }`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           float pMaskR = puddleMaskAt(vPuddleWorld.xz, uPuddleWet);
           roughnessFactor = mix(roughnessFactor, 0.028, pMaskR);`,
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>
           float pMaskM = puddleMaskAt(vPuddleWorld.xz, uPuddleWet);
           metalnessFactor = mix(metalnessFactor, 0.32, pMaskM);`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
           float pMaskN = puddleMaskAt(vPuddleWorld.xz, uPuddleWet);
           if (pMaskN > 0.01) {
             // Flatten concrete micro-bumps inside water puddles and add subtle animated raindrop ripples
             vec2 rp = vPuddleWorld.xz * 2.4;
             float t = uPuddleTime * 3.8;
             float rip = sin(length(fract(rp) - 0.5) * 28.0 - t) * 0.014 * uPuddleWet;
             vec3 waterN = normalize(vec3(rip, rip * 0.8, 1.0));
             normal = normalize(mix(normal, normalize(vec3(normal.xy * 0.08 + waterN.xy, normal.z)), pMaskN));
           }`,
        );
    };
    this.asphaltMat.customProgramCacheKey = () => 'flexweb-arena-puddles-v1';
    const asphalt = new Mesh(
      new PlaneGeometry(this.asphaltHalf * 2, this.asphaltHalf * 2),
      this.asphaltMat,
    );
    asphalt.rotation.x = -Math.PI / 2;
    asphalt.receiveShadow = true;
    g.add(asphalt);

    // 2. Outer Horizon Terrain Skirt (3,800 m × 3,800 m — 1 draw call)
    const grassTex = new CanvasTexture(makeNoiseCanvas(texSize / 2, [70, 76, 82], 14));
    grassTex.wrapS = grassTex.wrapT = RepeatWrapping;
    grassTex.repeat.set(240, 240);
    grassTex.colorSpace = SRGBColorSpace;
    const grass = new Mesh(
      new PlaneGeometry(3800, 3800),
      new MeshStandardMaterial({ map: grassTex, roughness: 1, metalness: 0, envMapIntensity: 0.04 }),
    );
    grass.rotation.x = -Math.PI / 2;
    grass.position.y = -6.55;
    g.add(grass);

    // Prepare geometry merge buckets (each bucket becomes a SINGLE merged Mesh!)
    const whiteStripGeos: BufferGeometry[] = [];
    const yellowStripGeos: BufferGeometry[] = [];
    const concreteGeos: BufferGeometry[] = [];
    const hazardGeos: BufferGeometry[] = [];
    const steelGeos: BufferGeometry[] = [];
    const perimGeos: BufferGeometry[] = [];
    const bumpMetalGeos: BufferGeometry[] = [];
    const bumpPaintGeos: BufferGeometry[] = [];
    const atlasGeos: BufferGeometry[] = [];

    const m4 = new Matrix4();
    const posV = new Vector3();
    const rotQ = new Quaternion();
    const sclV = new Vector3(1, 1, 1);
    const eul = new Euler();

    const pushStrip = (bucket: BufferGeometry[], x: number, z: number, w: number, l: number, yaw = 0, y = 0.012) => {
      const pg = new PlaneGeometry(w, l);
      pg.rotateX(-Math.PI / 2);
      if (yaw !== 0) pg.rotateY(yaw);
      pg.translate(x, y, z);
      bucket.push(prepForMerge(pg));
      pg.dispose();
    };

    const pushBoxGeo = (bucket: BufferGeometry[], cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, yaw = 0) => {
      const bg = new BoxGeometry(sx, sy, sz);
      eul.set(0, yaw, 0);
      rotQ.setFromEuler(eul);
      posV.set(cx, cy, cz);
      m4.compose(posV, rotQ, sclV);
      bucket.push(prepForMerge(bg, m4));
      bg.dispose();
    };

    // ---- Interconnecting Road Network & 500m Runway Markings ----
    // North-South Spine Highway (x = 0, z = -720 -> +260) + North/South Outer Spine Extensions
    for (const x of [-5.5, 5.5]) {
      pushStrip(whiteStripGeos, x, -230, 0.22, 980);
      pushStrip(whiteStripGeos, x, 520, 0.22, 130);
      pushStrip(whiteStripGeos, x, -781, 0.22, 142);
    }
    for (let z = -700; z < 252; z += 14) pushStrip(yellowStripGeos, 0, z, 0.18, 6.5);
    for (let z = 462; z < 580; z += 14) pushStrip(yellowStripGeos, 0, z, 0.18, 6.5);
    for (let z = -846; z < -715; z += 14) pushStrip(yellowStripGeos, 0, z, 0.18, 6.5);
    for (const bz of [-140, -40, 60, 160, 210, 248]) pushStrip(yellowStripGeos, 0, bz, 10.6, 0.48);

    // Crash-Test Lab parallel lanes (-32, -18, +16, +30, +46, +64)
    for (const lx of [-32, -18, 16, 30, 46, 64]) {
      for (const dx of [-2.2, 2.2]) pushStrip(whiteStripGeos, lx + dx, 195, 0.14, 130);
    }

    // East-West Connecting Boulevard (z = -220, full 1700m corridor) & Northeast Machinery Spur
    for (const dz of [-6.0, 6.0]) {
      pushStrip(whiteStripGeos, 40, -220 + dz, 760, 0.22);
      pushStrip(whiteStripGeos, -666, -220 + dz, 372, 0.22);
      pushStrip(whiteStripGeos, 696, -220 + dz, 312, 0.22);
    }
    for (let x = -840; x < -485; x += 16) pushStrip(yellowStripGeos, x, -220, 7.0, 0.18);
    for (let x = -320; x < 340; x += 16) pushStrip(yellowStripGeos, x, -220, 7.0, 0.18);
    for (let x = 550; x < 845; x += 16) pushStrip(yellowStripGeos, x, -220, 7.0, 0.18);
    // Spur avenue from East Boulevard up to Zone 2 Machinery (x = 245, z = -205 -> +190)
    for (const dx of [-5.2, 5.2]) pushStrip(whiteStripGeos, 245 + dx, -10, 0.20, 390);
    for (const lx of [195]) {
      for (const dx of [-2.8, 2.8]) pushStrip(yellowStripGeos, lx + dx, 145, 0.18, 75);
    }

    // North Proving Boulevard (z = +455, x = -852 -> +852) & South Proving Boulevard (z = -492)
    for (const dz of [-6.0, 6.0]) {
      pushStrip(whiteStripGeos, 0, 455 + dz, 1704, 0.22);
      pushStrip(whiteStripGeos, -452, -492 + dz, 800, 0.22);
      pushStrip(whiteStripGeos, 452, -492 + dz, 800, 0.22);
    }
    for (let x = -840; x < 840; x += 16) pushStrip(yellowStripGeos, x, 455, 7.0, 0.18);
    for (let x = -840; x < -56; x += 16) pushStrip(yellowStripGeos, x, -492, 7.0, 0.18);
    for (let x = 58; x < 840; x += 16) pushStrip(yellowStripGeos, x, -492, 7.0, 0.18);

    // West Spine Avenue (x = -470, z = -852 -> +852) & East Spine Avenue (x = +530, z = -852 -> +852)
    for (const sx of [-470, 530]) {
      for (const dx of [-6.0, 6.0]) pushStrip(whiteStripGeos, sx + dx, 0, 0.22, 1704);
      for (let z = -840; z < 840; z += 16) pushStrip(yellowStripGeos, sx, z, 0.18, 7.0);
    }

    // West Endurance & Suspension Circuit lanes (x = -180, -230, -280, -330, -380, -430)
    for (const lx of [-180, -230, -280, -330, -380, -430]) {
      for (const dx of [-4.2, 4.2]) pushStrip(whiteStripGeos, lx + dx, -80, 0.16, 280);
    }

    // Roundabout circular road markings at (380, -220)
    const ringOuter = new RingGeometry(55.6, 56.0, 64);
    ringOuter.rotateX(-Math.PI / 2);
    ringOuter.translate(380, 0.015, -220);
    whiteStripGeos.push(prepForMerge(ringOuter));
    ringOuter.dispose();

    const ringMid = new RingGeometry(38.8, 39.15, 64);
    ringMid.rotateX(-Math.PI / 2);
    ringMid.translate(380, 0.015, -220);
    yellowStripGeos.push(prepForMerge(ringMid));
    ringMid.dispose();

    // Bullseye Landing Target at (68, -430) — concentric rings merged into strips!
    for (const [rIn, rOut, isYellow] of [[0.1, 3.2, true], [5.8, 8.2, false], [11.2, 13.5, true]] as [number, number, boolean][]) {
      const rg = new RingGeometry(rIn, rOut, 40);
      rg.rotateX(-Math.PI / 2);
      rg.translate(68, 0.018, -430);
      (isYellow ? yellowStripGeos : whiteStripGeos).push(prepForMerge(rg));
      rg.dispose();
    }

    // ---- Shared 1024×1024 UV Stencil & Sign Atlas (1 single draw call for ALL distance markers & zone signs!) ----
    const atlasLabels: { text: string; color: string; bg: string }[] = [
      { text: '400m', color: '#f8fafc', bg: 'transparent' },        // 0
      { text: '300m', color: '#f8fafc', bg: 'transparent' },        // 1
      { text: '200m', color: '#fde047', bg: 'transparent' },        // 2
      { text: '100m', color: '#fb923c', bg: 'transparent' },        // 3
      { text: '50m', color: '#f87171', bg: 'transparent' },         // 4
      { text: 'NCAP LAB', color: '#f8fafc', bg: '#dc2626' },        // 5
      { text: '40% / 25%', color: '#f8fafc', bg: '#d97706' },       // 6
      { text: 'DOUBLE PRESS', color: '#0f172a', bg: '#facc15' },    // 7
      { text: 'PENDULUMS', color: '#f8fafc', bg: '#ea580c' },       // 8
      { text: 'ROLLERS', color: '#0f172a', bg: '#eab308' },         // 9
      { text: 'SUSPENSION', color: '#f8fafc', bg: '#0284c7' },      // 10
      { text: 'BANKING 25°', color: '#f8fafc', bg: '#2563eb' },     // 11
      { text: '15° / 25° / 35°', color: '#f8fafc', bg: '#7c3aed' }, // 12
      { text: 'MEGA CANYON', color: '#f8fafc', bg: '#e11d48' },     // 13
      { text: 'ROUNDABOUT', color: '#f8fafc', bg: '#059669' },      // 14
      { text: 'INDUSTRIAL', color: '#f8fafc', bg: '#475569' },      // 15
    ];
    const atlasTex = new CanvasTexture(makeLabelAtlasCanvas(atlasLabels));
    atlasTex.colorSpace = SRGBColorSpace;

    const addAtlasGroundStencil = (x: number, z: number, cellIdx: number, w = 6.2, h = 2.4, yaw = 0) => {
      const pg = makeAtlasQuad(w, h, cellIdx);
      pg.rotateX(-Math.PI / 2);
      if (yaw !== 0) pg.rotateY(yaw);
      pg.translate(x, 0.02, z);
      atlasGeos.push(prepForMerge(pg));
      pg.dispose();
    };
    const addAtlasRoadSign = (x: number, z: number, cellIdx: number, yaw = 0) => {
      pushBoxGeo(steelGeos, x, 1.4, z, 0.12, 2.8, 0.12, yaw);
      const sg = makeAtlasQuad(3.6, 0.95, cellIdx);
      // Front & back sign faces
      const sgBack = makeAtlasQuad(3.6, 0.95, cellIdx);
      sgBack.rotateY(Math.PI);
      sg.translate(0, 2.95, 0.05);
      sgBack.translate(0, 2.95, -0.05);
      for (const face of [sg, sgBack]) {
        if (yaw !== 0) face.rotateY(yaw);
        face.translate(x, 0, z);
        atlasGeos.push(prepForMerge(face));
        face.dispose();
      }
    };

    // 400m / 300m / 200m / 100m / 50m runway stencils (northbound + southbound!)
    addAtlasGroundStencil(0, -140, 0, 7.5, 2.8, Math.PI);
    addAtlasGroundStencil(0, -40, 1, 7.5, 2.8, Math.PI);
    addAtlasGroundStencil(0, 60, 2, 7.5, 2.8, Math.PI);
    addAtlasGroundStencil(0, 160, 3, 7.5, 2.8, Math.PI);
    addAtlasGroundStencil(0, 210, 4, 7.5, 2.8, Math.PI);
    // Southbound Mega-Ramp run-up distance markers
    addAtlasGroundStencil(0, -340, 2, 7.5, 2.8, 0);
    addAtlasGroundStencil(0, -440, 3, 7.5, 2.8, 0);
    // Eastbound avenue distance markers
    addAtlasGroundStencil(120, -220, 2, 6.5, 2.5, -Math.PI / 2);
    addAtlasGroundStencil(220, -220, 3, 6.5, 2.5, -Math.PI / 2);

    // Zone roadside signs
    addAtlasRoadSign(8, 263, 5, Math.PI);
    addAtlasRoadSign(-24, 263, 6, Math.PI);
    addAtlasRoadSign(195, 170, 7, Math.PI);
    addAtlasRoadSign(245, 182, 8, Math.PI);
    addAtlasRoadSign(-180, -226, 10, Math.PI);
    addAtlasRoadSign(-255, 282, 11, Math.PI);
    addAtlasRoadSign(-24, -324, 12, 0);
    addAtlasRoadSign(9, -508, 13, 0);
    addAtlasRoadSign(318, -202, 14, -Math.PI / 2);
    addAtlasRoadSign(272, -338, 15, 0);

    // ---- 3 Live Radar Speed Gantries straddling 500m runway at z = 60, 160, 232 ----
    if (typeof document !== 'undefined') {
      this.radarCanvas = document.createElement('canvas');
      this.radarCanvas.width = 256;
      this.radarCanvas.height = 64;
      this.radarCtx = this.radarCanvas.getContext('2d');
      this.radarTex = new CanvasTexture(this.radarCanvas);
      this.radarTex.colorSpace = SRGBColorSpace;
      this.updateRadarDisplay(0, 0, 0);
    }
    const radarBoardGeos: BufferGeometry[] = [];
    for (const gz of [60, 160, 232]) {
      pushBoxGeo(steelGeos, -6.4, 2.6, gz, 0.32, 5.2, 0.32);
      pushBoxGeo(steelGeos, 6.4, 2.6, gz, 0.32, 5.2, 0.32);
      pushBoxGeo(steelGeos, 0, 5.2, gz, 13.4, 0.38, 0.36);
      const board = new PlaneGeometry(4.4, 1.1);
      board.rotateY(Math.PI); // faces approaching vehicle (-Z -> +Z)
      board.translate(0, 5.2, gz - 0.22);
      radarBoardGeos.push(prepForMerge(board));
      board.dispose();
    }
    if (radarBoardGeos.length > 0 && this.radarTex) {
      const radarMerged = mergeGeometries(radarBoardGeos, false);
      radarBoardGeos.forEach((b) => b.dispose());
      const radarMesh = new Mesh(
        radarMerged,
        new MeshBasicMaterial({ map: this.radarTex, toneMapped: false }),
      );
      g.add(radarMesh);
    }

    // ---- Zone 2 Overhead Gantry Crossbars (Presses + Pendulums) & Zone 5 Drive-Through Hangar Roofs ----
    for (const pz of [148, 162]) {
      pushBoxGeo(steelGeos, 195, 5.25, pz, 7.4, 0.42, 0.48);
    }
    for (let i = 0; i < 4; i++) {
      pushBoxGeo(steelGeos, 245, 7.55, 126 + i * 16, 13.6, 0.45, 0.45);
    }
    for (const hx of [260, 500]) {
      pushBoxGeo(steelGeos, hx, 8.45, -370, 19.6, 0.55, 54.4);
    }

    // ---- Static Box Colliders -> Merged Concrete / Hazard / Steel / Perimeter Buckets ----
    const containerSkip = new Set(this.containerBoxIndices.map((c) => c.idx));
    for (let k = 0; k < this.boxCount; k++) {
      if (this.dynamicBoxIndices.has(k) || containerSkip.has(k)) continue;
      const o = k * BOX_STRIDE;
      const B = this.boxes;
      const cx = B[o], cy = B[o + 1], cz = B[o + 2];
      const hx = B[o + 3], hy = B[o + 4], hz = B[o + 5];
      const yaw = Math.atan2(B[o + 7], B[o + 6]);
      const isPerim = hx > 100 || hz > 100;
      if (isPerim) {
        pushBoxGeo(perimGeos, cx, cy, cz, hx * 2, hy * 2, hz * 2, yaw);
      } else if (this.steelBoxIndices.has(k)) {
        pushBoxGeo(steelGeos, cx, cy, cz, hx * 2, hy * 2, hz * 2, yaw);
      } else {
        pushBoxGeo(concreteGeos, cx, cy, cz, hx * 2, hy * 2, hz * 2, yaw);
        // Add crisp hazard face strip on NCAP frontal & offset crash barriers
        if (Math.abs(cz - 260) < 2.0 && hz < 1.3) {
          pushBoxGeo(hazardGeos, cx, cy, cz - hz - 0.02, hx * 1.96, hy * 1.9, 0.04, yaw);
        }
      }
    }

    // ---- Canyon Jump Impact Basin (clean visible y = 0 asphalt with yellow hazard lip markers, zero glowing metallic plane!) ----
    pushStrip(yellowStripGeos, 0, CANYON_Z1 + 0.5, 13.0, 0.6);
    pushStrip(yellowStripGeos, 0, CANYON_Z0 - 0.5, 15.5, 0.6);
    pushStrip(yellowStripGeos, -7.8, (CANYON_Z0 + CANYON_Z1) * 0.5, 0.35, CANYON_Z1 - CANYON_Z0);
    pushStrip(yellowStripGeos, 7.8, (CANYON_Z0 + CANYON_Z1) * 0.5, 0.35, CANYON_Z1 - CANYON_Z0);

    // Merge all Ramps into concreteGeos
    for (const r of this.ramps) {
      const rg = rampGeometry(r.len, r.w, r.h);
      eul.set(0, r.yaw, 0);
      rotQ.setFromEuler(eul);
      posV.set(r.x, r.baseY ?? 0, r.z);
      m4.compose(posV, rotQ, sclV);
      concreteGeos.push(prepForMerge(rg, m4));
      rg.dispose();
    }

    // Merge all Elevated Decks, Skyways, Tabletops, Pyramids & Tunnel Roofs into concreteGeos
    for (const d of this.decks) {
      pushBoxGeo(concreteGeos, d.x, d.y - d.thick * 0.5, d.z, d.w, d.thick, d.len, d.yaw);
    }

    // Merge Perimeter Banked Speedway 4 corners & NE 360-Degree Drift Bowl (+ chevrons)
    for (const sx of [-1, 1] as const) {
      for (const sz of [-1, 1] as const) {
        const sg = speedwayCornerGeometry(sx, sz);
        m4.identity();
        concreteGeos.push(prepForMerge(sg, m4));
        sg.dispose();

        const cg = speedwayChevronGeometry(sx, sz);
        m4.identity();
        yellowStripGeos.push(prepForMerge(cg, m4));
        cg.dispose();
      }
    }
    {
      const bg = driftBowlGeometry();
      m4.identity();
      concreteGeos.push(prepForMerge(bg, m4));
      bg.dispose();

      const bc = driftBowlChevronGeometry();
      m4.identity();
      yellowStripGeos.push(prepForMerge(bc, m4));
      bc.dispose();
    }

    // Merge Bumper-Safe Concrete Staircase (Lane C: x = -280, z = -200..-96) into concreteGeos
    for (let s = 0; s < 10; s++) {
      const h = (s + 1) * 0.09;
      pushBoxGeo(concreteGeos, -280, h * 0.5, -200 + s * 3.6 + 1.8, 8.0, h, 3.6);
      pushBoxGeo(concreteGeos, -280, h * 0.5, -96 - s * 3.6 - 1.8, 8.0, h, 3.6);
    }
    pushBoxGeo(concreteGeos, -280, 0.45, -148, 8.0, 0.9, 32.0);

    // Merge Asphalt Unite-Style 270° Spiral Stunt Ramp deck + thick underside viaduct into concreteGeos
    const spiralGeo = spiralRampGeometry(SPIRAL_CX, SPIRAL_CZ, SPIRAL_R_IN, SPIRAL_R_OUT);
    concreteGeos.push(prepForMerge(spiralGeo));
    spiralGeo.dispose();

    // Directional amber chevron strips along the spiral deck + straight entry runway (zero extra draw calls!)
    const spiralChevGeo = spiralChevronGeometry(SPIRAL_CX, SPIRAL_CZ, SPIRAL_R_IN, SPIRAL_R_OUT);
    yellowStripGeos.push(prepForMerge(spiralChevGeo));
    spiralChevGeo.dispose();
    // Entry runway guide lines (x = -217, z = 110..230) & landing zone markings
    for (const dx of [-7.5, 7.5]) pushStrip(whiteStripGeos, -217 + dx, 170, 0.22, 120);
    for (let z = 125; z <= 215; z += 18) pushStrip(yellowStripGeos, -217, z, 2.8, 0.55);
    for (const dz of [-8.8, 8.8]) pushStrip(yellowStripGeos, -165, 192 + dz, 42, 0.25);

    // Visual Landmarks & Ground Markings for the filled open zones (merged into existing strip draw calls)
    // 1. East-Central Drift & Gymkhana Pad figure-8 painted circles (x = 215 & 295, z = 0)
    for (const cx of [215, 295]) {
      const drOuter = new RingGeometry(23.5, 24.1, 48);
      drOuter.rotateX(-Math.PI / 2);
      drOuter.translate(cx, 0.014, 0);
      whiteStripGeos.push(prepForMerge(drOuter));
      drOuter.dispose();
      const drInner = new RingGeometry(10.5, 11.0, 36);
      drInner.rotateX(-Math.PI / 2);
      drInner.translate(cx, 0.014, 0);
      yellowStripGeos.push(prepForMerge(drInner));
      drInner.dispose();
    }
    // 2. Central runway distance markers (every 50 m along z = -150..+200)
    for (let z = -150; z <= 200; z += 50) {
      pushStrip(whiteStripGeos, -7.2, z, 2.2, 0.35);
      pushStrip(whiteStripGeos, 7.2, z, 2.2, 0.35);
    }
    // 3. North Crash Yard & Southwest Chicane lane edge markers
    for (const dx of [-8.5, 8.5]) pushStrip(whiteStripGeos, dx, 375, 0.20, 105);
    for (const dx of [-18, 18]) pushStrip(whiteStripGeos, -276 + dx, -390, 0.20, 170);

    // 4. Zones 8-10 Full-Map Track, Viaduct, Touge, Skidpad, Tunnel & Speedway Markings
    const pushSeg = (bucket: BufferGeometry[], x0: number, z0: number, x1: number, z1: number, width: number, y = 0.014) => {
      const dx = x1 - x0;
      const dz = z1 - z0;
      const len = Math.sqrt(dx * dx + dz * dz);
      if (len < 0.05) return;
      pushStrip(bucket, (x0 + x1) * 0.5, (z0 + z1) * 0.5, width, len, Math.atan2(dx, dz), y);
    };
    const pushRing = (bucket: BufferGeometry[], cx: number, cz: number, r: number, segs: number, width: number, y = 0.015) => {
      for (let i = 0; i < segs; i++) {
        const a0 = (Math.PI * 2 * i) / segs;
        const a1 = (Math.PI * 2 * (i + 1)) / segs;
        pushSeg(bucket, cx + Math.cos(a0) * r, cz + Math.sin(a0) * r, cx + Math.cos(a1) * r, cz + Math.sin(a1) * r, width, y);
      }
    };

    // #29 Banked Perimeter Speedway straightaways (±852 inner white, ±880 outer white, ±866 center yellow dashes)
    for (const sgn of [-1, 1] as const) {
      pushStrip(whiteStripGeos, 0, sgn * 852, 1504, 0.26);
      pushStrip(whiteStripGeos, 0, sgn * 880, 1504, 0.26);
      pushStrip(whiteStripGeos, sgn * 852, 0, 0.26, 1504);
      pushStrip(whiteStripGeos, sgn * 880, 0, 0.26, 1504);
      for (let d = -740; d <= 740; d += 24) {
        pushStrip(yellowStripGeos, d, sgn * 866, 9.0, 0.22);
        pushStrip(yellowStripGeos, sgn * 866, d, 0.22, 9.0);
      }
    }

    // #30 Northwest Touge Hairpin & Drift Circuit markings
    const tougePts: [number, number][] = [
      [-745, 490], [-565, 558], [-745, 642], [-565, 700], [-665, 780],
    ];
    for (let i = 0; i < tougePts.length - 1; i++) {
      const [x0, z0] = tougePts[i];
      const [x1, z1] = tougePts[i + 1];
      const dx = x1 - x0, dz = z1 - z0;
      const inv = 1 / (Math.hypot(dx, dz) || 1);
      const nx = -dz * inv, nz = dx * inv;
      pushSeg(whiteStripGeos, x0 + nx * 7.8, z0 + nz * 7.8, x1 + nx * 7.8, z1 + nz * 7.8, 0.22);
      pushSeg(whiteStripGeos, x0 - nx * 7.8, z0 - nz * 7.8, x1 - nx * 7.8, z1 - nz * 7.8, 0.22);
      pushSeg(yellowStripGeos, x0, z0, x1, z1, 0.18);
    }

    // #31 North Skyway Viaduct & East-West Underpass markings
    for (const dz of [-7.5, 7.5]) pushStrip(whiteStripGeos, -230, 595 + dz, 410, 0.22);
    for (let x = -420; x <= -40; x += 20) pushStrip(yellowStripGeos, x, 595, 8.5, 0.18);
    for (const dx of [-7.0, 7.0]) pushStrip(whiteStripGeos, -230 + dx, 595, 0.18, 116, 0, 6.42);
    for (let z = 542; z <= 648; z += 14) pushStrip(yellowStripGeos, -230, z, 0.18, 6.5, 0, 6.42);

    // #32 Far North Compression Funnel, Sawtooth & Overhang lane guides
    for (const lx of [-52, 0, 52]) {
      for (const dx of [-6.4, 6.4]) pushStrip(whiteStripGeos, lx + dx, 635, 0.20, 240);
      for (let z = 525; z <= 745; z += 18) pushStrip(yellowStripGeos, lx, z, 0.18, 7.5);
    }

    // #33 North Table-Top Triple Jump line guides & elevated deck markings
    for (const lx of [195, 295]) {
      for (const dx of [-8.2, 8.2]) {
        pushStrip(whiteStripGeos, lx + dx, 562, 0.20, 56, 0, 4.62);
        pushStrip(whiteStripGeos, lx + dx, 701, 0.20, 66, 0, 6.42);
      }
      pushStrip(yellowStripGeos, lx, 562, 0.20, 48, 0, 4.62);
      pushStrip(yellowStripGeos, lx, 701, 0.20, 58, 0, 6.42);
    }

    // #34 NE 360-Degree Banked Drift Bowl West approach & floor reference rings
    for (const dz of [-8.0, 8.0]) pushStrip(whiteStripGeos, 575, 560 + dz, 85, 0.22);
    for (let x = 538; x <= 608; x += 14) pushStrip(yellowStripGeos, x, 560, 6.5, 0.20);
    pushRing(whiteStripGeos, BOWL_CX, BOWL_CZ, 46, 28, 0.24, 0.016);
    pushRing(yellowStripGeos, BOWL_CX, BOWL_CZ, 22, 20, 0.20, 0.016);

    // #35 NE Multi-Level Stunt Deck (Level 1 + Level 2 + under-deck drive lanes)
    for (const dx of [-21.5, 21.5]) pushStrip(whiteStripGeos, 445 + dx, 300, 0.20, 72, 0, 4.62);
    pushStrip(yellowStripGeos, 458, 316, 0.22, 32, 0, 9.02);
    for (const dx of [-6.0, 6.0]) pushStrip(whiteStripGeos, 445 + dx, 300, 0.18, 74);

    // #36 East Triple-Surface Drift Skidpad (Wet + Ice concentric drift circles)
    pushRing(whiteStripGeos, 632, 0, 38, 24, 0.22, 0.016);
    pushRing(yellowStripGeos, 750, 0, 38, 24, 0.22, 0.016);
    for (const x of [580, 685, 695, 805]) pushStrip(whiteStripGeos, x, 0, 0.20, 260, 0, 0.016);

    // #37 East Twin Tunnels & Cross-Overpass markings
    for (const tx of [640, 740]) {
      for (let z = -388; z <= -252; z += 16) pushStrip(yellowStripGeos, tx, z, 0.18, 7.0);
    }
    for (let x = 635; x <= 745; x += 16) pushStrip(yellowStripGeos, x, -320, 7.5, 0.20, 0, 6.52);

    // #38 Southeast Technical Drift Circuit (around twin warehouses & mid splitter)
    const sePts: [number, number][] = [
      [590, -545], [740, -545], [740, -775], [590, -775], [590, -545],
    ];
    for (let i = 0; i < sePts.length - 1; i++) {
      const [x0, z0] = sePts[i];
      const [x1, z1] = sePts[i + 1];
      pushSeg(yellowStripGeos, x0, z0, x1, z1, 0.20);
      const dx = x1 - x0, dz = z1 - z0;
      const inv = 1 / (Math.hypot(dx, dz) || 1);
      const nx = -dz * inv, nz = dx * inv;
      pushSeg(whiteStripGeos, x0 + nx * 7.5, z0 + nz * 7.5, x1 + nx * 7.5, z1 + nz * 7.5, 0.20);
      pushSeg(whiteStripGeos, x0 - nx * 7.5, z0 - nz * 7.5, x1 - nx * 7.5, z1 - nz * 7.5, 0.20);
    }

    // #39 Southeast Sky-Bridge Mega-Jump markings
    for (const jx of [240, 360]) {
      for (const dx of [-8.8, 8.8]) pushStrip(whiteStripGeos, jx + dx, -665, 0.20, 60, 0, 5.82);
      pushStrip(yellowStripGeos, jx, -665, 0.20, 54, 0, 5.82);
    }

    // #40-#41 Far West Hills, Twister, Pyramids & Chicane lane corridors
    for (const lx of [-530, -610, -690, -770]) {
      for (const dx of [-8.2, 8.2]) pushStrip(whiteStripGeos, lx + dx, -60, 0.18, 680);
    }

    // #42 Southwest Mixed-Surface Rallycross loop & tabletop deck lines
    const rxPts: [number, number][] = [
      [-780, -535], [-780, -780], [-560, -780], [-560, -535], [-780, -535],
    ];
    for (let i = 0; i < rxPts.length - 1; i++) {
      pushSeg(yellowStripGeos, rxPts[i][0], rxPts[i][1], rxPts[i + 1][0], rxPts[i + 1][1], 0.20, 0.016);
    }
    for (const dx of [-7.4, 7.4]) pushStrip(whiteStripGeos, -780 + dx, -656, 0.18, 38, 0, 2.82);

    // #43 South Overpass Bridge Jump & lanes
    for (const jx of [-335, -255]) {
      for (const dx of [-5.8, 5.8]) pushStrip(whiteStripGeos, jx + dx, -645, 0.18, 210);
    }
    for (let x = -365; x <= -225; x += 18) pushStrip(yellowStripGeos, x, -655, 8.5, 0.20, 0, 5.62);

    // #44 Central Split-Mu ABS/ESC braking seam + West Wall-Tap Figure-8 rings
    pushStrip(yellowStripGeos, 150, -55, 0.20, 240, 0, 0.016);
    for (let bz = -165; bz <= 55; bz += 30) pushStrip(whiteStripGeos, 150, bz, 36, 0.20, 0, 0.016);
    pushRing(whiteStripGeos, -130, -100, 34, 24, 0.22, 0.015);
    pushRing(whiteStripGeos, -130, -20, 34, 24, 0.22, 0.015);

    // Merge Suspension Bumps into metal & painted buckets
    for (const b of this.bumps) {
      const bg = b.kind === 'sine'
        ? sineBumpGeometry(b.x1 - b.x0, b.z1 - b.z0, b.h)
        : stepPlatformGeometry(b.x1 - b.x0, b.z1 - b.z0, b.h, b.rampLen ?? 4.0);
      bg.translate((b.x0 + b.x1) * 0.5, 0, b.z0);
      (b.metal ? bumpMetalGeos : bumpPaintGeos).push(prepForMerge(bg));
      bg.dispose();
    }

    // Merge Roundabout Raised Central Island Curb (380, -220, R = 22m)
    const islandGeo = new CylinderGeometry(22.0, 22.2, 0.34, 48);
    islandGeo.translate(380, 0.17, -220);
    concreteGeos.push(prepForMerge(islandGeo));
    islandGeo.dispose();
    const monGeo = new CylinderGeometry(2.1, 2.5, 7.5, 20);
    monGeo.translate(380, 3.75, -220);
    steelGeos.push(prepForMerge(monGeo));
    monGeo.dispose();

    // ---- Surface Friction Patches (1 merged draw call with vertex colors) ----
    const patchGeos: BufferGeometry[] = [];
    const tmpCol = new Color();
    for (const p of this.patches) {
      const pg = prepForMerge(new PlaneGeometry(p.x1 - p.x0, p.z1 - p.z0));
      pg.rotateX(-Math.PI / 2);
      pg.translate((p.x0 + p.x1) * 0.5, 0.008, (p.z0 + p.z1) * 0.5);
      tmpCol.setHex(p.color);
      const vc = pg.getAttribute('position').count;
      const cols = new Float32Array(vc * 3);
      for (let i = 0; i < vc; i++) {
        cols[i * 3] = tmpCol.r; cols[i * 3 + 1] = tmpCol.g; cols[i * 3 + 2] = tmpCol.b;
      }
      pg.setAttribute('color', new Float32BufferAttribute(cols, 3));
      patchGeos.push(pg);
    }
    if (patchGeos.length > 0) {
      const pm = new Mesh(
        mergeGeometries(patchGeos, false),
        new MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.02, envMapIntensity: 0.08 }),
      );
      patchGeos.forEach((x) => x.dispose());
      pm.receiveShadow = true;
      g.add(pm);
    }

    // ---- Finalize Static Merged Meshes ----
    const concretePack = getConcreteTextures(lowSpec);
    const concreteMat = new MeshStandardMaterial({
      map: concretePack.map,
      normalMap: concretePack.normalMap,
      normalScale: new Vector2(0.55, 0.55),
      roughnessMap: concretePack.roughnessMap,
      roughness: 0.92,
      metalness: 0.03,
      envMapIntensity: 0.16,
      side: DoubleSide,
    });
    const perimMat = new MeshStandardMaterial({
      color: 0xb4bac2,
      map: concretePack.map,
      roughness: 0.95,
      metalness: 0,
      envMapIntensity: 0.08,
    });
    const hazardMat = new MeshStandardMaterial({
      map: concretePack.hazardMap,
      normalMap: concretePack.normalMap,
      roughnessMap: concretePack.hazardRoughnessMap,
      roughness: 0.72,
      metalness: 0.18,
    });
    const steelMat = new MeshStandardMaterial({ color: 0x475569, metalness: 0.78, roughness: 0.36 });
    const whiteMarkMat = new MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.94, metalness: 0, envMapIntensity: 0.05 });
    const yellowMarkMat = new MeshStandardMaterial({ color: 0xd9a528, roughness: 0.94, metalness: 0, envMapIntensity: 0.05 });
    const bumpPaintMat = new MeshStandardMaterial({ color: 0xd97706, roughness: 0.72, metalness: 0.1, side: DoubleSide });
    const bumpMetalMat = new MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.34, metalness: 0.8, side: DoubleSide });
    const atlasMat = new MeshStandardMaterial({ map: atlasTex, transparent: true, alphaTest: 0.08, roughness: 0.85, metalness: 0.05 });

    const emitMerged = (bucket: BufferGeometry[], mat: MeshStandardMaterial, castShadow: boolean, receiveShadow = true) => {
      if (bucket.length === 0) return;
      const merged = mergeGeometries(bucket, false);
      for (let i = 0; i < bucket.length; i++) bucket[i].dispose();
      merged.computeBoundingSphere();
      const mesh = new Mesh(merged, mat);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = receiveShadow;
      mesh.frustumCulled = true;
      g.add(mesh);
    };

    emitMerged(whiteStripGeos, whiteMarkMat, false, true);
    emitMerged(yellowStripGeos, yellowMarkMat, false, true);
    emitMerged(atlasGeos, atlasMat, false, false);
    // Keep receiveShadow on concrete/bumps so the vehicle casts crisp shadows onto ramps & barriers,
    // while disabling castShadow on map-wide static geometry so the directional shadow pass stays ultra-fast!
    emitMerged(concreteGeos, concreteMat, false, true);
    emitMerged(hazardGeos, hazardMat, false, true);
    emitMerged(steelGeos, steelMat, false, true);
    emitMerged(perimGeos, perimMat, false, true);
    emitMerged(bumpMetalGeos, bumpMetalMat, false, true);
    emitMerged(bumpPaintGeos, bumpPaintMat, false, true);

    // ---- GPU Instanced Static Props (Arrows, Poles, Bollards, Tyres, Lamp Posts, Containers) ----
    // 1. Directional Arrows
    const arrowCoords: [number, number, number][] = [
      [0, -180, 0], [0, -80, 0], [0, 20, 0], [0, 120, 0], [0, 200, 0],
      [0, -300, Math.PI], [0, -390, Math.PI], [0, -475, Math.PI],
      [-180, -225, 0], [-230, -225, 0], [-280, -212, 0], [-330, -225, 0], [-380, -225, 0], [-430, -225, 0],
      [195, 125, 0], [245, 105, 0],
      [200, -220, Math.PI / 2], [290, -220, Math.PI / 2],
    ];
    const arrowInst = new InstancedMesh(arrowGeometry(), whiteMarkMat, arrowCoords.length);
    for (let i = 0; i < arrowCoords.length; i++) {
      const [ax, az, ayaw] = arrowCoords[i];
      this.tmpPos.set(ax, 0.016, az);
      this.tmpEuler.set(0, ayaw, 0);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(1.25, 1, 1.25);
      this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      arrowInst.setMatrixAt(i, this.tmpMat);
    }
    arrowInst.frustumCulled = true;
    arrowInst.computeBoundingSphere();
    g.add(arrowInst);

    // 2. Cylinders -> Instanced Poles, Bollards, Tyres, Lamp Posts
    const poleMats: Matrix4[] = [];
    const bollardMats: Matrix4[] = [];
    const tyreMats: Matrix4[] = [];
    const lampPosts: Matrix4[] = [];
    const lampArms: Matrix4[] = [];

    for (let k = 0; k < this.cylCount; k++) {
      const o = k * CYL_STRIDE;
      const cx = this.cyls[o], cz = this.cyls[o + 1], r = this.cyls[o + 2];
      const h = this.cyls[o + 4] - this.cyls[o + 3];
      if (r > 1.5) continue; // Roundabout island & monument already merged
      if (r > 0.3) {
        for (let lvl = 0; lvl < 5; lvl++) {
          tyreMats.push(new Matrix4().makeTranslation(cx, 0.11 + lvl * 0.21, cz));
        }
      } else if (this.lampPostIndices.has(k)) {
        lampPosts.push(new Matrix4().makeTranslation(cx, h * 0.5, cz));
        lampArms.push(new Matrix4().makeTranslation(cx - 0.65, h - 0.1, cz));
      } else if (r > 0.12) {
        const m = new Matrix4().compose(new Vector3(cx, h * 0.5, cz), new Quaternion(), new Vector3(r * 2, h, r * 2));
        poleMats.push(m);
      } else {
        const m = new Matrix4().compose(new Vector3(cx, h * 0.5, cz), new Quaternion(), new Vector3(r * 2, h, r * 2));
        bollardMats.push(m);
      }
    }

    const unitCyl = new CylinderGeometry(0.5, 0.5, 1.0, 16);
    if (poleMats.length > 0) {
      const pInst = new InstancedMesh(unitCyl, getCachedLambertMaterial({ color: 0x94a3b8 }), poleMats.length);
      poleMats.forEach((m, i) => pInst.setMatrixAt(i, m));
      pInst.castShadow = !lowSpec;
      pInst.receiveShadow = true;
      pInst.frustumCulled = true;
      pInst.computeBoundingSphere();
      g.add(pInst);
    }
    if (bollardMats.length > 0) {
      const bInst = new InstancedMesh(unitCyl.clone(), getCachedLambertMaterial({ color: 0xf59e0b }), bollardMats.length);
      bollardMats.forEach((m, i) => bInst.setMatrixAt(i, m));
      bInst.castShadow = false;
      bInst.receiveShadow = true;
      bInst.frustumCulled = true;
      bInst.computeBoundingSphere();
      g.add(bInst);
    }
    if (tyreMats.length > 0) {
      const tyreGeo = new TorusGeometry(0.32, 0.11, 8, 16);
      tyreGeo.rotateX(Math.PI / 2);
      const tInst = new InstancedMesh(tyreGeo, getCachedLambertMaterial({ color: 0x18181b }), tyreMats.length);
      tyreMats.forEach((m, i) => tInst.setMatrixAt(i, m));
      tInst.castShadow = false;
      tInst.receiveShadow = true;
      tInst.frustumCulled = true;
      tInst.computeBoundingSphere();
      g.add(tInst);
    }
    if (lampPosts.length > 0) {
      const postInst = new InstancedMesh(new CylinderGeometry(0.11, 0.14, 6.4, 10), getCachedLambertMaterial({ color: 0x64748b }), lampPosts.length);
      lampPosts.forEach((m, i) => postInst.setMatrixAt(i, m));
      postInst.castShadow = false;
      postInst.receiveShadow = true;
      postInst.frustumCulled = true;
      postInst.computeBoundingSphere();
      g.add(postInst);

      this.lampHeadMat = new MeshLambertMaterial({ color: 0x334155, emissive: 0xffd180, emissiveIntensity: 0.06 });
      const armInst = new InstancedMesh(new BoxGeometry(1.4, 0.14, 0.26), this.lampHeadMat, lampArms.length);
      lampArms.forEach((m, i) => armInst.setMatrixAt(i, m));
      armInst.castShadow = false;
      armInst.receiveShadow = false;
      armInst.frustumCulled = true;
      armInst.computeBoundingSphere();
      g.add(armInst);
    }

    // 3. 28 Stacked Shipping Containers (1 single InstancedMesh with lightweight MeshLambertMaterial & per-instance colors!)
    if (this.containerBoxIndices.length > 0) {
      const contGeo = new BoxGeometry(2.5, 2.6, 12.2);
      const contMat = getCachedLambertMaterial({ color: 0xffffff });
      const contInst = new InstancedMesh(contGeo, contMat, this.containerBoxIndices.length);
      const colObj = new Color();
      this.tmpScale.set(1, 1, 1);
      for (let i = 0; i < this.containerBoxIndices.length; i++) {
        const { idx, color } = this.containerBoxIndices[i];
        const o = idx * BOX_STRIDE;
        this.tmpPos.set(this.boxes[o], this.boxes[o + 1], this.boxes[o + 2]);
        this.tmpEuler.set(0, Math.atan2(this.boxes[o + 7], this.boxes[o + 6]), 0);
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        contInst.setMatrixAt(i, this.tmpMat);
        colObj.setHex(color);
        contInst.setColorAt(i, colObj);
      }
      contInst.castShadow = false;
      contInst.receiveShadow = true;
      contInst.frustumCulled = true;
      contInst.computeBoundingSphere();
      if (contInst.instanceColor) contInst.instanceColor.needsUpdate = true;
      g.add(contInst);
    }

    // ---- Dynamic Batched InstancedMeshes (Machinery + Jersey + Guardrails + Cones + Barrels + Blocks) ----
    // 1. Dynamic Hazard Heads (2 press heads + 4 pendulum hammer heads = 6 instances)
    this.dynHazardMachineryMesh = new InstancedMesh(new BoxGeometry(1, 1, 1), hazardMat, this.pressBoxIds.length + this.pendulums.length);
    this.dynHazardMachineryMesh.frustumCulled = false;
    this.dynHazardMachineryMesh.castShadow = true;
    this.dynHazardMachineryMesh.receiveShadow = true;
    g.add(this.dynHazardMachineryMesh);

    // 2. Dynamic Steel Pistons, Swing Arms & Crusher Rollers (4 + 4 + 3 = 11 instances)
    const brightSteelMat = getCachedStandardMaterial({ color: 0xcbd5e1, metalness: 0.9, roughness: 0.24 });
    this.dynSteelMachineryMesh = new InstancedMesh(new CylinderGeometry(0.5, 0.5, 1.0, 18), brightSteelMat, this.pressBoxIds.length * 2 + this.pendulums.length + this.rollerCount);
    this.dynSteelMachineryMesh.frustumCulled = false;
    this.dynSteelMachineryMesh.castShadow = true;
    this.dynSteelMachineryMesh.receiveShadow = true;
    g.add(this.dynSteelMachineryMesh);
    this.syncMachineryVisuals();

    // 3. Dynamic Jersey Barriers & W-Beam Highway Guardrails
    this.dynJerseyMap = [];
    this.dynGuardrailMap = [];
    for (let i = 0; i < this.dynBarriers.length; i++) {
      if (this.dynBarriers[i].guardrail) this.dynGuardrailMap.push(i);
      else this.dynJerseyMap.push(i);
    }
    if (this.dynJerseyMap.length > 0) {
      this.dynJerseyMesh = new InstancedMesh(jerseyGeometry(2.7), concreteMat, this.dynJerseyMap.length);
      this.dynJerseyMesh.frustumCulled = false;
      this.dynJerseyMesh.castShadow = !lowSpec;
      this.dynJerseyMesh.receiveShadow = true;
      g.add(this.dynJerseyMesh);
    }
    if (this.dynGuardrailMap.length > 0) {
      const grGeo = guardrailGeometry(12.4);
      const grMat = getCachedLambertMaterial({ color: 0x94a3b8 });
      this.dynGuardrailMesh = new InstancedMesh(grGeo, grMat, this.dynGuardrailMap.length);
      this.dynGuardrailMesh.frustumCulled = false;
      this.dynGuardrailMesh.castShadow = false;
      this.dynGuardrailMesh.receiveShadow = true;
      g.add(this.dynGuardrailMesh);
    }

    // 4. Dynamic Construction Cones
    if (this.dynCones.length > 0) {
      const coneTex = new CanvasTexture(makeConeStripeCanvas());
      coneTex.colorSpace = SRGBColorSpace;
      this.dynConeMesh = new InstancedMesh(
        new ConeGeometry(0.22, 0.68, 12),
        getCachedLambertMaterial({ map: coneTex }),
        this.dynCones.length,
      );
      this.dynConeMesh.frustumCulled = false;
      this.dynConeMesh.castShadow = false;
      this.dynConeMesh.receiveShadow = true;
      g.add(this.dynConeMesh);
    }

    // 5. Dynamic Movable Crash Barrels (1 InstancedMesh draw call)
    if (this.dynBarrels.length > 0) {
      const barrelTex = new CanvasTexture(makeBarrelStripeCanvas());
      barrelTex.colorSpace = SRGBColorSpace;
      this.dynBarrelMesh = new InstancedMesh(
        new CylinderGeometry(0.30, 0.30, 0.92, 14),
        getCachedLambertMaterial({ map: barrelTex }),
        this.dynBarrels.length,
      );
      this.dynBarrelMesh.frustumCulled = false;
      this.dynBarrelMesh.castShadow = !lowSpec;
      this.dynBarrelMesh.receiveShadow = true;
      g.add(this.dynBarrelMesh);
    }

    // 6. Dynamic Knockable Crash-Test Checkerboard Blocks (1 InstancedMesh draw call)
    if (this.dynBlocks.length > 0) {
      const blockTex = new CanvasTexture(makeCrashBlockCanvas());
      blockTex.colorSpace = SRGBColorSpace;
      this.dynBlockMesh = new InstancedMesh(
        new BoxGeometry(0.76, 0.76, 0.76),
        getCachedLambertMaterial({ map: blockTex }),
        this.dynBlocks.length,
      );
      this.dynBlockMesh.frustumCulled = false;
      this.dynBlockMesh.castShadow = !lowSpec;
      this.dynBlockMesh.receiveShadow = true;
      g.add(this.dynBlockMesh);
    }
    this.syncDynamicVisuals(true, true, true, true);

    // ---- Underground Pure-White Studio Showroom (y = -90) ----
    const studioWallMat = new MeshBasicMaterial({ color: 0xf8fafc, side: BackSide, toneMapped: false });
    const studioEnclosure = new Mesh(new BoxGeometry(80, 30, 80), studioWallMat);
    studioEnclosure.position.set(0, STUDIO_SHOWROOM_Y + 15 - 0.05, 0);
    g.add(studioEnclosure);

    const studioFloorMat = new MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xf1f5f9,
      emissiveIntensity: 0.78,
      roughness: 0.34,
      metalness: 0.0,
      envMapIntensity: 0.4,
    });
    const studioFloor = new Mesh(new PlaneGeometry(78, 78), studioFloorMat);
    studioFloor.rotation.x = -Math.PI / 2;
    studioFloor.position.set(0, STUDIO_SHOWROOM_Y, 0);
    studioFloor.receiveShadow = true;
    g.add(studioFloor);

    g.traverse((o) => { o.matrixAutoUpdate = false; o.updateMatrix(); });
    return g;
  }


  dispose(): void {
    this.radarTex?.dispose();
    this.group.traverse((o) => {
      const m = o as Mesh;
      if (m.geometry) m.geometry.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) {
        const sm = mat as MeshStandardMaterial;
        if (!isSharedProceduralTexture(sm.map)) sm.map?.dispose();
        if (!isSharedProceduralTexture(sm.normalMap)) sm.normalMap?.dispose();
        if (!isSharedProceduralTexture(sm.roughnessMap)) sm.roughnessMap?.dispose();
        sm.dispose();
      }
    });
    this.group.clear();
  }
}


// ================================================================ Geometry & Texture Helpers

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

function makeLabelAtlasCanvas(items: { text: string; color: string; bg: string }[]): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 1024;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 1024, 1024);
  // 4 × 4 grid of 256 × 256 cells
  for (let i = 0; i < Math.min(16, items.length); i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    const x0 = col * 256;
    const y0 = row * 256;
    const it = items[i];
    if (it.bg !== 'transparent') {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(x0 + 4, y0 + 52, 248, 152);
      ctx.fillStyle = it.bg;
      ctx.fillRect(x0 + 4, y0 + 52, 248, 22);
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.lineWidth = 3;
      ctx.strokeRect(x0 + 6, y0 + 54, 244, 148);
    }
    ctx.fillStyle = it.color;
    ctx.font = it.bg === 'transparent' ? '900 72px system-ui, sans-serif' : '800 30px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(it.text, x0 + 128, y0 + (it.bg === 'transparent' ? 128 : 138));
  }
  return c;
}

function makeAtlasQuad(w: number, h: number, cellIdx: number): BufferGeometry {
  const g = new PlaneGeometry(w, h);
  const col = cellIdx % 4;
  const row = Math.floor(cellIdx / 4);
  const u0 = col * 0.25 + 0.005;
  const u1 = (col + 1) * 0.25 - 0.005;
  // Canvas row 0 is at top (V = 1 -> 0.75 in Three.js UV space)
  const vTop = 1 - (row * 0.25 + 0.21);
  const vBot = 1 - (row * 0.25 + 0.79 * 0.25 + 0.58 * 0.25);
  const uv = g.getAttribute('uv');
  const yTop = 1 - row * 0.25 - 0.05;
  const yBot = 1 - (row + 1) * 0.25 + 0.05;
  void vTop; void vBot;
  // PlaneGeometry default UVs: (0,1), (1,1), (0,0), (1,0)
  uv.setXY(0, u0, yTop);
  uv.setXY(1, u1, yTop);
  uv.setXY(2, u0, yBot);
  uv.setXY(3, u1, yBot);
  return g;
}

function spiralRampGeometry(cx: number, cz: number, rIn: number, rOut: number): BufferGeometry {
  const aSegs = 64;
  const rSegs = 8;
  const thick = 0.68;
  const v: number[] = [];
  const tmp = new Float64Array(3);
  const pt = (c: number, s: number, rad: number, ang: number, yOff: number): [number, number, number] => {
    evalSpiralDeckInto(ang, rad, tmp);
    return [cx + c * rad, Math.max(0, tmp[0] + yOff), cz + s * rad];
  };
  for (let i = 0; i < aSegs; i++) {
    const a0 = (SPIRAL_SPAN * i) / aSegs;
    const a1 = (SPIRAL_SPAN * (i + 1)) / aSegs;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    for (let j = 0; j < rSegs; j++) {
      const u0 = j / rSegs, u1 = (j + 1) / rSegs;
      const rad0 = rIn + (rOut - rIn) * u0;
      const rad1 = rIn + (rOut - rIn) * u1;

      // Top driving deck
      const t00 = pt(c0, s0, rad0, a0, 0.01);
      const t10 = pt(c1, s1, rad0, a1, 0.01);
      const t11 = pt(c1, s1, rad1, a1, 0.01);
      const t01 = pt(c0, s0, rad1, a0, 0.01);
      v.push(
        t00[0], t00[1], t00[2], t01[0], t01[1], t01[2], t11[0], t11[1], t11[2],
        t00[0], t00[1], t00[2], t11[0], t11[1], t11[2], t10[0], t10[1], t10[2],
      );

      // Underside soffit (visible when driving under the spiral viaduct)
      const b00 = pt(c0, s0, rad0, a0, -thick);
      const b10 = pt(c1, s1, rad0, a1, -thick);
      const b11 = pt(c1, s1, rad1, a1, -thick);
      const b01 = pt(c0, s0, rad1, a0, -thick);
      v.push(
        b00[0], b00[1], b00[2], b11[0], b11[1], b11[2], b01[0], b01[1], b01[2],
        b00[0], b00[1], b00[2], b10[0], b10[1], b10[2], b11[0], b11[1], b11[2],
      );
    }
    // Outer vertical edge skirt & inner curb skirt
    const oT0 = pt(c0, s0, rOut, a0, 0.01), oT1 = pt(c1, s1, rOut, a1, 0.01);
    const oB0 = pt(c0, s0, rOut, a0, -thick), oB1 = pt(c1, s1, rOut, a1, -thick);
    v.push(
      oT0[0], oT0[1], oT0[2], oB0[0], oB0[1], oB0[2], oB1[0], oB1[1], oB1[2],
      oT0[0], oT0[1], oT0[2], oB1[0], oB1[1], oB1[2], oT1[0], oT1[1], oT1[2],
    );
    const iT0 = pt(c0, s0, rIn, a0, 0.01), iT1 = pt(c1, s1, rIn, a1, 0.01);
    const iB0 = pt(c0, s0, rIn, a0, -thick), iB1 = pt(c1, s1, rIn, a1, -thick);
    v.push(
      iT0[0], iT0[1], iT0[2], iB1[0], iB1[1], iB1[2], iB0[0], iB0[1], iB0[2],
      iT0[0], iT0[1], iT0[2], iT1[0], iT1[1], iT1[2], iB1[0], iB1[1], iB1[2],
    );
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

/** Directional chevron strips hugging the 270° spiral deck for high-speed visual readability. */
function spiralChevronGeometry(cx: number, cz: number, rIn: number, rOut: number): BufferGeometry {
  const v: number[] = [];
  const tmp = new Float64Array(3);
  const rMid = (rIn + rOut) * 0.5;
  const rSpan = (rOut - rIn) * 0.30;
  const chevCount = 15;
  const dA = 0.055; // angular half-length of chevron
  const tipA = 0.045;
  const pt = (ang: number, rad: number): [number, number, number] => {
    evalSpiralDeckInto(ang, rad, tmp);
    return [cx + Math.cos(ang) * rad, tmp[0] + 0.035, cz + Math.sin(ang) * rad];
  };
  for (let i = 1; i <= chevCount; i++) {
    const a = (SPIRAL_SPAN * i) / (chevCount + 0.6);
    const tipF = pt(a + tipA, rMid);
    const tipB = pt(a, rMid);
    const inF = pt(a - dA + tipA, rMid - rSpan);
    const inB = pt(a - dA, rMid - rSpan);
    const outF = pt(a - dA + tipA, rMid + rSpan);
    const outB = pt(a - dA, rMid + rSpan);
    // Inner chevron wing
    v.push(
      inB[0], inB[1], inB[2], tipB[0], tipB[1], tipB[2], tipF[0], tipF[1], tipF[2],
      inB[0], inB[1], inB[2], tipF[0], tipF[1], tipF[2], inF[0], inF[1], inF[2],
    );
    // Outer chevron wing
    v.push(
      tipB[0], tipB[1], tipB[2], outB[0], outB[1], outB[2], outF[0], outF[1], outF[2],
      tipB[0], tipB[1], tipB[2], outF[0], outF[1], outF[2], tipF[0], tipF[1], tipF[2],
    );
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function guardrailGeometry(len: number): BufferGeometry {
  const g1 = prepForMerge(new BoxGeometry(len, 0.34, 0.14));
  g1.translate(0, 0.18, 0);
  const posts: BufferGeometry[] = [g1];
  for (const px of [-len * 0.42, 0, len * 0.42]) {
    const p = prepForMerge(new BoxGeometry(0.14, 0.92, 0.18));
    p.translate(px, -0.02, 0);
    posts.push(p);
  }
  const merged = mergeGeometries(posts, false);
  posts.forEach((p) => p.dispose());
  return merged;
}

function makeNoiseCanvas(size: number, rgb: [number, number, number], amp: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  let seed = 1337;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < size * size; i++) {
    const n = (rnd() - 0.5) * amp + (rnd() < 0.02 ? amp * 0.8 : 0);
    img.data[i * 4] = rgb[0] + n;
    img.data[i * 4 + 1] = rgb[1] + n;
    img.data[i * 4 + 2] = rgb[2] + n;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function makeConeStripeCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#f97316';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 20, 64, 10);
  ctx.fillRect(0, 38, 64, 8);
  return c;
}

function makeBarrelStripeCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 14, 64, 10);
  ctx.fillRect(0, 40, 64, 10);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, 64, 5);
  ctx.fillRect(0, 59, 64, 5);
  return c;
}

function makeCrashBlockCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#111827';
  ctx.fillRect(0, 0, 32, 32);
  ctx.fillRect(32, 32, 32, 32);
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, 60, 60);
  return c;
}

function arrowGeometry(): BufferGeometry {
  const v = [
    -0.22, 0, -1.2, 0.22, 0, -1.2, 0.22, 0, 0.3,
    -0.22, 0, -1.2, 0.22, 0, 0.3, -0.22, 0, 0.3,
    -0.65, 0, 0.3, 0.65, 0, 0.3, 0, 0, 1.35,
  ];
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function jerseyGeometry(length: number): BufferGeometry {
  const s = new Shape();
  s.moveTo(-0.3, 0); s.lineTo(0.3, 0); s.lineTo(0.24, 0.08); s.lineTo(0.1, 0.3); s.lineTo(0.08, 0.84);
  s.lineTo(-0.08, 0.84); s.lineTo(-0.1, 0.3); s.lineTo(-0.24, 0.08); s.lineTo(-0.3, 0);
  const g = new ExtrudeGeometry(s, { depth: length, bevelEnabled: false });
  g.translate(0, -0.42, -length / 2);
  return g;
}

function rampGeometry(len: number, w: number, h: number): BufferGeometry {
  const hw = w / 2;
  const v = [
    -hw, 0, 0, hw, 0, 0, hw, h, len, -hw, 0, 0, hw, h, len, -hw, h, len,
    -hw, 0, len, -hw, h, len, hw, h, len, -hw, 0, len, hw, h, len, hw, 0, len,
    hw, 0, 0, hw, 0, len, hw, h, len, -hw, 0, 0, -hw, h, len, -hw, 0, len,
  ];
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function sineBumpGeometry(w: number, len: number, h: number): BufferGeometry {
  const segs = 12;
  const hw = w * 0.5;
  const v: number[] = [];
  for (let i = 0; i < segs; i++) {
    const u0 = i / segs, u1 = (i + 1) / segs;
    const z0 = u0 * len, z1 = u1 * len;
    const y0 = h * 0.5 * (1 - Math.cos(2 * Math.PI * u0));
    const y1 = h * 0.5 * (1 - Math.cos(2 * Math.PI * u1));
    v.push(-hw, y0, z0, hw, y0, z0, hw, y1, z1, -hw, y0, z0, hw, y1, z1, -hw, y1, z1);
    v.push(hw, 0, z0, hw, 0, z1, hw, y1, z1, hw, 0, z0, hw, y1, z1, hw, y0, z0);
    v.push(-hw, 0, z0, -hw, y1, z1, -hw, 0, z1, -hw, 0, z0, -hw, y0, z0, -hw, y1, z1);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function stepPlatformGeometry(w: number, len: number, h: number, rampLen: number): BufferGeometry {
  const hw = w * 0.5;
  const v = [
    -hw, 0, 0, hw, 0, 0, hw, h, rampLen, -hw, 0, 0, hw, h, rampLen, -hw, h, rampLen,
    -hw, h, rampLen, hw, h, rampLen, hw, h, len, -hw, h, rampLen, hw, h, len, -hw, h, len,
    -hw, 0, len, -hw, h, len, hw, h, len, -hw, 0, len, hw, h, len, hw, 0, len,
    hw, 0, 0, hw, 0, rampLen, hw, h, rampLen,
    hw, 0, rampLen, hw, 0, len, hw, h, len, hw, 0, rampLen, hw, h, len, hw, h, rampLen,
    -hw, 0, 0, -hw, h, rampLen, -hw, 0, rampLen,
    -hw, 0, rampLen, -hw, h, len, -hw, 0, len, -hw, 0, rampLen, -hw, h, rampLen, -hw, h, len,
  ];
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function pushQuadOriented(
  v: number[],
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  dx: number, dy: number, dz: number,
  enx: number, eny: number, enz: number,
): void {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const adx = dx - ax, ady = dy - ay, adz = dz - az;
  const nx = aby * adz - abz * ady;
  const ny = abz * adx - abx * adz;
  const nz = abx * ady - aby * adx;
  if (nx * enx + ny * eny + nz * enz >= 0) {
    v.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
  } else {
    v.push(ax, ay, az, cx, cy, cz, bx, by, bz, ax, ay, az, dx, dy, dz, cx, cy, cz);
  }
}

function speedwayCornerGeometry(sx: number, sz: number): BufferGeometry {
  const ANG = 28;
  const RAD = 8;
  const cols = RAD + 1;
  const pts = new Float32Array((ANG + 1) * cols * 3);
  for (let i = 0; i <= ANG; i++) {
    const phi = (i / ANG) * Math.PI * 0.5;
    const cosP = Math.max(0, Math.cos(phi));
    const sinP = Math.max(0, Math.sin(phi));
    for (let j = 0; j <= RAD; j++) {
      const r = SPEEDWAY_R_IN + (j / RAD) * (SPEEDWAY_R_OUT - SPEEDWAY_R_IN);
      const x = sx * (SPEEDWAY_OFF + cosP * r);
      const z = sz * (SPEEDWAY_OFF + sinP * r);
      const ex = sx * (SPEEDWAY_OFF + Math.max(1e-4, cosP * r));
      const ez = sz * (SPEEDWAY_OFF + Math.max(1e-4, sinP * r));
      const y = evalSpeedwayBankAt(ex, ez, ANALYTIC_TMP) ? ANALYTIC_TMP[0] : 0;
      const idx = (i * cols + j) * 3;
      pts[idx] = x;
      pts[idx + 1] = y;
      pts[idx + 2] = z;
    }
  }
  const v: number[] = [];
  for (let i = 0; i < ANG; i++) {
    const phiM = ((i + 0.5) / ANG) * Math.PI * 0.5;
    for (let j = 0; j < RAD; j++) {
      const i00 = (i * cols + j) * 3;
      const i10 = ((i + 1) * cols + j) * 3;
      const i11 = ((i + 1) * cols + j + 1) * 3;
      const i01 = (i * cols + j + 1) * 3;
      pushQuadOriented(
        v,
        pts[i00], pts[i00 + 1], pts[i00 + 2],
        pts[i10], pts[i10 + 1], pts[i10 + 2],
        pts[i11], pts[i11 + 1], pts[i11 + 2],
        pts[i01], pts[i01 + 1], pts[i01 + 2],
        0, 1, 0,
      );
    }
    const o0 = (i * cols + RAD) * 3;
    const o1 = ((i + 1) * cols + RAD) * 3;
    if (pts[o0 + 1] > 0.01 || pts[o1 + 1] > 0.01) {
      pushQuadOriented(
        v,
        pts[o0], pts[o0 + 1], pts[o0 + 2],
        pts[o1], pts[o1 + 1], pts[o1 + 2],
        pts[o1], 0, pts[o1 + 2],
        pts[o0], 0, pts[o0 + 2],
        sx * Math.cos(phiM), 0, sz * Math.sin(phiM),
      );
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function speedwayChevronGeometry(sx: number, sz: number): BufferGeometry {
  const v: number[] = [];
  const sampleH = (phi: number, r: number): [number, number, number] => {
    const cosP = Math.max(0, Math.cos(phi));
    const sinP = Math.max(0, Math.sin(phi));
    const x = sx * (SPEEDWAY_OFF + cosP * r);
    const z = sz * (SPEEDWAY_OFF + sinP * r);
    const ex = sx * (SPEEDWAY_OFF + Math.max(1e-4, cosP * r));
    const ez = sz * (SPEEDWAY_OFF + Math.max(1e-4, sinP * r));
    const y = (evalSpeedwayBankAt(ex, ez, ANALYTIC_TMP) ? ANALYTIC_TMP[0] : 0) + 0.035;
    return [x, y, z];
  };
  for (let k = 1; k <= 9; k++) {
    const phi0 = (k / 10) * Math.PI * 0.5 - 0.024;
    const phi1 = phi0 + 0.048;
    const r0 = SPEEDWAY_R_IN + 12.5;
    const r1 = SPEEDWAY_R_IN + 19.5;
    const a = sampleH(phi0, r0);
    const b = sampleH(phi1, r0);
    const c = sampleH(phi1 + 0.022, r1);
    const d = sampleH(phi0 + 0.022, r1);
    pushQuadOriented(v, a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2], 0, 1, 0);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function driftBowlGeometry(): BufferGeometry {
  const ANG = 72;
  const RAD = 12;
  const cols = RAD + 1;
  const pts = new Float32Array((ANG + 1) * cols * 3);
  for (let i = 0; i <= ANG; i++) {
    const theta = (i / ANG) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    for (let j = 0; j <= RAD; j++) {
      const r = BOWL_R_IN + (j / RAD) * (BOWL_R_OUT - BOWL_R_IN);
      const x = BOWL_CX + cosT * r;
      const z = BOWL_CZ + sinT * r;
      const y = evalBowlDeckAt(x, z, ANALYTIC_TMP) ? ANALYTIC_TMP[0] : 0;
      const idx = (i * cols + j) * 3;
      pts[idx] = x;
      pts[idx + 1] = y;
      pts[idx + 2] = z;
    }
  }
  const v: number[] = [];
  for (let i = 0; i < ANG; i++) {
    const thetaM = ((i + 0.5) / ANG) * Math.PI * 2;
    for (let j = 0; j < RAD; j++) {
      const i00 = (i * cols + j) * 3;
      const i10 = ((i + 1) * cols + j) * 3;
      const i11 = ((i + 1) * cols + j + 1) * 3;
      const i01 = (i * cols + j + 1) * 3;
      pushQuadOriented(
        v,
        pts[i00], pts[i00 + 1], pts[i00 + 2],
        pts[i10], pts[i10 + 1], pts[i10 + 2],
        pts[i11], pts[i11 + 1], pts[i11 + 2],
        pts[i01], pts[i01 + 1], pts[i01 + 2],
        0, 1, 0,
      );
    }
    const o0 = (i * cols + RAD) * 3;
    const o1 = ((i + 1) * cols + RAD) * 3;
    if (pts[o0 + 1] > 0.01 || pts[o1 + 1] > 0.01) {
      pushQuadOriented(
        v,
        pts[o0], pts[o0 + 1], pts[o0 + 2],
        pts[o1], pts[o1 + 1], pts[o1 + 2],
        pts[o1], 0, pts[o1 + 2],
        pts[o0], 0, pts[o0 + 2],
        Math.cos(thetaM), 0, Math.sin(thetaM),
      );
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

function driftBowlChevronGeometry(): BufferGeometry {
  const v: number[] = [];
  const sampleH = (theta: number, r: number): [number, number, number] => {
    const x = BOWL_CX + Math.cos(theta) * r;
    const z = BOWL_CZ + Math.sin(theta) * r;
    const y = (evalBowlDeckAt(x, z, ANALYTIC_TMP) ? ANALYTIC_TMP[0] : 0) + 0.04;
    return [x, y, z];
  };
  const N = 24;
  for (let i = 0; i < N; i++) {
    const theta0 = (i / N) * Math.PI * 2;
    const absD = Math.abs(Math.atan2(-Math.sin(theta0), -Math.cos(theta0)));
    if (absD < 0.36) continue;
    const theta1 = theta0 + 0.055;
    const r0 = BOWL_R_OUT - 12.0;
    const r1 = BOWL_R_OUT - 3.5;
    const a = sampleH(theta0, r0);
    const b = sampleH(theta1, r0);
    const c = sampleH(theta1 + 0.035, r1);
    const d = sampleH(theta0 + 0.035, r1);
    pushQuadOriented(v, a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2], 0, 1, 0);

    const m0 = sampleH(theta0, BOWL_R_IN + 18);
    const m1 = sampleH(theta0 + 0.11, BOWL_R_IN + 18);
    const m2 = sampleH(theta0 + 0.11, BOWL_R_IN + 19.6);
    const m3 = sampleH(theta0, BOWL_R_IN + 19.6);
    pushQuadOriented(v, m0[0], m0[1], m0[2], m1[0], m1[1], m1[2], m2[0], m2[1], m2[2], m3[0], m3[1], m3[2], 0, 1, 0);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

export const SKY_COLOR = new Color(0x8fb3d9);
