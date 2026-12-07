import {
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Euler,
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
  ExtrudeGeometry,
  Texture,
  Vector2,
  Vector3,
} from 'three';
import { BOX_STRIDE, GroundSample } from './SoftBodySolver';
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
 * DesertArena ("Desert Proving Grounds")
 * --------------------------------------
 * BeamNG Johnson Valley / Flexbody Car Crash-inspired 1.6 km × 1.6 km off-road
 * desert proving ground implementing `LoadedModMap` for zero-GC physics integration:
 *  - High-subdivision displaced desert terrain synced 1:1 with analytical height & normal queries
 *  - 4-layer PBR multi-texture splatting (rippled sand, red-ochre dirt, weathered asphalt,
 *    sedimentary canyon rock) with macro world-space variation (zero tiling repetition)
 *  - Weathered asphalt desert airstrip/highway with NCAP crash barriers & W-beam guardrails
 *  - Winding compacted red-ochre dirt rally loop with banked desert corners
 *  - Undulating Mojave sand dunes & jump bowls (West)
 *  - Dedicated Suspension & Chassis Test Zone (East): corrugated washboard road,
 *    alternating rock-crawl articulation humps, beveled concrete ramps & jump crests
 *  - Sculpted sedimentary canyon mesas, beveled desert boulders, and instanced dry scrub
 *  - Per-zone surface friction (`mu`): 1.05 asphalt, 0.88 rock/concrete, 0.72 dirt, 0.56 sand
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

/** Smooth continuous trigonometric terrain waves (zero allocations, exact analytical derivatives). */
function duneElevation(x: number, z: number): number {
  const w1 = Math.sin(x * 0.017 + z * 0.011) * Math.cos(z * 0.014 - x * 0.008) * 3.4;
  const w2 = Math.sin(x * 0.041 - z * 0.032 + 1.2) * 1.15;
  const w3 = Math.cos(x * 0.085 + z * 0.068) * 0.32;
  return w1 + w2 + w3;
}

/**
 * Signed distance & banking angle to the winding compacted dirt rally loop.
 * Oval-like organic desert circuit wrapping around the airstrip & dunes.
 */
function rallyLoopInfo(x: number, z: number): { dist: number; bankSign: number } {
  // Organic warped ellipse centered at (-15, 10), rx ~ 235 m, rz ~ 285 m
  const cx = x + 15;
  const cz = z - 10;
  const ang = Math.atan2(cz, cx);
  const rx = 235 + Math.sin(ang * 3 + 0.6) * 34 + Math.cos(ang * 2 - 0.4) * 22;
  const rz = 285 + Math.cos(ang * 3 - 0.5) * 28;
  const nx = cx / rx;
  const nz = cz / rz;
  const rad = Math.hypot(nx, nz) || 1e-4;
  const approxScale = Math.hypot(rx * Math.cos(ang), rz * Math.sin(ang));
  const signedDist = (rad - 1.0) * approxScale;
  return { dist: Math.abs(signedDist), bankSign: signedDist };
}

/**
 * Evaluates exact desert terrain height, surface friction `mu`, and 4-layer splat weights
 * at any world `(x, z)` coordinate. Zero heap allocations.
 */
