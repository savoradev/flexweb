import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  Group,
  LatheGeometry,
  Material,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  TorusGeometry,
  Vector2,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getBrakeDiscTextures } from './ProceduralTextures';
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
      mat.roughness = 0.06;
      mat.clearcoat = 1.0;
      mat.clearcoatRoughness = 0.03;
      mat.envMapIntensity = 2.0;
      break;
    case 'gloss':
      mat.metalness = 0.35;
      mat.roughness = 0.14;
      mat.clearcoat = 1.0;
      mat.clearcoatRoughness = 0.05;
      mat.envMapIntensity = 1.6;
      break;
    case 'matte':
      mat.metalness = 0.30;
      mat.roughness = 0.68;
      mat.clearcoat = 0.0;
      mat.clearcoatRoughness = 0.5;
      mat.envMapIntensity = 0.9;
      break;
    case 'metallic':
    default:
      mat.metalness = 0.88;
      mat.roughness = 0.22;
      mat.clearcoat = 0.55;
      mat.clearcoatRoughness = 0.09;
      mat.envMapIntensity = 1.7;
      break;
  }
  mat.needsUpdate = true;
}

function buildTireGeometry(radius: number, width: number, compound: TireCompoundId): { geo: BufferGeometry; rimR: number } {
  const rimFrac = compound === 'offroad' ? 0.60 : compound === 'sport' ? 0.76 : compound === 'drift' ? 0.74 : 0.72;
  const rimR = radius * rimFrac;
  const hw = (width * (compound === 'sport' ? 1.06 : compound === 'offroad' ? 1.08 : 1.0)) * 0.5;
  const shoulder = compound === 'offroad' ? 0.052 : compound === 'sport' ? 0.028 : 0.038;

  const prof: Vector2[] = [new Vector2(rimR * 0.98, -hw * 0.94)];
  const seg = 9;
  for (let i = 0; i <= seg; i++) {
    const a = -Math.PI * 0.5 + (i / seg) * (Math.PI * 0.5);
    prof.push(new Vector2(radius - shoulder + Math.cos(a) * shoulder, -hw + shoulder + Math.sin(a) * shoulder));
  }
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * (Math.PI * 0.5);
    prof.push(new Vector2(radius - shoulder + Math.cos(a) * shoulder, hw - shoulder + Math.sin(a) * shoulder));
  }
  prof.push(new Vector2(rimR * 0.98, hw * 0.94));
  const lathe = new LatheGeometry(prof, 40);
  lathe.rotateZ(Math.PI / 2);

  if (compound !== 'offroad') {
    return { geo: lathe, rimR };
  }

  // Add subtle knobby off-road shoulder lugs for rally/all-terrain tires
  const tireParts: BufferGeometry[] = [lathe];
  const lugCount = 22;
  for (let i = 0; i < lugCount; i++) {
    const ang = (i / lugCount) * Math.PI * 2;
    for (const sgn of [-1, 1]) {
      const lug = new BoxGeometry(hw * 0.42, 0.024, 0.044);
      lug.translate(sgn * hw * 0.58, radius - 0.004, 0);
      lug.rotateX(ang + (sgn > 0 ? 0.08 : 0));
      tireParts.push(lug);
    }
  }
  return { geo: mergeWheelParts(tireParts), rimR };
}

