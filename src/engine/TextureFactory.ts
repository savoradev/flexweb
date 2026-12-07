import {
  CanvasTexture,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
} from 'three';
import { detectDeviceProfile } from '../utils/DeviceDetector';

/**
 * TextureFactory
 * --------------
 * Reusable procedural PBR texture generator producing seamless tileable
 * `CanvasTexture` packs (`map`, `normalMap`, `roughnessMap`) with anisotropic
 * filtering and zero external asset dependencies:
 *  - Rippled desert sand (albedo, normal, roughness)
 *  - Compacted red-ochre dirt rally trails (albedo, normal, roughness)
 *  - Layered sedimentary canyon rock & striated cliffs (albedo, normal, roughness)
 *  - Cracked weathered desert asphalt (albedo, normal, roughness)
 *  - Brushed concrete & striped safety barriers (albedo, normal, roughness)
 *  - Treaded rubber tire detail (normal, roughness)
 *
 * Cached as singletons per quality tier (`low` 256px for 4GB tablets / `high` 512px desktop)
 * and tagged `userData.sharedProcedural = true` so map/car swaps never dispose shared VRAM.
 */

export interface FactoryPBRPack {
  map: CanvasTexture;
  normalMap: CanvasTexture;
  roughnessMap: CanvasTexture;
}

export interface TireTreadPack {
  normalMap: CanvasTexture;
  roughnessMap: CanvasTexture;
}

interface FactoryCache {
  desertSand?: FactoryPBRPack;
  desertDirt?: FactoryPBRPack;
  canyonRock?: FactoryPBRPack;
  weatheredAsphalt?: FactoryPBRPack;
  concreteBarrier?: FactoryPBRPack;
  stripedBarrier?: FactoryPBRPack;
  tireTread?: TireTreadPack;
}

const caches: Record<'low' | 'high', FactoryCache> = { low: {}, high: {} };

/** Fast deterministic PRNG (Mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable 2D value noise with periodic wrap on [0, period). */
function makeTileableNoise(seed: number, gridRes: number): (u: number, v: number) => number {
  const rand = mulberry32(seed);
  const grid = new Float32Array(gridRes * gridRes);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  return (u: number, v: number): number => {
    const gx = ((u * gridRes) % gridRes + gridRes) % gridRes;
    const gy = ((v * gridRes) % gridRes + gridRes) % gridRes;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const x1 = (x0 + 1) % gridRes;
    const y1 = (y0 + 1) % gridRes;
    const fx = gx - x0;
    const fy = gy - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const n00 = grid[y0 * gridRes + x0];
    const n10 = grid[y0 * gridRes + x1];
    const n01 = grid[y1 * gridRes + x0];
    const n11 = grid[y1 * gridRes + x1];
    return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
  };
}

/** Multi-octave seamless fBM noise in [0, 1]. */
function makeTileableFbm(seed: number, baseFreq: number, octaves: number): (u: number, v: number) => number {
  const layers: ((u: number, v: number) => number)[] = [];
  for (let o = 0; o < octaves; o++) {
    layers.push(makeTileableNoise(seed + o * 7919, baseFreq << o));
  }
  return (u: number, v: number): number => {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += layers[o](u, v) * amp;
      norm += amp;
      amp *= 0.5;
    }
    return sum / norm;
  };
}

