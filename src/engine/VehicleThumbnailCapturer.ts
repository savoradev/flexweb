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
  PMREMGenerator,
  Scene,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { CarOption } from './EngineCore';
import { getSharedGltfLoader } from './SharedGltfLoader';
import { loadSavedCarBuffer } from './SavedCarsDB';

const SESSION_CACHE_KEY = 'flexweb_vehicle_thumbs_v3';
const memCache = new Map<string, string>();
let sessionHydrated = false;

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
  if (car.url) return { url: car.url, revoke: false };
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

/**
 * Sequentially captures clean 16:9 3D studio thumbnails for any vehicle in `cars`
 * that does not yet have a cached image. Creates one temporary offscreen WebGLRenderer,
 * renders a single three-quarter studio frame per missing .glb model, caches in memory
 * and sessionStorage, and immediately disposes all temporary GPU resources.
 */
export function captureMissingVehicleThumbnails(
  cars: CarOption[],
  existingThumbs: Record<string, string>,
  onCaptured: (carId: string, dataUrl: string) => void,
): Promise<void> {
  hydrateSessionCache();

  // Emit any session-cached thumbs immediately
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

  if (missing.length === 0) return Promise.resolve();
  if (activeBatch) return activeBatch;

  activeBatch = (async () => {
    const width = 640;
    const height = 360;
    let renderer: WebGLRenderer | null = null;
    let pmrem: PMREMGenerator | null = null;
    let envTarget: ReturnType<PMREMGenerator['fromScene']> | null = null;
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
      renderer.toneMappingExposure = 1.22;

      const scene = new Scene();
      scene.background = new Color(0x0b0d12);

      // Soft studio environment map for crisp metallic paint & glass reflections
      pmrem = new PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      envTarget = pmrem.fromScene(roomEnv, 0.04);
      scene.environment = envTarget.texture;
      roomEnv.dispose();

      // Subtle dark showroom floor
      floorGeo = new CircleGeometry(14, 40);
      floorMat = new MeshStandardMaterial({
        color: 0x10131a,
        roughness: 0.42,
        metalness: 0.22,
      });
      const floor = new Mesh(floorGeo, floorMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -0.005;
      scene.add(floor);

      // Clean 3-point studio lighting with subtle motorsport amber rim
      const hemi = new HemisphereLight(0xeef4ff, 0x181a22, 0.85);
      scene.add(hemi);

      const keyLight = new DirectionalLight(0xffffff, 2.2);
      keyLight.position.set(5.5, 6.5, 6.0);
      scene.add(keyLight);

      const rimLight = new DirectionalLight(0xf59e0b, 1.15);
      rimLight.position.set(-6.0, 3.2, -5.0);
      scene.add(rimLight);

      const camera = new PerspectiveCamera(30, width / height, 0.1, 60);
      const loader = getSharedGltfLoader();

      for (const car of missing) {
        if (memCache.has(car.id)) continue;
        const src = await resolveModelSourceUrl(car);
        if (!src) continue;

        let wrapper: Group | null = null;
        try {
          const gltf = await loader.loadAsync(src.url);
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
          const dist = radius * 2.18;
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
            onCaptured(car.id, dataUrl);
          }
        } catch {
          // Non-fatal: leave fallback card if a model fails to load
        } finally {
          if (wrapper) {
            scene.remove(wrapper);
            disposeObjectTree(wrapper);
          }
          if (src.revoke) URL.revokeObjectURL(src.url);
        }

        // Yield a frame between models so UI stays silky smooth
        await new Promise((r) => window.setTimeout(r, 16));
      }
    } finally {
      if (floorGeo) floorGeo.dispose();
      if (floorMat) floorMat.dispose();
      if (envTarget) envTarget.dispose();
      if (pmrem) pmrem.dispose();
      if (renderer) {
        renderer.dispose();
        renderer.forceContextLoss();
      }
      activeBatch = null;
    }
  })();

  return activeBatch;
}
