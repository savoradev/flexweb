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
import { getCarbonFiberTextures } from './ProceduralTextures';
import type { AeroConfig, PaintConfig } from '../types/customization';

export interface BuiltAeroKit {
  group: Group;
  geos: BufferGeometry[];
  mats: Material[];
  syncPaint: (paint: PaintConfig) => void;
  dispose: () => void;
}

type Vec3Tuple = [number, number, number];

/**
 * Smooth multi-station lofted surface generator (NURBS-style automotive sheet-metal / carbon surfacing).
 * Produces smooth indexed vertex normals & continuous UVs across every station ring.
 */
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
 * Builds a high-poly smooth curved widebody overfender flare around a single wheel arch.
 * Uses 32 angular stations × 9 smooth cross-section contour points for authentic sculpted curvature.
 */
function buildSculptedFenderFlare(
  side: 1 | -1,
  axleZ: number,
  bodyHalfW: number,
  wheelR: number,
  floorY: number,
  flareOut: number,
  lowSpec: boolean,
): { paintedGeo: BufferGeometry; innerLipGeo: BufferGeometry } {
  const archR = wheelR + 0.055;
  const centerY = wheelR + 0.02;
  const stations = lowSpec ? 22 : 34;
  const startAng = -0.14; // slightly below hub height at rear of arch
  const endAng = Math.PI + 0.14; // slightly below hub height at front of arch

  const rings: Vec3Tuple[][] = [];
  const lipRings: Vec3Tuple[][] = [];

  // Cross-section from body blend -> smooth compound-radius shoulder -> crisp wheel arch lip -> tucked inner flange
  const profPts: [number, number][] = [
    [0.145, -0.008], // blends smoothly into OEM quarter panel / fender
    [0.115, 0.24],
    [0.075, 0.62],
    [0.038, 0.90],
    [0.012, 1.00], // outermost sculpted crown
    [-0.004, 0.96],
    [-0.016, 0.80], // crisp rolled arch lip
    [-0.022, 0.42], // tucked inner lip
  ];

  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const ang = startAng + (endAng - startAng) * t;
    // Smooth taper at front & rear bottoms of the flare so it flows seamlessly into bumper & side skirt
    const endTaper = Math.sin(Math.min(1, Math.max(0, t)) * Math.PI);
    const smoothTaper = Math.pow(endTaper, 0.42);
    const localOut = flareOut * (0.35 + 0.65 * smoothTaper);

    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const ring: Vec3Tuple[] = [];
    for (let j = 0; j < profPts.length; j++) {
      const [radialOff, outFrac] = profPts[j];
      const r = archR + radialOff;
      const z = axleZ + cosA * r;
      const y = Math.max(floorY + 0.015, centerY + sinA * r);
      const x = side * (bodyHalfW + localOut * outFrac);
      ring.push([x, y, z]);
    }
    rings.push(ring);

    // Dark carbon/rubber inner arch trim edge
    const l0 = ring[5];
    const l1 = ring[6];
    const l2 = ring[7];
    lipRings.push([l0, l1, l2]);
  }

  const paintedGeo = buildLoftedSurface(rings, false, side < 0);
  const innerLipGeo = buildLoftedSurface(lipRings, false, side < 0);
  return { paintedGeo, innerLipGeo };
}

/**
 * High-poly contoured front splitter following the exact curved nose planform of the car,
 * with bevelled upturned corner winglets and optional stainless turnbuckle tie-rods.
 */