function makeCanvas(size: number): HTMLCanvasElement {
  if (typeof document === 'undefined') {
    return { width: size, height: size, getContext: () => null } as unknown as HTMLCanvasElement;
  }
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

function configureTex(
  canvas: HTMLCanvasElement,
  srgb: boolean,
  repeatX = 1,
  repeatY = 1,
  desktopAniso = 8,
): CanvasTexture {
  const tex = new CanvasTexture(canvas);
  const dt = detectDeviceProfile().deviceType;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.generateMipmaps = true;
  if (srgb) tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = dt === 'phone' ? 1 : dt === 'tablet' ? 2 : desktopAniso;
  tex.userData.sharedProcedural = true;
  tex.needsUpdate = true;
  return tex;
}

/** Converts a seamless Float32 heightfield [0..1] into a tangent-space RGB normal map canvas. */
function heightToNormalCanvas(height: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const c = makeCanvas(size);
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const mask = size - 1;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const tl = height[ym * size + xm];
      const t = height[ym * size + x];
      const tr = height[ym * size + xp];
      const l = height[y * size + xm];
      const r = height[y * size + xp];
      const bl = height[yp * size + xm];
      const b = height[yp * size + x];
      const br = height[yp * size + xp];

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
      const o = (y * size + x) * 4;
      d[o] = Math.round((dx * inv * 0.5 + 0.5) * 255);
      d[o + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
      d[o + 2] = Math.round((dz * inv * 0.5 + 0.5) * 255);
      d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export function isSharedTextureFactoryTexture(tex: Texture | null | undefined): boolean {
  return Boolean(tex && tex.userData && tex.userData.sharedProcedural === true);
}

// ============================================================================
// 1. Wind-Rippled Desert Sand (Johnson Valley Mojave golden-ochre sand)
// ============================================================================
export function getDesertSandTextures(lowSpec: boolean): FactoryPBRPack {
  const tier = lowSpec ? 'low' : 'high';
  const hit = caches[tier].desertSand;
  if (hit) return hit;

  const size = lowSpec ? 256 : 512;
  const fbm = makeTileableFbm(104729, 8, 4);
  const grain = makeTileableNoise(33921, 64);
  const rand = mulberry32(4117);

  const albedoC = makeCanvas(size);
  const roughC = makeCanvas(size);
  const aCtx = albedoC.getContext('2d');
  const rCtx = roughC.getContext('2d');
  const height = new Float32Array(size * size);

  if (aCtx && rCtx) {
    const aImg = aCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const ad = aImg.data;
    const rd = rImg.data;
    const TAU = Math.PI * 2;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const n = fbm(u, v);
        const micro = grain(u, v);
        // Wind-blown sand ripples (periodic 7 waves along v, warped gently by fBM)
        const warp = (n - 0.5) * 1.45;
        const ripplePhase = (v * 7 + u * 2 + warp) * TAU;
        const ripple = 0.5 + 0.5 * Math.sin(ripplePhase);
        // Asymmetric windward/leeward sand ripple crest
        const rippleSharp = Math.pow(ripple, 0.72);
        const sparkle = rand() > 0.985 ? 0.12 : 0;

        const h = Math.max(0, Math.min(1, rippleSharp * 0.58 + n * 0.28 + micro * 0.14));
        const idx = y * size + x;
        height[idx] = h;

        // Warm Mojave golden-sand palette with shaded ripple troughs & sunlit quartz crests
        const crestTint = rippleSharp * 26 - 10;
        const macroTint = (n - 0.5) * 28;
        const rVal = Math.max(0, Math.min(255, Math.round(206 + crestTint + macroTint + micro * 12 + sparkle * 180)));
        const gVal = Math.max(0, Math.min(255, Math.round(173 + crestTint * 0.88 + macroTint * 0.85 + micro * 10 + sparkle * 170)));
        const bVal = Math.max(0, Math.min(255, Math.round(126 + crestTint * 0.72 + macroTint * 0.65 + micro * 8 + sparkle * 150)));
        const o = idx * 4;
        ad[o] = rVal; ad[o + 1] = gVal; ad[o + 2] = bVal; ad[o + 3] = 255;

        const rough = Math.max(185, Math.min(248, Math.round(234 - rippleSharp * 18 - sparkle * 90 + (micro - 0.5) * 16)));
        rd[o] = rough; rd[o + 1] = rough; rd[o + 2] = rough; rd[o + 3] = 255;
      }
    }
    aCtx.putImageData(aImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
  }

  const normalC = heightToNormalCanvas(height, size, lowSpec ? 1.8 : 2.3);
  const pack: FactoryPBRPack = {
    map: configureTex(albedoC, true, 1, 1, 8),
    normalMap: configureTex(normalC, false, 1, 1, 8),
    roughnessMap: configureTex(roughC, false, 1, 1, 8),
  };
  caches[tier].desertSand = pack;
  return pack;
}

// ============================================================================
// 2. Compacted Red-Ochre Dirt Rally Trail (with gravel pebbles & tire ruts)
// ============================================================================
export function getDesertDirtTextures(lowSpec: boolean): FactoryPBRPack {
  const tier = lowSpec ? 'low' : 'high';
  const hit = caches[tier].desertDirt;
  if (hit) return hit;

  const size = lowSpec ? 256 : 512;
  const fbm = makeTileableFbm(88213, 8, 4);
  const pebble = makeTileableNoise(55109, 48);
  const rand = mulberry32(9907);

  const albedoC = makeCanvas(size);
  const roughC = makeCanvas(size);
  const aCtx = albedoC.getContext('2d');
  const rCtx = roughC.getContext('2d');
  const height = new Float32Array(size * size);

  if (aCtx && rCtx) {
    const aImg = aCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const ad = aImg.data;
    const rd = rImg.data;
    const TAU = Math.PI * 2;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const n = fbm(u, v);
        const p = pebble(u, v);
        // Subtle compacted wheel rut striations
        const rut = 0.5 + 0.5 * Math.cos((u * 3 + (n - 0.5) * 0.25) * TAU);
        const stone = p > 0.78 ? (p - 0.78) * 3.2 : 0;
        const grit = (rand() - 0.5) * 0.12;
        const h = Math.max(0, Math.min(1, n * 0.52 + rut * 0.16 + stone * 0.35 + grit));
        const idx = y * size + x;
        height[idx] = h;

        const stoneDark = stone > 0 ? -stone * 34 : 0;
        const rVal = Math.max(0, Math.min(255, Math.round(164 + (n - 0.5) * 38 + (rut - 0.5) * 14 + stoneDark + grit * 40)));
        const gVal = Math.max(0, Math.min(255, Math.round(108 + (n - 0.5) * 30 + (rut - 0.5) * 10 + stoneDark * 0.8 + grit * 30)));
        const bVal = Math.max(0, Math.min(255, Math.round(72 + (n - 0.5) * 22 + (rut - 0.5) * 8 + stoneDark * 0.6 + grit * 24)));
        const o = idx * 4;
        ad[o] = rVal; ad[o + 1] = gVal; ad[o + 2] = bVal; ad[o + 3] = 255;

        const rough = Math.max(190, Math.min(250, Math.round(232 - rut * 18 + stone * 18)));
        rd[o] = rough; rd[o + 1] = rough; rd[o + 2] = rough; rd[o + 3] = 255;
      }
    }
    aCtx.putImageData(aImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
  }

  const normalC = heightToNormalCanvas(height, size, lowSpec ? 2.4 : 3.1);
  const pack: FactoryPBRPack = {
    map: configureTex(albedoC, true, 1, 1, 8),
    normalMap: configureTex(normalC, false, 1, 1, 8),
    roughnessMap: configureTex(roughC, false, 1, 1, 8),
  };
  caches[tier].desertDirt = pack;
  return pack;
}

// ============================================================================
// 3. Layered Sedimentary Canyon Rock & Striated Cliff Faces
// ============================================================================
export function getCanyonRockTextures(lowSpec: boolean): FactoryPBRPack {
  const tier = lowSpec ? 'low' : 'high';
  const hit = caches[tier].canyonRock;
  if (hit) return hit;

  const size = lowSpec ? 256 : 512;
  const fbm = makeTileableFbm(61409, 6, 4);
  const detail = makeTileableFbm(29311, 16, 3);
  const cracks = makeTileableNoise(77317, 32);

  const albedoC = makeCanvas(size);
  const roughC = makeCanvas(size);
  const aCtx = albedoC.getContext('2d');
  const rCtx = roughC.getContext('2d');
  const height = new Float32Array(size * size);

  if (aCtx && rCtx) {
    const aImg = aCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const ad = aImg.data;
    const rd = rImg.data;
    const TAU = Math.PI * 2;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const n = fbm(u, v);
        const d = detail(u, v);
        // Horizontal sedimentary strata bands warped gently by geological folding
        const strataCoord = v * 9 + (n - 0.5) * 1.15;
        const band1 = 0.5 + 0.5 * Math.sin(strataCoord * TAU);
        const band2 = 0.5 + 0.5 * Math.sin((strataCoord * 2.5 + 0.8) * TAU);
        // Sharp bedding crevice lines
        const crevice = Math.abs(Math.sin(strataCoord * Math.PI)) < 0.08 ? -0.32 : 0;
        const fissure = Math.abs(cracks(u, v) - 0.5) < 0.03 ? -0.22 : 0;

        const h = Math.max(0, Math.min(1, 0.45 + band1 * 0.24 + band2 * 0.12 + (d - 0.5) * 0.28 + crevice + fissure));
        const idx = y * size + x;
        height[idx] = h;

        // Warm Utah/Mojave layered sandstone & terracotta rock palette
        const warmBand = band1 * 34 - 14 + band2 * 16;
        const darkCrev = (crevice + fissure) * 135;
        const rVal = Math.max(25, Math.min(235, Math.round(148 + warmBand + (d - 0.5) * 26 + darkCrev)));
        const gVal = Math.max(22, Math.min(210, Math.round(104 + warmBand * 0.78 + (d - 0.5) * 20 + darkCrev * 0.9)));
        const bVal = Math.max(18, Math.min(185, Math.round(78 + warmBand * 0.56 + (d - 0.5) * 16 + darkCrev * 0.8)));
        const o = idx * 4;
        ad[o] = rVal; ad[o + 1] = gVal; ad[o + 2] = bVal; ad[o + 3] = 255;

        const rough = Math.max(175, Math.min(252, Math.round(224 - band1 * 18 - (crevice + fissure) * 40)));
        rd[o] = rough; rd[o + 1] = rough; rd[o + 2] = rough; rd[o + 3] = 255;
      }
    }
    aCtx.putImageData(aImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
  }

  const normalC = heightToNormalCanvas(height, size, lowSpec ? 3.0 : 3.8);
  const pack: FactoryPBRPack = {
    map: configureTex(albedoC, true, 1, 1, 8),
    normalMap: configureTex(normalC, false, 1, 1, 8),
    roughnessMap: configureTex(roughC, false, 1, 1, 8),
  };
  caches[tier].canyonRock = pack;
  return pack;
}

