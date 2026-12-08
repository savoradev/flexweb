import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  ClampToEdgeWrapping,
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
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Quaternion,
  Texture,
  Vector2,
  Vector3,
} from 'three';
import { BOX_STRIDE, GroundSample } from './SoftBodySolver';
import { SpatialBoundsItem, SpatialHashGrid } from './SpatialHashGrid';
import type { ArenaMapZone } from './CrashArena';
import type { LoadedModMap } from './ModMapLoader';
import {
  getWeatheredAsphaltTextures,
  isSharedTextureFactoryTexture,
} from './TextureFactory';

/**
 * SnowMountainArena ("Alpine Snow Valley")
 * ----------------------------------------
 * Giant 2.1 km x 2.1 km open-world snowy mountain valley with full road network,
 * zero crash-test obstacles, and real-time dynamic snow clearing / 3D tire ruts:
 *  - As the vehicle drives over fresh snow (on roads or off-road), a sliding 512x512
 *    GPU snow-mask texture records exact tire paths (R = cleared depth, G = pushed snow berms).
 *  - The high-density snow mesh around the car physically depresses vertices into 3D ruts
 *    and strips away the snow layer in the fragment shader, revealing dark wet asphalt & road
 *    markings on roads or packed frozen earth off-road.
 *  - Includes scenic alpine loop highway (~1.9 km), central valley avenue, winding S-curve
 *    mountain road, instanced snow-capped pine forest, alpine boulders, snow poles, and light
 *    drifting snowfall. Zero per-frame heap allocations.
 */

export const SNOW_MAP_ID = 'alpine-snow-valley';

interface SnowSurfaceInfo {
  h: number;
  mu: number;
  wRoad: number;
  wRock: number;
}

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

/** Distance to the giant scenic alpine ring road (~1.9 km circumference). */
function alpineLoopDist(x: number, z: number): number {
  const ang = Math.atan2(z, x);
  const rx = 415 + Math.sin(ang * 3 + 0.5) * 52 + Math.cos(ang * 2 - 0.3) * 28;
  const rz = 455 + Math.cos(ang * 3 - 0.6) * 44;
  const nx = x / rx;
  const nz = z / rz;
  const rad = Math.hypot(nx, nz) || 1e-4;
  const approxScale = Math.hypot(rx * Math.cos(ang), rz * Math.sin(ang));
  return Math.abs((rad - 1.0) * approxScale);
}

/**
 * Exact analytical snow valley terrain height, road mask, rock mask & base friction.
 * Shared 1:1 between visual meshes and physics `groundAt()` queries.
 */
