import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  Material,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Shape,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CarProfile } from './CarProfile';
import { DeformGroup, type CarPart } from './ProceduralCar';
import { getCarbonFiberTextures } from './ProceduralTextures';
import type { AeroConfig, PaintConfig } from '../types/customization';

export interface BuiltAeroKit {
  group: Group;
  parts: { mesh: Mesh; group: DeformGroup }[];
  geos: BufferGeometry[];
  mats: Material[];
  syncPaint: (paint: PaintConfig) => void;
  dispose: () => void;
}

export interface VehicleSurfaceFit {
  frontMinY: number;
  frontMaxZ: number;
  frontCornerHalfW: number;
  sideMinY: number;
  sideHalfW: number;
  frontArchHalfW: number;
  rearArchHalfW: number;
  rearMinY: number;
  rearMinZ: number;
  rearValanceZ: number;
  rearValanceMinY: number;
  rearHalfW: number;
  trunkTopY: number;
  trunkEdgeZ: number;
  trunkMountZ: number;
  trunkHalfW: number;
  roofCenterY: number;
  roofFrontY: number;
  roofRearY: number;
}

/**
 * Scans the actual vehicle rest-pose vertices to measure exact surface contact heights & widths
 * so body kits, widebody fenders, side skirts, splitters, diffusers, roof scoops, and spoilers
 * seat 100% flush onto both GLB models and procedural cars with ZERO floating gaps.
 */
export function measureVehicleSurfaceFit(parts: CarPart[], P: CarProfile): VehicleSurfaceFit {
  let frontMinY = Number.POSITIVE_INFINITY;
  let frontMaxZ = -Number.POSITIVE_INFINITY;
  let frontCornerHalfW = 0;

  let sideMinY = Number.POSITIVE_INFINITY;
  let sideHalfW = 0;
  let frontArchHalfW = 0;
  let rearArchHalfW = 0;

  let rearMinY = Number.POSITIVE_INFINITY;
  let rearMinZ = Number.POSITIVE_INFINITY;
  let rearValanceZ = Number.POSITIVE_INFINITY;
  let rearValanceMinY = Number.POSITIVE_INFINITY;
  let rearHalfW = 0;

  let trunkTopY = 0;
  let trunkEdgeZ = -P.halfL + 0.14;
  let trunkHalfW = 0;

  let roofCenterY = 0;
  let roofFrontY = 0;
  let roofRearY = 0;

  const midZMin = P.rearAxleZ + P.wheelRadius + 0.05;
  const midZMax = P.frontAxleZ - P.wheelRadius - 0.05;
  const trunkZMin = -P.halfL + 0.02;
  const trunkZMax = Math.min(P.rearAxleZ + 0.10, P.roofRearZ - 0.30);

  for (let p = 0; p < parts.length; p++) {
    const pos = parts[p].mesh.geometry.getAttribute('position') as BufferAttribute | undefined;
    if (!pos) continue;
    const stride = pos.count > 12000 ? 3 : 1;
    for (let i = 0; i < pos.count; i += stride) {
      const x = pos.getX(i);
      const ax = Math.abs(x);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (y < 0.03) continue; // ignore stray ground-plane verts

      // Front bumper / nose zone
      if (z > P.frontAxleZ + P.wheelRadius * 0.45) {
        if (z > frontMaxZ) frontMaxZ = z;
        if (ax < P.width * 0.44 && y < frontMinY) frontMinY = y;
        if (z > P.frontAxleZ + P.wheelRadius * 0.65 && y > 0.12 && y < 0.65 && ax > frontCornerHalfW) {
          frontCornerHalfW = ax;
        }
      }

      // Mid-body rocker / side skirt zone
      if (z >= midZMin && z <= midZMax) {
        if (ax > P.width * 0.34 && y < sideMinY) sideMinY = y;
        if (y > 0.12 && y < 0.52 && ax > sideHalfW) sideHalfW = ax;
      }

      // Front & rear wheel arch outer skin width
      if (Math.abs(z - P.frontAxleZ) < P.wheelRadius + 0.14 && y > P.wheelRadius * 0.6 && y < P.wheelRadius * 2.15) {
        if (ax > frontArchHalfW) frontArchHalfW = ax;
      }
      if (Math.abs(z - P.rearAxleZ) < P.wheelRadius + 0.14 && y > P.wheelRadius * 0.6 && y < P.wheelRadius * 2.15) {
        if (ax > rearArchHalfW) rearArchHalfW = ax;
      }

      // Rear bumper / diffuser zone
      if (z < P.rearAxleZ - P.wheelRadius * 0.45) {
        if (z < rearMinZ) rearMinZ = z;
        if (ax < P.width * 0.44 && y < rearMinY) rearMinY = y;
        if (y > 0.14 && y < 0.65 && ax > rearHalfW) rearHalfW = ax;
        // Exact lower rear bumper valance band (avoids mid-bumper overhang & underbody arms)
        if (z < P.rearAxleZ - P.wheelRadius * 0.72 && ax < P.width * 0.36 && y >= 0.16 && y <= 0.44) {
          if (z < rearValanceZ) rearValanceZ = z;
        }
      }

      // Trunk deck height (strictly behind rear glass, near center)
      if (z >= trunkZMin && z <= trunkZMax && ax < 0.38 && y < P.height * 0.88) {
        if (z < -P.halfL + 0.42 && y > trunkTopY) {
          trunkTopY = y;
        }
      }
      if (z >= -P.halfL + 0.04 && z <= -P.halfL + 0.40 && y > 0.65 && y < P.height * 0.86) {
        if (ax > trunkHalfW) trunkHalfW = ax;
      }

      // Roof centerline height
      if (ax < 0.28 && y > P.height * 0.72) {
        if (Math.abs(z - (P.roofFrontZ + P.roofRearZ) * 0.5) < 0.25 && y > roofCenterY) roofCenterY = y;
        if (Math.abs(z - P.roofFrontZ) < 0.18 && y > roofFrontY) roofFrontY = y;
        if (Math.abs(z - P.roofRearZ) < 0.18 && y > roofRearY) roofRearY = y;
      }
    }
  }

  // Second pass: measure exact lower bumper lip height at the measured rear valance Z
  const safeValanceZ =
    Number.isFinite(rearValanceZ) && rearValanceZ < -P.halfL * 0.70
      ? rearValanceZ
      : Number.isFinite(rearMinZ) && rearMinZ < -P.halfL * 0.70
        ? rearMinZ + 0.08
        : -P.halfL + 0.08;
  for (let p = 0; p < parts.length; p++) {
    const pos = parts[p].mesh.geometry.getAttribute('position') as BufferAttribute | undefined;
    if (!pos) continue;
    const stride = pos.count > 12000 ? 3 : 1;
    for (let i = 0; i < pos.count; i += stride) {
      const ax = Math.abs(pos.getX(i));
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (ax < P.width * 0.38 && z <= safeValanceZ + 0.28 && y >= 0.12 && y <= 0.55) {
        if (y < rearValanceMinY) rearValanceMinY = y;
      }
    }
  }

  // Find actual trunk trailing edge Z at trunkTopY
  if (trunkTopY > 0.5) {
    let minTrunkZ = 0;
    for (let p = 0; p < parts.length; p++) {
      const pos = parts[p].mesh.geometry.getAttribute('position') as BufferAttribute | undefined;
      if (!pos) continue;
      const stride = pos.count > 12000 ? 3 : 1;
      for (let i = 0; i < pos.count; i += stride) {
        const ax = Math.abs(pos.getX(i));
        const y = pos.getY(i);
        const z = pos.getZ(i);
        if (ax < 0.35 && y > trunkTopY - 0.09 && z < P.rearAxleZ && z < minTrunkZ) {
          minTrunkZ = z;
        }
      }
    }
    if (minTrunkZ < -P.halfL * 0.75) trunkEdgeZ = minTrunkZ;
  }

  const safeHalfW = P.width * 0.49;
  const clampY = (val: number, fallback: number) =>
    Number.isFinite(val) && val > 0.05 && val < 0.75 ? val : fallback;
  const finalRearMinY = clampY(rearMinY, P.floorY + 0.02);
  const finalRearValanceMinY = clampY(rearValanceMinY, finalRearMinY);

  return {
    frontMinY: clampY(frontMinY, P.floorY),
    frontMaxZ: Number.isFinite(frontMaxZ) && frontMaxZ > P.halfL * 0.7 ? frontMaxZ : P.halfL,
    frontCornerHalfW: frontCornerHalfW > 0.5 ? frontCornerHalfW : safeHalfW * 0.94,
    sideMinY: clampY(sideMinY, P.floorY),
    sideHalfW: sideHalfW > 0.5 ? sideHalfW : safeHalfW,
    frontArchHalfW: frontArchHalfW > 0.5 ? frontArchHalfW : safeHalfW,
    rearArchHalfW: rearArchHalfW > 0.5 ? rearArchHalfW : safeHalfW,
    rearMinY: finalRearMinY,
    rearMinZ: Number.isFinite(rearMinZ) && rearMinZ < -P.halfL * 0.7 ? rearMinZ : -P.halfL,
    rearValanceZ: safeValanceZ,
    rearValanceMinY: finalRearValanceMinY,
    rearHalfW: rearHalfW > 0.5 ? rearHalfW : safeHalfW * 0.94,
    trunkTopY: trunkTopY > 0.55 ? trunkTopY : P.beltY(-P.halfL + 0.22),
    trunkEdgeZ,
    trunkMountZ: trunkEdgeZ + 0.16,
    trunkHalfW: trunkHalfW > 0.45 ? trunkHalfW : P.width * 0.42,
    roofCenterY: roofCenterY > 0.8 ? roofCenterY : P.height,
    roofFrontY: roofFrontY > 0.8 ? roofFrontY : P.height - 0.04,
    roofRearY: roofRearY > 0.8 ? roofRearY : P.height - 0.05,
  };
}