// ============================================================================
// 4. Cracked Weathered Desert Asphalt (sun-bleached airstrip / highway)
// ============================================================================
export function getWeatheredAsphaltTextures(lowSpec: boolean): FactoryPBRPack {
  const tier = lowSpec ? 'low' : 'high';
  const hit = caches[tier].weatheredAsphalt;
  if (hit) return hit;

  const size = lowSpec ? 256 : 512;
  const fbm = makeTileableFbm(44201, 8, 4);
  const crackNoise = makeTileableFbm(91813, 6, 3);
  const rand = mulberry32(2026);

  const albedoC = makeCanvas(size);
  const roughC = makeCanvas(size);
  const aCtx = albedoC.getContext('2d');
  const rCtx = roughC.getContext('2d');
  const height = new Float32Array(size * size);

  if (aCtx && rCtx) {
    const aImg = aCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const ad = aImg.data;
    const rd = rImg.data;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const n = fbm(u, v);
        const cn = crackNoise(u, v);
        // Ridged tar-filled weather cracks
        const crackDist = Math.abs(cn - 0.5);
        const isCrack = crackDist < 0.012;
        const isTarHalo = !isCrack && crackDist < 0.024;
        // Sun-baked fine mineral aggregate
        const speck = (rand() - 0.5) * 28;
        const dustTint = Math.max(0, (n - 0.52) * 32);

        const h = Math.max(0, Math.min(1, 0.55 + (n - 0.5) * 0.16 + speck / 180 - (isCrack ? 0.35 : 0)));
        const idx = y * size + x;
        height[idx] = h;

        let base = 66 + (n - 0.5) * 18 + speck * 0.55;
        if (isCrack) base = 24;
        else if (isTarHalo) base = 44;

        const o = idx * 4;
        ad[o] = Math.max(14, Math.min(200, Math.round(base + dustTint * 1.15)));
        ad[o + 1] = Math.max(14, Math.min(195, Math.round(base + dustTint * 0.92)));
        ad[o + 2] = Math.max(14, Math.min(185, Math.round(base + dustTint * 0.65)));
        ad[o + 3] = 255;

        // Tar cracks are glossier; dusty aggregate is matte
        const rough = isCrack ? 118 : isTarHalo ? 148 : Math.max(170, Math.min(244, Math.round(212 + (n - 0.5) * 26)));
        rd[o] = rough; rd[o + 1] = rough; rd[o + 2] = rough; rd[o + 3] = 255;
      }
    }
    aCtx.putImageData(aImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
  }

  const normalC = heightToNormalCanvas(height, size, lowSpec ? 2.2 : 2.9);
  const pack: FactoryPBRPack = {
    map: configureTex(albedoC, true, 1, 1, 8),
    normalMap: configureTex(normalC, false, 1, 1, 8),
    roughnessMap: configureTex(roughC, false, 1, 1, 8),
  };
  caches[tier].weatheredAsphalt = pack;
  return pack;
}