function sampleSnowTerrain(x: number, z: number, out: SnowSurfaceInfo): void {
  // 1. Central Valley Highway (x in [-6.5, 6.5], z in [-455, 455])
  const mainRoadDist = Math.max(Math.abs(x) - 6.2, Math.abs(z) - 455);
  const wMainRoad = 1 - smoothstep(0.0, 2.4, mainRoadDist);

  // 2. Winding East-West Mountain Pass Road (z = sin(x * 0.0085) * 68, x in [-430, 430])
  const ewCenterZ = Math.sin(x * 0.0085) * 68;
  const ewRoadDist = Math.max(Math.abs(z - ewCenterZ) - 5.4, Math.abs(x) - 430);
  const wEwRoad = 1 - smoothstep(0.0, 2.4, ewRoadDist);

  // 3. Giant Scenic Alpine Ring Road (width ~11.5m)
  const loopD = alpineLoopDist(x, z);
  const wLoopRoad = 1 - smoothstep(5.4, 7.8, loopD);

  // 4. Flat Scenic Overlook / Start Plaza (x in [-24, 24], z in [-126, -78])
  const plazaDist = Math.max(Math.abs(x) - 22, Math.abs(z + 102) - 22);
  const wPlaza = 1 - smoothstep(0.0, 3.0, plazaDist);

  const wRoad = clamp01(Math.max(wMainRoad, wEwRoad, wLoopRoad, wPlaza));

  // 5. Gentle rolling snowy valley hills (smoothly graded across roads so driving is silky-smooth)
  const rolling =
    Math.sin(x * 0.007 + z * 0.005) * 4.2 +
    Math.cos(x * 0.011 - z * 0.009) * 2.6 +
    Math.sin(x * 0.022 + z * 0.019) * 0.85;
  // Flatten spawn plaza cleanly
  const spawnFlat = 1 - smoothstep(26, 65, Math.hypot(x, z + 102));
  const valleyH = rolling * (1 - spawnFlat * 0.96) * (1 - wRoad * 0.28);

  // 6. Majestic Alpine Mountain Perimeter (r > 540 m rises smoothly up to 125 m peaks)
  const rad = Math.hypot(x, z);
  const ang = Math.atan2(z, x);
  const mtnT = smoothstep(535, 960, rad);
  const ridge =
    0.72 +
    0.26 * Math.sin(ang * 7.0 + rad * 0.008) +
    0.14 * Math.cos(ang * 13.0 - rad * 0.006) +
    0.08 * Math.sin(ang * 21.0);
  const mtnH = mtnT * mtnT * 128.0 * ridge;

  const h = valleyH + mtnH;
  const wRock = clamp01(smoothstep(26, 72, mtnH) * (1 - wRoad));

  // Friction: dry/cold alpine asphalt (~0.96) | fresh deep snow (~0.50) | alpine rock (~0.78)
  const mu = wRoad * 0.96 + (1 - wRoad) * (wRock * 0.78 + (1 - wRock) * 0.50);

  out.h = h;
  out.mu = mu;
  out.wRoad = wRoad;
  out.wRock = wRock;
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

/** Builds a cold grey-slate alpine granite texture pack (zero desert orange/red tones). */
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
      const segs = tr.branches * 2;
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
  const asphaltPack = getWeatheredAsphaltTextures(lowSpec);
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
    uAsphaltMap: { value: asphaltPack.map },
    uAsphaltNormal: { value: asphaltPack.normalMap },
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
      shader.uniforms.uAsphaltMap = snowUniforms.uAsphaltMap;
      shader.uniforms.uAsphaltNormal = snowUniforms.uAsphaltNormal;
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
           vRoadRockW = color.rg;
           ${
             enableVertexDisplacement
               ? `vec2 mUvV = (wp0.xz - uMaskOrigin) / uMaskSpan + 0.5;
                  if (mUvV.x > 0.01 && mUvV.x < 0.99 && mUvV.y > 0.01 && mUvV.y < 0.99) {
                    vec2 mSample = texture2D(uSnowMask, vec2(mUvV.x, 1.0 - mUvV.y)).rg;
                    // Off-road snow blanket sits +0.20m above frozen ground; tires carve deep 3D ruts (-0.24m) & raised side berms (+0.075m)
                    float snowLayer = (1.0 - color.r) * (1.0 - color.g * 0.85);
                    transformed.y += snowLayer * (0.20 - mSample.r * 0.24 + mSample.g * 0.075 * (1.0 - mSample.r));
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
           uniform sampler2D uAsphaltMap;
           uniform sampler2D uAsphaltNormal;
           uniform sampler2D uRockMap;
           uniform float uPuddleWet;
           varying vec3 vSnowWorldPos;
           varying vec2 vRoadRockW;
           // Exact analytical road mask per pixel so asphalt roads stay razor-sharp at every distance (never turn into snow)
           float exactSnowRoadMask(vec2 wp) {
             float mainD = max(abs(wp.x) - 6.2, abs(wp.y) - 455.0);
             float wMain = 1.0 - smoothstep(0.0, 1.8, mainD);
             float ewZ = sin(wp.x * 0.0085) * 68.0;
             float ewD = max(abs(wp.y - ewZ) - 5.4, abs(wp.x) - 430.0);
             float wEw = 1.0 - smoothstep(0.0, 1.8, ewD);
             float ang = atan(wp.y, wp.x);
             float rx = 415.0 + sin(ang * 3.0 + 0.5) * 52.0 + cos(ang * 2.0 - 0.3) * 28.0;
             float rz = 455.0 + cos(ang * 3.0 - 0.6) * 44.0;
             float rad = max(0.0001, length(vec2(wp.x / rx, wp.y / rz)));
             float approxScale = length(vec2(rx * cos(ang), rz * sin(ang)));
             float loopD = abs((rad - 1.0) * approxScale);
             float wLoop = 1.0 - smoothstep(5.4, 7.2, loopD);
             float plazaD = max(abs(wp.x) - 22.0, abs(wp.y + 102.0) - 22.0);
             float wPlaza = 1.0 - smoothstep(0.0, 2.2, plazaD);
             return clamp(max(max(wMain, wEw), max(wLoop, wPlaza)), 0.0, 1.0);
           }`,
        )
        .replace(
          '#include <map_fragment>',
          `
           vec2 uvS = vSnowWorldPos.xz * 0.14;
           float wRoad = exactSnowRoadMask(vSnowWorldPos.xz);
           float wRock = clamp(vRoadRockW.g, 0.0, 1.0);

           // Sample dynamic tire snow-clearing mask (R = snow removed/rutted, G = side snow berm)
           vec2 mUv = (vSnowWorldPos.xz - uMaskOrigin) / uMaskSpan + 0.5;
           float insideMask = step(0.01, mUv.x) * step(mUv.x, 0.99) * step(0.01, mUv.y) * step(mUv.y, 0.99);
           vec2 maskRG = insideMask > 0.5 ? texture2D(uSnowMask, vec2(mUv.x, 1.0 - mUv.y)).rg : vec2(0.0);
           float cleared = clamp(maskRG.r, 0.0, 1.0);
           float berm = clamp(maskRG.g, 0.0, 1.0);

           // Fresh crisp snow albedo + subtle blue-tinted shadow & side berm brightness
           vec3 cSnow = texture2D(map, uvS).rgb;
           cSnow = mix(cSnow, vec3(0.95, 0.97, 1.0), berm * 0.35);

           // Clean weathered dark alpine asphalt roads with crisp yellow dashed centerline & white edge stripes
           vec3 cAsph = texture2D(uAsphaltMap, uvS * 1.25).rgb * 0.68;
           if (wRoad > 0.45) {
             float ax = abs(vSnowWorldPos.x);
             float dash = step(0.45, fract(vSnowWorldPos.z * 0.075));
             if (ax < 0.14 && abs(vSnowWorldPos.z) < 452.0 && dash > 0.5) {
               cAsph = mix(cAsph, vec3(0.88, 0.68, 0.18), 0.86);
             } else if (ax > 5.35 && ax < 5.65 && abs(vSnowWorldPos.z) < 452.0) {
               cAsph = mix(cAsph, vec3(0.88, 0.89, 0.90), 0.78);
             }
           }

           // Shaded blue-ice packed snow inside carved 3D tire ruts (authentic BeamNG snow look, never flat grey!)
           vec3 cRutPacked = vec3(0.62, 0.72, 0.84) * (0.88 + 0.18 * cSnow.r);
           vec3 cRock = texture2D(uRockMap, vec2((vSnowWorldPos.x + vSnowWorldPos.z) * 0.04, vSnowWorldPos.y * 0.12)).rgb * 0.82;

           // Asphalt roads are clearly visible dark tarmac; snow banks frame the road edges cleanly
           float roadCore = smoothstep(0.28, 0.72, wRoad);
           vec3 baseSurface = mix(cSnow, cAsph, roadCore);
           baseSurface = mix(baseSurface, cRock, wRock * 0.72 * (1.0 - roadCore));

           // Off-road: tires carve shaded icy-blue 3D ruts into snow; on asphalt: faint wet tire polish
           vec3 rutTint = mix(cRutPacked, cAsph * 0.86, roadCore);
           float snowRutMask = smoothstep(0.10, 0.75, cleared) * (1.0 - roadCore * 0.82);
           float rutAO = 1.0 - snowRutMask * 0.28;
           diffuseColor.rgb = mix(baseSurface, rutTint, snowRutMask) * rutAO;`,
        )
        .replace('#include <color_fragment>', '// Vertex colors consumed as road/rock splat weights above')
        .replace(
          '#include <normal_fragment_maps>',
          `#ifdef USE_NORMALMAP_TANGENTSPACE
           vec2 nUvS = vSnowWorldPos.xz * 0.14;
           float nRoad = smoothstep(0.28, 0.72, exactSnowRoadMask(vSnowWorldPos.xz));
           vec3 nSnow = texture2D(normalMap, nUvS).xyz * 2.0 - 1.0;
           vec3 nAsph = texture2D(uAsphaltNormal, nUvS * 1.25).xyz * 2.0 - 1.0;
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
             float rutStrength = 2.6 * (1.0 - nRoad);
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
           float rRoad = smoothstep(0.28, 0.72, exactSnowRoadMask(vSnowWorldPos.xz));
           float snowRough = mix(0.84, 0.34, smoothstep(0.1, 0.75, clrR));
           float roadRough = mix(0.76, 0.45, clrR * 0.5);
           float baseR = mix(snowRough, roadRough, rRoad);
           roughnessFactor = mix(baseR, 0.035, uPuddleWet * clamp(rRoad * 0.85 + clrR * 0.4, 0.0, 1.0));`,
        );
    };
    mat.customProgramCacheKey = () =>
      enableVertexDisplacement ? 'flexweb-snow-dynamic-detail-v3' : 'flexweb-snow-world-base-v3';
    return mat;
  };

  const baseTerrainMat = makeSnowTerrainMat(false);
  const detailSnowMat = makeSnowTerrainMat(true);

  // ------------------------------------------------------------------ 3. Global Alpine Valley Mesh + Sliding High-Detail Snow Patch
  const tmpInfo: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wRock: 0 };

  // 3A. Giant 2,100 m x 2,100 m Valley & Mountain Perimeter + exact height array for 1:1 physics triangle queries
  const WORLD_SIZE = 2100;
  const worldSegs = lowSpec ? 144 : 216;
  const worldStep = WORLD_SIZE / worldSegs;
  const worldGeo = trackGeo(new PlaneGeometry(WORLD_SIZE, WORLD_SIZE, worldSegs, worldSegs));
  worldGeo.rotateX(-Math.PI / 2);
  const wPos = worldGeo.getAttribute('position');
  const wHeights = new Float32Array(wPos.count);
  const wCol = new Float32Array(wPos.count * 3);
  for (let i = 0; i < wPos.count; i++) {
    const vx = wPos.getX(i), vz = wPos.getZ(i);
    sampleSnowTerrain(vx, vz, tmpInfo);
    const wy = tmpInfo.h - 0.16;
    wPos.setY(i, wy);
    wHeights[i] = wy;
    wCol[i * 3] = tmpInfo.wRoad;
    wCol[i * 3 + 1] = tmpInfo.wRock;
    wCol[i * 3 + 2] = 0;
  }
  worldGeo.setAttribute('color', new Float32BufferAttribute(wCol, 3));
  worldGeo.computeVertexNormals();
  const worldMesh = new Mesh(worldGeo, baseTerrainMat);
  worldMesh.receiveShadow = true;
  worldMesh.name = 'SnowValleyWorld';
  group.add(worldMesh);

  // 3B. Sliding 56m x 56m Ultra-Dense Interactive Snow Mesh + exact height array synced 1:1 with groundAt()
  const detailSegs = lowSpec ? 96 : 128;
  const detailStep = MASK_WORLD_SPAN / detailSegs;
  const detailGeo = trackGeo(new PlaneGeometry(MASK_WORLD_SPAN, MASK_WORLD_SPAN, detailSegs, detailSegs));
  detailGeo.rotateX(-Math.PI / 2);
  const dPos = detailGeo.getAttribute('position') as BufferAttribute;
  const dHeights = new Float32Array(dPos.count);
  const dColArr = new Float32Array(dPos.count * 3);
  const dColAttr = new Float32BufferAttribute(dColArr, 3);
  detailGeo.setAttribute('color', dColAttr);

  const rebuildDetailPatchHeights = (cx: number, cz: number): void => {
    for (let i = 0; i < dPos.count; i++) {
      const lx = dPos.getX(i);
      const lz = dPos.getZ(i);
      sampleSnowTerrain(cx + lx, cz + lz, tmpInfo);
      const dy = tmpInfo.h + 0.01;
      dPos.setY(i, dy);
      dHeights[i] = dy;
      dColArr[i * 3] = tmpInfo.wRoad;
      dColArr[i * 3 + 1] = tmpInfo.wRock;
      dColArr[i * 3 + 2] = 0;
    }
    dPos.needsUpdate = true;
    dColAttr.needsUpdate = true;
    detailGeo.computeVertexNormals();
  };
  rebuildDetailPatchHeights(maskOriginX, maskOriginZ);

  const detailMesh = new Mesh(detailGeo, detailSnowMat);
  detailMesh.position.set(maskOriginX, 0, maskOriginZ);
  detailMesh.frustumCulled = false;
  detailMesh.receiveShadow = true;
  detailMesh.name = 'SnowInteractivePatch';
  group.add(detailMesh);

  // ------------------------------------------------------------------ 4. Alpine Pine Forest, Boulders & Snow Guide Poles (InstancedMesh)
  const rand = mulberry32(202612);
  const boxRows: number[][] = [];
  const addBox = (cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, yaw: number, mu: number) => {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const ex = Math.abs(c) * hx + Math.abs(s) * hz;
    const ez = Math.abs(s) * hx + Math.abs(c) * hz;
    boxRows.push([cx, cy, cz, hx, hy, hz, c, s, mu, cx - ex, cx + ex, cz - ez, cz + ez]);
  };

  const trunkGeo = trackGeo(new CylinderGeometry(0.14, 0.36, 4.2, 7));
  trunkGeo.translate(0, 2.1, 0);
  const pineGeos = createRealisticPineGeometries();
  const foliageGeo = trackGeo(pineGeos.foliageGeo);
  const snowCapGeo = trackGeo(pineGeos.snowGeo);

  const trunkMat = trackMat(new MeshStandardMaterial({ color: 0x2f241c, roughness: 0.95, metalness: 0.0 }));
  const foliageMat = trackMat(new MeshStandardMaterial({ color: 0x182b20, roughness: 0.92, metalness: 0.0 }));
  const snowCapMat = trackMat(new MeshStandardMaterial({ color: 0xe6eff8, roughness: 0.82, metalness: 0.02 }));

  const treeTarget = lowSpec ? 180 : 340;
  const treeMatrices: Matrix4[] = [];
  const dummyP = new Vector3();
  const dummyQ = new Quaternion();
  const dummyS = new Vector3();
  const dummyE = new Euler();

  for (let tries = 0; tries < treeTarget * 5 && treeMatrices.length < treeTarget; tries++) {
    const tx = (rand() - 0.5) * 1160;
    const tz = (rand() - 0.5) * 1160;
    if (Math.hypot(tx, tz) > 590) continue;
    sampleSnowTerrain(tx, tz, tmpInfo);
    // Keep all roads & start plaza completely clear of trees
    if (tmpInfo.wRoad > 0.02) continue;
    if (Math.abs(tx) < 15 && Math.abs(tz) < 465) continue;
    if (alpineLoopDist(tx, tz) < 16) continue;
    if (Math.abs(tz - Math.sin(tx * 0.0085) * 68) < 14 && Math.abs(tx) < 445) continue;

    const sc = 0.85 + rand() * 1.15;
    const m = new Matrix4();
    dummyP.set(tx, tmpInfo.h - 0.25, tz);
    dummyE.set((rand() - 0.5) * 0.06, rand() * Math.PI * 2, (rand() - 0.5) * 0.06);
    dummyQ.setFromEuler(dummyE);
    dummyS.set(sc, sc * (0.9 + rand() * 0.35), sc);
    m.compose(dummyP, dummyQ, dummyS);
    treeMatrices.push(m);
    // Solid tree trunk collision box
    addBox(tx, tmpInfo.h + 1.8 * sc, tz, 0.38 * sc, 2.0 * sc, 0.38 * sc, 0, 0.75);
  }

  const trunkInst = new InstancedMesh(trunkGeo, trunkMat, treeMatrices.length);
  const foliageInst = new InstancedMesh(foliageGeo, foliageMat, treeMatrices.length);
  const capInst = new InstancedMesh(snowCapGeo, snowCapMat, treeMatrices.length);
  foliageInst.castShadow = !lowSpec;
  foliageInst.receiveShadow = true;
  capInst.receiveShadow = true;
  for (let i = 0; i < treeMatrices.length; i++) {
    trunkInst.setMatrixAt(i, treeMatrices[i]);
    foliageInst.setMatrixAt(i, treeMatrices[i]);
    capInst.setMatrixAt(i, treeMatrices[i]);
  }
  trunkInst.instanceMatrix.needsUpdate = true;
  foliageInst.instanceMatrix.needsUpdate = true;
  capInst.instanceMatrix.needsUpdate = true;
  group.add(trunkInst, foliageInst, capInst);

  // Roadside Alpine Snow Guide Poles (high-visibility orange-tipped marker poles along the valley highway)
  const poleGeo = trackGeo(new CylinderGeometry(0.045, 0.045, 1.5, 6));
  poleGeo.translate(0, 0.75, 0);
  const poleMat = trackMat(new MeshStandardMaterial({ color: 0xf97316, roughness: 0.45, metalness: 0.1 }));
  const poleMats: Matrix4[] = [];
  for (let z = -420; z <= 420; z += 36) {
    if (z > -130 && z < -74) continue; // open plaza
    for (const side of [-1, 1]) {
      const px = side * 8.2;
      sampleSnowTerrain(px, z, tmpInfo);
      const m = new Matrix4();
      dummyP.set(px, tmpInfo.h - 0.1, z);
      dummyQ.identity();
      dummyS.set(1, 1, 1);
      m.compose(dummyP, dummyQ, dummyS);
      poleMats.push(m);
    }
  }
  const poleInst = new InstancedMesh(poleGeo, poleMat, poleMats.length);
  for (let i = 0; i < poleMats.length; i++) poleInst.setMatrixAt(i, poleMats[i]);
  poleInst.instanceMatrix.needsUpdate = true;
  group.add(poleInst);

  // Sculpted Alpine Boulders off-road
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
  const boulderTarget = lowSpec ? 45 : 80;
  for (let tries = 0; tries < boulderTarget * 5 && boulderMatrices.length < boulderTarget; tries++) {
    const bx = (rand() - 0.5) * 980;
    const bz = (rand() - 0.5) * 980;
    sampleSnowTerrain(bx, bz, tmpInfo);
    if (tmpInfo.wRoad > 0.01) continue;
    if (Math.abs(bx) < 18 && Math.abs(bz) < 470) continue;
    if (alpineLoopDist(bx, bz) < 20) continue;
    const sc = 1.4 + rand() * 3.2;
    const yaw = rand() * Math.PI * 2;
    const m = new Matrix4();
    dummyP.set(bx, tmpInfo.h + sc * 0.25, bz);
    dummyE.set((rand() - 0.5) * 0.2, yaw, (rand() - 0.5) * 0.2);
    dummyQ.setFromEuler(dummyE);
    dummyS.set(sc * 1.1, sc * 0.72, sc);
    m.compose(dummyP, dummyQ, dummyS);
    boulderMatrices.push(m);
    addBox(bx, tmpInfo.h + sc * 0.3, bz, sc * 0.75, sc * 0.55, sc * 0.72, yaw, 0.8);
  }
  const boulderInst = new InstancedMesh(boulderGeo, boulderMat, boulderMatrices.length);
  boulderInst.receiveShadow = true;
  for (let i = 0; i < boulderMatrices.length; i++) boulderInst.setMatrixAt(i, boulderMatrices[i]);
  boulderInst.instanceMatrix.needsUpdate = true;
  group.add(boulderInst);

  // ------------------------------------------------------------------ 5. Pre-Allocated Ambient Snowfall Particles (zero-GC)
  const FLAKE_COUNT = lowSpec ? 280 : 580;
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
  const update = (
    dt: number,
    chassisX: number,
    chassisZ: number,
    wheelPos: Float32Array,
    wheelGrounded: Uint8Array,
  ): void => {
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
        rebuildDetailPatchHeights(maskOriginX, maskOriginZ);
        snowMaskTex.needsUpdate = true;
      }
    }

    // 2. Stamp all 4 grounded tires to clear snow & carve 3D ruts in real time
    let maskDirty = false;
    for (let w = 0; w < 4; w++) {
      if (!wheelGrounded[w]) {
        prevWheelValid[w] = 0;
        continue;
      }
      const wx = wheelPos[w * 3];
      const wz = wheelPos[w * 3 + 2];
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
    if (maskDirty) {
      snowMaskTex.needsUpdate = true;
    }

    // 3. Gently drift snowfall flakes around the active vehicle
    snowTime += dt;
    snowPoints.position.set(chassisX, 0, chassisZ);
    const windX = Math.sin(snowTime * 0.45) * 0.85 * dt;
    const windZ = Math.cos(snowTime * 0.32) * 0.65 * dt;
    for (let i = 0; i < FLAKE_COUNT; i++) {
      const i3 = i * 3;
      let fx = flakePos[i3] + windX;
      let fy = flakePos[i3 + 1] - flakeSpeed[i] * dt;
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
  const boxGrid = new SpatialHashGrid(gridItems, 20, 1100);

  const s0: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wRock: 0 };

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

  const groundAt = (x: number, z: number, out: GroundSample): void => {
    sampleSnowTerrain(x, z, s0);
    const halfSpan = MASK_WORLD_SPAN * 0.5;
    const dMinX = maskOriginX - halfSpan;
    const dMinZ = maskOriginZ - halfSpan;
    if (x >= dMinX && x <= maskOriginX + halfSpan && z >= dMinZ && z <= maskOriginZ + halfSpan) {
      sampleTriHeight(dHeights, detailSegs, detailStep, dMinX, dMinZ, x, z, out);
    } else {
      sampleTriHeight(wHeights, worldSegs, worldStep, -WORLD_SIZE * 0.5, -WORLD_SIZE * 0.5, x, z, out);
    }
    // Off-road snow blanket sits +0.20m above base mesh; tires physically sink down into carved ruts
    const snowCover = (1 - s0.wRoad) * (1 - s0.wRock * 0.85);
    let rutSink = 0;
    if (snowCover > 0.05) {
      const gx = Math.round((x - maskOriginX) * PHYS_PPM + PHYS_GRID * 0.5);
      const gz = Math.round((z - maskOriginZ) * PHYS_PPM + PHYS_GRID * 0.5);
      if (gx >= 0 && gx < PHYS_GRID && gz >= 0 && gz < PHYS_GRID) {
        rutSink = snowPhysDepth[gz * PHYS_GRID + gx];
      }
    }
    out.h += snowCover * (0.20 - rutSink * 0.22);
    out.mu = s0.mu;
  };

  // ------------------------------------------------------------------ 8. Scenic Alpine Map Teleports (zero crash-test zones)
  const mapZones: ArenaMapZone[] = [
    { num: 1, id: 'snow-plaza', label: '1. Valley Overlook Plaza', markerX: 0, markerZ: -102, spawnX: 0, spawnZ: -102, teleportX: 0, teleportZ: -102, yaw: 0, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 2, id: 'snow-avenue', label: '2. Central Snow Highway (North)', markerX: 0, markerZ: 180, spawnX: 0, spawnZ: 140, teleportX: 0, teleportZ: 160, yaw: 0, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 3, id: 'snow-pass-west', label: '3. Winding Mountain Pass (West)', markerX: -240, markerZ: -55, spawnX: -220, spawnZ: -58, teleportX: -235, teleportZ: -55, yaw: -1.4, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 4, id: 'snow-pass-east', label: '4. Pine Forest Curves (East)', markerX: 245, markerZ: 58, spawnX: 225, spawnZ: 60, teleportX: 240, teleportZ: 58, yaw: 1.5, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 5, id: 'snow-loop-north', label: '5. Scenic Alpine Ring (North)', markerX: 0, markerZ: 445, spawnX: -40, spawnZ: 448, teleportX: -20, teleportZ: 448, yaw: 1.55, defaultSpeedKmh: 0, category: 'suspension' },
    { num: 6, id: 'snow-powder-field', label: '6. Deep Powder Open Field', markerX: -190, markerZ: 210, spawnX: -180, spawnZ: 195, teleportX: -185, teleportZ: 205, yaw: -0.4, defaultSpeedKmh: 0, category: 'suspension' },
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
    update,
    queryBoxes(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number {
      return boxGrid.queryAABB(minX, minZ, maxX, maxZ, out, maxOut);
    },
    dispose(): void {
      for (let i = 0; i < disposablesGeo.length; i++) disposablesGeo[i].dispose();
      for (let i = 0; i < disposablesMat.length; i++) disposablesMat[i].dispose();
      for (let i = 0; i < disposablesTex.length; i++) disposablesTex[i].dispose();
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