function sampleDesertBase(x: number, z: number, out: DesertSurfaceInfo): void {
  // 1. Weathered Asphalt Desert Airstrip / Highway Stretch (x in [-11, 11], z in [-265, 265])
  const stripHalfW = 10.5;
  const stripX = Math.abs(x) - stripHalfW;
  const stripZ = Math.abs(z) - 260;
  const stripDist = Math.max(stripX, stripZ);
  const wAsphalt = 1 - smoothstep(0.0, 2.8, stripDist);

  // 2. Suspension & Chassis Test Zone (East: x in [44, 185], z in [-155, 130])
  const suspZoneX = Math.max(44 - x, x - 185);
  const suspZoneZ = Math.max(-155 - z, z - 130);
  const suspMask = 1 - smoothstep(0.0, 14.0, Math.max(suspZoneX, suspZoneZ));

  // Corrugated Washboard Road (x in [52, 74], z in [-135, 95])
  const wbMask =
    (1 - smoothstep(0, 3.0, Math.abs(x - 63) - 8.5)) *
    (1 - smoothstep(0, 8.0, Math.abs(z + 20) - 108));
  const washboardH = wbMask * (0.068 * Math.sin(z * 2.15) + 0.022 * Math.sin(z * 4.3));

  // Alternating Rock Crawl Humps / Articulation Moguls (x in [88, 116], z in [-130, 90])
  const mogulMask =
    (1 - smoothstep(0, 3.2, Math.abs(x - 102) - 10.0)) *
    (1 - smoothstep(0, 9.0, Math.abs(z + 20) - 102));
  const leftSide = smoothstep(-2.5, 2.5, x - 102);
  const mogulWaveL = 0.5 + 0.5 * Math.sin(z * 0.52);
  const mogulWaveR = 0.5 + 0.5 * Math.sin(z * 0.52 + Math.PI);
  const mogulH = mogulMask * (0.42 * (mogulWaveL * leftSide + mogulWaveR * (1 - leftSide)));

  // Double-Crest Jump Pad (x in [136, 166], z in [-115, 85])
  const jumpLaneMask =
    (1 - smoothstep(0, 3.5, Math.abs(x - 151) - 10.5)) *
    (1 - smoothstep(0, 10.0, Math.abs(z + 15) - 92));
  const crest1 = Math.exp(-((z + 55) * (z + 55)) / 180) * 2.15;
  const crest2 = Math.exp(-((z - 22) * (z - 22)) / 240) * 2.85;
  const jumpCrestH = jumpLaneMask * (crest1 + crest2);

  // 3. Winding Compacted Red-Ochre Dirt Rally Trail with Banked Corners
  const loop = rallyLoopInfo(x, z);
  const trailHalfW = 10.5;
  const wLoop = 1 - smoothstep(trailHalfW - 2.0, trailHalfW + 5.5, loop.dist);
  // Connector dirt spur from south airstrip into the east suspension zone & west dunes
  const spurDist = Math.abs(z + 175) - 6.5;
  const spurSpan = Math.max(-245 - x, x - 185);
  const wSpur = (1 - smoothstep(0, 4.5, Math.max(spurDist, spurSpan))) * (1 - wAsphalt);
  // Suspension zone access dirt pad
  const wSuspDirt = Math.max(wbMask, jumpLaneMask) * 0.85;
  const wDirt = clamp01(Math.max(wLoop, wSpur, wSuspDirt) * (1 - wAsphalt));

  // Banked corner cant along the rally loop (outer edge tilts upward smoothly)
  const bankAmt = clamp01(1 - loop.dist / (trailHalfW + 6.0));
  const cornerBank = bankAmt * Math.max(-1.4, Math.min(2.6, loop.bankSign * 0.14));

  // 4. Undulating Mojave Sand Dunes (stronger to the West & North-West, calm near airstrip & suspension zone)
  const flatClearance = Math.max(
    1 - smoothstep(14, 48, Math.max(Math.abs(x) - 10, Math.abs(z) - 270)),
    suspMask,
  );
  const westDuneBoost = 1.0 + smoothstep(-35, -180, x) * 1.15;
  const rawDunes = duneElevation(x, z) * westDuneBoost * (1 - flatClearance * 0.96);
  // Keep rally trail smoothly graded on top of rolling terrain
  const duneH = rawDunes * (1 - wLoop * 0.62) + cornerBank;

  // 5. Layered Canyon Perimeter Rim (r > 475 m rises smoothly into sedimentary cliffs)
  const rad = Math.hypot(x, z);
  const rimT = smoothstep(465, 690, rad);
  const rimNoise = 0.72 + 0.28 * Math.sin(Math.atan2(z, x) * 9.0 + rad * 0.015);
  // Terraced mesa steps for realistic sedimentary sandstone cliffs
  const rawRim = rimT * rimT * 62.0 * rimNoise;
  const terrace = Math.floor(rawRim / 9.0) * 9.0 + smoothstep(0.15, 0.85, (rawRim % 9.0) / 9.0) * 9.0;
  const canyonRimH = rawRim * 0.62 + terrace * 0.38;

  // 6. Combined elevation & rock splat weight
  const h = (duneH + washboardH + mogulH + jumpCrestH) * (1 - wAsphalt) + canyonRimH;
  const wRock = clamp01(
    Math.max(
      smoothstep(5.5, 18.0, canyonRimH),
      mogulMask * 0.92,
    ) * (1 - wAsphalt),
  );

  // 7. Authentic per-surface friction `mu`
  // Asphalt: 1.05 | Rock/Moguls: 0.88 | Compacted Dirt Trail: 0.72 | Loose Desert Sand: 0.56
  const wSand = clamp01(1 - wAsphalt - wDirt - wRock);
  const totalW = wAsphalt + wDirt + wRock + wSand || 1;
  const mu = (wAsphalt * 1.05 + wRock * 0.88 + wDirt * 0.72 + wSand * 0.56) / totalW;

  out.h = h;
  out.mu = mu;
  out.wDirt = wDirt;
  out.wAsphalt = wAsphalt;
  out.wRock = wRock;
}

