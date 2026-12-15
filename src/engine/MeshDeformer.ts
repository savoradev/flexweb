import { BufferAttribute, BufferGeometry, Mesh } from 'three';
import { TypedArrayPool } from './MemoryGuard';
import type { PrecomputedBindingData } from './MeshCacheDB';

/**
 * MeshDeformer
 * ------------
 * Skins high-resolution visual meshes to the coarse physics lattice at a locked
 * 60 FPS even on 70k–150k vertex imported `.glb` models:
 *
 *  - Precomputes and caches the top-4 nearest node indices (`Uint16Array`),
 *    modified-Shepard inverse-distance weights (`Float32Array`), and node-frame
 *    rest offsets + rest normals (`Float32Array`) once at load time.
 *  - Precomputes a compact fixed-stride (`MAX_NEIGHBORS = 6`) neighbor adjacency
 *    table (`Int32Array`) once at load time for small/medium meshes (`<= 15,000`
 *    total vehicle vertices), and automatically skips multi-pass Laplacian
 *    smoothing when total vehicle vertex count `> 15,000`.
 *  - Rotates vertex normals directly via the precomputed 4-node orthonormal
 *    frames (`F * n0`) on high-poly meshes (`> 3,500` verts) or falls back to
 *    bounded `computeVertexNormals()` on low-poly procedural panels, completely
 *    eliminating crash-impact frame drops.
 *  - Runs strictly once per rendered frame (never inside the 8 physics substeps)
 *    with per-group dirty tracking (`dirtyEpsilon`) and zero heap allocations.
 */

const MAX_NEIGHBORS = 6;
const EMPTY_I32 = new Int32Array(0);
const EMPTY_U8 = new Uint8Array(0);

export interface DeformBinding {
  mesh: Mesh;
  group: number;
  vertCount: number;
  uniqueCount: number;
  vertToUnique: Uint32Array;
  restPos: Float32Array;       // baseline positions (Float32 snapshot)
  restNormal: Float32Array;    // baseline normals (Float32 snapshot)
  uniqueRest: Float32Array;
  nodes: Uint16Array;          // 4 per unique vertex
  weights: Float32Array;       // 4 per unique vertex
  offsets: Float32Array;       // 12 per unique vertex (offset in node rest frame)
  normalOffsets: Float32Array; // 3 per vertex (rest normal in dominant node rest frame)
  usedNodes: Uint16Array;      // deduplicated list of node indices referenced by this mesh
  uniqueDirty: Uint8Array;     // 1 per unique vertex when any of its 4 bound nodes moved
  fixedAdj: Int32Array;        // stride MAX_NEIGHBORS (6) per unique vertex, -1 padded (EMPTY_I32 when disabled)
  fixedDeg: Uint8Array;        // neighbor count per unique vertex (EMPTY_U8 when disabled)
  pos: Float32Array;           // unique positions scratch
  disp: Float32Array;          // displacement scratch
  disp2: Float32Array;
  triU: Uint32Array;           // 3 welded unique indices per triangle (for targeted local computeVertexNormals)
  uniqueNrm: Float32Array;     // 3 per unique vertex normal accumulator
  uniqueCrease: Float32Array;  // 0..1 deformation crease blend per unique vertex
  hasCreaseNormals: boolean;   // true once uniqueNrm holds valid geometric dent normals
  maxDeformSq: number;         // peak squared displacement on this panel
  smoothIterations: number;
  fastAnalyticalNormals: boolean;
  transient?: boolean;
  /**
   * True after restore() until the GPU actually uploads the restored
   * buffer. While set, skinning must not narrow the upload to a partial
   * update range: Repair runs between frames, the next physics step
   * settles the suspension and skins only a few vertices BEFORE the
   * first render, and Three.js then uploads only that partial range —
   * stranding the crashed (black, protruding) GPU vertices outside it
   * while the CPU array is already pristine. They only healed once
   * driving/turning dirtied a wide enough range.
   */
  fullUploadPendingPos: boolean;
  fullUploadPendingNrm: boolean;
}

export class MeshDeformer {
  readonly bindings: DeformBinding[] = [];
  readonly pool = new TypedArrayPool();
  dirtyEpsilon = 0.0022;
  laplacianLambda = 0.45;
  lastSkinnedVerts = 0;
  totalVehicleVerts = 0;

  /** Current node frames (9 per node, column-major e1,e2,e3) in body space. */
  readonly frames: Float32Array;
  private readonly restFrames: Float32Array;
  private readonly frameA: Int32Array;
  private readonly frameB: Int32Array;
  private readonly restLocalRef: Float32Array;
  private readonly skinnedLocal: Float32Array; // node positions at last skin, per node
  private readonly groupDirty: Uint8Array;
  private readonly nodeDirty: Uint8Array;
  private readonly groupNodes: Uint16Array[];
  private readonly nodeCount: number;

  constructor(
    restLocal: Float32Array | Float64Array,
    nodeGroup: Uint8Array,
    groupCount: number,
    neighbours: number[][],
  ) {
    const n = (this.nodeCount = nodeGroup.length);
    this.frames = this.pool.f32(n * 9);
    this.restFrames = this.pool.f32(n * 9);
    this.frameA = this.pool.i32(n);
    this.frameB = this.pool.i32(n);
    this.restLocalRef = this.pool.f32(n * 3);
    this.restLocalRef.set(restLocal);
    this.skinnedLocal = this.pool.f32(n * 3);
    this.groupDirty = this.pool.u8(groupCount);
    this.nodeDirty = this.pool.u8(n);
    this.groupNodes = [];
    for (let g = 0; g < groupCount; g++) {
      const list: number[] = [];
      for (let i = 0; i < n; i++) {
        const ng = nodeGroup[i];
        // DeformGroup.Body (0) includes welded outer flank/fender nodes (SideL=7, SideR=8)
        // and engine block nodes (NODE_ENGINE=251) so unibody shells and 3D engine assemblies deform seamlessly.
        if (ng === g || (g === 0 && (ng === 7 || ng === 8 || ng === 251))) list.push(i);
      }
      const arr = this.pool.u16(list.length);
      arr.set(list);
      this.groupNodes.push(arr);
    }
    // Choose the two neighbours spanning the widest angle for each node frame,
    // STRICTLY preferring same-group neighbours so intact fender/body nodes never build frames from detachable doors/bumpers.
    const sameFrameGroup = (gi: number, gj: number): boolean => {
      if (gi === gj) return true;
      const isWelded = (g: number) => g === 0 || g === 7 || g === 8;
      return isWelded(gi) && isWelded(gj);
    };
    for (let i = 0; i < n; i++) {
      let bestA = -1, bestB = -1, best = 0;
      const nb = neighbours[i];
      const gi = nodeGroup[i];
      for (let pass = 0; pass < 2 && bestA < 0; pass++) {
        for (let p = 0; p < nb.length; p++) {
          const a = nb[p];
          if (pass === 0 && !sameFrameGroup(gi, nodeGroup[a])) continue;
          for (let q = p + 1; q < nb.length; q++) {
            const b = nb[q];
            if (pass === 0 && !sameFrameGroup(gi, nodeGroup[b])) continue;
            const ax = restLocal[a * 3] - restLocal[i * 3], ay = restLocal[a * 3 + 1] - restLocal[i * 3 + 1], az = restLocal[a * 3 + 2] - restLocal[i * 3 + 2];
            const bx = restLocal[b * 3] - restLocal[i * 3], by = restLocal[b * 3 + 1] - restLocal[i * 3 + 1], bz = restLocal[b * 3 + 2] - restLocal[i * 3 + 2];
            const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
            if (la < 1e-4 || lb < 1e-4) continue;
            const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
            const s = Math.hypot(cx, cy, cz) / (la * lb);
            const score = s / Math.sqrt(la * lb + 0.05);
            if (score > best) { best = score; bestA = a; bestB = b; }
          }
        }
      }
      this.frameA[i] = bestA; this.frameB[i] = bestB;
    }
    for (let i = 0; i < n * 3; i++) this.skinnedLocal[i] = restLocal[i];
    this.computeFrames(this.skinnedLocal, this.restFrames);
    this.frames.set(this.restFrames);
  }