function buildRimGeometry(
  rimStyle: Exclude<RimStyleId, 'stock'>,
  rimR: number,
  width: number,
): { rimGeo: BufferGeometry; lipGeo: BufferGeometry | null } {
  const hw = width * 0.5;
  const barrelProf = [
    new Vector2(rimR * 0.94, -hw * 0.90),
    new Vector2(rimR, -hw * 0.85),
    new Vector2(rimR, hw * 0.80),
    new Vector2(rimR * 1.02, hw * 0.88),
    new Vector2(rimR * 0.95, hw * 0.90),
  ];
  const barrel = new LatheGeometry(barrelProf, 36);
  barrel.rotateZ(Math.PI / 2);

  const parts: BufferGeometry[] = [barrel];
  let lipGeo: BufferGeometry | null = null;

  const faceX = rimStyle === 'deepdish' ? hw * 0.24 : hw * 0.62;
  const hub = new CylinderGeometry(rimR * 0.24, rimR * 0.28, 0.065, 18);
  hub.rotateZ(Math.PI / 2);
  hub.translate(faceX, 0, 0);
  parts.push(hub);

  const cap = new CylinderGeometry(rimR * 0.11, rimR * 0.11, 0.025, 16);
  cap.rotateZ(Math.PI / 2);
  cap.translate(faceX + 0.032, 0, 0);
  parts.push(cap);

  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const lug = new CylinderGeometry(0.011, 0.011, 0.03, 8);
    lug.rotateZ(Math.PI / 2);
    lug.translate(faceX + 0.024, Math.cos(a) * rimR * 0.18, Math.sin(a) * rimR * 0.18);
    parts.push(lug);
  }

  if (rimStyle === 'multispoke') {
    for (let s = 0; s < 10; s++) {
      const a = (s / 10) * Math.PI * 2;
      const spoke = new BoxGeometry(0.032, rimR * 0.78, 0.022);
      spoke.translate(0, rimR * 0.56, 0);
      spoke.rotateZ(0.09);
      spoke.rotateX(a);
      spoke.translate(faceX, 0, 0);
      parts.push(spoke);
    }
  } else if (rimStyle === 'deepdish') {
    for (let s = 0; s < 6; s++) {
      const a = (s / 6) * Math.PI * 2;
      const spoke = new BoxGeometry(0.045, rimR * 0.74, 0.052);
      spoke.translate(0, rimR * 0.54, 0);
      spoke.rotateZ(-0.18);
      spoke.rotateX(a);
      spoke.translate(faceX + 0.04, 0, 0);
      parts.push(spoke);
    }
    const lipRing = new TorusGeometry(rimR * 0.99, 0.022, 10, 36);
    lipRing.rotateY(Math.PI / 2);
    lipRing.translate(hw * 0.84, 0, 0);
    lipGeo = lipRing;
  } else if (rimStyle === 'forgedmesh') {
    for (let s = 0; s < 8; s++) {
      const a = (s / 8) * Math.PI * 2;
      for (const tilt of [-0.30, 0.30]) {
        const spoke = new BoxGeometry(0.024, rimR * 0.78, 0.019);
        spoke.translate(0, rimR * 0.54, 0);
        spoke.rotateX(a + tilt);
        spoke.translate(faceX - 0.02, 0, 0);
        parts.push(spoke);
      }
    }
    const stepLip = new TorusGeometry(rimR * 0.96, 0.016, 8, 36);
    stepLip.rotateY(Math.PI / 2);
    stepLip.translate(hw * 0.82, 0, 0);
    lipGeo = stepLip;
  } else {
    // Track Mono-Block: 5 bold twin-blade forged spokes
    for (let s = 0; s < 5; s++) {
      const a = (s / 5) * Math.PI * 2;
      for (const spread of [-0.085, 0.085]) {
        const blade = new BoxGeometry(0.042, rimR * 0.78, 0.036);
        blade.translate(0, rimR * 0.56, 0);
        blade.rotateX(a + spread);
        blade.translate(faceX, 0, 0);
        parts.push(blade);
      }
    }
  }

  return { rimGeo: mergeWheelParts(parts), lipGeo };
}

/**
 * Builds shared GPU geometries & materials for the selected aftermarket rim + tire
 * compound so all 4 wheel stations share minimal VRAM (critical on 4GB RAM tablets).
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
  const { geo: tireGeo, rimR } = buildTireGeometry(radius, width, tireCompound);
  const { rimGeo, lipGeo } = buildRimGeometry(rimStyle, rimR, width);

  const discGeo = new CylinderGeometry(rimR * 0.80, rimR * 0.80, 0.026, 28);
  discGeo.rotateZ(Math.PI / 2);
  discGeo.translate(-width * 0.06, 0, 0);

  const discPack = getBrakeDiscTextures(lowSpec);
  const tireMat = new MeshStandardMaterial({
    color: tireCompound === 'sport' ? 0x16171a : 0x111214,
    metalness: 0.02,
    roughness: tireCompound === 'offroad' ? 0.96 : tireCompound === 'sport' ? 0.80 : 0.90,
  });
  const rimMat = new MeshPhysicalMaterial({
    color: rimColorHex,
    metalness: 0.88,
    roughness: 0.22,
    clearcoat: 0.55,
    clearcoatRoughness: 0.09,
    envMapIntensity: 1.7,
  });
  applyRimFinishProps(rimMat, rimColorHex, rimFinish);

  const lipMat = lipGeo
    ? new MeshStandardMaterial({
        color: 0xe2e8f0,
        metalness: 1.0,
        roughness: 0.08,
        envMapIntensity: 1.9,
      })
    : null;

  const discMat = new MeshStandardMaterial({
    color: 0xffffff,
    map: discPack.map,
    normalMap: discPack.normalMap,
    roughnessMap: discPack.roughnessMap,
    metalness: 0.90,
    roughness: 0.42,
    envMapIntensity: 1.2,
  });

  const geos: BufferGeometry[] = [tireGeo, rimGeo, discGeo];
  if (lipGeo) geos.push(lipGeo);
  const mats: Material[] = [tireMat, rimMat, discMat];
  if (lipMat) mats.push(lipMat);

  return {
    geos,
    mats,
    createWheelVisual(left: boolean): Group {
      const g = new Group();
      g.name = `aftermarketWheel_${rimStyle}`;
      const tireMesh = new Mesh(tireGeo, tireMat);
      tireMesh.castShadow = true;
      const rimMesh = new Mesh(rimGeo, rimMat);
      rimMesh.castShadow = true;
      const discMesh = new Mesh(discGeo, discMat);
      g.add(tireMesh, rimMesh, discMesh);
      if (lipGeo && lipMat) {
        const lipMesh = new Mesh(lipGeo, lipMat);
        lipMesh.castShadow = false;
        g.add(lipMesh);
      }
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
