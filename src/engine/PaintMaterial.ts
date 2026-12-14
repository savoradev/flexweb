import { MeshPhysicalMaterial, MeshStandardMaterial } from 'three';
import type { PaintConfig } from '../types/customization';

/**
 * Single paint-finish table for body panels, body kits, procedural cars and
 * thumbnails. Car paint is pigment + metallic flake under a dielectric
 * clearcoat, not bare metal: keeping base metalness low preserves saturated
 * hues (Papaya Orange #FF8000 stays orange instead of turning copper) while
 * the clearcoat lobe carries the sharp sky/sun reflection.
 */
export function applyPaintFinish(mat: MeshStandardMaterial, paint: PaintConfig): void {
  const userRough = Number.isFinite(paint.roughness) ? paint.roughness : 0.36;
  const userCoat = Math.max(0, Math.min(1, Number.isFinite(paint.clearcoat) ? paint.clearcoat : 1));
  const phys = mat as MeshPhysicalMaterial;
  const isPhys = !!phys.isMeshPhysicalMaterial;
  if (isPhys) {
    phys.ior = 1.5;
    phys.specularIntensity = 1.0;
    phys.iridescence = 0;
    phys.sheen = 0;
  }
  switch (paint.finish) {
    case 'gloss':
      mat.metalness = 0.0;
      mat.roughness = Math.max(0.22, Math.min(0.45, userRough));
      if (isPhys) {
        phys.clearcoat = userCoat < 0.08 ? 0 : userCoat;
        phys.clearcoatRoughness = 0.05;
      }
      break;
    case 'matte':
      mat.metalness = 0.0;
      mat.roughness = Math.max(0.65, Math.min(0.90, userRough));
      if (isPhys) {
        // Exactly zero: any positive value compiles the clearcoat lobe.
        phys.clearcoat = 0;
        phys.clearcoatRoughness = 0.6;
      }
      break;
    case 'satin':
      mat.metalness = 0.08;
      mat.roughness = Math.max(0.38, Math.min(0.62, userRough));
      if (isPhys) {
        phys.clearcoat = userCoat < 0.08 ? 0 : Math.min(0.5, userCoat * 0.5);
        phys.clearcoatRoughness = 0.22;
      }
      break;
    case 'pearlescent':
      mat.metalness = 0.15;
      mat.roughness = Math.max(0.26, Math.min(0.48, userRough));
      if (isPhys) {
        phys.clearcoat = userCoat < 0.08 ? 0 : userCoat;
        phys.clearcoatRoughness = 0.05;
        phys.iridescence = 0.35;
        phys.iridescenceIOR = 1.3;
        // No sheen lobe: iridescence alone reads as pearl and costs less.
      }
      break;
    case 'metallic':
    default:
      mat.metalness = 0.25;
      mat.roughness = Math.max(0.28, Math.min(0.50, userRough));
      if (isPhys) {
        phys.clearcoat = userCoat < 0.08 ? 0 : userCoat;
        phys.clearcoatRoughness = 0.05;
      }
      break;
  }
  mat.needsUpdate = true;
}
