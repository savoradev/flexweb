import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  LatheGeometry,
  Material,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Shape,
  Vector2,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getBrakeDiscTextures } from './ProceduralTextures';
import { getTireTreadTextures } from './TextureFactory';
import type { RimFinish, RimStyleId, TireCompoundId } from '../types/customization';

export interface SharedAftermarketWheelSet {
  geos: BufferGeometry[];
  mats: Material[];
  createWheelVisual: (left: boolean) => Group;
  updateRimMaterial: (colorHex: string, finish: RimFinish) => void;
  dispose: () => void;
}

function mergeWheelParts(geoms: BufferGeometry[]): BufferGeometry {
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

function applyRimFinishProps(mat: MeshPhysicalMaterial, colorHex: string, finish: RimFinish): void {
  mat.color.set(colorHex);
  switch (finish) {
    case 'chrome':
      mat.metalness = 1.0;
      mat.roughness = 0.05;
      mat.clearcoat = 1.0;
      mat.clearcoatRoughness = 0.025;
      mat.envMapIntensity = 2.1;
      break;
    case 'gloss':
      mat.metalness = 0.36;
      mat.roughness = 0.12;
      mat.clearcoat = 1.0;
      mat.clearcoatRoughness = 0.04;
      mat.envMapIntensity = 1.65;
      break;
    case 'matte':
      mat.metalness = 0.30;
      mat.roughness = 0.66;
      mat.clearcoat = 0.0;
      mat.clearcoatRoughness = 0.5;
      mat.envMapIntensity = 0.92;
      break;
    case 'metallic':
    default:
      mat.metalness = 0.90;
      mat.roughness = 0.20;
      mat.clearcoat = 0.58;
      mat.clearcoatRoughness = 0.08;
      mat.envMapIntensity = 1.78;
      break;
  }
  mat.needsUpdate = true;
}

/**
 * High-poly smooth 56-segment LatheGeometry tire with compound-specific sidewall profile
 * (stretched drift shoulder, wide semi-slick tread, tall knobby rally tire).
 */
function buildTireGeometry(
  radius: number,
  width: number,
  compound: TireCompoundId,
  lowSpec: boolean,
): { geo: BufferGeometry; rimR: number } {
  const rimFrac = compound === 'offroad' ? 0.58 : compound === 'sport' ? 0.77 : compound === 'drift' ? 0.75 : 0.73;
  const rimR = radius * rimFrac;
  const hw = (width * (compound === 'sport' ? 1.08 : compound === 'offroad' ? 1.08 : 1.02)) * 0.5;
  const shoulder = compound === 'offroad' ? 0.056 : compound === 'sport' ? 0.024 : 0.034;
  const stretchPull = compound === 'drift' ? 0.89 : 0.96;

  // Smooth sidewall + bead + rounded tread shoulder + circumferential grooves
  const prof: Vector2[] = [
    new Vector2(rimR * 0.96, -hw * 0.92),
    new Vector2(rimR * 1.015, -hw * 0.95),
    new Vector2(rimR + (radius - rimR) * 0.48, -hw * 0.99),
  ];
  const seg = 10;
  for (let i = 0; i <= seg; i++) {
    const a = -Math.PI * 0.5 + (i / seg) * (Math.PI * 0.5);
    const r = radius - shoulder + Math.cos(a) * shoulder;
    const z = (-hw * stretchPull) + shoulder + Math.sin(a) * shoulder;
    prof.push(new Vector2(r, z));
  }
  // Subtle tread crown grooves across the contact patch
  const crownW = hw * stretchPull - shoulder;
  if (crownW > 0.02) {
    prof.push(new Vector2(radius, -crownW * 0.52));
    prof.push(new Vector2(radius - 0.004, -crownW * 0.45));
    prof.push(new Vector2(radius, -crownW * 0.38));
    prof.push(new Vector2(radius, -crownW * 0.06));
    prof.push(new Vector2(radius - 0.004, 0));
    prof.push(new Vector2(radius, crownW * 0.06));
    prof.push(new Vector2(radius, crownW * 0.38));
    prof.push(new Vector2(radius - 0.004, crownW * 0.45));
    prof.push(new Vector2(radius, crownW * 0.52));
  }
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * (Math.PI * 0.5);
    const r = radius - shoulder + Math.cos(a) * shoulder;
    const z = (hw * stretchPull) - shoulder + Math.sin(a) * shoulder;
    prof.push(new Vector2(r, z));
  }
  prof.push(
    new Vector2(rimR + (radius - rimR) * 0.48, hw * 0.99),
    new Vector2(rimR * 1.015, hw * 0.95),
    new Vector2(rimR * 0.96, hw * 0.92),
  );

  const radialSegs = lowSpec ? 36 : 56;
  const lathe = new LatheGeometry(prof, radialSegs);
  lathe.rotateZ(Math.PI / 2);

  if (compound !== 'offroad') {
    return { geo: lathe, rimR };
  }

  // Sculpted bevelled all-terrain shoulder tread blocks for Rally / Off-Road
  const tireParts: BufferGeometry[] = [lathe];
  const lugCount = lowSpec ? 18 : 26;
  const lugShape = new Shape();
  lugShape.moveTo(-0.018, -0.020);
  lugShape.lineTo(0.018, -0.016);
  lugShape.lineTo(0.022, 0.018);
  lugShape.lineTo(-0.014, 0.022);
  lugShape.closePath();

  const lugBase = new ExtrudeGeometry(lugShape, {
    depth: hw * 0.34,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.004,
    bevelSegments: 2,
  });
  lugBase.rotateY(Math.PI / 2);
  lugBase.center();

  for (let i = 0; i < lugCount; i++) {
    const ang = (i / lugCount) * Math.PI * 2;
    for (const sgn of [-1, 1]) {
      const g = lugBase.clone();
      g.translate(sgn * hw * 0.62, radius - 0.004, 0);
      g.rotateX(ang + (sgn > 0 ? 0.09 : 0));
      tireParts.push(g);
    }
  }
  lugBase.dispose();
  return { geo: mergeWheelParts(tireParts), rimR };
}