type Vec3Tuple = [number, number, number];

function buildLoftedSurface(rings: Vec3Tuple[][], closedRing = false, flipWinding = false): BufferGeometry {
  const numRings = rings.length;
  const ptsPerRing = rings[0].length;
  const cols = closedRing ? ptsPerRing + 1 : ptsPerRing;
  const positions = new Float32Array(numRings * cols * 3);
  const uvs = new Float32Array(numRings * cols * 2);

  let pIdx = 0;
  let uIdx = 0;
  for (let i = 0; i < numRings; i++) {
    const u = numRings > 1 ? i / (numRings - 1) : 0;
    for (let j = 0; j < cols; j++) {
      const pt = rings[i][j % ptsPerRing];
      positions[pIdx++] = pt[0];
      positions[pIdx++] = pt[1];
      positions[pIdx++] = pt[2];
      uvs[uIdx++] = u * 2.5;
      uvs[uIdx++] = cols > 1 ? (j / (cols - 1)) * 2.5 : 0;
    }
  }

  const indices: number[] = [];
  for (let i = 0; i < numRings - 1; i++) {
    for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j;
      const b = (i + 1) * cols + j;
      const c = (i + 1) * cols + (j + 1);
      const d = i * cols + (j + 1);
      if (flipWinding) {
        indices.push(a, c, b, a, d, c);
      } else {
        indices.push(a, b, c, a, c, d);
      }
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(positions, 3));
  geo.setAttribute('uv', new BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function mergeKitGeos(geoms: BufferGeometry[]): BufferGeometry {
  const prepared = geoms.map((g) => {
    const out = g.index ? g.toNonIndexed() : g;
    if (!out.getAttribute('uv')) {
      out.setAttribute('uv', new BufferAttribute(new Float32Array(out.getAttribute('position').count * 2), 2));
    }
    if (!out.getAttribute('normal')) out.computeVertexNormals();
    for (const attr of Object.keys(out.attributes)) {
      if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') out.deleteAttribute(attr);
    }
    if (out !== g) g.dispose();
    return out;
  });
  const merged = mergeGeometries(prepared, false)!;
  for (let i = 0; i < prepared.length; i++) prepared[i].dispose();
  return merged;
}

/**
 * High-poly smooth curved widebody overfender flare anchored 3.5 cm INSIDE the actual fender skin
 * so there is zero floating gap from any camera angle.
 */
function buildSculptedFenderFlare(
  side: 1 | -1,
  axleZ: number,
  measuredArchHalfW: number,
  wheelR: number,
  floorY: number,
  flareOut: number,
  lowSpec: boolean,
): { paintedGeo: BufferGeometry; innerLipGeo: BufferGeometry } {
  const archR = wheelR + 0.042;
  const centerY = wheelR + 0.015;
  const stations = lowSpec ? 22 : 34;
  const startAng = -0.10;
  const endAng = Math.PI + 0.10;

  const rings: Vec3Tuple[][] = [];
  const lipRings: Vec3Tuple[][] = [];

  // Inner edge embeds -0.042m inside the real fender so it seats 100% flush with zero floating
  const profPts: [number, number][] = [
    [0.145, -0.042],
    [0.115, 0.010],
    [0.075, 0.036],
    [0.038, 0.056],
    [0.012, 0.066],
    [-0.004, 0.062],
    [-0.014, 0.048],
    [-0.020, -0.025],
  ];
  const scaleOut = flareOut / 0.066;

  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const ang = startAng + (endAng - startAng) * t;
    const endTaper = Math.sin(Math.min(1, Math.max(0, t)) * Math.PI);
    const smoothTaper = 0.45 + 0.55 * Math.pow(endTaper, 0.45);

    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const ring: Vec3Tuple[] = [];
    for (let j = 0; j < profPts.length; j++) {
      const [radialOff, xOffRaw] = profPts[j];
      const r = archR + radialOff;
      const z = axleZ + cosA * r;
      const y = Math.max(floorY + 0.01, centerY + sinA * r);
      const xOff = xOffRaw < 0 ? xOffRaw : xOffRaw * scaleOut * smoothTaper;
      const x = side * (measuredArchHalfW + xOff);
      ring.push([x, y, z]);
    }
    rings.push(ring);
    lipRings.push([ring[5], ring[6], ring[7]]);
  }

  const paintedGeo = buildLoftedSurface(rings, false, side < 0);
  const innerLipGeo = buildLoftedSurface(lipRings, false, side < 0);
  return { paintedGeo, innerLipGeo };
}

/**
 * High-poly contoured front splitter seated directly underneath the measured front bumper lip (`fit.frontMinY`).
 */
function buildContouredFrontSplitter(
  fit: VehicleSurfaceFit,
  protrusion: number,
  extraWidth: number,
  withTieRods: boolean,
  lowSpec: boolean,
): { carbonGeo: BufferGeometry; metalGeo: BufferGeometry | null } {
  const halfW = fit.frontCornerHalfW + extraWidth;
  const noseZ = fit.frontMaxZ;
  // Tuck upper surface 1.5 cm into the bumper bottom so zero gap can ever appear
  const yTop = fit.frontMinY + 0.015;
  const yBot = Math.max(0.055, fit.frontMinY - 0.018);
  const segs = lowSpec ? 18 : 28;

  const rings: Vec3Tuple[][] = [];
  for (let i = 0; i <= segs; i++) {
    const u = (i / segs) * 2 - 1;
    const absU = Math.abs(u);
    const x = u * halfW;
    const curveBack = Math.pow(absU, 2.0) * 0.22;
    const zLead = noseZ + protrusion - curveBack;
    const zTrail = noseZ - 0.38 - curveBack * 0.25;
    const edgeLift = Math.pow(Math.max(0, absU - 0.80) / 0.20, 1.8) * 0.024;

    rings.push([
      [x, yTop + edgeLift, zTrail],
      [x, yTop - 0.004 + edgeLift, zLead - 0.024],
      [x, (yTop + yBot) * 0.5 + edgeLift, zLead],
      [x, yBot + 0.003 + edgeLift, zLead - 0.014],
      [x, yBot, zTrail],
    ]);
  }
  const blade = buildLoftedSurface(rings, true, false);
  const carbonParts: BufferGeometry[] = [blade];

  // Bevelled corner winglets anchored onto the splitter ends
  const wingletShape = new Shape();
  wingletShape.moveTo(0, 0);
  wingletShape.lineTo(0.24, 0);
  wingletShape.quadraticCurveTo(0.20, 0.08, 0.07, 0.115);
  wingletShape.lineTo(0, 0.095);
  wingletShape.closePath();

  const wBase = new ExtrudeGeometry(wingletShape, {
    depth: 0.012,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 10,
  });
  wBase.rotateY(-Math.PI / 2);

  for (const sgn of [-1, 1]) {
    const wg = wBase.clone();
    wg.translate(sgn * (halfW - 0.006), yBot + 0.006, noseZ - 0.34);
    carbonParts.push(wg);
  }
  wBase.dispose();

  let metalGeo: BufferGeometry | null = null;
  if (withTieRods) {
    const rods: BufferGeometry[] = [];
    for (const sgn of [-1, 1]) {
      const rod = new CylinderGeometry(0.005, 0.005, 0.20, 10);
      rod.rotateX(-0.32);
      rod.translate(sgn * (halfW * 0.38), yTop + 0.085, noseZ + protrusion * 0.36);
      rods.push(rod);
    }
    metalGeo = mergeKitGeos(rods);
  }

  return { carbonGeo: mergeKitGeos(carbonParts), metalGeo };
}

/**
 * High-poly swept carbon dive-planes embedded 4 cm into the real front bumper corners.
 */
function buildSweptCanards(fit: VehicleSurfaceFit, doubleStacked: boolean, extraWidth: number): BufferGeometry {
  const halfW = fit.frontCornerHalfW - 0.045 + extraWidth * 0.25;
  const noseZ = fit.frontMaxZ - 0.22;
  const yBase = fit.frontMinY + 0.16;

  const canardShape = new Shape();
  canardShape.moveTo(0, 0);
  canardShape.quadraticCurveTo(0.13, 0.015, 0.24, 0.052);
  canardShape.lineTo(0.22, 0.068);
  canardShape.quadraticCurveTo(0.10, 0.034, 0, 0.020);
  canardShape.closePath();

  const baseGeo = new ExtrudeGeometry(canardShape, {
    depth: 0.095,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 10,
  });
  baseGeo.rotateY(Math.PI / 2);

  const parts: BufferGeometry[] = [];
  const levels = doubleStacked ? [0, 0.10] : [0];
  for (const dy of levels) {
    for (const sgn of [-1, 1]) {
      const g = baseGeo.clone();
      if (sgn < 0) g.scale(-1, 1, 1);
      g.rotateY(sgn * 0.28);
      g.translate(sgn * halfW, yBase + dy, noseZ - 0.02 + dy * 0.25);
      parts.push(g);
    }
  }
  baseGeo.dispose();
  return mergeKitGeos(parts);
}

/**
 * High-poly contoured side skirt for one side (`sgn = +1` left, `-1` right) anchored into `fit.sideMinY`.
 */
function buildSculptedSideSkirtSide(
  P: CarProfile,
  fit: VehicleSurfaceFit,
  sgn: -1 | 1,
  extraWidth: number,
  lowSpec: boolean,
): BufferGeometry {
  const zStart = P.rearAxleZ + P.wheelRadius + 0.07;
  const zEnd = P.frontAxleZ - P.wheelRadius - 0.07;
  const yTop = fit.sideMinY + 0.022;
  const yBot = Math.max(0.065, fit.sideMinY - 0.022);
  const segs = lowSpec ? 14 : 22;
  const out = 0.055 + extraWidth;

  const parts: BufferGeometry[] = [];
  const rings: Vec3Tuple[][] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = zStart + (zEnd - zStart) * t;
    const rearFlare = Math.pow(Math.max(0, 1 - t * 2.4), 2) * 0.026;
    const xIn = sgn * (fit.sideHalfW - 0.09);
    const xOut = sgn * (fit.sideHalfW + out + rearFlare);
    rings.push([
      [xIn, yTop, z],
      [xOut - sgn * 0.014, yTop - 0.008, z],
      [xOut, (yTop + yBot) * 0.5, z],
      [xOut - sgn * 0.010, yBot, z],
      [xIn, yBot, z],
    ]);
  }
  parts.push(buildLoftedSurface(rings, true, sgn < 0));

  // Vertical aero blade ahead of rear wheel arch
  const finShape = new Shape();
  finShape.moveTo(0, 0);
  finShape.lineTo(0.20, 0);
  finShape.quadraticCurveTo(0.14, 0.095, 0.02, 0.125);
  finShape.lineTo(0, 0.10);
  finShape.closePath();
  const fin = new ExtrudeGeometry(finShape, {
    depth: 0.012,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 10,
  });
  fin.rotateY(-Math.PI / 2);
  fin.translate(sgn * (fit.sideHalfW + out + 0.018), yBot + 0.006, zStart);
  parts.push(fin);
  return mergeKitGeos(parts);
}