  /** Build an orthonormal frame per node from its two reference neighbours, with anti-inversion & detached-neighbour guards. */
  computeFrames(local: Float32Array, out: Float32Array, nodeDetached?: Uint8Array): void {
    const isRest = out === this.restFrames;
    const R0 = this.restFrames;
    for (let i = 0; i < this.nodeCount; i++) {
      const o = i * 9;
      const a = this.frameA[i], b = this.frameB[i];
      if (a < 0) { out[o] = 1; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 0; out[o + 4] = 1; out[o + 5] = 0; out[o + 6] = 0; out[o + 7] = 0; out[o + 8] = 1; continue; }
      if (!isRest && nodeDetached && (nodeDetached[a] !== nodeDetached[i] || nodeDetached[b] !== nodeDetached[i])) {
        this.copyRest(i, out);
        continue;
      }
      const px = local[i * 3], py = local[i * 3 + 1], pz = local[i * 3 + 2];
      let e1x = local[a * 3] - px, e1y = local[a * 3 + 1] - py, e1z = local[a * 3 + 2] - pz;
      let l = Math.sqrt(e1x * e1x + e1y * e1y + e1z * e1z);
      if (l < 1e-5) { this.copyRest(i, out); continue; }
      e1x /= l; e1y /= l; e1z /= l;

      if (!isRest) {
        const dot1 = e1x * R0[o] + e1y * R0[o + 1] + e1z * R0[o + 2];
        if (dot1 < 0.25) {
          // Prevent primary axis reversal under extreme axial fold
          e1x = e1x * 0.35 + R0[o] * 0.65;
          e1y = e1y * 0.35 + R0[o + 1] * 0.65;
          e1z = e1z * 0.35 + R0[o + 2] * 0.65;
          const l1 = Math.sqrt(e1x * e1x + e1y * e1y + e1z * e1z) || 1;
          e1x /= l1; e1y /= l1; e1z /= l1;
        }
      }

      let bx = local[b * 3] - px, by = local[b * 3 + 1] - py, bz = local[b * 3 + 2] - pz;
      const d = bx * e1x + by * e1y + bz * e1z;
      bx -= d * e1x; by -= d * e1y; bz -= d * e1z;
      l = Math.sqrt(bx * bx + by * by + bz * bz);
      if (l < 1e-4) {
        if (isRest) { this.copyRest(i, out); continue; }
        bx = R0[o + 3]; by = R0[o + 4]; bz = R0[o + 5];
        const dr = bx * e1x + by * e1y + bz * e1z;
        bx -= dr * e1x; by -= dr * e1y; bz -= dr * e1z;
        l = Math.sqrt(bx * bx + by * by + bz * bz);
        if (l < 1e-5) { this.copyRest(i, out); continue; }
      }
      bx /= l; by /= l; bz /= l;

      if (!isRest) {
        const dot2 = bx * R0[o + 3] + by * R0[o + 4] + bz * R0[o + 5];
        let e3x = e1y * bz - e1z * by, e3y = e1z * bx - e1x * bz, e3z = e1x * by - e1y * bx;
        const dot3 = e3x * R0[o + 6] + e3y * R0[o + 7] + e3z * R0[o + 8];
        if (dot2 < 0.25 || dot3 < 0.25) {
          // Neighbor triangle flattened or crossed colinearity: re-anchor e2 to rest frame so the panel never flips upside-down
          bx = R0[o + 3]; by = R0[o + 4]; bz = R0[o + 5];
          const dr = bx * e1x + by * e1y + bz * e1z;
          bx -= dr * e1x; by -= dr * e1y; bz -= dr * e1z;
          const l2 = Math.sqrt(bx * bx + by * by + bz * bz);
          if (l2 < 1e-5) { this.copyRest(i, out); continue; }
          bx /= l2; by /= l2; bz /= l2;
        }
      }

      out[o] = e1x; out[o + 1] = e1y; out[o + 2] = e1z;
      out[o + 3] = bx; out[o + 4] = by; out[o + 5] = bz;
      out[o + 6] = e1y * bz - e1z * by; out[o + 7] = e1z * bx - e1x * bz; out[o + 8] = e1x * by - e1y * bx;
    }
  }

  private copyRest(i: number, out: Float32Array): void {
    const o = i * 9;
    if (out === this.restFrames) {
      out[o] = 1; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 0; out[o + 4] = 1; out[o + 5] = 0; out[o + 6] = 0; out[o + 7] = 0; out[o + 8] = 1;
    } else {
      for (let k = 0; k < 9; k++) out[o + k] = this.restFrames[o + k];
    }
  }