/**
 * Helper: builds a smooth bevelled 3D extruded spoke oriented along +Y (radial)
 * with thickness along X (wheel axle) and width along Z, with optional concave dish tilt.
 */
function buildSculptedSpoke(
  pointsYZ: [number, number][],
  depthX: number,
  bevel = 0.0045,
): BufferGeometry {
  const sh = new Shape();
  sh.moveTo(pointsYZ[0][0], pointsYZ[0][1]);
  for (let i = 1; i < pointsYZ.length; i++) {
    sh.lineTo(pointsYZ[i][0], pointsYZ[i][1]);
  }
  sh.closePath();

  const geo = new ExtrudeGeometry(sh, {
    depth: depthX,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
    curveSegments: 8,
  });
  // ExtrudeGeometry extrudes in +Z with shape in XY. Map shape(X=radial, Y=tangential) -> wheel(Y=radial, Z=tangential, X=axle)
  geo.translate(0, 0, -depthX * 0.5);
  geo.rotateY(Math.PI / 2); // now shape-X -> -Z, shape-Y -> Y, depth -> X
  geo.rotateX(Math.PI / 2); // now shape-X -> Y (radial), shape-Y -> Z (tangential), depth -> X (axle)
  return geo;
}

/**
 * High-poly CAD-quality rims designed to match the exact 4 studio rim preview images:
 * - multispoke: 5 twin Y-spokes (10 sculpted concave split spokes) + machined center hub
 * - deepdish: Wide mirror-polished stepped chrome barrel + 6 thick concave TE37 spokes
 * - forgedmesh: 10-pair BBS basketweave cross-spoke Y-mesh + polished stepped aluminum lip
 * - monoblock: 5 bold sculpted concave forged blades with raised perimeter ribs & center pockets
 */
