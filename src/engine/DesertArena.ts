import {
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Euler,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Material,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Quaternion,
  Shape,
  Texture,
  Vector2,
  Vector3,
} from 'three';
import { BOX_STRIDE, GroundSample, SURFACE_FX_ASPHALT, SURFACE_FX_DIRT } from './SoftBodySolver';
import { SpatialBoundsItem, SpatialHashGrid } from './SpatialHashGrid';
import type { ArenaMapZone } from './CrashArena';
import type { LoadedModMap } from './ModMapLoader';
import {
  getCanyonRockTextures,
  getConcreteBarrierTextures,
  getDesertDirtTextures,
  getDesertSandTextures,
  getWeatheredAsphaltTextures,
  isSharedTextureFactoryTexture,
} from './TextureFactory';

/**
 * DesertArena ("Desert Proving Grounds" v2)
 * -----------------------------------------
 * BeamNG Johnson Valley-inspired off-road desert proving ground implementing `LoadedModMap`
 * with zero per-frame heap allocations:
 *  - High-subdivision inner basin terrain (256x256 / 176x176 lowSpec) + high-density suspension
 *    proving-ground mesh (120x200 / 80x120 lowSpec) + outer canyon rim, all synced 1:1 to the
 *    exact analytical height/normal function.
 *  - 4-layer world-space PBR splatting (albedo + normal + roughness) blending rippled sand,
 *    compacted ochre dirt trails, striated canyon rock cliffs, and cracked desert highway asphalt
 *    with dual-scale macro variation to eliminate tiling repetition.
 *  - Instanced terraced sandstone canyon mesas, sculpted desert boulders, organic desert scrub,
 *    beveled concrete articulation/jump ramps (with solid back-wall collision), Jersey barriers,
 *    and W-beam highway guardrails.
 *  - Distinct per-surface friction (`mu`): 1.04 asphalt, 0.88 rock/moguls, 0.74 compacted dirt,
 *    0.58 loose desert sand.
 */

export const DESERT_MAP_ID = 'desert-proving-grounds';

interface DesertRamp {
  x: number;
  z: number;
  yaw: number;
  len: number;
  w: number;
  h: number;
  baseY: number;
}