  /** Bind a mesh (positions already in car-local rest space) to a deform group. */
  bind(mesh: Mesh, group: number, restLocal: Float32Array, transient = false): DeformBinding {
    const geo = mesh.geometry as BufferGeometry;
    ensurePlainAttributes(geo);
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const posAttr = geo.getAttribute('position') as BufferAttribute;
    const nrmAttr = geo.getAttribute('normal') as BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const nrm = nrmAttr.array as Float32Array;
    const vertCount = posAttr.count;
    this.totalVehicleVerts += vertCount;
    const P = this.pool;

    // Weld coincident vertices (seams, flat-shaded duplicates) using a 48-bit packed integer key (zero string heap allocations)
    const vertToUnique = P.u32(vertCount);
    const map = new Map<number, number>();
    const uniqueTemp = new Float32Array(vertCount * 3);
    let uniqueCount = 0;
    for (let v = 0; v < vertCount; v++) {
      const vx = pos[v * 3], vy = pos[v * 3 + 1], vz = pos[v * 3 + 2];
      const ix = (Math.round(vx * 2000) + 32768) & 0xffff;
      const iy = (Math.round(vy * 2000) + 32768) & 0xffff;
      const iz = (Math.round(vz * 2000) + 32768) & 0xffff;
      const key = ix + iy * 65536 + iz * 4294967296;
      let u = map.get(key);
      if (u === undefined) {
        u = uniqueCount++;
        map.set(key, u);
        const u3 = u * 3;
        uniqueTemp[u3] = vx;
        uniqueTemp[u3 + 1] = vy;
        uniqueTemp[u3 + 2] = vz;
      }
      vertToUnique[v] = u;
    }
    const uniqueRest = P.f32(uniqueCount * 3);
    uniqueRest.set(uniqueTemp.subarray(0, uniqueCount * 3));

    // Precompute & cache top-4 node indices, weights, and rest-frame offsets using O(V) 3D spatial grid hashing
    const nodesIdx = P.u16(uniqueCount * 4);
    const weights = P.f32(uniqueCount * 4);
    const offsets = P.f32(uniqueCount * 12);
    // Strict group isolation: each DeformGroup (especially Hood) binds exclusively to its own group's nodes
    const candidates = this.groupNodes[group].length >= 1 ? this.groupNodes[group] : this.groupNodes[0];
    const bestD = new Float64Array(5);
    const bestI = new Int32Array(5);
    const R0 = this.restFrames;
    const usedSet = new Set<number>();

    // Build compact 3D spatial hash grid over candidate nodes for O(1) per-vertex nearest-node queries
    const useGrid = candidates.length > 8;
    const invCell = 1 / 0.72;
    const grid = useGrid ? new Map<number, number[]>() : null;
    if (grid) {
      for (let c = 0; c < candidates.length; c++) {
        const ni = candidates[c];
        const cx = (Math.floor(restLocal[ni * 3] * invCell) + 512) & 0x3ff;
        const cy = (Math.floor(restLocal[ni * 3 + 1] * invCell) + 512) & 0x3ff;
        const cz = (Math.floor(restLocal[ni * 3 + 2] * invCell) + 512) & 0x3ff;
        const gKey = cx + cy * 1024 + cz * 1048576;
        let cell = grid.get(gKey);
        if (!cell) { cell = []; grid.set(gKey, cell); }
        cell.push(ni);
      }
    }

    for (let u = 0; u < uniqueCount; u++) {
      const x = uniqueRest[u * 3], y = uniqueRest[u * 3 + 1], z = uniqueRest[u * 3 + 2];
      bestD[0] = bestD[1] = bestD[2] = bestD[3] = bestD[4] = Infinity;
      bestI[0] = bestI[1] = bestI[2] = bestI[3] = bestI[4] = -1;

      let found = 0;
      if (grid) {
        const bx = Math.floor(x * invCell) + 512;
        const by = Math.floor(y * invCell) + 512;
        const bz = Math.floor(z * invCell) + 512;
        // Ring 1 (3x3x3 neighborhood)
        for (let ox = -1; ox <= 1; ox++) {
          const cx = (bx + ox) & 0x3ff;
          for (let oy = -1; oy <= 1; oy++) {
            const cy = ((by + oy) & 0x3ff) * 1024;
            for (let oz = -1; oz <= 1; oz++) {
              const cell = grid.get(cx + cy + ((bz + oz) & 0x3ff) * 1048576);
              if (!cell) continue;
              for (let m = 0; m < cell.length; m++) {
                const ni = cell[m];
                const dx = restLocal[ni * 3] - x, dy = restLocal[ni * 3 + 1] - y, dz = restLocal[ni * 3 + 2] - z;
                const d = dx * dx + dy * dy + dz * dz;
                found++;
                if (d >= bestD[4]) continue;
                let k = 4;
                while (k > 0 && bestD[k - 1] > d) { bestD[k] = bestD[k - 1]; bestI[k] = bestI[k - 1]; k--; }
                bestD[k] = d; bestI[k] = ni;
              }
            }
          }
        }
        // Adaptive Ring 2 expansion (outer shell of 5x5x5) if fewer than 5 nodes in Ring 1
        if (found < 5) {
          for (let ox = -2; ox <= 2; ox++) {
            const cx = (bx + ox) & 0x3ff;
            for (let oy = -2; oy <= 2; oy++) {
              const cy = ((by + oy) & 0x3ff) * 1024;
              for (let oz = -2; oz <= 2; oz++) {
                if (Math.abs(ox) <= 1 && Math.abs(oy) <= 1 && Math.abs(oz) <= 1) continue;
                const cell = grid.get(cx + cy + ((bz + oz) & 0x3ff) * 1048576);
                if (!cell) continue;
                for (let m = 0; m < cell.length; m++) {
                  const ni = cell[m];
                  const dx = restLocal[ni * 3] - x, dy = restLocal[ni * 3 + 1] - y, dz = restLocal[ni * 3 + 2] - z;
                  const d = dx * dx + dy * dy + dz * dz;
                  found++;
                  if (d >= bestD[4]) continue;
                  let k = 4;
                  while (k > 0 && bestD[k - 1] > d) { bestD[k] = bestD[k - 1]; bestI[k] = bestI[k - 1]; k--; }
                  bestD[k] = d; bestI[k] = ni;
                }
              }
            }
          }
        }
      }
      if (found < 5) {
        bestD[0] = bestD[1] = bestD[2] = bestD[3] = bestD[4] = Infinity;
        bestI[0] = bestI[1] = bestI[2] = bestI[3] = bestI[4] = -1;
        for (let c = 0; c < candidates.length; c++) {
          const ni = candidates[c];
          const dx = restLocal[ni * 3] - x, dy = restLocal[ni * 3 + 1] - y, dz = restLocal[ni * 3 + 2] - z;
          const d = dx * dx + dy * dy + dz * dz;
          if (d >= bestD[4]) continue;
          let k = 4;
          while (k > 0 && bestD[k - 1] > d) { bestD[k] = bestD[k - 1]; bestI[k] = bestI[k - 1]; k--; }
          bestD[k] = d; bestI[k] = ni;
        }
      }
      // Convert squared distances of top-5 to Euclidean distances
      for (let k = 0; k < 5; k++) if (Number.isFinite(bestD[k])) bestD[k] = Math.sqrt(bestD[k]);

      const R = Number.isFinite(bestD[4]) ? bestD[4] : (Number.isFinite(bestD[3]) ? bestD[3] * 1.5 + 0.05 : 1);
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        if (bestI[k] < 0) { weights[u * 4 + k] = 0; nodesIdx[u * 4 + k] = bestI[0] < 0 ? 0 : bestI[0]; continue; }
        const d = Math.max(bestD[k], 1e-4);
        const w = Math.pow(Math.max(0, R - d) / (R * d), 2) + 1e-9;
        weights[u * 4 + k] = w; nodesIdx[u * 4 + k] = bestI[k]; sum += w;
      }
      for (let k = 0; k < 4; k++) {
        weights[u * 4 + k] /= sum;
        const ni = nodesIdx[u * 4 + k];
        if (weights[u * 4 + k] > 0) usedSet.add(ni);
        const ox = x - restLocal[ni * 3], oy = y - restLocal[ni * 3 + 1], oz = z - restLocal[ni * 3 + 2];
        const f = ni * 9;
        offsets[u * 12 + k * 3] = R0[f] * ox + R0[f + 1] * oy + R0[f + 2] * oz;
        offsets[u * 12 + k * 3 + 1] = R0[f + 3] * ox + R0[f + 4] * oy + R0[f + 5] * oz;
        offsets[u * 12 + k * 3 + 2] = R0[f + 6] * ox + R0[f + 7] * oy + R0[f + 8] * oz;
      }
    }

    const usedArr = Array.from(usedSet);
    const usedNodes = P.u16(usedArr.length);
    usedNodes.set(usedArr);

    // Precompute per-vertex rest normal in its dominant bound node's rest frame (orthonormal)
    const normalOffsets = P.f32(vertCount * 3);
    for (let v = 0; v < vertCount; v++) {
      const u = vertToUnique[v];
      const nx = nrm[v * 3], ny = nrm[v * 3 + 1], nz = nrm[v * 3 + 2];
      const f = nodesIdx[u * 4] * 9;
      normalOffsets[v * 3] = R0[f] * nx + R0[f + 1] * ny + R0[f + 2] * nz;
      normalOffsets[v * 3 + 1] = R0[f + 3] * nx + R0[f + 4] * ny + R0[f + 5] * nz;
      normalOffsets[v * 3 + 2] = R0[f + 6] * nx + R0[f + 7] * ny + R0[f + 8] * nz;
    }

    // Only build fixed-stride Laplacian neighbor table when uniqueCount <= 15,000
    let fixedAdj: Int32Array = EMPTY_I32;
    let fixedDeg: Uint8Array = EMPTY_U8;
    let smoothIterations = 0;

