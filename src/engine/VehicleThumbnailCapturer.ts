import {
  ACESFilmicToneMapping,
  Box3,
  CircleGeometry,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Material,
  Mesh,
  MeshStandardMaterial,
  PMREMGenerator,
  Object3D,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { applyPaintFinish } from './PaintMaterial';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { CarOption } from './EngineCore';
import { loadSavedCarBuffer } from './SavedCarsDB';
import { parseGltfFromZipBytes } from './ZipGltfLoader';
import { getDefaultPaintHex, loadVehicleCustomization } from '../types/customization';

// v4: entries carry the paint hex they were rendered with. A cached
// thumbnail is only reused while the car's saved/stock paint still
// matches — the old paint-blind cache kept showing a violet P1 in the
// garage after the Papaya Orange migration had fixed the actual car.
const SESSION_CACHE_KEY = 'flexweb_vehicle_thumbs_v5';
// Hard cap per car: a thumbnail must never sit on "RENDERING 3D…" for
// minutes. On timeout/failure a clean placeholder is shown instead.
const CAPTURE_TIMEOUT_MS = 20000;
interface ThumbEntry { dataUrl: string; paintHex: string }
const memCache = new Map<string, ThumbEntry>();

function currentPaintHex(car: CarOption): string {
  const paint = loadVehicleCustomization(car.id, getDefaultPaintHex(car)).paint;
  // Cache signature includes finish parameters: same hex with a different
  // finish/roughness/clearcoat must not reuse a stale thumbnail.
  return `${paint.colorHex.toLowerCase()}|${paint.finish}|${paint.roughness}|${paint.clearcoat}|${paint.pearlHex ?? ''}`;
}
function cachedThumbFor(car: CarOption): string | undefined {
  const entry = memCache.get(car.id);
  if (!entry) return undefined;
  if (entry.paintHex !== currentPaintHex(car)) {
    memCache.delete(car.id);
    return undefined;
  }
  return entry.dataUrl;
}
// Placeholder fallbacks live in memory only (never persisted as if they were
// real renders), so a later session retries the actual 3D capture.
const fallbackIds = new Set<string>();
let sessionHydrated = false;
let aborted = false;

function hydrateSessionCache(): void {
  if (sessionHydrated) return;
  sessionHydrated = true;
  try {
    const raw = sessionStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, ThumbEntry>;
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (v && typeof v.dataUrl === 'string' && v.dataUrl.startsWith('data:image/') &&
            typeof v.paintHex === 'string') {
          memCache.set(k, v);
        }
      }
    }
  } catch {
    // Ignore sessionStorage restrictions
  }
}

function persistSessionCache(): void {
  try {
    const obj: Record<string, ThumbEntry> = {};
    for (const [k, v] of memCache.entries()) {
      if (!fallbackIds.has(k)) obj[k] = v;
    }
    sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore quota errors
  }
}

export function getCachedVehicleThumbnails(cars?: CarOption[]): Record<string, string> {
  hydrateSessionCache();
  const out: Record<string, string> = {};
  if (cars) {
    for (const car of cars) {
      const thumb = cachedThumbFor(car);
      if (thumb) out[car.id] = thumb;
    }
    return out;
  }
  for (const [k, v] of memCache.entries()) out[k] = v.dataUrl;
  return out;
}

export function setCachedVehicleThumbnail(carId: string, dataUrl: string, paintHex = ''): void {
  hydrateSessionCache();
  if (!carId || !dataUrl) return;
  memCache.set(carId, { dataUrl, paintHex: paintHex.toLowerCase() });
  persistSessionCache();
}

/** Stops any background thumbnail capture batch immediately so car switching gets 100% bandwidth & CPU. */
export function abortThumbnailCapture(): void {
  aborted = true;
}

function disposeObjectTree(root: Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (!mat) return;
    const mats: Material[] = Array.isArray(mat) ? mat : [mat];
    for (const m of mats) {
      for (const val of Object.values(m)) {
        if (val && val instanceof Texture) {
          val.dispose();
        }
      }
      m.dispose();
    }
  });
}