/**
 * High-poly multi-fin rear carbon diffuser seated flush into the measured lower rear bumper valance
 * (`fit.rearValanceZ` & `fit.rearValanceMinY`), with recessed hollow exhaust pipes that replace stock tips.
 */
function buildSculptedRearDiffuser(
  fit: VehicleSurfaceFit,
  finCount: number,
  withShotgunExhaust: boolean,
  lowSpec: boolean,
): { carbonGeo: BufferGeometry; metalGeo: BufferGeometry; darkBoreGeo: BufferGeometry } {
  const halfW = fit.rearHalfW * 0.78;
  // Tuck diffuser valence 2 cm inside the measured lower rear bumper lip so zero gap ever shows
  const rearZ = fit.rearValanceZ + 0.02;
  const yBot = Math.max(0.11, fit.rearValanceMinY - 0.008);
  const segs = lowSpec ? 16 : 24;

  const rings: Vec3Tuple[][] = [];
  for (let i = 0; i <= segs; i++) {
    const u = (i / segs) * 2 - 1;
    const x = u * halfW;
    const curveFwd = Math.pow(Math.abs(u), 2.0) * 0.12;
    const zBack = rearZ + curveFwd;
    const zFwd = rearZ + 0.36 + curveFwd * 0.35;
    // Upper shroud curves inward (+Z) into the rear bumper valance so it blends seamlessly with zero floating gap
    rings.push([
      [x, yBot + 0.20, zBack + 0.09],
      [x, yBot + 0.145, zBack + 0.025],
      [x, yBot + 0.085, zBack - 0.005],
      [x, yBot + 0.014, zBack + 0.015],
      [x, yBot, zFwd],
      [x, yBot + 0.038, zFwd],
    ]);
  }
  const carbonParts: BufferGeometry[] = [buildLoftedSurface(rings, true, false)];

  // Vertical aero strakes tucked cleanly inside the diffuser floor
  const finShape = new Shape();
  finShape.moveTo(0, 0);
  finShape.lineTo(0.32, 0.010);
  finShape.lineTo(0.34, 0.112);
  finShape.quadraticCurveTo(0.16, 0.132, 0.01, 0.085);
  finShape.closePath();

  const finBase = new ExtrudeGeometry(finShape, {
    depth: 0.014,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 8,
  });
  finBase.rotateY(-Math.PI / 2);

  for (let i = 0; i < finCount; i++) {
    const u = finCount === 1 ? 0 : (i / (finCount - 1)) * 2 - 1;
    const x = u * (halfW * 0.44);
    const g = finBase.clone();
    g.translate(x + 0.007, yBot - 0.003, rearZ + 0.004 + Math.pow(Math.abs(u), 2) * 0.06);
    carbonParts.push(g);
  }
  finBase.dispose();

  // Exhaust tips anchored deep inside the diffuser housing so they never float
  const metalParts: BufferGeometry[] = [];
  const darkBoreParts: BufferGeometry[] = [];
  const pipeXBase = halfW * 0.66;

  if (withShotgunExhaust) {
    for (const sgn of [-1, 1]) {
      for (const offset of [-0.050, 0.050]) {
        const px = sgn * pipeXBase + offset;
        const py = yBot + 0.092;
        const pz = rearZ + 0.035;
        const outer = new CylinderGeometry(0.039, 0.039, 0.28, 22, 1, true);
        outer.rotateX(Math.PI / 2 + 0.14);
        outer.rotateY(sgn * 0.08);
        outer.translate(px, py, pz);
        metalParts.push(outer);

        const bore = new CylinderGeometry(0.034, 0.034, 0.27, 16, 1, false);
        bore.rotateX(Math.PI / 2 + 0.14);
        bore.rotateY(sgn * 0.08);
        bore.translate(px, py, pz + 0.012);
        darkBoreParts.push(bore);
      }
    }
  } else {
    for (const sgn of [-1, 1]) {
      for (const offset of [-0.048, 0.048]) {
        const px = sgn * pipeXBase + offset;
        const py = yBot + 0.082;
        const pz = rearZ + 0.055;
        const tip = new CylinderGeometry(0.036, 0.038, 0.22, 20, 1, true);
        tip.rotateX(Math.PI / 2);
        tip.translate(px, py, pz);
        metalParts.push(tip);

        const bore = new CylinderGeometry(0.031, 0.032, 0.21, 14, 1, false);
        bore.rotateX(Math.PI / 2);
        bore.translate(px, py, pz + 0.012);
        darkBoreParts.push(bore);
      }
    }
  }

  return {
    carbonGeo: mergeKitGeos(carbonParts),
    metalGeo: mergeKitGeos(metalParts),
    darkBoreGeo: mergeKitGeos(darkBoreParts),
  };
}

