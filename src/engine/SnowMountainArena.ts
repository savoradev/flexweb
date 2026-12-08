import {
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
  getCanyonRockTextures,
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

  // Friction: snowy road (~0.70, rises where cleared) | fresh deep snow (~0.52) | alpine rock (~0.78)
  const mu = wRoad * 0.72 + (1 - wRoad) * (wRock * 0.78 + (1 - wRock) * 0.52);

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
  const rockPack = getCanyonRockTextures(lowSpec);

  // 512x512 dynamic snow clearing mask covering a 140m x 140m sliding window around the vehicle (~27 cm/pixel)
  const MASK_SIZE = 512;
  const MASK_WORLD_SPAN = 140;
  const PIXELS_PER_METER = MASK_SIZE / MASK_WORLD_SPAN;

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
                    float rutDepth = mix(0.16, 0.08, color.r);
                    transformed.y += -mSample.r * rutDepth + mSample.g * 0.045 * (1.0 - mSample.r);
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
           varying vec2 vRoadRockW;`,
        )
        .replace(
          '#include <map_fragment>',
          `
           vec2 uvS = vSnowWorldPos.xz * 0.14;
           float wRoad = clamp(vRoadRockW.r, 0.0, 1.0);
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

           // Underlying road asphalt (with yellow dashed centerline & white edge markings revealed when snow is cleared!)
           vec3 cAsph = texture2D(uAsphaltMap, uvS * 1.15).rgb * 0.72;
           if (wRoad > 0.55) {
             float ax = abs(vSnowWorldPos.x);
             float dash = step(0.45, fract(vSnowWorldPos.z * 0.075));
             if (ax < 0.13 && abs(vSnowWorldPos.z) < 452.0 && dash > 0.5) {
               cAsph = mix(cAsph, vec3(0.86, 0.68, 0.22), 0.78);
             } else if (ax > 5.45 && ax < 5.72 && abs(vSnowWorldPos.z) < 452.0) {
               cAsph = mix(cAsph, vec3(0.84, 0.85, 0.86), 0.68);
             }
           }

           // Off-road packed snow / frozen earth revealed inside deep tire ruts
           vec3 cRutOffroad = vec3(0.32, 0.36, 0.42) * (0.85 + 0.25 * cSnow.r);
           vec3 cRock = texture2D(uRockMap, vec2((vSnowWorldPos.x + vSnowWorldPos.z) * 0.04, vSnowWorldPos.y * 0.12)).rgb * 0.82;

           // Roads start lightly snow-dusted (0.76 snow cover) so driving clears crisp dark asphalt tire tracks immediately!
           vec3 baseSurface = mix(cSnow, mix(cAsph, cSnow, 0.76), wRoad);
           baseSurface = mix(baseSurface, cRock, wRock * 0.72);

           vec3 clearedSurface = mix(cRutOffroad, cAsph * 0.82, wRoad);
           // Darken bottom of the tire rut slightly for crisp ambient occlusion depth
           float rutAO = 1.0 - cleared * 0.22 * (1.0 - wRoad * 0.5);
           diffuseColor.rgb = mix(baseSurface, clearedSurface, smoothstep(0.08, 0.72, cleared)) * rutAO;`,
        )
        .replace('#include <color_fragment>', '// Vertex colors consumed as road/rock splat weights above')
        .replace(
          '#include <roughnessmap_fragment>',
          `float roughnessFactor = roughness;
           vec2 mUvR = (vSnowWorldPos.xz - uMaskOrigin) / uMaskSpan + 0.5;
           float inR = step(0.01, mUvR.x) * step(mUvR.x, 0.99) * step(0.01, mUvR.y) * step(mUvR.y, 0.99);
           float clrR = inR > 0.5 ? texture2D(uSnowMask, vec2(mUvR.x, 1.0 - mUvR.y)).r : 0.0;
           // Cleared wet/icy asphalt tracks catch crisp sky reflections; fresh snow stays soft matte
           float targetR = mix(0.82, mix(0.42, 0.14, vRoadRockW.r), smoothstep(0.1, 0.75, clrR));
           roughnessFactor = mix(targetR, 0.04, uPuddleWet * clamp(clrR + vRoadRockW.r * 0.4, 0.0, 1.0));`,
        );
    };
    mat.customProgramCacheKey = () =>
      enableVertexDisplacement ? 'flexweb-snow-dynamic-detail-v1' : 'flexweb-snow-world-base-v1';
    return mat;
  };

  const baseTerrainMat = makeSnowTerrainMat(false);
  const detailSnowMat = makeSnowTerrainMat(true);

  // ------------------------------------------------------------------ 3. Global Alpine Valley Mesh + Sliding High-Detail Snow Patch
  const tmpInfo: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wRock: 0 };

  // 3A. Giant 2,100 m x 2,100 m Valley & Mountain Perimeter
  const worldSegs = lowSpec ? 144 : 216;
  const worldGeo = trackGeo(new PlaneGeometry(2100, 2100, worldSegs, worldSegs));
  worldGeo.rotateX(-Math.PI / 2);
  const wPos = worldGeo.getAttribute('position');
  const wCol = new Float32Array(wPos.count * 3);
  for (let i = 0; i < wPos.count; i++) {
    const vx = wPos.getX(i), vz = wPos.getZ(i);
    sampleSnowTerrain(vx, vz, tmpInfo);
    wPos.setY(i, tmpInfo.h - 0.04);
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

  // 3B. Sliding 140m x 140m High-Density Interactive Snow Mesh (physically carves 3D ruts under tires!)
  const detailSegs = lowSpec ? 96 : 128;
  const detailGeo = trackGeo(new PlaneGeometry(MASK_WORLD_SPAN, MASK_WORLD_SPAN, detailSegs, detailSegs));
  detailGeo.rotateX(-Math.PI / 2);
  const dPos = detailGeo.getAttribute('position') as BufferAttribute;
  const dColArr = new Float32Array(dPos.count * 3);
  const dColAttr = new Float32BufferAttribute(dColArr, 3);
  detailGeo.setAttribute('color', dColAttr);

  const rebuildDetailPatchHeights = (cx: number, cz: number): void => {
    for (let i = 0; i < dPos.count; i++) {
      const lx = dPos.getX(i);
      const lz = dPos.getZ(i);
      sampleSnowTerrain(cx + lx, cz + lz, tmpInfo);
      // Slight snow-blanket lift (+0.08m) above base mesh so 3D carved tire ruts never z-fight
      dPos.setY(i, tmpInfo.h + 0.04);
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

  const trunkGeo = trackGeo(new CylinderGeometry(0.18, 0.34, 3.4, 7));
  trunkGeo.translate(0, 1.7, 0);
  const foliageGeo = trackGeo(new ConeGeometry(2.4, 6.2, 8));
  foliageGeo.translate(0, 5.4, 0);
  const snowCapGeo = trackGeo(new ConeGeometry(1.75, 4.1, 8));
  snowCapGeo.translate(0, 7.6, 0);

  const trunkMat = trackMat(new MeshStandardMaterial({ color: 0x3b2a1e, roughness: 0.94, metalness: 0.0 }));
  const foliageMat = trackMat(new MeshStandardMaterial({ color: 0x1c3a28, roughness: 0.90, metalness: 0.0 }));
  const snowCapMat = trackMat(new MeshStandardMaterial({ color: 0xedf4fc, roughness: 0.80, metalness: 0.02 }));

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
      color: 0xbac4cf,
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

    // 1. Outer pushed snow berm (Green channel, wider soft stroke)
    maskCtx.globalCompositeOperation = 'lighter';
    maskCtx.lineCap = 'round';
    maskCtx.strokeStyle = 'rgba(0, 75, 0, 0.55)';
    maskCtx.lineWidth = 4.6;
    maskCtx.beginPath();
    maskCtx.moveTo(px0, py0);
    maskCtx.lineTo(px1, py1);
    maskCtx.stroke();

    // 2. Inner cleared tire track (Red channel, crisp full-width tire print)
    maskCtx.strokeStyle = 'rgba(210, 0, 0, 0.92)';
    maskCtx.lineWidth = 2.4;
    maskCtx.beginPath();
    maskCtx.moveTo(px0, py0);
    maskCtx.lineTo(px1, py1);
    maskCtx.stroke();
    maskCtx.globalCompositeOperation = 'source-over';
  };

  let snowTime = 0;
  const update = (
    dt: number,
    chassisX: number,
    chassisZ: number,
    wheelPos: Float32Array,
    wheelGrounded: Uint8Array,
  ): void => {
    // 1. Slide the 140m x 140m snow-clearing window smoothly when car travels > 24m from center
    const dxCenter = chassisX - maskOriginX;
    const dzCenter = chassisZ - maskOriginZ;
    if (Math.abs(dxCenter) > 24 || Math.abs(dzCenter) > 24) {
      const shiftPxX = Math.round(dxCenter * PIXELS_PER_METER);
      const shiftPxZ = Math.round(dzCenter * PIXELS_PER_METER);
      if (shiftPxX !== 0 || shiftPxZ !== 0) {
        shiftCtx.clearRect(0, 0, MASK_SIZE, MASK_SIZE);
        shiftCtx.drawImage(maskCanvas, 0, 0);
        maskCtx.fillStyle = '#000000';
        maskCtx.fillRect(0, 0, MASK_SIZE, MASK_SIZE);
        maskCtx.drawImage(shiftCanvas, -shiftPxX, -shiftPxZ);
        maskOriginX += shiftPxX / PIXELS_PER_METER;
        maskOriginZ += shiftPxZ / PIXELS_PER_METER;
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
  const spx: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wRock: 0 };
  const smx: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wRock: 0 };
  const spz: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wRock: 0 };
  const smz: SnowSurfaceInfo = { h: 0, mu: 0.6, wRoad: 0, wRock: 0 };

  const groundAt = (x: number, z: number, out: GroundSample): void => {
    sampleSnowTerrain(x, z, s0);
    const eps = 0.45;
    sampleSnowTerrain(x + eps, z, spx);
    sampleSnowTerrain(x - eps, z, smx);
    sampleSnowTerrain(x, z + eps, spz);
    sampleSnowTerrain(x, z - eps, smz);
    const dhdx = (spx.h - smx.h) / (2 * eps);
    const dhdz = (spz.h - smz.h) / (2 * eps);
    const invN = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
    out.h = s0.h;
    out.nx = -dhdx * invN;
    out.ny = invN;
    out.nz = -dhdz * invN;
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