async function resolveModelSourceUrl(car: CarOption): Promise<{ url: string; revoke: boolean } | null> {
  if (car.url) {
    const clean = car.url.replace(/^\/?public\//i, '/');
    return { url: clean.startsWith('/') || /^https?:\/\//i.test(clean) ? clean : `/${clean}`, revoke: false };
  }
  if (car.remoteUrls && car.remoteUrls.length > 0) {
    return { url: car.remoteUrls[0], revoke: false };
  }
  if (car.savedInDB) {
    const buf = await loadSavedCarBuffer(car.id);
    if (buf) {
      const blob = new Blob([buf], { type: 'model/gltf-binary' });
      return { url: URL.createObjectURL(blob), revoke: true };
    }
  }
  return null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`Thumbnail capture timed out (${label})`)), ms);
    promise.then(
      (v) => { window.clearTimeout(timer); resolve(v); },
      (e) => { window.clearTimeout(timer); reject(e); },
    );
  });
}

/** Clean placeholder shown instead of an endless "RENDERING 3D…" pill. */
function makePlaceholderThumb(car: CarOption): string {
  try {
    const paintHex = loadVehicleCustomization(car.id, getDefaultPaintHex(car)).paint.colorHex;
    const cv = document.createElement('canvas');
    cv.width = 640;
    cv.height = 360;
    const ctx = cv.getContext('2d');
    if (!ctx) return '';
    const grad = ctx.createRadialGradient(320, 140, 40, 320, 180, 420);
    grad.addColorStop(0, '#232936');
    grad.addColorStop(1, '#0b0d12');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = paintHex;
    ctx.fillRect(0, 318, 640, 6);
    const cleanTitle = car.name.replace(/\s*\((public\/|Saved)\)$/i, '');
    ctx.fillStyle = '#f4f4f5';
    ctx.font = '800 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(cleanTitle.toUpperCase(), 320, 178, 580);
    ctx.fillStyle = 'rgba(226,232,240,0.65)';
    ctx.font = '600 17px system-ui, sans-serif';
    ctx.fillText('3D PREVIEW UNAVAILABLE', 320, 212);
    return cv.toDataURL('image/jpeg', 0.86);
  } catch {
    return '';
  }
}

/**
 * Loads a car model for thumbnailing. The M4 Competition and Chiron ship as
 * .zip archives: feeding the zip URL straight to GLTFLoader (the previous
 * behaviour) could never succeed, which is why their tiles stayed on
 * "RENDERING 3D…". Bytes are fetched once, zip archives go through the same
 * in-memory extractor as the game, plain GLB/GLTF is parsed directly.
 */
async function loadModelScene(car: CarOption, srcUrl: string, loader: GLTFLoader): Promise<Object3D> {
  const res = await fetch(srcUrl);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${srcUrl}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength < 12) throw new Error(`Empty model response for ${car.name}`);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    return parseGltfFromZipBytes(bytes);
  }
  const basePath = srcUrl.startsWith('blob:') ? '/' : srcUrl.substring(0, srcUrl.lastIndexOf('/') + 1) || '/';
  const ab = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer
    : bytes.slice().buffer;
  const gltf = await loader.parseAsync(ab, basePath);
  return gltf.scene;
}

/**
 * Drops stray authoring-debris meshes (e.g. the M4 Competition fender badge
 * parked at x≈5.08 m) so they cannot inflate the bounding box and wreck the
 * framing — same rule as the in-game auto-fitter.
 */
function hideOutlierMeshes(model: Object3D): void {
  const meshes: Mesh[] = [];
  model.traverse((obj) => {
    const m = obj as Mesh;
    if (m.isMesh && m.geometry) meshes.push(m);
  });
  if (meshes.length < 20) return;
  model.updateMatrixWorld(true);
  const centers: Vector3[] = [];
  for (const m of meshes) {
    const box = new Box3().setFromObject(m);
    const c = new Vector3();
    box.getCenter(c);
    centers.push(c);
  }
  const medianOf = (vals: number[]): number => {
    const s = [...vals].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const med = new Vector3(
    medianOf(centers.map((c) => c.x)),
    medianOf(centers.map((c) => c.y)),
    medianOf(centers.map((c) => c.z)),
  );
  const dists = centers.map((c) => c.distanceTo(med));
  const sorted = [...dists].sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
  const limit = p95 * 1.35;
  if (limit <= 0) return;
  for (let i = 0; i < meshes.length; i++) {
    if (dists[i] > limit) meshes[i].visible = false;
  }
}

/**
 * Tints the model's paint materials with the car's saved/stock paint so the
 * garage tile matches the car in game (the raw M4 Competition model is
 * near-black, the P1 violet, etc.). Fresh model = clean state: no X-Ray,
 * no crash damage can leak into the capture.
 */
function applyPaintTint(model: Object3D, car: CarOption): void {
  const paint = loadVehicleCustomization(car.id, getDefaultPaintHex(car)).paint;
  const paintHex = paint.colorHex;
  const seen = new Set<Material>();
  model.traverse((obj) => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      const sm = m as MeshStandardMaterial;
      if (!sm.isMeshStandardMaterial || !sm.name) continue;
      if (/^(Car_?paint|Car_?Paint_?\.?\d*|CARS|carpaint_second|ARm4_main|[A-Za-z0-9_]+_paint)$/i.test(sm.name)) {
        sm.color.set(paintHex);
        sm.map = null;
        sm.transparent = false;
        sm.opacity = 1.0;
        applyPaintFinish(sm, paint);
      }
    }
    // M4 Competition rear trunk panel ships black; match the in-game fix.
    if (/M4_2024_trunk_M4_2024_Black_\d+$/i.test(mesh.name)) {
      const sm = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as MeshStandardMaterial;
      if (sm?.isMeshStandardMaterial) {
        const clone = sm.clone();
        clone.color.set(paintHex);
        clone.map = null;
        clone.transparent = false;
        clone.opacity = 1.0;
        applyPaintFinish(clone, paint);
        mesh.material = clone;
      }
    }
  });
}