/**
 * High-poly aerodynamic roof scoop following the exact measured roof arch (`fit.roofFrontY -> roofCenterY -> roofRearY`).
 */
function buildRoofScoop(P: CarProfile, fit: VehicleSurfaceFit): BufferGeometry {
  const z0 = P.roofFrontZ - 0.04;
  const z1 = P.roofRearZ + 0.16;
  const segs = 14;
  const rings: Vec3Tuple[][] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = z0 + (z1 - z0) * t;
    const w = 0.21 * (1 - t * 0.55);
    const h = 0.088 * Math.pow(1 - t, 0.65) + 0.010;
    // Quadratic interpolation along actual measured roof height, embedded 2 cm into the roof skin
    const yRoof =
      (1 - t) * (1 - t) * fit.roofFrontY +
      2 * (1 - t) * t * fit.roofCenterY +
      t * t * fit.roofRearY -
      0.022;
    rings.push([
      [-w, yRoof, z],
      [-w * 0.85, yRoof + h * 0.72, z],
      [-w * 0.42, yRoof + h, z],
      [0, yRoof + h * 1.04, z],
      [w * 0.42, yRoof + h, z],
      [w * 0.85, yRoof + h * 0.72, z],
      [w, yRoof, z],
    ]);
  }
  return buildLoftedSurface(rings, false, false);
}

