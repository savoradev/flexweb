import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  ClampToEdgeWrapping,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  LinearFilter,
  Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Quaternion,
  SphereGeometry,
  Color,
  Texture,
  TorusGeometry,
  Vector2,
  Vector3,
} from 'three';
import { BOX_STRIDE, GroundSample, SURFACE_FX_ASPHALT, SURFACE_FX_ICE, SURFACE_FX_ROCK, SURFACE_FX_SNOW } from './SoftBodySolver';
import { SpatialBoundsItem, SpatialHashGrid } from './SpatialHashGrid';
import type { ArenaMapZone } from './CrashArena';
import type { LoadedModMap } from './ModMapLoader';
import { isSharedTextureFactoryTexture } from './TextureFactory';

/**
 * SnowMountainArena ("Alpine Snow Valley")
 * ----------------------------------------
 * Immense 8.4 km x 8.4 km open-world snowy alpine region (~6.1 km playable valley,
 * ~29 km2) with a full road/trail network, frozen lake, village, glacier plateau,
 * ice tunnel, snow ramp, differentiated surface grip (asphalt / packed snow /
 * fresh snow / deep powder / blue ice) and real-time dynamic snow clearing / 3D tire ruts:
 *  - As the vehicle drives over fresh snow (on roads or off-road), a sliding 512x512
 *    GPU snow-mask texture records exact tire paths (R = cleared depth, G = pushed snow berms).
 *  - The high-density snow mesh around the car physically depresses vertices into 3D ruts
 *    and strips away the snow layer in the fragment shader, revealing dark wet asphalt & road
 *    markings on roads or packed frozen earth off-road.
 *  - Includes a ~15 km scenic alpine ring highway, 5.5 km central highway, winding
 *    east-west mountain pass, packed-snow trails to every point of interest, chunked
 *    instanced pine forest / village / boulders / snow banks (frustum-culled per
 *    850 m cell), pooled snow spray + snowfall. Zero per-frame heap allocations.
 */

export const SNOW_MAP_ID = 'alpine-snow-valley';

interface SnowSurfaceInfo {
  h: number;
  mu: number;
  wRoad: number;
  wPacked: number;
  wIce: number;
  wPowder: number;
  wRock: number;
  /** Snow blanket depth (m) the tires sit in / carve through on this surface. */
  sink: number;
}

/** World extent: 8.4 km x 8.4 km terrain, ~6.1 km diameter playable valley. */
export const SNOW_WORLD_SIZE = 8400;

// Asphalt segments beyond the analytic highway / pass / ring / plaza:
// village streets + the avenue linking the village to the central highway.
const ASPHALT_SEGMENTS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [0, -620, 940, -620, 5.6], // village avenue (from central highway)
  [620, -780, 620, -460, 4.6],
  [780, -780, 780, -460, 4.6],
  [940, -780, 940, -460, 4.6],
  [620, -740, 940, -740, 4.2],
  [620, -500, 940, -500, 4.2],
  [0, 430, -745, 640, 5.0], // frozen-lake access road (junction on central highway)
  // Outer-valley connectors (2026-12-14 enlargement): hamlet avenues so the
  // far half of the world is road-served, not empty snowfield.
  [0, -1750, -1450, -2020, 5.2], // central highway -> southwest hamlet
  [-1450, -2020, -1900, -1620, 4.6],
  [-1900, -1620, -2250, -700, 4.6], // hamlet -> west ring / pass side
  [0, 1950, 1450, 2180, 5.2], // central highway -> northeast hamlet
  [1450, 2180, 1920, 1780, 4.6],
  [1920, 1780, 2280, 820, 4.6], // hamlet -> east ring
  [-1450, -2020, -700, -2380, 4.6], // southwest hamlet -> south ring
  [1450, 2180, 760, 2420, 4.6], // northeast hamlet -> north ring
  [-1450, -2020, -1680, -1880, 4.6], // southwest hamlet main street
  [1450, 2180, 1700, 1960, 4.6], // northeast hamlet main street
];

// Packed-snow trails (mu ~0.68) linking every point of interest.
const PACKED_SEGMENTS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [0, -102, -480, -330, 3.4], // plaza -> powder field / west forest
  [-480, -330, -820, -520, 3.4],
  [-820, -520, -1150, -180, 3.2], // powder -> west pass
  [-1150, -180, -1100, 119, 3.2], // ...reaching the east-west pass
  [-745, 640, -880, 735, 3.6], // lake shore
  [0, 620, 210, 800, 3.4], // highway -> snow ramp approach
  [210, 800, 345, 845, 3.4],
  [345, 845, 350, 960, 3.4], // straight packed run up the ramp face
  [345, 1010, 520, 1180, 3.2], // ramp landing -> north-east
  [780, -460, 1020, -60, 3.4], // village -> east forest
  [1020, -60, 1180, 520, 3.4],
  [1180, 520, 1245, 1010, 3.4], // -> glacier plateau
  [0, 1350, 620, 1280, 3.4], // north highway -> glacier
  [620, 1280, 1080, 1120, 3.4],
  [1080, 1120, 1245, 1030, 3.4],
  [1439, -271, 1010, -560, 3.4], // ring east (on the true ring axis) -> village
  [-1449, 273, -1080, 560, 3.4], // ring west (on the true ring axis) -> lake north shore
  [-1080, 560, -960, 700, 3.4],
  // Outer trails: mirror lake, east powder field, hamlet links, ring spurs.
  [-960, 700, -1500, 1180, 3.4], // frozen lake -> mirror lake
  [-1500, 1180, -1850, 1520, 3.4],
  [-1850, 1520, -2050, 1650, 3.4],
  [1180, 520, 1650, 80, 3.4], // east forest -> outer east
  [1650, 80, 1850, -700, 3.4],
  [1850, -700, 1880, -1500, 3.4], // -> east powder field
  [1880, -1500, 1850, -1750, 3.4],
  [-820, -520, -1300, -1150, 3.4], // powder bowl -> southwest hamlet
  [-1300, -1150, -1620, -1820, 3.4],
  [1245, 1010, 1620, 1500, 3.4], // glacier -> northeast hamlet
  [1620, 1500, 1720, 1920, 3.4],
  [0, -2350, -700, -2380, 3.4], // south highway -> south ring spur
  [0, 2420, 760, 2420, 3.4],
];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic value noise (hash lattice, smoothstep interpolation).
 * Replaces the old mid-frequency sine terms whose regular diagonal bands
 * were plainly visible around the lake. ~0.1 us/sample, no allocations.
 */
function snowHash2(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function snowValueNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  let fx = x - ix;
  let fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fz = fz * fz * (3 - 2 * fz);
  const a = snowHash2(ix, iz);
  const b = snowHash2(ix + 1, iz);
  const c = snowHash2(ix, iz + 1);
  const d = snowHash2(ix + 1, iz + 1);
  return (a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz) * 2 - 1;
}
/** 3-octave fbm in roughly [-0.93, 0.93]; x/z in metres. */
function snowFbm(x: number, z: number): number {
  return (
    snowValueNoise(x * 0.0045, z * 0.0045) * 0.62 +
    snowValueNoise(x * 0.013 + 31.7, z * 0.013 - 17.3) * 0.26 +
    snowValueNoise(x * 0.034 - 11.2, z * 0.034 + 23.9) * 0.12
  );
}

/** Distance to the giant scenic alpine ring road (~15 km circumference). */
function alpineLoopDist(x: number, z: number): number {
  const ang = Math.atan2(z, x);
  const rx = 2280 + Math.sin(ang * 3 + 0.5) * 170 + Math.cos(ang * 2 - 0.3) * 90;
  const rz = 2480 + Math.cos(ang * 3 - 0.6) * 140;
  const nx = x / rx;
  const nz = z / rz;
  const rad = Math.hypot(nx, nz) || 1e-4;
  const approxScale = Math.hypot(rx * Math.cos(ang), rz * Math.sin(ang));
  return Math.abs((rad - 1.0) * approxScale);
}

const ROAD_PROFILE_SPAWN_LOW =
  Math.sin(-102 * 0.0026) * 9.0 + Math.cos(102 * 0.0042) * 5.5;

/** Longitudinal road profile: height varies along the road, never across it. */
function roadProfileHeight(x: number, z: number): number {
  const low =
    Math.sin(x * 0.0035 + z * 0.0026) * 9.0 +
    Math.cos(x * 0.0055 - z * 0.0042) * 5.5;
  // Referenced to the spawn plaza so the plaza stays at ~0 m.
  return (low - ROAD_PROFILE_SPAWN_LOW) * 0.34;
}

let segBestX = 0;
let segBestZ = 0;
let segBestDist = 99;
/** Mask of the closest segment; projection point left in segBestX/segBestZ. */
function segmentBestMask(
  x: number, z: number,
  segs: ReadonlyArray<readonly [number, number, number, number, number]>,
): number {
  let w = 0;
  segBestDist = 99;
  for (let i = 0; i < segs.length; i++) {
    const sg = segs[i];
    // Cheap AABB reject (groundAt runs per physics node); 32 m covers the
    // widest corridor blend that consumes segBestDist.
    if (x < Math.min(sg[0], sg[2]) - 32 || x > Math.max(sg[0], sg[2]) + 32 ||
        z < Math.min(sg[1], sg[3]) - 32 || z > Math.max(sg[1], sg[3]) + 32) continue;
    const dx = sg[2] - sg[0];
    const dz = sg[3] - sg[1];
    const len2 = dx * dx + dz * dz || 1;
    let t = ((x - sg[0]) * dx + (z - sg[1]) * dz) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = sg[0] + dx * t;
    const pz = sg[1] + dz * t;
    const ddx = px - x, ddz = pz - z;
    const d2 = ddx * ddx + ddz * ddz;
    const dLim = Math.max(segBestDist, sg[4] + 1.4);
    if (d2 >= dLim * dLim) continue;
    const d = Math.sqrt(d2);
    if (d < segBestDist) { segBestDist = d; if (w === 0) { segBestX = px; segBestZ = pz; } }
    if (d < sg[4] + 1.4) {
      const m = 1 - smoothstep(sg[4] - 0.4, sg[4] + 0.9, d);
      if (m > w) { w = m; segBestX = px; segBestZ = pz; }
    }
  }
  return w;
}

/** Ellipse weight: 1 inside, feathered edge. */
function ellipseMask(x: number, z: number, cx: number, cz: number, rx: number, rz: number, feather: number): number {
  // Exact reject: beyond the feathered edge the mask is identically 0.
  const lim = 1 + feather * 0.4;
  const ex = (x - cx) / rx;
  if (ex > lim || ex < -lim) return 0;
  const ez = (z - cz) / rz;
  if (ez > lim || ez < -lim) return 0;
  const q = Math.hypot(ex, ez);
  return 1 - smoothstep(1 - feather, lim, q);
}

/**
 * Exact analytical snow-world terrain height, surface masks, grip & snow depth.
 * Shared 1:1 between visual meshes and physics `groundAt()` queries.
 * Surfaces: asphalt mu .96 | packed snow .68 | fresh snow .48 |
 *           deep powder .34 (deep sink) | blue ice .13 | alpine rock .78
 */
