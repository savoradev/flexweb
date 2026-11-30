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
  Object3D,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { CarOption } from './EngineCore';
import { loadSavedCarBuffer } from './SavedCarsDB';

const SESSION_CACHE_KEY = 'flexweb_vehicle_thumbs_v3';
const memCache = new Map<string, string>();
let sessionHydrated = false;
let aborted = false;

function hydrateSessionCache(): void {
  if (sessionHydrated) return;
  sessionHydrated = true;
  try {
    const raw = sessionStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, string>;
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v.startsWith('data:image/')) {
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
    const obj: Record<string, string> = {};
    for (const [k, v] of memCache.entries()) obj[k] = v;
    sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore quota errors
  }
}

export function getCachedVehicleThumbnails(): Record<string, string> {
  hydrateSessionCache();
  const out: Record<string, string> = {};
  for (const [k, v] of memCache.entries()) out[k] = v;
  return out;
}

export function setCachedVehicleThumbnail(carId: string, dataUrl: string): void {
  hydrateSessionCache();
  if (!carId || !dataUrl) return;
  memCache.set(carId, dataUrl);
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
    const cached = memCache.get(car.id);
    if (cached) {
      if (!existingThumbs[car.id]) onCaptured(car.id, cached);
      continue;
    }
    if (existingThumbs[car.id]) {
      memCache.set(car.id, existingThumbs[car.id]);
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
      renderer.toneMappingExposure = 1.35;

      const scene = new Scene();
      scene.background = new Color(0x0b0d12);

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
      const hemi = new HemisphereLight(0xf1f5f9, 0x1e222b, 1.45);
      scene.add(hemi);

      const keyLight = new DirectionalLight(0xffffff, 2.6);
      keyLight.position.set(5.5, 7.0, 6.0);
      scene.add(keyLight);

      const fillLight = new DirectionalLight(0xdbeafe, 1.15);
      fillLight.position.set(-5.0, 4.0, 4.5);
      scene.add(fillLight);

      const rimLight = new DirectionalLight(0xf59e0b, 1.35);
      rimLight.position.set(-5.5, 3.5, -5.5);
      scene.add(rimLight);

      const camera = new PerspectiveCamera(30, width / height, 0.1, 60);
      // Dedicated standalone loader so EngineCore car-switching is NEVER blocked
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);

      for (const car of missing) {
        if (aborted) break;
        if (memCache.has(car.id)) continue;
        const src = await resolveModelSourceUrl(car);
        if (!src || aborted) {
          if (src?.revoke) URL.revokeObjectURL(src.url);
          continue;
        }

        let wrapper: Group | null = null;
        try {
          const gltf = await loader.loadAsync(src.url);
          if (aborted) {
            disposeObjectTree(gltf.scene);
            break;
          }
          wrapper = new Group();
          const model = gltf.scene;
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
            memCache.set(car.id, dataUrl);
            persistSessionCache();
            for (const cb of listeners) cb(car.id, dataUrl);
          }
        } catch (err) {
          console.warn(`[FlexWeb Thumb] Failed to capture 3D thumbnail for ${car.name}:`, err);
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
      if (renderer) renderer.dispose();
      listeners.clear();
      activeBatch = null;
    }
  })();

  return activeBatch;
}