function buildContouredFrontSplitter(
  P: CarProfile,
  protrusion: number,
  extraWidth: number,
  withTieRods: boolean,
  lowSpec: boolean,
): { carbonGeo: BufferGeometry; metalGeo: BufferGeometry | null } {
  const halfW = P.width * 0.5 + extraWidth;
  const noseZ = P.halfL;
  const y = Math.max(0.085, P.floorY - 0.012);
  const segs = lowSpec ? 18 : 28;

  const rings: Vec3Tuple[][] = [];
  for (let i = 0; i <= segs; i++) {
    const u = (i / segs) * 2 - 1; // -1..+1 across car width
    const absU = Math.abs(u);
    const x = u * halfW;
    // Smooth curved nose contour (more forward in center, swept back at corners)
    const curveBack = Math.pow(absU, 2.2) * 0.14;
    const zLead = noseZ + protrusion - curveBack;
    const zTrail = noseZ - 0.24 - curveBack * 0.4;
    const edgeLift = Math.pow(Math.max(0, absU - 0.78) / 0.22, 1.8) * 0.032;

    // Smooth bevelled blade cross-section (top, rounded leading lip, flat underside)
    rings.push([
      [x, y + 0.022 + edgeLift, zTrail],
      [x, y + 0.020 + edgeLift, zLead - 0.025],
      [x, y + 0.011 + edgeLift, zLead],
      [x, y + 0.002 + edgeLift, zLead - 0.014],
      [x, y, zTrail],
    ]);
  }
  const blade = buildLoftedSurface(rings, true, false);
  const carbonParts: BufferGeometry[] = [blade];

  // Sculpted bevelled endplate winglets on left & right corners
  const wingletShape = new Shape();
  wingletShape.moveTo(0, 0);
  wingletShape.lineTo(0.24, 0);
  wingletShape.quadraticCurveTo(0.21, 0.09, 0.08, 0.13);
  wingletShape.lineTo(0, 0.11);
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
    wg.translate(sgn * (halfW - 0.004), y + 0.01, noseZ - 0.24);
    carbonParts.push(wg);
  }
  wBase.dispose();

  let metalGeo: BufferGeometry | null = null;
  if (withTieRods) {
    const rods: BufferGeometry[] = [];
    for (const sgn of [-1, 1]) {
      const rod = new CylinderGeometry(0.0055, 0.0055, 0.24, 10);
      rod.rotateX(-0.34);
      rod.translate(sgn * (halfW * 0.42), y + 0.11, noseZ + protrusion * 0.48);
      rods.push(rod);
    }
    metalGeo = mergeKitGeos(rods);
  }

  return { carbonGeo: mergeKitGeos(carbonParts), metalGeo };
}

/**
 * High-poly swept curved carbon dive-planes / front bumper canards.
 */
function buildSweptCanards(P: CarProfile, doubleStacked: boolean, extraWidth: number): BufferGeometry {
  const halfW = P.width * 0.5 + extraWidth * 0.55;
  const noseZ = P.halfL - 0.12;
  const yBase = P.floorY + 0.21;

  const canardShape = new Shape();
  canardShape.moveTo(0, 0);
  canardShape.quadraticCurveTo(0.14, 0.015, 0.26, 0.055);
  canardShape.lineTo(0.24, 0.072);
  canardShape.quadraticCurveTo(0.11, 0.036, 0, 0.022);
  canardShape.closePath();

  const baseGeo = new ExtrudeGeometry(canardShape, {
    depth: 0.068,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.003,
    bevelSegments: 2,
    curveSegments: 10,
  });
  baseGeo.rotateY(Math.PI / 2);

  const parts: BufferGeometry[] = [];
  const levels = doubleStacked ? [0, 0.11] : [0];
  for (const dy of levels) {
    for (const sgn of [-1, 1]) {
      const g = baseGeo.clone();
      if (sgn < 0) g.scale(-1, 1, 1);
      g.rotateY(sgn * 0.22);
      g.translate(sgn * (halfW - 0.015), yBase + dy, noseZ - 0.05 + dy * 0.35);
      parts.push(g);
    }
  }
  baseGeo.dispose();
  return mergeKitGeos(parts);
}

/**
 * High-poly contoured side-skirt aero extensions with swept rear vortex fin ahead of the rear wheel arch.
 */
