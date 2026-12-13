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
 * `CanvasTexture` packs with anisotropic filtering and zero external asset
 * dependencies:
 *  - Treaded rubber tire detail (normal, roughness)
 *
 * Cached as singletons per quality tier (`low` 256px for 4GB tablets / `high` 512px desktop)
 * and tagged `userData.sharedProcedural = true` so map/car swaps never dispose shared VRAM.
 */

export interface TireTreadPack {
  normalMap: CanvasTexture;
  roughnessMap: CanvasTexture;
}

interface FactoryCache {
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
// Treaded Rubber Tire Detail (normal + roughness)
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