// ============================================================================
// 5. Brushed Concrete & Striped Safety Barriers
// ============================================================================
export function getConcreteBarrierTextures(lowSpec: boolean, striped = false): FactoryPBRPack {
  const tier = lowSpec ? 'low' : 'high';
  const hit = striped ? caches[tier].stripedBarrier : caches[tier].concreteBarrier;
  if (hit) return hit;

  const size = lowSpec ? 256 : 512;
  const fbm = makeTileableFbm(31051, 8, 4);
  const rand = mulberry32(striped ? 7711 : 7703);

  const albedoC = makeCanvas(size);
  const roughC = makeCanvas(size);
  const aCtx = albedoC.getContext('2d');
  const rCtx = roughC.getContext('2d');
  const height = new Float32Array(size * size);

  if (aCtx && rCtx) {
    const aImg = aCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const ad = aImg.data;
    const rd = rImg.data;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      // Subtle horizontal concrete formwork seams
      const seam = (y % (size >> 2)) < 2 ? -0.18 : 0;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const n = fbm(u, v);
        const brush = (rand() - 0.5) * 14;
        const h = Math.max(0, Math.min(1, 0.55 + (n - 0.5) * 0.22 + seam + brush / 160));
        const idx = y * size + x;
        height[idx] = h;

        let rVal = 178 + (n - 0.5) * 30 + brush + seam * 120;
        let gVal = 172 + (n - 0.5) * 28 + brush + seam * 120;
        let bVal = 160 + (n - 0.5) * 26 + brush + seam * 120;

        let rough = 216 + (n - 0.5) * 28;
        if (striped && v > 0.18 && v < 0.54) {
          // High-visibility weathered red/white diagonal safety chevron band
          const band = Math.floor((u + v) * 8) & 1;
          const wear = n > 0.68 ? 0.35 : 0.0;
          if (band === 0) {
            rVal = rVal * wear + (214 + brush * 0.6) * (1 - wear);
            gVal = gVal * wear + (46 + brush * 0.3) * (1 - wear);
            bVal = bVal * wear + (36 + brush * 0.3) * (1 - wear);
          } else {
            rVal = rVal * wear + (234 + brush * 0.5) * (1 - wear);
            gVal = gVal * wear + (228 + brush * 0.5) * (1 - wear);
            bVal = bVal * wear + (216 + brush * 0.5) * (1 - wear);
          }
          rough = 152 + wear * 60;
        }

        const o = idx * 4;
        ad[o] = Math.max(20, Math.min(248, Math.round(rVal)));
        ad[o + 1] = Math.max(20, Math.min(245, Math.round(gVal)));
        ad[o + 2] = Math.max(20, Math.min(240, Math.round(bVal)));
        ad[o + 3] = 255;

        const rv = Math.max(120, Math.min(248, Math.round(rough)));
        rd[o] = rv; rd[o + 1] = rv; rd[o + 2] = rv; rd[o + 3] = 255;
      }
    }
    aCtx.putImageData(aImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
  }

  const normalC = heightToNormalCanvas(height, size, lowSpec ? 1.9 : 2.5);
  const pack: FactoryPBRPack = {
    map: configureTex(albedoC, true, 1, 1, 8),
    normalMap: configureTex(normalC, false, 1, 1, 8),
    roughnessMap: configureTex(roughC, false, 1, 1, 8),
  };
  if (striped) caches[tier].stripedBarrier = pack;
  else caches[tier].concreteBarrier = pack;
  return pack;
}

