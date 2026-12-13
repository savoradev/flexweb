import {
  Box3,
  BufferGeometry,
  Group,
  Material,
  Mesh,
  Object3D,
  Texture,
  Vector3,
} from 'three';
import { BOX_STRIDE, GroundSample } from './SoftBodySolver';
import { SpatialBoundsItem, SpatialHashGrid } from './SpatialHashGrid';
import { getSharedGltfLoader } from './SharedGltfLoader';
import type { ArenaMapZone } from './CrashArena';

/**
 * ModMapLoader
 * ------------
 * Loads custom `.glb` / `.gltf` map mods, auto-normalizes scale & ground elevation,
 * and builds a fast, zero-allocation collision representation:
 *  - Exact Spatial-Hashed Triangle Mesh for all drivable surfaces (roads, ramps, hills,
 *    bridges, terrain with ny >= 0.55) -> exact interpolated height & slope normals in `groundAt()`.
 *  - Tight Spatial-Hashed Wall / Obstacle AABBs (auto-subdivided for large merged meshes)
 *    for vertical/steep faces (|ny| < 0.55) -> solid wall & building collisions at 60 FPS.
 *  - Safe flat spawn point detection + full GPU geometry/material/texture `.dispose()`.
 */

export interface LoadedModMap {
  readonly id: string;
  readonly name: string;
  readonly group: Group;
  readonly boxes: Float32Array;
  readonly boxCount: number;
  readonly boxGrid: SpatialHashGrid;
  readonly spawnX: number;
  readonly spawnY: number;
  readonly spawnZ: number;
  readonly mapZones: ArenaMapZone[];
  groundAt(x: number, z: number, out: GroundSample, refY?: number): void;
  queryBoxes(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number;
  getBoxVelocity?(boxIdx: number, outVel: Float32Array): boolean;
  setWetness?(wetness: number): void;
  /** Camera position hint for distance culling (overview = overhead map). */
  setViewHint?(x: number, z: number, overview: boolean, zoomY: number): void;
  setNightFactor?(nightFactor: number): void;
  /** Optional zero-GC per-frame hook (e.g. dynamic snow clearing under tires, puddle ripples, falling snow). */
  update?(dt: number, chassisX: number, chassisZ: number, wheelPos: Float32Array, wheelGrounded: Uint8Array): void;
  dispose(): void;
}

const MAX_GROUND_TRIS = 65000;
const MAX_WALL_BOXES = 2048;

function disposeObjectTree(root: Object3D): void {
  const seenGeo = new Set<BufferGeometry>();
  const seenMat = new Set<Material>();
  const seenTex = new Set<Texture>();
  root.traverse((obj) => {
    const m = obj as Mesh;
    if (!m.isMesh) return;
    if (m.geometry && !seenGeo.has(m.geometry)) {
      seenGeo.add(m.geometry);
      m.geometry.dispose();
    }
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      if (!mat || seenMat.has(mat)) continue;
      seenMat.add(mat);
      const rec = mat as unknown as Record<string, unknown>;
      for (const k of Object.keys(rec)) {
        const val = rec[k];
        if (val && typeof val === 'object' && (val as Texture).isTexture && !seenTex.has(val as Texture)) {
          seenTex.add(val as Texture);
          (val as Texture).dispose();
        }
      }
      mat.dispose();
    }
  });
}