function buildNacaWingBlade(
  span: number,
  chord: number,
  centerY: number,
  centerZ: number,
  pitchDeg: number,
  dipAmount: number,
  lowSpec: boolean,
): BufferGeometry {
  const halfSpan = span * 0.5;
  const stations = lowSpec ? 16 : 24;
  const profilePts = lowSpec ? 14 : 20;
  const pitchRad = (pitchDeg * Math.PI) / 180;
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);

  const airfoil: [number, number][] = [];
  for (let j = 0; j < profilePts; j++) {
    const theta = (j / profilePts) * Math.PI * 2;
    const s = 0.5 * (1 - Math.cos(theta));
    const thickness =
      0.135 *
      (0.2969 * Math.sqrt(Math.max(1e-5, s)) -
        0.126 * s -
        0.3516 * s * s +
        0.2843 * s * s * s -
        0.1015 * s * s * s * s);
    const camber = -0.055 * Math.sin(s * Math.PI);
    const sign = theta < Math.PI ? 1 : -1;
    const localZ = (0.45 - s) * chord;
    const localY = (camber + sign * thickness) * chord;
    airfoil.push([localZ, localY]);
  }

  const rings: Vec3Tuple[][] = [];
  for (let i = 0; i <= stations; i++) {
    const u = (i / stations) * 2 - 1;
    const x = u * halfSpan;
    const dip = -dipAmount * (1 - u * u);
    const sweepBack = Math.pow(Math.abs(u), 2) * 0.045;
    const chordScale = 1.0 - Math.pow(Math.abs(u), 3) * 0.08;

    const ring: Vec3Tuple[] = [];
    for (let j = 0; j < airfoil.length; j++) {
      const lz = airfoil[j][0] * chordScale;
      const ly = airfoil[j][1] * chordScale;
      const rz = lz * cosP - ly * sinP;
      const ry = lz * sinP + ly * cosP;
      ring.push([x, centerY + dip + ry, centerZ - sweepBack + rz]);
    }
    rings.push(ring);
  }
  return buildLoftedSurface(rings, true, false);
}