function buildSculptedSideSkirts(
  P: CarProfile,
  extraWidth: number,
  lowSpec: boolean,
): BufferGeometry {
  const halfW = P.width * 0.5;
  const zStart = P.rearAxleZ + P.wheelRadius + 0.09;
  const zEnd = P.frontAxleZ - P.wheelRadius - 0.09;
  const y = Math.max(0.095, P.floorY - 0.005);
  const segs = lowSpec ? 14 : 22;
  const out = 0.075 + extraWidth;

  const parts: BufferGeometry[] = [];
  for (const sgn of [-1, 1]) {
    const rings: Vec3Tuple[][] = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const z = zStart + (zEnd - zStart) * t;
      // Subtle sculpted flare near the rear wheel arch
      const rearFlare = Math.pow(Math.max(0, 1 - t * 2.4), 2) * 0.032;
      const xIn = sgn * (halfW - 0.04);
      const xOut = sgn * (halfW + out + rearFlare);
      rings.push([
        [xIn, y + 0.048, z],
        [xOut - sgn * 0.015, y + 0.036, z],
        [xOut, y + 0.016, z],
        [xOut - sgn * 0.012, y, z],
        [xIn, y, z],
      ]);
    }
    parts.push(buildLoftedSurface(rings, true, sgn < 0));

    // Sculpted vertical aero blade just ahead of rear wheel arch
    const finShape = new Shape();
    finShape.moveTo(0, 0);
    finShape.lineTo(0.22, 0);
    finShape.quadraticCurveTo(0.16, 0.11, 0.02, 0.145);
    finShape.lineTo(0, 0.12);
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
    fin.translate(sgn * (halfW + out + 0.024), y + 0.01, zStart);
    parts.push(fin);
  }
  return mergeKitGeos(parts);
}

/**
 * High-poly multi-fin curved rear carbon diffuser + optional twin angled shotgun exhaust pipes.
 */
function buildSculptedRearDiffuser(
  P: CarProfile,
  finCount: number,
  withShotgunExhaust: boolean,
  lowSpec: boolean,
): { carbonGeo: BufferGeometry; metalGeo: BufferGeometry } {
  const halfW = P.width * 0.44;
  const rearZ = -P.halfL;
  const y = Math.max(0.12, P.floorY + 0.01);
  const segs = lowSpec ? 16 : 24;

  // Curved under-bumper diffuser tunnel valence
  const rings: Vec3Tuple[][] = [];
  for (let i = 0; i <= segs; i++) {
    const u = (i / segs) * 2 - 1;
    const x = u * halfW;
    const curveFwd = Math.pow(Math.abs(u), 2.1) * 0.09;
    const zBack = rearZ - 0.05 + curveFwd;
    const zFwd = rearZ + 0.34 + curveFwd * 0.4;
    rings.push([
      [x, y + 0.14, zBack + 0.02],
      [x, y + 0.09, zBack],
      [x, y + 0.015, zBack + 0.04],
      [x, y, zFwd],
      [x, y + 0.03, zFwd],
    ]);
  }
  const carbonParts: BufferGeometry[] = [buildLoftedSurface(rings, true, false)];

  // Sculpted bevelled vertical diffuser aero fins
  const finShape = new Shape();
  finShape.moveTo(0, 0);
  finShape.lineTo(0.32, 0.015);
  finShape.lineTo(0.34, 0.11);
  finShape.quadraticCurveTo(0.16, 0.14, 0, 0.075);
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
    const x = u * (halfW * 0.72);
    const g = finBase.clone();
    g.translate(x + 0.007, y - 0.005, rearZ - 0.04 + Math.pow(Math.abs(u), 2) * 0.06);
    carbonParts.push(g);
  }
  finBase.dispose();

  // Machined metallic quad / twin-shotgun exhaust tips
  const metalParts: BufferGeometry[] = [];
  if (withShotgunExhaust) {
    for (const sgn of [-1, 1]) {
      for (const offset of [-0.055, 0.055]) {
        const pipe = new CylinderGeometry(0.042, 0.042, 0.26, 20, 1, true);
        pipe.rotateX(Math.PI / 2 + 0.18);
        pipe.rotateY(sgn * 0.14);
        pipe.translate(sgn * (halfW * 0.62) + offset, y + 0.08, rearZ - 0.08);
        metalParts.push(pipe);
      }
    }
  } else {
    for (const sgn of [-1, 1]) {
      for (const offset of [-0.052, 0.052]) {
        const tip = new CylinderGeometry(0.036, 0.038, 0.14, 18, 1, true);
        tip.rotateX(Math.PI / 2);
        tip.translate(sgn * (halfW * 0.66) + offset, y + 0.07, rearZ - 0.03);
        metalParts.push(tip);
      }
    }
  }

  return {
    carbonGeo: mergeKitGeos(carbonParts),
    metalGeo: mergeKitGeos(metalParts),
  };
}

