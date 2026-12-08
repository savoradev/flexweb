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
  capMatchesRim: boolean;
  lugGeo: BufferGeometry;
  darkLugs: boolean;
} {
  const hw = width * 0.5;
  const radialSegs = lowSpec ? 40 : 64;
  const hasChromeLip = rimStyle === 'deepdish' || rimStyle === 'forgedmesh';
  const capMatchesRim = rimStyle === 'deepdish' || rimStyle === 'monoblock';
  const darkLugs = rimStyle === 'monoblock';

  // 1. Inner & main structural alloy barrel (smooth LatheGeometry)
  const barrelSplitX = rimStyle === 'deepdish' ? hw * 0.08 : rimStyle === 'forgedmesh' ? hw * 0.28 : hw * 0.90;
  const barrelProf = [
    new Vector2(rimR * 0.90, -hw * 0.92),
    new Vector2(rimR * 0.985, -hw * 0.92),
    new Vector2(rimR * 1.015, -hw * 0.85),
    new Vector2(rimR * 0.985, -hw * 0.72),
    new Vector2(rimR * 0.932, -hw * 0.20),
    new Vector2(rimR * 0.955, barrelSplitX),
    new Vector2(rimR * 0.912, barrelSplitX),
    new Vector2(rimR * 0.892, -hw * 0.25),
    new Vector2(rimR * 0.90, -hw * 0.92),
  ];
  if (!hasChromeLip) {
    barrelProf.splice(
      5,
      3,
      new Vector2(rimR * 0.96, hw * 0.68),
      new Vector2(rimR * 1.018, hw * 0.84),
      new Vector2(rimR * 1.018, hw * 0.92),
      new Vector2(rimR * 0.975, hw * 0.94),
      new Vector2(rimR * 0.935, hw * 0.84),
      new Vector2(rimR * 0.908, hw * 0.62),
      new Vector2(rimR * 0.892, -hw * 0.25),
    );
  }
  const barrel = new LatheGeometry(barrelProf, radialSegs);
  barrel.rotateZ(Math.PI / 2);

  // 2. Stepped polished mirror-chrome outer lip for Deep-Dish & Forged Mesh
  let lipGeo: BufferGeometry | null = null;
  const lugParts: BufferGeometry[] = [];
  if (hasChromeLip) {
    const lipStartX = barrelSplitX - 0.012;
    const lipProf =
      rimStyle === 'deepdish'
        ? [
            // Deep stepped mirror-chrome dish matching rim_deepdish photo
            new Vector2(rimR * 0.908, lipStartX),
            new Vector2(rimR * 0.955, lipStartX + 0.014),
            new Vector2(rimR * 0.952, hw * 0.42),
            new Vector2(rimR * 0.982, hw * 0.54),
            new Vector2(rimR * 0.982, hw * 0.74),
            new Vector2(rimR * 1.022, hw * 0.86),
            new Vector2(rimR * 1.022, hw * 0.93),
            new Vector2(rimR * 0.985, hw * 0.948),
            new Vector2(rimR * 0.952, hw * 0.86),
            new Vector2(rimR * 0.945, hw * 0.56),
            new Vector2(rimR * 0.926, hw * 0.42),
            new Vector2(rimR * 0.908, lipStartX),
          ]
        : [
            // Classic stepped polished chrome lip matching rim_forgedmesh photo
            new Vector2(rimR * 0.908, lipStartX),
            new Vector2(rimR * 0.952, lipStartX + 0.012),
            new Vector2(rimR * 0.958, hw * 0.52),
            new Vector2(rimR * 0.986, hw * 0.66),
            new Vector2(rimR * 1.018, hw * 0.86),
            new Vector2(rimR * 1.018, hw * 0.925),
            new Vector2(rimR * 0.982, hw * 0.94),
            new Vector2(rimR * 0.948, hw * 0.82),
            new Vector2(rimR * 0.932, hw * 0.56),
            new Vector2(rimR * 0.908, lipStartX),
          ];
    const lipLathe = new LatheGeometry(lipProf, radialSegs);
    lipLathe.rotateZ(Math.PI / 2);

    // Chrome valve stem on outer lip
    const valve = new CylinderGeometry(0.0042, 0.0052, 0.024, 10);
    valve.translate(hw * 0.74, -rimR * 0.905, 0);
    lipGeo = mergeWheelParts([lipLathe, valve]);
  } else {
    // Valve stem on monoblock / multispoke barrel
    const valve = new CylinderGeometry(0.004, 0.005, 0.020, 8);
    valve.translate(hw * 0.76, -rimR * 0.905, 0);
    lugParts.push(valve);
  }

  const parts: BufferGeometry[] = [barrel];

  // 3. Sculpted concave center hub bowl
  const faceX =
    rimStyle === 'deepdish'
      ? hw * 0.05
      : rimStyle === 'forgedmesh'
        ? hw * 0.28
        : rimStyle === 'monoblock'
          ? hw * 0.40
          : hw * 0.48;

  const hubProf = [
    new Vector2(0.001, faceX - 0.036),
    new Vector2(rimR * 0.30, faceX - 0.036),
    new Vector2(rimR * 0.315, faceX + 0.008),
    new Vector2(rimR * 0.275, faceX + 0.028),
    new Vector2(rimR * 0.165, faceX + 0.024),
    new Vector2(rimR * 0.145, faceX + 0.008),
    new Vector2(0.001, faceX + 0.008),
  ];
  const hubLathe = new LatheGeometry(hubProf, 36);
  hubLathe.rotateZ(Math.PI / 2);
  parts.push(hubLathe);

  // Sculpted center cap with machined bevel ring
  const capProf = [
    new Vector2(0.001, faceX + 0.006),
    new Vector2(rimR * 0.140, faceX + 0.006),
    new Vector2(rimR * 0.140, faceX + 0.026),
    new Vector2(rimR * 0.126, faceX + 0.031),
    new Vector2(rimR * 0.112, faceX + 0.027),
    new Vector2(rimR * 0.095, faceX + 0.030),
    new Vector2(0.001, faceX + 0.030),
  ];
  const capGeo = new LatheGeometry(capProf, 32);
  capGeo.rotateZ(Math.PI / 2);

  // 5 hex lug nuts in recessed sockets (matching all 4 photos)
  const lugR = rimR * 0.222;
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + Math.PI / 10;
    const lug = new CylinderGeometry(0.0095, 0.0118, 0.024, 6);
    lug.rotateZ(Math.PI / 2);
    lug.translate(faceX + 0.024, Math.cos(a) * lugR, Math.sin(a) * lugR);
    lugParts.push(lug);
  }

  // 4. Rim-specific sculpted CAD spoke geometry matching each studio photo exactly
  if (rimStyle === 'multispoke') {
    // 5 twin kinked split-Y spokes (10 crisp slim motorsport spokes matching rim_multispoke photo)
    const r0 = rimR * 0.24;
    const rKink = rimR * 0.48;
    const r1 = rimR * 0.948;
    const yHalfL = buildSculptedSpoke(
      [
        [r0, -0.013],
        [rKink, -0.017],
        [r1, -0.072],
        [r1, -0.056],
        [rKink, -0.003],
        [r0, 0.006],
      ],
      0.022,
      0.0035,
    );
    yHalfL.rotateZ(0.18);
    yHalfL.translate(faceX + 0.028, 0, 0);

    const yHalfR = buildSculptedSpoke(
      [
        [r0, -0.006],
        [rKink, 0.003],
        [r1, 0.056],
        [r1, 0.072],
        [rKink, 0.017],
        [r0, 0.013],
      ],
      0.022,
      0.0035,
    );
    yHalfR.rotateZ(0.18);
    yHalfR.translate(faceX + 0.028, 0, 0);

    for (let s = 0; s < 5; s++) {
      const a = (s / 5) * Math.PI * 2;
      const g1 = yHalfL.clone(); g1.rotateX(a); parts.push(g1);
      const g2 = yHalfR.clone(); g2.rotateX(a); parts.push(g2);
    }
    yHalfL.dispose();
    yHalfR.dispose();
  } else if (rimStyle === 'deepdish') {
    // 6 wide sculpted concave TE37-style spokes recessed inside deep chrome lip (matching rim_deepdish photo)
    const r0 = rimR * 0.24;
    const rMid = rimR * 0.56;
    const r1 = rimR * 0.935;
    const spokeBase = buildSculptedSpoke(
      [
        [r0, -0.036],
        [rMid, -0.030],
        [r1, -0.028],
        [r1, 0.028],
        [rMid, 0.030],
        [r0, 0.036],
      ],
      0.036,
      0.0065,
    );
    spokeBase.rotateZ(0.26);
    spokeBase.translate(faceX + 0.016, 0, 0);

    for (let s = 0; s < 6; s++) {
      const a = (s / 6) * Math.PI * 2;
      const g = spokeBase.clone();
      g.rotateX(a);
      parts.push(g);
    }
    spokeBase.dispose();
  } else if (rimStyle === 'forgedmesh') {
    // Authentic BBS gold cross-spoke diamond mesh (10 inner Y-pairs + outer criss-cross lattice matching rim_forgedmesh photo)
    const r0 = rimR * 0.245;
    const rFork = rimR * 0.45;
    const rMid = rimR * 0.68;
    const r1 = rimR * 0.93;

    const branchA = buildSculptedSpoke(
      [
        [r0, -0.007],
        [rFork, -0.009],
        [r1, -0.074],
        [r1, -0.060],
        [rFork, 0.005],
        [r0, 0.007],
      ],
      0.016,
      0.0025,
    );
    branchA.rotateZ(0.06);
    branchA.translate(faceX + 0.006, 0, 0);

    const branchB = buildSculptedSpoke(
      [
        [r0, -0.007],
        [rFork, -0.005],
        [r1, 0.060],
        [r1, 0.074],
        [rFork, 0.009],
        [r0, 0.007],
      ],
      0.016,
      0.0025,
    );
    branchB.rotateZ(0.06);
    branchB.translate(faceX + 0.006, 0, 0);

    // Secondary diamond cross-ties creating true BBS woven-mesh triangles/diamonds
    const crossL = buildSculptedSpoke(
      [
        [rFork, -0.004],
        [rMid, -0.042],
        [r1, 0.014],
        [r1, 0.026],
        [rMid, -0.028],
        [rFork, 0.008],
      ],
      0.014,
      0.002,
    );
    crossL.rotateZ(0.06);
    crossL.translate(faceX + 0.004, 0, 0);

    const crossR = buildSculptedSpoke(
      [
        [rFork, -0.008],
        [rMid, 0.028],
        [r1, -0.026],
        [r1, -0.014],
        [rMid, 0.042],
        [rFork, 0.004],
      ],
      0.014,
      0.002,
    );
    crossR.rotateZ(0.06);
    crossR.translate(faceX + 0.004, 0, 0);

    const meshPairs = lowSpec ? 8 : 10;
    for (let s = 0; s < meshPairs; s++) {
      const a = (s / meshPairs) * Math.PI * 2;
      const g1 = branchA.clone(); g1.rotateX(a); parts.push(g1);
      const g2 = branchB.clone(); g2.rotateX(a); parts.push(g2);
      const g3 = crossL.clone(); g3.rotateX(a); parts.push(g3);
      const g4 = crossR.clone(); g4.rotateX(a); parts.push(g4);
    }
    branchA.dispose();
    branchB.dispose();
    crossL.dispose();
    crossR.dispose();

    // Inner step-lip perimeter seat ring
    const seatRing = new LatheGeometry(
      [
        new Vector2(rimR * 0.895, faceX - 0.004),
        new Vector2(rimR * 0.935, faceX - 0.004),
        new Vector2(rimR * 0.935, faceX + 0.024),
        new Vector2(rimR * 0.895, faceX + 0.024),
      ],
      radialSegs,
    );
    seatRing.rotateZ(Math.PI / 2);
    parts.push(seatRing);
  } else {
    // Track Mono-Block: 5 bold concave forged spokes with milled center weight-reduction pockets (matching rim_monoblock photo)
    const r0 = rimR * 0.245;
    const r1 = rimR * 0.95;

    // Recessed pocket floor web
    const webBase = buildSculptedSpoke(
      [
        [r0, -0.024],
        [r1, -0.028],
        [r1, 0.028],
        [r0, 0.024],
      ],
      0.013,
      0.0025,
    );
    webBase.rotateZ(0.21);
    webBase.translate(faceX + 0.014, 0, 0);

    // Raised machined left & right frame rails around the milled pocket
    const ribL = buildSculptedSpoke(
      [
        [r0, -0.032],
        [r1, -0.037],
        [r1, -0.021],
        [r0, -0.018],
      ],
      0.027,
      0.0045,
    );
    ribL.rotateZ(0.21);
    ribL.translate(faceX + 0.023, 0, 0);

    const ribR = buildSculptedSpoke(
      [
        [r0, 0.018],
        [r1, 0.021],
        [r1, 0.037],
        [r0, 0.032],
      ],
      0.027,
      0.0045,
    );
    ribR.rotateZ(0.21);
    ribR.translate(faceX + 0.023, 0, 0);

    // Outer & inner pocket end bridges (closes the milled rectangular slot cleanly like the photo)
    const bridgeOut = buildSculptedSpoke(
      [
        [r1 - 0.026, -0.036],
        [r1, -0.037],
        [r1, 0.037],
        [r1 - 0.026, 0.036],
      ],
      0.027,
      0.004,
    );
    bridgeOut.rotateZ(0.21);
    bridgeOut.translate(faceX + 0.023, 0, 0);

    const bridgeIn = buildSculptedSpoke(
      [
        [r0, -0.032],
        [r0 + 0.028, -0.033],
        [r0 + 0.028, 0.033],
        [r0, 0.032],
      ],
      0.027,
      0.004,
    );
    bridgeIn.rotateZ(0.21);
    bridgeIn.translate(faceX + 0.023, 0, 0);

    for (let s = 0; s < 5; s++) {
      const a = (s / 5) * Math.PI * 2;
      const gw = webBase.clone(); gw.rotateX(a); parts.push(gw);
      const gl = ribL.clone(); gl.rotateX(a); parts.push(gl);
      const gr = ribR.clone(); gr.rotateX(a); parts.push(gr);
      const go = bridgeOut.clone(); go.rotateX(a); parts.push(go);
      const gi = bridgeIn.clone(); gi.rotateX(a); parts.push(gi);
    }
    webBase.dispose();
    ribL.dispose();
    ribR.dispose();
    bridgeOut.dispose();
    bridgeIn.dispose();
  }

  return {
    rimGeo: mergeWheelParts(parts),
    lipGeo,
    capGeo,
    capMatchesRim,
    lugGeo: mergeWheelParts(lugParts),
    darkLugs,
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
  const { rimGeo, lipGeo, capGeo, capMatchesRim, lugGeo, darkLugs } = buildRimGeometry(rimStyle, rimR, width, lowSpec);

  const discGeo = new CylinderGeometry(rimR * 0.78, rimR * 0.78, 0.024, 36);
  discGeo.rotateZ(Math.PI / 2);
  discGeo.translate(-width * 0.08, 0, 0);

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
    color: rimStyle === 'forgedmesh' ? 0x0d0f13 : 0x181b20,
    metalness: rimStyle === 'forgedmesh' ? 0.45 : 0.28,
    roughness: rimStyle === 'forgedmesh' ? 0.16 : 0.48,
  });

  const lugMat = new MeshStandardMaterial({
    color: darkLugs ? 0x262a31 : 0xe2e8f0,
    metalness: darkLugs ? 0.82 : 0.98,
    roughness: darkLugs ? 0.28 : 0.14,
    envMapIntensity: darkLugs ? 1.2 : 1.9,
  });

  const discMat = new MeshStandardMaterial({
    color: 0xffffff,
    map: discPack.map,
    normalMap: discPack.normalMap,
    roughnessMap: discPack.roughnessMap,
    metalness: 0.88,
    roughness: 0.34,
  });

  const geos: BufferGeometry[] = [tireGeo, rimGeo, capGeo, lugGeo, discGeo];
  const mats: Material[] = [tireMat, rimMat, capMat, lugMat, discMat];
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

      // Deep-Dish & Monoblock use a body-matched center cap (matching photos); Forged Mesh & Multi-Spoke use black caps
      const capMesh = new Mesh(capGeo, capMatchesRim ? rimMat : capMat);
      g.add(capMesh);

      const lugMesh = new Mesh(lugGeo, lugMat);
      g.add(lugMesh);

      const discMesh = new Mesh(discGeo, discMat);
      g.add(discMesh);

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