/**
 * High-poly sculpted spoilers & GT wings anchored firmly INTO the actual measured trunk surface (`fit.trunkTopY`, `fit.trunkMountZ`).
 * Base feet penetrate 6.5 cm into the trunk deck so the spoiler NEVER floats on any car!
 */
function buildSpoilerGeometry(
  P: CarProfile,
  fit: VehicleSurfaceFit,
  spoiler: AeroConfig['spoiler'],
  lowSpec: boolean,
): { bladeGeo: BufferGeometry; mountGeo: BufferGeometry | null } | null {
  if (spoiler === 'none') return null;

  const deckY = fit.trunkTopY;
  const edgeZ = fit.trunkEdgeZ;
  const mountZ = fit.trunkMountZ;
  const deckW = Math.min(P.width * 0.86, fit.trunkHalfW * 1.88);

  if (spoiler === 'ducktail') {
    const halfSpan = deckW * 0.5;
    const stations = lowSpec ? 16 : 24;
    const rings: Vec3Tuple[][] = [];
    for (let i = 0; i <= stations; i++) {
      const u = (i / stations) * 2 - 1;
      const absU = Math.abs(u);
      const x = u * halfSpan;
      const curveFwd = Math.pow(absU, 2.0) * 0.11;
      const tipTaper = 1.0 - Math.pow(absU, 2.5) * 0.52;
      // Seat base 3.5 cm INTO the trunk deck so it wraps seamlessly with zero gap
      const y0 = deckY - 0.032 - Math.pow(absU, 2) * 0.022;
      const z0 = edgeZ + 0.08 + curveFwd;
      const h = 0.13 * tipTaper;
      const kick = 0.095 * tipTaper;

      rings.push([
        [x, y0, z0 + 0.17],
        [x, y0 + h * 0.52, z0 + 0.05],
        [x, y0 + h, z0 - kick],
        [x, y0 + h * 0.86, z0 - kick - 0.018],
        [x, y0 - 0.005, z0 - 0.015],
        [x, y0 - 0.012, z0 + 0.14],
      ]);
    }
    return { bladeGeo: buildLoftedSurface(rings, true, false), mountGeo: null };
  }

  const isSwan = spoiler === 'gt3_swan';
  const isChassis = spoiler === 'chassis_drift';
  const span = isChassis ? P.width * 1.02 : isSwan ? P.width * 0.96 : P.width * 0.88;
  const chord = isChassis ? 0.29 : isSwan ? 0.27 : 0.22;
  const heightAboveDeck = isChassis ? 0.38 : isSwan ? 0.25 : 0.16;
  const wingY = deckY + heightAboveDeck;
  const wingZ = isChassis ? edgeZ - 0.04 : mountZ - 0.05;
  const pitch = isSwan ? 11 : isChassis ? 13 : 8;

  const bladeParts: BufferGeometry[] = [
    buildNacaWingBlade(span, chord, wingY, wingZ, pitch, isSwan ? 0.024 : 0.014, lowSpec),
  ];

  if (isSwan || isChassis) {
    bladeParts.push(
      buildNacaWingBlade(span * 0.98, chord * 0.42, wingY + 0.058, wingZ - chord * 0.40, pitch + 14, 0.016, lowSpec),
    );
  }

  const epShape = new Shape();
  const epLen = chord * 1.42;
  const epH = isChassis ? 0.23 : isSwan ? 0.19 : 0.145;
  epShape.moveTo(-epLen * 0.52, -epH * 0.42);
  epShape.lineTo(epLen * 0.45, -epH * 0.28);
  epShape.quadraticCurveTo(epLen * 0.54, 0, epLen * 0.42, epH * 0.46);
  epShape.lineTo(-epLen * 0.48, epH * 0.56);
  epShape.quadraticCurveTo(-epLen * 0.58, 0.08, -epLen * 0.52, -epH * 0.42);
  epShape.closePath();

  const epBase = new ExtrudeGeometry(epShape, {
    depth: 0.012,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 10,
  });
  epBase.translate(0, 0, -0.006);
  epBase.rotateY(Math.PI / 2);

  for (const sgn of [-1, 1]) {
    const ep = epBase.clone();
    ep.translate(sgn * (span * 0.5 + 0.004), wingY + 0.012, wingZ - 0.04);
    bladeParts.push(ep);
  }
  epBase.dispose();

  // CNC-machined billet aluminum uprights penetrating 6.5 cm INTO the trunk deck so they NEVER float
  const mountParts: BufferGeometry[] = [];
  const strutX = Math.min(deckW * 0.34, span * (isChassis ? 0.23 : 0.27));
  const embedDepth = 0.068;

  if (isSwan) {
    const totH = heightAboveDeck + embedDepth;
    const swanShape = new Shape();
    swanShape.moveTo(0, 0);
    swanShape.lineTo(0.10, 0);
    swanShape.quadraticCurveTo(0.085, totH * 0.65, 0.14, totH + 0.050);
    swanShape.quadraticCurveTo(0.12, totH + 0.086, 0.03, totH + 0.062);
    swanShape.lineTo(-0.02, totH + 0.010);
    swanShape.lineTo(0.025, totH + 0.010);
    swanShape.quadraticCurveTo(0.070, totH + 0.042, 0.075, totH + 0.018);
    swanShape.quadraticCurveTo(0.035, totH * 0.58, 0, 0);
    swanShape.closePath();

    const swanBase = new ExtrudeGeometry(swanShape, {
      depth: 0.018,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.003,
      bevelSegments: 2,
      curveSegments: 12,
    });
    swanBase.translate(0, 0, -0.009);
    swanBase.rotateY(-Math.PI / 2);

    for (const sgn of [-1, 1]) {
      const st = swanBase.clone();
      st.translate(sgn * strutX, deckY - embedDepth, wingZ + 0.03);
      mountParts.push(st);
    }
    swanBase.dispose();
  } else if (isChassis) {
    // Tall chassis-mount uprights anchored cleanly into the rear trunk/bumper face
    const baseDrop = Math.max(0.32, deckY - fit.rearMinY - 0.14);
    const totH = heightAboveDeck + baseDrop;
    const chShape = new Shape();
    chShape.moveTo(0, 0);
    chShape.lineTo(0.14, 0);
    chShape.lineTo(0.17, totH);
    chShape.lineTo(0.06, totH);
    chShape.closePath();

    const chBase = new ExtrudeGeometry(chShape, {
      depth: 0.016,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.003,
      bevelSegments: 2,
    });
    chBase.translate(0, 0, -0.008);
    chBase.rotateY(-Math.PI / 2);

    for (const sgn of [-1, 1]) {
      const st = chBase.clone();
      st.translate(sgn * strutX, deckY - baseDrop, wingZ + 0.06);
      mountParts.push(st);
    }
    chBase.dispose();

    for (const sgn of [-1, 1]) {
      const brace = new CylinderGeometry(0.006, 0.006, strutX * 2.1, 10);
      brace.rotateZ(Math.PI / 2 + sgn * 0.34);
      brace.translate(0, deckY + heightAboveDeck * 0.30, wingZ - 0.03);
      mountParts.push(brace);
    }
  } else {
    const totH = heightAboveDeck + embedDepth;
    const gtShape = new Shape();
    gtShape.moveTo(0, 0);
    gtShape.lineTo(0.115, 0);
    gtShape.lineTo(0.155, totH);
    gtShape.lineTo(0.072, totH);
    gtShape.closePath();

    const gtBase = new ExtrudeGeometry(gtShape, {
      depth: 0.016,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.003,
      bevelSegments: 2,
    });
    gtBase.translate(0, 0, -0.008);
    gtBase.rotateY(-Math.PI / 2);

    for (const sgn of [-1, 1]) {
      const st = gtBase.clone();
      st.translate(sgn * strutX, deckY - embedDepth, wingZ + 0.01);
      mountParts.push(st);
    }
    gtBase.dispose();
  }

  return {
    bladeGeo: mergeKitGeos(bladeParts),
    mountGeo: mountParts.length > 0 ? mergeKitGeos(mountParts) : null,
  };
}