interface DesertSurfaceInfo {
  h: number;
  mu: number;
  wDirt: number;
  wAsphalt: number;
  wRock: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Deterministic fast PRNG (Mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Wind-sculpted rolling Mojave sand dunes (smooth, C2 continuous, zero allocations). */
function duneElevation(x: number, z: number): number {
  const ridgePhase = x * 0.016 + z * 0.012 + Math.sin(z * 0.009) * 1.1;
  const primary = Math.sin(ridgePhase) * 3.1 + Math.cos(x * 0.011 - z * 0.015) * 1.9;
  // Slightly sharpened windward/leeward dune crests
  const crest = Math.sin(x * 0.036 - z * 0.029 + 0.9) * 1.25;
  const ripple = Math.cos(x * 0.078 + z * 0.064) * 0.28;
  return primary + crest + ripple;
}

/**
 * Signed distance & banking cant to the winding compacted ochre dirt rally loop.
 */
function rallyLoopInfo(x: number, z: number): { dist: number; bankSign: number } {
  const cx = x + 15;
  const cz = z - 10;
  const ang = Math.atan2(cz, cx);
  const rx = 232 + Math.sin(ang * 3 + 0.65) * 36 + Math.cos(ang * 2 - 0.35) * 20;
  const rz = 278 + Math.cos(ang * 3 - 0.45) * 30;
  const nx = cx / rx;
  const nz = cz / rz;
  const rad = Math.hypot(nx, nz) || 1e-4;
  const approxScale = Math.hypot(rx * Math.cos(ang), rz * Math.sin(ang));
  const signedDist = (rad - 1.0) * approxScale;
  return { dist: Math.abs(signedDist), bankSign: signedDist };
}

/**
 * Exact analytical desert terrain height, surface friction `mu`, and 4-layer PBR splat weights
 * at any world `(x, z)` coordinate. Shared 1:1 between visual meshes and physics queries.
 */
function sampleDesertBase(x: number, z: number, out: DesertSurfaceInfo): void {
  // 1. Weathered Desert Highway / Airstrip (x in [-10.5, 10.5], z in [-260, 260])
  const stripHalfW = 10.5;
  const stripDist = Math.max(Math.abs(x) - stripHalfW, Math.abs(z) - 260);
  const wAsphalt = 1 - smoothstep(0.0, 2.6, stripDist);

  // 2. Dedicated Off-Road Suspension & Jump Proving Ground (East: x in [44, 184], z in [-155, 130])
  const suspZoneX = Math.max(44 - x, x - 184);
  const suspZoneZ = Math.max(-155 - z, z - 130);
  const suspMask = 1 - smoothstep(0.0, 14.0, Math.max(suspZoneX, suspZoneZ));

  // 2A. Corrugated Washboard Road (x in [54, 72], z in [-132, 92])
  const wbMask =
    (1 - smoothstep(0, 2.8, Math.abs(x - 63) - 8.2)) *
    (1 - smoothstep(0, 8.0, Math.abs(z + 20) - 106));
  const washboardH = wbMask * (0.075 * Math.sin(z * 1.95) + 0.024 * Math.sin(z * 3.9));

  // 2B. Alternating Rock Crawl Humps / Articulation Moguls (x in [90, 114], z in [-128, 88])
  const mogulMask =
    (1 - smoothstep(0, 3.0, Math.abs(x - 102) - 9.8)) *
    (1 - smoothstep(0, 9.0, Math.abs(z + 20) - 100));
  const leftSide = smoothstep(-2.4, 2.4, x - 102);
  const mogulWaveL = 0.5 + 0.5 * Math.sin(z * 0.50);
  const mogulWaveR = 0.5 + 0.5 * Math.sin(z * 0.50 + Math.PI);
  const mogulH = mogulMask * (0.44 * (mogulWaveL * leftSide + mogulWaveR * (1 - leftSide)));

  // 2C. Desert Jump Crests & Whoops Lane (x in [138, 164], z in [-115, 85])
  const jumpLaneMask =
    (1 - smoothstep(0, 3.2, Math.abs(x - 151) - 10.2)) *
    (1 - smoothstep(0, 10.0, Math.abs(z + 15) - 92));
  const crest1 = Math.exp(-((z + 58) * (z + 58)) / 190) * 2.25;
  const crest2 = Math.exp(-((z - 22) * (z - 22)) / 250) * 2.95;
  const jumpCrestH = jumpLaneMask * (crest1 + crest2);

  // 3. Winding Compacted Ochre Dirt Rally Loop with Banked Corners
  const loop = rallyLoopInfo(x, z);
  const trailHalfW = 10.8;
  const wLoop = 1 - smoothstep(trailHalfW - 2.0, trailHalfW + 5.2, loop.dist);
  // Connector dirt spur from south highway into East Suspension Zone & West Dunes
  const spurDist = Math.abs(z + 175) - 6.5;
  const spurSpan = Math.max(-245 - x, x - 185);
  const wSpur = (1 - smoothstep(0, 4.5, Math.max(spurDist, spurSpan))) * (1 - wAsphalt);
  // Mid-highway connector into West Dunes & East Suspension Zone
  const midSpurDist = Math.abs(z - 8) - 6.0;
  const midSpurSpan = Math.max(-135 - x, x - 62);
  const wMidSpur = (1 - smoothstep(0, 4.5, Math.max(midSpurDist, midSpurSpan))) * (1 - wAsphalt);
  const wSuspDirt = Math.max(wbMask, jumpLaneMask) * 0.88;
  const wDirt = clamp01(Math.max(wLoop, wSpur, wMidSpur, wSuspDirt) * (1 - wAsphalt));

  // Smooth outer-edge banking cant along rally corners
  const bankAmt = clamp01(1 - loop.dist / (trailHalfW + 5.8));
  const cornerBank = bankAmt * Math.max(-1.45, Math.min(2.75, loop.bankSign * 0.15));

  // 4. Rolling Sand Dunes (dramatic in West/NW basin, calm on highway & suspension pad)
  const flatClearance = Math.max(
    1 - smoothstep(14, 46, Math.max(Math.abs(x) - 10, Math.abs(z) - 270)),
    suspMask,
  );
  const westDuneBoost = 1.0 + smoothstep(-32, -175, x) * 1.25;
  const rawDunes = duneElevation(x, z) * westDuneBoost * (1 - flatClearance * 0.97);
  const duneH = rawDunes * (1 - wLoop * 0.64) + cornerBank;

  // 5. Layered Striated Canyon Perimeter Rim (r > 435 m rises into terraced sandstone cliffs)
  const rad = Math.hypot(x, z);
  const rimT = smoothstep(435, 680, rad);
  const ang = Math.atan2(z, x);
  const rimNoise = 0.70 + 0.22 * Math.sin(ang * 8.0 + rad * 0.014) + 0.10 * Math.cos(ang * 15.0 - 0.7);
  const rawRim = rimT * rimT * 68.0 * rimNoise;
  const terrace = Math.floor(rawRim / 8.5) * 8.5 + smoothstep(0.14, 0.86, (rawRim % 8.5) / 8.5) * 8.5;
  const canyonRimH = rawRim * 0.56 + terrace * 0.44;

  // 6. Combined Elevation & Rock Splat Weight
  const h = (duneH + washboardH + mogulH + jumpCrestH) * (1 - wAsphalt) + canyonRimH;
  const wRock = clamp01(
    Math.max(
      smoothstep(4.5, 16.0, canyonRimH),
      mogulMask * 0.94,
    ) * (1 - wAsphalt),
  );

  // 7. Per-surface friction `mu` (Asphalt: 1.04 | Rock/Moguls: 0.88 | Compacted Dirt: 0.74 | Loose Sand: 0.58)
  const wSand = clamp01(1 - wAsphalt - wDirt - wRock);
  const totalW = wAsphalt + wDirt + wRock + wSand || 1;
  const mu = (wAsphalt * 1.04 + wRock * 0.88 + wDirt * 0.74 + wSand * 0.58) / totalW;

  out.h = h;
  out.mu = mu;
  out.wDirt = wDirt;
  out.wAsphalt = wAsphalt;
  out.wRock = wRock;
}

/** Builds a smooth sculpted sedimentary boulder geometry (zero blocky primitives). */
function createBoulderGeometry(): BufferGeometry {
  const geo = new IcosahedronGeometry(1.0, 2);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const n1 = Math.sin(vx * 3.1 + vz * 2.4) * Math.cos(vy * 2.9 - vx * 1.7);
    const n2 = Math.sin(vz * 5.2 - vy * 4.1) * 0.35;
    const strata = Math.sin(vy * 8.0) * 0.065;
    const scale = 0.88 + n1 * 0.16 + n2 * 0.08 + strata;
    const ySquash = vy < 0 ? 0.62 : 0.78;
    pos.setXYZ(i, vx * scale, vy * scale * ySquash, vz * scale);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Builds a striated flat-topped sandstone canyon mesa / butte formation (InstancedMesh-ready). */
function createCanyonMesaGeometry(): BufferGeometry {
  const geo = new CylinderGeometry(0.62, 1.08, 1.0, 20, 8, false);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i); // [-0.5, 0.5]
    const vz = pos.getZ(i);
    const ang = Math.atan2(vz, vx);
    const r = Math.hypot(vx, vz);
    const t = vy + 0.5; // [0, 1]
    // Horizontal sedimentary strata ledges + vertical canyon flutes
    const flute = 1.0 + Math.sin(ang * 5.0 + 0.4) * 0.14 + Math.cos(ang * 9.0 - 0.8) * 0.07;
    const ledge = 1.0 + Math.sin(t * Math.PI * 6.0) * 0.065 * (1 - t * 0.5);
    const capRipple = t > 0.96 ? Math.sin(vx * 4.0) * Math.cos(vz * 4.0) * 0.035 : 0;
    const scaleR = r > 1e-4 ? flute * ledge : 1.0;
    pos.setXYZ(i, vx * scaleR, vy + 0.5 + capRipple, vz * scaleR);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Builds a smooth beveled Jersey concrete safety barrier geometry. */
function createJerseyBarrierGeometry(length: number): BufferGeometry {
  const shape = new Shape();
  shape.moveTo(-0.31, 0);
  shape.lineTo(0.31, 0);
  shape.lineTo(0.31, 0.10);
  shape.lineTo(0.16, 0.30);
  shape.lineTo(0.11, 0.82);
  shape.lineTo(0.08, 0.86);
  shape.lineTo(-0.08, 0.86);
  shape.lineTo(-0.11, 0.82);
  shape.lineTo(-0.16, 0.30);
  shape.lineTo(-0.31, 0.10);
  shape.closePath();

  const geo = new ExtrudeGeometry(shape, {
    depth: length,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.02,
    bevelSegments: 2,
    curveSegments: 2,
  });
  geo.translate(0, 0, -length * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a smooth corrugated W-beam highway guardrail panel geometry. */
function createGuardrailBeamGeometry(length: number): BufferGeometry {
  const shape = new Shape();
  shape.moveTo(-0.04, -0.16);
  shape.lineTo(0.04, -0.11);
  shape.lineTo(0.04, -0.05);
  shape.lineTo(-0.02, 0.0);
  shape.lineTo(0.04, 0.05);
  shape.lineTo(0.04, 0.11);
  shape.lineTo(-0.04, 0.16);
  shape.lineTo(-0.06, 0.14);
  shape.lineTo(0.01, 0.09);
  shape.lineTo(0.01, 0.05);
  shape.lineTo(-0.05, 0.0);
  shape.lineTo(0.01, -0.05);
  shape.lineTo(0.01, -0.09);
  shape.lineTo(-0.06, -0.14);
  shape.closePath();

  const geo = new ExtrudeGeometry(shape, {
    depth: length,
    bevelEnabled: false,
  });
  geo.translate(0, 0, -length * 0.5);
  geo.computeVertexNormals();
  return geo;
}

/** Builds an organic multi-frond desert sagebrush / dry scrub cluster. */
function createDesertScrubGeometry(): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vBase = 0;

  const frondCount = 7;
  for (let f = 0; f < frondCount; f++) {
    const ang = (f / frondCount) * Math.PI * 2 + (f % 2) * 0.28;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const tilt = 0.42 + (f % 3) * 0.18;
    const hMax = 0.65 + (f % 2) * 0.25;
    const wBase = 0.22 + (f % 3) * 0.05;
    const segs = 3;

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const rOut = t * tilt;
      const y = Math.sin(t * Math.PI * 0.68) * hMax;
      const halfW = wBase * Math.sin(Math.max(0.08, t) * Math.PI * 0.88);
      const px = -sa * halfW;
      const pz = ca * halfW;
      const cx = ca * rOut;
      const cz = sa * rOut;
      positions.push(cx - px, y, cz - pz, cx + px, y, cz + pz);
      normals.push(ca * 0.35, 0.92, sa * 0.35, ca * 0.35, 0.92, sa * 0.35);
      uvs.push(0, t, 1, t);
    }
    for (let s = 0; s < segs; s++) {
      const i0 = vBase + s * 2;
      indices.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
    }
    vBase += (segs + 1) * 2;
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Builds a smooth beveled concrete ramp geometry for the articulation & jump zone. */
function createBeveledRampGeometry(w: number, h: number, len: number): BufferGeometry {
  const shape = new Shape();
  shape.moveTo(-len * 0.5, 0);
  shape.lineTo(len * 0.5, 0);
  shape.lineTo(len * 0.5, h);
  shape.quadraticCurveTo(len * 0.42, h, len * 0.35, h * 0.94);
  shape.lineTo(-len * 0.5, 0.02);
  shape.closePath();

  const geo = new ExtrudeGeometry(shape, {
    depth: w,
    bevelEnabled: true,
    bevelThickness: 0.04,
    bevelSize: 0.04,
    bevelSegments: 2,
    curveSegments: 6,
  });
  geo.translate(0, 0, -w * 0.5);
  geo.rotateY(-Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
}

interface ExactTerrainGrid {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  segsX: number;
  segsZ: number;
  stepX: number;
  stepZ: number;
  heights: Float32Array;
}

/** Exact barycentric triangle height & normal on a PlaneGeometry grid (matches GPU triangles 1:1, O(1), zero-GC). */
function sampleExactGridTri(g: ExactTerrainGrid, x: number, z: number, out: GroundSample): boolean {
  if (x < g.minX || x > g.maxX || z < g.minZ || z > g.maxZ) return false;
  const u = (x - g.minX) / g.stepX;
  const v = (z - g.minZ) / g.stepZ;
  const ix = Math.min(g.segsX - 1, Math.max(0, Math.floor(u)));
  const iz = Math.min(g.segsZ - 1, Math.max(0, Math.floor(v)));
  const fx = u - ix;
  const fz = v - iz;
  const stride = g.segsX + 1;
  const i00 = iz * stride + ix;
  const h00 = g.heights[i00];
  const h10 = g.heights[i00 + 1];
  const h01 = g.heights[i00 + stride];
  const h11 = g.heights[i00 + stride + 1];

  let h: number, dhdx: number, dhdz: number;
  if (fx + fz <= 1) {
    h = h00 + fx * (h10 - h00) + fz * (h01 - h00);
    dhdx = (h10 - h00) / g.stepX;
    dhdz = (h01 - h00) / g.stepZ;
  } else {
    h = h11 + (1 - fx) * (h01 - h11) + (1 - fz) * (h10 - h11);
    dhdx = (h11 - h01) / g.stepX;
    dhdz = (h11 - h10) / g.stepZ;
  }
  const invN = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
  out.h = h;
  out.nx = -dhdx * invN;
  out.ny = invN;
  out.nz = -dhdz * invN;
  return true;
}

/** Displaces a horizontal PlaneGeometry at world offset `(ox, oz)` and returns its exact height grid for 1:1 physics sync. */
function buildDisplacedDesertPatch(
  width: number,
  depth: number,
  segsX: number,
  segsZ: number,
  ox: number,
  oz: number,
  yBias = 0,
): { geo: BufferGeometry; grid: ExactTerrainGrid } {
  const geo = new PlaneGeometry(width, depth, segsX, segsZ);
  geo.rotateX(-Math.PI / 2);
  if (ox !== 0 || oz !== 0) geo.translate(ox, 0, oz);

  const posAttr = geo.getAttribute('position');
  const vCount = posAttr.count;
  const colors = new Float32Array(vCount * 3);
  const heights = new Float32Array(vCount);
  const tmp: DesertSurfaceInfo = { h: 0, mu: 0.74, wDirt: 0, wAsphalt: 0, wRock: 0 };

  for (let i = 0; i < vCount; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    sampleDesertBase(vx, vz, tmp);
    const y = tmp.h + yBias;
    posAttr.setY(i, y);
    heights[i] = y;
    colors[i * 3] = tmp.wDirt;
    colors[i * 3 + 1] = tmp.wAsphalt;
    colors[i * 3 + 2] = tmp.wRock;
  }
  geo.setAttribute('color', new Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return {
    geo,
    grid: {
      minX: ox - width * 0.5,
      maxX: ox + width * 0.5,
      minZ: oz - depth * 0.5,
      maxZ: oz + depth * 0.5,
      segsX,
      segsZ,
      stepX: width / segsX,
      stepZ: depth / segsZ,
      heights,
    },
  };
}

/**
 * Builds the complete playable "Desert Proving Grounds" off-road map as a `LoadedModMap`.
 * Zero per-frame heap allocations during physics or rendering.
 */
export function buildDesertProvingGrounds(lowSpec: boolean): LoadedModMap {
  const group = new Group();
  group.name = 'DesertProvingGrounds';

  const disposablesGeo: BufferGeometry[] = [];
  const disposablesMat: Material[] = [];
  const trackGeo = <T extends BufferGeometry>(g: T): T => { disposablesGeo.push(g); return g; };
  const trackMat = <T extends Material>(m: T): T => { disposablesMat.push(m); return m; };

  // ------------------------------------------------------------------ 1. Procedural PBR Texture Packs
  const sandPack = getDesertSandTextures(lowSpec);
  const dirtPack = getDesertDirtTextures(lowSpec);
  const rockPack = getCanyonRockTextures(lowSpec);
  const asphaltPack = getWeatheredAsphaltTextures(lowSpec);
  const concretePack = getConcreteBarrierTextures(lowSpec, false);
  const stripedPack = getConcreteBarrierTextures(lowSpec, true);

  // ------------------------------------------------------------------ 2. 4-Layer World-Space PBR Splatting Material
  // Blends Albedo + Normal + Roughness for rippled sand, compacted ochre dirt, striated canyon rock
  // (vertical cliff projection), and weathered desert highway asphalt with macro geological variation.
  const terrainMat = trackMat(
    new MeshStandardMaterial({
      color: 0xffffff,
      map: sandPack.map,
      normalMap: sandPack.normalMap,
      normalScale: new Vector2(1.15, 1.15),
      roughnessMap: sandPack.roughnessMap,
      roughness: 0.94,
      metalness: 0.02,
      vertexColors: true,
    }),
  );

  const desertPuddleUniforms = {
    uPuddleWet: { value: 0 },
  };
  terrainMat.onBeforeCompile = (shader) => {
    shader.uniforms.uDirtMap = { value: dirtPack.map };
    shader.uniforms.uPuddleWet = desertPuddleUniforms.uPuddleWet;
    shader.uniforms.uAsphaltMap = { value: asphaltPack.map };
    shader.uniforms.uRockMap = { value: rockPack.map };
    shader.uniforms.uDirtNormal = { value: dirtPack.normalMap };
    shader.uniforms.uAsphaltNormal = { value: asphaltPack.normalMap };
    shader.uniforms.uRockNormal = { value: rockPack.normalMap };
    shader.uniforms.uDirtRough = { value: dirtPack.roughnessMap };
    shader.uniforms.uAsphaltRough = { value: asphaltPack.roughnessMap };
    shader.uniforms.uRockRough = { value: rockPack.roughnessMap };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vDesertWorldPos;
         varying vec3 vSplatW;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vDesertWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
         vSplatW = color.rgb;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform sampler2D uDirtMap;
         uniform sampler2D uAsphaltMap;
         uniform sampler2D uRockMap;
         uniform sampler2D uDirtNormal;
         uniform sampler2D uAsphaltNormal;
         uniform sampler2D uRockNormal;
         uniform sampler2D uDirtRough;
         uniform sampler2D uAsphaltRough;
         uniform sampler2D uRockRough;
         uniform float uPuddleWet;
         float dPHash(vec2 p) {
           vec3 p3 = fract(vec3(p.xyx) * 0.1031);
           p3 += dot(p3, p3.yzx + 33.33);
           return fract((p3.x + p3.y) * p3.z);
         }
         float dPNoise(vec2 p) {
           vec2 i = floor(p);
           vec2 f = fract(p);
           vec2 u = f * f * (3.0 - 2.0 * f);
           return mix(
             mix(dPHash(i), dPHash(i + vec2(1.0, 0.0)), u.x),
             mix(dPHash(i + vec2(0.0, 1.0)), dPHash(i + vec2(1.0, 1.0)), u.x),
             u.y
           );
         }
         varying vec3 vDesertWorldPos;
         varying vec3 vSplatW;`,
      )
      .replace(
        '#include <map_fragment>',
        `
         // Dual-scale world-space UV (sharp close-up micro-grain + macro geological variation)
         vec2 uvMicro = vDesertWorldPos.xz * 0.11;
         vec2 uvMacro = vDesertWorldPos.xz * 0.015;
         vec2 uvRock = vec2((vDesertWorldPos.x + vDesertWorldPos.z) * 0.048, vDesertWorldPos.y * 0.16);
         float wDirt = clamp(vSplatW.r, 0.0, 1.0);
         float wAsph = clamp(vSplatW.g, 0.0, 1.0);
         float wRock = clamp(vSplatW.b, 0.0, 1.0);
         float wSand = clamp(1.0 - wDirt - wAsph - wRock, 0.0, 1.0);
         float wSum = max(0.001, wSand + wDirt + wAsph + wRock);
         wSand /= wSum; wDirt /= wSum; wAsph /= wSum; wRock /= wSum;

         // Blend micro + rotated mid-scale sample on sand/dirt to completely break up repetition
         vec3 cSand = mix(texture2D(map, uvMicro).rgb, texture2D(map, uvMicro * 0.37 + vec2(0.31, 0.17)).rgb, 0.26);
         vec3 cDirt = mix(texture2D(uDirtMap, uvMicro * 1.15).rgb, texture2D(uDirtMap, uvMicro * 0.41 + vec2(0.19, 0.43)).rgb, 0.24);
         vec3 cAsph = texture2D(uAsphaltMap, uvMicro * 1.38).rgb;
         vec3 cRock = texture2D(uRockMap, uvRock).rgb;

         float macroVar = 0.88 + 0.20 * sin(uvMacro.x * 2.4 + cos(uvMacro.y * 1.8)) * cos(uvMacro.y * 2.2 - uvMacro.x * 1.3);
         vec3 blended = (cSand * wSand + cDirt * wDirt + cRock * wRock) * macroVar + cAsph * wAsph;

         // Crisp weathered yellow dashed centerline & white edge lines on the desert highway
         if (wAsph > 0.60) {
           float ax = abs(vDesertWorldPos.x);
           float dash = step(0.45, fract(vDesertWorldPos.z * 0.075));
           if (ax < 0.14 && dash > 0.5) {
             blended = mix(blended, vec3(0.84, 0.65, 0.20), 0.76 * wAsph);
           } else if (ax > 9.35 && ax < 9.65) {
             blended = mix(blended, vec3(0.82, 0.80, 0.74), 0.65 * wAsph);
           }
         }
         if (uPuddleWet > 0.04) {
           float pn = dPNoise(vDesertWorldPos.xz * 0.08) * 0.68 + dPNoise(vDesertWorldPos.xz * 0.22 + vec2(5.1, 2.7)) * 0.32;
           float dp = smoothstep(mix(0.84, 0.48, uPuddleWet), mix(0.91, 0.56, uPuddleWet), pn) * (1.0 - wRock * 0.85);
           blended = mix(blended, blended * 0.45 + vec3(0.02, 0.03, 0.045), dp * 0.78);
         }
         diffuseColor.rgb = blended;`,
      )
      .replace(
        '#include <color_fragment>',
        `// Vertex colors consumed as 4-layer splat weights above`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `
         // Blended world-space tangent normal maps for all 4 terrain layers
         vec2 nUv = vDesertWorldPos.xz * 0.11;
         vec2 nRockUv = vec2((vDesertWorldPos.x + vDesertWorldPos.z) * 0.048, vDesertWorldPos.y * 0.16);
         float nwD = clamp(vSplatW.r, 0.0, 1.0);
         float nwA = clamp(vSplatW.g, 0.0, 1.0);
         float nwR = clamp(vSplatW.b, 0.0, 1.0);
         float nwS = clamp(1.0 - nwD - nwA - nwR, 0.0, 1.0);
         float nwSum = max(0.001, nwS + nwD + nwA + nwR);
         vec3 nSand = texture2D(normalMap, nUv).xyz * 2.0 - 1.0;
         vec3 nDirt = texture2D(uDirtNormal, nUv * 1.15).xyz * 2.0 - 1.0;
         vec3 nAsph = texture2D(uAsphaltNormal, nUv * 1.38).xyz * 2.0 - 1.0;
         vec3 nRock = texture2D(uRockNormal, nRockUv).xyz * 2.0 - 1.0;
         vec3 mapN = normalize((nSand * nwS + nDirt * nwD + nAsph * nwA + nRock * nwR) / nwSum);
         mapN.xy *= normalScale;
         #ifdef USE_NORMALMAP_TANGENTSPACE
           normal = normalize(tbn * mapN);
         #endif`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
         vec2 rUv = vDesertWorldPos.xz * 0.11;
         float rSand = texture2D(roughnessMap, rUv).g;
         float rDirt = texture2D(uDirtRough, rUv * 1.15).g;
         float rAsph = texture2D(uAsphaltRough, rUv * 1.38).g;
         float rRock = texture2D(uRockRough, rUv * 0.65).g;
         float rwD = clamp(vSplatW.r, 0.0, 1.0);
         float rwA = clamp(vSplatW.g, 0.0, 1.0);
         float rwR = clamp(vSplatW.b, 0.0, 1.0);
         float rwS = clamp(1.0 - rwD - rwA - rwR, 0.0, 1.0);
         float rwSum = max(0.001, rwS + rwD + rwA + rwR);
         roughnessFactor *= (rSand * rwS + rDirt * rwD + rAsph * rwA + rRock * rwR) / rwSum;
         if (uPuddleWet > 0.04) {
           float pnR = dPNoise(vDesertWorldPos.xz * 0.08) * 0.68 + dPNoise(vDesertWorldPos.xz * 0.22 + vec2(5.1, 2.7)) * 0.32;
           float dpR = smoothstep(mix(0.84, 0.48, uPuddleWet), mix(0.91, 0.56, uPuddleWet), pnR) * (1.0 - rwR * 0.85);
           roughnessFactor = mix(roughnessFactor, 0.035, dpR);
         }`,
      );
  };
  terrainMat.customProgramCacheKey = () => 'flexweb-desert-splat-v4';

  // ------------------------------------------------------------------ 3. Multi-Resolution Synced Terrain Meshes
  // 3A. Outer Canyon Horizon Basin (1540m x 1540m) — forms the far canyon walls & perimeter
  const outerSegs = lowSpec ? 112 : 160;
  const outerBuilt = buildDisplacedDesertPatch(1540, 1540, outerSegs, outerSegs, 0, 0, -0.22);
  const outerGeo = trackGeo(outerBuilt.geo);
  const outerMesh = new Mesh(outerGeo, terrainMat);
  outerMesh.receiveShadow = true;
  outerMesh.castShadow = false;
  outerMesh.name = 'DesertCanyonOuter';
  group.add(outerMesh);

  // 3B. Inner Playable Desert Basin (800m x 800m @ 256x256 = 3.12m/vert, 176x176 on lowSpec)
  const innerSegs = lowSpec ? 176 : 256;
  const innerBuilt = buildDisplacedDesertPatch(800, 800, innerSegs, innerSegs, 0, 0, 0.0);
  const innerGeo = trackGeo(innerBuilt.geo);
  const innerMesh = new Mesh(innerGeo, terrainMat);
  innerMesh.receiveShadow = true;
  innerMesh.castShadow = false;
  innerMesh.name = 'DesertTerrain';
  group.add(innerMesh);

  // 3C. High-Density Suspension Proving Ground Overlay (144m x 268m @ ~1.1m/vert)
  const suspSegsX = lowSpec ? 80 : 128;
  const suspSegsZ = lowSpec ? 140 : 220;
  const suspBuilt = buildDisplacedDesertPatch(144, 268, suspSegsX, suspSegsZ, 114, -14, 0.015);
  const suspGeo = trackGeo(suspBuilt.geo);
  const suspMesh = new Mesh(suspGeo, terrainMat);
  suspMesh.receiveShadow = true;
  suspMesh.castShadow = false;
  suspMesh.name = 'DesertSuspensionPad';
  group.add(suspMesh);

  // ------------------------------------------------------------------ 4. Collision Boxes & Articulation Ramps
  const boxRows: number[][] = [];
  const addBox = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw: number, mu: number) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const ex = Math.abs(c) * hx + Math.abs(s) * hz;
    const ez = Math.abs(s) * hx + Math.abs(c) * hz;
    boxRows.push([cx, cy, cz, hx, hy, hz, c, s, mu, cx - ex, cx + ex, cz - ez, cz + ez]);
  };

  const sampleTmp: DesertSurfaceInfo = { h: 0, mu: 0.74, wDirt: 0, wAsphalt: 0, wRock: 0 };
  const ramps: DesertRamp[] = [];
  const concreteMat = trackMat(
    new MeshStandardMaterial({
      color: 0xffffff,
      map: concretePack.map,
      normalMap: concretePack.normalMap,
      roughnessMap: concretePack.roughnessMap,
      roughness: 0.90,
      metalness: 0.04,
    }),
  );
  const stripedMat = trackMat(
    new MeshStandardMaterial({
      color: 0xffffff,
      map: stripedPack.map,
      normalMap: stripedPack.normalMap,
      roughnessMap: stripedPack.roughnessMap,
      roughness: 0.82,
      metalness: 0.06,
    }),
  );
  const rockMat = trackMat(
    new MeshStandardMaterial({
      color: 0xffffff,
      map: rockPack.map,
      normalMap: rockPack.normalMap,
      normalScale: new Vector2(1.3, 1.3),
      roughnessMap: rockPack.roughnessMap,
      roughness: 0.92,
      metalness: 0.03,
    }),
  );
  const steelMat = trackMat(
    new MeshStandardMaterial({
      color: 0x9aa4ae,
      metalness: 0.78,
      roughness: 0.38,
    }),
  );
  const scrubMat = trackMat(
    new MeshStandardMaterial({
      color: 0x6f7349,
      roughness: 0.92,
      metalness: 0.0,
      side: DoubleSide,
    }),
  );

  // 4A. Concrete Articulation Ramps & Jump Crests (with solid back-wall crash protection)
  const addDesertRamp = (x: number, z: number, yaw: number, w: number, h: number, len: number) => {
    sampleDesertBase(x, z, sampleTmp);
    const baseY = sampleTmp.h - 0.08;
    ramps.push({ x, z, yaw, w, h, len, baseY });
    const rg = trackGeo(createBeveledRampGeometry(w, h, len));
    const rm = new Mesh(rg, concreteMat);
    rm.position.set(x, baseY, z);
    rm.rotation.y = yaw;
    rm.castShadow = true;
    rm.receiveShadow = true;
    group.add(rm);
    // Solid concrete back wall at the tall end so rear-face hits crash cleanly instead of sky-launching
    if (h >= 0.75) {
      const backDist = len * 0.5 - 0.24;
      const bx = x + Math.sin(yaw) * backDist;
      const bz = z + Math.cos(yaw) * backDist;
      const wallH = h - 0.12;
      addBox(bx, baseY + wallH * 0.5, bz, w * 0.5 - 0.06, wallH * 0.5, 0.24, yaw, 0.85);
    }
  };

  addDesertRamp(126, -68, 0, 5.5, 1.35, 12.0);
  addDesertRamp(132.5, -44, 0, 5.5, 1.65, 13.0);
  addDesertRamp(151, 92, 0, 12.0, 3.2, 22.0);
  addDesertRamp(-68, 125, -0.35, 11.0, 2.8, 19.0);

  // 4B. Striped Concrete Crash Barriers
  const barrierLen = 4.2;
  const barrierGeo = trackGeo(createJerseyBarrierGeometry(barrierLen));
  const barrierPlacements: { x: number; y: number; z: number; yaw: number }[] = [];

  for (let i = -2; i <= 2; i++) {
    const bx = i * 4.35;
    const bz = 246;
    sampleDesertBase(bx, bz, sampleTmp);
    barrierPlacements.push({ x: bx, y: sampleTmp.h, z: bz, yaw: Math.PI * 0.5 });
    addBox(bx, sampleTmp.h + 0.43, bz, 0.34, 0.45, barrierLen * 0.5, Math.PI * 0.5, 0.85);
  }
  for (let i = 0; i < 3; i++) {
    const yaw = 0.52;
    const bx = 13.5 + i * Math.sin(yaw) * 4.25;
    const bz = 140 + i * Math.cos(yaw) * 4.25;
    sampleDesertBase(bx, bz, sampleTmp);
    barrierPlacements.push({ x: bx, y: sampleTmp.h, z: bz, yaw });
    addBox(bx, sampleTmp.h + 0.43, bz, 0.34, 0.45, barrierLen * 0.5, yaw, 0.85);
  }
  for (let i = 0; i < 5; i++) {
    const bz = -95 + i * 26;
    for (const side of [-1, 1]) {
      const bx = 151 + side * 14.2;
      sampleDesertBase(bx, bz, sampleTmp);
      barrierPlacements.push({ x: bx, y: sampleTmp.h, z: bz, yaw: 0 });
      addBox(bx, sampleTmp.h + 0.43, bz, 0.34, 0.45, barrierLen * 0.5, 0, 0.85);
    }
  }

  const barrierInst = new InstancedMesh(barrierGeo, stripedMat, barrierPlacements.length);
  barrierInst.castShadow = true;
  barrierInst.receiveShadow = true;
  const dummyM = new Matrix4();
  const dummyP = new Vector3();
  const dummyQ = new Quaternion();
  const dummyS = new Vector3(1, 1, 1);
  const dummyE = new Euler();

  for (let i = 0; i < barrierPlacements.length; i++) {
    const bp = barrierPlacements[i];
    dummyP.set(bp.x, bp.y, bp.z);
    dummyE.set(0, bp.yaw, 0);
    dummyQ.setFromEuler(dummyE);
    dummyM.compose(dummyP, dummyQ, dummyS);
    barrierInst.setMatrixAt(i, dummyM);
  }
  barrierInst.instanceMatrix.needsUpdate = true;
  group.add(barrierInst);

  // 4C. Highway W-Beam Guardrails along the Desert Airstrip Shoulders (instanced)
  const railSegLen = 8.0;
  const railGeo = trackGeo(createGuardrailBeamGeometry(railSegLen));
  const postGeo = trackGeo(new CylinderGeometry(0.055, 0.06, 0.86, 8));
  const railPositions: { x: number; y: number; z: number }[] = [];
  for (let z = -220; z <= 212; z += railSegLen) {
    if ((z > -190 && z < -150) || (z > -20 && z < 35)) continue;
    for (const side of [-1, 1]) {
      const rx = side * 12.6;
      sampleDesertBase(rx, z, sampleTmp);
      railPositions.push({ x: rx, y: sampleTmp.h, z });
      addBox(rx, sampleTmp.h + 0.56, z, 0.14, 0.32, railSegLen * 0.5, 0, 0.55);
    }
  }
  const railInst = new InstancedMesh(railGeo, steelMat, railPositions.length);
  railInst.castShadow = !lowSpec;
  railInst.receiveShadow = true;
  const postInst = new InstancedMesh(postGeo, steelMat, railPositions.length * 2);
  postInst.castShadow = false;
  postInst.receiveShadow = true;

  for (let i = 0; i < railPositions.length; i++) {
    const rp = railPositions[i];
    dummyQ.identity();
    dummyP.set(rp.x, rp.y + 0.62, rp.z);
    dummyS.set(1, 1, 1);
    dummyM.compose(dummyP, dummyQ, dummyS);
    railInst.setMatrixAt(i, dummyM);

    for (let k = 0; k < 2; k++) {
      dummyP.set(rp.x, rp.y + 0.42, rp.z + (k === 0 ? -2.2 : 2.2));
      dummyM.compose(dummyP, dummyQ, dummyS);
      postInst.setMatrixAt(i * 2 + k, dummyM);
    }
  }
  railInst.instanceMatrix.needsUpdate = true;
  postInst.instanceMatrix.needsUpdate = true;
  group.add(railInst);
  group.add(postInst);

  // ------------------------------------------------------------------ 5. Instanced Canyon Mesas, Boulders & Scrub
  const rand = mulberry32(202607);

  // 5A. Striated Flat-Topped Sandstone Canyon Mesas / Buttes (Perimeter Rim)
  const mesaGeo = trackGeo(createCanyonMesaGeometry());
  const mesaCount = lowSpec ? 22 : 34;
  const mesaInst = new InstancedMesh(mesaGeo, rockMat, mesaCount);
  mesaInst.castShadow = false;
  mesaInst.receiveShadow = true;
  for (let i = 0; i < mesaCount; i++) {
    const ang = (i / mesaCount) * Math.PI * 2 + (rand() - 0.5) * 0.16;
    const dist = 370 + rand() * 165;
    const rx = Math.cos(ang) * dist;
    const rz = Math.sin(ang) * dist;
    sampleDesertBase(rx, rz, sampleTmp);
    const sx = 22 + rand() * 34;
    const sy = 20 + rand() * 36;
    const sz = 20 + rand() * 32;
    dummyP.set(rx, sampleTmp.h - 2.5, rz);
    dummyE.set((rand() - 0.5) * 0.05, rand() * Math.PI * 2, (rand() - 0.5) * 0.05);
    dummyQ.setFromEuler(dummyE);
    dummyS.set(sx, sy, sz);
    dummyM.compose(dummyP, dummyQ, dummyS);
    mesaInst.setMatrixAt(i, dummyM);
  }
  mesaInst.instanceMatrix.needsUpdate = true;
  group.add(mesaInst);

  // 5B. Sculpted Desert Boulders (with solid collision boxes)
  const boulderGeo = trackGeo(createBoulderGeometry());
  const boulderMatrices: Matrix4[] = [];
  const midBoulderTarget = lowSpec ? 65 : 115;
  for (let tries = 0; tries < midBoulderTarget * 4 && boulderMatrices.length < midBoulderTarget; tries++) {
    const bx = (rand() - 0.5) * 760;
    const bz = (rand() - 0.5) * 760;
    if (Math.abs(bx) < 28 && Math.abs(bz) < 285) continue;
    if (bx > 36 && bx < 195 && bz > -165 && bz < 140) continue;
    if (rallyLoopInfo(bx, bz).dist < 22) continue;
    sampleDesertBase(bx, bz, sampleTmp);
    const rScale = 1.2 + rand() * 3.8;
    const sx = rScale * (0.85 + rand() * 0.55);
    const sy = rScale * (0.65 + rand() * 0.55);
    const sz = rScale * (0.85 + rand() * 0.55);
    const yaw = rand() * Math.PI * 2;
    const m = new Matrix4();
    dummyP.set(bx, sampleTmp.h + sy * 0.34, bz);
    dummyE.set((rand() - 0.5) * 0.25, yaw, (rand() - 0.5) * 0.25);
    dummyQ.setFromEuler(dummyE);
    dummyS.set(sx, sy, sz);
    m.compose(dummyP, dummyQ, dummyS);
    boulderMatrices.push(m);
    addBox(bx, sampleTmp.h + sy * 0.35, bz, sx * 0.72, sy * 0.65, sz * 0.72, yaw, 0.85);
  }

  const boulderInst = new InstancedMesh(boulderGeo, rockMat, boulderMatrices.length);
  boulderInst.castShadow = !lowSpec;
  boulderInst.receiveShadow = true;
  for (let i = 0; i < boulderMatrices.length; i++) {
    boulderInst.setMatrixAt(i, boulderMatrices[i]);
  }
  boulderInst.instanceMatrix.needsUpdate = true;
  group.add(boulderInst);

  // 5C. Instanced Desert Dry Scrub / Sagebrush Clusters
  const scrubGeo = trackGeo(createDesertScrubGeometry());
  const scrubCount = lowSpec ? 140 : 280;
  const scrubMatrices: Matrix4[] = [];
  const scrubColor = new Color();
  for (let tries = 0; tries < scrubCount * 4 && scrubMatrices.length < scrubCount; tries++) {
    const sx = (rand() - 0.5) * 760;
    const sz = (rand() - 0.5) * 760;
    if (Math.abs(sx) < 16 && Math.abs(sz) < 270) continue;
    if (rallyLoopInfo(sx, sz).dist < 13.5) continue;
    if (sx > 48 && sx < 170 && sz > -140 && sz < 100) continue;
    sampleDesertBase(sx, sz, sampleTmp);
    const sc = 0.75 + rand() * 1.15;
    const m = new Matrix4();
    dummyP.set(sx, sampleTmp.h - 0.04, sz);
    dummyE.set(0, rand() * Math.PI * 2, 0);
    dummyQ.setFromEuler(dummyE);
    dummyS.set(sc * (0.9 + rand() * 0.35), sc * (0.85 + rand() * 0.4), sc * (0.9 + rand() * 0.35));
    m.compose(dummyP, dummyQ, dummyS);
    scrubMatrices.push(m);
  }
  const scrubInst = new InstancedMesh(scrubGeo, scrubMat, scrubMatrices.length);
  scrubInst.castShadow = false;
  scrubInst.receiveShadow = true;
  for (let i = 0; i < scrubMatrices.length; i++) {
    scrubInst.setMatrixAt(i, scrubMatrices[i]);
    scrubColor.setHSL(0.16 + rand() * 0.08, 0.24 + rand() * 0.12, 0.32 + rand() * 0.14);
    scrubInst.setColorAt(i, scrubColor);
  }
  scrubInst.instanceMatrix.needsUpdate = true;
  if (scrubInst.instanceColor) scrubInst.instanceColor.needsUpdate = true;
  group.add(scrubInst);

  // ------------------------------------------------------------------ 6. O(1) SpatialHashGrid for Boxes
  const boxCount = boxRows.length;
  const boxes = new Float32Array(boxCount * BOX_STRIDE);
  const gridItems: SpatialBoundsItem[] = [];
  for (let i = 0; i < boxCount; i++) {
    const r = boxRows[i];
    const o = i * BOX_STRIDE;
    for (let k = 0; k < BOX_STRIDE; k++) boxes[o + k] = r[k];
    gridItems.push({ minX: r[9], minZ: r[11], maxX: r[10], maxZ: r[12] });
  }
  const boxGrid = new SpatialHashGrid(gridItems, 18, 900);

  // ------------------------------------------------------------------ 7. Zero-GC Ground Query (Terrain + Concrete Ramps)
  const baseSample: DesertSurfaceInfo = { h: 0, mu: 0.74, wDirt: 0, wAsphalt: 0, wRock: 0 };

  const triOut: GroundSample = { h: 0, nx: 0, ny: 1, nz: 0, mu: 0.74 };
  const groundAt = (x: number, z: number, out: GroundSample, refY?: number): void => {
    sampleDesertBase(x, z, baseSample);
    // Query exact rendered GPU triangle height & normal (Priority: Suspension Pad -> Inner Basin -> Outer Canyon)
    const hitTri =
      sampleExactGridTri(suspBuilt.grid, x, z, triOut) ||
      sampleExactGridTri(innerBuilt.grid, x, z, triOut) ||
      sampleExactGridTri(outerBuilt.grid, x, z, triOut);

    let bestH = hitTri ? triOut.h : baseSample.h;
    let bestNx = hitTri ? triOut.nx : 0;
    let bestNy = hitTri ? triOut.ny : 1;
    let bestNz = hitTri ? triOut.nz : 0;
    let bestMu = baseSample.mu;

    for (let i = 0; i < ramps.length; i++) {
      const r = ramps[i];
      const dx = x - r.x;
      const dz = z - r.z;
      const c = Math.cos(r.yaw);
      const s = Math.sin(r.yaw);
      const lx = dx * c - dz * s;
      const lz = dx * s + dz * c;
      if (Math.abs(lx) > r.w * 0.5 || Math.abs(lz) > r.len * 0.5) continue;
      const t = (lz + r.len * 0.5) / r.len;
      const rh = r.baseY + t * r.h;
      if (rh > bestH && (refY === undefined || rh <= r.baseY + 0.65 || refY >= rh - 0.55)) {
        const slope = r.h / r.len;
        const rInv = 1 / Math.sqrt(slope * slope + 1);
        const lny = rInv;
        const lnz = -slope * rInv;
        bestH = rh;
        bestNx = lnz * s;
        bestNy = lny;
        bestNz = lnz * c;
        bestMu = 0.96;
      }
    }

    out.h = bestH;
    out.nx = bestNx;
    out.ny = bestNy;
    out.nz = bestNz;
    out.mu = bestMu;
    // Tire FX kind: brown dust only off the asphalt/concrete (see GroundSample.fx)
    out.fx = bestMu >= 0.9 ? SURFACE_FX_ASPHALT : SURFACE_FX_DIRT;
  };

  // ------------------------------------------------------------------ 8. Interactive Aerial Map Zones
  const mapZones: ArenaMapZone[] = [
    { num: 1, id: 'desert-airstrip', label: '1. Desert Highway & Crash Wall', markerX: 0, markerZ: 242, spawnX: 0, spawnZ: -40, teleportX: 0, teleportZ: -120, yaw: 0, defaultSpeedKmh: 150, category: 'crash' },
    { num: 2, id: 'desert-washboard', label: '2. Corrugated Washboard Road', markerX: 63, markerZ: -20, spawnX: 63, spawnZ: -145, teleportX: 63, teleportZ: -140, yaw: 0, defaultSpeedKmh: 85, category: 'suspension' },
    { num: 3, id: 'desert-moguls', label: '3. Rock Crawl Articulation Humps', markerX: 102, markerZ: -20, spawnX: 102, spawnZ: -138, teleportX: 102, teleportZ: -135, yaw: 0, defaultSpeedKmh: 55, category: 'suspension' },
    { num: 4, id: 'desert-jumps', label: '4. Concrete Ramps & Jump Crests', markerX: 151, markerZ: 22, spawnX: 151, spawnZ: -110, teleportX: 151, teleportZ: -105, yaw: 0, defaultSpeedKmh: 120, category: 'suspension' },
    { num: 5, id: 'desert-dunes', label: '5. Mojave Sand Dunes (East)', markerX: -145, markerZ: 40, spawnX: -110, spawnZ: -45, teleportX: -120, teleportZ: -35, yaw: -0.35, defaultSpeedKmh: 110, category: 'suspension' },
    { num: 6, id: 'desert-rally-north', label: '6. Banked Dirt Rally Trail (North)', markerX: -15, markerZ: 295, spawnX: -115, spawnZ: 250, teleportX: -105, teleportZ: 262, yaw: 1.35, defaultSpeedKmh: 115, category: 'crash' },
    { num: 7, id: 'desert-rally-south', label: '7. Red-Ochre Dirt Trail (South)', markerX: -15, markerZ: -275, spawnX: 85, spawnZ: -255, teleportX: 75, teleportZ: -265, yaw: -1.65, defaultSpeedKmh: 110, category: 'crash' },
    { num: 8, id: 'desert-boulders', label: '8. Canyon Boulder Field', markerX: -210, markerZ: -165, spawnX: -165, spawnZ: -190, teleportX: -175, teleportZ: -185, yaw: -0.7, defaultSpeedKmh: 95, category: 'crash' },
  ];

  // Safe flat spawn on the weathered desert highway
  const spawnX = 0;
  const spawnZ = -120;
  sampleDesertBase(spawnX, spawnZ, baseSample);

  return {
    id: DESERT_MAP_ID,
    name: 'Desert Proving Grounds',
    group,
    boxes,
    boxCount,
    boxGrid,
    spawnX,
    spawnY: baseSample.h,
    spawnZ,
    mapZones,
    groundAt,
    setWetness(wetness: number): void {
      desertPuddleUniforms.uPuddleWet.value = Math.max(0, Math.min(1, wetness));
      terrainMat.envMapIntensity = 0.25 + desertPuddleUniforms.uPuddleWet.value * 1.35;
    },
    queryBoxes(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number {
      return boxGrid.queryAABB(minX, minZ, maxX, maxZ, out, maxOut);
    },
    dispose(): void {
      for (let i = 0; i < disposablesGeo.length; i++) disposablesGeo[i].dispose();
      for (let i = 0; i < disposablesMat.length; i++) disposablesMat[i].dispose();
      group.traverse((obj: Object3D) => {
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