function buildRimGeometry(
  rimStyle: Exclude<RimStyleId, 'stock'>,
  rimR: number,
  width: number,
  lowSpec: boolean,
): {
  rimGeo: BufferGeometry;
  lipGeo: BufferGeometry | null;
  capGeo: BufferGeometry;
  lugGeo: BufferGeometry;
} {
  const hw = width * 0.5;
  const radialSegs = lowSpec ? 36 : 56;
  const hasChromeLip = rimStyle === 'deepdish' || rimStyle === 'forgedmesh';

  // 1. Inner & main structural alloy barrel (smooth 56-segment stepped LatheGeometry)
  const barrelSplitX = rimStyle === 'deepdish' ? hw * 0.16 : rimStyle === 'forgedmesh' ? hw * 0.36 : hw * 0.90;
  const barrelProf = [
    new Vector2(rimR * 0.90, -hw * 0.92),
    new Vector2(rimR * 0.985, -hw * 0.92),
    new Vector2(rimR * 1.015, -hw * 0.85),
    new Vector2(rimR * 0.985, -hw * 0.72),
    new Vector2(rimR * 0.935, -hw * 0.20),
    new Vector2(rimR * 0.955, barrelSplitX),
    new Vector2(rimR * 0.915, barrelSplitX),
    new Vector2(rimR * 0.895, -hw * 0.25),
    new Vector2(rimR * 0.90, -hw * 0.92),
  ];
  if (!hasChromeLip) {
    // Finish outer bead flange directly on the painted rim barrel
    barrelProf.splice(
      5,
      3,
      new Vector2(rimR * 0.96, hw * 0.70),
      new Vector2(rimR * 1.018, hw * 0.84),
      new Vector2(rimR * 1.018, hw * 0.91),
      new Vector2(rimR * 0.975, hw * 0.93),
      new Vector2(rimR * 0.935, hw * 0.82),
      new Vector2(rimR * 0.91, hw * 0.62),
      new Vector2(rimR * 0.895, -hw * 0.25),
    );
  }
  const barrel = new LatheGeometry(barrelProf, radialSegs);
  barrel.rotateZ(Math.PI / 2);

  // 2. Stepped polished mirror-chrome outer lip for Deep-Dish & Forged Mesh
  let lipGeo: BufferGeometry | null = null;
  if (hasChromeLip) {
    const lipStartX = barrelSplitX - 0.01;
    const lipProf =
      rimStyle === 'deepdish'
        ? [
            // Deep dramatic stepped chrome dish barrel
            new Vector2(rimR * 0.915, lipStartX),
            new Vector2(rimR * 0.96, lipStartX + 0.015),
            new Vector2(rimR * 0.955, hw * 0.56),
            new Vector2(rimR * 0.995, hw * 0.68),
            new Vector2(rimR * 1.022, hw * 0.84),
            new Vector2(rimR * 1.022, hw * 0.92),
            new Vector2(rimR * 0.985, hw * 0.94),
            new Vector2(rimR * 0.952, hw * 0.86),
            new Vector2(rimR * 0.938, hw * 0.62),
            new Vector2(rimR * 0.915, lipStartX),
          ]
        : [
            // Classic Forged Mesh stepped aluminum outer lip
            new Vector2(rimR * 0.915, lipStartX),
            new Vector2(rimR * 0.955, lipStartX + 0.012),
            new Vector2(rimR * 0.965, hw * 0.60),
            new Vector2(rimR * 0.992, hw * 0.72),
            new Vector2(rimR * 1.018, hw * 0.86),
            new Vector2(rimR * 1.018, hw * 0.92),
            new Vector2(rimR * 0.982, hw * 0.935),
            new Vector2(rimR * 0.950, hw * 0.82),
            new Vector2(rimR * 0.935, hw * 0.60),
            new Vector2(rimR * 0.915, lipStartX),
          ];
    const lipLathe = new LatheGeometry(lipProf, radialSegs);
    lipLathe.rotateZ(Math.PI / 2);

    // Add valve stem detail on outer lip
    const valve = new CylinderGeometry(0.0045, 0.0055, 0.022, 10);
    valve.translate(hw * 0.72, -rimR * 0.91, 0);
    lipGeo = mergeWheelParts([lipLathe, valve]);
  }

  const parts: BufferGeometry[] = [barrel];
  const lugParts: BufferGeometry[] = [];

  // 3. Sculpted concave center hub bowl
  const faceX =
    rimStyle === 'deepdish'
      ? hw * 0.14
      : rimStyle === 'forgedmesh'
        ? hw * 0.36
        : rimStyle === 'monoblock'
          ? hw * 0.44
          : hw * 0.50;

  const hubProf = [
    new Vector2(0.001, faceX - 0.035),
    new Vector2(rimR * 0.31, faceX - 0.035),
    new Vector2(rimR * 0.32, faceX + 0.010),
    new Vector2(rimR * 0.27, faceX + 0.030),
    new Vector2(rimR * 0.15, faceX + 0.022),
    new Vector2(rimR * 0.13, faceX + 0.005),
    new Vector2(0.001, faceX + 0.005),
  ];
  const hubLathe = new LatheGeometry(hubProf, 32);
  hubLathe.rotateZ(Math.PI / 2);
  parts.push(hubLathe);

  // Dark / contrast center cap
  const capLathe = new CylinderGeometry(rimR * 0.132, rimR * 0.138, 0.024, 28);
  capLathe.rotateZ(Math.PI / 2);
  capLathe.translate(faceX + 0.016, 0, 0);
  const capGeo = capLathe;

  // 5 machined chrome lug nuts in recessed sockets
  const lugR = rimR * 0.215;
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + Math.PI / 10;
    const lug = new CylinderGeometry(0.0105, 0.0125, 0.026, 6);
    lug.rotateZ(Math.PI / 2);
    lug.translate(faceX + 0.024, Math.cos(a) * lugR, Math.sin(a) * lugR);
    lugParts.push(lug);
  }

  // 4. Rim-specific sculpted spoke geometry matching each studio image
  if (rimStyle === 'multispoke') {
    // 5 twin sculpted Y-spokes (10 thin crisp split spokes curving outward from hub to barrel)
    const r0 = rimR * 0.24;
    const rMid = rimR * 0.50;
    const r1 = rimR * 0.955;
    const yHalfBase = buildSculptedSpoke(
      [
        [r0, -0.010],
        [rMid, -0.014],
        [r1, -0.058],
        [r1, -0.036],
        [rMid, 0.004],
        [r0, 0.012],
      ],
      0.024,
      0.004,
    );
    // Concave dish tilt toward outer lip
    yHalfBase.rotateZ(0.16);
    yHalfBase.translate(faceX + 0.025, 0, 0);

    const yHalfMirror = buildSculptedSpoke(
      [
        [r0, -0.012],
        [rMid, -0.004],
        [r1, 0.036],
        [r1, 0.058],
        [rMid, 0.014],
        [r0, 0.010],
      ],
      0.024,
      0.004,
    );
    yHalfMirror.rotateZ(0.16);
    yHalfMirror.translate(faceX + 0.025, 0, 0);

    for (let s = 0; s < 5; s++) {
      const a = (s / 5) * Math.PI * 2;
      const g1 = yHalfBase.clone();
      g1.rotateX(a);
      parts.push(g1);
      const g2 = yHalfMirror.clone();
      g2.rotateX(a);
      parts.push(g2);
    }
    yHalfBase.dispose();
    yHalfMirror.dispose();
  } else if (rimStyle === 'deepdish') {
    // 6 thick concave TE37-style sculpted tapered spokes recessed deeply inside the chrome lip
    const r0 = rimR * 0.25;
    const r1 = rimR * 0.945;
    const spokeBase = buildSculptedSpoke(
      [
        [r0, -0.032],
        [r1, -0.024],
        [r1, 0.024],
        [r0, 0.032],
      ],
      0.034,
      0.006,
    );
    // Deep concave sweep forward into the inner barrel step
    spokeBase.rotateZ(0.24);
    spokeBase.translate(faceX + 0.01, 0, 0);

    for (let s = 0; s < 6; s++) {
      const a = (s / 6) * Math.PI * 2;
      const g = spokeBase.clone();
      g.rotateX(a);
      parts.push(g);
    }
    spokeBase.dispose();
  } else if (rimStyle === 'forgedmesh') {
    // Classic BBS-style 10-pair cross-spoke Y-mesh basketweave (20 sculpted intersecting spokes + inner ring)
    const r0 = rimR * 0.25;
    const rFork = rimR * 0.46;
    const r1 = rimR * 0.945;

    const branchA = buildSculptedSpoke(
      [
        [r0, -0.008],
        [rFork, -0.010],
        [r1, -0.068],
        [r1, -0.052],
        [rFork, 0.006],
        [r0, 0.008],
      ],
      0.018,
      0.003,
    );
    branchA.rotateZ(0.08);
    branchA.translate(faceX + 0.005, 0, 0);

    const branchB = buildSculptedSpoke(
      [
        [r0, -0.008],
        [rFork, -0.006],
        [r1, 0.052],
        [r1, 0.068],
        [rFork, 0.010],
        [r0, 0.008],
      ],
      0.018,
      0.003,
    );
    branchB.rotateZ(0.08);
    branchB.translate(faceX + 0.005, 0, 0);

    // Outer criss-cross tie web between adjacent Y-branches
    const crossA = buildSculptedSpoke(
      [
        [rFork * 1.18, -0.014],
        [r1, 0.032],
        [r1, 0.044],
        [rFork * 1.18, -0.002],
      ],
      0.015,
      0.0025,
    );
    crossA.rotateZ(0.08);
    crossA.translate(faceX + 0.002, 0, 0);

    const meshPairs = lowSpec ? 8 : 10;
    for (let s = 0; s < meshPairs; s++) {
      const a = (s / meshPairs) * Math.PI * 2;
      const g1 = branchA.clone(); g1.rotateX(a); parts.push(g1);
      const g2 = branchB.clone(); g2.rotateX(a); parts.push(g2);
      const g3 = crossA.clone(); g3.rotateX(a); parts.push(g3);
    }
    branchA.dispose();
    branchB.dispose();
    crossA.dispose();

    // Inner step-lip assembly rivets (classic 3-piece forged wheel detail)
    const rivetCount = lowSpec ? 20 : 30;
    for (let i = 0; i < rivetCount; i++) {
      const a = (i / rivetCount) * Math.PI * 2;
      const rv = new CylinderGeometry(0.004, 0.004, 0.010, 6);
      rv.rotateZ(Math.PI / 2);
      rv.translate(faceX + 0.038, Math.cos(a) * rimR * 0.905, Math.sin(a) * rimR * 0.905);
      lugParts.push(rv);
    }
  } else {
    // Track Mono-Block: 5 sculpted concave H-profile forged blades with raised outer ribs
    const r0 = rimR * 0.25;
    const r1 = rimR * 0.955;

    // Central recessed web
    const webBase = buildSculptedSpoke(
      [
        [r0, -0.025],
        [r1, -0.029],
        [r1, 0.029],
        [r0, 0.025],
      ],
      0.016,
      0.003,
    );
    webBase.rotateZ(0.20);
    webBase.translate(faceX + 0.015, 0, 0);

    // Raised left & right machined perimeter ribs (creates authentic forged monoblock pocket look)
    const ribL = buildSculptedSpoke(
      [
        [r0, -0.030],
        [r1, -0.035],
        [r1, -0.020],
        [r0, -0.017],
      ],
      0.028,
      0.004,
    );
    ribL.rotateZ(0.20);
    ribL.translate(faceX + 0.022, 0, 0);

    const ribR = buildSculptedSpoke(
      [
        [r0, 0.017],
        [r1, 0.020],
        [r1, 0.035],
        [r0, 0.030],
      ],
      0.028,
      0.004,
    );
    ribR.rotateZ(0.20);
    ribR.translate(faceX + 0.022, 0, 0);

    for (let s = 0; s < 5; s++) {
      const a = (s / 5) * Math.PI * 2;
      const gw = webBase.clone(); gw.rotateX(a); parts.push(gw);
      const gl = ribL.clone(); gl.rotateX(a); parts.push(gl);
      const gr = ribR.clone(); gr.rotateX(a); parts.push(gr);
    }
    webBase.dispose();
    ribL.dispose();
    ribR.dispose();
  }

  return {
    rimGeo: mergeWheelParts(parts),
    lipGeo,
    capGeo,
    lugGeo: mergeWheelParts(lugParts),
  };
}