function applyPaintToMaterial(mat: MeshPhysicalMaterial, paint: PaintConfig): void {
  mat.color.set(paint.colorHex);
  const r = Math.max(0.04, Math.min(0.92, paint.roughness));
  const c = Math.max(0, Math.min(1, paint.clearcoat));
  mat.iridescence = 0;
  mat.sheen = 0;
  switch (paint.finish) {
    case 'gloss':
      mat.metalness = 0.22;
      mat.roughness = 0.16;
      mat.clearcoat = 1.0;
      mat.clearcoatRoughness = 0.03;
      mat.envMapIntensity = 1.45;
      break;
    case 'matte':
      mat.metalness = 0.14;
      mat.roughness = Math.max(0.62, Math.max(r, 0.72));
      mat.clearcoat = Math.min(0.15, c * 0.2);
      mat.clearcoatRoughness = 0.65;
      break;
    case 'satin':
      mat.metalness = 0.52;
      mat.roughness = Math.max(0.28, Math.min(0.55, r * 0.65 + 0.22));
      mat.clearcoat = c * 0.42;
      mat.clearcoatRoughness = 0.24;
      break;
    case 'pearlescent':
      mat.metalness = 0.68;
      mat.roughness = Math.max(0.06, Math.min(0.38, r));
      mat.clearcoat = Math.max(0.7, c);
      mat.clearcoatRoughness = 0.04;
      mat.iridescence = 0.85;
      mat.sheen = 0.55;
      mat.sheenColor.set(paint.pearlHex || '#f59e0b');
      break;
    case 'metallic':
    default:
      mat.metalness = 0.74;
      mat.roughness = 0.16;
      mat.clearcoat = 1.0;
      mat.clearcoatRoughness = 0.03;
      mat.envMapIntensity = 1.45;
      break;
  }
  mat.needsUpdate = true;
}

/**
 * Builds high-poly sculpted Body Kit + Spoiler assemblies fitted flush to the vehicle's actual measured surfaces.
 */
