import {
  ACESFilmicToneMapping, BackSide, BufferAttribute, BufferGeometry, CanvasTexture, CircleGeometry, Color, CubeCamera, CylinderGeometry, DirectionalLight, DoubleSide, FogExp2,
  Group, HemisphereLight, HalfFloatType, LinearFilter, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, NoToneMapping, Object3D,
  PCFSoftShadowMap, PerspectiveCamera, PlaneGeometry, PMREMGenerator, PointLight, Quaternion, Raycaster, Scene, ShaderMaterial, SphereGeometry, SRGBColorSpace,
  Texture, TorusGeometry, Vector2, Vector3, WebGLCubeRenderTarget, WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { getSharedGltfLoader } from './SharedGltfLoader';
import { CrashArena, CrashTestPreset, SKY_COLOR, STUDIO_SHOWROOM_Y } from './CrashArena';
import { buildSnowMountainArena, SNOW_MAP_ID } from './SnowMountainArena';
import { clearOldAssetCaches, getCachedAssetBytes, putCachedAssetBytes, withModelCacheVersion } from './AssetCache';
import { RainWeatherSystem, WeatherMode } from './RainWeatherSystem';
import { LoadedModMap, loadModMapFromBuffer, loadModMapFromUrl } from './ModMapLoader';
import { detectDeviceProfile } from '../utils/DeviceDetector';
import { FixedTimestepLoop } from './FixedTimestepLoop';
import { BoundedVehicleTemplateCache, heapUsedMB, isConstrainedDevice, Scratch } from './MemoryGuard';
import {
  loadCachedSkinning,
  PrecomputedBindingData,
  saveCachedSkinning,
  SKINNING_CACHE_SCHEMA_VERSION,
} from './MeshCacheDB';
import { loadSavedCarBuffer, saveUploadedCarGLB, setLastSelectedCarId } from './SavedCarsDB';
import type { SkinningWorkerPartInput, SkinningWorkerRequest, SkinningWorkerResponse } from './skinningWorker';
import { BEAM_BROKEN } from './SoftBodySolver';
import type { SimulatorSettings } from '../types/settings';
import { getDefaultPaintHex, loadVehicleCustomization, migrateLegacyPaintHex, type VehicleCustomization } from '../types/customization';
import { AudioSurfaceType, SoundEngine } from './SoundEngine';
import { ReplayRecorder, type ReplayUIState } from './ReplayRecorder';
export type { ReplayUIState };
import {
  createProceduralVehicleSource, fitGLBToVehicleSource, SoftBodyVehicle, VehicleTelemetry,
} from './SoftBodyVehicle';
import {
  fetchLocalModelChunked,
  GITHUB_CARS,
  loadRemoteCarWithFallbacks,
  ModelAttribution,
  parseGltfFromZipBytes,
} from './ZipGltfLoader';

/**
 * EngineCore
 * ----------
 * Owns the Three.js scene, WebGLRenderer (pixelRatio capped at 1.25 on 4 GB
 * tablets and 1.5 on desktop, 1024x1024 directional shadow frustum following
 * the car), camera controller (chase / orbit / hood / bumper), optional
 * zero-allocation node-and-beam X-ray overlay, GLB/GLTF/ZIP loader with texture
 * downscaling (<= 1024x1024), and the decoupled FixedTimestepLoop.
 */

export type CameraMode = 'chase' | 'interior' | 'orbit' | 'hood' | 'bumper' | 'freecam';
export type ShowroomCameraFocus = 'hero' | 'wheels' | 'stance' | 'rear' | 'top';

export interface VinylGizmoLayerRef {
  id: string;
  x: number;
  y: number;
  rotation: number;
  scale: number;
}

export interface VinylGizmoState {
  layers: VinylGizmoLayerRef[];
  selectedId: string | null;
}

export interface VinylGizmoCallbacks {
  onSelect: (layerId: string) => void;
  onTransform: (layerId: string, patch: { x?: number; y?: number; rotation?: number }) => void;
}
export const SHOWROOM_STAGE_Y = -140;

export interface CarOption {
  id: string;
  name: string;
  url?: string;          // static asset URL in public/ (undefined = built-in, remote, or IndexedDB)
  remoteUrls?: string[]; // ordered GitHub raw .gltf / .glb / .zip fallback URLs
  attribution?: ModelAttribution;
  savedInDB?: boolean;   // true = persisted in IndexedDB ('FlexWebSavedCars')
  bytes?: number;
  paint?: number;
}

export interface EngineStats {
  fps: number;
  frameMs: number;
  physicsMs: number;
  resetMs: number;
  heapMB: number;
  pixelRatio: number;
  cameraMode: CameraMode;
  timeScale: number;
  paused: boolean;
  showLattice: boolean;
  soundEnabled: boolean;
  bodyOpacity: number;
  activeCarId: string;
  telemetry: VehicleTelemetry;
  replay: ReplayUIState;
}

export type LoadProgressCallback = (step: string, pct: number) => void;

export const BUILTIN_CARS: CarOption[] = [
  { id: 'builtin-silver', name: 'GT-S 450 Coupe (Iridium Silver)', paint: 0x8e969d },
  { id: 'builtin-obsidian', name: 'GT-S 450 Coupe (Obsidian Black)', paint: 0x181b1f },
  { id: 'builtin-crimson', name: 'GT-S 450 Coupe (Designo Crimson)', paint: 0x8e1922 },
  { id: 'builtin-alpine', name: 'GT-S 450 Coupe (Alpine White)', paint: 0xdcdfe4 },
];

const SETTINGS_STORAGE_KEY = 'flexweb_settings_v1';

interface PersistedEngineSettings {
  cameraMode?: CameraMode;
  showLattice?: boolean;
  bodyOpacity?: number;
  paintByCar?: Record<string, number>;
}

function readPersistedSettings(): PersistedEngineSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedEngineSettings;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedSettings(patch: Partial<PersistedEngineSettings>): void {
  try {
    const cur = readPersistedSettings();
    const next: PersistedEngineSettings = {
      ...cur,
      ...patch,
      paintByCar: {
        ...(cur.paintByCar ?? {}),
        ...(patch.paintByCar ?? {}),
      },
    };
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota / private browsing
  }
}

export class EngineCore {
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly renderer: WebGLRenderer;
  readonly arena: CrashArena;
  readonly loop: FixedTimestepLoop;
  readonly constrained: boolean;

  vehicle: SoftBodyVehicle;
  cameraMode: CameraMode = 'chase';
  showLattice = false;
  bodyOpacity = 1.0;
  activeCarId = BUILTIN_CARS[0].id;
  activeMapId = 'stock-proving-ground';
  private activeModMap: LoadedModMap | null = null;
  /** Additional spawned vehicles (auto-sleep when idle for locked 60 FPS). */
  private readonly extraVehicles: { id: string; vehicle: SoftBodyVehicle; sleeping: boolean; awakeTimer: number }[] = [];
  private spawningExtra = false;
  private contextLost = false;
  private readonly onContextLostBound: (e: Event) => void;
  private readonly onContextRestoredBound: () => void;
  lastResetMs = 0.25;

  private readonly container: HTMLElement;
  private readonly hemiLight: HemisphereLight;
  private readonly dirLight: DirectionalLight;
  private readonly gltfLoader = getSharedGltfLoader();
  private readonly skyDome: Mesh;
  private readonly skyUniforms = {
    uTime: { value: 0 },
    uRain: { value: 0 },
    uLightning: { value: 0 },
    uNight: { value: 0 },
    uFog: { value: 0 },
    uFogColor: { value: new Color(0xc8d2dc) },
  };
  private lightningTimer = 6.5;
  private lightningFlash = 0;
  private nightMode = false;
  private nightTarget = 0;
  private nightFactor = 0;
  private fogTarget = 0;
  private fogFactor = 0;
  private headlightsOn = false;
  private readonly dryHemiSky = new Color(0xbfd8f5);
  private readonly wetHemiSky = new Color(0x6e8094);
  private readonly nightHemiSky = new Color(0x304d8a);
  private readonly dryHemiGround = new Color(0x22262c);
  private readonly nightHemiGround = new Color(0x1f2d4d);
  private readonly drySunCol = new Color(0xfff2dc);
  private readonly wetSunCol = new Color(0xa9bdd4);
  private readonly nightMoonCol = new Color(0x88b0f2);
  private readonly nightSkyCol = new Color(0x1b2e5a);
  private readonly fogSkyCol = new Color(0xd8dfe8);
  private readonly nightFogSkyCol = new Color(0x1e3058);
  private readonly tmpSkyBg = new Color();
  private readonly tmpLightCol = new Color();
  private readonly tmpFogCol = new Color();
  private readonly shadowFrustumHalf = 7.5;
  private readonly pmrem: PMREMGenerator;
  private readonly studioEnvRT: WebGLRenderTarget;
  private readonly dayEnvRT: WebGLRenderTarget;
  private readonly snowDayEnvRT: WebGLRenderTarget;
  private readonly nightEnvRT: WebGLRenderTarget;
  private readonly cubeRT: WebGLCubeRenderTarget;
  private readonly cubeCamera: CubeCamera;
  private envRT: WebGLCubeRenderTarget | null = null;
  readonly sound = new SoundEngine();
  private reflFrameCounter = 0;
  private reflectionQuality: 'off' | 'low' | 'high' = 'low';
  private menuDemoMode = false;
  private overheadMapMode = false;
  private mapPanX = 0;
  private mapPanZ = 0;
  private mapZoomY = 2500;
  private readonly activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;
  private dynamicPRScale = 1.0;
  private dynamicPRCooldown = 0;
  private studioCanvas: HTMLCanvasElement | null = null;
  private readonly projVec = new Vector3();
  private currentSettings: SimulatorSettings | null = null;
  private readonly camPos = new Vector3(0, 2.4, -6.5);
  private readonly camLook = new Vector3(0, 0.85, 2.0);
  private readonly camVel = new Vector3();
  private orbitYaw = 0.35;
  private orbitPitch = 0.24;
  private orbitDist = 6.4;
  private readonly freeCamPos = new Vector3(0, 3, -8);
  private readonly freeCamVel = new Vector3();
  private freeCamYaw = 0;
  private freeCamPitch = -0.18;
  private freeCamSpeed = 16;
  private freeCamFwd = 0;
  private freeCamRight = 0;
  private freeCamUp = 0;
  private freeCamFast = false;
  private userDragTimer = 0;
  private isPointerDown = false;
  private lastPtrX = 0;
  private lastPtrY = 0;

  // zero-alloc lattice overlay
  private latticeLines: LineSegments | null = null;
  private latticePos: Float32Array | null = null;
  private latticeCol: Float32Array | null = null;

  private statsTimer = 0;
  private loggedDrawCalls = false;
  private onStats?: (s: EngineStats) => void;
  onHudFrame?: (tel: VehicleTelemetry, fps: number, dt: number) => void;
  private resizeObserver: ResizeObserver;
  private skinningWorker: Worker | null = null;
  private workerReqId = 1;
  private loadGeneration = 0;
  private activeFetchAbort: AbortController | null = null;
  private readonly memSkinCache = new Map<string, PrecomputedBindingData[]>();
  /** Bounded LRU in-memory vehicle template cache (max 2 on mobile/4GB tablets, max 4 on desktop) for < 5ms switching. */
  private readonly vehicleTemplateCache = new BoundedVehicleTemplateCache<SoftBodyVehicle>();
  private activeCacheKey = '';
  private secondaryPreloadScheduled = false;
  private paintByCar: Record<string, number> = {};
  private readonly isMobilePhone: boolean;
  private blobShadow: Mesh | null = null;
  private mobileReflBaked = false;
  /** Zero-cost weather hook (0 = Off: skips all weather/rain updates & shader work). */
  private readonly rain: RainWeatherSystem;
  readonly replay: ReplayRecorder;
  // Anchor of the held (post-Repair/Respawn) replay: recording resumes once
  // the car moves > 1.5 m from here or exceeds 5 km/h.
  private replayHoldAnchorX = 0;
  private replayHoldAnchorZ = 0;
  private readonly writeReplayWheelsBound = (out: Float32Array, off: number) => this.vehicle.writeReplayWheels(out, off);
  private readonly applyReplayWheelsBound = (buf: Float32Array, off: number) => this.vehicle.applyReplayWheels(buf, off);
  private readonly applyReplayWheelsLerpBound = (buf: Float32Array, off0: number, off1: number, t: number) =>
    this.vehicle.applyReplayWheelsLerp(buf, off0, off1, t);
  private readonly writeReplayPartsBound = (out: Uint8Array, off: number) => this.vehicle.writeReplayParts(out, off);
  private readonly applyReplayPartsBound = (buf: Uint8Array, off: number) => this.vehicle.applyReplayParts(buf, off);
  private cleanupPointers: (() => void) | null = null;
  private readonly wheelSprayPos = new Float32Array(12);
  private readonly wheelSprayGrounded = new Uint8Array(4);
  private readonly audioGroundSample = { h: 0, nx: 0, ny: 1, nz: 0, mu: 1.0 };
  private rainIntensity = 0;
  /** Dirty flag to skip redundant renderer.render() passes when paused and camera is stationary. */
  private renderDirty = true;
  private prevCamX = NaN;
  private prevCamY = NaN;
  private prevCamZ = NaN;
  private prevCamQx = NaN;
  private prevCamQy = NaN;
  private prevCamQz = NaN;
  private prevCamQw = NaN;
  private lastReflX = NaN;
  private lastReflZ = NaN;
  private lastReflRain = -1;
  private readonly tmpPaintColor = new Color();

  // Live 3D Car Showroom state (studio turntable at y = SHOWROOM_STAGE_Y)
  private showroomMode = false;
  private showroomGroup: Group | null = null;
  private showroomTurntable: Mesh | null = null;
  private showroomFloorTex: CanvasTexture | null = null;
  private showroomTurntableYaw = 0;
  private showroomAutoRotate = false;
  private showroomTargetYaw = 0.62;
  private showroomTargetPitch = 0.21;
  private showroomTargetDist = 5.05;
  private showroomLookX = 0;
  private showroomLookY = SHOWROOM_STAGE_Y + 0.62;
  private showroomLookZ = 0.15;
  private showroomTweenActive = false;
  private showroomSavedFog: FogExp2 | null = null;
  private showroomSavedSkyVis = true;
  private showroomSavedShadowsEnabled = false;
  private readonly showroomBgCol = new Color(0x0b0f17);
  private customizationByCar: Record<string, VehicleCustomization> = {};

  // Live 3D Vinyl Direct-Drag & Blue Rotation Gizmo Ring (Blender/3D-modeling style)
  private vinylGizmoState: VinylGizmoState | null = null;
  private vinylGizmoCallbacks: VinylGizmoCallbacks | null = null;
  private vinylGizmoGroup: Group | null = null;
  private vinylGizmoHandlePivot: Group | null = null;
  private vinylDragMode: 'none' | 'move' | 'rotate' = 'none';
  private vinylDragLayerId: string | null = null;
  private vinylRotCenterX = 0;
  private vinylRotCenterY = 0;
  private vinylRotStartAngle = 0;
  private vinylRotStartDeg = 0;
  private readonly vinylRaycaster = new Raycaster();
  private readonly vinylNdc = new Vector2();
  private readonly vinylInvMat = new Matrix4();
  private readonly vinylLocalPt = new Vector3();
  private readonly vinylRayOrigin = new Vector3();
  private readonly vinylRayDir = new Vector3();
  private readonly vinylHitNormal = new Vector3();
  private readonly vinylZAxis = new Vector3(0, 0, 1);
  private readonly vinylProjA = new Vector3();
  private readonly vinylProjB = new Vector3();

  constructor(container: HTMLElement, onStats?: (s: EngineStats) => void) {
    this.container = container;
    this.onStats = onStats;
    this.constrained = isConstrainedDevice();
    void clearOldAssetCaches();
    this.isMobilePhone =
      /Android|iPhone|iPod/i.test(navigator.userAgent) ||
      (this.constrained && Math.min(window.innerWidth || 800, window.innerHeight || 600) < 600);

    const saved = readPersistedSettings();
    if (saved.cameraMode && ['chase', 'interior', 'hood', 'orbit', 'bumper'].includes(saved.cameraMode)) {
      this.cameraMode = saved.cameraMode;
    }
    if (typeof saved.showLattice === 'boolean') this.showLattice = saved.showLattice;
    if (typeof saved.bodyOpacity === 'number' && Number.isFinite(saved.bodyOpacity)) {
      this.bodyOpacity = Math.max(0.15, Math.min(1.0, saved.bodyOpacity));
    }
    if (saved.paintByCar && typeof saved.paintByCar === 'object') {
      this.paintByCar = { ...saved.paintByCar };
    }

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    const initialNear =
      this.cameraMode === 'interior' || this.cameraMode === 'hood' || this.cameraMode === 'bumper' ? 0.08 : 0.35;
    this.camera = new PerspectiveCamera(54, w / h, initialNear, 3600);

    const dpr = window.devicePixelRatio || 1;
    this.renderer = new WebGLRenderer({
      antialias: !this.isMobilePhone && !this.constrained && dpr < 1.5,
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
      preserveDrawingBuffer: false,
    });
    const maxPR = this.isMobilePhone || this.constrained ? 1.0 : 1.5;
    const pr = Math.min(dpr, maxPR);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.80;
    this.renderer.shadowMap.enabled = !this.isMobilePhone;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = !this.isMobilePhone;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.onContextLostBound = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      // Free extra spawned cars & cached templates immediately to relieve VRAM pressure
      this.clearSpawnedCars();
      this.vehicleTemplateCache.clear();
    };
    this.onContextRestoredBound = () => {
      this.contextLost = false;
      this.mobileReflBaked = false;
      this.lastShadowX = Number.NaN;
      this.renderer.shadowMap.needsUpdate = this.renderer.shadowMap.enabled;
      this.renderDirty = true;
    };
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLostBound, false);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestoredBound, false);
    container.appendChild(this.renderer.domElement);

    // Scene, animated procedural cloud skybox & throttled real-time CubeCamera reflections (60 FPS)
    this.scene.background = SKY_COLOR;
    this.scene.fog = new FogExp2(SKY_COLOR.getHex(), 0.000038);

    const skyMat = new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      fog: false,
      uniforms: this.skyUniforms,
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uRain;
        uniform float uLightning;
        uniform float uNight;
        uniform float uFog;
        uniform vec3 uFogColor;
        varying vec3 vDir;
        // Precision-safe polynomial hash (zero overflow / diagonal banding on mobile 16-bit mediump GPUs)
        float hash(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          // Quintic Hermite interpolation for C2-smooth cloud gradients (no grid seams)
          vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
          return mix(
            mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.52;
          // Rotate each octave to eliminate axis-aligned grid/diagonal artifacts
          mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
          for (int i = 0; i < 4; i++) {
            v += a * noise(p);
            p = rot * p * 2.03 + vec2(3.7, 1.9);
            a *= 0.5;
          }
          return v;
        }
        // Detail layer only (30% weight): 2 octaves are visually equivalent
        // and save a quarter of the sky fragment cost.
        float fbm2(vec2 p) {
          float v = 0.52 * noise(p);
          p = mat2(0.80, -0.60, 0.60, 0.80) * p * 2.03 + vec2(3.7, 1.9);
          v += 0.26 * noise(p);
          return v / 0.78;
        }
        void main() {
          vec3 d = normalize(vDir);
          float y = clamp(d.y, 0.0, 1.0);
          float r = clamp(uRain, 0.0, 1.0);
          float n = clamp(uNight, 0.0, 1.0);

          // Crisp photorealistic daylight sky (soft cerulean zenith -> bright silver-white horizon) & rich cobalt night sky
          float dusk = sin(n * 3.14159265) * (1.0 - r * 0.78);
          vec3 zenith = mix(vec3(0.15, 0.33, 0.64), vec3(0.09, 0.12, 0.17), r);
          vec3 horizon = mix(vec3(0.66, 0.76, 0.87), vec3(0.27, 0.31, 0.37), r);
          vec3 ground = mix(vec3(0.38, 0.42, 0.47), vec3(0.15, 0.18, 0.22), r);
          zenith = mix(zenith, vec3(0.075, 0.125, 0.28), n);
          horizon = mix(horizon, vec3(0.16, 0.24, 0.44), n);
          horizon += vec3(0.45, 0.22, 0.12) * dusk * 0.55;
          ground = mix(ground, vec3(0.08, 0.12, 0.24), n);
          vec3 col = d.y >= 0.0 ? mix(horizon, zenith, pow(y, 0.52)) : mix(horizon, ground, clamp(-d.y * 4.0, 0.0, 1.0));
          // Warm natural horizon band (daylight only)
          col += vec3(0.14, 0.08, 0.01) * exp(-abs(d.y) * 12.0) * (1.0 - r) * (1.0 - n);

          // Clean natural sun glow (day) or soft moonlit glow (night)
          vec3 sunDir = normalize(vec3(22.0, 23.0, 19.0));
          float sunDot = max(dot(d, sunDir), 0.0);
          float sunVis = (1.0 - r * 0.94) * (1.0 - n);
          col += vec3(1.0, 0.96, 0.88) * (pow(sunDot, 14.0) * 0.20 + pow(sunDot, 160.0) * 0.55) * sunVis;
          float moonVis = (1.0 - r * 0.85) * n;
          col += vec3(0.75, 0.86, 1.0) * (pow(sunDot, 36.0) * 0.18 + pow(sunDot, 340.0) * 0.75) * moonVis;

          // Subtle twinkling starfield in clear Night Mode
          if (n > 0.05 && d.y > 0.06) {
            vec2 starUv = floor(d.xz / (d.y + 0.25) * 190.0);
            float sh = hash(starUv);
            float star = step(0.994, sh) * smoothstep(0.06, 0.32, d.y) * (1.0 - r * 0.92);
            float twinkle = 0.65 + 0.35 * sin(uTime * 2.4 + sh * 80.0);
            col += vec3(0.85, 0.92, 1.0) * star * twinkle * n * 0.65;
          }

          // Photorealistic soft layered cumulus clouds (bright white tops, cool grey bellies; cobalt-blue moonlit clouds at night)
          if (d.y > 0.015) {
            vec2 uv = d.xz / (d.y + 0.19) * 1.05;
            float windBoost = 1.0 + r * 1.6;
            vec2 wind = vec2(uTime * 0.010 * windBoost, uTime * 0.004 * windBoost);
            float c1 = fbm(uv + wind);
            float c2 = fbm2(uv * 1.95 - wind * 0.55 + 4.2);
            float rawC = c1 * 0.70 + c2 * 0.30;
            float lo = mix(0.41, 0.20, r);
            float hi = mix(0.73, 0.64, r);
            float density = smoothstep(lo, hi, rawC);
            float horizonFade = smoothstep(0.015, 0.18, d.y);

            vec3 sunnyCloud = mix(vec3(0.74, 0.78, 0.83), vec3(0.99, 0.99, 0.98), clamp(c1 * 1.25 + sunDot * 0.22, 0.0, 1.0));
            vec3 stormCloud = mix(vec3(0.17, 0.20, 0.25), vec3(0.36, 0.40, 0.46), clamp(c2 * 1.15, 0.0, 1.0));
            vec3 cloudCol = mix(sunnyCloud, stormCloud, r);
            cloudCol = mix(cloudCol, vec3(0.13, 0.20, 0.38) + vec3(0.08, 0.12, 0.22) * c1, n);
            // Distant sheet lightning illuminating storm cloud bellies
            cloudCol += vec3(0.78, 0.88, 1.0) * uLightning * smoothstep(0.35, 0.75, c1) * 1.4;
            col = mix(col, cloudCol, density * horizonFade * mix(0.90, 0.96, r) * mix(1.0, 0.72, n));
          }
          // Smooth atmospheric fog veil across horizon & sky dome
          if (uFog > 0.001) {
            float fogVeil = mix(1.0, 0.74, clamp(max(0.0, d.y) * 2.1, 0.0, 1.0));
            col = mix(col, uFogColor, clamp(uFog * fogVeil, 0.0, 0.97));
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyDome = new Mesh(new SphereGeometry(3000, 24, 16), skyMat);
    this.skyDome.frustumCulled = false;
    // Drawn last among opaque: depth test early-z-rejects sky pixels hidden
    // behind terrain/car instead of shading clouds full-screen then
    // overdrawing them. Final image identical.
    this.skyDome.renderOrder = 999;
    this.scene.add(this.skyDome);

    this.pmrem = new PMREMGenerator(this.renderer);
    this.pmrem.compileCubemapShader();
    this.studioEnvRT = this.pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.dayEnvRT = this.bakeLightingEnv('day');
    this.snowDayEnvRT = this.bakeLightingEnv('snow');
    this.nightEnvRT = this.bakeLightingEnv('night');
    this.scene.environment = this.dayEnvRT.texture;
    this.scene.environmentIntensity = 1.0;

    const cubeRes = this.constrained ? 128 : 256;
    this.cubeRT = new WebGLCubeRenderTarget(cubeRes, {
      type: HalfFloatType,
      generateMipmaps: false,
      minFilter: LinearFilter,
      stencilBuffer: false,
    });
    // Far plane (3200) exceeds skyDome radius (3000) so clouds & sky are captured in real-time reflections
    this.cubeCamera = new CubeCamera(0.45, 3200, this.cubeRT);

    this.hemiLight = new HemisphereLight(0xbfd8f5, 0x22262c, 0.34);
    this.scene.add(this.hemiLight);

    this.dirLight = new DirectionalLight(0xfff2dc, 2.1);
    // ~38° sun elevation: atan2(23, hypot(22, 19)) ≈ 38.3°
    this.dirLight.position.set(22, 23, 19);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(1024, 1024);
    this.dirLight.shadow.camera.near = 2;
    this.dirLight.shadow.camera.far = 75;
    const d = this.shadowFrustumHalf;
    this.dirLight.shadow.camera.left = -d;
    this.dirLight.shadow.camera.right = d;
    this.dirLight.shadow.camera.top = d;
    this.dirLight.shadow.camera.bottom = -d;
    this.dirLight.shadow.bias = -0.0004;
    this.dirLight.shadow.normalBias = 0.02;
    this.dirLight.shadow.radius = 1.6;
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);

    // 2 km × 2 km Proving Ground
    this.arena = new CrashArena();
    this.scene.add(this.arena.buildVisuals(this.constrained));

    // Internal boot placeholder hidden until first GLB car (BMW M4 CSL / McLaren P1) loads
    const src = createProceduralVehicleSource('Loading Vehicle', 0x8e969d);
    this.vehicle = new SoftBodyVehicle(src, this.arena);
    const maxSubstepsPerFrame = this.isMobilePhone || this.constrained ? 8 : 10;
    this.vehicle.solver.substeps = maxSubstepsPerFrame;
    this.vehicle.root.visible = false;
    this.scene.add(this.vehicle.root);
    this.scene.add(this.vehicle.glass.mesh);
    this.scene.add(this.vehicle.fluids.group);
    this.rain = new RainWeatherSystem(this.isMobilePhone || this.constrained);
    this.replay = new ReplayRecorder(this.isMobilePhone || this.constrained);
    this.scene.add(this.rain.group);
    this.rain.attachToVehicle(this.vehicle.root);
    this.buildLatticeOverlay();

    // camera controls on canvas
    this.bindPointerEvents(this.renderer.domElement);
    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(container);

    this.loop = new FixedTimestepLoop({
      step: (dt) => this.step(dt),
      render: (alpha, frameDt) => this.render(alpha, frameDt),
      maxSubstepsPerFrame,
    });
    this.loop.start();
  }

  // ================================================================ custom map mods

  /** Loads a custom .glb/.gltf map mod from an ArrayBuffer, disposes any previous mod map, and respawns safely. */
  async loadCustomMapFromBuffer(
    id: string,
    name: string,
    buffer: ArrayBuffer,
    onProgress?: (step: string, pct: number) => void,
  ): Promise<void> {
    const nextMap = await loadModMapFromBuffer(id, name, buffer, onProgress);
    this.activateModMap(nextMap);
  }

  /** Loads a hosted custom .glb/.gltf map mod from a URL (e.g. /mods/maps/...), disposes any previous mod map, and respawns safely. */
  async loadCustomMapFromUrl(
    id: string,
    name: string,
    url: string,
    onProgress?: (step: string, pct: number) => void,
  ): Promise<void> {
    const nextMap = await loadModMapFromUrl(id, name, url, onProgress);
    this.activateModMap(nextMap);
  }

  // Built-in maps are built once and reused: rebuilding the snow valley
  // costs ~0.7 s of CPU (terrain sampling + prop placement) and churns
  // GPU buffers on every map switch. Cached maps keep their state (snow
  // ruts persist). Custom mod maps are still disposed on switch.
  private readonly builtinMapCache = new Map<string, LoadedModMap>();

  private activateModMap(nextMap: LoadedModMap): void {
    if (this.activeModMap && this.activeModMap !== nextMap) {
      this.scene.remove(this.activeModMap.group);
      if (!this.builtinMapCache.has(this.activeModMap.id)) {
        this.activeModMap.dispose();
      }
      this.activeModMap = null;
    }
    this.activeModMap = nextMap;
    this.activeMapId = nextMap.id;
    this.clearSpawnedCars();
    this.arena.setCustomMap(nextMap);
    this.scene.add(nextMap.group);
    this.replay.clear();
    this.vehicle.spawn(nextMap.spawnX, nextMap.spawnZ, 0, 0, false);
    this.snapChaseCamToVehicle();
    this.anchorFreeCamToVehicle();
    this.mobileReflBaked = false;
    // Every map switch re-applies lighting/fog for the new map (a custom mod
    // loaded after the snow valley used to keep the snow fog density).
    this.applyLightingMood(this.rain.intensity);
    this.renderDirty = true;
  }

  /** Loads the built-in giant "Alpine Snow Valley" map with roads & real-time dynamic snow clearing under tires. */
  loadSnowValley(): void {
    const lowSpec = this.isMobilePhone || this.constrained;
    let snowMap = this.builtinMapCache.get(SNOW_MAP_ID);
    if (!snowMap) {
      snowMap = buildSnowMountainArena(lowSpec);
      // Constrained devices keep the old dispose-on-switch behaviour to
      // bound GPU memory; desktop reuses the built valley.
      if (!lowSpec) this.builtinMapCache.set(SNOW_MAP_ID, snowMap);
    }
    this.activateModMap(snowMap);
    this.applyLightingMood(this.rain.intensity);
  }

  /** Unloads and disposes any active custom map mod and restores the built-in Proving Ground map. */
  restoreStockMap(): void {
    if (this.activeModMap) {
      this.scene.remove(this.activeModMap.group);
      if (!this.builtinMapCache.has(this.activeModMap.id)) {
        this.activeModMap.dispose();
      }
      this.activeModMap = null;
    }
    this.activeMapId = 'stock-proving-ground';
    this.clearSpawnedCars();
    this.arena.setCustomMap(null);
    this.replay.clear();
    this.vehicle.spawn(0, -20, 0, 0, false);
    this.snapChaseCamToVehicle();
    this.anchorFreeCamToVehicle();
    this.mobileReflBaked = false;
    this.applyLightingMood(this.rain.intensity);
    this.renderDirty = true;
  }

  // ================================================================ weather & time of day

  /**
   * Pre-bakes a lightweight procedural PMREM environment map once at startup (zero per-frame allocations)
   * so metallic paint, glass, and chrome reflect authentic outdoor Daylight or Night lightformers.
   */
  private bakeLightingEnv(mode: 'day' | 'snow' | 'night'): WebGLRenderTarget {
    const envScene = new Scene();
    const disposables: { dispose: () => void }[] = [];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    const isNight = mode === 'night';
    const isSnow = mode === 'snow';
    const domeGeo = track(new SphereGeometry(24, 24, 16));
    const domeMat = track(
      new ShaderMaterial({
        side: BackSide,
        depthWrite: false,
        uniforms: {
          uTop: { value: new Color(isNight ? 0x162652 : isSnow ? 0x2d5f9e : 0x26549c) },
          uHorizon: { value: new Color(isNight ? 0x2c4478 : isSnow ? 0xe8f2fb : 0xf0d8be) },
          uGround: { value: new Color(isNight ? 0x1e2840 : isSnow ? 0xdcebf7 : 0x2d3238) },
        },
        vertexShader: `
          varying vec3 vPos;
          void main() {
            vPos = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform vec3 uTop;
          uniform vec3 uHorizon;
          uniform vec3 uGround;
          varying vec3 vPos;
          void main() {
            vec3 d = normalize(vPos);
            vec3 col = d.y >= 0.0
              ? mix(uHorizon, uTop, pow(clamp(d.y, 0.0, 1.0), 0.55))
              : mix(uHorizon, uGround, clamp(-d.y * 4.5, 0.0, 1.0));
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      }),
    );
    envScene.add(new Mesh(domeGeo, domeMat));

    // Primary overhead sun (Day) or silver moon (Night) lightformer panel
    // Smaller, brighter sun disc => crisp specular hotspot on hood/roof clearcoat
    const keyGeo = track(new PlaneGeometry(isNight ? 7 : 6, isNight ? 7 : 6));
    const keyMat = track(
      new MeshBasicMaterial({
        color: isNight ? new Color(0x88b0f0).multiplyScalar(1.6) : new Color(0xfff4d6).multiplyScalar(5.0),
        side: BackSide,
        toneMapped: false,
      }),
    );
    const keyMesh = new Mesh(keyGeo, keyMat);
    keyMesh.position.set(13.2, 13.8, 11.4);
    keyMesh.lookAt(0, 0, 0);
    keyMesh.rotateY(Math.PI);
    envScene.add(keyMesh);

    // Subtle soft horizon fill & warm distant streetlamp highlights in Night Mode
    if (isNight) {
      const lampGeo = track(new PlaneGeometry(4.5, 1.4));
      const lampMat = track(
        new MeshBasicMaterial({
          color: new Color(0xffa64d).multiplyScalar(1.35),
          side: BackSide,
          toneMapped: false,
        }),
      );
      const lampAngles = [-2.2, -0.75, 0.9, 2.35];
      for (let i = 0; i < lampAngles.length; i++) {
        const a = lampAngles[i];
        const lm = new Mesh(lampGeo, lampMat);
        lm.position.set(Math.cos(a) * 18, 2.2, Math.sin(a) * 18);
        lm.lookAt(0, 0, 0);
        lm.rotateY(Math.PI);
        envScene.add(lm);
      }
    } else {
      // Soft bright sky fill opposite sun so shaded car panels stay sculpted & clean
      const fillGeo = track(new PlaneGeometry(16, 8));
      const fillMat = track(
        new MeshBasicMaterial({
          color: new Color(0xcfe4ff).multiplyScalar(1.15),
          side: BackSide,
          toneMapped: false,
        }),
      );
      const fillMesh = new Mesh(fillGeo, fillMat);
      fillMesh.position.set(-14, 9, -12);
      fillMesh.lookAt(0, 0, 0);
      fillMesh.rotateY(Math.PI);
      envScene.add(fillMesh);

      // High-contrast cumulus cloud lightformers (sharp bright shapes on deep-blue sky for roof/hood reflections)
      const cloudGeo = track(new PlaneGeometry(6.5, 2.4));
      const cloudMat = track(
        new MeshBasicMaterial({
          color: new Color(0xffffff).multiplyScalar(1.7),
          side: BackSide,
          toneMapped: false,
        }),
      );
      const cloudAz = [0.35, 1.4, 2.5, 3.6, 4.7, 5.6];
      const cloudEl = [0.48, 0.80, 0.42, 0.62, 0.52, 0.95];
      for (let i = 0; i < cloudAz.length; i++) {
        const el = cloudEl[i];
        const cm = new Mesh(cloudGeo, cloudMat);
        cm.position.set(Math.cos(cloudAz[i]) * Math.cos(el) * 19, Math.sin(el) * 19, Math.sin(cloudAz[i]) * Math.cos(el) * 19);
        cm.lookAt(0, 0, 0);
        cm.rotateY(Math.PI);
        envScene.add(cm);
      }

      if (isSnow) {
        // Dark alpine silhouettes low on the horizon: side panels pick up a
        // recognisable mountain band above the bright snow bounce.
        const mtnGeo = track(new PlaneGeometry(11, 3.2));
        const mtnMat = track(new MeshBasicMaterial({ color: new Color(0x39506b).multiplyScalar(0.9), side: BackSide, toneMapped: false }));
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + 0.35;
          const mm = new Mesh(mtnGeo, mtnMat);
          mm.position.set(Math.cos(a) * 20, 2.4, Math.sin(a) * 20);
          mm.lookAt(0, 2.4, 0);
          mm.rotateY(Math.PI);
          envScene.add(mm);
        }
      }
      // Crisp bright horizon line ring (clean horizon reflection across doors & side panels, above dark ground)
      const horizGeo = track(new PlaneGeometry(9.5, 0.9));
      const horizMat = track(
        new MeshBasicMaterial({
          color: new Color(0xfff3e2).multiplyScalar(1.9),
          side: BackSide,
          toneMapped: false,
        }),
      );
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const hm = new Mesh(horizGeo, horizMat);
        hm.position.set(Math.cos(a) * 20, 1.1, Math.sin(a) * 20);
        hm.lookAt(0, 1.1, 0);
        hm.rotateY(Math.PI);
        envScene.add(hm);
      }
    }

    // 256 cube is plenty for clearcoat roughness >= 0.05 and quarters the
    // VRAM of the old 512 bakes; sigma 0.04 softens lightformer edges so
    // reflections glide instead of shimmering on deformed panels.
    const rt = this.pmrem.fromScene(envScene, 0.04, 0.1, 100, { size: 256 });
    for (let i = 0; i < disposables.length; i++) disposables[i].dispose();
    return rt;
  }

  private getActiveFallbackEnv(): WebGLRenderTarget {
    if (this.nightFactor >= 0.5) return this.nightEnvRT;
    return this.activeMapId === SNOW_MAP_ID ? this.snowDayEnvRT : this.dayEnvRT;
  }

  /** Switch between Day and Night Mode (smoothly transitions sky, lighting, PMREM env & fog; auto-enables headlights). */
  setNightMode(night: boolean): void {
    const prev = this.nightMode;
    this.nightMode = night;
    this.nightTarget = night ? 1 : 0;
    if (night) this.skyDome.visible = true;
    if (night !== prev) {
      this.setHeadlights(night);
      this.mobileReflBaked = false;
      this.reflFrameCounter = 0;
    }
    this.applyLightingMood(this.rain.intensity);
    if (!this.showroomMode) {
      if (this.reflectionQuality === 'off') {
        this.scene.environment = null;
        this.scene.environmentIntensity = 0;
      } else if (this.reflectionQuality === 'high' && this.envRT) {
        this.scene.environment = this.envRT.texture;
      } else {
        this.scene.environment = this.getActiveFallbackEnv().texture;
      }
    }
    this.renderDirty = true;
  }

  isNightMode(): boolean {
    return this.nightMode;
  }

  /** Toggle or set vehicle headlights (SpotLight beams + emissive lenses + rear running lights). */
  setHeadlights(on: boolean): void {
    this.headlightsOn = on;
    this.vehicle.headlightsOn = on;
    this.renderDirty = true;
  }

  toggleHeadlights(): boolean {
    this.setHeadlights(!this.headlightsOn);
    return this.headlightsOn;
  }

  getHeadlights(): boolean {
    return this.headlightsOn;
  }

  /** Unified zero-GC Day / Night / Rain / Fog / Lightning lighting, PMREM env & fog mood controller. */
  private applyLightingMood(r: number): void {
    const n = this.nightFactor;
    const fRaw = this.fogFactor;
    const isSnow = this.activeMapId === SNOW_MAP_ID;
    // Cubic smoothstep easing for cinematic, non-linear fog roll-in & roll-out
    const f = fRaw * fRaw * (3 - 2 * fRaw);
    const flash = this.lightningFlash;
    this.skyUniforms.uNight.value = n;
    this.skyUniforms.uFog.value = f;
    if (n > 0.01 || f > 0.01) this.skyDome.visible = true;

    // Sync vehicle headlight/taillight night boost and arena roadside streetlamps (zero-alloc)
    this.vehicle.nightFactor = n;
    this.arena.setNightFactor(n);

    // Calibrated crisp Day sun (2.1) vs cobalt-blue Night moonlight (0.42)
    const dayDirI = Math.max(0.45, 2.1 - r * 1.1 - f * 1.1);
    const nightDirI = Math.max(0.18, 0.42 - r * 0.10 - f * 0.10);
    this.dirLight.intensity = dayDirI + (nightDirI - dayDirI) * n + flash * (1.75 - n * 0.2);

    this.tmpLightCol.copy(this.drySunCol).lerp(this.wetSunCol, Math.min(1, r + f * 0.80)).lerp(this.nightMoonCol, n);
    this.dirLight.color.copy(this.tmpLightCol);

    // Hemisphere sky-to-ground fill: low (0.34) so undersides & cast shadows stay genuinely dark
    const dayHemiI = 0.34 - r * 0.06 + f * 0.10;
    const nightHemiI = 0.56 - r * 0.08 + f * 0.05;
    this.hemiLight.intensity = dayHemiI + (nightHemiI - dayHemiI) * n + flash * (0.48 - n * 0.1);

    this.tmpLightCol.copy(this.dryHemiSky).lerp(this.wetHemiSky, Math.min(1, r + f * 0.72)).lerp(this.nightHemiSky, n);
    this.hemiLight.color.copy(this.tmpLightCol);
    this.hemiLight.groundColor.copy(this.dryHemiGround).lerp(this.nightHemiGround, n);

    // ACESFilmic exposure 0.80 daylight for deep contrast, no glare; rich cobalt-blue night
    this.renderer.toneMappingExposure = (0.80 - r * 0.06 - f * 0.04) * (1 - n) + (0.94 - f * 0.04) * n;

    // Reflection quality: 'off' = none, 'low' = pre-baked PMREM (fast,
    // zero per-frame cost), 'high' = live CubeCamera PMREM of the arena.
    if (!this.showroomMode) {
      if (this.reflectionQuality === 'off') {
        this.scene.environment = null;
        this.scene.environmentIntensity = 0;
      } else {
        const reflBoost = this.reflectionQuality === 'high' ? 1.05 : 1.0;
        this.scene.environmentIntensity = ((reflBoost - r * 0.08) * (1 - n) + (0.50 - r * 0.10) * n + flash * 0.35);
        const targetEnv = (this.reflectionQuality === 'high' && this.envRT
          ? this.envRT
          : this.getActiveFallbackEnv()).texture;
        if (this.scene.environment !== targetEnv) {
          this.scene.environment = targetEnv;
        }
      }
    }

    const baseSky = r > 0.001 ? this.rain.outSkyColor : SKY_COLOR;
    this.tmpSkyBg.copy(baseSky).lerp(this.nightSkyCol, n);
    if (f > 0.001) {
      this.tmpFogCol.copy(this.fogSkyCol).lerp(this.nightFogSkyCol, n);
      this.tmpSkyBg.lerp(this.tmpFogCol, f);
    }
    this.skyUniforms.uFogColor.value.copy(this.tmpSkyBg);
    if (this.scene.background instanceof Color) {
      this.scene.background.copy(this.tmpSkyBg);
    }
    if (this.scene.fog instanceof FogExp2) {
      this.scene.fog.color.copy(this.tmpSkyBg);
      // Distance haze: alpine snow valley depth cueing over the 8.4 km
      // open world (also hides far-plane pop), dense fog when Weather=Fog
      const dayFog = (isSnow ? 0.00019 : 0.000038) + r * 0.00055 + f * 0.026;
      const nightFog = (isSnow ? 0.00030 : 0.00058) + r * 0.00065 + f * 0.032;
      this.scene.fog.density = dayFog + (nightFog - dayFog) * n;
    }
  }

  /** Set weather preset ('off' | 'drizzle' | 'heavy' | 'fog') with smooth transition. */
  setWeatherMode(mode: WeatherMode): void {
    const isFog = mode === 'fog';
    this.fogTarget = isFog ? 1 : 0;
    this.rain.setWeatherMode(mode);
    this.rainIntensity = this.rain.targetIntensity;
    if (isFog || mode === 'heavy') {
      this.setHeadlights(true);
    } else if (!this.nightMode && mode === 'off') {
      this.setHeadlights(false);
    }
    this.mobileReflBaked = false; // re-bake wet reflections to match new storm/sunny/fog sky
    this.renderDirty = true;
  }

  /** Set optional rain intensity (0 = Off -> zero CPU/GPU work per frame). */
  setRainIntensity(intensity: number): void {
    const next = Math.max(0, Math.min(1, intensity));
    if (next !== this.rainIntensity) {
      this.rainIntensity = next;
      this.rain.setIntensity(next);
      this.mobileReflBaked = false;
      this.renderDirty = true;
    }
  }

  getRainIntensity(): number {
    return this.rainIntensity;
  }

  /** Zero-cost weather hook: immediately returns when rain is Off, surfaces are dry, and car is not on a wet patch. */
  private updateWeather(frameDt: number): void {
    const F = this.vehicle.getFrame();
    const onWetPatch = this.arena.isWetPatchAt(F[0], F[2]);
    if (!this.rain.isActive() && !onWetPatch) {
      const mistWet = this.fogFactor * 0.16;
      if (this.skyUniforms.uRain.value > 0 || Math.abs(this.vehicle.wetness - mistWet) > 0.002) {
        this.skyUniforms.uRain.value = 0;
        this.skyUniforms.uLightning.value = 0;
        this.lightningFlash = 0;
        this.vehicle.wetness = mistWet;
        this.arena.setWetness(mistWet);
        this.applyLightingMood(0);
      }
      return;
    }

    const S = this.vehicle.solver;
    const vx = S.vx[0] ?? 0;
    const vy = S.vy[0] ?? 0;
    const vz = S.vz[0] ?? 0;
    const speedAbs = Math.sqrt(vx * vx + vy * vy + vz * vz);
    this.vehicle.getWheelContactPositions(this.wheelSprayPos, this.wheelSprayGrounded);

    const wet = this.rain.update(
      frameDt,
      this.camera.position.x,
      this.camera.position.y,
      this.camera.position.z,
      vx,
      vy,
      vz,
      speedAbs,
      this.wheelSprayPos,
      this.wheelSprayGrounded,
      onWetPatch,
    );

    this.arena.setWetness(wet);
    this.arena.tickPuddles(frameDt);
    this.vehicle.wetness = wet;

    // Reactive storm skybox, occasional sheet lightning in heavy rain & moody overcast lighting (zero GC)
    const r = this.rain.intensity;
    this.skyUniforms.uRain.value = r;
    if (r > 0.72) {
      this.lightningTimer -= frameDt;
      if (this.lightningTimer <= 0) {
        this.lightningFlash = 0.95;
        this.lightningTimer = 7.5 + ((Math.sin(this.skyUniforms.uTime.value * 12.9898) * 43758.5453) % 1 + 1) * 4.5;
      }
    }
    if (this.lightningFlash > 0.001) {
      this.lightningFlash *= Math.exp(-9.5 * frameDt);
      if (this.lightningFlash < 0.004) this.lightningFlash = 0;
    }
    this.skyUniforms.uLightning.value = this.lightningFlash;
    this.applyLightingMood(r);
  }

  // ================================================================ loop

  private step(dt: number): void {
    if (this.replay.active || this.showroomMode) return;
    this.arena.updateDynamic(dt, this.vehicle.solver);
    this.vehicle.step(dt);
    if (this.extraVehicles.length > 0 && !this.menuDemoMode) {
      this.stepExtraVehicles(dt);
    }
    if (!this.menuDemoMode) {
      if (this.replay.isHeld) {
        const F = this.vehicle.getFrame();
        const dx = F[0] - this.replayHoldAnchorX;
        const dz = F[2] - this.replayHoldAnchorZ;
        if (dx * dx + dz * dz > 2.25 || this.vehicle.telemetry.speedKmh > 5) {
          // New drive/crash started: drop the held crash and record fresh.
          this.replay.clear();
        }
      }
      const S = this.vehicle.solver;
      const brkNow = Math.max(this.vehicle.input.brake, this.vehicle.input.handbrake);
      this.replay.record(
        dt,
        S.px,
        S.py,
        S.pz,
        S.nodeCount,
        this.writeReplayWheelsBound,
        this.vehicle.telemetry.speedKmh / 3.6,
        this.vehicle.telemetry.rpm,
        brkNow,
        this.writeReplayPartsBound,
      );
    }
    this.renderDirty = true;
  }

  private render(alpha: number, frameDt: number): void {
    if (this.contextLost) return;
    Scratch.pool.reset();
    // Smooth live Day <-> Dusk <-> Night sky transition (runs smoothly even behind Settings!)
    const dtClamp = Math.min(0.05, Math.max(0.012, frameDt));
    if (this.showroomMode) {
      if (this.showroomAutoRotate && !this.isPointerDown) {
        this.showroomTurntableYaw += dtClamp * 0.24;
        this.renderDirty = true;
      }
      if (this.showroomTurntable) {
        this.showroomTurntable.rotation.y = this.showroomTurntableYaw;
      }
      if (this.vehicle.isShowroomBouncing()) {
        this.renderDirty = true;
      }
      this.vehicle.updateShowroomPose(dtClamp, this.showroomTurntableYaw);
      if (this.vinylGizmoGroup?.visible && (this.showroomAutoRotate || this.vehicle.isShowroomBouncing())) {
        this.updateVinylGizmoTransform();
      }
      if (this.showroomTweenActive) this.renderDirty = true;
    } else {
      let moodTransitioning = false;
      if (Math.abs(this.nightFactor - this.nightTarget) > 0.002) {
        const stepN = dtClamp * 0.55;
        if (this.nightFactor < this.nightTarget) {
          this.nightFactor = Math.min(this.nightTarget, this.nightFactor + stepN);
        } else {
          this.nightFactor = Math.max(this.nightTarget, this.nightFactor - stepN);
        }
        if (Math.abs(this.nightFactor - this.nightTarget) <= 0.002) {
          this.nightFactor = this.nightTarget;
          this.mobileReflBaked = false;
        }
        moodTransitioning = true;
      }
      // Smooth live Clear <-> Fog atmospheric transition (~2.8 s cinematic roll-in/out)
      if (Math.abs(this.fogFactor - this.fogTarget) > 0.002) {
        const stepF = dtClamp * 0.36;
        if (this.fogFactor < this.fogTarget) {
          this.fogFactor = Math.min(this.fogTarget, this.fogFactor + stepF);
        } else {
          this.fogFactor = Math.max(this.fogTarget, this.fogFactor - stepF);
        }
        if (Math.abs(this.fogFactor - this.fogTarget) <= 0.002) {
          this.fogFactor = this.fogTarget;
        }
        moodTransitioning = true;
      }
      if (moodTransitioning) {
        // Subtle misty road dampness when fog is active without rain
        if (!this.rain.isActive()) {
          const mistWet = this.fogFactor * 0.16;
          this.arena.setWetness(mistWet);
          this.vehicle.wetness = mistWet;
        }
        this.applyLightingMood(this.rain.intensity);
        this.renderDirty = true;
      }
      if (this.replay.active) {
        const S = this.vehicle.solver;
        const meta = this.replay.stepPlayback(
          frameDt,
          S.px,
          S.py,
          S.pz,
          this.applyReplayWheelsLerpBound,
          this.applyReplayPartsBound,
        );
        S.snapshotStepStart();
        this.vehicle.setReplayMotion(meta.speed, meta.rpm, meta.brake);
        this.vehicle.render(1, 0);
        this.renderDirty = true;
      } else if (!this.loop.paused || this.renderDirty) {
        this.skyUniforms.uTime.value += frameDt;
        this.vehicle.render(alpha, frameDt);
        for (let i = 0; i < this.extraVehicles.length; i++) {
          const ev = this.extraVehicles[i];
          if (!ev.sleeping) ev.vehicle.render(alpha, frameDt);
        }
      }
    }
    this.updateCamera(dtClamp);
    if (this.showLattice && !this.showroomMode) this.updateLatticeOverlay();

    // Smooth cinematic orbit when Main Menu demo mode is active
    if (this.menuDemoMode && !this.showroomMode) {
      this.orbitYaw += frameDt * 0.24;
      this.orbitPitch = 0.22;
      this.orbitDist = 5.6;
      this.userDragTimer = 2.0;
      this.renderDirty = true;
    }

    // Smooth rain/wetness transition & active rain simulation (runs smoothly even while Settings is open!)
    const rainActive = !this.showroomMode && this.rain.isActive();
    const rainTransitioning = !this.showroomMode && (Math.abs(this.rain.intensity - this.rain.targetIntensity) > 0.002 || (this.rain.targetIntensity === 0 && this.rain.wetness > 0.002));
    if (!this.showroomMode && (!this.loop.paused || rainActive || rainTransitioning)) {
      this.updateWeather(dtClamp);
      if (rainActive || rainTransitioning) this.renderDirty = true;
    }

    // Skip redundant WebGL renderer.render() passes when paused and camera/scene are completely idle
    const camPos = this.camera.position;
    const camQ = this.camera.quaternion;
    const camMoved =
      Math.abs(camPos.x - this.prevCamX) > 1e-4 ||
      Math.abs(camPos.y - this.prevCamY) > 1e-4 ||
      Math.abs(camPos.z - this.prevCamZ) > 1e-4 ||
      Math.abs(camQ.x - this.prevCamQx) > 1e-4 ||
      Math.abs(camQ.y - this.prevCamQy) > 1e-4 ||
      Math.abs(camQ.z - this.prevCamQz) > 1e-4 ||
      Math.abs(camQ.w - this.prevCamQw) > 1e-4;
    if (this.loop.paused && !this.renderDirty && !camMoved && !this.menuDemoMode && !rainActive) {
      return;
    }

    // Smooth dynamic resolution scaling (caps pixelRatio <= 0.85 mobile phone, <= 1.0 4GB tablet, <= 1.5 desktop)
    this.dynamicPRCooldown -= frameDt;
    if (this.dynamicPRCooldown <= 0 && !this.menuDemoMode && !this.showroomMode && (this.currentSettings?.resolutionMode ?? 'medium') === 'medium') {
      const fms = this.loop.frameMs;
      const dpr = window.devicePixelRatio || 1;
      const maxPR = this.isMobilePhone ? Math.min(dpr, 0.85) : this.constrained ? Math.min(dpr, 1.0) : Math.min(dpr, 1.5);
      const minPR = this.isMobilePhone ? 0.65 : 0.80;
      if (fms > 17.0 && this.dynamicPRScale > minPR / Math.max(0.80, maxPR)) {
        this.dynamicPRScale = Math.max(minPR / Math.max(0.80, maxPR), this.dynamicPRScale - 0.06);
        this.renderer.setPixelRatio(Math.max(minPR, Math.min(maxPR, maxPR * this.dynamicPRScale)));
        this.dynamicPRCooldown = 1.0;
      } else if (fms < 13.5 && this.dynamicPRScale < 1.0) {
        this.dynamicPRScale = Math.min(1.0, this.dynamicPRScale + 0.04);
        this.renderer.setPixelRatio(Math.max(minPR, Math.min(maxPR, maxPR * this.dynamicPRScale)));
        this.dynamicPRCooldown = 1.5;
      }
    }

    // Live CubeCamera -> PMREM reflections (High quality only; Low uses the
    // pre-baked PMREM at zero per-frame cost):
    // - Update at most once every 180 frames AND only if the car moved > 20m or rain changed
    // - Always disable shadowMap during cubeCamera.update() so it NEVER consumes shadowMap.needsUpdate while the car is hidden!
    const FRefl = this.vehicle.getFrame();
    const reflDistSq = Number.isNaN(this.lastReflX)
      ? 1e9
      : (FRefl[0] - this.lastReflX) * (FRefl[0] - this.lastReflX) + (FRefl[2] - this.lastReflZ) * (FRefl[2] - this.lastReflZ);
    const reflWeatherChanged = Math.abs(this.rain.intensity - this.lastReflRain) > 0.08;
    // Only run live CubeCamera capture in 'high' mode
    const shouldUpdateRefl =
      !this.showroomMode &&
      this.reflectionQuality === 'high' &&
      (!this.mobileReflBaked ||
        ((this.reflFrameCounter++ % (this.isMobilePhone ? 300 : 180)) === 0 &&
          (reflDistSq > (this.isMobilePhone ? 625 : 400) || reflWeatherChanged)));

    if (shouldUpdateRefl) {
      this.mobileReflBaked = true;
      this.lastReflX = FRefl[0];
      this.lastReflZ = FRefl[2];
      this.lastReflRain = this.rain.intensity;
      this.cubeCamera.position.set(FRefl[0], FRefl[1] + 0.95, FRefl[2]);
      this.skyDome.position.copy(this.cubeCamera.position);
      const prevVis = this.vehicle.root.visible;
      const prevGlassVis = this.vehicle.glass.mesh.visible;
      const prevFluidsVis = this.vehicle.fluids.group.visible;
      const prevRainVis = this.rain.group.visible;
      const prevEnvIntensity = this.scene.environmentIntensity;
      const prevLat = this.latticeLines ? this.latticeLines.visible : false;
      const prevBlob = this.blobShadow ? this.blobShadow.visible : false;
      const prevShadowEnabled = this.renderer.shadowMap.enabled;
      const prevShadowNeeds = this.renderer.shadowMap.needsUpdate;
      const prevToneMapping = this.renderer.toneMapping;

      this.vehicle.root.visible = false;
      this.vehicle.glass.mesh.visible = false;
      this.vehicle.fluids.group.visible = false;
      this.rain.group.visible = false;
      for (let i = 0; i < this.extraVehicles.length; i++) {
        this.extraVehicles[i].vehicle.root.visible = false;
        this.extraVehicles[i].vehicle.glass.mesh.visible = false;
      }
      // Uniform-only: arena materials must not reflect the previous env
      // into the new capture (feedback / stale day-night colour).
      this.scene.environmentIntensity = 0;
      if (this.latticeLines) this.latticeLines.visible = false;
      if (this.blobShadow) this.blobShadow.visible = false;
      this.renderer.shadowMap.enabled = false;
      this.renderer.shadowMap.needsUpdate = false;
      // Disable toneMapping during CubeCamera capture so reflections are NOT double-tone-mapped dark!
      this.renderer.toneMapping = NoToneMapping;

      this.cubeCamera.update(this.renderer, this.scene);

      this.renderer.toneMapping = prevToneMapping;
      this.renderer.shadowMap.enabled = prevShadowEnabled;
      this.renderer.shadowMap.needsUpdate = prevShadowNeeds;
      this.vehicle.root.visible = prevVis;
      this.vehicle.glass.mesh.visible = prevGlassVis;
      this.vehicle.fluids.group.visible = prevFluidsVis;
      this.rain.group.visible = prevRainVis;
      for (let i = 0; i < this.extraVehicles.length; i++) {
        this.extraVehicles[i].vehicle.root.visible = true;
        this.extraVehicles[i].vehicle.glass.mesh.visible = true;
      }
      this.scene.environmentIntensity = prevEnvIntensity;
      if (this.latticeLines) this.latticeLines.visible = prevLat;
      if (this.blobShadow) this.blobShadow.visible = prevBlob;

      // Reuse the PMREM target: no GPU allocation/disposal per capture.
      this.envRT = this.pmrem.fromCubemap(this.cubeRT.texture, this.envRT ?? undefined);
      this.scene.environment = this.envRT.texture;
    }

    // Update active map dynamic features (e.g. Alpine Snow Valley real-time snow clearing under tires & snowfall)
    if (this.activeModMap?.update && !this.showroomMode) {
      this.activeModMap.setViewHint?.(
        this.camera.position.x, this.camera.position.z,
        this.overheadMapMode, this.mapZoomY,
      );
      this.vehicle.getWheelContactPositions(this.wheelSprayPos, this.wheelSprayGrounded);
      this.activeModMap.update(Math.min(0.05, frameDt), FRefl[0], FRefl[2], this.wheelSprayPos, this.wheelSprayGrounded);
    }

    // Update shadow light & blob shadow AFTER cubeCamera so the main render always gets a crisp, complete car shadow!
    this.updateShadowLight();

    this.skyDome.position.copy(this.camera.position);
    this.renderer.render(this.scene, this.camera);
    this.prevCamX = camPos.x;
    this.prevCamY = camPos.y;
    this.prevCamZ = camPos.z;
    this.prevCamQx = camQ.x;
    this.prevCamQy = camQ.y;
    this.prevCamQz = camQ.z;
    this.prevCamQw = camQ.w;
    this.renderDirty = false;

    if (!this.loggedDrawCalls) {
      this.loggedDrawCalls = true;
      console.info(
        `[FlexWeb GPU] Startup render stats: calls=${this.renderer.info.render.calls}, triangles=${this.renderer.info.render.triangles}, geometries=${this.renderer.info.memory.geometries}`,
      );
    }

    const liveTel = this.vehicle.updateTelemetry();
    const FNow = this.vehicle.getFrame();
    this.arena.updateRadarDisplay(FNow[0], FNow[2], liveTel.speedKmh);
    // Determine active surface under car for surface-aware tire screech vs gravel/sand/snow roll (zero-GC)
    let audioSurface: AudioSurfaceType = 'asphalt';
    if (this.activeMapId === SNOW_MAP_ID) {
      this.arena.groundAt(FNow[0], FNow[2], this.audioGroundSample);
      audioSurface = this.audioGroundSample.mu >= 0.85 ? 'asphalt' : 'snow';
    }
    this.sound.update(
      liveTel,
      frameDt,
      this.loop.paused || this.menuDemoMode || this.showroomMode,
      this.loop.timeScale,
      this.cameraMode === 'interior',
      audioSurface,
    );

    // Full frame-rate direct DOM HUD update (needles, speed, RPM, gear — zero React reconciliation!)
    if (this.onHudFrame) {
      this.onHudFrame(liveTel, this.loop.fps, frameDt);
    }

    // Throttled ~10 Hz React HUD state sync (damage diagram / telemetry / alerts; 15 Hz during active replay)
    this.statsTimer += frameDt;
    const statsInterval = this.replay.active ? 0.066 : 0.10;
    if (this.onStats && this.statsTimer >= statsInterval) {
      this.statsTimer = 0;
      this.onStats(this.collectStats(liveTel));
    }
  }

  captureScreenshot(quality = 0.82): string {
    try {
      this.renderer.render(this.scene, this.camera);
      return this.renderer.domElement.toDataURL('image/jpeg', quality);
    } catch {
      return '';
    }
  }

  /**
   * Photographs the front of the active vehicle inside the pure-white studio showroom
   * built underneath the map (`y = STUDIO_SHOWROOM_Y = -90`), returning a crisp 520×300 JPEG data URL.
   */
  captureStudioPortrait(quality = 0.80): string {
    const root = this.vehicle.root;
    const prevRootMat = new Matrix4().copy(root.matrix);
    const prevRootVis = root.visible;
    const prevCamPos = this.camera.position.clone();
    const prevCamQuat = this.camera.quaternion.clone();
    const prevCamUp = this.camera.up.clone();
    const prevFov = this.camera.fov;
    const prevAspect = this.camera.aspect;
    const prevFog = this.scene.fog;
    const prevBg = this.scene.background;
    const prevEnv = this.scene.environment;
    const prevSkyVis = this.skyDome.visible;
    const prevFluidsVis = this.vehicle.fluids.group.visible;
    const prevLatVis = this.latticeLines ? this.latticeLines.visible : false;
    const prevLightPos = this.dirLight.position.clone();
    const prevLightTarget = this.dirLight.target.position.clone();
    const prevBodyOpacity = this.bodyOpacity;
    let hadImpact = false;
    try {
      const W = 480;
      const H = 270;
      if (!this.studioCanvas && typeof document !== 'undefined') {
        this.studioCanvas = document.createElement('canvas');
        this.studioCanvas.width = W;
        this.studioCanvas.height = H;
      }

      // Thumbnails are always captured clean: never in X-Ray (transparent
      // body) and never with the lattice overlay, whatever the live state.
      if (prevBodyOpacity < 0.99) this.vehicle.setBodyOpacity(1.0);
      root.visible = true;

      // Ensure pristine undeformed showroom body & straight wheels even if car was mid-crash in background demo
      hadImpact = this.vehicle.solver.peakImpact > 0.05;
      if (hadImpact) {
        this.vehicle.deformer.restore(this.vehicle.restLocal);
      }

      // Place vehicle flush on the underground pure-white showroom floor at (0, STUDIO_SHOWROOM_Y, 0)
      root.matrix.makeTranslation(0, STUDIO_SHOWROOM_Y + 0.01, 0);
      root.matrixWorldNeedsUpdate = true;
      root.updateMatrixWorld(true);

      // Pure white studio environment & key lighting
      this.scene.fog = null;
      this.scene.background = new Color(0xf8fafc);
      this.scene.environment = this.studioEnvRT.texture;
      this.skyDome.visible = false;
      this.vehicle.fluids.group.visible = false;
      if (this.latticeLines) this.latticeLines.visible = false;

      this.dirLight.position.set(10, STUDIO_SHOWROOM_Y + 18, 16);
      this.dirLight.target.position.set(0, STUDIO_SHOWROOM_Y, 0);
      this.dirLight.target.updateMatrixWorld();

      // Front-focused studio portrait framing the grille, headlights, hood & front wheel
      this.camera.fov = 38;
      this.camera.aspect = W / H;
      this.camera.up.set(0, 1, 0);
      this.camera.position.set(1.55, STUDIO_SHOWROOM_Y + 1.04, 4.35);
      this.camera.lookAt(0, STUDIO_SHOWROOM_Y + 0.54, 0.45);
      this.camera.updateProjectionMatrix();

      this.renderer.render(this.scene, this.camera);

      let dataUrl = '';
      const ctx = this.studioCanvas?.getContext('2d');
      if (this.studioCanvas && ctx) {
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(0, 0, W, H);
        ctx.drawImage(this.renderer.domElement, 0, 0, W, H);
        dataUrl = this.studioCanvas.toDataURL('image/jpeg', quality);
      } else {
        dataUrl = this.renderer.domElement.toDataURL('image/jpeg', quality);
      }
      return dataUrl;
    } catch {
      return '';
    } finally {
      // Restore exact live arena state even if the capture threw, so the
      // car can never be left parked under the map or the scene left in
      // studio lighting. Re-render immediately so zero frames ever flash.
      root.matrix.copy(prevRootMat);
      root.matrixWorldNeedsUpdate = true;
      root.visible = prevRootVis;
      if (hadImpact) {
        this.vehicle.render(1, 0);
      }
      if (prevBodyOpacity < 0.99) this.vehicle.setBodyOpacity(prevBodyOpacity);
      this.scene.fog = prevFog;
      this.scene.background = prevBg;
      this.scene.environment = prevEnv;
      this.skyDome.visible = prevSkyVis;
      this.vehicle.fluids.group.visible = prevFluidsVis;
      if (this.latticeLines) this.latticeLines.visible = prevLatVis;
      this.dirLight.position.copy(prevLightPos);
      this.dirLight.target.position.copy(prevLightTarget);
      this.dirLight.target.updateMatrixWorld();

      this.camera.fov = prevFov;
      this.camera.aspect = prevAspect;
      this.camera.up.copy(prevCamUp);
      this.camera.position.copy(prevCamPos);
      this.camera.quaternion.copy(prevCamQuat);
      this.camera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.camera);
    }
  }

  /**
   * Captures a compact 320x180 3/4 studio photograph of the active customized vehicle
   * for saved config cards in the Vehicle Selector popup.
   */
  captureConfigThumbnail(quality = 0.78): string {
    if (!this.showroomMode) {
      return this.captureStudioPortrait(quality);
    }
    const prevCamPos = this.camera.position.clone();
    const prevCamQuat = this.camera.quaternion.clone();
    const prevCamUp = this.camera.up.clone();
    const prevFov = this.camera.fov;
    const prevAspect = this.camera.aspect;
    const prevBodyOpacity = this.bodyOpacity;
    const prevLatVis = this.latticeLines ? this.latticeLines.visible : false;
    try {
      const W = 320;
      const H = 180;

      // Clean capture state: no X-Ray body, no lattice (restored below).
      if (prevBodyOpacity < 0.99) this.vehicle.setBodyOpacity(1.0);
      if (this.latticeLines) this.latticeLines.visible = false;

      // Place camera at a clean front-3/4 hero angle relative to current turntable yaw
      const yaw = this.showroomTurntableYaw;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const lx = 2.85;
      const lz = 4.25;
      const camX = lx * cosY + lz * sinY;
      const camZ = -lx * sinY + lz * cosY;

      this.camera.fov = 38;
      this.camera.aspect = W / H;
      this.camera.up.set(0, 1, 0);
      this.camera.position.set(camX, SHOWROOM_STAGE_Y + 1.38, camZ);
      this.camera.lookAt(0, SHOWROOM_STAGE_Y + 0.62, 0);
      this.camera.updateProjectionMatrix();

      this.renderer.render(this.scene, this.camera);

      let dataUrl = '';
      if (typeof document !== 'undefined') {
        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = W;
        thumbCanvas.height = H;
        const ctx = thumbCanvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#0b0f17';
          ctx.fillRect(0, 0, W, H);
          ctx.drawImage(this.renderer.domElement, 0, 0, W, H);
          dataUrl = thumbCanvas.toDataURL('image/jpeg', quality);
        }
      }
      return dataUrl;
    } catch {
      return '';
    } finally {
      if (prevBodyOpacity < 0.99) this.vehicle.setBodyOpacity(prevBodyOpacity);
      if (this.latticeLines) this.latticeLines.visible = prevLatVis;
      // Restore live showroom camera immediately so no frame ever flashes
      this.camera.fov = prevFov;
      this.camera.aspect = prevAspect;
      this.camera.up.copy(prevCamUp);
      this.camera.position.copy(prevCamPos);
      this.camera.quaternion.copy(prevCamQuat);
      this.camera.updateProjectionMatrix();
      this.renderer.render(this.scene, this.camera);
    }
  }

  setMenuDemoMode(active: boolean): void {
    const wasActive = this.menuDemoMode;
    this.menuDemoMode = active;
    if (active && !wasActive) {
      // Returning to the main menu must always show the active car: make
      // sure its model is in the scene and visible, and snap the menu
      // camera behind it. (Previously, coming back in Free Cam left the
      // camera frozen at the gameplay spot while the demo car drove away,
      // so the menu track looked empty.)
      if (!this.vehicle.root.parent) this.scene.add(this.vehicle.root);
      if (!this.vehicle.glass.mesh.parent) this.scene.add(this.vehicle.glass.mesh);
      this.vehicle.root.visible = true;
      this.vehicle.glass.mesh.visible = true;
      this.snapChaseCamToVehicle();
      this.anchorFreeCamToVehicle();
      this.renderDirty = true;
    }
    if (!active) {
      this.userDragTimer = 0;
      if (wasActive) {
        // Resuming play from the menu: re-anchor the Free Cam on the car
        // instead of wherever it was left before the menu.
        this.anchorFreeCamToVehicle();
        this.renderDirty = true;
      }
    }
  }

  private ensureShowroomStage(): void {
    if (this.showroomGroup) return;
    const g = new Group();
    g.name = 'flexwebShowroomStage';

    const domeMat = new MeshBasicMaterial({ color: 0x0b0f17, side: BackSide, toneMapped: false });
    const dome = new Mesh(new SphereGeometry(28, 28, 16), domeMat);
    dome.position.set(0, SHOWROOM_STAGE_Y + 4, 0);
    g.add(dome);

    if (typeof document !== 'undefined') {
      const cv = document.createElement('canvas');
      cv.width = 512;
      cv.height = 512;
      const ctx = cv.getContext('2d');
      if (ctx) {
        const grad = ctx.createRadialGradient(256, 256, 18, 256, 256, 250);
        grad.addColorStop(0.0, '#273042');
        grad.addColorStop(0.36, '#141925');
        grad.addColorStop(0.74, '#0c1018');
        grad.addColorStop(1.0, '#090c12');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 512, 512);

        ctx.strokeStyle = 'rgba(245, 158, 11, 0.22)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(256, 256, 128, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(256, 256, 178, 0, Math.PI * 2);
        ctx.stroke();
      }
      this.showroomFloorTex = new CanvasTexture(cv);
      this.showroomFloorTex.colorSpace = SRGBColorSpace;
    }

    const floorMat = new MeshStandardMaterial({
      color: 0xffffff,
      map: this.showroomFloorTex,
      roughness: 0.42,
      metalness: 0.25,
      envMapIntensity: 0.75,
    });
    const studioFloor = new Mesh(new CircleGeometry(22, 48), floorMat);
    studioFloor.rotation.x = -Math.PI / 2;
    studioFloor.position.set(0, SHOWROOM_STAGE_Y - 0.002, 0);
    studioFloor.receiveShadow = true;
    g.add(studioFloor);

    const plinthMat = new MeshStandardMaterial({
      color: 0x161a22,
      roughness: 0.34,
      metalness: 0.72,
      envMapIntensity: 1.15,
    });
    const turntable = new Mesh(new CylinderGeometry(3.10, 3.24, 0.06, 48), plinthMat);
    turntable.position.set(0, SHOWROOM_STAGE_Y + 0.03, 0);
    turntable.receiveShadow = true;
    const rimMat = new MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.78,
      roughness: 0.28,
      metalness: 0.4,
    });
    const rimRing = new Mesh(new TorusGeometry(3.12, 0.014, 8, 64), rimMat);
    rimRing.rotation.x = Math.PI / 2;
    rimRing.position.y = 0.028;
    turntable.add(rimRing);
    g.add(turntable);
    this.showroomTurntable = turntable;

    const rimLight = new DirectionalLight(0x9ec5ff, 1.45);
    rimLight.position.set(-7.5, SHOWROOM_STAGE_Y + 5.8, -8.2);
    rimLight.target.position.set(0, SHOWROOM_STAGE_Y + 0.5, 0);
    rimLight.castShadow = false;
    g.add(rimLight);
    g.add(rimLight.target);

    const wheelFill = new PointLight(0xffe8cc, 0.90, 14);
    wheelFill.position.set(3.8, SHOWROOM_STAGE_Y + 1.15, 4.2);
    wheelFill.castShadow = false;
    g.add(wheelFill);

    g.visible = false;
    this.scene.add(g);
    this.showroomGroup = g;
  }

  setShowroomMode(enabled: boolean): void {
    if (enabled) {
      this.ensureShowroomStage();
      if (!this.showroomMode) {
        this.showroomSavedFog = this.scene.fog as FogExp2 | null;
        this.showroomSavedSkyVis = this.skyDome.visible;
        this.showroomSavedShadowsEnabled = this.renderer.shadowMap.enabled;
      }
      this.showroomMode = true;
      if (this.showroomGroup) this.showroomGroup.visible = true;
      this.scene.fog = null;
      if (this.scene.background instanceof Color) this.scene.background.copy(this.showroomBgCol);
      this.scene.environment = this.studioEnvRT.texture;
      this.scene.environmentIntensity = 0.95;
      this.skyDome.visible = false;
      if (this.blobShadow) this.blobShadow.visible = false;
      if (this.latticeLines) this.latticeLines.visible = false;
      this.vehicle.fluids.group.visible = false;
      this.vehicle.root.visible = true;
      this.vehicle.glass.mesh.visible = true;

      this.dirLight.intensity = 1.70;
      this.dirLight.color.setHex(0xfff7ed);
      this.hemiLight.intensity = 0.50;
      this.hemiLight.color.setHex(0xdbeafe);
      this.renderer.toneMappingExposure = 0.95;
      this.dirLight.shadow.camera.left = -4.4;
      this.dirLight.shadow.camera.right = 4.4;
      this.dirLight.shadow.camera.top = 4.4;
      this.dirLight.shadow.camera.bottom = -4.4;
      this.dirLight.shadow.camera.updateProjectionMatrix();

      this.showroomTurntableYaw = 0;
      if (this.showroomTurntable) this.showroomTurntable.rotation.y = 0;
      this.applySavedCustomizationForCar(this.activeCarId);
      this.vehicle.enterShowroomPose(SHOWROOM_STAGE_Y + 0.06);
      this.setShowroomCameraFocus('hero', true);
      this.camera.fov = 42;
      this.camera.updateProjectionMatrix();
      this.renderer.shadowMap.needsUpdate = true;
      this.renderDirty = true;
    } else if (this.showroomMode) {
      this.showroomMode = false;
      if (this.showroomGroup) this.showroomGroup.visible = false;
      if (this.vinylGizmoGroup) this.vinylGizmoGroup.visible = false;
      this.vinylDragMode = 'none';
      this.vehicle.exitShowroomPose();
      this.vehicle.fluids.group.visible = true;
      this.scene.fog = this.showroomSavedFog;
      this.skyDome.visible = this.showroomSavedSkyVis;

      const d = this.shadowFrustumHalf;
      this.dirLight.shadow.camera.left = -d;
      this.dirLight.shadow.camera.right = d;
      this.dirLight.shadow.camera.top = d;
      this.dirLight.shadow.camera.bottom = -d;
      this.dirLight.shadow.camera.updateProjectionMatrix();

      this.applyLightingMood(this.rain.intensity);
      if (this.reflectionQuality === 'off') {
        this.scene.environment = null;
        this.scene.environmentIntensity = 0;
      } else if (this.reflectionQuality === 'high' && this.envRT) {
        this.scene.environment = this.envRT.texture;
      } else {
        this.scene.environment = this.getActiveFallbackEnv().texture;
      }
      if (this.latticeLines) this.latticeLines.visible = this.showLattice;
      const useBlob =
        (this.isMobilePhone ||
          this.currentSettings?.shadowQuality === 'off' ||
          this.currentSettings?.resolutionMode === 'low') &&
        this.currentSettings?.shadowQuality !== 'off';
      this.ensureBlobShadow(Boolean(useBlob));

      this.camera.fov = 62;
      this.camera.updateProjectionMatrix();
      this.userDragTimer = 0;
      this.lastShadowX = Number.NaN;
      this.mobileReflBaked = false;
      this.renderer.shadowMap.enabled = this.showroomSavedShadowsEnabled || this.renderer.shadowMap.enabled;
      this.renderer.shadowMap.needsUpdate = true;
      this.renderDirty = true;
    }
  }

  setShowroomCameraFocus(focus: ShowroomCameraFocus, instant = false): void {
    switch (focus) {
      case 'wheels':
        this.showroomTargetYaw = 1.28;
        this.showroomTargetPitch = 0.14;
        this.showroomTargetDist = 4.05;
        this.showroomLookX = 0;
        this.showroomLookY = SHOWROOM_STAGE_Y + 0.42;
        this.showroomLookZ = 0.50;
        break;
      case 'stance':
        this.showroomTargetYaw = 1.48;
        this.showroomTargetPitch = 0.08;
        this.showroomTargetDist = 4.55;
        this.showroomLookX = 0;
        this.showroomLookY = SHOWROOM_STAGE_Y + 0.46;
        this.showroomLookZ = 0.0;
        break;
      case 'rear':
        this.showroomTargetYaw = 2.62;
        this.showroomTargetPitch = 0.22;
        this.showroomTargetDist = 4.95;
        this.showroomLookX = 0;
        this.showroomLookY = SHOWROOM_STAGE_Y + 0.62;
        this.showroomLookZ = -0.20;
        break;
      case 'top':
        this.showroomTargetYaw = 0.35;
        this.showroomTargetPitch = 0.92;
        this.showroomTargetDist = 5.65;
        this.showroomLookX = 0;
        this.showroomLookY = SHOWROOM_STAGE_Y + 0.50;
        this.showroomLookZ = 0.0;
        break;
      case 'hero':
      default:
        this.showroomTargetYaw = 0.62;
        this.showroomTargetPitch = 0.21;
        this.showroomTargetDist = 5.05;
        this.showroomLookX = 0;
        this.showroomLookY = SHOWROOM_STAGE_Y + 0.60;
        this.showroomLookZ = 0.15;
        break;
    }
    if (instant) {
      this.orbitYaw = this.showroomTargetYaw;
      this.orbitPitch = this.showroomTargetPitch;
      this.orbitDist = this.showroomTargetDist;
      const cp = Math.cos(this.orbitPitch), sp = Math.sin(this.orbitPitch);
      const cy = Math.cos(this.orbitYaw), sy = Math.sin(this.orbitYaw);
      this.camLook.set(this.showroomLookX, this.showroomLookY, this.showroomLookZ);
      this.camPos.set(
        this.showroomLookX + this.orbitDist * cp * sy,
        Math.max(SHOWROOM_STAGE_Y + 0.22, this.showroomLookY + this.orbitDist * sp),
        this.showroomLookZ + this.orbitDist * cp * cy,
      );
      this.camera.position.copy(this.camPos);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.camLook);
      this.showroomTweenActive = false;
    } else {
      this.showroomTweenActive = true;
    }
    this.renderDirty = true;
  }

  setShowroomAutoRotate(enabled: boolean): void {
    this.showroomAutoRotate = enabled;
    this.renderDirty = true;
  }

  resetShowroomCamera(): void {
    this.showroomTurntableYaw = 0;
    if (this.showroomTurntable) this.showroomTurntable.rotation.y = 0;
    this.setShowroomCameraFocus('hero', false);
  }

  triggerShowroomBounce(): void {
    if (!this.showroomMode) return;
    this.vehicle.triggerShowroomBounce();
    this.renderDirty = true;
  }

  /** Syncs the 3D Showroom blue rotation gizmo ring & direct-drag handlers with the active Livery tab. */
  setShowroomVinylGizmo(state: VinylGizmoState | null, callbacks?: VinylGizmoCallbacks): void {
    this.vinylGizmoState = state;
    if (callbacks) this.vinylGizmoCallbacks = callbacks;
    if (!state || !state.selectedId || !this.showroomMode) {
      if (this.vinylGizmoGroup) this.vinylGizmoGroup.visible = false;
      this.vinylDragMode = 'none';
      this.renderDirty = true;
      return;
    }
    this.ensureVinylGizmo();
    this.updateVinylGizmoTransform();
    this.renderDirty = true;
  }

  private ensureVinylGizmo(): void {
    if (this.vinylGizmoGroup) return;
    const g = new Group();
    g.name = 'flexwebVinylGizmo';

    // Crisp 3D-modeling style blue rotation ring (renders cleanly over paint with zero z-fighting)
    const ringMat = new MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.94,
      depthTest: false,
      toneMapped: false,
    });
    const ring = new Mesh(new TorusGeometry(0.27, 0.011, 10, 48), ringMat);
    ring.renderOrder = 999;
    g.add(ring);

    // Subtle outer blue glow halo
    const haloMat = new MeshBasicMaterial({
      color: 0x0284c7,
      transparent: true,
      opacity: 0.28,
      depthTest: false,
      toneMapped: false,
    });
    const halo = new Mesh(new TorusGeometry(0.27, 0.026, 8, 48), haloMat);
    halo.renderOrder = 998;
    g.add(halo);

    // Translucent inner blue drag pad (drag center to move vinyl across the car)
    const discMat = new MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.14,
      side: DoubleSide,
      depthTest: false,
      toneMapped: false,
    });
    const disc = new Mesh(new CircleGeometry(0.16, 28), discMat);
    disc.renderOrder = 997;
    g.add(disc);

    // Center anchor dot
    const dotMat = new MeshBasicMaterial({
      color: 0xe0f2fe,
      depthTest: false,
      toneMapped: false,
      side: DoubleSide,
    });
    const dot = new Mesh(new CircleGeometry(0.022, 16), dotMat);
    dot.renderOrder = 1000;
    g.add(dot);

    // Rotating handle knob + radial pointer needle along the blue ring
    const handlePivot = new Group();
    const stemMat = new MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
      toneMapped: false,
      side: DoubleSide,
    });
    const stem = new Mesh(new PlaneGeometry(0.012, 0.27), stemMat);
    stem.position.set(0, 0.135, 0);
    stem.renderOrder = 1000;
    handlePivot.add(stem);

    const knobMat = new MeshBasicMaterial({
      color: 0xffffff,
      depthTest: false,
      toneMapped: false,
    });
    const knob = new Mesh(new SphereGeometry(0.032, 12, 10), knobMat);
    knob.position.set(0, 0.27, 0);
    knob.renderOrder = 1002;
    handlePivot.add(knob);

    const knobRingMat = new MeshBasicMaterial({
      color: 0x0ea5e9,
      depthTest: false,
      toneMapped: false,
    });
    const knobRing = new Mesh(new TorusGeometry(0.042, 0.008, 8, 20), knobRingMat);
    knobRing.position.set(0, 0.27, 0);
    knobRing.renderOrder = 1001;
    handlePivot.add(knobRing);

    g.add(handlePivot);
    g.visible = false;
    this.scene.add(g);
    this.vinylGizmoGroup = g;
    this.vinylGizmoHandlePivot = handlePivot;
  }

  private getCarBodyMeshes(): Mesh[] {
    return this.vehicle.getVisibleBodyMeshes();
  }

  private updateVinylGizmoTransform(): void {
    if (!this.vinylGizmoGroup || !this.showroomMode || !this.vinylGizmoState?.selectedId) {
      if (this.vinylGizmoGroup) this.vinylGizmoGroup.visible = false;
      return;
    }
    const layer = this.vinylGizmoState.layers.find((l) => l.id === this.vinylGizmoState?.selectedId);
    if (!layer) {
      this.vinylGizmoGroup.visible = false;
      return;
    }

    const P = this.vehicle.profile;
    const yBase = Math.max(0.04, P.floorY - 0.06);
    const theta = (layer.x - 0.5) * Math.PI;
    const localZ = layer.y * (P.halfL * 2) - P.halfL;

    // Cast an inward ray from outside the car toward the car centerline at the vinyl's cylindrical (u, v)
    this.vehicle.root.updateMatrixWorld(true);
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    this.vinylRayOrigin.set(sinT * 3.2, yBase + cosT * 3.2, localZ).applyMatrix4(this.vehicle.root.matrixWorld);
    this.vinylLocalPt.set(0, yBase, localZ).applyMatrix4(this.vehicle.root.matrixWorld);
    this.vinylRayDir.subVectors(this.vinylLocalPt, this.vinylRayOrigin).normalize();

    this.vinylRaycaster.set(this.vinylRayOrigin, this.vinylRayDir);
    const hits = this.vinylRaycaster.intersectObjects(this.getCarBodyMeshes(), false);

    if (hits.length > 0) {
      const hit = hits[0];
      if (hit.face) {
        this.vinylHitNormal.copy(hit.face.normal).transformDirection(hit.object.matrixWorld).normalize();
      } else {
        this.vinylHitNormal.copy(this.vinylRayDir).negate();
      }
      // Ensure normal faces outward toward the ray origin
      if (this.vinylHitNormal.dot(this.vinylRayDir) > 0) this.vinylHitNormal.negate();

      this.vinylGizmoGroup.position.copy(hit.point).addScaledVector(this.vinylHitNormal, 0.032);
      this.vinylGizmoGroup.quaternion.setFromUnitVectors(this.vinylZAxis, this.vinylHitNormal);
      if (this.vinylGizmoHandlePivot) {
        this.vinylGizmoHandlePivot.rotation.z = (-layer.rotation * Math.PI) / 180;
      }
      this.vinylGizmoGroup.visible = true;
    } else {
      // Fallback approximate surface point if ray misses a cutout
      const approxR = Math.max(P.width * 0.52, P.height * 0.65);
      this.vinylLocalPt.set(sinT * approxR, yBase + cosT * approxR, localZ).applyMatrix4(this.vehicle.root.matrixWorld);
      this.vinylHitNormal.set(sinT, cosT, 0).transformDirection(this.vehicle.root.matrixWorld).normalize();
      this.vinylGizmoGroup.position.copy(this.vinylLocalPt);
      this.vinylGizmoGroup.quaternion.setFromUnitVectors(this.vinylZAxis, this.vinylHitNormal);
      if (this.vinylGizmoHandlePivot) {
        this.vinylGizmoHandlePivot.rotation.z = (-layer.rotation * Math.PI) / 180;
      }
      this.vinylGizmoGroup.visible = true;
    }
  }

  private raycastCarForLiveryUV(clientX: number, clientY: number): { u: number; v: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.vinylNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.vinylRaycaster.setFromCamera(this.vinylNdc, this.camera);
    const hits = this.vinylRaycaster.intersectObjects(this.getCarBodyMeshes(), false);
    if (hits.length === 0) return null;

    this.vehicle.root.updateMatrixWorld(true);
    this.vinylInvMat.copy(this.vehicle.root.matrixWorld).invert();
    this.vinylLocalPt.copy(hits[0].point).applyMatrix4(this.vinylInvMat);

    const P = this.vehicle.profile;
    const yBase = Math.max(0.04, P.floorY - 0.06);
    const invLen = 1 / Math.max(1.5, P.halfL * 2);
    const theta = Math.atan2(this.vinylLocalPt.x, Math.max(0.05, this.vinylLocalPt.y - yBase));
    const u = Math.max(0.02, Math.min(0.98, 0.5 + theta / Math.PI));
    const v = Math.max(0.02, Math.min(0.98, (this.vinylLocalPt.z + P.halfL) * invLen));
    return { u, v };
  }

  getVehicleMassKg(): number {
    return Math.round(this.vehicle.totalMass);
  }

  applyVehicleCustomization(cfg: VehicleCustomization, targetCarId?: string): void {
    const carId = targetCarId || this.activeCarId;
    this.customizationByCar[carId] = cfg;
    const hexNum = parseInt(cfg.paint.colorHex.replace('#', ''), 16);
    if (Number.isFinite(hexNum)) {
      this.paintByCar[carId] = hexNum;
    }
    if (carId === this.activeCarId) {
      this.vehicle.applyCustomization(cfg, this.isMobilePhone || this.constrained);
      if (this.showroomMode) {
        this.vehicle.updateShowroomPose(0, this.showroomTurntableYaw);
        this.renderer.shadowMap.needsUpdate = true;
      }
      this.renderDirty = true;
    }
  }

  private applySavedCustomizationForCar(carId: string, fallbackPaintHex?: number): void {
    let cfg = this.customizationByCar[carId];
    if (!cfg) {
      const legacyHex = this.paintByCar[carId] ?? fallbackPaintHex;
      const fallbackStr = migrateLegacyPaintHex(
        carId,
        legacyHex !== undefined ? `#${legacyHex.toString(16).padStart(6, '0')}` : getDefaultPaintHex(carId),
      );
      cfg = loadVehicleCustomization(carId, fallbackStr);
      this.customizationByCar[carId] = cfg;
    }
    this.vehicle.applyCustomization(cfg, this.isMobilePhone || this.constrained);
  }

  setOverheadMapMode(active: boolean): void {
    this.overheadMapMode = active;
    const fog = this.scene.fog as FogExp2 | null;
    if (active) {
      this.recenterMap();
      this.camera.far = this.activeMapId === SNOW_MAP_ID ? 17000 : 6500;
      this.camera.updateProjectionMatrix();
      if (fog) fog.density = 0;
    } else {
      const snowWorld = this.activeMapId === SNOW_MAP_ID;
      const targetFar = this.isMobilePhone
        ? (snowWorld ? 3400 : 1600) // > sky-dome radius 3000
        : this.constrained
          ? Math.min(snowWorld ? 7200 : 3500, Math.max(this.currentSettings?.drawDistance ?? 3500, snowWorld ? 7200 : 0))
          : Math.max(snowWorld ? 9800 : 2200, Math.min(9800, this.currentSettings?.drawDistance ?? 3600));
      this.camera.far = targetFar;
      this.camera.updateProjectionMatrix();
      this.applyLightingMood(this.rain.intensity);
    }
    this.renderDirty = true;
  }

  /** Zooms the interactive overhead map camera in (factor < 1) or out (factor > 1). */
  zoomMapBy(factor: number): void {
    const maxZoom = this.activeMapId === SNOW_MAP_ID ? 12500 : 3800;
    this.mapZoomY = Math.max(140, Math.min(maxZoom, this.mapZoomY * factor));
  }

  /** Re-centers the overhead map camera on the full map (8.4 km snow world / 2 km Proving Ground, or vehicle). */
  recenterMap(toVehicle = false): void {
    const snowWorld = this.activeMapId === SNOW_MAP_ID;
    const panLimit = snowWorld ? 4200 : 1000;
    if (toVehicle) {
      const F = this.vehicle.getFrame();
      this.mapPanX = Math.max(-panLimit, Math.min(panLimit, F[0]));
      this.mapPanZ = Math.max(-panLimit, Math.min(panLimit, F[2]));
      this.mapZoomY = 480;
    } else {
      this.mapPanX = 0;
      this.mapPanZ = 0;
      this.mapZoomY = snowWorld ? 10800 : 2500;
    }
  }

  /** Projects a 3D world point onto 2D viewport pixel coordinates for overhead Map markers. */
  projectWorldToScreen(wx: number, wy: number, wz: number): { x: number; y: number; visible: boolean } {
    this.projVec.set(wx, wy, wz).project(this.camera);
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    const visible = this.projVec.z >= -1 && this.projVec.z <= 1;
    return {
      x: (this.projVec.x * 0.5 + 0.5) * w,
      y: (-this.projVec.y * 0.5 + 0.5) * h,
      visible,
    };
  }

  applySettings(s: SimulatorSettings): void {
    this.currentSettings = s;
    // 1. General driving assists (default ON, honoring explicit SimulatorSettings overrides) & steering sensitivity
    this.vehicle.steeringSensitivity = s.steeringSensitivity;
    this.vehicle.absEnabled = s.absEnabled !== false;
    this.vehicle.tcsEnabled = s.tcsEnabled !== false;
    this.vehicle.escEnabled = s.escEnabled !== false;
    this.vehicle.transmissionMode = s.transmissionMode;

    // 2. Sounds volumes & mute
    this.sound.setVolumes(s.masterVolume, s.engineVolume, s.effectsVolume, s.muted);

    // 3. Graphics: Shadows (Mobile phones ALWAYS use ultra-fast contact blob shadow; Desktop scales up to crisp 2048×2048)
    const isLowPerf = s.resolutionMode === 'low' || this.isMobilePhone;
    if (this.isMobilePhone || s.shadowQuality === 'off' || s.resolutionMode === 'low') {
      this.renderer.shadowMap.enabled = false;
      this.dirLight.castShadow = false;
      this.ensureBlobShadow(s.shadowQuality !== 'off');
    } else {
      this.ensureBlobShadow(false);
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.autoUpdate = false;
      this.dirLight.castShadow = true;
      const sz = this.constrained
        ? (s.shadowQuality === 'high' ? 1024 : 512)
        : (s.shadowQuality === 'high' ? 2048 : 1024);
      if (this.dirLight.shadow.mapSize.x !== sz) {
        this.dirLight.shadow.mapSize.set(sz, sz);
        this.dirLight.shadow.map?.dispose();
        this.dirLight.shadow.map = null;
      }
      this.lastShadowX = Number.NaN;
      this.renderer.shadowMap.needsUpdate = true;
    }

    // 4. Strict fixed-timestep substeps (8 desktop, 6 mobile/tablet) + throttled normals on mobile
    this.vehicle.solver.substeps = this.loop.maxSubstepsPerFrame;
    this.vehicle.deformer.lowQualityNormals = isLowPerf;

    // 5. Graphics: Reflections ('off' = disabled, 'low' = pre-baked PMREM fast, 'high' = live CubeCamera PMREM)
    this.reflectionQuality = s.reflectionQuality;
    if (s.reflectionQuality === 'high') {
      this.mobileReflBaked = false;
    }
    this.applyLightingMood(this.rain.intensity);

    // 6. Graphics: Pixel Quality — 'ultra' unlocks max safe native pixel ratio without triggering mobile WebGL OOM crashes
    this.dynamicPRScale = 1.0;
    const dpr = window.devicePixelRatio || 1;
    let targetPR: number;
    if (s.resolutionMode === 'ultra') {
      // Cap total framebuffer pixels safely for mobile/tablet GPUs so Ultra gives max crispness without OOM context loss
      const cssW = Math.max(320, this.container.clientWidth || window.innerWidth || 1280);
      const cssH = Math.max(240, this.container.clientHeight || window.innerHeight || 720);
      const maxPixels = this.isMobilePhone ? 2_400_000 : this.constrained ? 3_400_000 : 8_300_000;
      const safeMaxPR = Math.sqrt(maxPixels / (cssW * cssH));
      targetPR = Math.max(1.0, Math.min(dpr, 3.0, safeMaxPR));
    } else if (this.isMobilePhone) {
      targetPR = s.resolutionMode === 'low' ? Math.min(dpr, 0.75) : Math.min(dpr, 1.0);
    } else if (this.constrained) {
      targetPR = s.resolutionMode === 'low' ? Math.min(dpr, 0.80) : Math.min(dpr, 1.0);
    } else if (s.resolutionMode === 'low') {
      targetPR = Math.min(dpr, 0.90);
    } else {
      targetPR = Math.min(dpr, 1.5);
    }
    const prevPR = this.renderer.getPixelRatio();
    if (Math.abs(targetPR - prevPR) > 0.015) {
      this.renderer.setPixelRatio(targetPR);
      this.onResize();
    }
    this.renderDirty = true;

    // 7. Graphics: Draw Distance (1600m max on mobile phones, 3500m cap on 4GB tablets,
    // configurable up to 5000m on desktop; the 8.4 km snow open world gets a longer
    // far plane so its mountain perimeter never clips, fog hides the pop-in)
    if (!this.overheadMapMode) {
      const snowWorld = this.activeMapId === SNOW_MAP_ID;
      this.camera.far = this.isMobilePhone
        ? (snowWorld ? 3400 : 1600) // > sky-dome radius 3000
        : this.constrained
          ? Math.min(snowWorld ? 7200 : 3500, Math.max(s.drawDistance || 3500, snowWorld ? 7200 : 0))
          : Math.max(snowWorld ? 9800 : 2200, Math.min(9800, s.drawDistance || 3600));
      this.camera.updateProjectionMatrix();
    }
    this.skyDome.visible = s.skyboxClouds || (s.timeOfDay === 'night');
    this.setWeatherMode(s.weatherMode ?? 'off');
    this.setNightMode((s.timeOfDay ?? 'day') === 'night');
  }

  unlockAudio(): void {
    this.sound.unlock();
  }

  setSoundEnabled(on: boolean): void {
    this.sound.unlock();
    this.sound.setEnabled(on);
    if (this.onStats) this.onStats(this.collectStats());
  }

  enterReplay(): boolean {
    if (this.replay.active) return true;
    const S = this.vehicle.solver;
    const liveBrk = Math.max(this.vehicle.input.brake, this.vehicle.input.handbrake);
    const ok = this.replay.enter(
      S.px,
      S.py,
      S.pz,
      S.vx,
      S.vy,
      S.vz,
      this.writeReplayWheelsBound,
      S.qx,
      S.qy,
      S.qz,
      liveBrk,
      this.writeReplayPartsBound,
    );
    if (ok) {
      this.renderDirty = true;
      if (this.onStats) this.onStats(this.collectStats());
    }
    return ok;
  }

  exitReplay(): void {
    if (!this.replay.active) return;
    const S = this.vehicle.solver;
    this.replay.exit(
      S.px,
      S.py,
      S.pz,
      S.vx,
      S.vy,
      S.vz,
      this.applyReplayWheelsBound,
      S.qx,
      S.qy,
      S.qz,
      this.applyReplayPartsBound,
    );
    this.vehicle.replayBrakeOverride = -1;
    // Keep the recording available after EXIT (same held state as after
    // Repair/Respawn): it is only dropped once the car actually drives off
    // (> 1.5 m from here or > 5 km/h, see step()).
    this.replay.hold();
    const F = this.vehicle.getFrame();
    this.replayHoldAnchorX = F[0];
    this.replayHoldAnchorZ = F[2];
    S.snapshotStepStart();
    this.vehicle.render(1, 0);
    this.renderDirty = true;
    if (this.onStats) this.onStats(this.collectStats());
  }

  setReplayPlaying(playing: boolean): void {
    this.replay.playing = playing;
    this.renderDirty = true;
    if (this.onStats) this.onStats(this.collectStats());
  }

  setReplaySpeed(speed: number): void {
    this.replay.speed = speed;
    this.renderDirty = true;
    if (this.onStats) this.onStats(this.collectStats());
  }

  seekReplay(norm01: number): void {
    this.replay.seek(norm01);
    this.renderDirty = true;
    if (this.onStats) this.onStats(this.collectStats());
  }

  collectStats(tel?: VehicleTelemetry): EngineStats {
    return {
      fps: this.loop.fps,
      frameMs: this.loop.frameMs,
      physicsMs: this.loop.physicsMs,
      resetMs: this.lastResetMs,
      heapMB: heapUsedMB(),
      pixelRatio: this.renderer.getPixelRatio(),
      cameraMode: this.cameraMode,
      timeScale: this.loop.timeScale,
      paused: this.loop.paused,
      showLattice: this.showLattice,
      soundEnabled: this.sound.isEnabled(),
      bodyOpacity: this.bodyOpacity,
      activeCarId: this.activeCarId,
      telemetry: tel ?? this.vehicle.updateTelemetry(),
      replay: this.replay.getUIState(),
    };
  }

  // ================================================================ camera

  private updateCamera(dt: number): void {
    if (this.showroomMode) {
      this.camera.up.set(0, 1, 0);
      const safeDt = Math.min(0.05, Math.max(0.004, dt));
      if (this.showroomTweenActive) {
        const tk = 1 - Math.exp(-8.5 * safeDt);
        // Shortest angular interpolation on yaw
        let dYaw = this.showroomTargetYaw - this.orbitYaw;
        while (dYaw > Math.PI) dYaw -= Math.PI * 2;
        while (dYaw < -Math.PI) dYaw += Math.PI * 2;
        this.orbitYaw += dYaw * tk;
        this.orbitPitch += (this.showroomTargetPitch - this.orbitPitch) * tk;
        this.orbitDist += (this.showroomTargetDist - this.orbitDist) * tk;
        if (
          Math.abs(dYaw) < 0.005 &&
          Math.abs(this.showroomTargetPitch - this.orbitPitch) < 0.004 &&
          Math.abs(this.showroomTargetDist - this.orbitDist) < 0.015
        ) {
          this.orbitYaw = this.showroomTargetYaw;
          this.orbitPitch = this.showroomTargetPitch;
          this.orbitDist = this.showroomTargetDist;
          this.showroomTweenActive = false;
        }
      }
      const targetLook = Scratch.v0.set(this.showroomLookX, this.showroomLookY, this.showroomLookZ);
      const lk = 1 - Math.exp(-10.0 * safeDt);
      this.camLook.lerp(targetLook, lk);
      const cp = Math.cos(this.orbitPitch), sp = Math.sin(this.orbitPitch);
      const cy = Math.cos(this.orbitYaw), sy = Math.sin(this.orbitYaw);
      const desired = Scratch.v1.set(
        this.camLook.x + this.orbitDist * cp * sy,
        Math.max(SHOWROOM_STAGE_Y + 0.18, this.camLook.y + this.orbitDist * sp),
        this.camLook.z + this.orbitDist * cp * cy,
      );
      this.camPos.lerp(desired, lk);
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      return;
    }

    if (this.overheadMapMode) {
      this.camera.up.set(0, 1, 0);
      const mapPos = Scratch.v0.set(this.mapPanX, this.mapZoomY, this.mapPanZ - this.mapZoomY * 0.08);
      const mapLook = Scratch.v1.set(this.mapPanX, 0, this.mapPanZ);
      const k = 1 - Math.exp(-5.4 * dt);
      this.camPos.lerp(mapPos, k);
      this.camLook.lerp(mapLook, k);
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      return;
    }

    // The menu demo always frames the car with the chase camera, whatever
    // mode gameplay was left in (Free Cam / interior / ...): the demo car
    // must stay visible behind the main menu. The gameplay mode itself is
    // untouched and resumes when leaving the menu.
    const effectiveMode: CameraMode = this.menuDemoMode ? 'chase' : this.cameraMode;

    if (effectiveMode === 'freecam') {
      const safeDt = Math.min(0.05, Math.max(0.001, dt));
      const cosP = Math.cos(this.freeCamPitch);
      const sinP = Math.sin(this.freeCamPitch);
      const sinY = Math.sin(this.freeCamYaw);
      const cosY = Math.cos(this.freeCamYaw);
      const fx = sinY * cosP, fy = sinP, fz = cosY * cosP;
      const rx = -cosY, rz = sinY;
      const speed = this.freeCamSpeed * (this.freeCamFast ? 2.6 : 1.0);
      const tx = (fx * this.freeCamFwd + rx * this.freeCamRight) * speed;
      const ty = (fy * this.freeCamFwd + this.freeCamUp) * speed;
      const tz = (fz * this.freeCamFwd + rz * this.freeCamRight) * speed;
      const damp = 1 - Math.exp(-10.0 * safeDt);
      this.freeCamVel.x += (tx - this.freeCamVel.x) * damp;
      this.freeCamVel.y += (ty - this.freeCamVel.y) * damp;
      this.freeCamVel.z += (tz - this.freeCamVel.z) * damp;
      this.freeCamPos.x += this.freeCamVel.x * safeDt;
      this.freeCamPos.y += this.freeCamVel.y * safeDt;
      this.freeCamPos.z += this.freeCamVel.z * safeDt;
      this.arena.groundAt(this.freeCamPos.x, this.freeCamPos.z, this.blobGround, this.freeCamPos.y);
      const minCamY = this.blobGround.h + 0.35;
      if (this.freeCamPos.y < minCamY) this.freeCamPos.y = minCamY;
      this.camera.up.set(0, 1, 0);
      this.camera.position.copy(this.freeCamPos);
      this.camera.lookAt(
        this.freeCamPos.x + fx * 10,
        this.freeCamPos.y + fy * 10,
        this.freeCamPos.z + fz * 10,
      );
      if (this.freeCamVel.lengthSq() > 1e-4) this.renderDirty = true;
      return;
    }

    const F = this.vehicle.getFrame();
    const ox = F[0], oy = F[1], oz = F[2];
    const Yx = F[6], Yy = F[7], Yz = F[8];
    const Zx = F[9], Zy = F[10], Zz = F[11];

    if (this.userDragTimer > 0) this.userDragTimer = Math.max(0, this.userDragTimer - dt);

    if (effectiveMode === 'interior') {
      const P = this.vehicle.profile;
      const Xx = F[3], Xy = F[4], Xz = F[5];
      // Left-hand driver seat eye position inside cabin looking forward over dash & steering wheel.
      // Eye sits further back/centred than before so the A-pillar no longer fills
      // the frame, with a fixed cockpit FOV (chase FOV is speed-dependent).
      if (Math.abs(this.camera.fov - 68) > 0.06) {
        this.camera.fov = 68;
        this.camera.updateProjectionMatrix();
      }
      const ix = 0.32;
      const iz = P.cowlZ - 0.74;
      const iy = Math.min(P.topY(iz) - 0.14, P.beltY(iz) + 0.21);
      this.camera.position.set(
        ox + Xx * ix + Yx * iy + Zx * iz,
        oy + Xy * ix + Yy * iy + Zy * iz,
        oz + Xz * ix + Yz * iy + Zz * iz,
      );
      this.camera.up.set(Yx, Yy, Yz);
      this.camera.lookAt(
        ox + Xx * (ix * 0.65) + Yx * (iy - 0.14) + Zx * (iz + 8.0),
        oy + Xy * (ix * 0.65) + Yy * (iy - 0.14) + Zy * (iz + 8.0),
        oz + Xz * (ix * 0.65) + Yz * (iy - 0.14) + Zz * (iz + 8.0),
      );
      return;
    }

    if (effectiveMode === 'hood') {
      const cz = this.vehicle.profile.cowlZ - 0.12;
      const cy = this.vehicle.profile.topY(cz) + 0.16;
      this.camera.position.set(
        ox + Yx * cy + Zx * cz,
        oy + Yy * cy + Zy * cz,
        oz + Yz * cy + Zz * cz,
      );
      this.camera.up.set(Yx, Yy, Yz);
      this.camera.lookAt(
        ox + Yx * (cy - 0.18) + Zx * (cz + 6),
        oy + Yy * (cy - 0.18) + Zy * (cz + 6),
        oz + Yz * (cy - 0.18) + Zz * (cz + 6),
      );
      return;
    }

    if (effectiveMode === 'bumper') {
      const bz = this.vehicle.profile.halfL + 0.06;
      const by = 0.48;
      this.camera.position.set(
        ox + Yx * by + Zx * bz,
        oy + Yy * by + Zy * bz,
        oz + Yz * by + Zz * bz,
      );
      this.camera.up.set(Yx, Yy, Yz);
      this.camera.lookAt(
        ox + Yx * by + Zx * (bz + 10),
        oy + Yy * by + Zy * (bz + 10),
        oz + Yz * by + Zz * (bz + 10),
      );
      return;
    }

    this.camera.up.set(0, 1, 0);
    const targetLook = Scratch.v0.set(ox + Zx * 0.6, oy + 0.85, oz + Zz * 0.6);

    if (effectiveMode === 'orbit' || (!this.menuDemoMode && this.userDragTimer > 0)) {
      const cp = Math.cos(this.orbitPitch), sp = Math.sin(this.orbitPitch);
      const cy = Math.cos(this.orbitYaw), sy = Math.sin(this.orbitYaw);
      const desired = Scratch.v1.set(
        ox + this.orbitDist * cp * sy,
        Math.max(0.35, oy + 0.75 + this.orbitDist * sp),
        oz + this.orbitDist * cp * cy,
      );
      const k = 1 - Math.exp(-14 * dt);
      this.camPos.lerp(desired, k);
      this.camLook.lerp(targetLook, k);
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      return;
    }

    // Dynamic speed-sensitive FOV (62° at rest -> 78° at 200+ km/h) so 60 km/h genuinely feels like 60 km/h!
    const spdKmh = this.vehicle.telemetry.speedKmh;
    const speedRatio = Math.min(1, spdKmh / 200);
    const targetFov = 62 + speedRatio * 16;
    if (Math.abs(this.camera.fov - targetFov) > 0.06) {
      this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-6.5 * dt));
      this.camera.updateProjectionMatrix();
    }

    // Closer, lower spring chase camera with smooth drift velocity-heading lead
    const chaseDist = 4.85 + speedRatio * 0.55;
    const chaseHeight = 1.58 + speedRatio * 0.14;
    let camDirX = Zx;
    let camDirZ = Zz;
    if (!this.replay.active && Yy > 0.72) {
      const cv = this.vehicle.chassisVel;
      const vDotZ = cv[0] * Zx + cv[2] * Zz;
      const vHoriz = Math.hypot(cv[0], cv[2]);
      if (vDotZ > 5.0 && vHoriz > 5.5) {
        const driftBlend = Math.min(0.40, ((vDotZ - 5.0) / 14.0) * 0.40);
        const vxDir = cv[0] / vHoriz;
        const vzDir = cv[2] / vHoriz;
        camDirX = Zx + (vxDir - Zx) * driftBlend;
        camDirZ = Zz + (vzDir - Zz) * driftBlend;
        const dLen = Math.hypot(camDirX, camDirZ);
        if (dLen > 1e-4) {
          camDirX /= dLen;
          camDirZ /= dLen;
        }
      }
    }
    const desired = Scratch.v1.set(
      ox - camDirX * chaseDist,
      Math.max(0.55, oy + chaseHeight),
      oz - camDirZ * chaseDist,
    );
    const stiffness = 13;
    const damping = 7.2;
    const ax = (desired.x - this.camPos.x) * stiffness - this.camVel.x * damping;
    const ay = (desired.y - this.camPos.y) * stiffness - this.camVel.y * damping;
    const az = (desired.z - this.camPos.z) * stiffness - this.camVel.z * damping;
    this.camVel.x += ax * dt;
    this.camVel.y += ay * dt;
    this.camVel.z += az * dt;
    this.camPos.x += this.camVel.x * dt;
    this.camPos.y = Math.max(0.35, this.camPos.y + this.camVel.y * dt);
    this.camPos.z += this.camVel.z * dt;

    const lk = 1 - Math.exp(-15 * dt);
    this.camLook.lerp(targetLook, lk);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
    this.orbitYaw = Math.atan2(this.camPos.x - ox, this.camPos.z - oz);
  }

  private ensureBlobShadow(enabled: boolean): void {
    if (!enabled) {
      if (this.blobShadow) this.blobShadow.visible = false;
      return;
    }
    if (!this.blobShadow) {
      const w = 128;
      const h = 256;
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      const ctx = cv.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, w, h);
        // Soft car-shaped contact shadow (rounded chassis footprint with feathered penumbra)
        const drawLayer = (padX: number, padY: number, r: number, alpha: number) => {
          const x = padX, y = padY, rw = w - padX * 2, rh = h - padY * 2;
          ctx.beginPath();
          ctx.moveTo(x + r, y);
          ctx.lineTo(x + rw - r, y);
          ctx.quadraticCurveTo(x + rw, y, x + rw, y + r);
          ctx.lineTo(x + rw, y + rh - r);
          ctx.quadraticCurveTo(x + rw, y + rh, x + rw - r, y + rh);
          ctx.lineTo(x + r, y + rh);
          ctx.quadraticCurveTo(x, y + rh, x, y + rh - r);
          ctx.lineTo(x, y + r);
          ctx.quadraticCurveTo(x, y, x + r, y);
          ctx.closePath();
          ctx.fillStyle = `rgba(6, 9, 14, ${alpha})`;
          ctx.fill();
        };
        ctx.filter = 'blur(14px)';
        drawLayer(18, 22, 26, 0.34);
        ctx.filter = 'blur(8px)';
        drawLayer(24, 30, 22, 0.42);
        ctx.filter = 'blur(4px)';
        drawLayer(30, 38, 18, 0.48);
        ctx.filter = 'none';
      }
      const tex = new CanvasTexture(cv);
      const geo = new PlaneGeometry(2.25, 4.95);
      geo.rotateX(-Math.PI * 0.5);
      const mat = new MeshBasicMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      });
      const mesh = new Mesh(geo, mat);
      mesh.renderOrder = 1;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this.blobShadow = mesh;
    }
    this.blobShadow.visible = true;
  }

  private readonly blobGround = { h: 0, nx: 0, ny: 1, nz: 0, mu: 1 };
  private readonly blobNormal = new Vector3(0, 1, 0);
  private readonly blobUp = new Vector3(0, 1, 0);
  private readonly blobQuat = new Quaternion();
  private readonly blobYawQuat = new Quaternion();
  private lastShadowX = Number.NaN;
  private lastShadowY = Number.NaN;
  private lastShadowZ = Number.NaN;
  private lastShadowYaw = Number.NaN;

  private updateShadowLight(): void {
    if (this.showroomMode) {
      if (this.blobShadow) this.blobShadow.visible = false;
      if (!this.renderer.shadowMap.enabled) return;
      this.dirLight.position.set(5.5, SHOWROOM_STAGE_Y + 9.2, 6.2);
      this.dirLight.target.position.set(0, SHOWROOM_STAGE_Y + 0.4, 0);
      this.dirLight.updateMatrixWorld();
      this.dirLight.target.updateMatrixWorld();
      if (this.renderDirty || this.showroomAutoRotate || this.vehicle.isShowroomBouncing()) {
        this.renderer.shadowMap.needsUpdate = true;
      }
      return;
    }

    const F = this.vehicle.getFrame();
    const ox = F[0], oy = F[1], oz = F[2];
    const yaw = Math.atan2(F[9], F[11]);

    if (this.blobShadow && this.blobShadow.visible) {
      if (oy < -50 || this.overheadMapMode) {
        this.blobShadow.scale.set(0, 0, 0);
      } else {
        this.arena.groundAt(ox, oz, this.blobGround, oy);
        const groundY = this.blobGround.h;
        const clearance = Math.max(0, oy - groundY - 0.38);
        const fade = Math.max(0.12, 0.88 - clearance * 0.22);
        const scale = 1 + clearance * 0.12;
        this.blobShadow.position.set(
          ox + this.blobGround.nx * 0.025,
          groundY + this.blobGround.ny * 0.025,
          oz + this.blobGround.nz * 0.025,
        );
        this.blobNormal.set(this.blobGround.nx, this.blobGround.ny, this.blobGround.nz).normalize();
        this.blobQuat.setFromUnitVectors(this.blobUp, this.blobNormal);
        this.blobYawQuat.setFromAxisAngle(this.blobUp, yaw);
        this.blobShadow.quaternion.copy(this.blobQuat).multiply(this.blobYawQuat);
        this.blobShadow.scale.set(scale, 1, scale);
        (this.blobShadow.material as MeshBasicMaterial).opacity = fade;
      }
    }

    if (!this.renderer.shadowMap.enabled) return;

    // Track vehicle X, Y, Z with shadow-texel snapping so shadows follow seamlessly with zero lag or edge shimmer
    const texel = (this.shadowFrustumHalf * 2) / Math.max(512, this.dirLight.shadow.mapSize.x);
    const snapX = Math.round(ox / texel) * texel;
    const snapY = Math.round(oy / texel) * texel;
    const snapZ = Math.round(oz / texel) * texel;
    const moved =
      Number.isNaN(this.lastShadowX) ||
      Math.abs(snapX - this.lastShadowX) > 1e-4 ||
      Math.abs(snapY - this.lastShadowY) > 1e-4 ||
      Math.abs(snapZ - this.lastShadowZ) > 1e-4 ||
      Math.abs(yaw - this.lastShadowYaw) > 0.004 ||
      this.vehicle.solver.lastImpact > 0.2 ||
      // Panels still settling/crumpling while the car itself is
      // stationary: without this the shadow kept the crashed
      // silhouette (black shapes sticking out) until the car moved.
      this.vehicle.deformer.hasDeformedThisFrame;

    if (moved) {
      this.dirLight.position.set(snapX + 22, snapY + 23, snapZ + 19);
      this.dirLight.target.position.set(snapX, snapY, snapZ);
      this.dirLight.updateMatrixWorld();
      this.dirLight.target.updateMatrixWorld();
      this.renderer.shadowMap.needsUpdate = true;
      this.lastShadowX = snapX;
      this.lastShadowY = snapY;
      this.lastShadowZ = snapZ;
      this.lastShadowYaw = yaw;
    }
  }

  // ================================================================ lattice X-ray

  private buildLatticeOverlay(): void {
    if (this.latticeLines) {
      this.latticeLines.removeFromParent();
      this.latticeLines.geometry.dispose();
      (this.latticeLines.material as LineBasicMaterial).dispose();
    }
    const m = this.vehicle.solver.beamCount;
    this.latticePos = new Float32Array(m * 6);
    this.latticeCol = new Float32Array(m * 6);
    const geo = new BufferGeometry();
    const pa = new BufferAttribute(this.latticePos, 3);
    const ca = new BufferAttribute(this.latticeCol, 3);
    pa.setUsage(35048); ca.setUsage(35048);
    geo.setAttribute('position', pa);
    geo.setAttribute('color', ca);
    const mat = new LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.9 });
    this.latticeLines = new LineSegments(geo, mat);
    this.latticeLines.frustumCulled = false;
    this.latticeLines.renderOrder = 10;
    this.latticeLines.visible = this.showLattice;
    this.scene.add(this.latticeLines);
  }

  private updateLatticeOverlay(): void {
    if (!this.latticeLines || !this.latticePos || !this.latticeCol) return;
    const S = this.vehicle.solver;
    const P = this.latticePos, C = this.latticeCol;
    const { px, py, pz, beamA, beamB, rest, rest0, flags, beamState, nodeDetached } = S;
    for (let j = 0; j < S.beamCount; j++) {
      const o = j * 6;
      const a = beamA[j], b = beamB[j];
      if ((flags[j] & BEAM_BROKEN) || beamState[j] === 2 || nodeDetached[a] === 2 || nodeDetached[b] === 2) {
        P[o] = P[o + 1] = P[o + 2] = P[o + 3] = P[o + 4] = P[o + 5] = 0;
        continue;
      }
      P[o] = px[a]; P[o + 1] = py[a]; P[o + 2] = pz[a];
      P[o + 3] = px[b]; P[o + 4] = py[b]; P[o + 5] = pz[b];
      const plastic = Math.min(1, Math.abs(rest[j] - rest0[j]) / (rest0[j] * 0.14));
      const r = Math.min(1, 0.18 + plastic * 1.4);
      const g = Math.max(0.15, 0.88 - plastic * 0.85);
      const bl = Math.max(0.1, 0.35 - plastic * 0.35);
      C[o] = C[o + 3] = r;
      C[o + 1] = C[o + 4] = g;
      C[o + 2] = C[o + 5] = bl;
    }
    (this.latticeLines.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
    (this.latticeLines.geometry.getAttribute('color') as BufferAttribute).needsUpdate = true;
  }

  /**
   * Re-anchors the Free Cam behind/above the car, looking at it, with zero
   * velocity/input. Called on every teleport-style transition (Respawn,
   * map/station teleport, car change, menu return/resume) so the Free Cam
   * never stays frozen at the previous location — possibly inside a wall —
   * while the car spawns elsewhere. Free flight afterwards is unchanged.
   */
  private anchorFreeCamToVehicle(): void {
    const F = this.vehicle.getFrame();
    this.freeCamPos.set(F[0] - F[9] * 6.2, F[1] + 2.1, F[2] - F[11] * 6.2);
    const dx = F[0] - this.freeCamPos.x;
    const dy = F[1] + 0.85 - this.freeCamPos.y;
    const dz = F[2] - this.freeCamPos.z;
    this.freeCamYaw = Math.atan2(dx, dz);
    this.freeCamPitch = Math.atan2(dy, Math.hypot(dx, dz));
    this.freeCamVel.set(0, 0, 0);
    this.freeCamFwd = 0;
    this.freeCamRight = 0;
    this.freeCamUp = 0;
    this.freeCamFast = false;
  }

  /** Snaps the chase camera behind the car (menu entry / map change). */
  private snapChaseCamToVehicle(): void {
    const F = this.vehicle.getFrame();
    this.camPos.set(F[0] - F[9] * 6.2, F[1] + 2.1, F[2] - F[11] * 6.2);
    this.camLook.set(F[0], F[1] + 0.85, F[2]);
    this.camVel.set(0, 0, 0);
    this.anchorFreeCamToVehicle();
  }

  /**
   * X-Ray is a per-car inspection state: changing car resets body opacity
   * to fully opaque so the next car (and its garage thumbnail) never
   * inherits a transparent X-Ray body.
   */
  private resetXRayForCarChange(): void {
    this.bodyOpacity = 1.0;
    this.vehicle.setBodyOpacity(1.0);
    for (let i = 0; i < this.extraVehicles.length; i++) {
      this.extraVehicles[i].vehicle.setBodyOpacity(1.0);
    }
    writePersistedSettings({ bodyOpacity: 1.0 });
  }

  setFreeCamInput(forward: number, right: number, up: number, fast: boolean): void {
    this.freeCamFwd = forward;
    this.freeCamRight = right;
    this.freeCamUp = up;
    this.freeCamFast = fast;
    if (forward !== 0 || right !== 0 || up !== 0) this.renderDirty = true;
  }

  setCameraMode(mode: CameraMode): void {
    if (mode === 'freecam' && this.cameraMode !== 'freecam') {
      this.freeCamVel.set(0, 0, 0);
      if (this.cameraMode === 'interior' || this.cameraMode === 'hood' || this.cameraMode === 'bumper') {
        // Starting from an on-car eye point would leave the Free Cam inside the
        // bodywork with an identical image: pull it outside, behind/above the
        // car, looking at it, so the viewpoint visibly changes.
        this.anchorFreeCamToVehicle();
      } else {
        this.freeCamPos.copy(this.camera.position);
        const dir = Scratch.v0;
        this.camera.getWorldDirection(dir);
        this.freeCamYaw = Math.atan2(dir.x, dir.z);
        this.freeCamPitch = Math.max(-1.42, Math.min(1.42, Math.asin(Math.max(-1, Math.min(1, dir.y)))));
      }
    } else if (mode !== 'freecam') {
      this.freeCamFwd = 0;
      this.freeCamRight = 0;
      this.freeCamUp = 0;
      this.freeCamFast = false;
    }
    this.cameraMode = mode;
    // On-car cameras sit centimetres from bodywork: a 0.35 m near plane clips
    // the steering wheel/dash. Tighten it only for those modes (far stays
    // 3600 m, so keep 0.08 m to limit distant z-fighting).
    const near = mode === 'interior' || mode === 'hood' || mode === 'bumper' ? 0.08 : 0.35;
    if (this.camera.near !== near) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }
    if (mode !== 'freecam') {
      writePersistedSettings({ cameraMode: mode });
    }
    this.renderDirty = true;
  }

  setShowLattice(v: boolean): void {
    this.showLattice = v;
    if (this.latticeLines) this.latticeLines.visible = v;
    writePersistedSettings({ showLattice: v });
  }

  setBodyOpacity(opacity: number): void {
    this.bodyOpacity = Math.max(0.12, Math.min(1.0, opacity));
    this.vehicle.setBodyOpacity(this.bodyOpacity);
    for (let i = 0; i < this.extraVehicles.length; i++) {
      this.extraVehicles[i].vehicle.setBodyOpacity(this.bodyOpacity);
    }
    writePersistedSettings({ bodyOpacity: this.bodyOpacity });
  }

  // ================================================================ actions

  /** Spawn point of the active map (mod/built-in map, else stock arena). */
  private mapSpawn(): { x: number; z: number } {
    return this.activeModMap
      ? { x: this.activeModMap.spawnX, z: this.activeModMap.spawnZ }
      : { x: 0, z: -20 };
  }

  /**
   * Respawn button / R key: full repair at the active map's spawn point.
   * This used to hard-code (0, 0), which on the snow valley is a random
   * stretch of highway and on other maps could sit on a slope or inside
   * scenery, so the freshly repaired car sometimes re-crushed itself
   * while settling.
   */
  respawn(): void {
    const s = this.mapSpawn();
    this.reset(s.x, s.z, 0, 0, false, true);
    this.anchorFreeCamToVehicle();
  }

  /** Fast < 2 ms reset using pre-cached baseline typed arrays. */
  reset(x = 0, z = 0, yaw = 0, speedKmh = 0, lateral = false, keepReplay = false): void {
    const t0 = performance.now();
    if (keepReplay) this.replay.hold();
    else this.replay.clear();
    this.vehicle.replayBrakeOverride = -1;
    this.arena.resetDynamic();
    this.rain.reset();
    this.sound.resetTransients();
    this.vehicle.headlightsOn = this.headlightsOn;
    this.vehicle.spawn(x, z, yaw, speedKmh / 3.6, lateral);
    if (speedKmh > 0 && !lateral) this.vehicle.autopilotSpeed = speedKmh / 3.6;
    const F = this.vehicle.getFrame();
    this.replayHoldAnchorX = F[0];
    this.replayHoldAnchorZ = F[2];
    this.camPos.set(F[0] - F[9] * 6.2, F[1] + 2.1, F[2] - F[11] * 6.2);
    this.camLook.set(F[0], F[1] + 0.85, F[2]);
    this.camVel.set(0, 0, 0);
    this.lastShadowX = Number.NaN;
    this.mobileReflBaked = false;
    if (this.showLattice) this.updateLatticeOverlay();
    this.renderDirty = true;
    this.lastResetMs = performance.now() - t0;
    if (this.onHudFrame) this.onHudFrame(this.vehicle.telemetry, this.loop.fps, 0);
    if (this.onStats) this.onStats(this.collectStats());
  }

  /** Repairs the vehicle in-place, automatically shifting to the nearest obstacle-free spot if touching a wall/pole/press. */
  repairInPlace(): void {
    const t0 = performance.now();
    if (this.replay.active) {
      this.exitReplay();
    }
    // Keep the crash replay available after repairing; recording resumes
    // automatically once the car drives off (see step()).
    this.replay.hold();
    this.vehicle.replayBrakeOverride = -1;
    const F = this.vehicle.getFrame();
    const baseX = F[0];
    const baseZ = F[2];
    const yaw = Math.atan2(F[9], F[11]);
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);

    const isClear = (cx: number, cz: number): boolean => {
      const clearR = 2.75;
      const B = this.arena.boxes;
      const boxCount = this.arena.boxCount;
      for (let i = 0; i < boxCount; i++) {
        const o = i * 13;
        const bx = B[o], by = B[o + 1], bz = B[o + 2];
        const hx = B[o + 3], hy = B[o + 4], hz = B[o + 5];
        // Ignore high overhead beams/bridges that are well above the car roof
        if (by - hy > 2.8) continue;
        // Ignore flat floor slabs / ramps below 0.28 m
        if (by + hy < 0.28) continue;
        const dx = cx - bx, dz = cz - bz;
        // Quick radial reject
        const maxR = hx + hz + clearR;
        if (dx * dx + dz * dz > maxR * maxR) continue;
        const c = B[o + 6], s = B[o + 7];
        const lx = dx * c - dz * s;
        const lz = dx * s + dz * c;
        if (Math.abs(lx) < hx + clearR && Math.abs(lz) < hz + clearR) return false;
      }
      const Cy = this.arena.cyls;
      const cylCount = this.arena.cylCount;
      for (let i = 0; i < cylCount; i++) {
        const o = i * 6;
        const dx = cx - Cy[o], dz = cz - Cy[o + 1];
        const minR = Cy[o + 2] + clearR;
        if (dx * dx + dz * dz < minR * minR) return false;
      }
      return true;
    };

    let safeX = baseX;
    let safeZ = baseZ;
    if (!isClear(safeX, safeZ)) {
      let found = false;
      // First try backing straight away from the obstacle (most common crash case)
      const backDists = [3.5, 5.5, 8.0, 11.0];
      for (let i = 0; i < backDists.length; i++) {
        const tx = baseX - fwdX * backDists[i];
        const tz = baseZ - fwdZ * backDists[i];
        if (isClear(tx, tz)) {
          safeX = tx; safeZ = tz; found = true; break;
        }
      }
      // Next try a clean radial ring around the car (left, right, forward, diagonals)
      if (!found) {
        const rings = [4.0, 6.5, 9.5, 13.0, 18.0, 25.0];
        for (let ri = 0; ri < rings.length && !found; ri++) {
          const dist = rings[ri];
          for (let a = 0; a < 8; a++) {
            const ang = (a * Math.PI) / 4;
            const ca = Math.cos(ang), sa = Math.sin(ang);
            const tx = baseX + (rightX * ca + fwdX * sa) * dist;
            const tz = baseZ + (rightZ * ca + fwdZ * sa) * dist;
            if (isClear(tx, tz)) {
              safeX = tx; safeZ = tz; found = true; break;
            }
          }
        }
      }
      // Boxed in on every side (corner, press, tunnel): never re-spawn
      // inside the obstacle that just crushed the car — that was one way
      // a Repair could come back "a bit broken". Fall back to the map
      // spawn, which is guaranteed clear.
      if (!found) {
        const s = this.mapSpawn();
        safeX = s.x; safeZ = s.z;
      }
    }

    this.vehicle.headlightsOn = this.headlightsOn;
    this.vehicle.spawn(safeX, safeZ, yaw, 0, false);
    this.anchorFreeCamToVehicle();
    this.replayHoldAnchorX = safeX;
    this.replayHoldAnchorZ = safeZ;
    this.lastShadowX = Number.NaN;
    if (this.showLattice) this.updateLatticeOverlay();
    this.renderDirty = true;
    this.lastResetMs = performance.now() - t0;
    if (this.onHudFrame) this.onHudFrame(this.vehicle.telemetry, this.loop.fps, 0);
    if (this.onStats) this.onStats(this.collectStats());
  }

  launchPreset(preset: CrashTestPreset): void {
    this.reset(preset.x, preset.z, preset.yaw, preset.speedKmh, Boolean(preset.lateral));
  }

  setPaintColor(hex: number, targetCarId?: string): void {
    const carId = targetCarId || this.activeCarId;
    if (carId === this.activeCarId) {
      const c = this.tmpPaintColor.set(hex);
      const vSrc = (this.vehicle as unknown as {
        src: { materials: { paint: { color: Color; needsUpdate?: boolean } }; paintMaterials?: { color: Color; needsUpdate?: boolean }[] };
      }).src;
      vSrc.materials.paint.color.copy(c);
      vSrc.materials.paint.needsUpdate = true;
      if (vSrc.paintMaterials) {
        for (const pm of vSrc.paintMaterials) {
          pm.color.copy(c);
          pm.needsUpdate = true;
        }
      }
      this.vehicle.root.traverse((obj) => {
        const mesh = obj as Mesh;
        if (!mesh.isMesh) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          const sm = m as { name?: string; color?: Color; needsUpdate?: boolean; userData?: Record<string, unknown> } | null;
          if (sm?.color && sm.name && /^(Car_?paint|Car_?Paint_?\.?\d*|CARS|carpaint_second|ARm4_main|[A-Za-z0-9_]+_paint)$/i.test(sm.name)) {
            sm.color.copy(c);
            // Keep the X-Ray restore colour in sync so exiting X-Ray does
            // not resurrect the previous paint.
            if (sm.userData && sm.userData.__baseTransparent !== undefined) {
              sm.userData.__baseColor = hex;
            }
            sm.needsUpdate = true;
          }
        }
      });
      this.renderDirty = true;
      this.renderer.render(this.scene, this.camera);
    }
    this.paintByCar[carId] = hex;
    const cachedCfg = this.customizationByCar[carId];
    if (cachedCfg) {
      cachedCfg.paint.colorHex = `#${hex.toString(16).padStart(6, '0')}`;
      const hasLivery = cachedCfg.livery.pattern !== 'none' || cachedCfg.livery.layers.length > 0;
      if (carId === this.activeCarId && hasLivery) {
        this.vehicle.applyCustomization(cachedCfg, this.isMobilePhone || this.constrained);
        this.renderDirty = true;
        this.renderer.render(this.scene, this.camera);
      }
    }
    writePersistedSettings({ paintByCar: { [carId]: hex } });
  }

  /**
   * Switches to `option`, parking the previous vehicle in a bounded LRU cache
   * (max 2 on 4 GB RAM tablets/phones, max 4 on desktop) for < 5 ms switching.
   *
   * Pipeline (all stages profiled with console.time):
   *  1. GLTFLoader parse + parallel FlexWebMeshCache IndexedDB lookup
   *  2. Mesh merge + 0.002 m spatial vertex welding cap (>45k verts) + shared material templates
   *  3. Async createImageBitmap texture downscaling (<= 1024px)
   *  4. Cached TypedArray hydration (<200ms) OR Web Worker O(V) skinning + adjacency (zero-copy Transferables)
   */
  async selectCar(option: CarOption, onProgress?: LoadProgressCallback): Promise<void> {
    if (option.id !== this.activeCarId) this.resetXRayForCarChange();
    const gen = ++this.loadGeneration;
    // Immediately abort any previous in-flight .glb network stream so bandwidth is never wasted
    if (this.activeFetchAbort) {
      this.activeFetchAbort.abort();
      this.activeFetchAbort = null;
    }
    const abortCtrl = new AbortController();
    this.activeFetchAbort = abortCtrl;
    const isRemote = Boolean(option.remoteUrls && option.remoteUrls.length > 0);
    // Fast path: switching paint colour between built-in GT-S variants reuses the active vehicle
    if (!option.url && !option.savedInDB && !isRemote && this.activeCarId.startsWith('builtin-') && option.id.startsWith('builtin-')) {
      this.activeCarId = option.id;
      setLastSelectedCarId(option.id);
      this.applySavedCustomizationForCar(option.id, this.paintByCar[option.id] ?? option.paint);
      this.reset(0, 0, 0, 0);
      if (this.showroomMode) {
        this.vehicle.fluids.group.visible = false;
        this.vehicle.enterShowroomPose(SHOWROOM_STAGE_Y + 0.06);
      }
      return;
    }

    if (!option.url && !option.savedInDB && !isRemote) {
      onProgress?.('Building Sculpted Coupe…', 55);
      await yieldFrame();
      if (gen !== this.loadGeneration) return;
      const src = createProceduralVehicleSource(option.name, this.paintByCar[option.id] ?? option.paint ?? 0x8e969d);
      this.activeCarId = option.id;
      setLastSelectedCarId(option.id);
      this.replaceActiveVehicle(src, option.paint);
      onProgress?.('Ready', 100);
      return;
    }

    const totalTag = `[FlexWeb Load] Total (${option.name})`;
    console.time(totalTag);
    const cacheKey = `v${SKINNING_CACHE_SCHEMA_VERSION}:${option.id}:${option.bytes ?? option.url ?? option.remoteUrls?.[0] ?? option.name}`;

    // Instant < 5 ms switching if this vehicle is already active or parked in the bounded LRU template cache
    if (this.activeCacheKey === cacheKey && this.activeCarId === option.id) {
      if (!this.vehicle.root.parent) this.scene.add(this.vehicle.root);
      if (!this.vehicle.glass.mesh.parent) this.scene.add(this.vehicle.glass.mesh);
      if (!this.vehicle.fluids.group.parent) this.scene.add(this.vehicle.fluids.group);
      this.vehicle.root.visible = true;
      this.vehicle.glass.mesh.visible = true;
      this.vehicle.fluids.group.visible = !this.showroomMode;
      this.vehicle.headlightsOn = this.headlightsOn;
      this.applySavedCustomizationForCar(option.id, this.paintByCar[option.id] ?? option.paint);
      this.reset(0, 0, 0, 0);
      if (this.showroomMode) {
        this.vehicle.fluids.group.visible = false;
        this.vehicle.enterShowroomPose(SHOWROOM_STAGE_Y + 0.06);
      }
      this.vehicle.render(1, 0);
      this.renderer.render(this.scene, this.camera);
      onProgress?.('Vehicle Spawned', 100);
      console.timeEnd(totalTag);
      return;
    }
    const cachedVehicle = this.vehicleTemplateCache.take(cacheKey);
    if (cachedVehicle) {
      if (this.activeCacheKey && this.activeCacheKey !== cacheKey) {
        this.scene.remove(this.vehicle.root);
        this.scene.remove(this.vehicle.glass.mesh);
        this.scene.remove(this.vehicle.fluids.group);
        this.vehicleTemplateCache.set(this.activeCacheKey, this.vehicle);
      } else {
        this.vehicle.dispose();
      }
      this.vehicle = cachedVehicle;
      this.activeCacheKey = cacheKey;
      this.vehicle.solver.substeps = this.loop.maxSubstepsPerFrame;
      this.vehicle.root.visible = true;
      this.vehicle.glass.mesh.visible = true;
      this.vehicle.fluids.group.visible = !this.showroomMode;
      this.vehicle.headlightsOn = this.headlightsOn;
      if (this.currentSettings) {
        this.vehicle.steeringSensitivity = this.currentSettings.steeringSensitivity;
        this.vehicle.absEnabled = this.currentSettings.absEnabled !== false;
        this.vehicle.tcsEnabled = this.currentSettings.tcsEnabled !== false;
        this.vehicle.escEnabled = this.currentSettings.escEnabled !== false;
        this.vehicle.transmissionMode = this.currentSettings.transmissionMode;
      }
      this.sound.setProfileFromCarName(this.vehicle.name);
      this.activeCarId = option.id;
      setLastSelectedCarId(option.id);
      this.applySavedCustomizationForCar(option.id, this.paintByCar[option.id] ?? option.paint);
      // A cached vehicle may have been parked while X-Ray was on.
      this.vehicle.setBodyOpacity(1.0);
      this.scene.add(this.vehicle.root);
      this.scene.add(this.vehicle.glass.mesh);
      this.scene.add(this.vehicle.fluids.group);
      this.rain.attachToVehicle(this.vehicle.root);
      this.replay.clear();
      this.buildLatticeOverlay();
      this.renderDirty = true;
      this.reset(0, 0, 0, 0);
      if (this.showroomMode) {
        this.vehicle.fluids.group.visible = false;
        this.vehicle.enterShowroomPose(SHOWROOM_STAGE_Y + 0.06);
      }
      this.vehicle.render(1, 0);
      this.updateCamera(0.016);
      this.updateShadowLight();
      if (this.showLattice) this.updateLatticeOverlay();
      this.renderer.render(this.scene, this.camera);
      onProgress?.('Vehicle Spawned', 100);
      console.timeEnd(totalTag);
      return;
    }

    const memHit = this.memSkinCache.get(cacheKey);
    const cachePromise = memHit ? Promise.resolve(null) : loadCachedSkinning(cacheKey);

    try {
      let sceneRoot: Object3D;
      console.time('[FlexWeb Load] GLTFLoader parse');
      if (isRemote && option.remoteUrls) {
        const res = await loadRemoteCarWithFallbacks(option.id, option.remoteUrls, onProgress, abortCtrl.signal);
        sceneRoot = res.scene;
      } else if (option.savedInDB) {
        onProgress?.('Reading saved vehicle from storage…', 15);
        const rawBuf = await loadSavedCarBuffer(option.id);
        if (!rawBuf) {
          throw new Error(`Saved car "${option.name}" not found in IndexedDB`);
        }
        const bufCopy = rawBuf.slice(0);
        const header = new Uint8Array(bufCopy, 0, Math.min(4, bufCopy.byteLength));
        if (header.length >= 2 && header[0] === 0x50 && header[1] === 0x4b) {
          sceneRoot = await parseGltfFromZipBytes(new Uint8Array(bufCopy), onProgress);
        } else {
          onProgress?.('Parsing 3D Mesh…', 35);
          const gltf = await this.gltfLoader.parseAsync(bufCopy, '/');
          sceneRoot = gltf.scene;
        }
      } else {
        const cleanUrl = option.url!.replace(/^\/?public\//i, '/');
        const resolvedUrl = cleanUrl.startsWith('/') || /^https?:\/\//i.test(cleanUrl) ? cleanUrl : `/${cleanUrl}`;
        console.info(`[FlexWeb Load] Loading GLB URL: ${resolvedUrl}`);
        onProgress?.('Loading 3D Mesh…', 14);
        const bytes = resolvedUrl.startsWith('/')
          ? await fetchLocalModelChunked(resolvedUrl, 14, 42, onProgress, abortCtrl.signal)
          : await (async () => {
              const cached = await getCachedAssetBytes(resolvedUrl);
              if (cached && cached.byteLength >= 12 && cached[0] !== 0x3c) {
                onProgress?.('Loaded 3D Mesh from local cache…', 42);
                return cached;
              }
              const res = await fetch(withModelCacheVersion(resolvedUrl), { cache: 'default', signal: abortCtrl.signal, priority: 'high' } as RequestInit);
              if (!res.ok) throw new Error(`HTTP ${res.status} while fetching "${resolvedUrl}"`);
              const fetched = new Uint8Array(await res.arrayBuffer());
              if (fetched.byteLength >= 12 && fetched[0] !== 0x3c) {
                void putCachedAssetBytes(resolvedUrl, fetched);
              }
              return fetched;
            })();
        if (bytes.byteLength < 12) {
          throw new Error(`Empty or truncated GLB response (${bytes.byteLength} bytes) from "${resolvedUrl}"`);
        }
        if (bytes[0] === 0x3c /* '<' HTML fallback */) {
          throw new Error(`Received HTML (likely index.html SPA fallback) instead of model binary from "${resolvedUrl}"`);
        }
        if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
          sceneRoot = await parseGltfFromZipBytes(bytes, onProgress);
        } else {
          const magic = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
          if (/\.glb(\?|$)/i.test(resolvedUrl) && magic !== 0x46546c67 /* 'glTF' */) {
            throw new Error(`Invalid GLB magic header (0x${magic.toString(16)}) from "${resolvedUrl}"`);
          }
          onProgress?.('Parsing 3D Mesh…', 46);
          await yieldFrame();
          const basePath = resolvedUrl.substring(0, resolvedUrl.lastIndexOf('/') + 1) || '/';
          const ab: ArrayBuffer =
            bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer
              : bytes.slice().buffer;
          const gltf = await this.gltfLoader.parseAsync(ab, basePath);
          sceneRoot = gltf.scene;
        }
      }
      console.timeEnd('[FlexWeb Load] GLTFLoader parse');
      if (gen !== this.loadGeneration) return;

      await this.installGLBScene(sceneRoot, option.id, option.name, cacheKey, memHit ?? null, cachePromise, option.paint, gen, onProgress);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      console.error(`[FlexWeb Load] Failed to load vehicle "${option.name}"; keeping active vehicle:`, err);
      if (!this.vehicle.root.parent) {
        this.scene.add(this.vehicle.root);
      }
      throw err;
    } finally {
      if (this.activeFetchAbort === abortCtrl) this.activeFetchAbort = null;
      console.timeEnd(totalTag);
    }
  }

  /**
   * Saves an uploaded `.glb` / `.gltf` / `.zip` file into IndexedDB (`FlexWebSavedCars`),
   * parses and fits its soft-body lattice via safe skinning + cache, and makes it the single active car in RAM.
   */
  async loadCustomGLBFile(file: File, onProgress?: LoadProgressCallback): Promise<CarOption> {
    this.resetXRayForCarChange();
    const gen = ++this.loadGeneration;
    const totalTag = `[FlexWeb Load] Total (${file.name})`;
    console.time(totalTag);
    try {
      onProgress?.('Saving vehicle to local storage…', 15);
      const { meta, buffer } = await saveUploadedCarGLB(file);
      const cacheKey = `v${SKINNING_CACHE_SCHEMA_VERSION}:${meta.id}:${meta.bytes}`;
      const memHit = this.memSkinCache.get(cacheKey);
      const cachePromise = memHit ? Promise.resolve(null) : loadCachedSkinning(cacheKey);

      console.time('[FlexWeb Load] GLTFLoader parse');
      const copy = buffer.slice(0);
      const hdr = new Uint8Array(copy, 0, Math.min(4, copy.byteLength));
      let sceneRoot: Object3D;
      if (hdr.length >= 2 && hdr[0] === 0x50 && hdr[1] === 0x4b) {
        sceneRoot = await parseGltfFromZipBytes(new Uint8Array(copy), onProgress);
      } else {
        onProgress?.('Parsing 3D Mesh…', 38);
        const gltf = await this.gltfLoader.parseAsync(copy, '/');
        sceneRoot = gltf.scene;
      }
      console.timeEnd('[FlexWeb Load] GLTFLoader parse');

      const opt: CarOption = {
        id: meta.id,
        name: `${meta.name} (Saved)`,
        savedInDB: true,
        bytes: meta.bytes,
      };
      await this.installGLBScene(sceneRoot, opt.id, meta.name, cacheKey, memHit ?? null, cachePromise, undefined, gen, onProgress);
      return opt;
    } catch (err) {
      console.error(`[FlexWeb Load] Failed to load uploaded file "${file.name}"; keeping active vehicle:`, err);
      throw err;
    } finally {
      console.timeEnd(totalTag);
    }
  }

  /**
   * Parses and spawns a `.glb` / `.gltf` / `.zip` directly from an in-memory local `ArrayBuffer`
   * (used immediately after saving a newly uploaded car so the browser never re-downloads it).
   */
  async loadGLBFromLocalBuffer(
    option: CarOption,
    buffer: ArrayBuffer,
    onProgress?: LoadProgressCallback,
  ): Promise<void> {
    if (option.id !== this.activeCarId) this.resetXRayForCarChange();
    const gen = ++this.loadGeneration;
    const totalTag = `[FlexWeb Load] Total (${option.name})`;
    console.time(totalTag);
    const cacheKey = `v${SKINNING_CACHE_SCHEMA_VERSION}:${option.id}:${option.bytes ?? buffer.byteLength}`;
    const memHit = this.memSkinCache.get(cacheKey);
    const cachePromise = memHit ? Promise.resolve(null) : loadCachedSkinning(cacheKey);
    try {
      console.time('[FlexWeb Load] GLTFLoader parse');
      const copy = buffer.slice(0);
      const hdr = new Uint8Array(copy, 0, Math.min(4, copy.byteLength));
      let sceneRoot: Object3D;
      if (hdr.length >= 2 && hdr[0] === 0x50 && hdr[1] === 0x4b) {
        sceneRoot = await parseGltfFromZipBytes(new Uint8Array(copy), onProgress);
      } else {
        onProgress?.('Parsing 3D Mesh…', 38);
        const gltf = await this.gltfLoader.parseAsync(copy, '/');
        sceneRoot = gltf.scene;
      }
      console.timeEnd('[FlexWeb Load] GLTFLoader parse');
      if (gen !== this.loadGeneration) return;
      await this.installGLBScene(sceneRoot, option.id, option.name, cacheKey, memHit ?? null, cachePromise, option.paint, gen, onProgress);
    } catch (err) {
      console.error(`[FlexWeb Load] Failed to parse local model "${option.name}"; keeping active vehicle:`, err);
      if (!this.vehicle.root.parent) this.scene.add(this.vehicle.root);
    } finally {
      console.timeEnd(totalTag);
    }
  }

  private async installGLBScene(
    sceneRoot: Object3D,
    carId: string,
    carName: string,
    cacheKey: string,
    memBindings: PrecomputedBindingData[] | null,
    cachePromise: Promise<Awaited<ReturnType<typeof loadCachedSkinning>>>,
    paint: number | undefined,
    gen: number,
    onProgress?: LoadProgressCallback,
  ): Promise<void> {
    const devType = detectDeviceProfile().deviceType;
    const isMobileOrTablet = this.constrained || devType === 'phone' || devType === 'tablet';
    const maxTexDim = this.isMobilePhone || devType === 'phone' ? 512 : isMobileOrTablet ? 1024 : 2048;

    // Decode & resize oversized textures asynchronously in parallel with IndexedDB cache lookup
    onProgress?.('Downloading assets…', 52);
    await yieldFrame();
    const [cached] = await Promise.all([
      cachePromise,
      downscaleLargeTexturesAsync(sceneRoot, maxTexDim, isMobileOrTablet),
    ]);
    if (gen !== this.loadGeneration) return;

    onProgress?.('Downloading assets…', 68);
    await yieldFrame();
    console.time('[FlexWeb Load] mesh merge');
    const savedPaint = this.paintByCar[carId];
    const src = fitGLBToVehicleSource(sceneRoot, carName, savedPaint ?? paint, savedPaint);
    console.timeEnd('[FlexWeb Load] mesh merge');
    if (gen !== this.loadGeneration) {
      src.dispose();
      return;
    }

    const candidateBindings = memBindings ?? cached?.bindings ?? null;
    // A cached binding is only reusable if its rest positions still line up
    // with the geometry it will skin. Group + vertex-count equality is not
    // enough: after a classification/consolidation change, a stale binding
    // with the same counts maps vertices to the wrong rest offsets and the
    // car renders torn at rest while every damage readout stays green.
    // Sample vertices across each part and require the cached unique rest
    // position to match the live geometry position.
    const bindingRestMatches = (b: PrecomputedBindingData, idx: number): boolean => {
      const pos = src.parts[idx].mesh.geometry.getAttribute('position');
      if (!pos || b.vertToUnique.length !== pos.count) return false;
      const step = Math.max(1, Math.floor(pos.count / 64));
      for (let v = 0; v < pos.count; v += step) {
        const u = b.vertToUnique[v];
        if (u >= b.uniqueCount) return false;
        const dx = b.uniqueRest[u * 3] - pos.getX(v);
        const dy = b.uniqueRest[u * 3 + 1] - pos.getY(v);
        const dz = b.uniqueRest[u * 3 + 2] - pos.getZ(v);
        if (dx * dx + dy * dy + dz * dz > 1e-6) return false;
      }
      return true;
    };
    const cacheMatches = Boolean(
      candidateBindings &&
      candidateBindings.length === src.parts.length &&
      candidateBindings.every((b, idx) =>
        b.group === src.parts[idx].group &&
        b.vertCount === src.parts[idx].mesh.geometry.getAttribute('position').count &&
        bindingRestMatches(b, idx),
      ),
    );

    // Build & bind the NEW vehicle non-blockingly BEFORE disposing the currently active vehicle (atomic swap)
    let nextVehicle: SoftBodyVehicle;
    if (cacheMatches && candidateBindings) {
      onProgress?.('Restoring cached soft-body skinning…', 88);
      await yieldFrame();
      console.time('[FlexWeb Load] skinning weights (cache hit)');
      nextVehicle = new SoftBodyVehicle(src, this.arena, 'defer');
      await yieldFrame();
      await nextVehicle.applyPrecomputedBindingsAsync(candidateBindings);
      console.timeEnd('[FlexWeb Load] skinning weights (cache hit)');
    } else {
      onProgress?.('Computing soft-body skinning weights…', 80);
      await yieldFrame();
      console.time('[FlexWeb Load] skinning weights + adjacency build');
      nextVehicle = new SoftBodyVehicle(src, this.arena, 'defer');
      await yieldFrame();
      try {
        const bindings = await this.computeSkinningOffThread(nextVehicle);
        if (gen !== this.loadGeneration) {
          nextVehicle.dispose();
          return;
        }
        await nextVehicle.applyPrecomputedBindingsAsync(bindings);
      } catch (workerErr) {
        console.warn('[FlexWeb Load] Worker skinning unavailable, falling back to chunked main-thread O(V) grid:', workerErr);
        let sliceStart = performance.now();
        for (const part of nextVehicle.getVisualParts()) {
          nextVehicle.deformer.bind(part.mesh, part.group, nextVehicle.restLocal);
          if (performance.now() - sliceStart > 10) {
            await yieldFrame();
            sliceStart = performance.now();
          }
        }
        nextVehicle.deformer.warmup();
      }
      console.timeEnd('[FlexWeb Load] skinning weights + adjacency build');

      const exported = nextVehicle.deformer.exportBindingsForCache();
      this.memSkinCache.set(cacheKey, exported);
      // Persist skinning bindings in IndexedDB asynchronously so vehicle spawn is NEVER delayed
      void saveCachedSkinning({
        key: cacheKey,
        schemaVersion: SKINNING_CACHE_SCHEMA_VERSION,
        nodeCount: nextVehicle.solver.nodeCount,
        totalVerts: nextVehicle.deformer.totalVehicleVerts,
        savedAt: Date.now(),
        bindings: exported,
      }).catch(() => {
        // non-fatal if IndexedDB quota is full
      });
    }

    if (gen !== this.loadGeneration) {
      nextVehicle.dispose();
      return;
    }

    onProgress?.('Spawning vehicle in arena…', 96);
    await yieldFrame();

    // Atomic swap: park old vehicle in bounded LRU cache (auto-disposes oldest if over RAM limit) so switching back takes < 5 ms!
    if (this.activeCacheKey && this.activeCacheKey !== cacheKey) {
      this.scene.remove(this.vehicle.root);
      this.scene.remove(this.vehicle.glass.mesh);
      this.scene.remove(this.vehicle.fluids.group);
      this.vehicleTemplateCache.set(this.activeCacheKey, this.vehicle);
    } else {
      this.vehicle.dispose();
    }
    this.vehicle = nextVehicle;
    this.activeCacheKey = cacheKey;
    this.vehicle.solver.substeps = this.loop.maxSubstepsPerFrame;
    this.vehicle.root.visible = true;
    this.vehicle.headlightsOn = this.headlightsOn;
    if (this.currentSettings) {
      this.vehicle.steeringSensitivity = this.currentSettings.steeringSensitivity;
      this.vehicle.absEnabled = this.currentSettings.absEnabled !== false;
      this.vehicle.tcsEnabled = this.currentSettings.tcsEnabled !== false;
      this.vehicle.escEnabled = this.currentSettings.escEnabled !== false;
      this.vehicle.transmissionMode = this.currentSettings.transmissionMode;
    }
    this.sound.setProfileFromCarName(this.vehicle.name);
    this.activeCarId = carId;
    setLastSelectedCarId(carId);
    this.applySavedCustomizationForCar(carId, this.paintByCar[carId] ?? paint);
    writePersistedSettings({
      cameraMode: this.cameraMode,
      showLattice: this.showLattice,
      bodyOpacity: this.bodyOpacity,
    });
    this.vehicle.setBodyOpacity(1.0);
    this.scene.add(this.vehicle.root);
    this.scene.add(this.vehicle.glass.mesh);
    this.scene.add(this.vehicle.fluids.group);
    this.vehicle.fluids.group.visible = !this.showroomMode;
    this.rain.attachToVehicle(this.vehicle.root);
    this.replay.clear();
    this.buildLatticeOverlay();
    this.renderDirty = true;
    this.reset(0, 0, 0, 0);
    if (this.showroomMode) {
      this.vehicle.fluids.group.visible = false;
      this.vehicle.enterShowroomPose(SHOWROOM_STAGE_Y + 0.06);
    }

    // Warm up vehicle frame & render without blocking the main thread on full-scene shader compilation
    this.vehicle.render(1, 0);
    this.updateCamera(0.016);
    this.updateShadowLight();
    if (this.showLattice) this.updateLatticeOverlay();
    await yieldFrame();
    this.renderer.render(this.scene, this.camera);
    await yieldFrame();
    if (gen !== this.loadGeneration) return;

    onProgress?.('Vehicle Spawned', 100);
    this.scheduleSecondaryPreload();
  }

  /**
   * Staggered low-priority background preloading for secondary vehicles into AssetCache
   * using requestIdleCallback (never blocks active gameplay or saves data on metered connections).
   */
  private scheduleSecondaryPreload(): void {
    if (this.secondaryPreloadScheduled) return;
    this.secondaryPreloadScheduled = true;
    const nav = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (this.constrained || nav.connection?.saveData) return;

    const urls: string[] = [];
    for (const c of GITHUB_CARS) {
      if (c.id === this.activeCarId) continue;
      const localUrl = c.remoteUrls.find((u) => u.startsWith('/'));
      if (localUrl) urls.push(localUrl);
    }
    if (urls.length === 0) return;

    const scheduleIdle = (fn: () => void, delayMs: number) => {
      const w = window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
      setTimeout(() => {
        if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout: 4000 });
        else fn();
      }, delayMs);
    };

    urls.forEach((url: string, idx: number) => {
      scheduleIdle(() => {
        void (async () => {
          try {
            const existing = await getCachedAssetBytes(url);
            if (existing && existing.byteLength >= 12) return;
            const res = await fetch(withModelCacheVersion(url), { priority: 'low' } as RequestInit);
            if (!res.ok) return;
            const bytes = new Uint8Array(await res.arrayBuffer());
            if (bytes.byteLength >= 12 && bytes[0] !== 0x3c) {
              await putCachedAssetBytes(url, bytes);
            }
          } catch {
            // non-fatal background cache warm-up
          }
        })();
      }, 3500 + idx * 4500);
    });
  }

  private getSkinningWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    if (!this.skinningWorker) {
      this.skinningWorker = new Worker(new URL('./skinningWorker.ts', import.meta.url), { type: 'module' });
    }
    return this.skinningWorker;
  }

  /** Offloads top-4 skinning weight & Laplacian adjacency table calculation to skinningWorker.ts using cloned Transferables. */
  private computeSkinningOffThread(vehicle: SoftBodyVehicle): Promise<PrecomputedBindingData[]> {
    const worker = this.getSkinningWorker();
    const parts = vehicle.getVisualParts();
    if (!worker) {
      for (const part of parts) vehicle.deformer.bind(part.mesh, part.group, vehicle.restLocal);
      return Promise.resolve(vehicle.deformer.exportBindingsForCache());
    }

    const reqId = this.workerReqId++;
    const workerParts: SkinningWorkerPartInput[] = [];
    const transferables: Transferable[] = [];
    for (let i = 0; i < parts.length; i++) {
      const geo = parts[i].mesh.geometry as BufferGeometry;
      if (!geo.getAttribute('normal')) geo.computeVertexNormals();
      // Always clone position/normal arrays before transferring so original Three.js geometry buffers are NEVER detached
      const posCopy = new Float32Array((geo.getAttribute('position') as BufferAttribute).array as Float32Array);
      const nrmCopy = new Float32Array((geo.getAttribute('normal') as BufferAttribute).array as Float32Array);
      const idxAttr = geo.getIndex();
      let idxCopy: Uint16Array | Uint32Array | null = null;
      if (idxAttr) {
        idxCopy = idxAttr.array instanceof Uint16Array
          ? new Uint16Array(idxAttr.array)
          : new Uint32Array(idxAttr.array);
        transferables.push(idxCopy.buffer);
      }
      transferables.push(posCopy.buffer, nrmCopy.buffer);
      workerParts.push({ group: parts[i].group, positions: posCopy, normals: nrmCopy, indices: idxCopy });
    }

    const restLocalCopy = new Float32Array(vehicle.restLocal);
    const restFramesCopy = new Float32Array(vehicle.deformer.getRestFrames());
    const groupNodesCopy = vehicle.deformer.getGroupNodes().map((g) => new Uint16Array(g));
    transferables.push(restLocalCopy.buffer, restFramesCopy.buffer);
    for (const g of groupNodesCopy) transferables.push(g.buffer);

    return new Promise((resolve, reject) => {
      const onMessage = (ev: MessageEvent<SkinningWorkerResponse>) => {
        if (ev.data.id !== reqId) return;
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        resolve(ev.data.bindings);
      };
      const onError = (err: ErrorEvent) => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        reject(err.error ?? new Error(err.message));
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      const req: SkinningWorkerRequest = {
        id: reqId,
        restLocal: restLocalCopy,
        restFrames: restFramesCopy,
        groupNodes: groupNodesCopy,
        parts: workerParts,
      };
      worker.postMessage(req, transferables);
    });
  }

  private replaceActiveVehicle(src: ReturnType<typeof createProceduralVehicleSource>, fallbackPaint?: number): void {
    // Dispose previous vehicle completely so only 1 car stays in WebGL/RAM
    this.vehicle.dispose();
    this.vehicle = new SoftBodyVehicle(src, this.arena);
    const isLowPerf = this.isMobilePhone || this.currentSettings?.resolutionMode === 'low';
    this.vehicle.solver.substeps = this.loop.maxSubstepsPerFrame;
    this.vehicle.deformer.lowQualityNormals = isLowPerf;
    this.vehicle.root.visible = true;
    this.vehicle.headlightsOn = this.headlightsOn;
    if (this.currentSettings) {
      this.vehicle.steeringSensitivity = this.currentSettings.steeringSensitivity;
      this.vehicle.absEnabled = this.currentSettings.absEnabled !== false;
      this.vehicle.tcsEnabled = this.currentSettings.tcsEnabled !== false;
      this.vehicle.escEnabled = this.currentSettings.escEnabled !== false;
      this.vehicle.transmissionMode = this.currentSettings.transmissionMode;
    }
    this.sound.setProfileFromCarName(this.vehicle.name);
    this.applySavedCustomizationForCar(this.activeCarId, this.paintByCar[this.activeCarId] ?? fallbackPaint);
    this.vehicle.setBodyOpacity(1.0);
    this.scene.add(this.vehicle.root);
    this.scene.add(this.vehicle.glass.mesh);
    this.scene.add(this.vehicle.fluids.group);
    this.vehicle.fluids.group.visible = !this.showroomMode;
    this.rain.attachToVehicle(this.vehicle.root);
    this.replay.clear();
    this.buildLatticeOverlay();
    this.renderDirty = true;
    this.reset(0, 0, 0, 0);
    if (this.showroomMode) {
      this.vehicle.fluids.group.visible = false;
      this.vehicle.enterShowroomPose(SHOWROOM_STAGE_Y + 0.06);
    }
  }

  // ================================================================ pointer / resize

  private measurePinchDist(): number {
    let x0 = 0, y0 = 0, idx = 0;
    for (const pt of this.activePointers.values()) {
      if (idx === 0) {
        x0 = pt.x; y0 = pt.y;
      } else {
        return Math.hypot(x0 - pt.x, y0 - pt.y);
      }
      idx++;
    }
    return 0;
  }

  private bindPointerEvents(el: HTMLElement): void {
    const onDown = (e: PointerEvent) => {
      this.sound.unlock();
      const existing = this.activePointers.get(e.pointerId);
      if (existing) {
        existing.x = e.clientX;
        existing.y = e.clientY;
      } else {
        this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (this.activePointers.size === 2) {
        this.vinylDragMode = 'none';
        this.lastPinchDist = this.measurePinchDist();
      }
      this.isPointerDown = true;
      this.lastPtrX = e.clientX;
      this.lastPtrY = e.clientY;
      try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }

      // Showroom 3D Vinyl Direct-Drag & Blue Rotation Ring Gizmo
      if (this.showroomMode && this.vinylGizmoState && this.activePointers.size === 1) {
        const rect = el.getBoundingClientRect();
        const selLayer = this.vinylGizmoState.layers.find((l) => l.id === this.vinylGizmoState?.selectedId) ?? null;

        // 1. Check if pointer pressed on the Blue 3D Rotation Ring around the selected vinyl
        if (selLayer && this.vinylGizmoGroup?.visible && rect.width > 0 && rect.height > 0) {
          this.vinylProjA.copy(this.vinylGizmoGroup.position).project(this.camera);
          const gx = (this.vinylProjA.x * 0.5 + 0.5) * rect.width + rect.left;
          const gy = (-this.vinylProjA.y * 0.5 + 0.5) * rect.height + rect.top;

          this.vinylProjB.set(0.27, 0, 0).applyQuaternion(this.vinylGizmoGroup.quaternion).add(this.vinylGizmoGroup.position).project(this.camera);
          const rx = (this.vinylProjB.x * 0.5 + 0.5) * rect.width + rect.left;
          const ry = (-this.vinylProjB.y * 0.5 + 0.5) * rect.height + rect.top;
          const ringPx = Math.max(26, Math.hypot(rx - gx, ry - gy));
          const distPx = Math.hypot(e.clientX - gx, e.clientY - gy);

          if (distPx >= ringPx * 0.66 && distPx <= ringPx * 1.55) {
            this.vinylDragMode = 'rotate';
            this.vinylDragLayerId = selLayer.id;
            this.vinylRotCenterX = gx;
            this.vinylRotCenterY = gy;
            this.vinylRotStartAngle = Math.atan2(e.clientY - gy, e.clientX - gx);
            this.vinylRotStartDeg = selLayer.rotation;
            return;
          }
          // Clicked inside the inner blue move disc -> direct move selected vinyl
          if (distPx < ringPx * 0.66) {
            this.vinylDragMode = 'move';
            this.vinylDragLayerId = selLayer.id;
            return;
          }
        }

        // 2. Raycast onto car body to select & drag any vinyl directly on the 3D surface
        if (this.vinylGizmoState.layers.length > 0) {
          const hitUv = this.raycastCarForLiveryUV(e.clientX, e.clientY);
          if (hitUv) {
            let bestLayer: VinylGizmoLayerRef | null = null;
            let bestDist = 0.14;
            for (let i = this.vinylGizmoState.layers.length - 1; i >= 0; i--) {
              const l = this.vinylGizmoState.layers[i];
              const d = Math.hypot(l.x - hitUv.u, l.y - hitUv.v);
              if (d < bestDist) {
                bestDist = d;
                bestLayer = l;
              }
            }
            if (bestLayer) {
              if (bestLayer.id !== this.vinylGizmoState.selectedId) {
                this.vinylGizmoCallbacks?.onSelect(bestLayer.id);
              }
              this.vinylDragMode = 'move';
              this.vinylDragLayerId = bestLayer.id;
              return;
            }
          }
        }
      }
    };
    const onMove = (e: PointerEvent) => {
      const entry = this.activePointers.get(e.pointerId);
      if (!entry) return;
      // Mutate in-place: strictly zero heap allocations per pointermove!
      entry.x = e.clientX;
      entry.y = e.clientY;

      // 2-finger pinch-to-zoom on touchscreens
      if (this.activePointers.size === 2) {
        const distNow = this.measurePinchDist();
        if (this.lastPinchDist > 10 && distNow > 10) {
          const ratio = this.lastPinchDist / distNow;
          if (this.overheadMapMode) {
            const maxZoom = this.activeMapId === SNOW_MAP_ID ? 12500 : 3800;
            this.mapZoomY = Math.max(140, Math.min(maxZoom, this.mapZoomY * ratio));
          } else {
            const minD = this.showroomMode ? 2.6 : 3.2;
            const maxD = this.showroomMode ? 9.5 : 16;
            this.orbitDist = Math.max(minD, Math.min(maxD, this.orbitDist * ratio));
            this.userDragTimer = 3.0;
            if (this.showroomMode) this.showroomTweenActive = false;
          }
          this.renderDirty = true;
        }
        this.lastPinchDist = distNow;
        return;
      }

      if (!this.isPointerDown) return;

      // Active 3D Vinyl Rotation via Blue Ring Gizmo
      if (this.showroomMode && this.vinylDragMode === 'rotate' && this.vinylDragLayerId) {
        const curAngle = Math.atan2(e.clientY - this.vinylRotCenterY, e.clientX - this.vinylRotCenterX);
        let dDeg = ((curAngle - this.vinylRotStartAngle) * 180) / Math.PI;
        while (dDeg > 180) dDeg -= 360;
        while (dDeg < -180) dDeg += 360;
        let nextDeg = Math.round(this.vinylRotStartDeg + dDeg);
        while (nextDeg > 180) nextDeg -= 360;
        while (nextDeg < -180) nextDeg += 360;
        this.vinylGizmoCallbacks?.onTransform(this.vinylDragLayerId, { rotation: nextDeg });
        return;
      }

      // Active 3D Vinyl Surface Drag directly across car panels
      if (this.showroomMode && this.vinylDragMode === 'move' && this.vinylDragLayerId) {
        const hitUv = this.raycastCarForLiveryUV(e.clientX, e.clientY);
        if (hitUv) {
          this.vinylGizmoCallbacks?.onTransform(this.vinylDragLayerId, {
            x: Math.round(hitUv.u * 1000) / 1000,
            y: Math.round(hitUv.v * 1000) / 1000,
          });
        }
        return;
      }

      const dx = e.clientX - this.lastPtrX;
      const dy = e.clientY - this.lastPtrY;
      this.lastPtrX = e.clientX;
      this.lastPtrY = e.clientY;
      if (this.overheadMapMode) {
        const panScale = this.mapZoomY * 0.0014;
        const panLimit = this.activeMapId === SNOW_MAP_ID ? 4200 : 1000;
        this.mapPanX = Math.max(-panLimit, Math.min(panLimit, this.mapPanX + dx * panScale));
        this.mapPanZ = Math.max(-panLimit, Math.min(panLimit, this.mapPanZ + dy * panScale));
        this.renderDirty = true;
        return;
      }
      if (this.cameraMode === 'freecam' && !this.showroomMode) {
        this.freeCamYaw -= dx * 0.0045;
        this.freeCamPitch = Math.max(-1.45, Math.min(1.45, this.freeCamPitch - dy * 0.0045));
        this.renderDirty = true;
        return;
      }
      this.orbitYaw -= dx * 0.007;
      const minPitch = this.showroomMode ? 0.04 : 0.05;
      const maxPitch = this.showroomMode ? 1.18 : 1.35;
      this.orbitPitch = Math.max(minPitch, Math.min(maxPitch, this.orbitPitch + dy * 0.006));
      this.userDragTimer = 3.0;
      if (this.showroomMode) this.showroomTweenActive = false;
      this.renderDirty = true;
    };
    const onUp = (e: PointerEvent) => {
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) this.lastPinchDist = 0;
      if (this.activePointers.size === 0) {
        this.isPointerDown = false;
        this.vinylDragMode = 'none';
        this.vinylDragLayerId = null;
      }
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (this.overheadMapMode) {
        const maxZoom = this.activeMapId === SNOW_MAP_ID ? 12500 : 3800;
        this.mapZoomY = Math.max(140, Math.min(maxZoom, this.mapZoomY + e.deltaY * 1.1));
        this.renderDirty = true;
        return;
      }
      if (this.cameraMode === 'freecam' && !this.showroomMode) {
        this.freeCamSpeed = Math.max(3, Math.min(80, this.freeCamSpeed * (e.deltaY < 0 ? 1.15 : 0.87)));
        this.renderDirty = true;
        return;
      }
      const minD = this.showroomMode ? 2.6 : 3.2;
      const maxD = this.showroomMode ? 9.5 : 16;
      this.orbitDist = Math.max(minD, Math.min(maxD, this.orbitDist + e.deltaY * 0.004));
      this.userDragTimer = 3.0;
      if (this.showroomMode) this.showroomTweenActive = false;
      this.renderDirty = true;
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('wheel', onWheel, { passive: false });
    this.cleanupPointers = () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      el.removeEventListener('wheel', onWheel);
      this.activePointers.clear();
    };
  }

  private onResize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.renderDirty = true;
  }

  /** Returns count of extra spawned vehicles currently in the scene. */
  getSpawnedCarCount(): number {
    return this.extraVehicles.length;
  }

  /** Removes & disposes all additional spawned vehicles to free GPU/CPU resources immediately. */
  clearSpawnedCars(): void {
    for (let i = 0; i < this.extraVehicles.length; i++) {
      const v = this.extraVehicles[i].vehicle;
      this.scene.remove(v.root);
      this.scene.remove(v.glass.mesh);
      v.dispose();
    }
    this.extraVehicles.length = 0;
    this.renderDirty = true;
  }

  /**
   * Spawns an additional deformable vehicle ahead of the player's car.
   * Capped at 3 extra vehicles and auto-sleeps when stationary (0 ms/frame) so 60 FPS is preserved.
   */
  async spawnAdditionalCar(option: CarOption, onProgress?: LoadProgressCallback): Promise<number> {
    if (this.spawningExtra || this.contextLost) return this.extraVehicles.length;
    this.spawningExtra = true;
    try {
      // Relieve VRAM before loading an additional GLB (evict idle LRU car templates & cap extra cars on mobile)
      this.vehicleTemplateCache.clear();
      const MAX_EXTRA = this.isMobilePhone ? 2 : 3;
      if (this.extraVehicles.length >= MAX_EXTRA) {
        const oldest = this.extraVehicles.shift()!;
        this.scene.remove(oldest.vehicle.root);
        this.scene.remove(oldest.vehicle.glass.mesh);
        oldest.vehicle.dispose();
      }
      await yieldFrame();

      const isRemote = Boolean(option.remoteUrls && option.remoteUrls.length > 0);
      const cacheKey = `v${SKINNING_CACHE_SCHEMA_VERSION}:${option.id}:${option.bytes ?? option.url ?? option.remoteUrls?.[0] ?? option.name}`;
      let src: ReturnType<typeof fitGLBToVehicleSource>;
      let validBindings: PrecomputedBindingData[] | undefined;

      if (!option.url && !isRemote && !option.savedInDB) {
        src = createProceduralVehicleSource(option.name, this.paintByCar[option.id] ?? option.paint ?? 0x8e969d);
      } else {
        let sceneRoot: Object3D;
        if (isRemote && option.remoteUrls) {
          const res = await loadRemoteCarWithFallbacks(option.id, option.remoteUrls, onProgress);
          sceneRoot = res.scene;
        } else if (option.savedInDB) {
          const rawBuf = await loadSavedCarBuffer(option.id);
          if (!rawBuf) throw new Error(`Saved car "${option.name}" not found`);
          const copy = rawBuf.slice(0);
          const hdr = new Uint8Array(copy, 0, Math.min(4, copy.byteLength));
          sceneRoot = hdr.length >= 2 && hdr[0] === 0x50 && hdr[1] === 0x4b
            ? await parseGltfFromZipBytes(new Uint8Array(copy), onProgress)
            : (await this.gltfLoader.parseAsync(copy, '/')).scene;
        } else {
          const cleanUrl = option.url!.replace(/^\/?public\//i, '/');
          const resolvedUrl = cleanUrl.startsWith('/') || /^https?:\/\//i.test(cleanUrl) ? cleanUrl : `/${cleanUrl}`;
          const bytes = await fetchLocalModelChunked(resolvedUrl, 10, 45, onProgress);
          await yieldFrame();
          const ab: ArrayBuffer =
            bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer
              : bytes.slice().buffer;
          sceneRoot = (await this.gltfLoader.parseAsync(ab, resolvedUrl.substring(0, resolvedUrl.lastIndexOf('/') + 1) || '/')).scene;
        }

        await yieldFrame();
        const devType = detectDeviceProfile().deviceType;
        const isMobileOrTablet = this.isMobilePhone || this.constrained || devType === 'phone' || devType === 'tablet';
        // Compact extra-car textures (256px phone / 512px tablet / 1024px desktop) to prevent OOM crashes
        const extraTexDim = this.isMobilePhone || devType === 'phone' ? 256 : isMobileOrTablet ? 512 : 1024;
        await downscaleLargeTexturesAsync(sceneRoot, extraTexDim, isMobileOrTablet);
        await yieldFrame();

        const savedPaint = this.paintByCar[option.id];
        src = fitGLBToVehicleSource(sceneRoot, option.name, savedPaint ?? option.paint, savedPaint);

        const memHit = this.memSkinCache.get(cacheKey);
        const cached = memHit ? null : await loadCachedSkinning(cacheKey);
        const cand = memHit ?? cached?.bindings ?? null;
        if (cand && cand.length === src.parts.length && cand.every((b, idx) => b.group === src.parts[idx].group && b.vertCount === (src.parts[idx].mesh.geometry.getAttribute('position')?.count ?? -1))) {
          validBindings = cand;
        }
      }

      await yieldFrame();
      const extra = new SoftBodyVehicle(src, this.arena, validBindings);
      extra.solver.substeps = this.isMobilePhone || this.constrained ? 4 : 6;
      extra.deformer.lowQualityNormals = true;
      if (this.isMobilePhone || this.constrained) {
        extra.root.traverse((o) => {
          if ((o as Mesh).isMesh) o.castShadow = false;
        });
      }
      const savedCfg = loadVehicleCustomization(option.id);
      extra.applyCustomization(savedCfg, true);

      const F = this.vehicle.getFrame();
      const ox = F[0], oz = F[2];
      const Xx = F[3], Xz = F[5];
      const Zx = F[9], Zz = F[11];
      const slotIdx = this.extraVehicles.length;
      const ahead = 6.8 + Math.floor(slotIdx / 2) * 5.8;
      const side = slotIdx === 0 ? 0 : (slotIdx % 2 === 1 ? 3.2 : -3.2);
      const sx = ox + Zx * ahead + Xx * side;
      const sz = oz + Zz * ahead + Xz * side;
      const yaw = Math.atan2(Zx, Zz);

      extra.spawn(sx, sz, yaw, 0, false);
      extra.input.brake = 0.6;
      extra.input.handbrake = 0.8;
      for (let k = 0; k < 4; k++) extra.step(1 / 60);
      extra.render(1, 0);

      this.scene.add(extra.root);
      this.scene.add(extra.glass.mesh);
      this.extraVehicles.push({ id: option.id, vehicle: extra, sleeping: true, awakeTimer: 0 });
      this.renderDirty = true;
      onProgress?.('Spawned', 100);
      return this.extraVehicles.length;
    } catch (err) {
      console.error('[FlexWeb] Failed to spawn additional vehicle safely:', err);
      return this.extraVehicles.length;
    } finally {
      this.spawningExtra = false;
    }
  }

  /**
   * True OBB-vs-Soft-Body-Node car-to-car collision & auto-sleep manager (zero allocations, 60 FPS).
   * Tests every attached soft-body node of each vehicle against the exact oriented body box (halfW x halfH x halfL)
   * of the other vehicle so front, rear, and T-bone side impacts crumple the exact panels touched!
   */
  private resolveCarPairCollision(a: SoftBodyVehicle, b: SoftBodyVehicle, wakeB?: { sleeping: boolean; awakeTimer: number }): void {
    const Fa = a.getFrame();
    const Fb = b.getFrame();
    const dxC = Fb[0] - Fa[0];
    const dyC = Fb[1] - Fa[1];
    const dzC = Fb[2] - Fa[2];
    const maxReach = a.profile.halfL + b.profile.halfL + 1.1;
    if (dxC * dxC + dyC * dyC + dzC * dzC > maxReach * maxReach) return;

    const Sa = a.solver;
    const Sb = b.solver;

    // Helper: collide every attached node of `srcV` against the exact OBB of `dstV`
    const collideNodesVsOBB = (
      srcV: SoftBodyVehicle,
      dstV: SoftBodyVehicle,
      dstF: Float64Array,
      srcS: typeof Sa,
      dstS: typeof Sb,
    ): number => {
      const ox = dstF[0], oy = dstF[1], oz = dstF[2];
      const Xx = dstF[3], Xy = dstF[4], Xz = dstF[5];
      const Yx = dstF[6], Yy = dstF[7], Yz = dstF[8];
      const Zx = dstF[9], Zy = dstF[10], Zz = dstF[11];

      const hx = dstV.profile.width * 0.5 + 0.04;
      const hz = dstV.profile.halfL + 0.04;
      const yMin = -0.18;
      const yMax = Math.max(1.15, dstV.profile.topY(0)) + 0.06;

      // Average velocity of destination chassis
      const dvx = dstS.vx[0] ?? 0, dvy = dstS.vy[0] ?? 0, dvz = dstS.vz[0] ?? 0;
      let maxHitSpeed = 0;
      let hitCount = 0;
      let sumPushX = 0, sumPushY = 0, sumPushZ = 0;
      let sumImpX = 0, sumImpY = 0, sumImpZ = 0;
      let avgHitX = 0, avgHitY = 0, avgHitZ = 0;

      const nCount = srcS.nodeCount;
      for (let i = 0; i < nCount; i++) {
        if (srcS.nodeDetached[i] !== 0) continue;
        const rx = srcS.px[i] - ox;
        const ry = srcS.py[i] - oy;
        const rz = srcS.pz[i] - oz;
        // Project node into dstV's exact local body coordinates
        const lx = rx * Xx + ry * Xy + rz * Xz;
        const ly = rx * Yx + ry * Yy + rz * Yz;
        const lz = rx * Zx + ry * Zy + rz * Zz;
        if (Math.abs(lx) >= hx || Math.abs(lz) >= hz || ly <= yMin || ly >= yMax) continue;

        // Find minimum penetration face on dstV's OBB
        const penX = hx - Math.abs(lx);
        const penZ = hz - Math.abs(lz);
        const penTop = yMax - ly;
        const penBot = ly - yMin;
        let nx = 0, ny = 0, nz = 0, pen = penX;

        if (penX <= penZ && penX <= penTop && penX <= penBot) {
          const sg = lx >= 0 ? 1 : -1;
          nx = Xx * sg; ny = Xy * sg; nz = Xz * sg;
          pen = penX;
        } else if (penZ <= penTop && penZ <= penBot) {
          const sg = lz >= 0 ? 1 : -1;
          nx = Zx * sg; ny = Zy * sg; nz = Zz * sg;
          pen = penZ;
        } else if (penTop <= penBot) {
          nx = Yx; ny = Yy; nz = Yz;
          pen = penTop;
        } else {
          nx = -Yx; ny = -Yy; nz = -Yz;
          pen = penBot;
        }

        // Push penetrating node out onto the exact outer surface of dstV (65% src, 35% dst reaction)
        const pushSrc = pen * 0.65;
        srcS.px[i] += nx * pushSrc;
        srcS.py[i] += ny * pushSrc;
        srcS.pz[i] += nz * pushSrc;
        srcS.cObstacle[i] = 1;

        // Relative normal velocity along contact normal (negative = approaching)
        const rvx = srcS.vx[i] - dvx;
        const rvy = srcS.vy[i] - dvy;
        const rvz = srcS.vz[i] - dvz;
        const vn = rvx * nx + rvy * ny + rvz * nz;
        if (vn < 0) {
          const hitSpd = -vn;
          if (hitSpd > maxHitSpeed) maxHitSpeed = hitSpd;
          // Inelastic metal-on-metal crush transfer (restitution ~0.18)
          const j = hitSpd * 0.58;
          srcS.vx[i] += nx * j;
          srcS.vy[i] += ny * j;
          srcS.vz[i] += nz * j;
          // Tangential sheet-metal friction
          const tx = rvx - vn * nx;
          const ty = rvy - vn * ny;
          const tz = rvz - vn * nz;
          srcS.vx[i] -= tx * 0.25;
          srcS.vy[i] -= ty * 0.25;
          srcS.vz[i] -= tz * 0.25;

          sumImpX -= nx * j;
          sumImpY -= ny * j;
          sumImpZ -= nz * j;
        }
        sumPushX -= nx * (pen * 0.35);
        sumPushY -= ny * (pen * 0.35);
        sumPushZ -= nz * (pen * 0.35);
        avgHitX += srcS.px[i];
        avgHitY += srcS.py[i];
        avgHitZ += srcS.pz[i];
        hitCount++;
      }

      // Apply localized reaction crush & momentum transfer onto dstV's nodes nearest the impact point
      if (hitCount > 0) {
        const invC = 1 / hitCount;
        avgHitX *= invC; avgHitY *= invC; avgHitZ *= invC;
        const pX = sumPushX * invC, pY = sumPushY * invC, pZ = sumPushZ * invC;
        const iX = sumImpX * invC, iY = sumImpY * invC, iZ = sumImpZ * invC;
        const dCount = dstS.nodeCount;
        for (let k = 0; k < dCount; k++) {
          if (dstS.nodeDetached[k] !== 0) continue;
          const ddx = dstS.px[k] - avgHitX;
          const ddy = dstS.py[k] - avgHitY;
          const ddz = dstS.pz[k] - avgHitZ;
          const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
          // Stronger localized deformation near impact zone, lighter rigid momentum across whole chassis
          const wLocal = d2 < 2.25 ? 1.0 : 0.28;
          dstS.px[k] += pX * wLocal;
          dstS.py[k] += pY * wLocal;
          dstS.pz[k] += pZ * wLocal;
          dstS.vx[k] += iX * wLocal;
          dstS.vy[k] += iY * wLocal;
          dstS.vz[k] += iZ * wLocal;
          if (d2 < 2.25) dstS.cObstacle[k] = 1;
        }
      }
      return maxHitSpeed;
    };

    const hitAB = collideNodesVsOBB(a, b, Fb, Sa, Sb);
    const hitBA = collideNodesVsOBB(b, a, Fa, Sb, Sa);
    const peakHit = Math.max(hitAB, hitBA);
    if (peakHit > 0.15) {
      if (wakeB) {
        wakeB.sleeping = false;
        wakeB.awakeTimer = 4.5;
      }
      if (peakHit > 1.8) {
        Sa.lastImpact = Math.max(Sa.lastImpact, peakHit * 2.4);
        Sb.lastImpact = Math.max(Sb.lastImpact, peakHit * 2.4);
      }
    }
  }

  private stepExtraVehicles(dt: number): void {
    const n = this.extraVehicles.length;
    for (let i = 0; i < n; i++) {
      const slot = this.extraVehicles[i];
      // Player car vs extra spawned car (exact OBB-vs-node soft-body collision)
      this.resolveCarPairCollision(this.vehicle, slot.vehicle, slot);
      // Extra car vs extra car collisions when awake
      for (let j = i + 1; j < n; j++) {
        const other = this.extraVehicles[j];
        if (!slot.sleeping || !other.sleeping) {
          this.resolveCarPairCollision(slot.vehicle, other.vehicle, other);
        }
      }
      if (!slot.sleeping) {
        slot.vehicle.input.throttle = 0;
        slot.vehicle.input.brake = 0.22;
        slot.vehicle.input.handbrake = 0.30;
        slot.vehicle.step(dt);
        slot.awakeTimer -= dt;
        if (slot.awakeTimer <= 0 && Math.abs(slot.vehicle.telemetry.speedKmh) < 1.2) {
          slot.vehicle.render(1, 0);
          slot.sleeping = true;
        }
      }
    }
  }

  dispose(): void {
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLostBound, false);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestoredBound, false);
    this.clearSpawnedCars();
    this.loop.stop();
    if (this.activeFetchAbort) {
      this.activeFetchAbort.abort();
      this.activeFetchAbort = null;
    }
    if (this.cleanupPointers) {
      this.cleanupPointers();
      this.cleanupPointers = null;
    }
    this.sound.dispose();
    this.resizeObserver.disconnect();
    if (this.skinningWorker) {
      this.skinningWorker.terminate();
      this.skinningWorker = null;
    }
    this.memSkinCache.clear();
    this.vehicleTemplateCache.clear();
    this.rain.dispose();
    this.vehicle.dispose();
    this.arena.dispose();
    if (this.showroomFloorTex) {
      this.showroomFloorTex.dispose();
      this.showroomFloorTex = null;
    }
    if (this.showroomGroup) {
      this.showroomGroup.removeFromParent();
      this.showroomGroup.traverse((obj) => {
        const mesh = obj as Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) {
          for (const m of mesh.material) m.dispose();
        } else {
          mesh.material?.dispose();
        }
      });
      this.showroomGroup = null;
      this.showroomTurntable = null;
    }
    if (this.blobShadow) {
      this.blobShadow.removeFromParent();
      this.blobShadow.geometry.dispose();
      const bm = this.blobShadow.material as MeshBasicMaterial;
      bm.map?.dispose();
      bm.dispose();
      this.blobShadow = null;
    }
    if (this.latticeLines) {
      this.latticeLines.geometry.dispose();
      (this.latticeLines.material as LineBasicMaterial).dispose();
    }
    if (this.dirLight.shadow.map) {
      this.dirLight.shadow.map.dispose();
      this.dirLight.shadow.map = null;
    }
    this.skyDome.geometry.dispose();
    (this.skyDome.material as ShaderMaterial).dispose();
    if (this.vinylGizmoGroup) {
      this.vinylGizmoGroup.traverse((o) => {
        const m = o as Mesh;
        if (m.isMesh) {
          m.geometry.dispose();
          if (Array.isArray(m.material)) m.material.forEach((mt) => mt.dispose());
          else m.material.dispose();
        }
      });
      this.scene.remove(this.vinylGizmoGroup);
      this.vinylGizmoGroup = null;
      this.vinylGizmoHandlePivot = null;
    }
    this.cubeRT.dispose();
    this.studioEnvRT.dispose();
    this.dayEnvRT.dispose();
    this.snowDayEnvRT.dispose();
    this.nightEnvRT.dispose();
    this.envRT?.dispose();
    this.pmrem.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });
}