    if (uniqueCount <= 12000) {
      fixedAdj = P.i32(uniqueCount * MAX_NEIGHBORS);
      fixedAdj.fill(-1);
      fixedDeg = P.u8(uniqueCount);
      const index = geo.getIndex();
      const triCount = index ? Math.floor(index.count / 3) : Math.floor(vertCount / 3);
      for (let t = 0; t < triCount; t++) {
        const a = vertToUnique[index ? index.getX(t * 3) : t * 3];
        const b = vertToUnique[index ? index.getX(t * 3 + 1) : t * 3 + 1];
        const c = vertToUnique[index ? index.getX(t * 3 + 2) : t * 3 + 2];
        MeshDeformer.addNeighborEdge(fixedAdj, fixedDeg, a, b);
        MeshDeformer.addNeighborEdge(fixedAdj, fixedDeg, b, a);
        MeshDeformer.addNeighborEdge(fixedAdj, fixedDeg, b, c);
        MeshDeformer.addNeighborEdge(fixedAdj, fixedDeg, c, b);
        MeshDeformer.addNeighborEdge(fixedAdj, fixedDeg, a, c);
        MeshDeformer.addNeighborEdge(fixedAdj, fixedDeg, c, a);
      }
      smoothIterations = 1;
    }

    // If total vehicle vertices exceed 15,000 (imported .glb), use fast analytical+local crease normals
    // while preserving per-submesh same-group inverse-distance Laplacian smoothing for panels <= 12,000 unique verts
    if (this.totalVehicleVerts > 15000) {
      for (const prev of this.bindings) {
        prev.fastAnalyticalNormals = true;
      }
    }

    const restPos = P.f32(vertCount * 3); restPos.set(pos);
    const restNormal = P.f32(vertCount * 3); restNormal.set(nrm);
    posAttr.setUsage(35048); // DynamicDrawUsage
    nrmAttr.setUsage(35048);
    MeshDeformer.padBounds(geo);

    const triU = this.buildTriUniqueTable(geo, vertToUnique, vertCount);

