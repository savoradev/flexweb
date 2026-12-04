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
 * Loads custom `.glb` / `.gltf` map mods, aligns ground elevation to y = 0,
 * builds O(1) spatial-hashed drivable deck & obstacle AABB colliders (zero
 * per-frame allocations, no heavy raycasts), computes a safe spawn point, and
 * cleanly disposes all GPU geometries, materials, and textures on unload.
 */

export interface ModDeck {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  topY: number;
  mu: number;
}

export interface LoadedModMap {
  readonly id: string;
  readonly name: string;
  readonly group: Group;
  readonly boxes: Float32Array;
  readonly boxCount: number;
  readonly boxGrid: SpatialHashGrid;
  readonly decks: ModDeck[];
  readonly deckGrid: SpatialHashGrid;
  readonly spawnX: number;
  readonly spawnY: number;
  readonly spawnZ: number;
  readonly mapZones: ArenaMapZone[];
  groundAt(x: number, z: number, out: GroundSample, refY?: number): void;
  queryBoxes(minX: number, minZ: number, maxX: number, maxZ: number, out: Int32Array, maxOut: number): number;
  dispose(): void;
}

const GROUND_NAME_RE = /(road|asphalt|ground|terrain|floor|track|deck|bridge|ramp|runway|tarmac|street|lane|surface|pavement)/i;
const WALL_NAME_RE = /(wall|barrier|building|house|pillar|column|post|pole|crate|container|block|rock|tree|fence|guardrail|curb|prop|box|tower)/i;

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

  // 1. Measure overall bounds & auto-normalize scale if exported in mm/cm or tiny units
  const fullBox = new Box3().setFromObject(rawRoot);
  const fullSize = new Vector3();
  const fullCenter = new Vector3();
  fullBox.getSize(fullSize);
  fullBox.getCenter(fullCenter);

  const horizSpan = Math.max(fullSize.x, fullSize.z);
  let scaleFactor = 1;
  if (horizSpan > 0.01 && horizSpan < 18) {
    // Tiny map export -> scale up to a drivable ~140 m span
    scaleFactor = 140 / horizSpan;
  } else if (horizSpan > 4000) {
    // Huge millimeter/centimeter export -> scale down to ~600 m span
    scaleFactor = 600 / horizSpan;
  }
  if (scaleFactor !== 1) {
    rawRoot.scale.multiplyScalar(scaleFactor);
    rawRoot.updateMatrixWorld(true);
    fullBox.setFromObject(rawRoot);
    fullBox.getSize(fullSize);
    fullBox.getCenter(fullCenter);
  }

  // Center horizontally around (0, z=0) and rest lowest drivable floor near y = 0
  rawRoot.position.x -= fullCenter.x;
  rawRoot.position.z -= fullCenter.z;
  rawRoot.position.y -= fullBox.min.y;
  group.updateMatrixWorld(true);

  // 2. Classify meshes into drivable decks vs solid obstacle AABB colliders (fast, zero-trimesh)
  const decks: ModDeck[] = [];
  const boxList: number[][] = [];
  const meshBox = new Box3();
  const meshSize = new Vector3();
  const meshCenter = new Vector3();

  rawRoot.traverse((obj) => {
    const m = obj as Mesh;
    if (!m.isMesh || !m.geometry) return;
    m.receiveShadow = true;
    m.castShadow = false; // keep 30-60 FPS smooth on 4 GB tablets
    m.frustumCulled = true;

    meshBox.setFromObject(m);
    if (meshBox.isEmpty()) return;
    meshBox.getSize(meshSize);
    meshBox.getCenter(meshCenter);

    if (!Number.isFinite(meshSize.x) || !Number.isFinite(meshSize.y) || !Number.isFinite(meshSize.z)) return;
    const minDim = Math.min(meshSize.x, meshSize.y, meshSize.z);
    if (Math.max(meshSize.x, meshSize.z) < 0.25 && meshSize.y < 0.25) return;

    const mName = `${m.name} ${m.parent?.name ?? ''}`;
    const areaXZ = meshSize.x * meshSize.z;
    const isLikelyGround =
      GROUND_NAME_RE.test(mName) ||
      (!WALL_NAME_RE.test(mName) && areaXZ > 16 && meshSize.y < Math.max(meshSize.x, meshSize.z) * 0.22);

    if (isLikelyGround) {
      decks.push({
        minX: meshBox.min.x,
        maxX: meshBox.max.x,
        minZ: meshBox.min.z,
        maxZ: meshBox.max.z,
        topY: meshBox.max.y,
        mu: 0.96,
      });
    } else if (meshSize.y >= 0.35 && minDim > 0.04 && boxList.length < 768) {
      // Solid obstacle box collider (walls, buildings, barriers, pillars, props)
      const hx = Math.max(0.12, meshSize.x * 0.5);
      const hy = Math.max(0.18, meshSize.y * 0.5);
      const hz = Math.max(0.12, meshSize.z * 0.5);
      const cx = meshCenter.x;
      const cy = meshCenter.y;
      const cz = meshCenter.z;
      // Skip giant enclosing skyboxes/domes
      if (hx > 180 && hz > 180 && hy > 40) return;
      boxList.push([cx, cy, cz, hx, hy, hz, 1, 0, 0.68, cx - hx, cx + hx, cz - hz, cz + hz]);
    }
  });

  // Ensure a safe base drivable ground deck always exists
  const finalBox = new Box3().setFromObject(rawRoot);
  if (decks.length === 0) {
    decks.push({
      minX: Math.min(-250, finalBox.min.x - 40),
      maxX: Math.max(250, finalBox.max.x + 40),
      minZ: Math.min(-250, finalBox.min.z - 40),
      maxZ: Math.max(250, finalBox.max.z + 40),
      topY: 0,
      mu: 0.96,
    });
  }

  // Pick the largest drivable deck for a clean, safe spawn point
  let bestDeck = decks[0];
  let bestArea = 0;
  for (let i = 0; i < decks.length; i++) {
    const d = decks[i];
    const area = (d.maxX - d.minX) * (d.maxZ - d.minZ);
    if (area > bestArea) {
      bestArea = area;
      bestDeck = d;
    }
  }
  const spawnX = (bestDeck.minX + bestDeck.maxX) * 0.5;
  const spawnZ = (bestDeck.minZ + bestDeck.maxZ) * 0.5;
  const spawnY = bestDeck.topY;

  // Pack contiguous obstacle Float32Array + O(1) Spatial Hash Grids
  const boxes = new Float32Array(boxList.length * BOX_STRIDE);
  const boxBounds: SpatialBoundsItem[] = [];
  for (let i = 0; i < boxList.length; i++) {
    boxes.set(boxList[i], i * BOX_STRIDE);
    boxBounds.push({
      minX: boxList[i][9],
      maxX: boxList[i][10],
      minZ: boxList[i][11],
      maxZ: boxList[i][12],
    });
  }
  const boxGrid = new SpatialHashGrid(boxBounds, 16, 1024);

  const deckBounds: SpatialBoundsItem[] = decks.map((d) => ({
    minX: d.minX,
    maxX: d.maxX,
    minZ: d.minZ,
    maxZ: d.maxZ,
  }));
  const deckGrid = new SpatialHashGrid(deckBounds, 24, 1024);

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

  // Zero-allocation query scratch buffer
  const deckQueryTmp = new Int32Array(64);

  const groundAt = (x: number, z: number, out: GroundSample, refY?: number): void => {
    out.h = 0;
    out.nx = 0;
    out.ny = 1;
    out.nz = 0;
    out.mu = 0.96;

    const found = deckGrid.queryAABB(x, z, x, z, deckQueryTmp, 64);
    let bestH = -1e9;
    let bestMu = 0.96;
    for (let i = 0; i < found; i++) {
      const d = decks[deckQueryTmp[i]];
      if (x < d.minX || x > d.maxX || z < d.minZ || z > d.maxZ) continue;
      if (refY !== undefined && d.topY > refY + 1.35) continue;
      if (d.topY > bestH) {
        bestH = d.topY;
        bestMu = d.mu;
      }
    }
    if (bestH > -1e8) {
      out.h = bestH;
      out.mu = bestMu;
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

  return {
    id,
    name,
    group,
    boxes,
    boxCount: boxList.length,
    boxGrid,
    decks,
    deckGrid,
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
  onProgress?.('Building drivable colliders...', 75);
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