/**
 * Builds high-poly shared GPU geometries & materials for the selected aftermarket rim + tire
 * compound so all 4 wheel stations share minimal VRAM while looking crisp and studio-grade.
 */
export function buildSharedAftermarketWheelSet(
  rimStyle: Exclude<RimStyleId, 'stock'>,
  rimColorHex: string,
  rimFinish: RimFinish,
  tireCompound: TireCompoundId,
  radius: number,
  width: number,
  lowSpec = false,
): SharedAftermarketWheelSet {
  const { geo: tireGeo, rimR } = buildTireGeometry(radius, width, tireCompound, lowSpec);
  const { rimGeo, lipGeo, capGeo, lugGeo } = buildRimGeometry(rimStyle, rimR, width, lowSpec);

  const discGeo = new CylinderGeometry(rimR * 0.80, rimR * 0.80, 0.026, 36);
  discGeo.rotateZ(Math.PI / 2);
  discGeo.translate(-width * 0.06, 0, 0);

  // Sculpted 6-piston brake caliper behind the spokes
  const calShape = new Shape();
  calShape.absarc(0, 0, rimR * 0.83, -0.45, 0.45, false);
  calShape.absarc(0, 0, rimR * 0.54, 0.45, -0.45, true);
  calShape.closePath();
  const caliperGeo = new ExtrudeGeometry(calShape, {
    depth: 0.068,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
    curveSegments: 14,
  });
  caliperGeo.translate(0, 0, -0.034);
  caliperGeo.rotateY(Math.PI / 2);
  caliperGeo.translate(-width * 0.05, 0, 0);

  const discPack = getBrakeDiscTextures(lowSpec);
  const treadPack = getTireTreadTextures(lowSpec);
  const tireMat = new MeshStandardMaterial({
    color: tireCompound === 'sport' ? 0x16181c : 0x111215,
    normalMap: treadPack.normalMap,
    normalScale: new Vector2(0.85, 0.85),
    roughnessMap: treadPack.roughnessMap,
    metalness: 0.03,
    roughness: tireCompound === 'offroad' ? 0.96 : tireCompound === 'sport' ? 0.80 : 0.88,
  });
  const rimMat = new MeshPhysicalMaterial({
    color: rimColorHex,
    metalness: 0.90,
    roughness: 0.20,
    clearcoat: 0.58,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.78,
  });
  applyRimFinishProps(rimMat, rimColorHex, rimFinish);

  const lipMat = lipGeo
    ? new MeshPhysicalMaterial({
        color: 0xf1f5f9,
        metalness: 1.0,
        roughness: 0.04,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02,
        envMapIntensity: 2.2,
      })
    : null;

  const capMat = new MeshStandardMaterial({
    color: 0x14161a,
    metalness: 0.55,
    roughness: 0.32,
  });

  const lugMat = new MeshStandardMaterial({
    color: 0xe2e8f0,
    metalness: 0.98,
    roughness: 0.14,
    envMapIntensity: 1.9,
  });

  const discMat = new MeshStandardMaterial({
    color: 0xffffff,
    map: discPack.map,
    normalMap: discPack.normalMap,
    roughnessMap: discPack.roughnessMap,
    metalness: 0.88,
    roughness: 0.34,
  });

  const caliperMat = new MeshPhysicalMaterial({
    color: 0xdc2626,
    metalness: 0.45,
    roughness: 0.24,
    clearcoat: 0.9,
    clearcoatRoughness: 0.08,
  });

  const geos: BufferGeometry[] = [tireGeo, rimGeo, capGeo, lugGeo, discGeo, caliperGeo];
  const mats: Material[] = [tireMat, rimMat, capMat, lugMat, discMat, caliperMat];
  if (lipGeo) geos.push(lipGeo);
  if (lipMat) mats.push(lipMat);

  return {
    geos,
    mats,
    createWheelVisual(left: boolean): Group {
      const g = new Group();
      g.name = `aftermarketWheel_${rimStyle}`;
      const tireMesh = new Mesh(tireGeo, tireMat);
      tireMesh.castShadow = true;
      tireMesh.receiveShadow = true;
      g.add(tireMesh);

      const rimMesh = new Mesh(rimGeo, rimMat);
      rimMesh.castShadow = true;
      rimMesh.receiveShadow = true;
      g.add(rimMesh);

      if (lipGeo && lipMat) {
        const lipMesh = new Mesh(lipGeo, lipMat);
        lipMesh.castShadow = true;
        g.add(lipMesh);
      }

      const capMesh = new Mesh(capGeo, capMat);
      g.add(capMesh);

      const lugMesh = new Mesh(lugGeo, lugMat);
      g.add(lugMesh);

      const discMesh = new Mesh(discGeo, discMat);
      g.add(discMesh);

      const calMesh = new Mesh(caliperGeo, caliperMat);
      g.add(calMesh);

      // Geometry is authored with outer face toward +X (left wheel); mirror on right wheels
      if (!left) {
        g.scale.x = -1;
      }
      return g;
    },
    updateRimMaterial(colorHex: string, finish: RimFinish): void {
      applyRimFinishProps(rimMat, colorHex, finish);
    },
    dispose(): void {
      for (let i = 0; i < geos.length; i++) geos[i].dispose();
      for (let i = 0; i < mats.length; i++) mats[i].dispose();
    },
  };
}