/** Builds a smooth sculpted sedimentary boulder geometry (zero blocky cubes). */
function createBoulderGeometry(): BufferGeometry {
  const geo = new IcosahedronGeometry(1.0, 2);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const n1 = Math.sin(vx * 3.1 + vz * 2.4) * Math.cos(vy * 2.9 - vx * 1.7);
    const n2 = Math.sin(vz * 5.2 - vy * 4.1) * 0.35;
    // Slightly flatten bottom & stratify top like weathered sandstone
    const strata = Math.sin(vy * 7.5) * 0.06;
    const scale = 0.88 + n1 * 0.16 + n2 * 0.08 + strata;
    const ySquash = vy < 0 ? 0.62 : 0.78;
    pos.setXYZ(i, vx * scale, vy * scale * ySquash, vz * scale);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Builds a smooth beveled Jersey concrete safety barrier geometry. */
function createJerseyBarrierGeometry(length: number): BufferGeometry {
  const shape = new Shape();
  // Classic NJ sloped safety barrier cross-section (0.62m wide base, 0.86m tall, 0.22m top)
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

/** Builds a smooth beveled W-beam highway guardrail panel geometry. */
function createGuardrailBeamGeometry(length: number): BufferGeometry {
  const shape = new Shape();
  // Corrugated W-beam steel profile (0.32m tall, 0.09m deep)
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

/** Builds an organic multi-frond desert sagebrush / dry scrub cluster (no primitive cones!). */
function createDesertScrubGeometry(): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vBase = 0;

  // 7 arched organic shrub blades fanning outward in a natural desert bush silhouette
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
  // Subtle rounded crest lip at the top of the ramp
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
  // Align extrusion width along X and ramp length along +Z
  geo.translate(0, 0, -w * 0.5);
  geo.rotateY(-Math.PI * 0.5);
  geo.computeVertexNormals();
  return geo;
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

  // ------------------------------------------------------------------ 2. Displaced Desert Terrain Mesh
  const terrainSize = 1520;
  const segs = lowSpec ? 128 : 192;
  const terrainGeo = trackGeo(new PlaneGeometry(terrainSize, terrainSize, segs, segs));
  terrainGeo.rotateX(-Math.PI / 2);

  const posAttr = terrainGeo.getAttribute('position');
  const vCount = posAttr.count;
  const colors = new Float32Array(vCount * 3);
  const sampleTmp: DesertSurfaceInfo = { h: 0, mu: 0.72, wDirt: 0, wAsphalt: 0, wRock: 0 };

  for (let i = 0; i < vCount; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    sampleDesertBase(vx, vz, sampleTmp);
    posAttr.setY(i, sampleTmp.h);
    // Vertex color carries 4-layer splat weights:
    // R = red-ochre compacted dirt trail, G = weathered asphalt, B = layered canyon rock, remainder = rippled desert sand
    colors[i * 3] = sampleTmp.wDirt;
    colors[i * 3 + 1] = sampleTmp.wAsphalt;
    colors[i * 3 + 2] = sampleTmp.wRock;
  }
  terrainGeo.setAttribute('color', new Float32BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();

  // Multi-texture splatting MeshStandardMaterial: blends sand, dirt, weathered asphalt & canyon rock
  // at micro-grain detail scale + macro world-space color/roughness variation (zero tiling repetition).
  const terrainMat = trackMat(
    new MeshStandardMaterial({
      color: 0xffffff,
      map: sandPack.map,
      normalMap: sandPack.normalMap,
      normalScale: new Vector2(1.05, 1.05),
      roughnessMap: sandPack.roughnessMap,
      roughness: 0.94,
      metalness: 0.02,
      vertexColors: true,
    }),
  );

  terrainMat.onBeforeCompile = (shader) => {
    shader.uniforms.uDirtMap = { value: dirtPack.map };
    shader.uniforms.uAsphaltMap = { value: asphaltPack.map };
    shader.uniforms.uRockMap = { value: rockPack.map };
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
         uniform sampler2D uDirtRough;
         uniform sampler2D uAsphaltRough;
         uniform sampler2D uRockRough;
         varying vec3 vDesertWorldPos;
         varying vec3 vSplatW;`,
      )
      .replace(
        '#include <map_fragment>',
        `
         // Sharp micro-grain UV (1 tile per 10.5 m) + macro world variation to kill tiling repetition
         vec2 uvMicro = vDesertWorldPos.xz * 0.095;
         vec2 uvMacro = vDesertWorldPos.xz * 0.017;
         float wDirt = clamp(vSplatW.r, 0.0, 1.0);
         float wAsph = clamp(vSplatW.g, 0.0, 1.0);
         float wRock = clamp(vSplatW.b, 0.0, 1.0);
         float wSand = clamp(1.0 - wDirt - wAsph - wRock, 0.0, 1.0);
         float wSum = max(0.001, wSand + wDirt + wAsph + wRock);
         wSand /= wSum; wDirt /= wSum; wAsph /= wSum; wRock /= wSum;

         vec3 cSand = texture2D(map, uvMicro).rgb;
         vec3 cDirt = texture2D(uDirtMap, uvMicro * 1.12).rgb;
         vec3 cAsph = texture2D(uAsphaltMap, uvMicro * 1.45).rgb;
         vec3 cRock = texture2D(uRockMap, vec2(vDesertWorldPos.x * 0.045 + vDesertWorldPos.z * 0.045, vDesertWorldPos.y * 0.14)).rgb;

         // Macro desert geological tint variation (breaks up distant repetition cleanly)
         float macroVar = 0.90 + 0.18 * sin(uvMacro.x * 2.3 + cos(uvMacro.y * 1.9)) * cos(uvMacro.y * 2.1 - uvMacro.x * 1.1);
         vec3 blended = (cSand * wSand + cDirt * wDirt + cRock * wRock) * macroVar + cAsph * wAsph;

         // Crisp weathered yellow dashed centerline & white edge lines on the desert airstrip
         if (wAsph > 0.65) {
           float ax = abs(vDesertWorldPos.x);
           float dash = step(0.45, fract(vDesertWorldPos.z * 0.075));
           if (ax < 0.14 && dash > 0.5) {
             blended = mix(blended, vec3(0.84, 0.66, 0.22), 0.72 * wAsph);
           } else if (ax > 9.35 && ax < 9.65) {
             blended = mix(blended, vec3(0.82, 0.80, 0.75), 0.62 * wAsph);
           }
         }
         diffuseColor.rgb = blended;`,
      )
      .replace(
        '#include <color_fragment>',
        `// Vertex colors already consumed as 4-layer splat weights above`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
         vec2 rUv = vDesertWorldPos.xz * 0.095;
         float rSand = texture2D(roughnessMap, rUv).g;
         float rDirt = texture2D(uDirtRough, rUv * 1.12).g;
         float rAsph = texture2D(uAsphaltRough, rUv * 1.45).g;
         float rRock = texture2D(uRockRough, rUv * 0.65).g;
         float rwD = clamp(vSplatW.r, 0.0, 1.0);
         float rwA = clamp(vSplatW.g, 0.0, 1.0);
         float rwR = clamp(vSplatW.b, 0.0, 1.0);
         float rwS = clamp(1.0 - rwD - rwA - rwR, 0.0, 1.0);
         float rwSum = max(0.001, rwS + rwD + rwA + rwR);
         roughnessFactor *= (rSand * rwS + rDirt * rwD + rAsph * rwA + rRock * rwR) / rwSum;`,
      );
  };
  terrainMat.customProgramCacheKey = () => 'flexweb-desert-splat-v1';

  const terrainMesh = new Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = false;
  terrainMesh.name = 'DesertTerrain';
  group.add(terrainMesh);

  // ------------------------------------------------------------------ 3. Collision Boxes & Articulation Ramps
  const boxRows: number[][] = [];
  const addBox = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw: number, mu: number) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const ex = Math.abs(c) * hx + Math.abs(s) * hz;
    const ez = Math.abs(s) * hx + Math.abs(c) * hz;
    boxRows.push([cx, cy, cz, hx, hy, hz, c, s, mu, cx - ex, cx + ex, cz - ez, cz + ez]);
  };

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
      normalScale: new Vector2(1.25, 1.25),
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

  // 3A. Concrete Articulation Ramps & Jump Crests (East Suspension Zone)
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
    // Solid concrete back wall at the tall end (lz = +len/2) so driving into the rear face
    // crashes solidly instead of teleporting/launching the car onto the ramp deck.
    if (h >= 0.75) {
      const backDist = len * 0.5 - 0.24;
      const bx = x + Math.sin(yaw) * backDist;
      const bz = z + Math.cos(yaw) * backDist;
      const wallH = h - 0.12;
      addBox(bx, baseY + wallH * 0.5, bz, w * 0.5 - 0.06, wallH * 0.5, 0.24, yaw, 0.85);
    }
  };

  // Articulation offset concrete ramps + desert canyon launch ramp
  addDesertRamp(126, -68, 0, 5.5, 1.35, 12.0);
  addDesertRamp(132.5, -44, 0, 5.5, 1.65, 13.0);
  addDesertRamp(151, 92, 0, 12.0, 3.2, 22.0);
  addDesertRamp(-68, 125, -0.35, 11.0, 2.8, 19.0);

  // 3B. Striped Concrete Crash Barriers at North End of Desert Airstrip + Roadside Jersey Barriers
  const barrierLen = 4.2;
  const barrierGeo = trackGeo(createJerseyBarrierGeometry(barrierLen));
  const barrierPlacements: { x: number; y: number; z: number; yaw: number }[] = [];

  // North Airstrip NCAP / Offset Crash Wall (z = +245)
  for (let i = -2; i <= 2; i++) {
    const bx = i * 4.35;
    const bz = 246;
    sampleDesertBase(bx, bz, sampleTmp);
    barrierPlacements.push({ x: bx, y: sampleTmp.h, z: bz, yaw: Math.PI * 0.5 });
    addBox(bx, sampleTmp.h + 0.43, bz, 0.34, 0.45, barrierLen * 0.5, Math.PI * 0.5, 0.85);
  }
  // Angled 30° deflecting barrier on right airstrip shoulder
  for (let i = 0; i < 3; i++) {
    const yaw = 0.52;
    const bx = 13.5 + i * Math.sin(yaw) * 4.25;
    const bz = 140 + i * Math.cos(yaw) * 4.25;
    sampleDesertBase(bx, bz, sampleTmp);
    barrierPlacements.push({ x: bx, y: sampleTmp.h, z: bz, yaw });
    addBox(bx, sampleTmp.h + 0.43, bz, 0.34, 0.45, barrierLen * 0.5, yaw, 0.85);
  }
  // Striped safety barriers framing the suspension jump pad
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

  // 3C. Highway W-Beam Guardrails along the Desert Airstrip Shoulders (instanced beams + posts)
  const railSegLen = 8.0;
  const railGeo = trackGeo(createGuardrailBeamGeometry(railSegLen));
  const postGeo = trackGeo(new CylinderGeometry(0.055, 0.06, 0.86, 8));
  const railPositions: { x: number; y: number; z: number }[] = [];
  for (let z = -220; z <= 212; z += railSegLen) {
    // Leave clean drive-out gaps to East Suspension Zone & West Dunes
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

  // ------------------------------------------------------------------ 4. Sculpted Canyon Mesas, Desert Boulders & Dry Scrub (InstancedMesh)
  const rand = mulberry32(202607);
  const boulderGeo = trackGeo(createBoulderGeometry());

  // 4A. Monumental Layered Canyon Rock Formations & Scattered Boulders
  const boulderMatrices: Matrix4[] = [];
  // Dramatic perimeter canyon rock spires / mesas
  for (let i = 0; i < 28; i++) {
    const ang = (i / 28) * Math.PI * 2 + (rand() - 0.5) * 0.14;
    const dist = 365 + rand() * 145;
    const rx = Math.cos(ang) * dist;
    const rz = Math.sin(ang) * dist;
    sampleDesertBase(rx, rz, sampleTmp);
    const sx = 16 + rand() * 24;
    const sy = 14 + rand() * 22;
    const sz = 14 + rand() * 22;
    const m = new Matrix4();
    dummyP.set(rx, sampleTmp.h + sy * 0.25, rz);
    dummyE.set((rand() - 0.5) * 0.15, rand() * Math.PI * 2, (rand() - 0.5) * 0.15);
    dummyQ.setFromEuler(dummyE);
    dummyS.set(sx, sy, sz);
    m.compose(dummyP, dummyQ, dummyS);
    boulderMatrices.push(m);
  }

  // Mid-field desert boulders (avoiding airstrip, rally trail, and suspension lanes)
  const midBoulderTarget = lowSpec ? 65 : 110;
  for (let tries = 0; tries < midBoulderTarget * 4 && boulderMatrices.length < 28 + midBoulderTarget; tries++) {
    const bx = (rand() - 0.5) * 760;
    const bz = (rand() - 0.5) * 760;
    if (Math.abs(bx) < 28 && Math.abs(bz) < 285) continue; // clear airstrip
    if (bx > 36 && bx < 195 && bz > -165 && bz < 140) continue; // clear suspension zone
    if (rallyLoopInfo(bx, bz).dist < 22) continue; // clear rally trail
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
    // Solid collision box fitted inside the boulder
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

  // 4B. Instanced Desert Dry Scrub / Sagebrush Clusters (organic multi-frond geometry)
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
    // Subtle natural olive / sage / dry-straw tint per bush
    scrubColor.setHSL(0.16 + rand() * 0.08, 0.24 + rand() * 0.12, 0.32 + rand() * 0.14);
    scrubInst.setColorAt(i, scrubColor);
  }
  scrubInst.instanceMatrix.needsUpdate = true;
  if (scrubInst.instanceColor) scrubInst.instanceColor.needsUpdate = true;
  group.add(scrubInst);

  // ------------------------------------------------------------------ 5. O(1) SpatialHashGrid for Boxes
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

  // ------------------------------------------------------------------ 6. Zero-GC Ground Query (Terrain + Concrete Ramps)
  const baseSample: DesertSurfaceInfo = { h: 0, mu: 0.72, wDirt: 0, wAsphalt: 0, wRock: 0 };
  const samplePx: DesertSurfaceInfo = { h: 0, mu: 0.72, wDirt: 0, wAsphalt: 0, wRock: 0 };
  const sampleMx: DesertSurfaceInfo = { h: 0, mu: 0.72, wDirt: 0, wAsphalt: 0, wRock: 0 };
  const samplePz: DesertSurfaceInfo = { h: 0, mu: 0.72, wDirt: 0, wAsphalt: 0, wRock: 0 };
  const sampleMz: DesertSurfaceInfo = { h: 0, mu: 0.72, wDirt: 0, wAsphalt: 0, wRock: 0 };

  const groundAt = (x: number, z: number, out: GroundSample, refY?: number): void => {
    sampleDesertBase(x, z, baseSample);
    const eps = 0.45;
    sampleDesertBase(x + eps, z, samplePx);
    sampleDesertBase(x - eps, z, sampleMx);
    sampleDesertBase(x, z + eps, samplePz);
    sampleDesertBase(x, z - eps, sampleMz);

    const dhdx = (samplePx.h - sampleMx.h) / (2 * eps);
    const dhdz = (samplePz.h - sampleMz.h) / (2 * eps);
    const invN = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);

    let bestH = baseSample.h;
    let bestNx = -dhdx * invN;
    let bestNy = invN;
    let bestNz = -dhdz * invN;
    let bestMu = baseSample.mu;

    // Check smooth beveled concrete articulation & launch ramps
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
  };

  // ------------------------------------------------------------------ 7. Interactive Aerial Map Zones
  const mapZones: ArenaMapZone[] = [
    { num: 1, id: 'desert-airstrip', label: '1. Desert Airstrip & Crash Wall', markerX: 0, markerZ: 242, spawnX: 0, spawnZ: -40, teleportX: 0, teleportZ: -120, yaw: 0, defaultSpeedKmh: 150, category: 'crash' },
    { num: 2, id: 'desert-washboard', label: '2. Corrugated Washboard Road', markerX: 63, markerZ: -20, spawnX: 63, spawnZ: -145, teleportX: 63, teleportZ: -140, yaw: 0, defaultSpeedKmh: 85, category: 'suspension' },
    { num: 3, id: 'desert-moguls', label: '3. Rock Crawl Articulation Humps', markerX: 102, markerZ: -20, spawnX: 102, spawnZ: -138, teleportX: 102, teleportZ: -135, yaw: 0, defaultSpeedKmh: 55, category: 'suspension' },
    { num: 4, id: 'desert-jumps', label: '4. Concrete Ramps & Jump Crests', markerX: 151, markerZ: 22, spawnX: 151, spawnZ: -110, teleportX: 151, teleportZ: -105, yaw: 0, defaultSpeedKmh: 120, category: 'suspension' },
    { num: 5, id: 'desert-dunes', label: '5. Mojave Sand Dunes (West)', markerX: -145, markerZ: 40, spawnX: -110, spawnZ: -45, teleportX: -120, teleportZ: -35, yaw: -0.35, defaultSpeedKmh: 110, category: 'suspension' },
    { num: 6, id: 'desert-rally-north', label: '6. Banked Dirt Rally Trail (North)', markerX: -15, markerZ: 295, spawnX: -115, spawnZ: 250, teleportX: -105, teleportZ: 262, yaw: 1.35, defaultSpeedKmh: 115, category: 'crash' },
    { num: 7, id: 'desert-rally-south', label: '7. Red-Ochre Dirt Trail (South)', markerX: -15, markerZ: -275, spawnX: 85, spawnZ: -255, teleportX: 75, teleportZ: -265, yaw: -1.65, defaultSpeedKmh: 110, category: 'crash' },
    { num: 8, id: 'desert-boulders', label: '8. Canyon Boulder Field', markerX: -210, markerZ: -165, spawnX: -165, spawnZ: -190, teleportX: -175, teleportZ: -185, yaw: -0.7, defaultSpeedKmh: 95, category: 'crash' },
  ];

  // Safe flat spawn on the weathered desert airstrip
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
    queryBoxes(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number {
      return boxGrid.queryAABB(minX, minZ, maxX, maxZ, out, maxOut);
    },
    dispose(): void {
      for (let i = 0; i < disposablesGeo.length; i++) disposablesGeo[i].dispose();
      for (let i = 0; i < disposablesMat.length; i++) disposablesMat[i].dispose();
      // Shared TextureFactory textures are kept in VRAM cache (checked via isSharedTextureFactoryTexture)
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
