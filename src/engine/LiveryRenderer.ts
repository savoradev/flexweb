import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  ClampToEdgeWrapping,
  RepeatWrapping,
  SRGBColorSpace,
} from 'three';
import type { CarProfile } from './CarProfile';
import type { LiveryConfig, LiveryLayer, PaintConfig } from '../types/customization';

/**
 * Dynamic offscreen <canvas> livery synthesizer backed by a single reusable Three.js
 * `CanvasTexture`. Maps continuous body wrap coordinates cleanly onto any procedural or
 * imported `.glb` car mesh without allocations per slider change.
 */
export class LiveryRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private texture: CanvasTexture | null = null;
  private readonly size: number;

  constructor(lowSpec = false) {
    this.size = lowSpec ? 512 : 1024;
  }

  private ensureCanvas(): boolean {
    if (typeof document === 'undefined') return false;
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.canvas.width = this.size;
      this.canvas.height = this.size;
      this.ctx = this.canvas.getContext('2d');
      this.texture = new CanvasTexture(this.canvas);
      this.texture.colorSpace = SRGBColorSpace;
      this.texture.wrapS = RepeatWrapping;
      this.texture.wrapT = ClampToEdgeWrapping;
      this.texture.flipY = false;
      this.texture.anisotropy = 4;
    }
    return this.ctx !== null && this.texture !== null;
  }

  render(paint: PaintConfig, livery: LiveryConfig): CanvasTexture | null {
    if (!this.ensureCanvas() || !this.ctx || !this.texture) return null;
    drawLiveryOntoContext(this.ctx, this.size, this.size, paint, livery);
    this.texture.needsUpdate = true;
    return this.texture;
  }

  getTexture(): CanvasTexture | null {
    return this.texture;
  }

  static drawPreview(targetCanvas: HTMLCanvasElement, paint: PaintConfig, livery: LiveryConfig): void {
    const ctx = targetCanvas.getContext('2d');
    if (!ctx) return;
    const w = targetCanvas.width;
    const h = targetCanvas.height;
    drawLiveryOntoContext(ctx, w, h, paint, livery);

    // Subtle UV alignment guide overlay so player sees Right Flank / Roof+Hood / Left Flank
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(w * 0.30, 0);
    ctx.lineTo(w * 0.30, h);
    ctx.moveTo(w * 0.70, 0);
    ctx.lineTo(w * 0.70, h);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.font = `700 ${Math.max(9, Math.round(h * 0.065))}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('RIGHT', w * 0.15, 4);
    ctx.fillText('HOOD / ROOF', w * 0.50, 4);
    ctx.fillText('LEFT', w * 0.85, 4);
    ctx.restore();
  }

  dispose(): void {
    if (this.texture) {
      this.texture.dispose();
      this.texture = null;
    }
    if (this.canvas) {
      this.canvas.width = 0;
      this.canvas.height = 0;
      this.canvas = null;
    }
    this.ctx = null;
  }
}

function drawLiveryOntoContext(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  paint: PaintConfig,
  livery: LiveryConfig,
): void {
  // Base coat
  ctx.save();
  ctx.fillStyle = paint.colorHex || '#8e969d';
  ctx.fillRect(0, 0, W, H);

  const pScale = Math.max(0.5, Math.min(2.0, livery.patternScale || 1.0));
  const pri = livery.primaryColor || '#f59e0b';
  const sec = livery.secondaryColor || '#ffffff';

  // Pattern coordinate system:
  // u = 0..1 wraps around right side -> hood/roof/trunk center (0.5) -> left side (0.85)
  // v = 0..1 runs from rear (top in flipY=false canvas) -> front nose (bottom)
  switch (livery.pattern) {
    case 'racing_stripes': {
      const gap = W * 0.012 * pScale;
      const stripeW = W * 0.042 * pScale;
      const pinW = Math.max(2, W * 0.005 * pScale);
      ctx.fillStyle = pri;
      ctx.fillRect(W * 0.5 - gap - stripeW, 0, stripeW, H);
      ctx.fillRect(W * 0.5 + gap, 0, stripeW, H);
      ctx.fillStyle = sec;
      ctx.fillRect(W * 0.5 - gap - stripeW - pinW * 2, 0, pinW, H);
      ctx.fillRect(W * 0.5 + gap + stripeW + pinW, 0, pinW, H);
      break;
    }
    case 'side_stripe': {
      const bandH = H * 0.55;
      const sideW = W * 0.16 * pScale;
      for (const cx of [W * 0.15, W * 0.85]) {
        const dir = cx < W * 0.5 ? 1 : -1;
        ctx.save();
        ctx.translate(cx, H * 0.52);
        ctx.fillStyle = pri;
        ctx.beginPath();
        ctx.moveTo(-sideW * 0.45, -bandH * 0.42);
        ctx.lineTo(sideW * 0.45, -bandH * 0.42);
        ctx.lineTo(sideW * 0.45 + dir * W * 0.04, bandH * 0.42);
        ctx.lineTo(-sideW * 0.45 + dir * W * 0.04, bandH * 0.42);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = sec;
        ctx.fillRect(-sideW * 0.58, -bandH * 0.42, W * 0.014, bandH * 0.84);
        ctx.restore();
      }
      break;
    }
    case 'two_tone': {
      const upperSpan = W * 0.30 * pScale;
      const leftX = W * 0.5 - upperSpan;
      const rightX = W * 0.5 + upperSpan;
      ctx.fillStyle = pri;
      ctx.fillRect(0, 0, leftX, H);
      ctx.fillRect(rightX, 0, W - rightX, H);
      const divider = Math.max(3, W * 0.01 * pScale);
      ctx.fillStyle = sec;
      ctx.fillRect(leftX - divider * 0.5, 0, divider, H);
      ctx.fillRect(rightX - divider * 0.5, 0, divider, H);
      break;
    }
    case 'chevron': {
      ctx.fillStyle = pri;
      const step = (H * 0.24) / Math.sqrt(pScale);
      for (let i = -1; i < 6; i++) {
        const y0 = i * step;
        const thick = step * 0.34;
        ctx.beginPath();
        ctx.moveTo(0, y0);
        ctx.lineTo(W * 0.5, y0 + H * 0.22);
        ctx.lineTo(W, y0);
        ctx.lineTo(W, y0 + thick);
        ctx.lineTo(W * 0.5, y0 + H * 0.22 + thick);
        ctx.lineTo(0, y0 + thick);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = i % 2 === 0 ? sec : pri;
        ctx.fillRect(W * 0.5 - W * 0.01, y0 + H * 0.22, W * 0.02, thick * 0.65);
        ctx.fillStyle = pri;
      }
      break;
    }
    case 'camo_geo': {
      const count = 42;
      for (let i = 0; i < count; i++) {
        // Deterministic hash per shard index
        const s1 = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;
        const s2 = Math.abs(Math.sin(i * 78.233 + 1.7) * 43758.5453) % 1;
        const s3 = Math.abs(Math.sin(i * 39.425 + 4.1) * 43758.5453) % 1;
        const cx = s1 * W;
        const cy = s2 * H;
        const r = (0.06 + s3 * 0.14) * W * Math.sqrt(pScale);
        const a0 = s3 * Math.PI * 2;
        ctx.fillStyle = i % 2 === 0 ? pri : sec;
        ctx.globalAlpha = i % 3 === 0 ? 0.85 : 0.68;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r);
        ctx.lineTo(cx + Math.cos(a0 + 2.1) * r * 0.85, cy + Math.sin(a0 + 2.1) * r * 0.85);
        ctx.lineTo(cx + Math.cos(a0 + 4.3) * r * 1.15, cy + Math.sin(a0 + 4.3) * r * 1.15);
        ctx.closePath();
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      break;
    }
    case 'none':
    default:
      break;
  }

  // User decal / text / racing number layers
  for (let i = 0; i < livery.layers.length; i++) {
    const layer = livery.layers[i];
    drawSingleLayer(ctx, W, H, layer, layer.x, layer.rotation);
    if (layer.mirror && Math.abs(layer.x - 0.5) > 0.03) {
      drawSingleLayer(ctx, W, H, layer, 1.0 - layer.x, -layer.rotation);
    }
  }

  ctx.restore();
}

function drawSingleLayer(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  layer: LiveryLayer,
  uvX: number,
  rotDeg: number,
): void {
  const cx = Math.max(0, Math.min(1, uvX)) * W;
  const cy = Math.max(0, Math.min(1, layer.y)) * H;
  const base = Math.min(W, H) * 0.14 * Math.max(0.15, Math.min(3.0, layer.scale));
  const sx = Math.max(0.25, Math.min(3.5, layer.scaleX ?? 1.0));
  const sy = Math.max(0.25, Math.min(3.5, layer.scaleY ?? 1.0));

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((rotDeg * Math.PI) / 180);
  ctx.scale(sx, sy);
  ctx.globalAlpha = Math.max(0.05, Math.min(1.0, layer.opacity));
  ctx.fillStyle = layer.color || '#ffffff';
  ctx.strokeStyle = layer.color || '#ffffff';

  switch (layer.kind) {
    case 'square': {
      ctx.fillRect(-base * 0.52, -base * 0.52, base * 1.04, base * 1.04);
      break;
    }
    case 'rect': {
      ctx.fillRect(-base * 0.95, -base * 0.30, base * 1.90, base * 0.60);
      break;
    }
    case 'circle': {
      ctx.beginPath();
      ctx.arc(0, 0, base * 0.55, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'ring': {
      ctx.lineWidth = Math.max(3, base * 0.16);
      ctx.beginPath();
      ctx.arc(0, 0, base * 0.48, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'triangle': {
      ctx.beginPath();
      ctx.moveTo(0, -base * 0.60);
      ctx.lineTo(base * 0.58, base * 0.48);
      ctx.lineTo(-base * 0.58, base * 0.48);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'diamond': {
      ctx.beginPath();
      ctx.moveTo(0, -base * 0.64);
      ctx.lineTo(base * 0.50, 0);
      ctx.lineTo(0, base * 0.64);
      ctx.lineTo(-base * 0.50, 0);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'hexagon': {
      ctx.beginPath();
      const r = base * 0.58;
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3 - Math.PI / 6;
        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'half_circle': {
      ctx.beginPath();
      ctx.arc(0, base * 0.22, base * 0.58, Math.PI, 0, false);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'stripe': {
      ctx.beginPath();
      ctx.moveTo(-base * 1.15, -base * 0.24);
      ctx.lineTo(base * 1.35, -base * 0.24);
      ctx.lineTo(base * 1.15, base * 0.24);
      ctx.lineTo(-base * 1.35, base * 0.24);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'slash': {
      for (let k = -1; k <= 1; k++) {
        const ox = k * base * 0.42;
        ctx.beginPath();
        ctx.moveTo(ox - base * 0.14, base * 0.62);
        ctx.lineTo(ox + base * 0.24, -base * 0.62);
        ctx.lineTo(ox + base * 0.44, -base * 0.62);
        ctx.lineTo(ox + base * 0.06, base * 0.62);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'chevron': {
      ctx.beginPath();
      ctx.moveTo(0, -base * 0.52);
      ctx.lineTo(base * 0.65, base * 0.35);
      ctx.lineTo(base * 0.35, base * 0.52);
      ctx.lineTo(0, -base * 0.08);
      ctx.lineTo(-base * 0.35, base * 0.52);
      ctx.lineTo(-base * 0.65, base * 0.35);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'arrow': {
      ctx.beginPath();
      ctx.moveTo(0, -base * 0.66);
      ctx.lineTo(base * 0.54, -base * 0.05);
      ctx.lineTo(base * 0.22, -base * 0.05);
      ctx.lineTo(base * 0.22, base * 0.64);
      ctx.lineTo(-base * 0.22, base * 0.64);
      ctx.lineTo(-base * 0.22, -base * 0.05);
      ctx.lineTo(-base * 0.54, -base * 0.05);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'bolt': {
      ctx.beginPath();
      ctx.moveTo(base * 0.16, -base * 0.68);
      ctx.lineTo(-base * 0.42, base * 0.06);
      ctx.lineTo(-base * 0.02, base * 0.06);
      ctx.lineTo(-base * 0.18, base * 0.68);
      ctx.lineTo(base * 0.44, -base * 0.10);
      ctx.lineTo(base * 0.04, -base * 0.10);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'flame': {
      ctx.beginPath();
      ctx.moveTo(-base * 0.92, base * 0.24);
      ctx.quadraticCurveTo(-base * 0.35, -base * 0.62, base * 0.92, -base * 0.14);
      ctx.quadraticCurveTo(base * 0.30, -base * 0.04, base * 0.64, base * 0.22);
      ctx.quadraticCurveTo(base * 0.06, base * 0.16, base * 0.26, base * 0.46);
      ctx.quadraticCurveTo(-base * 0.42, base * 0.44, -base * 0.92, base * 0.24);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'wing': {
      ctx.beginPath();
      ctx.moveTo(-base * 0.88, -base * 0.36);
      ctx.lineTo(base * 0.88, -base * 0.36);
      ctx.lineTo(base * 0.62, -base * 0.10);
      ctx.lineTo(-base * 0.56, -base * 0.10);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-base * 0.66, 0);
      ctx.lineTo(base * 0.66, 0);
      ctx.lineTo(base * 0.44, base * 0.22);
      ctx.lineTo(-base * 0.40, base * 0.22);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(-base * 0.44, base * 0.32);
      ctx.lineTo(base * 0.44, base * 0.32);
      ctx.lineTo(base * 0.26, base * 0.50);
      ctx.lineTo(-base * 0.22, base * 0.50);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'checker': {
      const cols = 4;
      const rows = 2;
      const cw = (base * 1.44) / cols;
      const ch = (base * 0.72) / rows;
      const x0 = -base * 0.72;
      const y0 = -base * 0.36;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if ((r + c) % 2 === 0) {
            ctx.fillRect(x0 + c * cw, y0 + r * ch, cw + 0.5, ch + 0.5);
          }
        }
      }
      break;
    }
    case 'claw': {
      for (let k = -1; k <= 1; k++) {
        const ox = k * base * 0.30;
        ctx.beginPath();
        ctx.moveTo(ox - base * 0.08, -base * 0.62);
        ctx.quadraticCurveTo(ox + base * 0.10, 0, ox - base * 0.04, base * 0.62);
        ctx.quadraticCurveTo(ox - base * 0.02, 0, ox - base * 0.18, -base * 0.62);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'star': {
      ctx.beginPath();
      const spikes = 5;
      const outer = base * 0.62;
      const inner = base * 0.26;
      for (let i = 0; i < spikes * 2; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const a = (i * Math.PI) / spikes - Math.PI / 2;
        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'shield': {
      ctx.beginPath();
      ctx.moveTo(-base * 0.48, -base * 0.52);
      ctx.lineTo(base * 0.48, -base * 0.52);
      ctx.lineTo(base * 0.42, base * 0.08);
      ctx.lineTo(0, base * 0.58);
      ctx.lineTo(-base * 0.42, base * 0.08);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'heart': {
      ctx.beginPath();
      ctx.moveTo(0, base * 0.54);
      ctx.bezierCurveTo(-base * 0.72, base * 0.10, -base * 0.66, -base * 0.56, 0, -base * 0.16);
      ctx.bezierCurveTo(base * 0.66, -base * 0.56, base * 0.72, base * 0.10, 0, base * 0.54);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'number': {
      const boxW = base * 1.35;
      const boxH = base * 1.05;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-boxW * 0.5, -boxH * 0.5, boxW, boxH);
      ctx.lineWidth = Math.max(2, base * 0.06);
      ctx.strokeStyle = '#09090b';
      ctx.strokeRect(-boxW * 0.5, -boxH * 0.5, boxW, boxH);
      ctx.fillStyle = layer.color === '#ffffff' ? '#09090b' : layer.color;
      ctx.font = `900 italic ${Math.round(base * 0.72)}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((layer.text || '01').slice(0, 4), 0, base * 0.04);
      break;
    }
    case 'text': {
      ctx.font = `900 italic ${Math.round(base * 0.56)}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((layer.text || 'APEX').slice(0, 14), 0, 0);
      break;
    }
  }
  ctx.restore();
}

/**
 * Computes and caches a clean cylindrical wrap UV attribute (`__liveryUv`) from the
 * geometry's undeformed rest positions so dynamic liveries map smoothly across both
 * procedural meshes and imported `.glb` models, while backing up the original UVs.
 */
export function applyCylindricalLiveryUV(geometry: BufferGeometry, profile: CarProfile): void {
  if (!geometry.userData.__origUv && geometry.getAttribute('uv')) {
    geometry.userData.__origUv = geometry.getAttribute('uv');
  }
  let liveryUv = geometry.userData.__liveryUv as BufferAttribute | undefined;
  if (!liveryUv) {
    const pos = geometry.getAttribute('position') as BufferAttribute | undefined;
    if (!pos) return;
    const arr = new Float32Array(pos.count * 2);
    const yBase = Math.max(0.04, profile.floorY - 0.06);
    const invLen = 1 / Math.max(1.5, profile.halfL * 2);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const theta = Math.atan2(x, Math.max(0.05, y - yBase));
      arr[i * 2] = 0.5 + theta / Math.PI;
      arr[i * 2 + 1] = Math.max(0, Math.min(1, (z + profile.halfL) * invLen));
    }
    liveryUv = new BufferAttribute(arr, 2);
    geometry.userData.__liveryUv = liveryUv;
  }
  if (geometry.getAttribute('uv') !== liveryUv) {
    geometry.setAttribute('uv', liveryUv);
    liveryUv.needsUpdate = true;
  }
}

export function restoreOriginalUV(geometry: BufferGeometry): void {
  const orig = geometry.userData.__origUv as BufferAttribute | undefined;
  if (orig && geometry.getAttribute('uv') !== orig) {
    geometry.setAttribute('uv', orig);
    orig.needsUpdate = true;
  }
}