/**
 * High-poly aerodynamic roof scoop for Time Attack Pro kit.
 */
function buildRoofScoop(P: CarProfile): BufferGeometry {
  const roofY = P.height - 0.01;
  const z0 = P.roofFrontZ - 0.06;
  const z1 = P.roofRearZ + 0.14;
  const segs = 12;
  const rings: Vec3Tuple[][] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = z0 + (z1 - z0) * t;
    const w = 0.22 * (1 - t * 0.55);
    const h = 0.095 * Math.pow(1 - t, 0.65) + 0.008;
    const yBase = roofY - 0.01 * t;
    rings.push([
      [-w, yBase, z],
      [-w * 0.85, yBase + h * 0.72, z],
      [-w * 0.42, yBase + h, z],
      [0, yBase + h * 1.04, z],
      [w * 0.42, yBase + h, z],
      [w * 0.85, yBase + h * 0.72, z],
      [w, yBase, z],
    ]);
  }
  return buildLoftedSurface(rings, false, false);
}

/**
 * Generates a smooth cambered inverted NACA-4412 motorsport wing blade lofted across 24 span stations
 * with subtle 3D center-dip curvature and rounded wingtips.
 */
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

  // Inverted NACA 4412 cambered airfoil profile (closed loop around leading -> upper -> trailing -> lower)
  const airfoil: [number, number][] = [];
  for (let j = 0; j < profilePts; j++) {
    const theta = (j / profilePts) * Math.PI * 2;
    const s = 0.5 * (1 - Math.cos(theta)); // 0 at leading edge, 1 at trailing edge
    const thickness = 0.135 * (0.2969 * Math.sqrt(Math.max(1e-5, s)) - 0.126 * s - 0.3516 * s * s + 0.2843 * s * s * s - 0.1015 * s * s * s * s);
    // Inverted camber (curves downward on underside for high downforce)
    const camber = -0.055 * Math.sin(s * Math.PI);
    const sign = theta < Math.PI ? 1 : -1;
    const localZ = (0.45 - s) * chord;
    const localY = (camber + sign * thickness) * chord;
    airfoil.push([localZ, localY]);
  }

  const rings: Vec3Tuple[][] = [];
  for (let i = 0; i <= stations; i++) {
    const u = (i / stations) * 2 - 1; // -1..+1 across span
    const x = u * halfSpan;
    // Motorsport 3D wing sweep & gentle center dip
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
 * Builds high-poly sculpted spoilers & GT wings fitted cleanly to the rear trunk deck.
 */
function buildSpoilerGeometry(
  P: CarProfile,
  spoiler: AeroConfig['spoiler'],
  lowSpec: boolean,
): { bladeGeo: BufferGeometry; mountGeo: BufferGeometry | null } | null {
  if (spoiler === 'none') return null;

  const rearZ = -P.halfL;
  const deckY = P.beltY(rearZ + 0.16);
  const deckW = P.width * 0.84;

  if (spoiler === 'ducktail') {
    const halfSpan = deckW * 0.5;
    const stations = lowSpec ? 16 : 24;
    const rings: Vec3Tuple[][] = [];
    for (let i = 0; i <= stations; i++) {
      const u = (i / stations) * 2 - 1;
      const absU = Math.abs(u);
      const x = u * halfSpan;
      const curveFwd = Math.pow(absU, 2.2) * 0.10;
      const tipTaper = 1.0 - Math.pow(absU, 2.6) * 0.58;
      const y0 = deckY - 0.015 - Math.pow(absU, 2) * 0.025;
      const z0 = rearZ + 0.12 + curveFwd;
      const h = 0.125 * tipTaper;
      const kick = 0.11 * tipTaper;

      rings.push([
        [x, y0, z0 + 0.15],
        [x, y0 + h * 0.48, z0 + 0.04],
        [x, y0 + h, z0 - kick],
        [x, y0 + h * 0.88, z0 - kick - 0.018],
        [x, y0 + 0.01, z0 - 0.02],
        [x, y0 - 0.005, z0 + 0.12],
      ]);
    }
    return { bladeGeo: buildLoftedSurface(rings, true, false), mountGeo: null };
  }

  // Winged spoilers (Street GT, GT3 Swan-Neck, Chassis Drift)
  const isSwan = spoiler === 'gt3_swan';
  const isChassis = spoiler === 'chassis_drift';
  const span = isChassis ? P.width * 1.04 : isSwan ? P.width * 0.98 : P.width * 0.90;
  const chord = isChassis ? 0.30 : isSwan ? 0.28 : 0.22;
  const heightAboveDeck = isChassis ? 0.42 : isSwan ? 0.28 : 0.18;
  const wingY = deckY + heightAboveDeck;
  const wingZ = isChassis ? rearZ - 0.06 : rearZ + 0.08;
  const pitch = isSwan ? 11 : isChassis ? 13 : 8;

  const bladeParts: BufferGeometry[] = [
    buildNacaWingBlade(span, chord, wingY, wingZ, pitch, isSwan ? 0.028 : 0.016, lowSpec),
  ];

  // Upper Gurney / secondary flap for GT3 Swan-Neck & Chassis Drift
  if (isSwan || isChassis) {
    bladeParts.push(
      buildNacaWingBlade(span * 0.98, chord * 0.42, wingY + 0.062, wingZ - chord * 0.42, pitch + 14, 0.018, lowSpec),
    );
  }

  // Sculpted bevelled aero endplates
  const epShape = new Shape();
  const epLen = chord * 1.45;
  const epH = isChassis ? 0.24 : isSwan ? 0.20 : 0.15;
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
    ep.translate(sgn * (span * 0.5 + 0.004), wingY + 0.015, wingZ - 0.04);
    bladeParts.push(ep);
  }
  epBase.dispose();

  // CNC-machined billet aluminum uprights
  const mountParts: BufferGeometry[] = [];
  const strutX = span * (isChassis ? 0.24 : 0.28);

  if (isSwan) {
    // Authentic curved gooseneck swan-neck uprights hooking over the TOP of the wing blade
    const swanShape = new Shape();
    swanShape.moveTo(0, 0);
    swanShape.lineTo(0.085, 0);
    swanShape.quadraticCurveTo(0.075, heightAboveDeck * 0.65, 0.135, heightAboveDeck + 0.055);
    swanShape.quadraticCurveTo(0.115, heightAboveDeck + 0.092, 0.025, heightAboveDeck + 0.068);
    swanShape.lineTo(-0.025, heightAboveDeck + 0.015);
    swanShape.lineTo(0.022, heightAboveDeck + 0.015);
    swanShape.quadraticCurveTo(0.068, heightAboveDeck + 0.048, 0.072, heightAboveDeck + 0.022);
    swanShape.quadraticCurveTo(0.032, heightAboveDeck * 0.58, 0, 0);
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
      st.translate(sgn * strutX, deckY - 0.02, wingZ + 0.02);
      mountParts.push(st);
    }
    swanBase.dispose();
  } else if (isChassis) {
    // Tall dramatic chassis-mount uprights extending down to the rear bumper line
    const baseDeckDrop = 0.34;
    const totH = heightAboveDeck + baseDeckDrop;
    const chShape = new Shape();
    chShape.moveTo(0, 0);
    chShape.lineTo(0.11, 0);
    chShape.lineTo(0.18, totH);
    chShape.lineTo(0.07, totH);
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
      st.translate(sgn * strutX, deckY - baseDeckDrop, wingZ - 0.02);
      mountParts.push(st);
    }
    chBase.dispose();

    // Diagonal cross-brace rods between chassis mounts
    for (const sgn of [-1, 1]) {
      const brace = new CylinderGeometry(0.006, 0.006, strutX * 2.15, 10);
      brace.rotateZ(Math.PI / 2 + sgn * 0.34);
      brace.translate(0, deckY + heightAboveDeck * 0.32, wingZ - 0.10);
      mountParts.push(brace);
    }
  } else {
    // Sleek swept Street GT uprights
    const gtShape = new Shape();
    gtShape.moveTo(0, 0);
    gtShape.lineTo(0.11, 0);
    gtShape.lineTo(0.16, heightAboveDeck);
    gtShape.lineTo(0.075, heightAboveDeck);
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
      st.translate(sgn * strutX, deckY - 0.02, wingZ - 0.02);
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
      mat.roughness = Math.min(0.32, r * 0.72);
      mat.clearcoat = Math.max(0.75, c);
      mat.clearcoatRoughness = 0.03;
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
      mat.roughness = Math.max(0.06, Math.min(0.45, r));
      mat.clearcoat = c;
      mat.clearcoatRoughness = 0.045;
      break;
  }
  mat.needsUpdate = true;
}