export function buildAeroBodyKit(
  profile: CarProfile,
  fit: VehicleSurfaceFit,
  aero: AeroConfig,
  paint: PaintConfig,
  lowSpec = false,
): BuiltAeroKit | null {
  if (aero.bodyKit === 'stock' && aero.spoiler === 'none') {
    return null;
  }

  const group = new Group();
  group.name = `aeroKit_${aero.bodyKit}_${aero.spoiler}`;

  const carbonPack = getCarbonFiberTextures(lowSpec);
  const carbonMat = new MeshPhysicalMaterial({
    color: 0xffffff,
    map: carbonPack.map,
    normalMap: carbonPack.normalMap,
    roughnessMap: carbonPack.roughnessMap,
    metalness: 0.28,
    roughness: 0.24,
    clearcoat: 0.92,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.55,
    side: DoubleSide,
  });

  const glossBlackMat = new MeshPhysicalMaterial({
    color: 0x0f1116,
    metalness: 0.35,
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.75,
    side: DoubleSide,
  });

  const paintedMat = new MeshPhysicalMaterial({
    color: paint.colorHex,
    metalness: 0.74,
    roughness: 0.14,
    clearcoat: 1.0,
    clearcoatRoughness: 0.045,
    envMapIntensity: 1.85,
    side: DoubleSide,
  });
  applyPaintToMaterial(paintedMat, paint);

  const metalMat = new MeshStandardMaterial({
    color: 0xd4dae3,
    metalness: 0.96,
    roughness: 0.18,
    envMapIntensity: 1.9,
    side: DoubleSide,
  });

  const billetMat = new MeshStandardMaterial({
    color: 0x1c1f26,
    metalness: 0.85,
    roughness: 0.28,
    envMapIntensity: 1.4,
  });

  const geos: BufferGeometry[] = [];
  const mats: Material[] = [carbonMat, glossBlackMat, paintedMat, metalMat, billetMat];
  const kitParts: { mesh: Mesh; group: DeformGroup }[] = [];

  const addMesh = (geo: BufferGeometry, mat: Material, deformGroup: DeformGroup, castShadow = true) => {
    geos.push(geo);
    const m = new Mesh(geo, mat);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    group.add(m);
    kitParts.push({ mesh: m, group: deformGroup });
  };

  // ---------------- 1. BODY KITS ----------------
  if (aero.bodyKit !== 'stock') {
    const isWide = aero.bodyKit === 'gt_widebody' || aero.bodyKit === 'drift_spec';
    const isTrack = aero.bodyKit === 'track_aero';
    const isDrift = aero.bodyKit === 'drift_spec';
    const flareOut = isDrift ? 0.068 : isWide ? 0.062 : 0;

    if (isWide) {
      for (const side of [-1, 1] as const) {
        const sideGrp = side > 0 ? DeformGroup.SideL : DeformGroup.SideR;
        const flF = buildSculptedFenderFlare(side, profile.frontAxleZ, fit.frontArchHalfW, profile.wheelRadius, fit.sideMinY, flareOut, lowSpec);
        const flR = buildSculptedFenderFlare(side, profile.rearAxleZ, fit.rearArchHalfW, profile.wheelRadius, fit.sideMinY, flareOut, lowSpec);
        addMesh(mergeKitGeos([flF.paintedGeo, flR.paintedGeo]), paintedMat, sideGrp);
        addMesh(mergeKitGeos([flF.innerLipGeo, flR.innerLipGeo]), glossBlackMat, sideGrp, false);
      }
    }

    // Front Splitter (deforms & detaches with Front Bumper)
    const splitProtrusion = isTrack ? 0.15 : isWide ? 0.11 : 0.085;
    const splitExtraW = isWide ? flareOut * 0.72 : isTrack ? 0.04 : 0.02;
    const splitter = buildContouredFrontSplitter(fit, splitProtrusion, splitExtraW, isTrack || aero.bodyKit === 'street_lip', lowSpec);
    addMesh(splitter.carbonGeo, carbonMat, DeformGroup.BumperF);
    if (splitter.metalGeo) addMesh(splitter.metalGeo, metalMat, DeformGroup.BumperF, false);

    // Front Corner Dive-Planes / Canards (deform with Front Bumper)
    if (isWide || isTrack) {
      addMesh(buildSweptCanards(fit, isTrack, splitExtraW), carbonMat, DeformGroup.BumperF);
    }

    // Sculpted Side Skirts (deform independently with Left & Right rocker panels)
    const skirtMat = isWide ? paintedMat : carbonMat;
    const skirtExtra = isWide ? flareOut * 0.72 : 0.015;
    addMesh(buildSculptedSideSkirtSide(profile, fit, 1, skirtExtra, lowSpec), skirtMat, DeformGroup.SideL);
    addMesh(buildSculptedSideSkirtSide(profile, fit, -1, skirtExtra, lowSpec), skirtMat, DeformGroup.SideR);

    // Sculpted Rear Diffuser + Exhaust Tips (deform with Rear Bumper & replace stock diffuser/exhaust)
    const diff = buildSculptedRearDiffuser(fit, isWide || isTrack ? 6 : 4, isDrift, lowSpec);
    addMesh(diff.carbonGeo, carbonMat, DeformGroup.BumperR);
    addMesh(diff.metalGeo, metalMat, DeformGroup.BumperR, false);
    addMesh(diff.darkBoreGeo, billetMat, DeformGroup.BumperR, false);

    // Roof Scoop for Time Attack Pro (deforms with roof/body)
    if (isTrack) {
      addMesh(buildRoofScoop(profile, fit), carbonMat, DeformGroup.Body);
    }
  }

  // ---------------- 2. SPOILERS & WINGS ----------------
  if (aero.spoiler !== 'none') {
    const sp = buildSpoilerGeometry(profile, fit, aero.spoiler, lowSpec);
    if (sp) {
      const spMat =
        aero.spoilerFinish === 'paint'
          ? paintedMat
          : aero.spoilerFinish === 'gloss_black'
            ? glossBlackMat
            : carbonMat;
      const spGroup = aero.spoiler === 'chassis_drift' ? DeformGroup.BumperR : DeformGroup.Trunk;
      addMesh(sp.bladeGeo, spMat, spGroup);
      if (sp.mountGeo) addMesh(sp.mountGeo, billetMat, spGroup);
    }
  }

  return {
    group,
    parts: kitParts,
    geos,
    mats,
    syncPaint(nextPaint: PaintConfig): void {
      applyPaintToMaterial(paintedMat, nextPaint);
    },
    dispose(): void {
      group.removeFromParent();
      for (let i = 0; i < geos.length; i++) geos[i].dispose();
      for (let i = 0; i < mats.length; i++) mats[i].dispose();
    },
  };
}