function sampleSnowTerrain(x: number, z: number, out: SnowSurfaceInfo): void {
  // 1. Central Valley Highway (x in [-6.5, 6.5], z in [-2750, 2750])
  const mainRoadDist = Math.max(Math.abs(x) - 6.2, Math.abs(z) - 2750);
  const wMainRoad = 1 - smoothstep(0.0, 1.2, mainRoadDist);

  // 2. Winding East-West Mountain Pass (z = sin(x * 0.0042) * 120, x in [-1650, 1650])
  const ewCenterZ = Math.sin(x * 0.0042) * 120;
  const ewRoadDist = Math.max(Math.abs(z - ewCenterZ) - 5.4, Math.abs(x) - 2650);
  const wEwRoad = 1 - smoothstep(0.0, 1.2, ewRoadDist);

  // 3. Giant Scenic Alpine Ring Road (width ~11.5 m, ~15 km loop)
  const loopD = alpineLoopDist(x, z);
  const wLoopRoad = 1 - smoothstep(5.4, 6.6, loopD);

  // 4. Flat Scenic Overlook / Start Plaza (x in [-24, 24], z in [-126, -78])
  const plazaDist = Math.max(Math.abs(x) - 22, Math.abs(z + 102) - 22);
  const wPlaza = 1 - smoothstep(0.0, 1.5, plazaDist);

  const wAsphaltSeg = segmentBestMask(x, z, ASPHALT_SEGMENTS);
  const asphaltSegX = segBestX;
  const asphaltSegZ = segBestZ;
  const asphaltSegDist = segBestDist;
  const wRoad = clamp01(Math.max(wMainRoad, wEwRoad, wLoopRoad, wPlaza, wAsphaltSeg));

  // 5. Frozen Lake (blue ice) + smaller glacier ice sheet
  const wIce = clamp01(Math.max(
    ellipseMask(x, z, -950, 780, 350, 225, 0.10),
    ellipseMask(x, z, 1260, 1080, 190, 130, 0.16),
    ellipseMask(x, z, -2050, 1650, 430, 270, 0.10), // Mirror Lake (outer valley)
  )) * (1 - wRoad);

  const wPackedRaw = segmentBestMask(x, z, PACKED_SEGMENTS);
  const packedSegX = segBestX;
  const packedSegZ = segBestZ;
  const packedSegDist = segBestDist;
  // Packed trails never override blue ice: where a trail reaches the lake /
  // glacier sheet the surface IS ice (mu 0.13), not packed snow (mu 0.68).
  const wPacked = wPackedRaw * (1 - wRoad) * (1 - wIce);

  // 6. Deep-powder fields (west bowl + north-west meadow)
  const wPowder = clamp01(Math.max(
    ellipseMask(x, z, -820, -520, 330, 240, 0.35),
    ellipseMask(x, z, -520, 1150, 300, 210, 0.35),
    ellipseMask(x, z, 1850, -1750, 380, 280, 0.35), // east powder field
    ellipseMask(x, z, 1500, 1500, 300, 220, 0.35),
  )) * (1 - wRoad) * (1 - wPacked) * (1 - wIce);

  // 7. Rolling valley hills; roads/trails graded toward the low-frequency profile
  const rollingLow =
    Math.sin(x * 0.0035 + z * 0.0026) * 9.0 +
    Math.cos(x * 0.0055 - z * 0.0042) * 5.5;
  // Mid-frequency relief is value-noise fbm, not sines: the old
  // sin/cos pair drew regular diagonal bands across the valley (very
  // visible on the flat shore around Frozen Lake).
  const rolling = rollingLow + snowFbm(x, z) * 2.6;
  const spawnFlat = 1 - smoothstep(26, 65, Math.hypot(x, z + 102));
  let valleyH = rolling * (1 - spawnFlat * 0.96);
  const gradeW = clamp01(wRoad + wPacked * 0.8);
  valleyH = valleyH * (1 - gradeW * 0.88) + rollingLow * 0.34 * gradeW * 0.88;

  // Village terrace: gently flattened so houses/streets sit level; the strip
  // along the avenue is terraced too so avenue houses don't sit in a hollow.
  const wVillage = Math.max(
    ellipseMask(x, z, 780, -620, 300, 260, 0.45),
    ellipseMask(x, z, 380, -620, 420, 95, 0.5),
    ellipseMask(x, z, -1680, -1880, 340, 300, 0.45), // southwest hamlet terrace
    ellipseMask(x, z, 1700, 1960, 340, 300, 0.45), // northeast hamlet terrace
  );
  valleyH = valleyH * (1 - wVillage * 0.75) + rollingLow * 0.30 * wVillage * 0.75;

  // Powder fields: gently terraced so deep snow is a playable bowl, not a
  // steep hillside that tips the car over at the teleport point.
  const wPowderField = Math.max(
    ellipseMask(x, z, -820, -520, 360, 270, 0.5),
    ellipseMask(x, z, -520, 1150, 330, 240, 0.5),
    ellipseMask(x, z, 1850, -1750, 410, 310, 0.5),
  );
  valleyH = valleyH * (1 - wPowderField * 0.8) + rollingLow * 0.30 * wPowderField * 0.8;

  // Road/trail cross-slope removal: blend the corridor height toward the
  // longitudinal centreline profile so a car on a straight road feels no
  // lateral camber pulling it sideways (was up to ~3% cross-slope).
  {
    // Corridor weights extend ~30 m past the asphalt so shoulders grade
    // smoothly into the snow instead of forming an embankment cliff, while
    // the road surface itself is fully flattened across its width.
    const corrMain = Math.abs(z) < 2800 ? 1 - smoothstep(7, 42, Math.abs(x)) : 0;
    const corrEw = Math.abs(x) < 2700 ? 1 - smoothstep(6.5, 40, Math.abs(z - ewCenterZ)) : 0;
    const corrLoop = 1 - smoothstep(6.5, 40, loopD);
    const corrPlaza = 1 - smoothstep(24, 48, Math.hypot(x, z + 102));
    const corrSeg = 1 - smoothstep(6, 36, asphaltSegDist);
    let wSum = 0;
    let hSum = 0;
    let corrMax = 0;
    if (corrMain > 0.01) { const ww = corrMain * corrMain; wSum += ww; hSum += ww * roadProfileHeight(0, z); corrMax = Math.max(corrMax, corrMain); }
    if (corrEw > 0.01) { const ww = corrEw * corrEw; wSum += ww; hSum += ww * roadProfileHeight(x, ewCenterZ); corrMax = Math.max(corrMax, corrEw); }
    if (corrLoop > 0.01) {
      const angL = Math.atan2(z, x);
      const rxL = 2280 + Math.sin(angL * 3 + 0.5) * 170 + Math.cos(angL * 2 - 0.3) * 90;
      const rzL = 2480 + Math.cos(angL * 3 - 0.6) * 140;
      const radL = Math.hypot(x / rxL, z / rzL) || 1e-4;
      const ww = corrLoop * corrLoop; wSum += ww; hSum += ww * roadProfileHeight(x / radL, z / radL); corrMax = Math.max(corrMax, corrLoop);
    }
    if (corrPlaza > 0.01) { const ww = corrPlaza * corrPlaza; wSum += ww; hSum += ww * roadProfileHeight(0, -102); corrMax = Math.max(corrMax, corrPlaza); }
    if (corrSeg > 0.01) { const ww = corrSeg * corrSeg; wSum += ww; hSum += ww * roadProfileHeight(asphaltSegX, asphaltSegZ); corrMax = Math.max(corrMax, corrSeg); }
    if (wSum > 0) {
      const blend = corrMax * 0.97;
      valleyH = valleyH * (1 - blend) + (hSum / wSum) * blend;
    } else if (wPacked > 0.01 || packedSegDist < 16) {
      const corrTrail = (1 - smoothstep(4, 16, packedSegDist)) * (1 - wRoad);
      if (corrTrail > 0.01) {
        const trailH = roadProfileHeight(packedSegX, packedSegZ);
        valleyH = valleyH * (1 - corrTrail * 0.8) + trailH * corrTrail * 0.8;
      }
    }
  }
  // Frozen lake basin: flat ice sheet slightly below the shore, wide shore blend
  const lakeH = -3.2;
  const wShore = Math.max(
    ellipseMask(x, z, -950, 780, 470, 330, 0.35),
    ellipseMask(x, z, -2050, 1650, 560, 380, 0.35),
  );
  valleyH = valleyH * (1 - wShore * 0.55) + lakeH * wShore * 0.55;
  valleyH = valleyH * (1 - wIce) + lakeH * wIce;

  // Glacier plateau (NE): raised flat ice field reached by packed switchbacks
  const wGlacier = ellipseMask(x, z, 1260, 1080, 460, 380, 0.55);
  valleyH = valleyH * (1 - wGlacier * 0.8) + (24 + rollingLow * 0.25) * wGlacier * 0.8;

  // Snow ramp jump (approach from the south, lip at z~985, landing downslope north).
  // Flatten the surrounding meadow first so approach/lip/landing heights are predictable.
  const wRampField = ellipseMask(x, z, 350, 960, 150, 210, 0.5);
  valleyH = valleyH * (1 - wRampField * 0.88) + 0.6 * wRampField * 0.88;
  const rampDx = (x - 350) / 46;
  const rampDz = (z - 955) / 95;
  const rampQ = rampDx * rampDx + rampDz * rampDz;
  if (rampQ < 4) {
    const lip = smoothstep(-1.15, 0.32, (z - 955) / 95) * (1 - smoothstep(0.32, 1.25, (z - 955) / 95));
    valleyH += Math.exp(-rampDx * rampDx * 1.6) * lip * 13.5;
  }

  // 8. Alpine mountain perimeter: natural world boundary (r > 2780 m, peaks ~380 m)
  const rad = Math.hypot(x, z);
  // Inside the valley (the overwhelmingly common physics query) the
  // mountain term is identically zero: skip its trig/noise entirely.
  let mtnH = 0;
  if (rad > 2780) {
    const ang = Math.atan2(z, x);
    const mtnT = smoothstep(2780, 4050, rad);
    const ridge =
      0.72 +
      0.26 * Math.sin(ang * 7.0 + rad * 0.004) +
      0.14 * Math.cos(ang * 13.0 - rad * 0.003) +
      0.08 * Math.sin(ang * 21.0) +
      snowValueNoise(x * 0.0016 + 7.3, z * 0.0016 - 3.1) * 0.16;
    mtnH = mtnT * mtnT * 380.0 * ridge * (1 - wRoad * 0.92) * (1 - wPacked * 0.85);
  }

  const h = valleyH + mtnH;
  const wRock = clamp01(smoothstep(55, 150, mtnH) * (1 - wRoad) * (1 - wIce));

  // 9. Grip + snow depth by surface (priority: asphalt > packed > ice > powder > snow/rock)
  let mu = wRock * 0.78 + (1 - wRock) * 0.48;
  mu = mu * (1 - wPowder) + 0.34 * wPowder;
  mu = mu * (1 - wIce) + 0.13 * wIce;
  mu = mu * (1 - wPacked) + 0.68 * wPacked;
  mu = mu * (1 - wRoad) + 0.96 * wRoad;
  // Snow blanket depth: enough to sink tires visually, shallow enough that the
  // blanket never acts as a hard floor under the bodywork (see groundAt support).
  let sink = 0.12 * (1 - wRock * 0.85);
  sink = sink * (1 - wPowder) + 0.22 * wPowder;
  sink = sink * (1 - wIce) + 0.0 * wIce;
  sink = sink * (1 - wPacked) + 0.035 * wPacked;
  sink = sink * (1 - wRoad) + 0.0 * wRoad;

  out.h = h;
  out.mu = mu;
  out.wRoad = wRoad;
  out.wPacked = wPacked;
  out.wIce = wIce;
  out.wPowder = wPowder;
  out.wRock = wRock;
  out.sink = sink;
}

/** GLSL twin of the analytic surface masks (sharp roads/trails/ice at any distance). */
function buildSnowMaskGLSL(): string {
  // Squared distances + squared smoothstep edges: same masks (monotonic),
  // 25 fewer sqrt() per terrain fragment.
  const seg = (s: readonly [number, number, number, number, number]) =>
    `w = max(w, 1.0 - smoothstep(${((s[4] - 0.4) ** 2).toFixed(2)}, ${((s[4] + 0.9) ** 2).toFixed(2)}, segDist2Snow(wp, vec2(${s[0].toFixed(1)}, ${s[1].toFixed(1)}), vec2(${s[2].toFixed(1)}, ${s[3].toFixed(1)}))));`;
  return `
           float segDist2Snow(vec2 p, vec2 a, vec2 b) {
             vec2 pa = p - a;
             vec2 ba = b - a;
             float t = clamp(dot(pa, ba) / max(1.0, dot(ba, ba)), 0.0, 1.0);
             vec2 d = pa - ba * t;
             return dot(d, d);
           }
           float exactIceMask(vec2 wp) {
             float q1 = length(vec2((wp.x + 950.0) / 350.0, (wp.y - 780.0) / 225.0));
             float q2 = length(vec2((wp.x - 1260.0) / 190.0, (wp.y - 1080.0) / 130.0));
             float q3 = length(vec2((wp.x + 2050.0) / 430.0, (wp.y - 1650.0) / 270.0));
             float m = max(max(1.0 - smoothstep(0.90, 1.04, q1), 1.0 - smoothstep(0.84, 1.06, q2)), 1.0 - smoothstep(0.90, 1.04, q3));
             return clamp(m, 0.0, 1.0);
           }
           // Returns (asphalt, packedSnow) exact masks per pixel.
           // iceMask is computed once by the caller and passed in.
           vec2 exactSnowMasks(vec2 wp, float iceMask) {
             float mainD = max(abs(wp.x) - 6.2, abs(wp.y) - 2750.0);
             float w = 1.0 - smoothstep(0.0, 1.2, mainD);
             float ewZ = sin(wp.x * 0.0042) * 120.0;
             float ewD = max(abs(wp.y - ewZ) - 5.4, abs(wp.x) - 2650.0);
             w = max(w, 1.0 - smoothstep(0.0, 1.2, ewD));
             float ang = atan(wp.y, wp.x);
             float rx = 2280.0 + sin(ang * 3.0 + 0.5) * 170.0 + cos(ang * 2.0 - 0.3) * 90.0;
             float rz = 2480.0 + cos(ang * 3.0 - 0.6) * 140.0;
             float rad = max(0.0001, length(vec2(wp.x / rx, wp.y / rz)));
             float approxScale = length(vec2(rx * cos(ang), rz * sin(ang)));
             float loopD = abs((rad - 1.0) * approxScale);
             w = max(w, 1.0 - smoothstep(5.4, 6.6, loopD));
             float plazaD = max(abs(wp.x) - 22.0, abs(wp.y + 102.0) - 22.0);
             w = max(w, 1.0 - smoothstep(0.0, 1.5, plazaD));
             ${ASPHALT_SEGMENTS.map(seg).join('\n             ')}
             float wAsphalt = clamp(w, 0.0, 1.0);
             w = 0.0;
             ${PACKED_SEGMENTS.map(seg).join('\n             ')}
             // Packed trails never paint over blue ice (matches CPU mu priority).
             return vec2(wAsphalt, clamp(w, 0.0, 1.0) * (1.0 - wAsphalt) * (1.0 - iceMask));
           }`;
}

/** Builds a smooth procedural snow crystal albedo/normal/roughness canvas pack. */
function buildSnowTextures(lowSpec: boolean): { map: CanvasTexture; normalMap: CanvasTexture } {
  const size = lowSpec ? 256 : 512;
  const rand = mulberry32(90210);

  const cCanvas = document.createElement('canvas');
  cCanvas.width = cCanvas.height = size;
  const cCtx = cCanvas.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);
  const cd = cImg.data;

  const nCanvas = document.createElement('canvas');
  nCanvas.width = nCanvas.height = size;
  const nCtx = nCanvas.getContext('2d')!;
  const nImg = nCtx.createImageData(size, size);
  const nd = nImg.data;

  const hBuf = new Float32Array(size * size);
  const freq = (Math.PI * 2) / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const drift =
        Math.sin(x * freq * 3 + y * freq * 2) * 0.35 +
        Math.cos(x * freq * 6 - y * freq * 5) * 0.22;
      const grain = (rand() - 0.5) * 0.30;
      const sparkle = rand() > 0.985 ? 0.25 : 0;
      const i = y * size + x;
      hBuf[i] = 0.5 + drift * 0.25 + grain * 0.22;

      const p = i * 4;
      const base = 228 + drift * 9 + grain * 12 + sparkle * 22;
      cd[p] = Math.max(204, Math.min(252, Math.round(base - 4)));
      cd[p + 1] = Math.max(210, Math.min(254, Math.round(base)));
      cd[p + 2] = Math.max(220, Math.min(255, Math.round(base + 8)));
      cd[p + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);

  // Sobel normal map for crisp snow micro-drift relief
  const strength = 2.2;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const gx = (hBuf[y * size + xp] - hBuf[y * size + xm]) * strength;
      const gy = (hBuf[yp * size + x] - hBuf[ym * size + x]) * strength;
      const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const p = (y * size + x) * 4;
      nd[p] = Math.round((-gx * inv * 0.5 + 0.5) * 255);
      nd[p + 1] = Math.round((-gy * inv * 0.5 + 0.5) * 255);
      nd[p + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      nd[p + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);

  const map = new CanvasTexture(cCanvas);
  map.wrapS = map.wrapT = 1000; // RepeatWrapping
  map.anisotropy = lowSpec ? 4 : 8;
  map.needsUpdate = true;

  const normalMap = new CanvasTexture(nCanvas);
  normalMap.wrapS = normalMap.wrapT = 1000;
  normalMap.anisotropy = lowSpec ? 4 : 8;
  normalMap.needsUpdate = true;

  return { map, normalMap };
}