/**
 * Builds high-poly sculpted Body Kit + Spoiler assemblies fitted to `profile`.
 */
export function buildAeroBodyKit(
  profile: CarProfile,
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

  const addMesh = (geo: BufferGeometry, mat: Material, castShadow = true) => {
    geos.push(geo);
    const m = new Mesh(geo, mat);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    group.add(m);
  };

  // ---------------- 1. BODY KITS ----------------
  if (aero.bodyKit !== 'stock') {
    const isWide = aero.bodyKit === 'gt_widebody' || aero.bodyKit === 'drift_spec';
    const isTrack = aero.bodyKit === 'track_aero';
    const isDrift = aero.bodyKit === 'drift_spec';
    const flareOut = isDrift ? 0.072 : isWide ? 0.066 : 0;

    if (isWide) {
      const paintedFlares: BufferGeometry[] = [];
      const lipFlares: BufferGeometry[] = [];
      const bodyHalfW = profile.width * 0.49;
      for (const side of [-1, 1] as const) {
        for (const axleZ of [profile.frontAxleZ, profile.rearAxleZ]) {
          const fl = buildSculptedFenderFlare(side, axleZ, bodyHalfW, profile.wheelRadius, profile.floorY, flareOut, lowSpec);
          paintedFlares.push(fl.paintedGeo);
          lipFlares.push(fl.innerLipGeo);
        }
      }
      addMesh(mergeKitGeos(paintedFlares), paintedMat);
      addMesh(mergeKitGeos(lipFlares), glossBlackMat, false);
    }

    // Front Splitter
    const splitProtrusion = isTrack ? 0.17 : isWide ? 0.13 : 0.095;
    const splitExtraW = isWide ? flareOut * 0.85 : isTrack ? 0.05 : 0.025;
    const splitter = buildContouredFrontSplitter(profile, splitProtrusion, splitExtraW, isTrack || aero.bodyKit === 'street_lip', lowSpec);
    addMesh(splitter.carbonGeo, carbonMat);
    if (splitter.metalGeo) addMesh(splitter.metalGeo, metalMat, false);

    // Front Corner Dive-Planes / Canards
    if (isWide || isTrack) {
      addMesh(buildSweptCanards(profile, isTrack, splitExtraW), carbonMat);
    }

    // Sculpted Side Skirts
    addMesh(buildSculptedSideSkirts(profile, isWide ? flareOut * 0.8 : 0.015, lowSpec), isWide ? paintedMat : carbonMat);

    // Sculpted Rear Diffuser + Exhaust Tips
    const diff = buildSculptedRearDiffuser(profile, isWide || isTrack ? 6 : 4, isDrift, lowSpec);
    addMesh(diff.carbonGeo, carbonMat);
    addMesh(diff.metalGeo, metalMat, false);

    // Roof Scoop for Time Attack Pro
    if (isTrack) {
      addMesh(buildRoofScoop(profile), carbonMat);
    }
  }

  // ---------------- 2. SPOILERS & WINGS ----------------
  if (aero.spoiler !== 'none') {
    const sp = buildSpoilerGeometry(profile, aero.spoiler, lowSpec);
    if (sp) {
      const spMat =
        aero.spoilerFinish === 'paint'
          ? paintedMat
          : aero.spoilerFinish === 'gloss_black'
            ? glossBlackMat
            : carbonMat;
      addMesh(sp.bladeGeo, spMat);
      if (sp.mountGeo) addMesh(sp.mountGeo, billetMat);
    }
  }

  return {
    group,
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
