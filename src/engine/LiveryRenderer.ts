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
    case 'text': {
      const label = (livery.customText ?? 'FLEXWEB').trim().slice(0, 22) || 'FLEXWEB';
      const fontSize = Math.round(W * 0.058 * Math.sqrt(pScale));
      const strokeW = Math.max(3, Math.round(fontSize * 0.14));
      ctx.font = `900 italic ${fontSize}px "Arial Black", "Impact", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      // Left & right flank door lettering (readable upright on both sides of the car)
      const sideConfigs: { cx: number; rot: number }[] = [
        { cx: W * 0.16, rot: Math.PI * 0.5 },
        { cx: W * 0.84, rot: -Math.PI * 0.5 },
      ];
      for (const sc of sideConfigs) {
        ctx.save();
        ctx.translate(sc.cx, H * 0.52);
        ctx.rotate(sc.rot);
        // Subtle racing underline accent bar
        const tw = Math.min(H * 0.56, ctx.measureText(label).width + fontSize * 0.55);
        ctx.fillStyle = sec;
        ctx.globalAlpha = 0.88;
        ctx.fillRect(-tw * 0.5, fontSize * 0.54, tw, Math.max(3, fontSize * 0.11));
        ctx.globalAlpha = 1;
        ctx.lineWidth = strokeW;
        ctx.strokeStyle = sec;
        ctx.strokeText(label, 0, 0, H * 0.62);
        ctx.fillStyle = pri;
        ctx.fillText(label, 0, 0, H * 0.62);
        ctx.restore();
      }
      // Hood banner text (front center)
      ctx.save();
      ctx.translate(W * 0.5, H * 0.77);
      const hoodSize = Math.round(W * 0.044 * Math.sqrt(pScale));
      ctx.font = `900 italic ${hoodSize}px "Arial Black", "Impact", system-ui, sans-serif`;
      ctx.lineWidth = Math.max(2, Math.round(hoodSize * 0.14));
      ctx.strokeStyle = sec;
      ctx.strokeText(label, 0, 0, W * 0.36);
      ctx.fillStyle = pri;
      ctx.fillText(label, 0, 0, W * 0.36);
      ctx.restore();
      break;
    }
    case 'flames': {
      // Swept hot-rod flames shooting backward from the front nose & fenders
      const flameLen = H * 0.58 * Math.min(1.35, Math.sqrt(pScale));
      const tongues = 7;
      for (let pass = 0; pass < 2; pass++) {
        ctx.fillStyle = pass === 0 ? sec : pri;
        const inset = pass === 0 ? 0 : W * 0.012;
        const lenScale = pass === 0 ? 1.0 : 0.90;
        ctx.beginPath();
        ctx.moveTo(0, H);
        for (let i = 0; i <= tongues; i++) {
          const u0 = i / tongues;
          const uMid = (i + 0.5) / tongues;
          const tipY = H - flameLen * lenScale * (0.68 + 0.32 * Math.sin(i * 2.1 + 0.5));
          const valY = H - flameLen * lenScale * 0.28;
          ctx.quadraticCurveTo(u0 * W + inset, valY, Math.min(W, uMid * W), tipY);
          if (i < tongues) {
            ctx.quadraticCurveTo((uMid + 0.04) * W, valY * 0.96, ((i + 1) / tongues) * W - inset, valY);
          }
        }
        ctx.lineTo(W, H);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'tribal_drift': {
      // Aggressive JDM drift tribal blades sweeping along both flanks
      const span = H * 0.68 * Math.min(1.25, Math.sqrt(pScale));
      for (const side of [-1, 1]) {
        const cx = side < 0 ? W * 0.16 : W * 0.84;
        ctx.save();
        ctx.translate(cx, H * 0.52);
        ctx.scale(side, 1);
        for (let b = 0; b < 3; b++) {
          const offY = (b - 1) * span * 0.18;
          const wBlade = W * (0.11 - b * 0.018) * Math.sqrt(pScale);
          ctx.fillStyle = b === 1 ? sec : pri;
          ctx.beginPath();
          ctx.moveTo(-wBlade * 0.6, offY + span * 0.34);
          ctx.quadraticCurveTo(wBlade * 0.85, offY + span * 0.05, -wBlade * 0.2, offY - span * 0.38);
          ctx.quadraticCurveTo(wBlade * 0.18, offY - span * 0.02, -wBlade * 0.9, offY + span * 0.24);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
      break;
    }
    case 'cyber_hex': {
      // Motorsport hexagonal honeycomb wrap with accent cells
      const r = Math.max(12, W * 0.036 / Math.sqrt(pScale));
      const dx = r * 1.75;
      const dy = r * 1.52;
      ctx.lineWidth = Math.max(1.5, r * 0.10);
      for (let row = -1; row * dy < H + r; row++) {
        for (let col = -1; col * dx < W + r; col++) {
          const cx = col * dx + (row % 2 === 0 ? 0 : dx * 0.5);
          const cy = row * dy;
          const hVal = Math.abs(Math.sin(row * 17.3 + col * 31.7) * 43758.5) % 1;
          ctx.beginPath();
          for (let k = 0; k < 6; k++) {
            const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
            const px = cx + Math.cos(a) * (r * 0.88);
            const py = cy + Math.sin(a) * (r * 0.88);
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
          if (hVal > 0.72) {
            ctx.fillStyle = hVal > 0.89 ? sec : pri;
            ctx.globalAlpha = hVal > 0.89 ? 0.55 : 0.35;
            ctx.fill();
          }
          ctx.globalAlpha = 0.55;
          ctx.strokeStyle = pri;
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      break;
    }
    case 'rally_checker': {
      // Swept diagonal checkered racing flag across flanks & rear deck
      const cell = Math.max(14, Math.round(W * 0.036 / Math.sqrt(pScale)));
      ctx.save();
      for (const side of [-1, 1]) {
        const startX = side < 0 ? 0 : W * 0.68;
        const endX = side < 0 ? W * 0.32 : W;
        for (let y = 0; y < H * 0.72; y += cell) {
          const fade = 1 - y / (H * 0.72);
          for (let x = startX; x < endX; x += cell) {
            const ix = Math.floor(x / cell);
            const iy = Math.floor(y / cell);
            if ((ix + iy) % 2 === 0) {
              ctx.fillStyle = (ix + iy) % 4 === 0 ? pri : sec;
              ctx.globalAlpha = Math.max(0.12, fade * 0.92);
              ctx.fillRect(x, y, cell, cell);
            }
          }
        }
      }
      ctx.globalAlpha = 1;
      ctx.restore();
      break;
    }
    case 'gulf_heritage': {
      // Classic Le Mans endurance wide center stripe + contrasting pinstripes + side roundels
      const stripeW = W * 0.14 * pScale;
      const pinW = Math.max(3, W * 0.01 * pScale);
      ctx.fillStyle = pri;
      ctx.fillRect(W * 0.5 - stripeW * 0.5, 0, stripeW, H);
      ctx.fillStyle = sec;
      ctx.fillRect(W * 0.5 - stripeW * 0.5 - pinW * 1.4, 0, pinW, H);
      ctx.fillRect(W * 0.5 + stripeW * 0.5 + pinW * 0.4, 0, pinW, H);
      const rr = W * 0.072 * Math.sqrt(pScale);
      for (const cx of [W * 0.16, W * 0.84]) {
        ctx.beginPath();
        ctx.arc(cx, H * 0.52, rr, 0, Math.PI * 2);
        ctx.fillStyle = sec;
        ctx.fill();
        ctx.lineWidth = Math.max(3, rr * 0.1);
        ctx.strokeStyle = pri;
        ctx.stroke();
      }
      break;
    }
    case 'lightning_bolt': {
      // Sharp jagged lightning bolts across both flanks and hood
      for (const side of [-1, 1]) {
        const cx = side < 0 ? W * 0.16 : W * 0.84;
        ctx.save();
        ctx.translate(cx, H * 0.5);
        ctx.scale(side * Math.sqrt(pScale), Math.sqrt(pScale));
        for (let p = 0; p < 2; p++) {
          ctx.fillStyle = p === 0 ? sec : pri;
          const dx = p === 0 ? W * 0.012 : 0;
          ctx.beginPath();
          ctx.moveTo(-W * 0.05 + dx, H * 0.36);
          ctx.lineTo(W * 0.06 + dx, H * 0.08);
          ctx.lineTo(-W * 0.01 + dx, H * 0.06);
          ctx.lineTo(W * 0.07 + dx, -H * 0.18);
          ctx.lineTo(-W * 0.02 + dx, -H * 0.16);
          ctx.lineTo(W * 0.03 + dx, -H * 0.38);
          ctx.lineTo(-W * 0.07 + dx, -H * 0.08);
          ctx.lineTo(0 + dx, -H * 0.07);
          ctx.lineTo(-W * 0.08 + dx, H * 0.16);
          ctx.lineTo(-W * 0.01 + dx, H * 0.15);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
      break;
    }
    case 'sunburst_jdm': {
      // Classic JDM Rising Sun rays centered on hood & radiating across fenders
      const cx = W * 0.5;
      const cy = H * 0.72;
      const rays = 14;
      const maxR = Math.hypot(W, H);
      ctx.save();
      ctx.translate(cx, cy);
      for (let i = 0; i < rays; i++) {
        const a0 = (i / rays) * Math.PI * 2;
        const a1 = a0 + (Math.PI / rays) * Math.min(1.25, pScale * 0.92);
        ctx.fillStyle = i % 2 === 0 ? pri : sec;
        ctx.globalAlpha = i % 2 === 0 ? 0.9 : 0.32;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, maxR, a0, a1);
        ctx.closePath();
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(0, 0, W * 0.085 * Math.sqrt(pScale), 0, Math.PI * 2);
      ctx.fillStyle = pri;
      ctx.fill();
      ctx.restore();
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