// ============================================================================
// 6. Treaded Rubber Tire Detail (normal + roughness)
// ============================================================================
export function getTireTreadTextures(lowSpec: boolean): TireTreadPack {
  const tier = lowSpec ? 'low' : 'high';
  const hit = caches[tier].tireTread;
  if (hit) return hit;

  const size = lowSpec ? 128 : 256;
  const rand = mulberry32(8191);
  const roughC = makeCanvas(size);
  const rCtx = roughC.getContext('2d');
  const height = new Float32Array(size * size);

  if (rCtx) {
    const rImg = rCtx.createImageData(size, size);
    const rd = rImg.data;
    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        // 3 circumferential water channels + directional chevron sipes
        const absU = Math.abs(u - 0.5) * 2; // 0 center -> 1 shoulder
        const inChannel =
          Math.abs(absU - 0.16) < 0.045 ||
          Math.abs(absU - 0.48) < 0.045 ||
          Math.abs(absU - 0.78) < 0.04;
        const chev = ((v * 14 + absU * 1.4) % 1 + 1) % 1;
        const inSipe = chev < 0.16 && absU < 0.92;
        const rubberGrain = (rand() - 0.5) * 0.06;
        const h = (inChannel || inSipe ? 0.18 : 0.85) + rubberGrain;
        const idx = y * size + x;
        height[idx] = Math.max(0, Math.min(1, h));

        const rv = inChannel || inSipe ? 245 : Math.round(208 + rubberGrain * 120);
        const o = idx * 4;
        rd[o] = rv; rd[o + 1] = rv; rd[o + 2] = rv; rd[o + 3] = 255;
      }
    }
    rCtx.putImageData(rImg, 0, 0);
  }

  const normalC = heightToNormalCanvas(height, size, 2.6);
  const pack: TireTreadPack = {
    normalMap: configureTex(normalC, false, 4, 2, 4),
    roughnessMap: configureTex(roughC, false, 4, 2, 4),
  };
  caches[tier].tireTread = pack;
  return pack;
}