/**
 * Decodes & resizes oversized GLB textures (> `maxDim`, e.g. 1024px) asynchronously
 * off the main thread using `createImageBitmap(..., { resizeWidth, resizeHeight })`,
 * without closing source bitmaps that may be shared across GLB textures.
 */
async function downscaleLargeTexturesAsync(root: Object3D, maxDim: number, isMobileOrTablet: boolean): Promise<void> {
  if (typeof createImageBitmap !== 'function') return;
  const seen = new Set<Texture>();
  const texKeys: (keyof MeshStandardMaterial)[] = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap'];
  const tasks: Promise<void>[] = [];

  root.traverse((obj) => {
    const m = obj as Mesh;
    if (!m.isMesh || !m.material) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      const sm = mat as MeshStandardMaterial;
      for (const k of texKeys) {
        const tex = sm[k] as Texture | null | undefined;
        if (!tex || !tex.isTexture || seen.has(tex)) continue;
        seen.add(tex);
        tex.generateMipmaps = true;
        tex.anisotropy = isMobileOrTablet ? 1 : Math.min(4, tex.anisotropy || 1);
        const img = tex.image as (ImageBitmapSource & { width?: number; height?: number }) | undefined;
        if (!img || !img.width || !img.height) continue;
        const w = img.width, h = img.height;
        if (w <= maxDim && h <= maxDim) continue;
        const scale = maxDim / Math.max(w, h);
        const nw = Math.max(1, Math.round(w * scale));
        const nh = Math.max(1, Math.round(h * scale));
        tasks.push(
          createImageBitmap(img, { resizeWidth: nw, resizeHeight: nh, resizeQuality: 'medium' })
            .then((bitmap) => {
              tex.image = bitmap;
              tex.needsUpdate = true;
            })
            .catch(() => { /* keep original image if browser rejects resize */ }),
        );
      }
    }
  });

  if (tasks.length > 0) await Promise.all(tasks);
}