function buildModMapFromScene(id: string, name: string, rawRoot: Object3D): LoadedModMap {
  const group = new Group();
  group.name = `modMap:${id}`;
  group.add(rawRoot);
  group.updateMatrixWorld(true);

  // 1. Auto-normalize scale if exported in tiny (meters/100) or huge (millimeter) units
  const fullBox = new Box3().setFromObject(rawRoot);
  const fullSize = new Vector3();
  const fullCenter = new Vector3();
  fullBox.getSize(fullSize);
  fullBox.getCenter(fullCenter);

  const horizSpan = Math.max(fullSize.x, fullSize.z);
  let scaleFactor = 1;
  if (horizSpan > 0.01 && horizSpan < 18) {
    scaleFactor = 140 / horizSpan;
  } else if (horizSpan > 4000) {
    scaleFactor = 600 / horizSpan;
  }
  if (scaleFactor !== 1) {
    rawRoot.scale.multiplyScalar(scaleFactor);
    rawRoot.updateMatrixWorld(true);
    fullBox.setFromObject(rawRoot);
    fullBox.getSize(fullSize);
    fullBox.getCenter(fullCenter);
  }

  // Center horizontally around (0, 0) and rest lowest floor near y = 0
  rawRoot.position.x -= fullCenter.x;
  rawRoot.position.z -= fullCenter.z;
  rawRoot.position.y -= fullBox.min.y;
  group.updateMatrixWorld(true);

  // 2. Count total triangles to pick a safe decimation stride for ultra-high-poly maps (4 GB tablet safe)
  let totalRawTris = 0;
  rawRoot.traverse((obj) => {
    const m = obj as Mesh;
    if (!m.isMesh || !m.geometry) return;
    const pos = m.geometry.getAttribute('position');
    if (!pos) return;
    const idx = m.geometry.getIndex();
    totalRawTris += idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  });
  const triStride = totalRawTris > MAX_GROUND_TRIS * 1.5 ? Math.ceil(totalRawTris / MAX_GROUND_TRIS) : 1;

  // Dynamic arrays collected once at load time, then packed into flat Float32Arrays
  const gAx: number[] = [], gAy: number[] = [], gAz: number[] = [];
  const gBx: number[] = [], gBy: number[] = [], gBz: number[] = [];
  const gCx: number[] = [], gCy: number[] = [], gCz: number[] = [];
  const gNx: number[] = [], gNy: number[] = [], gNz: number[] = [];
  const groundBounds: SpatialBoundsItem[] = [];

  // Spatial wall cell accumulator: groups steep/vertical faces (|ny| < 0.55) into tight 3.5 m cells
  // so even a 1-mesh city/arena gets crisp, accurate wall colliders without giant blocking AABBs!
  const WALL_CELL = 3.5;
  const wallCells = new Map<string, { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }>();

  const vA = new Vector3();
  const vB = new Vector3();
  const vC = new Vector3();
  const e1 = new Vector3();
  const e2 = new Vector3();
  const nrm = new Vector3();
  const meshBox = new Box3();
  const meshSize = new Vector3();

  rawRoot.traverse((obj) => {
    const m = obj as Mesh;
    if (!m.isMesh || !m.geometry) return;
    m.receiveShadow = true;
    m.castShadow = false;
    m.frustumCulled = true;

    const pos = m.geometry.getAttribute('position');
    if (!pos || pos.count < 3) return;
    meshBox.setFromObject(m);
    if (meshBox.isEmpty()) return;
    meshBox.getSize(meshSize);
    // Skip giant enclosing skybox/dome shells
    if (meshSize.x > 450 && meshSize.z > 450 && meshSize.y > 120 && /sky|dome|cloud/i.test(m.name)) return;

    const matW = m.matrixWorld;
    const idx = m.geometry.getIndex();
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

    for (let t = 0; t < triCount; t += triStride) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      vA.fromBufferAttribute(pos, i0).applyMatrix4(matW);
      vB.fromBufferAttribute(pos, i1).applyMatrix4(matW);
      vC.fromBufferAttribute(pos, i2).applyMatrix4(matW);

      if (!Number.isFinite(vA.x) || !Number.isFinite(vB.x) || !Number.isFinite(vC.x)) continue;

      e1.subVectors(vB, vA);
      e2.subVectors(vC, vA);
      nrm.crossVectors(e1, e2);
      const area2 = nrm.length();
      if (area2 < 1e-4) continue; // skip degenerate slivers
      nrm.multiplyScalar(1 / area2);

      // Flip downward-facing ground triangles so single-sided inverted exports are still drivable
      if (nrm.y < -0.55) nrm.negate();

      const tMinX = Math.min(vA.x, vB.x, vC.x);
      const tMaxX = Math.max(vA.x, vB.x, vC.x);
      const tMinY = Math.min(vA.y, vB.y, vC.y);
      const tMaxY = Math.max(vA.y, vB.y, vC.y);
      const tMinZ = Math.min(vA.z, vB.z, vC.z);
      const tMaxZ = Math.max(vA.z, vB.z, vC.z);

      if (nrm.y >= 0.55 && gAx.length < MAX_GROUND_TRIS) {
        // Drivable ground / ramp / hill / bridge surface
        gAx.push(vA.x); gAy.push(vA.y); gAz.push(vA.z);
        gBx.push(vB.x); gBy.push(vB.y); gBz.push(vB.z);
        gCx.push(vC.x); gCy.push(vC.y); gCz.push(vC.z);
        gNx.push(nrm.x); gNy.push(nrm.y); gNz.push(nrm.z);
        groundBounds.push({ minX: tMinX, maxX: tMaxX, minZ: tMinZ, maxZ: tMaxZ });
      } else if (Math.abs(nrm.y) < 0.55 && tMaxY - tMinY > 0.20) {
        // Steep / vertical wall, barrier, pillar, or building face -> bucket into tight spatial wall cells
        const cx = (vA.x + vB.x + vC.x) / 3;
        const cz = (vA.z + vB.z + vC.z) / 3;
        const ix = Math.floor(cx / WALL_CELL);
        const iz = Math.floor(cz / WALL_CELL);
        const iy = Math.floor(((tMinY + tMaxY) * 0.5) / 6.0);
        const key = `${ix},${iy},${iz}`;
        const cell = wallCells.get(key);
        if (cell) {
          if (tMinX < cell.minX) cell.minX = tMinX;
          if (tMaxX > cell.maxX) cell.maxX = tMaxX;
          if (tMinY < cell.minY) cell.minY = tMinY;
          if (tMaxY > cell.maxY) cell.maxY = tMaxY;
          if (tMinZ < cell.minZ) cell.minZ = tMinZ;
          if (tMaxZ > cell.maxZ) cell.maxZ = tMaxZ;
        } else if (wallCells.size < MAX_WALL_BOXES) {
          wallCells.set(key, { minX: tMinX, maxX: tMaxX, minY: tMinY, maxY: tMaxY, minZ: tMinZ, maxZ: tMaxZ });
        }
      }
    }
  });

  // Pack contiguous ground triangle buffers & SpatialHashGrid
  const triCount = gAx.length;
  const axArr = new Float32Array(gAx), ayArr = new Float32Array(gAy), azArr = new Float32Array(gAz);
  const bxArr = new Float32Array(gBx), byArr = new Float32Array(gBy), bzArr = new Float32Array(gBz);
  const cxArr = new Float32Array(gCx), cyArr = new Float32Array(gCy), czArr = new Float32Array(gCz);
  const nxArr = new Float32Array(gNx), nyArr = new Float32Array(gNy), nzArr = new Float32Array(gNz);
  const groundGrid = new SpatialHashGrid(groundBounds, 8, 2048);

  // Pack tight wall AABB colliders into BOX_STRIDE Float32Array + SpatialHashGrid
  const boxList: number[][] = [];
  const boxBounds: SpatialBoundsItem[] = [];
  for (const c of wallCells.values()) {
    const sx = c.maxX - c.minX;
    const sy = c.maxY - c.minY;
    const sz = c.maxZ - c.minZ;
    if (sy < 0.25 || (sx < 0.08 && sz < 0.08)) continue;
    const hx = Math.max(0.14, Math.min(WALL_CELL * 0.65, sx * 0.5));
    const hy = Math.max(0.18, sy * 0.5);
    const hz = Math.max(0.14, Math.min(WALL_CELL * 0.65, sz * 0.5));
    const bx = (c.minX + c.maxX) * 0.5;
    const by = (c.minY + c.maxY) * 0.5;
    const bz = (c.minZ + c.maxZ) * 0.5;
    boxList.push([bx, by, bz, hx, hy, hz, 1, 0, 0.68, bx - hx, bx + hx, bz - hz, bz + hz]);
    boxBounds.push({ minX: bx - hx, maxX: bx + hx, minZ: bz - hz, maxZ: bz + hz });
  }
  const boxes = new Float32Array(boxList.length * BOX_STRIDE);
  for (let i = 0; i < boxList.length; i++) boxes.set(boxList[i], i * BOX_STRIDE);
  const boxGrid = new SpatialHashGrid(boxBounds, 12, 2048);

  // Zero-allocation scratch query buffer for `groundAt()`
  const triQueryTmp = new Int32Array(96);

  const groundAt = (x: number, z: number, out: GroundSample, refY?: number): void => {
    out.h = 0;
    out.nx = 0;
    out.ny = 1;
    out.nz = 0;
    out.mu = 0.96;
    if (triCount === 0) return;

    const found = groundGrid.queryAABB(x, z, x, z, triQueryTmp, 96);
    let bestH = -1e9;
    let bestNx = 0, bestNy = 1, bestNz = 0;

    for (let k = 0; k < found; k++) {
      const ti = triQueryTmp[k];
      const ax = axArr[ti], az = azArr[ti];
      const bx = bxArr[ti], bz = bzArr[ti];
      const cx = cxArr[ti], cz = czArr[ti];

      // Fast 2D barycentric test in XZ plane (zero allocations)
      const v0x = cx - ax, v0z = cz - az;
      const v1x = bx - ax, v1z = bz - az;
      const v2x = x - ax, v2z = z - az;
      const dot00 = v0x * v0x + v0z * v0z;
      const dot01 = v0x * v1x + v0z * v1z;
      const dot02 = v0x * v2x + v0z * v2z;
      const dot11 = v1x * v1x + v1z * v1z;
      const dot12 = v1x * v2x + v1z * v2z;
      const denom = dot00 * dot11 - dot01 * dot01;
      if (Math.abs(denom) < 1e-8) continue;
      const invD = 1 / denom;
      const u = (dot11 * dot02 - dot01 * dot12) * invD;
      const v = (dot00 * dot12 - dot01 * dot02) * invD;
      if (u < -0.015 || v < -0.015 || u + v > 1.015) continue;

      const w = 1 - u - v;
      const y = w * ayArr[ti] + v * byArr[ti] + u * cyArr[ti];
      // Bridge/overpass support: ignore ceilings clearly above the vehicle
      if (refY !== undefined && y > refY + 1.45) continue;
      if (y > bestH) {
        bestH = y;
        bestNx = nxArr[ti];
        bestNy = nyArr[ti];
        bestNz = nzArr[ti];
      }
    }

    if (bestH > -1e8) {
      out.h = bestH;
      out.nx = bestNx;
      out.ny = bestNy;
      out.nz = bestNz;
      out.mu = 0.96;
    }
  };

  const queryBoxes = (
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    out: Int32Array,
    maxOut: number,
  ): number => {
    if (boxList.length === 0) return 0;
    return boxGrid.queryAABB(minX, minZ, maxX, maxZ, out, maxOut);
  };

  // 3. Pick a safe flat spawn point near the map center clear of walls
  let spawnX = 0, spawnY = 0, spawnZ = 0;
  const gs: GroundSample = { h: 0, nx: 0, ny: 1, nz: 0, mu: 0.96 };
  const wallCheckTmp = new Int32Array(8);
  let foundSpawn = false;
  for (let rad = 0; rad <= 40 && !foundSpawn; rad += 6) {
    const steps = rad === 0 ? 1 : 8;
    for (let s = 0; s < steps; s++) {
      const ang = (s / steps) * Math.PI * 2;
      const tx = Math.cos(ang) * rad;
      const tz = Math.sin(ang) * rad;
      groundAt(tx, tz, gs);
      if (gs.ny < 0.94) continue;
      const nearWalls = queryBoxes(tx - 2.6, tz - 2.6, tx + 2.6, tz + 2.6, wallCheckTmp, 4);
      let blocked = false;
      for (let wi = 0; wi < nearWalls; wi++) {
        const o = wallCheckTmp[wi] * BOX_STRIDE;
        if (boxes[o + 1] + boxes[o + 4] > gs.h + 0.35 && boxes[o + 1] - boxes[o + 4] < gs.h + 2.2) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        spawnX = tx;
        spawnY = gs.h;
        spawnZ = tz;
        foundSpawn = true;
        break;
      }
    }
  }
  if (!foundSpawn) {
    groundAt(0, 0, gs);
    spawnY = gs.h;
  }

  const mapZones: ArenaMapZone[] = [
    {
      num: 1,
      id: 'mod-spawn',
      label: `1. ${name} — Main Spawn`,
      markerX: spawnX,
      markerZ: spawnZ,
      spawnX,
      spawnZ,
      teleportX: spawnX,
      teleportZ: spawnZ,
      yaw: 0,
      defaultSpeedKmh: 80,
      category: 'suspension',
    },
  ];

  return {
    id,
    name,
    group,
    boxes,
    boxCount: boxList.length,
    boxGrid,
    spawnX,
    spawnY,
    spawnZ,
    mapZones,
    groundAt,
    queryBoxes,
    dispose: () => {
      disposeObjectTree(group);
      group.clear();
    },
  };
}

export async function loadModMapFromBuffer(
  id: string,
  name: string,
  buffer: ArrayBuffer,
  onProgress?: (step: string, pct: number) => void,
): Promise<LoadedModMap> {
  onProgress?.('Parsing map geometry...', 30);
  const loader = getSharedGltfLoader();
  const gltf = await new Promise<{ scene: Group }>((resolve, reject) => {
    loader.parse(
      buffer.slice(0),
      '',
      (res) => resolve(res),
      (err) => reject(err instanceof Error ? err : new Error('Failed to parse map .glb/.gltf file.')),
    );
  });
  onProgress?.('Building triangle ground & wall colliders...', 75);
  const loaded = buildModMapFromScene(id, name, gltf.scene);
  onProgress?.('Map ready', 100);
  return loaded;
}

export async function loadModMapFromUrl(
  id: string,
  name: string,
  url: string,
  onProgress?: (step: string, pct: number) => void,
): Promise<LoadedModMap> {
  onProgress?.('Downloading map mod...', 15);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download map mod (${res.status}).`);
  }
  const buf = await res.arrayBuffer();
  return loadModMapFromBuffer(id, name, buf, onProgress);
}