/** Builds a cold grey-slate alpine granite texture pack (cold tones only). */
function buildAlpineGraniteTextures(lowSpec: boolean): { map: CanvasTexture; normalMap: CanvasTexture } {
  const size = lowSpec ? 128 : 256;
  const rand = mulberry32(77315);
  const cCan = document.createElement('canvas');
  cCan.width = cCan.height = size;
  const cCtx = cCan.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);
  const cd = cImg.data;
  const nCan = document.createElement('canvas');
  nCan.width = nCan.height = size;
  const nCtx = nCan.getContext('2d')!;
  const nImg = nCtx.createImageData(size, size);
  const nd = nImg.data;
  const hBuf = new Float32Array(size * size);
  const freq = (Math.PI * 2) / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const strata = Math.sin(y * freq * 5 + Math.sin(x * freq * 2) * 1.4) * 16;
      const speck = (rand() - 0.5) * 28;
      const frost = rand() > 0.94 ? 26 : 0;
      const i = y * size + x;
      hBuf[i] = 0.5 + (strata + speck) * 0.012;
      const v = 96 + strata + speck + frost;
      const p = i * 4;
      cd[p] = Math.max(48, Math.min(205, Math.round(v - 4)));
      cd[p + 1] = Math.max(52, Math.min(212, Math.round(v)));
      cd[p + 2] = Math.max(60, Math.min(224, Math.round(v + 9)));
      cd[p + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size, yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size, xp = (x + 1) % size;
      const gx = (hBuf[y * size + xp] - hBuf[y * size + xm]) * 3.0;
      const gy = (hBuf[yp * size + x] - hBuf[ym * size + x]) * 3.0;
      const inv = 1 / Math.sqrt(gx * gx + gy * gy + 1);
      const p = (y * size + x) * 4;
      nd[p] = Math.round((-gx * inv * 0.5 + 0.5) * 255);
      nd[p + 1] = Math.round((-gy * inv * 0.5 + 0.5) * 255);
      nd[p + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      nd[p + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);

  const map = new CanvasTexture(cCan);
  map.wrapS = map.wrapT = 1000;
  map.needsUpdate = true;
  const normalMap = new CanvasTexture(nCan);
  normalMap.wrapS = normalMap.wrapT = 1000;
  normalMap.needsUpdate = true;
  return { map, normalMap };
}

/**
 * Builds realistic multi-tiered alpine spruce geometry (5 irregular serrated bough tiers
 * with drooping branch tips & natural snow-dusted upper shelves — zero cartoon cones).
 */
function createRealisticPineGeometries(): { foliageGeo: BufferGeometry; snowGeo: BufferGeometry } {
  const buildTiered = (snowOnly: boolean): BufferGeometry => {
    const positions: number[] = [];
    const indices: number[] = [];
    let vBase = 0;
    const tiers = [
      { yBot: 1.9, yTop: 4.5, rBot: 2.35, rTop: 0.48, branches: 11, seed: 1.1 },
      { yBot: 3.4, yTop: 6.2, rBot: 2.02, rTop: 0.42, branches: 10, seed: 2.3 },
      { yBot: 4.9, yTop: 7.7, rBot: 1.65, rTop: 0.34, branches: 9, seed: 3.7 },
      { yBot: 6.3, yTop: 9.0, rBot: 1.24, rTop: 0.24, branches: 8, seed: 5.1 },
      { yBot: 7.7, yTop: 10.3, rBot: 0.78, rTop: 0.04, branches: 7, seed: 6.8 },
    ];
    for (let t = 0; t < tiers.length; t++) {
      const tr = tiers[t];
      // Snow shelves use half the segments of the foliage tiers: they are
      // a pale cap, and this saves ~45 tris x 1500 trees.
      const segs = snowOnly ? tr.branches : tr.branches * 2;
      const apexIdx = vBase;
      const yApex = snowOnly ? tr.yTop + 0.14 : tr.yTop;
      positions.push(0, yApex, 0);
      vBase++;

      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2 + tr.seed;
        const isTip = (i & 1) === 0;
        const jitter = 0.86 + 0.26 * Math.abs(Math.sin(i * 4.3 + tr.seed * 7.1));
        const r = tr.rBot * (isTip ? 1.06 * jitter : 0.64 * jitter) * (snowOnly ? 0.84 : 1.0);
        const droop = isTip ? -0.32 * (1 - t * 0.12) : 0.08;
        const y = (snowOnly ? tr.yBot + (tr.yTop - tr.yBot) * 0.46 : tr.yBot) + droop;
        positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
      }
      for (let i = 0; i < segs; i++) {
        const cur = vBase + i;
        const nxt = vBase + ((i + 1) % segs);
        indices.push(apexIdx, nxt, cur);
      }
      vBase += segs;
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  };
  return { foliageGeo: buildTiered(false), snowGeo: buildTiered(true) };
}

/** Builds a smooth sculpted boulder geometry for alpine roadside rocks. */
function createAlpineBoulderGeometry(): BufferGeometry {
  const geo = new IcosahedronGeometry(1.0, 2);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
    const n = 0.86 + Math.sin(vx * 3.4 + vz * 2.7) * 0.14 + Math.cos(vy * 4.1 - vx * 2.1) * 0.08;
    pos.setXYZ(i, vx * n, vy * n * (vy < 0 ? 0.6 : 0.82), vz * n);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the giant "Alpine Snow Valley" map with road network & real-time tire snow clearing.
 */
export function buildSnowMountainArena(lowSpec: boolean): LoadedModMap {
  const group = new Group();
  group.name = 'AlpineSnowValley';

  const disposablesGeo: BufferGeometry[] = [];
  const disposablesMat: Material[] = [];
  const disposablesTex: Texture[] = [];
  const trackGeo = <T extends BufferGeometry>(g: T): T => { disposablesGeo.push(g); return g; };
  const trackMat = <T extends Material>(m: T): T => { disposablesMat.push(m); return m; };
  const trackTex = <T extends Texture>(t: T): T => { disposablesTex.push(t); return t; };

  // ------------------------------------------------------------------ 1. Textures & Dynamic Sliding Snow-Clear Mask
  const snowPack = buildSnowTextures(lowSpec);
  trackTex(snowPack.map);
  trackTex(snowPack.normalMap);
  const rockPack = buildAlpineGraniteTextures(lowSpec);
  trackTex(rockPack.map);
  trackTex(rockPack.normalMap);

  // 512x512 dynamic snow-sinking mask covering a 56m x 56m sliding window (~11 cm/pixel) for crisp individual 3D tire ruts
  const MASK_SIZE = 512;
  const MASK_WORLD_SPAN = 56;
  const PIXELS_PER_METER = MASK_SIZE / MASK_WORLD_SPAN;
  // Lightweight 128x128 CPU depth mirror so physics `groundAt()` physically sinks the wheels into deep snow!
  const PHYS_GRID = 128;
  const PHYS_PPM = PHYS_GRID / MASK_WORLD_SPAN;
  const snowPhysDepth = new Float32Array(PHYS_GRID * PHYS_GRID);
  const snowPhysTmp = new Float32Array(PHYS_GRID * PHYS_GRID);

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = maskCanvas.height = MASK_SIZE;
  const maskCtx = maskCanvas.getContext('2d')!;
  maskCtx.fillStyle = '#000000';
  maskCtx.fillRect(0, 0, MASK_SIZE, MASK_SIZE);

  // Scratch canvas used ONLY when sliding the window (every ~28m of travel)
  const shiftCanvas = document.createElement('canvas');
  shiftCanvas.width = shiftCanvas.height = MASK_SIZE;
  const shiftCtx = shiftCanvas.getContext('2d')!;

  const snowMaskTex = trackTex(new CanvasTexture(maskCanvas));
  snowMaskTex.wrapS = ClampToEdgeWrapping;
  snowMaskTex.wrapT = ClampToEdgeWrapping;
  snowMaskTex.minFilter = LinearFilter;
  snowMaskTex.magFilter = LinearFilter;
  snowMaskTex.generateMipmaps = false;
  snowMaskTex.needsUpdate = true;

  let maskOriginX = 0;
  let maskOriginZ = -102;
  const prevWheelX = new Float32Array(4);
  const prevWheelZ = new Float32Array(4);
  const prevWheelValid = new Uint8Array(4);

  const snowUniforms = {
    uSnowMask: { value: snowMaskTex },
    uMaskOrigin: { value: new Vector2(maskOriginX, maskOriginZ) },
    uMaskSpan: { value: MASK_WORLD_SPAN },
    uRockMap: { value: rockPack.map },
    uPuddleWet: { value: 0 },
  };

  // ------------------------------------------------------------------ 2. Snow Terrain Material (3D Rut Displacement + Snow Clearing Shader)
  const makeSnowTerrainMat = (enableVertexDisplacement: boolean): MeshStandardMaterial => {
    const mat = trackMat(
      new MeshStandardMaterial({
        color: 0xffffff,
        map: snowPack.map,
        normalMap: snowPack.normalMap,
        normalScale: new Vector2(0.85, 0.85),
        roughness: 0.78,
        metalness: 0.02,
        envMapIntensity: 0.55,
        vertexColors: true,
      }),
    );

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSnowMask = snowUniforms.uSnowMask;
      shader.uniforms.uMaskOrigin = snowUniforms.uMaskOrigin;
      shader.uniforms.uMaskSpan = snowUniforms.uMaskSpan;
      shader.uniforms.uRockMap = snowUniforms.uRockMap;
      shader.uniforms.uPuddleWet = snowUniforms.uPuddleWet;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform sampler2D uSnowMask;
           uniform vec2 uMaskOrigin;
           uniform float uMaskSpan;
           varying vec3 vSnowWorldPos;
           varying vec2 vRoadRockW;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vec3 wp0 = (modelMatrix * vec4(transformed, 1.0)).xyz;
           vRoadRockW = color.gb;
           ${
             enableVertexDisplacement
               ? `vec2 mUvV = (wp0.xz - uMaskOrigin) / uMaskSpan + 0.5;
                  if (mUvV.x > 0.01 && mUvV.x < 0.99 && mUvV.y > 0.01 && mUvV.y < 0.99) {
                    vec2 mSample = texture2D(uSnowMask, vec2(mUvV.x, 1.0 - mUvV.y)).rg;
                    // color.r = snow blanket depth / 0.24 (asphalt & ice = 0, so
                    // roads never displace or rut); ruts carve into the blanket only.
                    float blanket = color.r * 0.24;
                    transformed.y += blanket - mSample.r * blanket * 1.12
                      + mSample.g * 0.05 * color.r * (1.0 - mSample.r);
                  }`
               : ''
           }
           vSnowWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform sampler2D uSnowMask;
           uniform vec2 uMaskOrigin;
           uniform float uMaskSpan;
           uniform sampler2D uRockMap;
           uniform float uPuddleWet;
           varying vec3 vSnowWorldPos;
           varying vec2 vRoadRockW;
           // Surface masks computed once in map_fragment, reused by the
           // normal/roughness chunks (was 3x exactSnowMasks per fragment).
           vec2 gSnowMasks;
           float gIceMask;
           // Exact analytical surface masks per pixel (sharp at every distance)
${buildSnowMaskGLSL()}`,
        )
        .replace(
          '#include <map_fragment>',
          `
           vec2 uvS = vSnowWorldPos.xz * 0.14;
           float iceRaw = exactIceMask(vSnowWorldPos.xz);
           gSnowMasks = exactSnowMasks(vSnowWorldPos.xz, iceRaw);
           vec2 surfMasks = gSnowMasks;
           float wRoad = surfMasks.x;
           float wPacked = surfMasks.y;
           gIceMask = iceRaw * (1.0 - wRoad);
           float wIce = gIceMask;
           float wRock = clamp(vRoadRockW.x, 0.0, 1.0);

           // Sample dynamic tire snow-clearing mask (R = snow removed/rutted, G = side snow berm)
           vec2 mUv = (vSnowWorldPos.xz - uMaskOrigin) / uMaskSpan + 0.5;
           float insideMask = step(0.01, mUv.x) * step(mUv.x, 0.99) * step(0.01, mUv.y) * step(mUv.y, 0.99);
           vec2 maskRG = insideMask > 0.5 ? texture2D(uSnowMask, vec2(mUv.x, 1.0 - mUv.y)).rg : vec2(0.0);
           float cleared = clamp(maskRG.r, 0.0, 1.0);
           float berm = clamp(maskRG.g, 0.0, 1.0);

           // Fresh crisp snow albedo + subtle blue-tinted shadow & side berm brightness
           vec3 cSnow = texture2D(map, uvS).rgb;
           cSnow = mix(cSnow, vec3(0.95, 0.97, 1.0), berm * 0.35);

           // Clean winter asphalt: smooth dark tarmac, fine aggregate only —
           // Clean winter tarmac: no tar cracks on snow roads.
           float agg = texture2D(map, vSnowWorldPos.xz * 0.85).g;
           vec3 cAsph = vec3(0.145, 0.155, 0.175) * (0.86 + 0.28 * agg) * (0.92 + 0.16 * cSnow.r);
           // Wind-blown snow dust patches (shared low-freq sample with ice dust)
           vec3 lowFreq = texture2D(map, vSnowWorldPos.xz * 0.016).rgb;
           float dust = smoothstep(0.62, 0.92, lowFreq.b);
           cAsph = mix(cAsph, vec3(0.82, 0.87, 0.93), dust * 0.30);
           if (wRoad > 0.45) {
             float ax = abs(vSnowWorldPos.x);
             float dash = step(0.45, fract(vSnowWorldPos.z * 0.075));
             // No centre/edge lines painted across the plaza or junctions
             // (EW pass z~0, village avenue, lake road, ring crossings).
             float markFade = smoothstep(26.0, 36.0, abs(vSnowWorldPos.z + 102.0))
               * smoothstep(13.0, 21.0, abs(vSnowWorldPos.z))
               * smoothstep(13.0, 21.0, abs(vSnowWorldPos.z + 620.0))
               * smoothstep(13.0, 21.0, abs(vSnowWorldPos.z - 430.0))
               * smoothstep(13.0, 21.0, abs(abs(vSnowWorldPos.z) - 2420.0));
             if (ax < 0.14 && abs(vSnowWorldPos.z) < 2742.0 && dash > 0.5) {
               cAsph = mix(cAsph, vec3(0.88, 0.68, 0.18), 0.86 * markFade);
             } else if (ax > 5.35 && ax < 5.65 && abs(vSnowWorldPos.z) < 2742.0) {
               cAsph = mix(cAsph, vec3(0.88, 0.89, 0.90), 0.78 * markFade);
             }
           }

           // Shaded blue-ice packed snow inside carved 3D tire ruts (authentic BeamNG snow look, never flat grey!)
           vec3 cRutPacked = vec3(0.62, 0.72, 0.84) * (0.88 + 0.18 * cSnow.r);
           vec3 cRock = texture2D(uRockMap, vec2((vSnowWorldPos.x + vSnowWorldPos.z) * 0.04, vSnowWorldPos.y * 0.12)).rgb * 0.82;

           // Blue ice: deep cyan sheet with pale pressure cracks + wind-blown snow dust
           float crack = smoothstep(0.92, 1.0, sin(vSnowWorldPos.x * 0.55 + sin(vSnowWorldPos.z * 0.34) * 2.2))
                       + smoothstep(0.94, 1.0, sin(vSnowWorldPos.z * 0.47 - sin(vSnowWorldPos.x * 0.29) * 1.8));
           float iceDust = smoothstep(0.55, 0.9, lowFreq.g);
           vec3 cIce = mix(vec3(0.36, 0.58, 0.74), vec3(0.62, 0.80, 0.90), clamp(crack, 0.0, 1.0) * 0.55);
           cIce = mix(cIce, vec3(0.90, 0.94, 0.98), iceDust * 0.45);
           // Packed-snow trails: blue-grey compacted snow, clearly distinct from fresh snow
           vec3 cPacked = mix(vec3(0.72, 0.80, 0.89), cSnow, 0.35);
           // Asphalt roads are clearly visible dark tarmac; snow banks frame the road edges cleanly
           float roadCore = smoothstep(0.28, 0.72, wRoad);
           float packedCore = smoothstep(0.25, 0.75, wPacked);
           vec3 baseSurface = mix(cSnow, cPacked, packedCore);
           baseSurface = mix(baseSurface, cIce, smoothstep(0.25, 0.8, wIce));
           baseSurface = mix(baseSurface, cAsph, roadCore);
           baseSurface = mix(baseSurface, cRock, wRock * 0.72 * (1.0 - roadCore) * (1.0 - wIce));

           // Off-road: tires carve shaded icy-blue 3D ruts into snow; on asphalt: faint wet tire polish
           vec3 rutTint = mix(cRutPacked, cAsph * 0.86, roadCore);
           float snowRutMask = smoothstep(0.10, 0.75, cleared) * (1.0 - roadCore) * (1.0 - smoothstep(0.25, 0.8, wIce));
           float rutAO = 1.0 - snowRutMask * 0.28;
           diffuseColor.rgb = mix(baseSurface, rutTint, snowRutMask) * rutAO;`,
        )
        .replace('#include <color_fragment>', '// Vertex colors consumed as road/rock splat weights above')
        .replace(
          '#include <normal_fragment_maps>',
          `#ifdef USE_NORMALMAP_TANGENTSPACE
           vec2 nUvS = vSnowWorldPos.xz * 0.14;
           float nRoad = smoothstep(0.28, 0.72, gSnowMasks.x);
           vec3 nSnow = texture2D(normalMap, nUvS).xyz * 2.0 - 1.0;
           // Winter asphalt is smooth: faint aggregate normal only, no crack relief.
           vec3 nAsph = vec3(nSnow.xy * 0.18, 1.0);
           vec3 mapN = mix(nSnow, nAsph, nRoad);
           mapN.xy *= normalScale;
           // Compute crisp 3D rut wall normals from uSnowMask finite differences so carved ruts look genuinely deep!
           vec2 mUvN = (vSnowWorldPos.xz - uMaskOrigin) / uMaskSpan + 0.5;
           if (nRoad < 0.85 && mUvN.x > 0.02 && mUvN.x < 0.98 && mUvN.y > 0.02 && mUvN.y < 0.98) {
             float texel = 2.0 / 512.0;
             vec2 uvC = vec2(mUvN.x, 1.0 - mUvN.y);
             vec2 sL = texture2D(uSnowMask, uvC + vec2(-texel, 0.0)).rg;
             vec2 sR = texture2D(uSnowMask, uvC + vec2(texel, 0.0)).rg;
             vec2 sD = texture2D(uSnowMask, uvC + vec2(0.0, -texel)).rg;
             vec2 sU = texture2D(uSnowMask, uvC + vec2(0.0, texel)).rg;
             float hL = -sL.r * 1.0 + sL.g * 0.32;
             float hR = -sR.r * 1.0 + sR.g * 0.32;
             float hD = -sD.r * 1.0 + sD.g * 0.32;
             float hU = -sU.r * 1.0 + sU.g * 0.32;
             float rutStrength = 2.6 * (1.0 - smoothstep(0.05, 0.6, nRoad));
             mapN.x += (hL - hR) * rutStrength;
             mapN.y += (hD - hU) * rutStrength;
           }
           normal = normalize(tbn * normalize(mapN));
           #endif`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `float roughnessFactor = roughness;
           vec2 mUvR = (vSnowWorldPos.xz - uMaskOrigin) / uMaskSpan + 0.5;
           float inR = step(0.01, mUvR.x) * step(mUvR.x, 0.99) * step(0.01, mUvR.y) * step(mUvR.y, 0.99);
           float clrR = inR > 0.5 ? texture2D(uSnowMask, vec2(mUvR.x, 1.0 - mUvR.y)).r : 0.0;
           vec2 rMasks = gSnowMasks;
           float rRoad = smoothstep(0.28, 0.72, rMasks.x);
           float rIce = gIceMask * (1.0 - rRoad);
           float snowRough = mix(0.84, 0.34, smoothstep(0.1, 0.75, clrR));
           snowRough = mix(snowRough, 0.52, smoothstep(0.25, 0.75, rMasks.y));
           snowRough = mix(snowRough, 0.10, smoothstep(0.25, 0.8, rIce));
           float roadRough = 0.72;
           float baseR = mix(snowRough, roadRough, rRoad);
           roughnessFactor = mix(baseR, 0.035, uPuddleWet * clamp(rRoad * 0.85 + clrR * 0.4, 0.0, 1.0));`,
        );
    };
    mat.customProgramCacheKey = () =>
      enableVertexDisplacement ? 'flexweb-snow-openworld-detail-v4' : 'flexweb-snow-openworld-base-v4';
    return mat;
  };

  const baseTerrainMat = makeSnowTerrainMat(false);
  const detailSnowMat = makeSnowTerrainMat(true);

  // ------------------------------------------------------------------ 3. Global Alpine Valley Mesh + Sliding High-Detail Snow Patch
  const tmpInfo: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wPacked: 0, wIce: 0, wPowder: 0, wRock: 0, sink: 0.2 };

  // 3A. Immense 8,400 m x 8,400 m open world + exact height array for 1:1 physics triangle queries.
  // One draw call; the sliding detail patch below provides near-field resolution.
  const WORLD_SIZE = SNOW_WORLD_SIZE;
  // Corridors get dedicated analytic ribbons (3C), so the coarse world mesh
  // only carries open terrain and can stay light.
  // 288^2 = 166k tris (was 384^2 = 295k): corridors are analytic ribbons
  // and the detail patch carries the near field, so the coarse world mesh
  // only needs to hold valley/mountain silhouettes.
  const worldSegs = lowSpec ? 288 : 384;
  const worldGeo = trackGeo(new PlaneGeometry(WORLD_SIZE, WORLD_SIZE, worldSegs, worldSegs));
  worldGeo.rotateX(-Math.PI / 2);
  const wPos = worldGeo.getAttribute('position');
  const wCol = new Float32Array(wPos.count * 3);
  for (let i = 0; i < wPos.count; i++) {
    const vx = wPos.getX(i), vz = wPos.getZ(i);
    sampleSnowTerrain(vx, vz, tmpInfo);
    // Depress the coarse mesh under road/trail corridors: at 13.5-20 m vertex
    // spacing it cannot represent 7-12 m corridors and used to poke metres
    // above/below the analytic surface beyond the detail patch. The analytic
    // ribbons (3C) cover the trench; shoulders grade back up outside them.
    // Distance-based (not just mask-based) so lowSpec vertices beside a
    // corridor are pulled down too.
    let corrDist = Math.min(
      Math.abs(vz) < 2770 ? Math.abs(vx) : 999,
      Math.abs(vx) < 2670 ? Math.abs(vz - Math.sin(vx * 0.0042) * 120) : 999,
      alpineLoopDist(vx, vz),
      Math.max(Math.abs(vx) - 22, Math.abs(vz + 102) - 22),
    );
    segmentBestMask(vx, vz, ASPHALT_SEGMENTS);
    corrDist = Math.min(corrDist, segBestDist);
    segmentBestMask(vx, vz, PACKED_SEGMENTS);
    corrDist = Math.min(corrDist, segBestDist);
    const corridorDrop = 4.5 * (1 - smoothstep(7, 16, corrDist));
    const wy = tmpInfo.h - 0.04 - corridorDrop;
    wPos.setY(i, wy);
    wCol[i * 3] = Math.min(1, tmpInfo.sink / 0.24);
    wCol[i * 3 + 1] = tmpInfo.wRock;
    wCol[i * 3 + 2] = tmpInfo.wIce;
  }
  worldGeo.setAttribute('color', new Float32BufferAttribute(wCol, 3));
  worldGeo.computeVertexNormals();
  const worldMesh = new Mesh(worldGeo, baseTerrainMat);
  worldMesh.receiveShadow = true;
  worldMesh.name = 'SnowValleyWorld';
  group.add(worldMesh);

  // 3B. Sliding 56m x 56m Ultra-Dense Interactive Snow Mesh + exact height array synced 1:1 with groundAt()
  const detailSegs = 128; // aligned 1:1 with PHYS_GRID for incremental slides
  const detailStep = MASK_WORLD_SPAN / detailSegs;
  const detailGeo = trackGeo(new PlaneGeometry(MASK_WORLD_SPAN, MASK_WORLD_SPAN, detailSegs, detailSegs));
  detailGeo.rotateX(-Math.PI / 2);
  const dPos = detailGeo.getAttribute('position') as BufferAttribute;
  const dHeights = new Float32Array(dPos.count);
  const dColArr = new Float32Array(dPos.count * 3);
  const dColAttr = new Float32BufferAttribute(dColArr, 3);
  detailGeo.setAttribute('color', dColAttr);

  // Grid index map so a slide can reuse the overlapping vertices verbatim
  // (heights/colors/normals are world-anchored) and only resample the newly
  // exposed band — a full rebuild was a ~28 ms hitch every ~10 m of travel.
  const dGridN = detailSegs + 1;
  const dIndexGrid = new Int32Array(dGridN * dGridN);
  for (let i = 0; i < dPos.count; i++) {
    const col = Math.round((dPos.getX(i) + MASK_WORLD_SPAN * 0.5) / detailStep);
    const row = Math.round((dPos.getZ(i) + MASK_WORLD_SPAN * 0.5) / detailStep);
    dIndexGrid[row * dGridN + col] = i;
  }
  const dPosArr = dPos.array as Float32Array;
  const dTmpHeights = new Float32Array(dPos.count);
  const dTmpCol = new Float32Array(dPos.count * 3);
  const dTmpNor = new Float32Array(dPos.count * 3);
  const dRecomputed = new Uint8Array(dGridN * dGridN);

  const rebuildDetailPatchHeights = (cx: number, cz: number, shiftCols = 0, shiftRows = 0): void => {
    const incremental =
      (shiftCols !== 0 || shiftRows !== 0) &&
      Math.abs(shiftCols) < dGridN && Math.abs(shiftRows) < dGridN;
    const dNorAttr = detailGeo.getAttribute('normal') as BufferAttribute;
    const dNorArr = dNorAttr.array as Float32Array;
    if (incremental) {
      dTmpHeights.set(dHeights);
      dTmpCol.set(dColArr);
      dTmpNor.set(dNorArr);
    }
    dRecomputed.fill(0);
    for (let row = 0; row < dGridN; row++) {
      for (let col = 0; col < dGridN; col++) {
        const gi = row * dGridN + col;
        const i = dIndexGrid[gi];
        const srcCol = col + shiftCols;
        const srcRow = row + shiftRows;
        if (incremental && srcCol >= 0 && srcCol < dGridN && srcRow >= 0 && srcRow < dGridN) {
          const si = dIndexGrid[srcRow * dGridN + srcCol];
          dHeights[i] = dTmpHeights[si];
          dPosArr[i * 3 + 1] = dTmpHeights[si];
          dColArr[i * 3] = dTmpCol[si * 3];
          dColArr[i * 3 + 1] = dTmpCol[si * 3 + 1];
          dColArr[i * 3 + 2] = dTmpCol[si * 3 + 2];
          dNorArr[i * 3] = dTmpNor[si * 3];
          dNorArr[i * 3 + 1] = dTmpNor[si * 3 + 1];
          dNorArr[i * 3 + 2] = dTmpNor[si * 3 + 2];
        } else {
          const lx = -MASK_WORLD_SPAN * 0.5 + col * detailStep;
          const lz = -MASK_WORLD_SPAN * 0.5 + row * detailStep;
          sampleSnowTerrain(cx + lx, cz + lz, tmpInfo);
          const dy = tmpInfo.h + 0.005;
          dPosArr[i * 3 + 1] = dy;
          dHeights[i] = dy;
          dColArr[i * 3] = Math.min(1, tmpInfo.sink / 0.24);
          dColArr[i * 3 + 1] = tmpInfo.wRock;
          dColArr[i * 3 + 2] = tmpInfo.wIce;
          dRecomputed[gi] = 1;
        }
      }
    }
    // Normals for resampled vertices (and their border ring) from the height
    // grid; reused vertices keep their still-valid world-anchored normals.
    for (let row = 0; row < dGridN; row++) {
      for (let col = 0; col < dGridN; col++) {
        const gi = row * dGridN + col;
        if (!dRecomputed[gi] &&
            !(col > 0 && dRecomputed[gi - 1]) && !(col < dGridN - 1 && dRecomputed[gi + 1]) &&
            !(row > 0 && dRecomputed[gi - dGridN]) && !(row < dGridN - 1 && dRecomputed[gi + dGridN])) continue;
        const cL = Math.max(0, col - 1);
        const cR = Math.min(dGridN - 1, col + 1);
        const rD = Math.max(0, row - 1);
        const rU = Math.min(dGridN - 1, row + 1);
        const dhdx = (dHeights[dIndexGrid[row * dGridN + cR]] - dHeights[dIndexGrid[row * dGridN + cL]]) /
          ((cR - cL) * detailStep);
        const dhdz = (dHeights[dIndexGrid[rU * dGridN + col]] - dHeights[dIndexGrid[rD * dGridN + col]]) /
          ((rU - rD) * detailStep);
        const invN = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
        const i = dIndexGrid[gi];
        dNorArr[i * 3] = -dhdx * invN;
        dNorArr[i * 3 + 1] = invN;
        dNorArr[i * 3 + 2] = -dhdz * invN;
      }
    }
    dPos.needsUpdate = true;
    dColAttr.needsUpdate = true;
    dNorAttr.needsUpdate = true;
  };
  rebuildDetailPatchHeights(maskOriginX, maskOriginZ);

  const detailMesh = new Mesh(detailGeo, detailSnowMat);
  detailMesh.position.set(maskOriginX, 0, maskOriginZ);
  detailMesh.frustumCulled = false;
  detailMesh.receiveShadow = true;
  detailMesh.name = 'SnowInteractivePatch';
  group.add(detailMesh);

  // 3C. Analytic corridor ribbons: every road/trail gets a ribbon following
  // the exact terrain height, so corridors stay crisp and at the right height
  // at any distance (the coarse world mesh is depressed underneath, 3A).
  // Cross-section: snow skirt (dropped) / shoulder / centre / shoulder / skirt.
  // Ribbon sits 3 cm below the detail patch, which covers the near field.
  {
    const rPos: number[] = [];
    const rCol: number[] = [];
    const rIdx: number[] = [];
    const pushVert = (x: number, z: number, drop: number): void => {
      sampleSnowTerrain(x, z, tmpInfo);
      rPos.push(x, tmpInfo.h - 0.03 - drop, z);
      rCol.push(Math.min(1, tmpInfo.sink / 0.24), tmpInfo.wRock, tmpInfo.wIce);
    };
    const addRibbon = (pts: Array<[number, number]>, halfW: number, closed: boolean): void => {
      const base = rPos.length / 3;
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const pPrev = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)];
        const pNext = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
        let tx = pNext[0] - pPrev[0];
        let tz = pNext[1] - pPrev[1];
        const tl = Math.hypot(tx, tz) || 1;
        tx /= tl; tz /= tl;
        const nx = -tz;
        const nz = tx;
        pushVert(p[0] - nx * (halfW + 4.5), p[1] - nz * (halfW + 4.5), 1.7);
        pushVert(p[0] - nx * halfW, p[1] - nz * halfW, 0);
        pushVert(p[0], p[1], 0);
        pushVert(p[0] + nx * halfW, p[1] + nz * halfW, 0);
        pushVert(p[0] + nx * (halfW + 4.5), p[1] + nz * (halfW + 4.5), 1.7);
      }
      const quads = closed ? n : n - 1;
      for (let i = 0; i < quads; i++) {
        const a = base + i * 5;
        const b = base + ((i + 1) % n) * 5;
        for (let k = 0; k < 4; k++) {
          rIdx.push(a + k, a + k + 1, b + k, b + k, a + k + 1, b + k + 1);
        }
      }
    };
    // Central highway + east-west pass
    const hwPts: Array<[number, number]> = [];
    for (let z = -2750; z <= 2750; z += 12.5) hwPts.push([0, z]);
    addRibbon(hwPts, 9.2, false);
    const ewPts: Array<[number, number]> = [];
    for (let x = -2650; x <= 2650; x += 12.5) ewPts.push([x, Math.sin(x * 0.0042) * 120]);
    addRibbon(ewPts, 8.4, false);
    // Ring on its true axis r(theta) = 1/sqrt((cos/rx)^2 + (sin/rz)^2)
    const ringPts: Array<[number, number]> = [];
    for (let a = 0; a < Math.PI * 2; a += 0.005) {
      const rx = 2280 + Math.sin(a * 3 + 0.5) * 170 + Math.cos(a * 2 - 0.3) * 90;
      const rz = 2480 + Math.cos(a * 3 - 0.6) * 140;
      const r = 1 / Math.sqrt((Math.cos(a) / rx) ** 2 + (Math.sin(a) / rz) ** 2);
      ringPts.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    addRibbon(ringPts, 9.0, true);
    // Asphalt + packed segments
    const segRibbon = (s: readonly [number, number, number, number, number], extra: number): void => {
      const len = Math.hypot(s[2] - s[0], s[3] - s[1]);
      const steps = Math.max(2, Math.ceil(len / 10));
      const pts: Array<[number, number]> = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        pts.push([s[0] + (s[2] - s[0]) * t, s[1] + (s[3] - s[1]) * t]);
      }
      addRibbon(pts, s[4] + extra, false);
    };
    for (const s of ASPHALT_SEGMENTS) segRibbon(s, 3.0);
    for (const s of PACKED_SEGMENTS) segRibbon(s, 3.2);
    // Plaza apron grid with dropped outer ring
    {
      const base = rPos.length / 3;
      const GX = 9;
      for (let j = 0; j < GX; j++) {
        for (let i = 0; i < GX; i++) {
          const x = -30 + i * 7.5;
          const z = -132 + j * 7.5;
          const edge = i === 0 || j === 0 || i === GX - 1 || j === GX - 1;
          pushVert(x, z, edge ? 1.7 : 0);
        }
      }
      for (let j = 0; j < GX - 1; j++) {
        for (let i = 0; i < GX - 1; i++) {
          const a = base + j * GX + i;
          rIdx.push(a, a + GX, a + 1, a + 1, a + GX, a + GX + 1);
        }
      }
    }
    const ribbonGeo = trackGeo(new BufferGeometry());
    ribbonGeo.setAttribute('position', new Float32BufferAttribute(rPos, 3));
    ribbonGeo.setAttribute('color', new Float32BufferAttribute(rCol, 3));
    ribbonGeo.setIndex(rIdx);
    ribbonGeo.computeVertexNormals();
    const ribbonMesh = new Mesh(ribbonGeo, baseTerrainMat);
    ribbonMesh.receiveShadow = true;
    ribbonMesh.name = 'SnowCorridorRibbons';
    group.add(ribbonMesh);
  }

  // ------------------------------------------------------------------ 4. Open-World Props (chunked InstancedMesh, frustum-culled per 850 m cell)
  const rand = mulberry32(202612);
  const boxRows: number[][] = [];
  const addBox = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw: number, mu: number) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const ex = Math.abs(c) * hx + Math.abs(s) * hz;
    const ez = Math.abs(s) * hx + Math.abs(c) * hz;
    boxRows.push([cx, cy, cz, hx, hy, hz, c, s, mu, cx - ex, cx + ex, cz - ez, cz + ez]);
  };

  const dummyP = new Vector3();
  const dummyQ = new Quaternion();
  const dummyS = new Vector3();
  const dummyE = new Euler();
  const makeMatrix = (x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number): Matrix4 => {
    const m = new Matrix4();
    dummyP.set(x, y, z);
    dummyE.set(0, yaw, 0);
    dummyQ.setFromEuler(dummyE);
    dummyS.set(sx, sy, sz);
    m.compose(dummyP, dummyQ, dummyS);
    return m;
  };

  /**
   * InstancedMesh split into 425 m spatial buckets (was 850 m: a bucket's
   * bounding sphere is ~600 m across, so nearly every bucket intersected
   * the frustum from anywhere in the valley). Each bucket also registers
   * for distance culling: small props (poles, banks, lamps...) are
   * sub-pixel long before the fog hides them, so buckets beyond viewDist
   * from the camera are switched off in update() (throttled, zero-GC).
   */
  interface SnowChunk { mesh: InstancedMesh; cx: number; cz: number; viewDist: number }
  const snowChunks: SnowChunk[] = [];
  const addChunkedInstanced = (
    geo: BufferGeometry,
    mat: Material,
    matrices: Matrix4[],
    castShadow: boolean,
    viewDist: number,
    colors?: Color[],
  ): number => {
    const CELL = 425;
    const buckets = new Map<string, number[]>();
    for (let i = 0; i < matrices.length; i++) {
      const e = matrices[i].elements;
      const key = `${Math.floor((e[12] + 4200) / CELL)}:${Math.floor((e[14] + 4200) / CELL)}`;
      const arr = buckets.get(key);
      if (arr) arr.push(i); else buckets.set(key, [i]);
    }
    let draws = 0;
    buckets.forEach((idxs, key) => {
      const inst = new InstancedMesh(geo, mat, idxs.length);
      inst.castShadow = castShadow;
      inst.receiveShadow = true;
      for (let j = 0; j < idxs.length; j++) {
        inst.setMatrixAt(j, matrices[idxs[j]]);
        if (colors) inst.setColorAt(j, colors[idxs[j]]);
      }
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.computeBoundingSphere();
      group.add(inst);
      const sep = key.indexOf(':');
      const cellX = Number(key.slice(0, sep));
      const cellZ = Number(key.slice(sep + 1));
      snowChunks.push({
        mesh: inst,
        cx: cellX * CELL - 4200 + CELL * 0.5,
        cz: cellZ * CELL - 4200 + CELL * 0.5,
        viewDist,
      });
      draws++;
    });
    return draws;
  };

  /** Merge simple geometries into one vertex-colored geometry (one material, one draw per chunk). */
  const mergeColored = (
    parts: Array<{ geo: BufferGeometry; color: number; matrix?: Matrix4 }>,
  ): BufferGeometry => {
    let vCount = 0;
    let iCount = 0;
    for (const part of parts) {
      vCount += part.geo.getAttribute('position').count;
      iCount += part.geo.getIndex() ? part.geo.getIndex()!.count : part.geo.getAttribute('position').count;
    }
    const pos = new Float32Array(vCount * 3);
    const nor = new Float32Array(vCount * 3);
    const col = new Float32Array(vCount * 3);
    const idx = new Uint32Array(iCount);
    const cTmp = new Color();
    const vTmp = new Vector3();
    const nTmp = new Vector3();
    const nMat = new Matrix4();
    let vOff = 0;
    let iOff = 0;
    for (const part of parts) {
      const g = part.geo;
      const gp = g.getAttribute('position');
      const gn = g.getAttribute('normal');
      cTmp.setHex(part.color);
      if (part.matrix) nMat.copy(part.matrix).invert().transpose();
      for (let i = 0; i < gp.count; i++) {
        vTmp.fromBufferAttribute(gp, i);
        nTmp.fromBufferAttribute(gn, i);
        if (part.matrix) {
          vTmp.applyMatrix4(part.matrix);
          nTmp.applyMatrix4(nMat).normalize();
        }
        pos.set([vTmp.x, vTmp.y, vTmp.z], (vOff + i) * 3);
        nor.set([nTmp.x, nTmp.y, nTmp.z], (vOff + i) * 3);
        col.set([cTmp.r, cTmp.g, cTmp.b], (vOff + i) * 3);
      }
      const gi = g.getIndex();
      if (gi) {
        for (let i = 0; i < gi.count; i++) idx[iOff + i] = gi.getX(i) + vOff;
        iOff += gi.count;
      } else {
        for (let i = 0; i < gp.count; i++) idx[iOff + i] = i + vOff;
        iOff += gp.count;
      }
      vOff += gp.count;
    }
    const out = new BufferGeometry();
    out.setAttribute('position', new Float32BufferAttribute(pos, 3));
    out.setAttribute('normal', new Float32BufferAttribute(nor, 3));
    out.setAttribute('color', new Float32BufferAttribute(col, 3));
    out.setIndex(new BufferAttribute(idx, 1));
    return out;
  };

  // House spots decided first so trees/boulders can keep clear of them
  // (a pine used to spawn inside an avenue house).
  const houseSpots: Array<[number, number, number]> = [];
  for (const hx of [665, 735, 825, 895]) {
    for (const hz of [-705, -665, -585, -545, -462]) {
      if (rand() < 0.22) continue;
      if (hx === 735 && hz === -665) continue; // church tower spot
      houseSpots.push([hx + (rand() - 0.5) * 8, hz + (rand() - 0.5) * 6, hz < -620 ? 0 : Math.PI]);
    }
  }
  for (let hx = 190; hx <= 560; hx += 74) {
    if (rand() < 0.25) continue;
    houseSpots.push([hx, -648, 0]);
    if (rand() < 0.4) houseSpots.push([hx + 34, -592, Math.PI]);
  }
  houseSpots.push([-772, 612, -0.7]); // frozen-lake hut
  // Outer hamlets (southwest / northeast): chalets along the new avenues so
  // the far valley reads inhabited from the ring road, not empty.
  for (const [cx, cz] of [[-1680, -1880], [1700, 1960]] as const) {
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const rr = 70 + (i % 3) * 55;
      houseSpots.push([cx + Math.cos(a) * rr, cz + Math.sin(a) * rr * 0.8, -a + Math.PI / 2]);
    }
    houseSpots.push([cx, cz, 0.4]);
  }
  houseSpots.push([-1880, 1420, -0.7]); // mirror-lake hut

  const clearOfRoutes = (x: number, z: number, margin: number): boolean => {
    sampleSnowTerrain(x, z, tmpInfo);
    if (tmpInfo.wRoad > 0.01 || tmpInfo.wPacked > 0.01 || tmpInfo.wIce > 0.02) return false;
    if (Math.abs(x) < 10 + margin && Math.abs(z) < 2770) return false;
    if (Math.abs(z - Math.sin(x * 0.0042) * 120) < 9 + margin && Math.abs(x) < 2670) return false;
    if (alpineLoopDist(x, z) < 12 + margin) return false;
    if (Math.hypot(x, z + 102) < 42 + margin) return false;
    for (let i = 0; i < houseSpots.length; i++) {
      const dx = x - houseSpots[i][0];
      const dz = z - houseSpots[i][1];
      if (dx * dx + dz * dz < 256) return false;
    }
    return true;
  };

  // 4A. Pine forest: clustered distribution across the whole valley (chunked, 2 draws/chunk)
  const trunkGeo = trackGeo(new CylinderGeometry(0.14, 0.36, 4.2, 7));
  trunkGeo.translate(0, 2.1, 0);
  const pineGeos = createRealisticPineGeometries();
  const treeCrownGeo = trackGeo(mergeColored([
    { geo: pineGeos.foliageGeo, color: 0x182b20 },
    { geo: pineGeos.snowGeo, color: 0xe6eff8 },
  ]));
  const trunkMat = trackMat(new MeshStandardMaterial({ color: 0x2f241c, roughness: 0.95, metalness: 0.0 }));
  const crownMat = trackMat(new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0 }));

  const treeTarget = lowSpec ? 1100 : 2300;
  const treeMatrices: Matrix4[] = [];
  for (let tries = 0; tries < treeTarget * 7 && treeMatrices.length < treeTarget; tries++) {
    const tx = (rand() - 0.5) * 5800;
    const tz = (rand() - 0.5) * 5800;
    if (Math.hypot(tx, tz) > 2880) continue;
    // Forest clustering: dense woods in noise bands, open meadows elsewhere
    const cluster =
      0.5 + 0.5 * Math.sin(tx * 0.0021 + Math.sin(tz * 0.0017) * 2.4) *
      Math.cos(tz * 0.0019 - Math.sin(tx * 0.0013) * 2.0);
    const nearForestPoi =
      Math.hypot(tx - 1100, tz - 60) < 420 || Math.hypot(tx + 1150, tz + 180) < 420 ||
      Math.hypot(tx + 520, tz - 1150) < 380 ||
      Math.hypot(tx + 2050, tz - 1650) < 520 || Math.hypot(tx - 1850, tz + 1750) < 520 ||
      Math.hypot(tx + 1680, tz + 1880) < 480 || Math.hypot(tx - 1700, tz - 1960) < 480;
    if (!nearForestPoi && rand() > 0.18 + cluster * 0.82) continue;
    if (!clearOfRoutes(tx, tz, 5)) continue;
    if (ellipseMask(tx, tz, 780, -620, 300, 260, 0.2) > 0.05) continue; // village clearing
    if (Math.abs(tx - 350) < 70 && tz > 820 && tz < 1120) continue; // ramp corridor
    const sc = 0.85 + rand() * 1.15;
    treeMatrices.push(makeMatrix(tx, tmpInfo.h - 0.25, tz, rand() * Math.PI * 2, sc, sc * (0.9 + rand() * 0.35), sc));
    addBox(tx, tmpInfo.h + 1.8 * sc, tz, 0.38 * sc, 2.0 * sc, 0.38 * sc, 0, 0.75);
  }
  addChunkedInstanced(trunkGeo, trunkMat, treeMatrices, false, 3000);
  addChunkedInstanced(treeCrownGeo, crownMat, treeMatrices, !lowSpec, 3000);

  // 4B. Snow guide poles along the central highway + east-west pass
  const poleGeo = trackGeo(new CylinderGeometry(0.045, 0.045, 1.5, 6));
  poleGeo.translate(0, 0.75, 0);
  const poleMat = trackMat(new MeshStandardMaterial({ color: 0xf97316, roughness: 0.45, metalness: 0.1 }));
  const poleMats: Matrix4[] = [];
  for (let z = -2720; z <= 2720; z += 72) {
    if (z > -140 && z < -64) continue;
    for (const side of [-1, 1]) {
      sampleSnowTerrain(side * 8.2, z, tmpInfo);
      poleMats.push(makeMatrix(side * 8.2, tmpInfo.h - 0.1, z, 0, 1, 1, 1));
    }
  }
  for (let x = -2620; x <= 2620; x += 72) {
    if (Math.abs(x) < 30) continue;
    const cz = Math.sin(x * 0.0042) * 120;
    for (const side of [-1, 1]) {
      sampleSnowTerrain(x, cz + side * 7.6, tmpInfo);
      poleMats.push(makeMatrix(x, tmpInfo.h - 0.1, cz + side * 7.6, 0, 1, 1, 1));
    }
  }
  addChunkedInstanced(poleGeo, poleMat, poleMats, false, 1300);

  // 4C. Snow banks (congères) framing the asphalt network: soft visual mounds, no rigid
  // colliders — leaving the road means deep snow grip + sink, so they slow you, not wall you.
  // Sculpted drift: icosahedron vertices displaced by a position hash
  // (consistent across duplicated verts) + flat shading, so banks read as
  // wind-packed snow mounds instead of smooth flat discs. Same tri count.
  const bankGeo = trackGeo(new IcosahedronGeometry(1.0, 1));
  {
    const bp = bankGeo.getAttribute('position');
    for (let i = 0; i < bp.count; i++) {
      const vx = bp.getX(i), vy = bp.getY(i), vz = bp.getZ(i);
      const n = 0.82 +
        snowValueNoise(vx * 1.7 + 4.2, vz * 1.7 + vy * 1.3) * 0.16 +
        snowValueNoise(vz * 3.1 - 2.7, vx * 3.1 + vy * 2.2) * 0.08;
      bp.setXYZ(i, vx * n, vy * n, vz * n);
    }
    bankGeo.computeVertexNormals();
  }
  const bankMat = trackMat(new MeshStandardMaterial({
    color: 0xffffff, roughness: 0.92, metalness: 0.0, flatShading: true,
  }));
  const bankMats: Matrix4[] = [];
  const bankColors: Color[] = [];
  const addBank = (x: number, z: number, yaw: number) => {
    sampleSnowTerrain(x, z, tmpInfo);
    if (tmpInfo.wRoad > 0.35 || tmpInfo.wIce > 0.1) return;
    const sc = 0.85 + rand() * 0.55;
    bankMats.push(makeMatrix(
      x, tmpInfo.h - 0.22, z,
      yaw + (rand() - 0.5) * 0.35,
      (1.05 + rand() * 0.45) * sc, (0.72 + rand() * 0.3) * sc, (2.9 + rand() * 1.1) * sc,
    ));
    const tint = 0.88 + rand() * 0.12;
    bankColors.push(new Color(tint * 0.93, tint * 0.96, tint));
  };
  for (let z = -2720; z <= 2720; z += 24) {
    if (z > -150 && z < -54) continue;
    if (Math.abs(z) < 20 || Math.abs(z + 620) < 20 || Math.abs(z - 430) < 20) continue;
    addBank(-8.6, z + rand() * 6, 0);
    addBank(8.6, z + rand() * 6, 0);
  }
  for (let x = -2632; x <= 2632; x += 24) {
    if (Math.abs(x) < 20) continue;
    const cz = Math.sin(x * 0.0042) * 120;
    const yaw = Math.atan2(Math.cos(x * 0.0042) * 0.504, 1);
    addBank(x, cz - 8.0, Math.PI / 2 - yaw);
    addBank(x, cz + 8.0, Math.PI / 2 - yaw);
  }
  for (let a = 0; a < Math.PI * 2; a += 26 / 2380) {
    // Banks on the TRUE ring axis (the parametric ellipse point drifts up to
    // 13.5 m off-axis, which put banks on the road or far from it).
    const rx = 2280 + Math.sin(a * 3 + 0.5) * 170 + Math.cos(a * 2 - 0.3) * 90;
    const rz = 2480 + Math.cos(a * 3 - 0.6) * 140;
    const rAxis = 1 / Math.sqrt((Math.cos(a) / rx) ** 2 + (Math.sin(a) / rz) ** 2);
    const px = Math.cos(a) * rAxis;
    const pz = Math.sin(a) * rAxis;
    if (Math.abs(px) < 26 || Math.abs(pz - Math.sin(px * 0.0042) * 120) < 26) continue;
    const inv = 1 / Math.max(1, Math.hypot(px, pz));
    addBank(px + px * inv * 8.2, pz + pz * inv * 8.2, -a);
    addBank(px - px * inv * 8.2, pz - pz * inv * 8.2, -a);
  }
  addChunkedInstanced(bankGeo, bankMat, bankMats, false, 1600, bankColors);

  // 4D. Alpine boulders across valley + foothills
  const boulderGeo = trackGeo(createAlpineBoulderGeometry());
  const boulderMat = trackMat(
    new MeshStandardMaterial({
      color: 0xd8e0e8,
      map: rockPack.map,
      normalMap: rockPack.normalMap,
      roughness: 0.90,
      metalness: 0.04,
    }),
  );
  const boulderMatrices: Matrix4[] = [];
  const boulderTarget = lowSpec ? 180 : 360;
  for (let tries = 0; tries < boulderTarget * 6 && boulderMatrices.length < boulderTarget; tries++) {
    const bx = (rand() - 0.5) * 6200;
    const bz = (rand() - 0.5) * 6200;
    if (Math.hypot(bx, bz) > 3120) continue;
    if (!clearOfRoutes(bx, bz, 9)) continue;
    if (ellipseMask(bx, bz, 780, -620, 300, 260, 0.2) > 0.05) continue;
    const sc = 1.4 + rand() * 3.4;
    const yaw = rand() * Math.PI * 2;
    boulderMatrices.push(makeMatrix(bx, tmpInfo.h + sc * 0.25, bz, yaw, sc * 1.1, sc * 0.72, sc));
    // Collider close to the visual silhouette (was ~1.4 m inside big rocks).
    addBox(bx, tmpInfo.h + sc * 0.3, bz, sc * 0.92, sc * 0.55, sc * 0.88, yaw, 0.8);
  }
  addChunkedInstanced(boulderGeo, boulderMat, boulderMatrices, false, 2400);

  // 4E. Village: instanced chalets (merged walls+roof, per-instance tint), warm windows,
  // street lamps (emissive only, zero dynamic lights), church tower. Colliders per house.
  const houseGeo = trackGeo(mergeColored([
    { geo: new BoxGeometry(10, 5, 8).translate(0, 2.5, 0), color: 0xf3ead9 },
    { geo: new ConeGeometry(7.4, 3.6, 4).rotateY(Math.PI / 4).scale(1, 1, 0.82).translate(0, 6.8, 0), color: 0x5b3a2e },
    { geo: new ConeGeometry(7.55, 1.1, 4).rotateY(Math.PI / 4).scale(1, 1, 0.82).translate(0, 8.15, 0), color: 0xeef4fa },
  ]));
  const houseMat = trackMat(new MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.0 }));
  const houseMats: Matrix4[] = [];
  const houseTints: Color[] = [];
  const windowMats: Matrix4[] = [];
  const windowColors: Color[] = [];
  for (const [hx, hz, yaw] of houseSpots) {
    sampleSnowTerrain(hx, hz, tmpInfo);
    const sc = 0.85 + rand() * 0.45;
    houseMats.push(makeMatrix(hx, tmpInfo.h - 0.15, hz, yaw, sc, sc, sc));
    const tint = 0.82 + rand() * 0.3;
    houseTints.push(new Color(tint, tint * (0.94 + rand() * 0.08), tint * (0.88 + rand() * 0.1)));
    addBox(hx, tmpInfo.h + 2.6 * sc, hz, 5.1 * sc, 2.8 * sc, 4.1 * sc, yaw, 0.8);
    // Warm windows on the street-facing facade
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    const rxv = Math.cos(yaw);
    const rzv = -Math.sin(yaw);
    for (const off of [-3.1, -1.05, 1.05, 3.1]) {
      const wx = hx + fx * 4.06 * sc + rxv * off * sc;
      const wz = hz + fz * 4.06 * sc + rzv * off * sc;
      windowMats.push(makeMatrix(wx, tmpInfo.h + 2.7 * sc, wz, yaw, 1, 1, 1));
      windowColors.push(new Color(1.0, 0.72 + rand() * 0.18, 0.34));
    }
  }
  addChunkedInstanced(houseGeo, houseMat, houseMats, !lowSpec, 3000, houseTints);
  const windowGeo = trackGeo(new PlaneGeometry(1.15, 1.35));
  const windowMat = trackMat(new MeshBasicMaterial({ color: 0xffffff }));
  addChunkedInstanced(windowGeo, windowMat, windowMats, false, 1800, windowColors);

  // Church tower + spire at the village centre
  const towerGeo = trackGeo(mergeColored([
    { geo: new BoxGeometry(6, 17, 6).translate(0, 8.5, 0), color: 0xe9dfca },
    { geo: new ConeGeometry(4.6, 7, 4).rotateY(Math.PI / 4).translate(0, 20.5, 0), color: 0x3d4a56 },
    { geo: new ConeGeometry(4.75, 1.4, 4).rotateY(Math.PI / 4).translate(0, 18.6, 0), color: 0xeef4fa },
  ]));
  sampleSnowTerrain(735, -665, tmpInfo);
  const tower = new Mesh(towerGeo, houseMat);
  tower.position.set(735, tmpInfo.h - 0.15, -665);
  tower.castShadow = !lowSpec;
  tower.receiveShadow = true;
  group.add(tower);
  addBox(735, tmpInfo.h + 8.5, -665, 3.1, 8.8, 3.1, 0, 0.8);

  // Street lamps: village streets + avenue + plaza (emissive heads, no dynamic lights)
  const lampPoleGeo = trackGeo(new CylinderGeometry(0.07, 0.09, 5.6, 6).translate(0, 2.8, 0));
  const lampPoleMat = trackMat(new MeshStandardMaterial({ color: 0x2c343c, roughness: 0.6, metalness: 0.4 }));
  // Globe: shaded sphere with warm emissive + dark cap/finial. The old
  // unlit icosahedron read as a flat orange disc from every angle.
  const lampHeadGeo = trackGeo(new SphereGeometry(0.34, 18, 12));
  const lampHeadMat = trackMat(new MeshStandardMaterial({
    color: 0xffe6bd, emissive: 0xffb45e, emissiveIntensity: 1.6,
    roughness: 0.35, metalness: 0.0,
  }));
  const lampCapGeo = trackGeo(new ConeGeometry(0.46, 0.34, 10).translate(0, 0.17, 0));
  const lampMats: Matrix4[] = [];
  const lampHeadMats: Matrix4[] = [];
  const lampCapMats: Matrix4[] = [];
  const addLamp = (x: number, z: number) => {
    sampleSnowTerrain(x, z, tmpInfo);
    lampMats.push(makeMatrix(x, tmpInfo.h - 0.05, z, 0, 1, 1, 1));
    lampHeadMats.push(makeMatrix(x, tmpInfo.h + 5.68, z, 0, 1, 1, 1));
    lampCapMats.push(makeMatrix(x, tmpInfo.h + 5.98, z, 0, 1, 1, 1));
    addBox(x, tmpInfo.h + 2.8, z, 0.14, 2.8, 0.14, 0, 0.6);
  };
  for (let x = 60; x <= 920; x += 86) { addLamp(x, -611); addLamp(x + 43, -629); }
  for (const sx of [620, 780, 940]) {
    for (let z = -760; z <= -480; z += 70) {
      if (Math.abs(z + 620) < 14) continue; // not in the avenue junction
      addLamp(sx + 7.5, z);
    }
  }
  for (let a = 0; a < Math.PI * 2; a += Math.PI / 5) addLamp(Math.cos(a) * 30, -102 + Math.sin(a) * 30);
  addChunkedInstanced(lampPoleGeo, lampPoleMat, lampMats, false, 1600);
  addChunkedInstanced(lampHeadGeo, lampHeadMat, lampHeadMats, false, 1800);
  addChunkedInstanced(lampCapGeo, lampPoleMat, lampCapMats, false, 1600);

  // Frozen-lake dock: wooden deck on the flat ice (h = -3.2 under the whole
  // 26 m, verified analytically) with a pair of posts every ~4.3 m sunk
  // 0.6 m into the ice + longitudinal side beams. It used to have only 4
  // end posts, so the middle 22 m read as a floating plank.
  const dockParts: Array<{ geo: BufferGeometry; color: number }> = [
    { geo: new BoxGeometry(2.6, 0.22, 26).translate(0, 0.55, 0), color: 0x6e5138 },
    { geo: new BoxGeometry(0.18, 0.3, 25.6).translate(-1.12, 0.3, 0), color: 0x5d4630 },
    { geo: new BoxGeometry(0.18, 0.3, 25.6).translate(1.12, 0.3, 0), color: 0x5d4630 },
  ];
  for (let pz = -12; pz <= 12.01; pz += 4.8) {
    dockParts.push({ geo: new BoxGeometry(0.26, 1.5, 0.26).translate(-1.12, -0.15, pz), color: 0x54402c });
    dockParts.push({ geo: new BoxGeometry(0.26, 1.5, 0.26).translate(1.12, -0.15, pz), color: 0x54402c });
    dockParts.push({ geo: new BoxGeometry(2.5, 0.16, 0.2).translate(0, 0.18, pz), color: 0x5d4630 });
  }
  const dockGeo = trackGeo(mergeColored(dockParts));
  const dock = new Mesh(dockGeo, houseMat);
  sampleSnowTerrain(-800, 655, tmpInfo);
  dock.position.set(-800, tmpInfo.h, 655);
  dock.rotation.y = -0.65;
  dock.receiveShadow = true;
  group.add(dock);
  addBox(-800, tmpInfo.h + 0.3, 655, 1.3, 0.35, 13, -0.65, 0.6);

  // 4F. Ice tunnel over the central highway (north), icicles + side colliders only
  const tunnelGeo = trackGeo(
    new CylinderGeometry(11.5, 11.5, 54, 28, 1, true, 0, Math.PI)
      .rotateX(Math.PI / 2)
      .rotateZ(Math.PI / 2),
  );
  const tunnelMat = trackMat(new MeshStandardMaterial({
    color: 0xa8d8ec, roughness: 0.16, metalness: 0.05,
    transparent: true, opacity: 0.62, side: 2, // DoubleSide
  }));
  sampleSnowTerrain(0, 1280, tmpInfo);
  const tunnelBaseY = tmpInfo.h - 1.2; // feet buried both sides (terrain differs at +-11.5 m)
  const tunnel = new Mesh(tunnelGeo, tunnelMat);
  tunnel.position.set(0, tunnelBaseY, 1280);
  group.add(tunnel);
  const ribGeo = trackGeo(new TorusGeometry(11.5, 0.38, 6, 28, Math.PI));
  const ribMat = trackMat(new MeshStandardMaterial({ color: 0xd8f0fa, roughness: 0.3, metalness: 0.05 }));
  for (const dz of [-26, -13, 0, 13, 26]) {
    const rib = new Mesh(ribGeo, ribMat);
    rib.position.set(0, tunnelBaseY, 1280 + dz);
    group.add(rib);
  }
  // Stepped side colliders following the arch (no invisible wall in the air).
  for (const side of [-1, 1]) {
    addBox(side * 11.8, tmpInfo.h + 1.25, 1280, 0.8, 1.25, 27, 0, 0.4);
    addBox(side * 11.0, tmpInfo.h + 3.75, 1280, 0.8, 1.25, 27, 0, 0.4);
    addBox(side * 9.4, tmpInfo.h + 6.5, 1280, 0.8, 1.5, 27, 0, 0.4);
  }
  const icicleGeo = trackGeo(new ConeGeometry(0.22, 1.7, 6).rotateX(Math.PI));
  const icicleMats: Matrix4[] = [];
  for (let z = 1256; z <= 1304; z += 6) {
    for (const side of [-1, 1]) {
      const ix = side * (8.6 + rand() * 1.6);
      const iy = tmpInfo.h + Math.sqrt(Math.max(1, 11.5 * 11.5 - ix * ix)) - 1.1;
      icicleMats.push(makeMatrix(ix, iy, z + rand() * 3, 0, 1, 0.7 + rand() * 0.9, 1));
    }
  }
  addChunkedInstanced(icicleGeo, ribMat, icicleMats, false, 1200);

  // 4G. Glacier ice blocks + snow-ramp marker flags
  const iceBlockGeo = trackGeo(new BoxGeometry(1, 1, 1));
  const iceBlockMat = trackMat(new MeshStandardMaterial({
    color: 0x9fd2e8, roughness: 0.22, metalness: 0.05, transparent: true, opacity: 0.88,
  }));
  const iceBlockMats: Matrix4[] = [];
  for (let i = 0; i < (lowSpec ? 26 : 52); i++) {
    const bx = 1260 + (rand() - 0.5) * 560;
    const bz = 1080 + (rand() - 0.5) * 440;
    // Ice blocks belong ON the glacier sheet: only keep them off roads/trails
    // (clearOfRoutes also rejects ice, which banished them to the periphery).
    sampleSnowTerrain(bx, bz, tmpInfo);
    if (tmpInfo.wRoad > 0.01 || tmpInfo.wPacked > 0.01) continue;
    if (alpineLoopDist(bx, bz) < 18) continue;
    const sc = 1.6 + rand() * 4.2;
    const yaw = rand() * Math.PI * 2;
    iceBlockMats.push(makeMatrix(bx, tmpInfo.h + sc * 0.28, bz, yaw, sc, sc * 0.75, sc * 0.85));
    addBox(bx, tmpInfo.h + sc * 0.3, bz, sc * 0.52, sc * 0.42, sc * 0.45, yaw, 0.3);
  }
  addChunkedInstanced(iceBlockGeo, iceBlockMat, iceBlockMats, false, 2400);

  const flagMats: Matrix4[] = [];
  for (let z = 872; z <= 1036; z += 24) {
    for (const side of [-1, 1]) {
      sampleSnowTerrain(350 + side * 15, z, tmpInfo);
      flagMats.push(makeMatrix(350 + side * 15, tmpInfo.h - 0.05, z, 0, 2.2, 2.2, 2.2));
    }
  }
  addChunkedInstanced(poleGeo, poleMat, flagMats, false, 1300);

  // 4H. Destination signs at the main junctions (canvas-textured boards, instanced posts).
  // Compass convention (right-handed world): +Z = north, -X = east, +X = west.
  // Driving north, east (Frozen Lake, x<0) is on the RIGHT and west
  // (Village, x>0) on the LEFT — arrows and East/West labels follow that,
  // and the overhead map (north up, east right) agrees. Yaw faces the
  // approaching traffic (northbound signs face south, yaw ~ PI).
  const signDefs: Array<[number, number, number, string]> = [
    [11, -70, Math.PI + 0.35, 'Frozen Lake  →  ·  Glacier'],
    [11, -600, Math.PI + 0.35, '←  Village'],
    [-11, 430, Math.PI - 0.35, 'Frozen Lake  →'],
    [11, 600, Math.PI + 0.35, 'Snow Ramp  ·  Glacier'],
    [11, 1180, Math.PI + 0.35, 'Ice Tunnel  ·  Glacier Pass'],
    [-1080, 132, 2.9, 'Pine Forest (East)'],
    [1080, -132, 0.25, 'Pine Forest (West)'],
    [760, -452, 3.0, 'Glacier Pass  ↑'],
    [11, -1720, Math.PI + 0.35, '←  Southwest Hamlet'],
    [11, 1920, Math.PI + 0.35, 'Northeast Hamlet  →'],
    [-11, 2380, Math.PI - 0.35, 'Mirror Lake  →'],
    [11, -2320, Math.PI + 0.35, 'East Powder  ←'], 
  ];
  const signPostMats: Matrix4[] = [];
  for (const [sx, sz, yaw, text] of signDefs) {
    const cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 112;
    const ctx = cv.getContext('2d')!;
    ctx.fillStyle = '#274b63';
    ctx.fillRect(0, 0, 512, 112);
    ctx.strokeStyle = '#e8f2f8';
    ctx.lineWidth = 6;
    ctx.strokeRect(6, 6, 500, 100);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 44px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 58, 480);
    const tex = trackTex(new CanvasTexture(cv));
    tex.anisotropy = 4;
    tex.colorSpace = 'srgb';
    const boardGeo = trackGeo(new PlaneGeometry(5.2, 1.14));
    const boardMat = trackMat(new MeshStandardMaterial({ map: tex, roughness: 0.6, metalness: 0.05 }));
    sampleSnowTerrain(sx, sz, tmpInfo);
    // Two back-to-back faces + dark core: a single DoubleSide plane shows
    // mirrored text from behind (the spawn sign was read from its back).
    const board = new Mesh(boardGeo, boardMat);
    board.position.set(sx, tmpInfo.h + 2.75, sz);
    board.rotation.y = yaw;
    group.add(board);
    const boardBack = new Mesh(boardGeo, boardMat);
    boardBack.position.set(
      sx - Math.sin(yaw) * 0.07, tmpInfo.h + 2.75, sz - Math.cos(yaw) * 0.07,
    );
    boardBack.rotation.y = yaw + Math.PI;
    group.add(boardBack);
    const coreGeo = trackGeo(new BoxGeometry(5.24, 1.18, 0.06));
    const core = new Mesh(coreGeo, lampPoleMat);
    core.position.set(
      sx - Math.sin(yaw) * 0.035, tmpInfo.h + 2.75, sz - Math.cos(yaw) * 0.035,
    );
    core.rotation.y = yaw;
    group.add(core);
    const px = Math.cos(yaw) * 1.9;
    const pz = -Math.sin(yaw) * 1.9;
    signPostMats.push(makeMatrix(sx - px, tmpInfo.h - 0.05, sz - pz, 0, 1.9, 1.9, 1.9));
    signPostMats.push(makeMatrix(sx + px, tmpInfo.h - 0.05, sz + pz, 0, 1.9, 1.9, 1.9));
    addBox(sx - px, tmpInfo.h + 1.4, sz - pz, 0.12, 1.4, 0.12, 0, 0.6);
    addBox(sx + px, tmpInfo.h + 1.4, sz + pz, 0.12, 1.4, 0.12, 0, 0.6);
  }
  addChunkedInstanced(poleGeo, lampPoleMat, signPostMats, false, 1600);

  // ------------------------------------------------------------------ 5. Pre-Allocated Ambient Snowfall Particles (zero-GC)
  const FLAKE_COUNT = lowSpec ? 420 : 900;
  const flakePos = new Float32Array(FLAKE_COUNT * 3);
  const flakeSpeed = new Float32Array(FLAKE_COUNT);
  for (let i = 0; i < FLAKE_COUNT; i++) {
    flakePos[i * 3] = (rand() - 0.5) * 70;
    flakePos[i * 3 + 1] = rand() * 28;
    flakePos[i * 3 + 2] = (rand() - 0.5) * 70;
    flakeSpeed[i] = 1.6 + rand() * 1.8;
  }
  const flakeGeo = trackGeo(new BufferGeometry());
  const flakePosAttr = new BufferAttribute(flakePos, 3);
  flakeGeo.setAttribute('position', flakePosAttr);
  const flakeMat = trackMat(
    new PointsMaterial({
      color: 0xffffff,
      size: 0.16,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    }),
  );
  const snowPoints = new Points(flakeGeo, flakeMat);
  snowPoints.frustumCulled = false;
  group.add(snowPoints);

  // Pooled snow spray kicked up by the tires on snow/ice (ring buffer, zero-GC)
  const SPRAY_COUNT = lowSpec ? 320 : 700;
  const sprayPos = new Float32Array(SPRAY_COUNT * 3);
  const sprayVel = new Float32Array(SPRAY_COUNT * 3);
  const sprayLife = new Float32Array(SPRAY_COUNT);
  for (let i = 0; i < SPRAY_COUNT; i++) sprayPos[i * 3 + 1] = -60;
  const sprayGeo = trackGeo(new BufferGeometry());
  const sprayPosAttr = new BufferAttribute(sprayPos, 3);
  sprayGeo.setAttribute('position', sprayPosAttr);
  const sprayMat = trackMat(
    new PointsMaterial({
      color: 0xf4f9ff,
      size: 0.34,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    }),
  );
  const sprayPoints = new Points(sprayGeo, sprayMat);
  sprayPoints.frustumCulled = false;
  group.add(sprayPoints);
  let sprayCursor = 0;
  let sprayAcc = 0;
  let prevChassisX = 0;
  let prevChassisZ = -102;
  let prevChassisValid = false;
  const sprayInfo: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wPacked: 0, wIce: 0, wPowder: 0, wRock: 0, sink: 0.2 };

  // ------------------------------------------------------------------ 6. Dynamic Snow-Clearing Wheel Stamping (Zero-GC)
  const stampWheelTrack = (x0: number, z0: number, x1: number, z1: number): void => {
    const px0 = (x0 - maskOriginX) * PIXELS_PER_METER + MASK_SIZE * 0.5;
    const py0 = (z0 - maskOriginZ) * PIXELS_PER_METER + MASK_SIZE * 0.5;
    const px1 = (x1 - maskOriginX) * PIXELS_PER_METER + MASK_SIZE * 0.5;
    const py1 = (z1 - maskOriginZ) * PIXELS_PER_METER + MASK_SIZE * 0.5;
    if (
      px1 < -12 || px1 > MASK_SIZE + 12 ||
      py1 < -12 || py1 > MASK_SIZE + 12
    ) return;

    // 1. Outer pushed snow berm (Green channel, crisp raised snow edges alongside each tire)
    maskCtx.globalCompositeOperation = 'lighter';
    maskCtx.lineCap = 'round';
    maskCtx.strokeStyle = 'rgba(0, 140, 0, 0.65)';
    maskCtx.lineWidth = 6.8;
    maskCtx.beginPath();
    maskCtx.moveTo(px0, py0);
    maskCtx.lineTo(px1, py1);
    maskCtx.stroke();

    // 2. Inner deep carved tire rut (Red channel, true ~0.38m tire width)
    maskCtx.strokeStyle = 'rgba(235, 0, 0, 0.95)';
    maskCtx.lineWidth = 3.6;
    maskCtx.beginPath();
    maskCtx.moveTo(px0, py0);
    maskCtx.lineTo(px1, py1);
    maskCtx.stroke();
    maskCtx.globalCompositeOperation = 'source-over';

    // Mirror into 128x128 CPU depth grid so tires physically sink into deep snow in `groundAt()`
    const gx = Math.round((x1 - maskOriginX) * PHYS_PPM + PHYS_GRID * 0.5);
    const gz = Math.round((z1 - maskOriginZ) * PHYS_PPM + PHYS_GRID * 0.5);
    if (gx >= 1 && gx < PHYS_GRID - 1 && gz >= 1 && gz < PHYS_GRID - 1) {
      const idx = gz * PHYS_GRID + gx;
      snowPhysDepth[idx] = 1.0;
      snowPhysDepth[idx - 1] = Math.max(snowPhysDepth[idx - 1], 0.65);
      snowPhysDepth[idx + 1] = Math.max(snowPhysDepth[idx + 1], 0.65);
      snowPhysDepth[idx - PHYS_GRID] = Math.max(snowPhysDepth[idx - PHYS_GRID], 0.65);
      snowPhysDepth[idx + PHYS_GRID] = Math.max(snowPhysDepth[idx + PHYS_GRID], 0.65);
    }
  };

  let snowTime = 0;
  let flakeAcc = 0;
  // Camera hint for chunk distance culling (EngineCore feeds the real
  // camera, incl. Free Cam / overhead map; defaults to the chassis).
  let viewX = 0;
  let viewZ = -102;
  let viewOverview = false;
  let viewFromHint = false;
  let viewZoomY = 0;
  let chunkCullTimer = 0;
  let maskUploadTimer = 0;
  let maskUploadPending = false;
  const updateChunkVisibility = (): void => {
    // Overhead map: keep everything within the visible altitude footprint.
    const overviewDist = viewOverview ? Math.max(4200, viewZoomY * 1.9) : 0;
    for (let i = 0; i < snowChunks.length; i++) {
      const c = snowChunks[i];
      const dx = c.cx - viewX;
      const dz = c.cz - viewZ;
      const limit = Math.max(c.viewDist, overviewDist) + 320; // + half bucket diag
      c.mesh.visible = dx * dx + dz * dz <= limit * limit;
    }
  };
  const update = (
    dt: number,
    chassisX: number,
    chassisZ: number,
    wheelPos: Float32Array,
    wheelGrounded: Uint8Array,
  ): void => {
    // 0. Distance-cull prop buckets around the camera (4x/s is plenty:
    // buckets are 425 m and limits have a 320 m margin).
    chunkCullTimer -= dt;
    if (chunkCullTimer <= 0) {
      chunkCullTimer = 0.25;
      if (!viewFromHint) { viewX = chassisX; viewZ = chassisZ; }
      viewFromHint = false;
      updateChunkVisibility();
    }
    // 1. Slide the 56m x 56m snow-clearing window smoothly when car travels > 10m from center (snapped to CPU grid cells)
    const dxCenter = chassisX - maskOriginX;
    const dzCenter = chassisZ - maskOriginZ;
    if (Math.abs(dxCenter) > 10 || Math.abs(dzCenter) > 10) {
      const shiftPhysX = Math.round(dxCenter * PHYS_PPM);
      const shiftPhysZ = Math.round(dzCenter * PHYS_PPM);
      const shiftPxX = shiftPhysX * (MASK_SIZE / PHYS_GRID);
      const shiftPxZ = shiftPhysZ * (MASK_SIZE / PHYS_GRID);
      if (shiftPhysX !== 0 || shiftPhysZ !== 0) {
        shiftCtx.clearRect(0, 0, MASK_SIZE, MASK_SIZE);
        shiftCtx.drawImage(maskCanvas, 0, 0);
        maskCtx.fillStyle = '#000000';
        maskCtx.fillRect(0, 0, MASK_SIZE, MASK_SIZE);
        maskCtx.drawImage(shiftCanvas, -shiftPxX, -shiftPxZ);
        // Shift CPU physics depth grid by the exact same cell offset (zero allocations)
        snowPhysTmp.set(snowPhysDepth);
        snowPhysDepth.fill(0);
        for (let z = 0; z < PHYS_GRID; z++) {
          const srcZ = z + shiftPhysZ;
          if (srcZ < 0 || srcZ >= PHYS_GRID) continue;
          const dstRow = z * PHYS_GRID;
          const srcRow = srcZ * PHYS_GRID;
          for (let x = 0; x < PHYS_GRID; x++) {
            const srcX = x + shiftPhysX;
            if (srcX < 0 || srcX >= PHYS_GRID) continue;
            snowPhysDepth[dstRow + x] = snowPhysTmp[srcRow + srcX];
          }
        }
        maskOriginX += shiftPhysX / PHYS_PPM;
        maskOriginZ += shiftPhysZ / PHYS_PPM;
        snowUniforms.uMaskOrigin.value.set(maskOriginX, maskOriginZ);
        detailMesh.position.set(maskOriginX, 0, maskOriginZ);
        // Incremental band rebuild only when detail vertices align 1:1 with
        // physics-grid cells (desktop); lowSpec falls back to a full rebuild.
        rebuildDetailPatchHeights(
          maskOriginX, maskOriginZ,
          detailSegs === PHYS_GRID ? shiftPhysX : 0,
          detailSegs === PHYS_GRID ? shiftPhysZ : 0,
        );
        snowMaskTex.needsUpdate = true;
      }
    }

    // 2. Stamp grounded tires to carve 3D ruts — ONLY in snow. Asphalt and
    // ice never receive ruts/berms/physical depth (roads stay firm and clean).
    let maskDirty = false;
    for (let w = 0; w < 4; w++) {
      if (!wheelGrounded[w]) {
        prevWheelValid[w] = 0;
        continue;
      }
      const wx = wheelPos[w * 3];
      const wz = wheelPos[w * 3 + 2];
      sampleSnowTerrain(wx, wz, sprayInfo);
      if (sprayInfo.wRoad > 0.35 || sprayInfo.wIce > 0.35 || sprayInfo.sink < 0.025) {
        prevWheelX[w] = wx;
        prevWheelZ[w] = wz;
        prevWheelValid[w] = 1;
        continue;
      }
      if (!prevWheelValid[w]) {
        stampWheelTrack(wx, wz, wx + 0.01, wz + 0.01);
        prevWheelX[w] = wx;
        prevWheelZ[w] = wz;
        prevWheelValid[w] = 1;
        maskDirty = true;
      } else {
        const d2 = (wx - prevWheelX[w]) * (wx - prevWheelX[w]) + (wz - prevWheelZ[w]) * (wz - prevWheelZ[w]);
        if (d2 > 0.015 && d2 < 25) {
          stampWheelTrack(prevWheelX[w], prevWheelZ[w], wx, wz);
          prevWheelX[w] = wx;
          prevWheelZ[w] = wz;
          maskDirty = true;
        } else if (d2 >= 25) {
          // Teleported / respawned
          prevWheelX[w] = wx;
          prevWheelZ[w] = wz;
        }
      }
    }
    if (maskDirty) maskUploadPending = true;
    maskUploadTimer -= dt;
    if (maskUploadPending && maskUploadTimer <= 0) {
      // Throttle the 512x512 (1 MB) mask upload to ~30 Hz while stamping;
      // ruts lagging one frame behind the tire are imperceptible.
      snowMaskTex.needsUpdate = true;
      maskUploadPending = false;
      maskUploadTimer = 1 / 30;
    }

    // 3. Snow spray: emit from grounded tires when moving on snow/ice/powder
    if (prevChassisValid && dt > 0.0001) {
      const velX = (chassisX - prevChassisX) / dt;
      const velZ = (chassisZ - prevChassisZ) / dt;
      const speed = Math.hypot(velX, velZ);
      if (speed > 5 && speed < 90) {
        sampleSnowTerrain(chassisX, chassisZ, sprayInfo);
        const loose = sprayInfo.wRoad > 0.35 || sprayInfo.sink < 0.025 ? 0 : sprayInfo.wIce > 0.35 ? 0.25 : 1;
        // White on snow, pale blue on ice (never earthy/brown).
        sprayMat.color.setHex(sprayInfo.wIce > 0.35 ? 0xd8ecfa : 0xf4f9ff);
        sprayAcc += dt * Math.min(240, speed * 7) * loose;
        let emit = Math.floor(sprayAcc);
        sprayAcc -= emit;
        while (emit > 0) {
          emit--;
          const w = sprayCursor & 3;
          if (!wheelGrounded[w]) continue;
          const i = sprayCursor;
          sprayCursor = (sprayCursor + 1) % SPRAY_COUNT;
          const i3 = i * 3;
          sprayPos[i3] = wheelPos[w * 3];
          sprayPos[i3 + 1] = wheelPos[w * 3 + 1] + 0.15;
          sprayPos[i3 + 2] = wheelPos[w * 3 + 2];
          const jitter = (Math.sin(snowTime * 91.7 + i * 12.9898) * 43758.5453) % 1;
          sprayVel[i3] = -velX * 0.28 + jitter * 1.6;
          sprayVel[i3 + 1] = 1.4 + Math.abs(jitter) * 2.6 + speed * 0.045;
          sprayVel[i3 + 2] = -velZ * 0.28 + jitter * 1.2;
          sprayLife[i] = 0.55 + Math.abs(jitter) * 0.5;
        }
      }
    }
    prevChassisX = chassisX;
    prevChassisZ = chassisZ;
    prevChassisValid = true;
    let sprayActive = false;
    for (let i = 0; i < SPRAY_COUNT; i++) {
      if (sprayLife[i] <= 0) continue;
      sprayActive = true;
      sprayLife[i] -= dt;
      const i3 = i * 3;
      if (sprayLife[i] <= 0) {
        sprayPos[i3 + 1] = -60;
        continue;
      }
      sprayVel[i3 + 1] -= 7.5 * dt;
      sprayPos[i3] += sprayVel[i3] * dt;
      sprayPos[i3 + 1] += sprayVel[i3 + 1] * dt;
      sprayPos[i3 + 2] += sprayVel[i3 + 2] * dt;
    }
    // Only re-upload the spray buffer while particles are alive.
    if (sprayActive) sprayPosAttr.needsUpdate = true;
    sprayPoints.visible = sprayActive;

    // 4. Gently drift snowfall flakes around the active vehicle (anchored to
    // terrain height so flakes aren't underground on the glacier/village).
    // Half cadence with doubled dt: identical average motion, half the CPU
    // loop and half the buffer uploads.
    snowTime += dt;
    flakeAcc += dt;
    if (flakeAcc < 1 / 30) return;
    const fdt = flakeAcc;
    flakeAcc = 0;
    sampleSnowTerrain(chassisX, chassisZ, sprayInfo);
    snowPoints.position.set(chassisX, sprayInfo.h, chassisZ);
    const windX = Math.sin(snowTime * 0.45) * 0.85 * fdt;
    const windZ = Math.cos(snowTime * 0.32) * 0.65 * fdt;
    for (let i = 0; i < FLAKE_COUNT; i++) {
      const i3 = i * 3;
      let fx = flakePos[i3] + windX;
      let fy = flakePos[i3 + 1] - flakeSpeed[i] * fdt;
      let fz = flakePos[i3 + 2] + windZ;
      if (fy < -2) fy += 28;
      if (fx > 35) fx -= 70; else if (fx < -35) fx += 70;
      if (fz > 35) fz -= 70; else if (fz < -35) fz += 70;
      flakePos[i3] = fx;
      flakePos[i3 + 1] = fy;
      flakePos[i3 + 2] = fz;
    }
    flakePosAttr.needsUpdate = true;
  };

  // ------------------------------------------------------------------ 7. SpatialHashGrid & Zero-GC Ground Query
  const boxCount = boxRows.length;
  const boxes = new Float32Array(boxCount * BOX_STRIDE);
  const gridItems: SpatialBoundsItem[] = [];
  for (let i = 0; i < boxCount; i++) {
    const r = boxRows[i];
    const o = i * BOX_STRIDE;
    for (let k = 0; k < BOX_STRIDE; k++) boxes[o + k] = r[k];
    gridItems.push({ minX: r[9], minZ: r[11], maxX: r[10], maxZ: r[12] });
  }
  const boxGrid = new SpatialHashGrid(gridItems, 24, 4200);

  const s0: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wPacked: 0, wIce: 0, wPowder: 0, wRock: 0, sink: 0.2 };

  const sampleTriHeight = (
    heights: Float32Array,
    segs: number,
    step: number,
    minX: number,
    minZ: number,
    x: number,
    z: number,
    out: GroundSample,
  ): void => {
    const u = (x - minX) / step;
    const v = (z - minZ) / step;
    const ix = Math.min(segs - 1, Math.max(0, Math.floor(u)));
    const iz = Math.min(segs - 1, Math.max(0, Math.floor(v)));
    const fx = u - ix;
    const fz = v - iz;
    const stride = segs + 1;
    const i00 = iz * stride + ix;
    const h00 = heights[i00];
    const h10 = heights[i00 + 1];
    const h01 = heights[i00 + stride];
    const h11 = heights[i00 + stride + 1];
    let h: number, dhdx: number, dhdz: number;
    if (fx + fz <= 1) {
      h = h00 + fx * (h10 - h00) + fz * (h01 - h00);
      dhdx = (h10 - h00) / step;
      dhdz = (h01 - h00) / step;
    } else {
      h = h11 + (1 - fx) * (h01 - h11) + (1 - fz) * (h10 - h11);
      dhdx = (h11 - h01) / step;
      dhdz = (h11 - h10) / step;
    }
    const invN = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
    out.h = h;
    out.nx = -dhdx * invN;
    out.ny = invN;
    out.nz = -dhdz * invN;
  };

  const sN: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wPacked: 0, wIce: 0, wPowder: 0, wRock: 0, sink: 0.2 };
  const groundAt = (x: number, z: number, out: GroundSample): void => {
    sampleSnowTerrain(x, z, s0);
    const halfSpan = MASK_WORLD_SPAN * 0.5;
    const dMinX = maskOriginX - halfSpan;
    const dMinZ = maskOriginZ - halfSpan;
    if (x >= dMinX && x <= maskOriginX + halfSpan && z >= dMinZ && z <= maskOriginZ + halfSpan) {
      sampleTriHeight(dHeights, detailSegs, detailStep, dMinX, dMinZ, x, z, out);
    } else {
      // Outside the detail patch (every teleport/spawn, far cars): analytic
      // normal by finite differences. The coarse world-mesh triangle normal
      // could be tilted ~26 deg on a flat road and shove the car sideways.
      const e = 1.5;
      sampleSnowTerrain(x + e, z, sN);
      const dhdx = (sN.h - s0.h) / e;
      sampleSnowTerrain(x, z + e, sN);
      const dhdz = (sN.h - s0.h) / e;
      const invN = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
      out.nx = -dhdx * invN;
      out.ny = invN;
      out.nz = -dhdz * invN;
    }
    // Analytic height (no detail-patch/world-mesh step under the car), plus a
    // SOFT snow support: the blanket top is visual, but snow compresses, so
    // physics support sits at 45% of blanket depth. Tires sink into the snow
    // instead of the blanket acting as a hard floor that bends bodywork.
    // Asphalt/ice sink = 0, so roads and lake stay perfectly firm.
    let rutSink = 0;
    if (s0.sink > 0.02) {
      const gx = Math.round((x - maskOriginX) * PHYS_PPM + PHYS_GRID * 0.5);
      const gz = Math.round((z - maskOriginZ) * PHYS_PPM + PHYS_GRID * 0.5);
      if (gx >= 0 && gx < PHYS_GRID && gz >= 0 && gz < PHYS_GRID) {
        rutSink = snowPhysDepth[gz * PHYS_GRID + gx];
      }
    }
    out.h = s0.h + s0.sink * 0.45 * (1 - rutSink * 0.55);
    out.mu = s0.mu;
    // Tire FX kind by dominant surface: white spray on snow, pale blue on
    // ice, no rubber skidmarks on either (see SoftBodyVehicle).
    out.fx =
      s0.wRoad > 0.5 ? SURFACE_FX_ASPHALT
      : s0.wIce > 0.5 ? SURFACE_FX_ICE
      : s0.wRock > 0.6 ? SURFACE_FX_ROCK
      : SURFACE_FX_SNOW;
  };

  // ------------------------------------------------------------------ 8. Scenic Alpine Map Teleports (zero crash-test zones)
  // Compass: +Z = north, so in this right-handed world -X = east and
  // +X = west. The overhead map camera already renders north-up /
  // east-right under that convention; the East/West station labels were
  // the mirrored part and now match the map, the signs and driving
  // (heading north, Frozen Lake at x<0 is on your right = east).
  const mapZones: ArenaMapZone[] = [
    { num: 1, id: 'snow-plaza', label: '1. Valley Overlook Plaza (Spawn)', markerX: 0, markerZ: -102, spawnX: 0, spawnZ: -102, teleportX: 0, teleportZ: -102, yaw: 0, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 2, id: 'snow-highway-north', label: '2. Central Snow Highway (North)', markerX: 0, markerZ: 900, spawnX: 0, spawnZ: 860, teleportX: 0, teleportZ: 880, yaw: 0, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 3, id: 'snow-pass-west', label: '3. Winding Mountain Pass (East)', markerX: -1900, markerZ: -119, spawnX: -1880, spawnZ: -118, teleportX: -1895, teleportZ: -119, yaw: -1.514, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 4, id: 'snow-forest-east', label: '4. Pine Forest Curves (West)', markerX: 1900, markerZ: 119, spawnX: 1880, spawnZ: 118, teleportX: 1895, teleportZ: 119, yaw: 1.628, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 5, id: 'snow-ring-north', label: '5. Scenic Alpine Ring (North)', markerX: 0, markerZ: 2400, spawnX: -90, spawnZ: 2405, teleportX: -30, teleportZ: 2400, yaw: 1.55, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 6, id: 'snow-frozen-lake', label: '6. Frozen Lake (Blue Ice)', markerX: -950, markerZ: 780, spawnX: -760, spawnZ: 650, teleportX: -790, teleportZ: 675, yaw: -0.85, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 7, id: 'snow-village', label: '7. Alpine Village', markerX: 780, markerZ: -620, spawnX: 700, spawnZ: -620, teleportX: 730, teleportZ: -620, yaw: 1.57, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 8, id: 'snow-glacier', label: '8. Glacier Pass Plateau', markerX: 1260, markerZ: 1080, spawnX: 1245, spawnZ: 980, teleportX: 1250, teleportZ: 1010, yaw: 0, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 9, id: 'snow-ramp', label: '9. Snow Ramp Jump', markerX: 350, markerZ: 970, spawnX: 347, spawnZ: 844, teleportX: 348, teleportZ: 852, yaw: 0, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 10, id: 'snow-powder', label: '10. Deep Powder Bowl (East)', markerX: -820, markerZ: -520, spawnX: -760, spawnZ: -470, teleportX: -790, teleportZ: -495, yaw: -2.1, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 11, id: 'snow-ice-tunnel', label: '11. Ice Tunnel (North Highway)', markerX: 0, markerZ: 1280, spawnX: 0, spawnZ: 1160, teleportX: 0, teleportZ: 1190, yaw: 0, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 12, id: 'snow-highway-south', label: '12. Central Snow Highway (South)', markerX: 0, markerZ: -2350, spawnX: 0, spawnZ: -2310, teleportX: 0, teleportZ: -2330, yaw: 0, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 13, id: 'snow-hamlet-sw', label: '13. Southwest Hamlet', markerX: -1680, markerZ: -1880, spawnX: -1560, spawnZ: -1955, teleportX: -1600, teleportZ: -1930, yaw: -1.2, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 14, id: 'snow-hamlet-ne', label: '14. Northeast Hamlet', markerX: 1700, markerZ: 1960, spawnX: 1580, spawnZ: 2075, teleportX: 1620, teleportZ: 2040, yaw: 1.2, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 15, id: 'snow-mirror-lake', label: '15. Mirror Lake (Blue Ice)', markerX: -2050, markerZ: 1650, spawnX: -1900, spawnZ: 1560, teleportX: -1930, teleportZ: 1580, yaw: -0.85, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 16, id: 'snow-powder-east', label: '16. East Powder Field (West)', markerX: 1850, markerZ: -1750, spawnX: 1880, spawnZ: -1600, teleportX: 1870, teleportZ: -1630, yaw: 3.1, defaultSpeedKmh: 0, category: 'suspension' },
  ];

  const spawnX = 0;
  const spawnZ = -102;
  sampleSnowTerrain(spawnX, spawnZ, s0);

  return {
    id: SNOW_MAP_ID,
    name: 'Alpine Snow Valley',
    group,
    boxes,
    boxCount,
    boxGrid,
    spawnX,
    spawnY: s0.h,
    spawnZ,
    mapZones,
    groundAt,
    setWetness(wetness: number): void {
      snowUniforms.uPuddleWet.value = Math.max(0, Math.min(1, wetness));
    },
    setViewHint(x: number, z: number, overview: boolean, zoomY: number): void {
      viewX = x;
      viewZ = z;
      viewOverview = overview;
      viewZoomY = zoomY;
      viewFromHint = true;
      if (overview) updateChunkVisibility();
    },
    update,
    queryBoxes(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number {
      return boxGrid.queryAABB(minX, minZ, maxX, maxZ, out, maxOut);
    },
    dispose(): void {
      for (let i = 0; i < disposablesGeo.length; i++) disposablesGeo[i].dispose();
      for (let i = 0; i < disposablesMat.length; i++) disposablesMat[i].dispose();
      for (let i = 0; i < disposablesTex.length; i++) disposablesTex[i].dispose();
      group.traverse((obj: Object3D) => {
        const inst = obj as InstancedMesh;
        if (inst.isInstancedMesh) inst.dispose();
        const m = obj as Mesh;
        if (!m.isMesh) return;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          const sm = mat as MeshStandardMaterial;
          const texList: (Texture | null | undefined)[] = [sm.map, sm.normalMap, sm.roughnessMap];
          for (const t of texList) {
            if (t && !isSharedTextureFactoryTexture(t)) t.dispose();
          }
        }
      });
    },
  };
}