    const binding: DeformBinding = {
      mesh,
      group,
      vertCount,
      uniqueCount,
      vertToUnique,
      restPos,
      restNormal,
      uniqueRest,
      nodes: nodesIdx,
      weights,
      offsets,
      normalOffsets,
      usedNodes,
      uniqueDirty: P.u8(uniqueCount),
      fixedAdj,
      fixedDeg,
      pos: P.f32(uniqueCount * 3),
      disp: P.f32(uniqueCount * 3),
      disp2: P.f32(uniqueCount * 3),
      triU,
      uniqueNrm: P.f32(uniqueCount * 3),
      uniqueCrease: P.f32(uniqueCount),
      hasCreaseNormals: false,
      maxDeformSq: 0,
      smoothIterations,
      fastAnalyticalNormals: this.totalVehicleVerts > 15000 || vertCount > 3500,
      transient,
      fullUploadPendingPos: false,
      fullUploadPendingNrm: false,
    };
    this.bindings.push(binding);
    return binding;
  }

  private buildTriUniqueTable(geo: BufferGeometry, vertToUnique: Uint32Array, vertCount: number): Uint32Array {
    const index = geo.getIndex();
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(vertCount / 3);
    const triU = this.pool.u32(triCount * 3);
    if (index) {
      const idxArr = index.array;
      for (let t = 0; t < triCount; t++) {
        const t3 = t * 3;
        triU[t3] = vertToUnique[idxArr[t3]];
        triU[t3 + 1] = vertToUnique[idxArr[t3 + 1]];
        triU[t3 + 2] = vertToUnique[idxArr[t3 + 2]];
      }
    } else {
      for (let t = 0; t < triCount; t++) {
        const t3 = t * 3;
        triU[t3] = vertToUnique[t3];
        triU[t3 + 1] = vertToUnique[t3 + 1];
        triU[t3 + 2] = vertToUnique[t3 + 2];
      }
    }
    return triU;
  }

  getRestFrames(): Float32Array {
    return this.restFrames;
  }

  getGroupNodes(): Uint16Array[] {
    return this.groupNodes;
  }

  /**
   * Hydrates a DeformBinding directly from precomputed TypedArrays (either from the
   * IndexedDB binary cache or from skinningWorker.ts via Transferable buffers),
   * skipping all vertex welding, spatial hashing, and adjacency construction on the main thread.
   */
  bindPrecomputed(mesh: Mesh, data: PrecomputedBindingData): DeformBinding {
    const geo = mesh.geometry as BufferGeometry;
    ensurePlainAttributes(geo);
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const posAttr = geo.getAttribute('position') as BufferAttribute;
    const nrmAttr = geo.getAttribute('normal') as BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const nrm = nrmAttr.array as Float32Array;
    const vertCount = posAttr.count;
    this.totalVehicleVerts += vertCount;
    const P = this.pool;

    const restPos = P.f32(vertCount * 3); restPos.set(pos);
    const restNormal = P.f32(vertCount * 3); restNormal.set(nrm);
    posAttr.setUsage(35048);
    nrmAttr.setUsage(35048);
    MeshDeformer.padBounds(geo);
    const triU = this.buildTriUniqueTable(geo, data.vertToUnique, vertCount);

    const binding: DeformBinding = {
      mesh,
      group: data.group,
      vertCount,
      uniqueCount: data.uniqueCount,
      vertToUnique: data.vertToUnique,
      restPos,
      restNormal,
      uniqueRest: data.uniqueRest,
      nodes: data.nodes,
      weights: data.weights,
      offsets: data.offsets,
      normalOffsets: data.normalOffsets,
      usedNodes: data.usedNodes,
      uniqueDirty: P.u8(data.uniqueCount),
      fixedAdj: data.fixedAdj.length > 0 ? data.fixedAdj : EMPTY_I32,
      fixedDeg: data.fixedDeg.length > 0 ? data.fixedDeg : EMPTY_U8,
      pos: P.f32(data.uniqueCount * 3),
      disp: P.f32(data.uniqueCount * 3),
      disp2: P.f32(data.uniqueCount * 3),
      triU,
      uniqueNrm: P.f32(data.uniqueCount * 3),
      uniqueCrease: P.f32(data.uniqueCount),
      hasCreaseNormals: false,
      maxDeformSq: 0,
      smoothIterations: data.smoothIterations,
      fastAnalyticalNormals: data.fastAnalyticalNormals,
      fullUploadPendingPos: false,
      fullUploadPendingNrm: false,
    };
    this.bindings.push(binding);
    return binding;
  }

  /** Removes a dynamic/transient mesh binding (e.g. when swapping body kits or spoilers). */
  unbind(mesh: Mesh): void {
    for (let i = this.bindings.length - 1; i >= 0; i--) {
      if (this.bindings[i].mesh === mesh) {
        this.totalVehicleVerts = Math.max(0, this.totalVehicleVerts - this.bindings[i].vertCount);
        this.bindings.splice(i, 1);
      }
    }
  }

  /** Exports precomputed typed arrays for saving into IndexedDB (`FlexWebMeshCache`). */
  exportBindingsForCache(): PrecomputedBindingData[] {
    return this.bindings.filter((b) => !b.transient).map((b) => ({
      group: b.group,
      vertCount: b.vertCount,
      uniqueCount: b.uniqueCount,
      vertToUnique: b.vertToUnique,
      uniqueRest: b.uniqueRest,
      nodes: b.nodes,
      weights: b.weights,
      offsets: b.offsets,
      normalOffsets: b.normalOffsets,
      usedNodes: b.usedNodes,
      fixedAdj: b.fixedAdj,
      fixedDeg: b.fixedDeg,
      smoothIterations: b.smoothIterations,
      fastAnalyticalNormals: b.fastAnalyticalNormals,
    }));
  }

  private static addNeighborEdge(fixedAdj: Int32Array, fixedDeg: Uint8Array, a: number, b: number): void {
    if (a === b) return;
    const deg = fixedDeg[a];
    if (deg >= MAX_NEIGHBORS) return;
    const base = a * MAX_NEIGHBORS;
    for (let k = 0; k < deg; k++) if (fixedAdj[base + k] === b) return;
    fixedAdj[base + deg] = b;
    fixedDeg[a] = deg + 1;
  }

  markAllDirty(): void {
    this.groupDirty.fill(1);
    this.nodeDirty.fill(1);
  }

  /** Pre-warm V8 JIT on the skinning loop at vehicle load time so the first crash impact frame never stalls. */
  warmup(): void {
    this.markAllDirty();
    this.update(this.skinnedLocal);
    if (this.nodeCount > 1) {
      this.groupDirty.fill(1);
      this.nodeDirty.fill(0);
      this.nodeDirty[0] = 1;
      this.update(this.skinnedLocal);
    }
  }

  /**
   * Re-skin every group/sub-mesh whose bound nodes moved. `local` holds interpolated
   * node positions in body space (3 per node). Runs at most once per rendered frame.
   */
  update(local: Float32Array, nodeDetached?: Uint8Array): void {
    const eps = this.dirtyEpsilon;
    let any = 0;
    for (let g = 0; g < this.groupNodes.length; g++) {
      const list = this.groupNodes[g];
      let grpMoved = this.groupDirty[g];
      for (let k = 0; k < list.length; k++) {
        const ni = list[k];
        const i = ni * 3;
        if (
          this.nodeDirty[ni] ||
          Math.abs(local[i] - this.skinnedLocal[i]) > eps ||
          Math.abs(local[i + 1] - this.skinnedLocal[i + 1]) > eps ||
          Math.abs(local[i + 2] - this.skinnedLocal[i + 2]) > eps
        ) {
          this.nodeDirty[ni] = 1;
          grpMoved = 1;
          this.skinnedLocal[i] = local[i];
          this.skinnedLocal[i + 1] = local[i + 1];
          this.skinnedLocal[i + 2] = local[i + 2];
        } else {
          this.nodeDirty[ni] = 0;
        }
      }
      this.groupDirty[g] = grpMoved;
      any |= grpMoved;
    }
    this.lastSkinnedVerts = 0;
    this.hasDeformedThisFrame = false;
    if (!any) return;

    this.computeFrames(local, this.frames, nodeDetached);
    const F = this.frames;
    const nDirty = this.nodeDirty;

    for (let b = 0; b < this.bindings.length; b++) {
      const B = this.bindings[b];
      if (!this.groupDirty[B.group]) continue;

      const used = B.usedNodes;
      let meshMoved = 0;
      for (let i = 0; i < used.length; i++) {
        if (nDirty[used[i]]) { meshMoved = 1; break; }
      }
      if (!meshMoved) continue;

      if (B.fastAnalyticalNormals) {
        this.lastSkinnedVerts += this.skinBindingFast(B, local, F, nDirty, nodeDetached);
      } else {
        this.lastSkinnedVerts += this.skinBindingSmooth(B, local, F, nodeDetached);
      }
    }

    this.groupDirty.fill(0);
    this.nodeDirty.fill(0);
  }

  lowQualityNormals = false;
  hasDeformedThisFrame = false;
  dirtyBounds = false;
  private normalFrameCounter = 0;

  /**
   * Dedicated monomorphic TurboFan hot path for high-poly .glb meshes:
   * - Updates deformed vertex positions via 4-node frame skinning.
   * - Locally recomputes exact triangle face normals (`computeVertexNormals` targeted ONLY at
   *   affected deformed triangles) and blends them into crumpled regions so every dent, buckle,
   *   and metallic fold catches directional & sky light realistically at 60 FPS.
   */
  private skinBindingFast(B: DeformBinding, local: Float32Array, F: Float32Array, nDirty: Uint8Array, nodeDetached?: Uint8Array): number {
    const nodes = B.nodes, weights = B.weights, offsets = B.offsets;
    const disp = B.disp, uniqueRest = B.uniqueRest, uniqueDirty = B.uniqueDirty;
    const restLocal = this.restLocalRef;
    const crease = B.uniqueCrease;
    const uCount = B.uniqueCount;
    let dirtyUniqueCount = 0;
    let maxD2 = B.maxDeformSq;
    let maxFrameDeltaSq = 0;
    const MAX_NODE_DIVERGENCE_SQ = 0.72 * 0.72;
    const MAX_ATTACHED_DISP = 1.65;
    const MAX_ATTACHED_DISP_SQ = MAX_ATTACHED_DISP * MAX_ATTACHED_DISP;

    for (let u = 0; u < uCount; u++) {
      const u4 = u * 4;
      const n0 = nodes[u4], n1 = nodes[u4 + 1], n2 = nodes[u4 + 2], n3 = nodes[u4 + 3];
      const isDirty = nDirty[n0] | nDirty[n1] | nDirty[n2] | nDirty[n3];
      uniqueDirty[u] = isDirty;
      if (isDirty === 0) continue;
      dirtyUniqueCount++;

      const u12 = u * 12;
      const det0 = nodeDetached ? nodeDetached[n0] : 0;
      const n03 = n0 * 3;
      const d0x = local[n03] - restLocal[n03];
      const d0y = local[n03 + 1] - restLocal[n03 + 1];
      const d0z = local[n03 + 2] - restLocal[n03 + 2];

      let w0 = weights[u4];
      let w1 = weights[u4 + 1];
      let w2 = weights[u4 + 2];
      let w3 = weights[u4 + 3];

      // Sever deformation weights from any detached or torn-away neighbour node so vertices never stretch across panel seams
      if (w1 > 0) {
        const n13 = n1 * 3;
        const rdx = (local[n13] - restLocal[n13]) - d0x;
        const rdy = (local[n13 + 1] - restLocal[n13 + 1]) - d0y;
        const rdz = (local[n13 + 2] - restLocal[n13 + 2]) - d0z;
        if ((nodeDetached && nodeDetached[n1] !== det0) || (rdx * rdx + rdy * rdy + rdz * rdz > MAX_NODE_DIVERGENCE_SQ)) w1 = 0;
      }
      if (w2 > 0) {
        const n23 = n2 * 3;
        const rdx = (local[n23] - restLocal[n23]) - d0x;
        const rdy = (local[n23 + 1] - restLocal[n23 + 1]) - d0y;
        const rdz = (local[n23 + 2] - restLocal[n23 + 2]) - d0z;
        if ((nodeDetached && nodeDetached[n2] !== det0) || (rdx * rdx + rdy * rdy + rdz * rdz > MAX_NODE_DIVERGENCE_SQ)) w2 = 0;
      }
      if (w3 > 0) {
        const n33 = n3 * 3;
        const rdx = (local[n33] - restLocal[n33]) - d0x;
        const rdy = (local[n33 + 1] - restLocal[n33 + 1]) - d0y;
        const rdz = (local[n33 + 2] - restLocal[n33 + 2]) - d0z;
        if ((nodeDetached && nodeDetached[n3] !== det0) || (rdx * rdx + rdy * rdy + rdz * rdz > MAX_NODE_DIVERGENCE_SQ)) w3 = 0;
      }
      const wSum = w0 + w1 + w2 + w3;
      const wInv = wSum > 1e-6 ? 1 / wSum : 1;
      w0 *= wInv; w1 *= wInv; w2 *= wInv; w3 *= wInv;

      let x = 0, y = 0, z = 0;
      if (w0 > 0) {
        const f = n0 * 9;
        const ox = offsets[u12], oy = offsets[u12 + 1], oz = offsets[u12 + 2];
        x += w0 * (local[n03] + F[f] * ox + F[f + 3] * oy + F[f + 6] * oz);
        y += w0 * (local[n03 + 1] + F[f + 1] * ox + F[f + 4] * oy + F[f + 7] * oz);
        z += w0 * (local[n03 + 2] + F[f + 2] * ox + F[f + 5] * oy + F[f + 8] * oz);
      }
      if (w1 > 0) {
        const f = n1 * 9, ni3 = n1 * 3;
        const ox = offsets[u12 + 3], oy = offsets[u12 + 4], oz = offsets[u12 + 5];
        x += w1 * (local[ni3] + F[f] * ox + F[f + 3] * oy + F[f + 6] * oz);
        y += w1 * (local[ni3 + 1] + F[f + 1] * ox + F[f + 4] * oy + F[f + 7] * oz);
        z += w1 * (local[ni3 + 2] + F[f + 2] * ox + F[f + 5] * oy + F[f + 8] * oz);
      }
      if (w2 > 0) {
        const f = n2 * 9, ni3 = n2 * 3;
        const ox = offsets[u12 + 6], oy = offsets[u12 + 7], oz = offsets[u12 + 8];
        x += w2 * (local[ni3] + F[f] * ox + F[f + 3] * oy + F[f + 6] * oz);
        y += w2 * (local[ni3 + 1] + F[f + 1] * ox + F[f + 4] * oy + F[f + 7] * oz);
        z += w2 * (local[ni3 + 2] + F[f + 2] * ox + F[f + 5] * oy + F[f + 8] * oz);
      }
      if (w3 > 0) {
        const f = n3 * 9, ni3 = n3 * 3;
        const ox = offsets[u12 + 9], oy = offsets[u12 + 10], oz = offsets[u12 + 11];
        x += w3 * (local[ni3] + F[f] * ox + F[f + 3] * oy + F[f + 6] * oz);
        y += w3 * (local[ni3 + 1] + F[f + 1] * ox + F[f + 4] * oy + F[f + 7] * oz);
        z += w3 * (local[ni3 + 2] + F[f + 2] * ox + F[f + 5] * oy + F[f + 8] * oz);
      }

      const u3 = u * 3;
      let dx = Number.isFinite(x) ? x - uniqueRest[u3] : disp[u3];
      let dy = Number.isFinite(y) ? y - uniqueRest[u3 + 1] : disp[u3 + 1];
      let dz = Number.isFinite(z) ? z - uniqueRest[u3 + 2] : disp[u3 + 2];
      let d2 = dx * dx + dy * dy + dz * dz;
      // Clamp maximum attached vertex displacement to prevent extreme-impact mesh spiking
      if (det0 === 0 && d2 > MAX_ATTACHED_DISP_SQ) {
        const sc = MAX_ATTACHED_DISP / Math.sqrt(d2);
        dx *= sc; dy *= sc; dz *= sc;
        d2 = MAX_ATTACHED_DISP_SQ;
      }
      const ddx = dx - disp[u3];
      const ddy = dy - disp[u3 + 1];
      const ddz = dz - disp[u3 + 2];
      const fd2 = ddx * ddx + ddy * ddy + ddz * ddz;
      if (fd2 > maxFrameDeltaSq) maxFrameDeltaSq = fd2;
      disp[u3] = dx;
      disp[u3 + 1] = dy;
      disp[u3 + 2] = dz;
      if (d2 > maxD2) maxD2 = d2;
      // Activate geometric crease normal blending once vertex displacement exceeds ~1.8 cm
      crease[u] = d2 > 0.00032 ? Math.min(0.88, (Math.sqrt(d2) - 0.018) * 7.5) : 0;
    }

    B.maxDeformSq = maxD2;
    // Skip GPU vertex buffer upload & normal recomputation if actual frame strain <= 0.001 m (1e-6 sq)
    if (dirtyUniqueCount === 0 || maxFrameDeltaSq <= 1e-6) return 0;

    // Inverse-distance Laplacian smoothing strictly within this same body sub-mesh group (only on deformed vertices)
    if (B.smoothIterations > 0 && B.fixedAdj.length > 0 && maxD2 > 0.00032) {
      const lam = this.laplacianLambda * 0.65;
      const adj = B.fixedAdj;
      const degArr = B.fixedDeg;
      const disp2 = B.disp2;
      for (let u = 0; u < uCount; u++) {
        const u3 = u * 3;
        if (!uniqueDirty[u] || crease[u] <= 0) {
          disp2[u3] = disp[u3]; disp2[u3 + 1] = disp[u3 + 1]; disp2[u3 + 2] = disp[u3 + 2];
          continue;
        }
        const deg = degArr[u];
        if (deg === 0) {
          disp2[u3] = disp[u3]; disp2[u3 + 1] = disp[u3 + 1]; disp2[u3 + 2] = disp[u3 + 2];
          continue;
        }
        const rx = uniqueRest[u3], ry = uniqueRest[u3 + 1], rz = uniqueRest[u3 + 2];
        let ax = 0, ay = 0, az = 0, wTot = 0;
        const base = u * MAX_NEIGHBORS;
        for (let q = 0; q < deg; q++) {
          const nb = adj[base + q] * 3;
          const edx = uniqueRest[nb] - rx, edy = uniqueRest[nb + 1] - ry, edz = uniqueRest[nb + 2] - rz;
          const invD = 1 / (Math.sqrt(edx * edx + edy * edy + edz * edz) + 0.025);
          ax += disp[nb] * invD;
          ay += disp[nb + 1] * invD;
          az += disp[nb + 2] * invD;
          wTot += invD;
        }
        if (wTot > 0) {
          const invW = 1 / wTot;
          disp2[u3] = disp[u3] * (1 - lam) + ax * invW * lam;
          disp2[u3 + 1] = disp[u3 + 1] * (1 - lam) + ay * invW * lam;
          disp2[u3 + 2] = disp[u3 + 2] * (1 - lam) + az * invW * lam;
        } else {
          disp2[u3] = disp[u3]; disp2[u3 + 1] = disp[u3 + 1]; disp2[u3 + 2] = disp[u3 + 2];
        }
      }
      for (let u = 0; u < uCount; u++) {
        if (!uniqueDirty[u] || crease[u] <= 0) continue;
        const u3 = u * 3;
        disp[u3] = disp2[u3]; disp[u3 + 1] = disp2[u3 + 1]; disp[u3 + 2] = disp2[u3 + 2];
      }
    }
    // >2 cm of vertex motion in one frame: enough that a stationary
    // car's shadow silhouette is visibly stale (see EngineCore).
    if (maxFrameDeltaSq > 0.0004) this.hasDeformedThisFrame = true;
    this.dirtyBounds = true;

    // Targeted local computeVertexNormals strictly on triangles touching deformed vertices.
    // Throttle high-poly GLB meshes (e.g. BMW M4 hood/body) so active crash frames never stall the CPU;
    // intermediate frames still rotate analytical normals smoothly at full 60 FPS.
    const triLen = B.triU.length;
    const normalStride = this.lowQualityNormals ? (triLen > 18000 ? 4 : 2) : (triLen > 18000 ? 3 : 1);
    const allowNormalsThisFrame = normalStride <= 1 || ((++this.normalFrameCounter % normalStride) === 0);
    const recomputeLocalNormals = allowNormalsThisFrame && maxD2 > 0.00032 && maxFrameDeltaSq > 2e-5 && triLen > 0;
    const uNrm = B.uniqueNrm;
    if (recomputeLocalNormals) {
      let minCreaseU = uCount, maxCreaseU = -1;
      for (let u = 0; u < uCount; u++) {
        if (crease[u] > 0) {
          if (u < minCreaseU) minCreaseU = u;
          if (u > maxCreaseU) maxCreaseU = u;
          const u3 = u * 3;
          uNrm[u3] = 0; uNrm[u3 + 1] = 0; uNrm[u3 + 2] = 0;
        }
      }
      if (maxCreaseU >= minCreaseU) {
        const triU = B.triU;
        const tLen = triU.length;
        for (let t = 0; t < tLen; t += 3) {
          const a = triU[t], b = triU[t + 1], c = triU[t + 2];
          if (crease[a] === 0 && crease[b] === 0 && crease[c] === 0) continue;
          const a3 = a * 3, b3 = b * 3, c3 = c * 3;
          const ax = uniqueRest[a3] + disp[a3], ay = uniqueRest[a3 + 1] + disp[a3 + 1], az = uniqueRest[a3 + 2] + disp[a3 + 2];
          const e1x = (uniqueRest[b3] + disp[b3]) - ax;
          const e1y = (uniqueRest[b3 + 1] + disp[b3 + 1]) - ay;
          const e1z = (uniqueRest[b3 + 2] + disp[b3 + 2]) - az;
          const e2x = (uniqueRest[c3] + disp[c3]) - ax;
          const e2y = (uniqueRest[c3 + 1] + disp[c3 + 1]) - ay;
          const e2z = (uniqueRest[c3 + 2] + disp[c3 + 2]) - az;
          const fnx = e1y * e2z - e1z * e2y;
          const fny = e1z * e2x - e1x * e2z;
          const fnz = e1x * e2y - e1y * e2x;
          if (crease[a] > 0) { uNrm[a3] += fnx; uNrm[a3 + 1] += fny; uNrm[a3 + 2] += fnz; }
          if (crease[b] > 0) { uNrm[b3] += fnx; uNrm[b3 + 1] += fny; uNrm[b3 + 2] += fnz; }
          if (crease[c] > 0) { uNrm[c3] += fnx; uNrm[c3 + 1] += fny; uNrm[c3 + 2] += fnz; }
        }
        for (let u = minCreaseU; u <= maxCreaseU; u++) {
          if (crease[u] > 0) {
            const u3 = u * 3;
            const l = Math.sqrt(uNrm[u3] * uNrm[u3] + uNrm[u3 + 1] * uNrm[u3 + 1] + uNrm[u3 + 2] * uNrm[u3 + 2]);
            if (l > 1e-8) {
              const il = 1 / l;
              uNrm[u3] *= il; uNrm[u3 + 1] *= il; uNrm[u3 + 2] *= il;
            }
          }
        }
        B.hasCreaseNormals = true;
      }
    }

    const posAttr = B.mesh.geometry.getAttribute('position') as BufferAttribute;
    const nrmAttr = B.mesh.geometry.getAttribute('normal') as BufferAttribute;
    const out = posAttr.array as Float32Array;
    const nrmOut = nrmAttr.array as Float32Array;
    const map = B.vertToUnique;
    const nOff = B.normalOffsets;
    const vCount = B.vertCount;
    const useCrease = B.hasCreaseNormals;
    let touchedVerts = 0;
    let minV = vCount;
    let maxV = -1;

    for (let v = 0; v < vCount; v++) {
      const u = map[v];
      if (!uniqueDirty[u]) continue;
      touchedVerts++;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
      const u3 = u * 3, v3 = v * 3;
      out[v3] = uniqueRest[u3] + disp[u3];
      out[v3 + 1] = uniqueRest[u3 + 1] + disp[u3 + 1];
      out[v3 + 2] = uniqueRest[u3 + 2] + disp[u3 + 2];

      const f = nodes[u * 4] * 9;
      const nox = nOff[v3], noy = nOff[v3 + 1], noz = nOff[v3 + 2];
      let nx = F[f] * nox + F[f + 3] * noy + F[f + 6] * noz;
      let ny = F[f + 1] * nox + F[f + 4] * noy + F[f + 7] * noz;
      let nz = F[f + 2] * nox + F[f + 5] * noy + F[f + 8] * noz;

      const cw = useCrease ? crease[u] : 0;
      if (cw > 0) {
        let gnx = uNrm[u3], gny = uNrm[u3 + 1], gnz = uNrm[u3 + 2];
        if (gnx !== 0 || gny !== 0 || gnz !== 0) {
          // Ensure geometric normal faces same hemisphere as analytical normal (handles double-sided/mirrored tris)
          if (gnx * nx + gny * ny + gnz * nz < 0) {
            gnx = -gnx; gny = -gny; gnz = -gnz;
          }
          nx = nx * (1 - cw) + gnx * cw;
          ny = ny * (1 - cw) + gny * cw;
          nz = nz * (1 - cw) + gnz * cw;
          const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
        }
      }

      nrmOut[v3] = nx;
      nrmOut[v3 + 1] = ny;
      nrmOut[v3 + 2] = nz;
    }

    if (touchedVerts > 0 && maxV >= minV) {
      const startOff = minV * 3;
      const countFloats = (maxV - minV + 1) * 3;
      posAttr.clearUpdateRanges();
      if (!B.fullUploadPendingPos) posAttr.addUpdateRange(startOff, countFloats);
      posAttr.needsUpdate = true;
      nrmAttr.clearUpdateRanges();
      if (!B.fullUploadPendingNrm) nrmAttr.addUpdateRange(startOff, countFloats);
      nrmAttr.needsUpdate = true;
    }
    return touchedVerts;
  }

  /** Dedicated monomorphic TurboFan hot path for low-poly procedural panels (fixed-stride Laplacian smoothing + computeVertexNormals). */
  private skinBindingSmooth(B: DeformBinding, local: Float32Array, F: Float32Array, nodeDetached?: Uint8Array): number {
    const nodes = B.nodes, weights = B.weights, offsets = B.offsets;
    const disp = B.disp, uniqueRest = B.uniqueRest;
    const restLocal = this.restLocalRef;
    const uCount = B.uniqueCount;
    const MAX_NODE_DIVERGENCE_SQ = 0.72 * 0.72;
    const MAX_ATTACHED_DISP = 1.65;
    const MAX_ATTACHED_DISP_SQ = MAX_ATTACHED_DISP * MAX_ATTACHED_DISP;

    let maxD2 = 0;
    let maxFrameDeltaSq = 0;
    for (let u = 0; u < uCount; u++) {
      const u4 = u * 4, u12 = u * 12;
      const n0 = nodes[u4];
      const det0 = nodeDetached ? nodeDetached[n0] : 0;
      const n03 = n0 * 3;
      const d0x = local[n03] - restLocal[n03];
      const d0y = local[n03 + 1] - restLocal[n03 + 1];
      const d0z = local[n03 + 2] - restLocal[n03 + 2];
      let x = 0, y = 0, z = 0, wSum = 0;
      for (let k = 0; k < 4; k++) {
        const w = weights[u4 + k];
        if (w === 0) continue;
        const ni = nodes[u4 + k];
        const ni3 = ni * 3;
        if (k > 0) {
          const rdx = (local[ni3] - restLocal[ni3]) - d0x;
          const rdy = (local[ni3 + 1] - restLocal[ni3 + 1]) - d0y;
          const rdz = (local[ni3 + 2] - restLocal[ni3 + 2]) - d0z;
          if ((nodeDetached && nodeDetached[ni] !== det0) || (rdx * rdx + rdy * rdy + rdz * rdz > MAX_NODE_DIVERGENCE_SQ)) continue;
        }
        const f = ni * 9, k3 = u12 + k * 3;
        const ox = offsets[k3], oy = offsets[k3 + 1], oz = offsets[k3 + 2];
        x += w * (local[ni3] + F[f] * ox + F[f + 3] * oy + F[f + 6] * oz);
        y += w * (local[ni3 + 1] + F[f + 1] * ox + F[f + 4] * oy + F[f + 7] * oz);
        z += w * (local[ni3 + 2] + F[f + 2] * ox + F[f + 5] * oy + F[f + 8] * oz);
        wSum += w;
      }
      if (wSum > 1e-6 && Math.abs(wSum - 1) > 1e-4) {
        const invW = 1 / wSum;
        x *= invW; y *= invW; z *= invW;
      }
      const u3 = u * 3;
      let dx = Number.isFinite(x) ? x - uniqueRest[u3] : disp[u3];
      let dy = Number.isFinite(y) ? y - uniqueRest[u3 + 1] : disp[u3 + 1];
      let dz = Number.isFinite(z) ? z - uniqueRest[u3 + 2] : disp[u3 + 2];
      const cd2 = dx * dx + dy * dy + dz * dz;
      if (det0 === 0 && cd2 > MAX_ATTACHED_DISP_SQ) {
        const sc = MAX_ATTACHED_DISP / Math.sqrt(cd2);
        dx *= sc; dy *= sc; dz *= sc;
      }
      const ddx = dx - disp[u3], ddy = dy - disp[u3 + 1], ddz = dz - disp[u3 + 2];
      const fd2 = ddx * ddx + ddy * ddy + ddz * ddz;
      if (fd2 > maxFrameDeltaSq) maxFrameDeltaSq = fd2;
      disp[u3] = dx;
      disp[u3 + 1] = dy;
      disp[u3 + 2] = dz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > maxD2) maxD2 = d2;
    }

    if (maxFrameDeltaSq <= 1e-6) return 0;

    let src = disp, dst = B.disp2;
    if (B.smoothIterations > 0 && B.fixedAdj.length > 0) {
      const lam = this.laplacianLambda;
      const adj = B.fixedAdj;
      const degArr = B.fixedDeg;
      for (let it = 0; it < B.smoothIterations; it++) {
        for (let u = 0; u < uCount; u++) {
          const deg = degArr[u];
          const u3 = u * 3;
          if (deg === 0) {
            dst[u3] = src[u3]; dst[u3 + 1] = src[u3 + 1]; dst[u3 + 2] = src[u3 + 2];
            continue;
          }
          const rx = uniqueRest[u3], ry = uniqueRest[u3 + 1], rz = uniqueRest[u3 + 2];
          let ax = 0, ay = 0, az = 0, wTot = 0;
          const base = u * MAX_NEIGHBORS;
          for (let q = 0; q < deg; q++) {
            const nb = adj[base + q] * 3;
            const edx = uniqueRest[nb] - rx, edy = uniqueRest[nb + 1] - ry, edz = uniqueRest[nb + 2] - rz;
            const invD = 1 / (Math.sqrt(edx * edx + edy * edy + edz * edz) + 0.025);
            ax += src[nb] * invD; ay += src[nb + 1] * invD; az += src[nb + 2] * invD;
            wTot += invD;
          }
          const inv = wTot > 0 ? 1 / wTot : 1 / deg;
          dst[u3] = src[u3] * (1 - lam) + ax * inv * lam;
          dst[u3 + 1] = src[u3 + 1] * (1 - lam) + ay * inv * lam;
          dst[u3 + 2] = src[u3 + 2] * (1 - lam) + az * inv * lam;
        }
        const t = src; src = dst; dst = t;
      }
    }

    const posAttr = B.mesh.geometry.getAttribute('position') as BufferAttribute;
    const out = posAttr.array as Float32Array;
    const map = B.vertToUnique;
    for (let v = 0; v < B.vertCount; v++) {
      const u3 = map[v] * 3, v3 = v * 3;
      out[v3] = uniqueRest[u3] + src[u3];
      out[v3 + 1] = uniqueRest[u3 + 1] + src[u3 + 1];
      out[v3 + 2] = uniqueRest[u3 + 2] + src[u3 + 2];
    }
    if (maxFrameDeltaSq > 0.0004) this.hasDeformedThisFrame = true;
    posAttr.clearUpdateRanges();
    posAttr.needsUpdate = true;
    if (maxD2 > 0.00032 && (!this.lowQualityNormals || ((this.normalFrameCounter++ & 1) === 0))) {
      const nrmAttr = B.mesh.geometry.getAttribute('normal') as BufferAttribute | undefined;
      nrmAttr?.clearUpdateRanges();
      B.mesh.geometry.computeVertexNormals();
    }
    return B.vertCount;
  }

  /**
   * Current peak vertex displacement per deform group (metres), written into
   * `out` (length >= group count). The damage diagram reads this so a
   * visibly torn panel can never report all-green just because its beam
   * zone accumulated little plastic work. Scans the displacement scratch
   * only; callers throttle it (telemetry rate), never per physics substep.
   */
  groupMaxDisp(out: Float32Array): void {
    out.fill(0);
    for (const B of this.bindings) {
      if (B.group >= out.length) continue;
      const disp = B.disp;
      let maxSq = out[B.group] * out[B.group];
      for (let i = 0; i < disp.length; i += 3) {
        const dx = disp[i], dy = disp[i + 1], dz = disp[i + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > maxSq) maxSq = d2;
      }
      out[B.group] = Math.sqrt(maxSq);
    }
  }

  /**
   * Deformable vertices move up to the 1.65 m attached clamp away from
   * their rest bounds; an exact rest bounding sphere (procedural panels,
   * body-kit parts) can frustum-cull a crumpled panel and expose the
   * black interior/chassis behind it. Pad once per geometry.
   */
  private static padBounds(geo: BufferGeometry): void {
    if (geo.userData.__flexBoundsPadded) return;
    geo.userData.__flexBoundsPadded = true;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    if (geo.boundingSphere) geo.boundingSphere.radius += 1.7;
  }

  /** Restore every bound mesh to its baseline snapshot (Reset — full GPU buffer upload guaranteed). */
  restore(restLocal: Float32Array | Float64Array): void {
    for (const B of this.bindings) {
      const geo = B.mesh.geometry;
      const p = geo.getAttribute('position') as BufferAttribute;
      const nrm = geo.getAttribute('normal') as BufferAttribute;
      (p.array as Float32Array).set(B.restPos);
      (nrm.array as Float32Array).set(B.restNormal);
      B.uniqueDirty.fill(0);
      B.disp.fill(0);
      B.disp2.fill(0);
      B.uniqueNrm.fill(0);
      B.uniqueCrease.fill(0);
      B.hasCreaseNormals = false;
      B.maxDeformSq = 0;
      p.clearUpdateRanges();
      nrm.clearUpdateRanges();
      // Keep the full upload pending until the GPU consumes it; a
      // partial skin before the next render must not narrow it (see
      // fullUploadPendingPos). onUpload fires from the renderer's
      // buffer update, including the shadow-depth pass for positions.
      B.fullUploadPendingPos = true;
      B.fullUploadPendingNrm = true;
      p.onUpload(() => { B.fullUploadPendingPos = false; });
      nrm.onUpload(() => { B.fullUploadPendingNrm = false; });
      p.needsUpdate = true;
      nrm.needsUpdate = true;
    }
    for (let i = 0; i < this.nodeCount * 3; i++) this.skinnedLocal[i] = restLocal[i];
    this.frames.set(this.restFrames);
    this.groupDirty.fill(0);
    this.nodeDirty.fill(0);
    this.lastSkinnedVerts = 0;
    this.hasDeformedThisFrame = false;
    this.dirtyBounds = false;
  }

  get bytes(): number { return this.pool.totalBytes; }
}

/** Convert interleaved / quantised / indexed-uint8 attributes to plain Float32 so they can be rewritten. */
export function ensurePlainAttributes(geo: BufferGeometry): void {
  for (const name of ['position', 'normal']) {
    const attr = geo.getAttribute(name);
    if (!attr) continue;
    const plain = attr instanceof BufferAttribute && attr.array instanceof Float32Array && !attr.normalized;
    if (plain) continue;
    const arr = new Float32Array(attr.count * 3);
    for (let i = 0; i < attr.count; i++) { arr[i * 3] = attr.getX(i); arr[i * 3 + 1] = attr.getY(i); arr[i * 3 + 2] = attr.getZ(i); }
    geo.setAttribute(name, new BufferAttribute(arr, 3));
  }
}