let activeBatch: Promise<void> | null = null;
const listeners = new Set<(carId: string, dataUrl: string) => void>();

/**
 * Sequentially captures clean 16:9 3D studio thumbnails for any vehicle in `cars`
 * that does not yet have a cached image. Uses a dedicated standalone GLTFLoader
 * (never contending with EngineCore's loader) and lightweight 3-point studio lighting,
 * caches in memory + sessionStorage, and immediately disposes all temporary GPU resources.
 */
export function captureMissingVehicleThumbnails(
  cars: CarOption[],
  existingThumbs: Record<string, string>,
  onCaptured: (carId: string, dataUrl: string) => void,
): Promise<void> {
  hydrateSessionCache();
  listeners.add(onCaptured);

  const missing: CarOption[] = [];
  for (const car of cars) {
    const cached = cachedThumbFor(car);
    if (cached) {
      if (!existingThumbs[car.id]) onCaptured(car.id, cached);
      continue;
    }
    if (existingThumbs[car.id]) {
      // Caller-supplied thumb (studio portrait): trust it only as this
      // paint's render; App validates its own cache the same way.
      memCache.set(car.id, { dataUrl: existingThumbs[car.id], paintHex: currentPaintHex(car) });
      continue;
    }
    if (car.url || (car.remoteUrls && car.remoteUrls.length > 0) || car.savedInDB) {
      missing.push(car);
    }
  }

  if (missing.length === 0) {
    listeners.delete(onCaptured);
    return Promise.resolve();
  }
  if (activeBatch) return activeBatch;

  aborted = false;
  activeBatch = (async () => {
    const width = 640;
    const height = 360;
    let renderer: WebGLRenderer | null = null;
    let floorGeo: CircleGeometry | null = null;
    let floorMat: MeshStandardMaterial | null = null;
    let thumbEnvRT: { dispose: () => void } | null = null;

    try {
      renderer = new WebGLRenderer({
        antialias: true,
        alpha: false,
        preserveDrawingBuffer: true,
        powerPreference: 'default',
      });
      renderer.setPixelRatio(1);
      renderer.setSize(width, height, false);
      renderer.outputColorSpace = SRGBColorSpace;
      renderer.toneMapping = ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;

      const scene = new Scene();
      scene.background = new Color(0x0b0d12);
      // Real environment reflections, same family as the game/showroom:
      // without it chrome/glass/trim render black and paint looks flat.
      const pmrem = new PMREMGenerator(renderer);
      const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
      thumbEnvRT = envRT;
      scene.environment = envRT.texture;
      scene.environmentIntensity = 0.9;
      pmrem.dispose();

      // Subtle dark showroom floor
      floorGeo = new CircleGeometry(14, 40);
      floorMat = new MeshStandardMaterial({
        color: 0x12151d,
        roughness: 0.45,
        metalness: 0.18,
      });
      const floor = new Mesh(floorGeo, floorMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -0.005;
      scene.add(floor);

      // Clean 4-point studio lighting (fast, zero PMREM shader stalls)
      const hemi = new HemisphereLight(0xf1f5f9, 0x1e222b, 0.5);
      scene.add(hemi);

      const keyLight = new DirectionalLight(0xffffff, 1.6);
      keyLight.position.set(5.5, 7.0, 6.0);
      scene.add(keyLight);

      const fillLight = new DirectionalLight(0xdbeafe, 0.6);
      fillLight.position.set(-5.0, 4.0, 4.5);
      scene.add(fillLight);

      const rimLight = new DirectionalLight(0xdbeafe, 0.7);
      rimLight.position.set(-5.5, 3.5, -5.5);
      scene.add(rimLight);

      const camera = new PerspectiveCamera(30, width / height, 0.1, 60);
      // Dedicated standalone loader so EngineCore car-switching is NEVER blocked
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);

      for (const car of missing) {
        if (aborted) break;
        if (cachedThumbFor(car)) continue;
        const src = await resolveModelSourceUrl(car);
        if (!src || aborted) {
          if (src?.revoke) URL.revokeObjectURL(src.url);
          continue;
        }

        let wrapper: Group | null = null;
        try {
          const model = await withTimeout(loadModelScene(car, src.url, loader), CAPTURE_TIMEOUT_MS, car.name);
          if (aborted) {
            disposeObjectTree(model);
            break;
          }
          hideOutlierMeshes(model);
          applyPaintTint(model, car);
          wrapper = new Group();
          wrapper.add(model);

          // Normalize bounding box: align longest axis to Z, scale to 4.5m, rest cleanly on y=0
          const box0 = new Box3().setFromObject(model);
          const size0 = new Vector3();
          const center0 = new Vector3();
          box0.getSize(size0);
          box0.getCenter(center0);

          if (size0.x > size0.z * 1.12) {
            model.rotation.y = Math.PI / 2;
            model.updateMatrixWorld(true);
            box0.setFromObject(model);
            box0.getSize(size0);
            box0.getCenter(center0);
          }

          const maxHoriz = Math.max(size0.x, size0.z, 0.001);
          const scale = 4.5 / maxHoriz;
          model.scale.multiplyScalar(scale);
          model.position.set(
            -center0.x * scale,
            -box0.min.y * scale,
            -center0.z * scale,
          );
          model.updateMatrixWorld(true);

          const box1 = new Box3().setFromObject(wrapper);
          const size1 = new Vector3();
          box1.getSize(size1);

          // Frame a sleek 3/4 front-side studio angle filling ~75% of the 16:9 canvas
          const radius = Math.max(size1.length() * 0.5, 1.8);
          const dist = radius * 2.15;
          camera.position.set(dist * 0.65, Math.max(1.15, size1.y * 0.92), dist * 0.78);
          camera.lookAt(0, size1.y * 0.38, 0);
          camera.updateProjectionMatrix();

          scene.add(wrapper);
          renderer.render(scene, camera);

          let dataUrl = renderer.domElement.toDataURL('image/webp', 0.85);
          if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
            dataUrl = renderer.domElement.toDataURL('image/jpeg', 0.86);
          }

          if (dataUrl && dataUrl.length > 256) {
            memCache.set(car.id, { dataUrl, paintHex: currentPaintHex(car) });
            persistSessionCache();
            for (const cb of listeners) cb(car.id, dataUrl);
          }
        } catch (err) {
          console.warn(`[FlexWeb Thumb] Failed to capture 3D thumbnail for ${car.name}:`, err);
          // Clean fallback instead of "RENDERING 3D…" forever. Kept in
          // memory for this session only, never persisted as a real render.
          if (!aborted && !cachedThumbFor(car)) {
            const placeholder = makePlaceholderThumb(car);
            if (placeholder) {
              memCache.set(car.id, { dataUrl: placeholder, paintHex: currentPaintHex(car) });
              fallbackIds.add(car.id);
              for (const cb of listeners) cb(car.id, placeholder);
            }
          }
        } finally {
          if (wrapper) {
            scene.remove(wrapper);
            disposeObjectTree(wrapper);
          }
          if (src.revoke) URL.revokeObjectURL(src.url);
        }

        await new Promise((r) => window.setTimeout(r, 24));
      }
    } catch (err) {
      console.warn('[FlexWeb Thumb] Offscreen renderer unavailable:', err);
    } finally {
      if (floorGeo) floorGeo.dispose();
      if (floorMat) floorMat.dispose();
      if (thumbEnvRT) thumbEnvRT.dispose();
      if (renderer) { renderer.dispose(); renderer.forceContextLoss(); }
      listeners.clear();
      activeBatch = null;
    }
  })();

  return activeBatch;
}
