import React, { useEffect, useRef, useState } from 'react';
import { CameraMode, CarOption, EngineCore, EngineStats } from './engine/EngineCore';
import { useDeviceProfile } from './utils/DeviceDetector';
import {
  discoverPublicCars,
  fetchPublicCarsFromServer,
  persistCarToPublicFolder,
} from './engine/PublicCarScanner';
import {
  deleteSavedCarGLB,
  getLastSelectedCarId,
  listSavedCarsMetadata,
  saveCarBufferToDB,
  saveUploadedCarGLB,
  setLastSelectedCarId,
} from './engine/SavedCarsDB';
import {
  deleteSavedMapGLB,
  fetchHostedCarMods,
  fetchHostedMapMods,
  listSavedMapsMetadata,
  loadSavedMapBuffer,
  SavedMapMetadata,
  saveUploadedMapGLB,
  validateModFile,
} from './engine/SavedMapsDB';
import { GITHUB_CARS } from './engine/ZipGltfLoader';
import { VehicleDiagnostics } from './components/VehicleDiagnostics';
import { MotorsportCluster, MotorsportClusterHandle } from './components/MotorsportCluster';
import { MainMenu } from './components/MainMenu';
import { ModsModal } from './components/ModsModal';
import { CarSelectorModal } from './components/CarSelectorModal';
import { CarShowroom } from './components/CarShowroom';
import { SettingsModal } from './components/SettingsModal';
import { PauseMenu } from './components/PauseMenu';
import { ArenaMapOverlay } from './components/ArenaMapOverlay';
import {
  MetalBrakePedalSvg,
  MetalGasPedalSvg,
  MetalHandbrakeLeverSvg,
  MetalSteerArrowSvg,
  MetalSteeringWheelSvg,
} from './components/MetalTouchControls';
import { abortThumbnailCapture } from './engine/VehicleThumbnailCapturer';
import type { ArenaMapZone } from './engine/CrashArena';
import { SNOW_MAP_ID } from './engine/SnowMountainArena';
import {
  DEFAULT_SETTINGS,
  loadSimulatorSettings,
  saveSimulatorSettings,
  SimulatorSettings,
} from './types/settings';
import {
  createDefaultCustomization,
  getDefaultPaintHex,
  loadVehicleCustomization,
  saveVehicleCustomization,
  setActivePresetId,
  type VehicleCustomization,
} from './types/customization';

/** Vehicles removed from the game (filters stale saved selections / leftover public files). */
const REMOVED_CAR_RE = /dodge|demon|challenger|public-bmw-m4-f82|lamborghini|aventador|svj/i;

const GITHUB_CAR_OPTIONS: CarOption[] = GITHUB_CARS.map((g) => ({
  id: g.id,
  name: g.name,
  remoteUrls: g.remoteUrls,
  attribution: g.attribution,
}));

const CAMERA_MODES: { id: CameraMode; label: string }[] = [
  { id: 'chase', label: 'Chase' },
  { id: 'interior', label: 'Interior' },
  { id: 'hood', label: 'Hood' },
  { id: 'orbit', label: 'Orbit' },
  { id: 'bumper', label: 'Bumper' },
  { id: 'freecam', label: 'Free Cam' },
];

type ScreenState = 'menu' | 'maps' | 'cars' | 'showroom' | 'mods' | 'settings' | 'playing' | 'paused' | 'mapview';

interface LoadingState {
  title: string;
  step: string;
  pct: number;
}

// v3: portraits carry the paint hex they were shot with and are dropped
// when the car's paint no longer matches (a stale violet P1 portrait
// survived the Papaya Orange fix in the garage tile).
const STUDIO_PORTRAIT_CACHE_KEY = 'flexweb_studio_portraits_v3';

interface StudioPortraitEntry { dataUrl: string; paintHex: string }

function loadCachedStudioPortraits(): Record<string, string> {
  try {
    const raw = localStorage.getItem(STUDIO_PORTRAIT_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, StudioPortraitEntry>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [carId, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry.dataUrl !== 'string') continue;
      const paintHex = loadVehicleCustomization(carId, getDefaultPaintHex(carId)).paint.colorHex;
      if (entry.paintHex?.toLowerCase() === paintHex.toLowerCase()) out[carId] = entry.dataUrl;
    }
    return out;
  } catch {
    return {};
  }
}

export function App(): React.ReactElement {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<EngineCore | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const loadSeqRef = useRef(0);

  const [screen, setScreen] = useState<ScreenState>('menu');
  const [returnScreen, setReturnScreen] = useState<'menu' | 'paused'>('menu');
  const screenRef = useRef<ScreenState>('menu');
  screenRef.current = screen;

  const [settings, setSettings] = useState<SimulatorSettings>(() => loadSimulatorSettings());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [menuSlides, setMenuSlides] = useState<string[]>([]);
  const [carThumbs, setCarThumbs] = useState<Record<string, string>>(() => loadCachedStudioPortraits());
  const carThumbsRef = useRef(carThumbs);
  carThumbsRef.current = carThumbs;

  const initialCars: CarOption[] = [
    ...GITHUB_CAR_OPTIONS,
    ...discoverPublicCars()
      .filter((c) => !/bmw_m4_f82\.glb$/i.test(c.url) && !REMOVED_CAR_RE.test(c.url))
      .map((c) => ({ id: c.id, name: c.name, url: c.url, bytes: c.bytes })),
  ];
  const [carOptions, setCarOptions] = useState<CarOption[]>(initialCars);
  const [chosenCarId, setChosenCarId] = useState<string>(() => {
    const saved = getLastSelectedCarId();
    return saved && !saved.startsWith('builtin-') && !REMOVED_CAR_RE.test(saved) ? saved : GITHUB_CAR_OPTIONS[0].id;
  });
  const [activeCustomization, setActiveCustomization] = useState<VehicleCustomization>(() => {
    const saved = getLastSelectedCarId();
    const id = saved && !REMOVED_CAR_RE.test(saved) ? saved : GITHUB_CAR_OPTIONS[0].id;
    return loadVehicleCustomization(id, getDefaultPaintHex(id));
  });
  const [showroomMassKg, setShowroomMassKg] = useState<number>(1540);
  const [showroomBaseMassKg, setShowroomBaseMassKg] = useState<number>(1540);
  const [stats, setStats] = useState<EngineStats | null>(null);
  // Start with NO loading screen on Main Menu — only show after user selects/confirms a car
  const [loadingState, setLoadingState] = useState<LoadingState | null>(null);
  const [draggingFile, setDraggingFile] = useState(false);
  const [modMaps, setModMaps] = useState<SavedMapMetadata[]>([]);
  const [activeMapId, setActiveMapId] = useState<string>('stock-proving-ground');
  const [spawnedCarCount, setSpawnedCarCount] = useState<number>(0);
  const [carModStatus, setCarModStatus] = useState<string | null>(null);
  const [carModError, setCarModError] = useState<string | null>(null);
  const [mapModStatus, setMapModStatus] = useState<string | null>(null);
  const [mapModError, setMapModError] = useState<string | null>(null);

  const device = useDeviceProfile();
  const isPhone = device.deviceType === 'phone';
  const isPhonePortrait = isPhone && device.isPortrait;
  const pausedBeforePortraitRef = useRef<boolean | null>(null);
  const [diagCollapsed, setDiagCollapsed] = useState(() => device.deviceType === 'phone');
  const [touchEnabled, setTouchEnabled] = useState(
    () => device.isTouch || device.deviceType === 'phone' || device.deviceType === 'tablet',
  );
  const [touchPressed, setTouchPressed] = useState({ left: false, right: false, throttle: false, brake: false, handbrake: false });

  useEffect(() => {
    setTouchEnabled(device.isTouch || device.deviceType === 'phone' || device.deviceType === 'tablet');
    if (device.deviceType === 'phone') {
      setDiagCollapsed(true);
    }
  }, [device.deviceType, device.isTouch]);

  // Attempt native Screen Orientation API landscape lock on mobile phones
  useEffect(() => {
    if (!isPhone) return;
    const lockLandscape = () => {
      try {
        const ori = window.screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
        if (ori && typeof ori.lock === 'function') {
          void ori.lock('landscape').catch(() => { /* ignored on browsers requiring fullscreen */ });
        }
      } catch {
        // unsupported
      }
    };
    lockLandscape();
    window.addEventListener('pointerdown', lockLandscape, { once: true, passive: true });
    return () => window.removeEventListener('pointerdown', lockLandscape);
  }, [isPhone]);

  // Auto-pause simulation when a phone is held in portrait, resume when rotated to landscape
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;
    if (isPhonePortrait) {
      if (pausedBeforePortraitRef.current === null) {
        pausedBeforePortraitRef.current = eng.loop.paused;
      }
      eng.loop.paused = true;
    } else if (pausedBeforePortraitRef.current !== null) {
      eng.loop.paused = pausedBeforePortraitRef.current;
      pausedBeforePortraitRef.current = null;
    }
  }, [isPhonePortrait]);

  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement),
  );

  const enterFullscreen = () => {
    try {
      const el = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      if (!document.fullscreenElement) {
        if (typeof el.requestFullscreen === 'function') {
          void el.requestFullscreen({ navigationUI: 'hide' }).catch(() => {
            void el.requestFullscreen().catch(() => {});
          });
        } else if (typeof el.webkitRequestFullscreen === 'function') {
          el.webkitRequestFullscreen();
        }
      }
      const orient = window.screen?.orientation as unknown as { lock?: (mode: string) => Promise<void> } | undefined;
      if (orient && typeof orient.lock === 'function') {
        void orient.lock('landscape').catch(() => {});
      }
    } catch {
      // Ignore browser restrictions
    }
  };

  const toggleFullscreen = () => {
    try {
      if (document.fullscreenElement) {
        void document.exitFullscreen?.().catch(() => {});
      } else {
        enterFullscreen();
      }
    } catch {
      // Ignore browser restrictions
    }
  };

  useEffect(() => {
    const syncFullscreen = () =>
      setIsFullscreen(
        Boolean(
          document.fullscreenElement ??
            (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement,
        ),
      );
    syncFullscreen();
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    document.addEventListener('visibilitychange', syncFullscreen);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncFullscreen);
      document.removeEventListener('visibilitychange', syncFullscreen);
    };
  }, []);

  // Automatically enter fullscreen on Main Menu load (with seamless first-interaction fallback if browser requires a gesture)
  useEffect(() => {
    enterFullscreen();
    if (document.fullscreenElement) return;
    let triggered = false;
    const onFirstGesture = () => {
      if (triggered) return;
      triggered = true;
      enterFullscreen();
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('touchstart', onFirstGesture);
      window.removeEventListener('click', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });
    window.addEventListener('touchstart', onFirstGesture, { passive: true });
    window.addEventListener('click', onFirstGesture, { passive: true });
    window.addEventListener('keydown', onFirstGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('touchstart', onFirstGesture);
      window.removeEventListener('click', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
  }, []);

  const keyState = useRef({ up: false, down: false, left: false, right: false, space: false, e: false, q: false, shift: false, ctrl: false });
  const touchState = useRef({ left: false, right: false, throttle: false, brake: false, handbrake: false });

  const updateSettings = (next: SimulatorSettings) => {
    setSettings(next);
    saveSimulatorSettings(next);
    if (engineRef.current) {
      engineRef.current.applySettings(next);
      setHeadlightsOn(engineRef.current.getHeadlights());
    }
  };

  const analogTouchRef = useRef({ steer: 0, throttle: 0, brake: 0, handbrake: 0 });
  const wheelPtrRef = useRef<{ id: number; cx: number; cy: number; lastAngle: number; accumRad: number } | null>(null);
  const wheelAngleRadRef = useRef(0);
  const wheelReturnRafRef = useRef(0);
  const handbrakePtrRef = useRef<{ id: number; startY: number; maxTravel: number } | null>(null);
  const [analogUI, setAnalogUI] = useState({ steer: 0, throttle: 0, brake: 0 });
  const [handbrakePull, setHandbrakePull] = useState(0);

  const freeCamTouchRef = useRef({ fwd: 0, right: 0, up: false, down: false, fast: false });
  const freeCamStickPtrRef = useRef<{ id: number; cx: number; cy: number; maxR: number } | null>(null);
  const [freeCamTouchUI, setFreeCamTouchUI] = useState({ up: false, down: false, fast: false });

  const syncVehicleInputs = () => {
    const eng = engineRef.current;
    if (!eng) return;
    if (screenRef.current !== 'playing') {
      eng.vehicle.input.throttle = 0;
      eng.vehicle.input.brake = 0;
      eng.vehicle.input.steer = 0;
      eng.vehicle.input.handbrake = 0;
      eng.setFreeCamInput(0, 0, 0, false);
      return;
    }
    const k = keyState.current;
    if (eng.cameraMode === 'freecam') {
      eng.vehicle.input.throttle = 0;
      eng.vehicle.input.brake = 0;
      eng.vehicle.input.steer = 0;
      eng.vehicle.input.handbrake = 0;
      const fc = freeCamTouchRef.current;
      const keyFwd = (k.up ? 1 : 0) - (k.down ? 1 : 0);
      const keyRight = (k.right ? 1 : 0) - (k.left ? 1 : 0);
      const fwd = Math.abs(fc.fwd) > 0.02 ? fc.fwd : keyFwd;
      const right = Math.abs(fc.right) > 0.02 ? fc.right : keyRight;
      const up = (k.e || k.space || fc.up ? 1 : 0) - (k.q || k.ctrl || fc.down ? 1 : 0);
      eng.setFreeCamInput(fwd, right, up, k.shift || fc.fast);
      return;
    }
    eng.setFreeCamInput(0, 0, 0, false);
    const t = touchState.current;
    const a = analogTouchRef.current;
    const inp = eng.vehicle.input;
    inp.throttle = Math.max(k.up ? 1 : 0, t.throttle ? 1 : 0, a.throttle);
    inp.brake = Math.max(k.down ? 1 : 0, t.brake ? 1 : 0, a.brake);
    inp.handbrake = Math.max(k.space ? 1 : 0, t.handbrake ? 1 : 0, a.handbrake);
    const keySteer = (k.right || t.right ? 1 : 0) - (k.left || t.left ? 1 : 0);
    inp.steer = Math.abs(a.steer) > 0.01 ? a.steer : keySteer;
  };

  const saveStudioThumb = (carId: string, shot: string) => {
    if (!shot) return;
    setCarThumbs((prev) => ({ ...prev, [carId]: shot }));
    try {
      const raw = localStorage.getItem(STUDIO_PORTRAIT_CACHE_KEY);
      const entries = (raw ? JSON.parse(raw) : {}) as Record<string, StudioPortraitEntry>;
      entries[carId] = {
        dataUrl: shot,
        paintHex: loadVehicleCustomization(carId, getDefaultPaintHex(carId)).paint.colorHex,
      };
      localStorage.setItem(STUDIO_PORTRAIT_CACHE_KEY, JSON.stringify(entries));
    } catch {
      // Ignore storage quota errors
    }
  };

  const captureCarThumb = (carId: string) => {
    const eng = engineRef.current;
    if (!eng) return;
    window.setTimeout(() => {
      if (!engineRef.current || engineRef.current.activeCarId !== carId) return;
      const shot = engineRef.current.captureStudioPortrait(0.88);
      if (shot) saveStudioThumb(carId, shot);
    }, 80);
  };

  const inFlightSelectRef = useRef<{ carId: string; promise: Promise<void> } | null>(null);

  const handleSelectCar = async (opt: CarOption) => {
    const eng = engineRef.current;
    if (!eng) return;
    // Immediately yield any background thumbnail capture so car switching gets 100% bandwidth & CPU
    abortThumbnailCapture();
    setChosenCarId(opt.id);
    setLastSelectedCarId(opt.id);
    if (eng.activeCarId === opt.id && !inFlightSelectRef.current) {
      const cfg = loadVehicleCustomization(opt.id, getDefaultPaintHex(opt));
      setActiveCustomization(cfg);
      eng.applyVehicleCustomization(cfg, opt.id);
      setShowroomBaseMassKg(Math.round(eng.vehicle.baseTotalMass));
      setShowroomMassKg(eng.getVehicleMassKg());
      captureCarThumb(opt.id);
      return;
    }
    if (inFlightSelectRef.current?.carId === opt.id) {
      await inFlightSelectRef.current.promise;
      return;
    }
    const seq = ++loadSeqRef.current;
    const cleanName = opt.name.replace(/\s*\((public\/|Saved)\)$/i, '');
    setLoadingState({ title: cleanName, step: 'Loading', pct: 10 });
    const run = (async () => {
      try {
        await eng.selectCar(opt, (step, pct) => {
          if (seq === loadSeqRef.current) {
            setLoadingState({ title: cleanName, step, pct });
          }
        });
        if (seq === loadSeqRef.current) {
          eng.applySettings(settingsRef.current);
          setHeadlightsOn(eng.getHeadlights());
          setStats(eng.collectStats());
          const fallbackHex = getDefaultPaintHex(opt);
          const cfg = loadVehicleCustomization(opt.id, fallbackHex);
          setActiveCustomization(cfg);
          setShowroomBaseMassKg(Math.round(eng.vehicle.baseTotalMass));
          setShowroomMassKg(eng.getVehicleMassKg());
          const shot = eng.captureStudioPortrait(0.88);
          if (shot) saveStudioThumb(opt.id, shot);
        }
      } catch (err) {
        console.error('[FlexWeb] Car switch failed:', err);
        setChosenCarId(eng.activeCarId);
      } finally {
        if (inFlightSelectRef.current?.carId === opt.id) {
          inFlightSelectRef.current = null;
        }
        if (seq === loadSeqRef.current) {
          setLoadingState(null);
        }
      }
    })();
    inFlightSelectRef.current = { carId: opt.id, promise: run };
    await run;
  };

  // Sync Engine demo mode, showroom mode, overhead map zoom & pause state whenever screen changes
  useEffect(() => {
    const eng = engineRef.current;
    if (!eng) return;
    const inShowroom = screen === 'showroom';
    const inMenu =
      !inShowroom &&
      (screen === 'menu' ||
        screen === 'maps' ||
        (screen === 'cars' && returnScreen === 'menu') ||
        (screen === 'settings' && returnScreen === 'menu'));
    const isPausedOverlay =
      !inShowroom &&
      (screen === 'paused' ||
        (screen === 'cars' && returnScreen === 'paused') ||
        (screen === 'settings' && returnScreen === 'paused'));
    eng.setShowroomMode(inShowroom);
    eng.setMenuDemoMode(inMenu);
    eng.setOverheadMapMode(screen === 'mapview');
    eng.loop.paused = isPausedOverlay;
    if (screen === 'playing' || screen === 'mapview' || screen === 'showroom') {
      eng.loop.paused = false;
    }
    if (inShowroom) {
      setShowroomBaseMassKg(Math.round(eng.vehicle.baseTotalMass));
      setShowroomMassKg(eng.getVehicleMassKg());
    }
    if (screen !== 'playing') {
      keyState.current = { up: false, down: false, left: false, right: false, space: false, e: false, q: false, shift: false, ctrl: false };
      syncVehicleInputs();
    }
  }, [screen, returnScreen]);

  // Automatic background crash showcase across the updated 2 km Proving Ground.
  // The demo always drives the player's chosen car so the 3D model behind the
  // main menu matches the "ACTIVE CHASSIS" label immediately after a garage
  // change (variety comes from cycling crash zones, not from swapping cars).
  useEffect(() => {
    if (screen !== 'menu' && screen !== 'maps') return;
    let cancelled = false;
    let busy = false;
    let cycleIdx = 0;
    const chosen = carOptions.find((c) => c.id === chosenCarId) ?? GITHUB_CAR_OPTIONS[0];
    const demoCars: CarOption[] = [chosen];
    const demoZoneIds = ['wall', 'double-press', 'offset', 'pendulums', 'pole', 'mega-canyon', 'small-overlap'];

    let phase: 'idle' | 'running' = 'idle';
    let launchTime = 0;
    let impactedAt = 0;
    let settledSince = 0;
    let shotTaken = false;

    const runCrashCycle = async () => {
      const eng = engineRef.current;
      if (!eng || cancelled || busy || loadingState) return;
      busy = true;
      const startLoadSeq = loadSeqRef.current;
      try {
        const car = demoCars[cycleIdx % demoCars.length];
        const zid = demoZoneIds[cycleIdx % demoZoneIds.length];
        cycleIdx++;

        if (eng.activeMapId !== 'stock-proving-ground') {
          eng.restoreStockMap();
          setActiveMapId('stock-proving-ground');
        }

        if (car && eng.activeCarId !== car.id) {
          await eng.selectCar(car);
          if (cancelled || startLoadSeq !== loadSeqRef.current) return;
          if (screenRef.current !== 'menu' && screenRef.current !== 'maps') return;
          eng.applySettings(settingsRef.current);
          setHeadlightsOn(eng.getHeadlights());
          setStats(eng.collectStats());
        }

        // Capture pure-white underground studio front portrait if not yet cached
        if (car && !carThumbsRef.current[car.id]) {
          const portrait = eng.captureStudioPortrait(0.80);
          if (portrait) saveStudioThumb(car.id, portrait);
        }

        const zone = eng.arena.mapZones.find((z) => z.id === zid);
        if (zone) {
          eng.reset(zone.spawnX, zone.spawnZ, zone.yaw, zone.defaultSpeedKmh, Boolean(zone.lateral));
        } else {
          const preset = eng.arena.presets[0];
          if (preset) eng.launchPreset(preset);
        }
        launchTime = performance.now();
        impactedAt = 0;
        settledSince = 0;
        shotTaken = false;
        phase = 'running';
      } catch {
        // Keep background showcase resilient
        phase = 'idle';
      } finally {
        busy = false;
      }
    };

    const startTimer = window.setTimeout(() => { void runCrashCycle(); }, 450);
    // Poll every 350ms: switch cleanly to the next crash after impact + settle, never getting stuck
    const watcher = window.setInterval(() => {
      const eng = engineRef.current;
      if (!eng || cancelled || busy || loadingState) return;
      if (phase === 'idle') {
        void runCrashCycle();
        return;
      }

      const now = performance.now();
      const elapsed = now - launchTime;
      const tel = eng.vehicle.telemetry;
      const hasImpacted =
        tel.peakImpactKmh > 8 ||
        tel.brokenBeams > 0 ||
        tel.damage.front > 0.02 ||
        tel.damage.rear > 0.02 ||
        tel.damage.cabin > 0.02;

      if (hasImpacted && impactedAt === 0) {
        impactedAt = now;
      }

      // Capture arena thumbnail 0.8s after impact (with fluid leaks & steam)
      if (!shotTaken && hasImpacted && elapsed > 1600) {
        shotTaken = true;
        window.setTimeout(() => {
          if (cancelled || !engineRef.current) return;
          if (screenRef.current !== 'menu' && screenRef.current !== 'maps') return;
          const shot = engineRef.current.captureScreenshot(0.78);
          if (shot) {
            setMenuSlides((prev) => {
              const next = [...prev, shot];
              return next.length > 4 ? next.slice(next.length - 4) : next;
            });
          }
        }, 800);
      }

      // Advance when settled (< 6.5 km/h for 1.6s), OR 4.5s after impact, OR 12s max total
      const isSettled = hasImpacted && tel.speedKmh < 6.5 && elapsed > 2600;
      if (isSettled) {
        if (settledSince === 0) settledSince = now;
        if (now - settledSince >= 1600) {
          phase = 'idle';
          void runCrashCycle();
          return;
        }
      } else {
        settledSince = 0;
      }

      if ((impactedAt > 0 && now - impactedAt >= 4500) || elapsed >= 12000) {
        phase = 'idle';
        void runCrashCycle();
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
      window.clearInterval(watcher);
    };
  }, [screen, loadingState, chosenCarId, carOptions]);

  const [headlightsOn, setHeadlightsOn] = useState(false);
  const [camDrawerOpen, setCamDrawerOpen] = useState(false);
  const [cameraToast, setCameraToast] = useState<string | null>(null);
  const cameraToastTimerRef = useRef<number | null>(null);
  // Detachable-part HUD notifications: queue drained one at a time so a
  // multi-part crash shows each message briefly instead of spamming.
  const [partToast, setPartToast] = useState<string | null>(null);
  const partToastQueueRef = useRef<string[]>([]);
  const partToastSeqRef = useRef(0);
  const partToastTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const tel = stats?.telemetry;
    if (!tel || tel.partEventSeq === partToastSeqRef.current) return;
    const from = Math.max(partToastSeqRef.current, tel.partEventSeq - 4);
    for (let seq = from; seq < tel.partEventSeq; seq++) {
      const msg = tel.partEventRing[seq % 4];
      if (msg) partToastQueueRef.current.push(msg);
    }
    partToastSeqRef.current = tel.partEventSeq;
    if (partToastTimerRef.current === null) {
      const showNext = () => {
        const next = partToastQueueRef.current.shift();
        if (!next) { setPartToast(null); partToastTimerRef.current = null; return; }
        setPartToast(next);
        partToastTimerRef.current = window.setTimeout(showNext, 1600);
      };
      showNext();
    }
  }, [stats]);

  // Single entry point for camera changes (KeyC, Shift+C, CAM drawer):
  // applies the mode, syncs HUD stats immediately and shows the camera
  // name for 2 seconds.
  const changeCamera = (mode: CameraMode) => {
    const eng = engineRef.current;
    if (!eng) return;
    eng.setCameraMode(mode);
    setStats(eng.collectStats());
    const label = CAMERA_MODES.find((m) => m.id === mode)?.label ?? mode;
    setCameraToast(mode === 'freecam' ? 'Free Cam — WASD + drag to look' : label);
    if (cameraToastTimerRef.current !== null) window.clearTimeout(cameraToastTimerRef.current);
    cameraToastTimerRef.current = window.setTimeout(() => setCameraToast(null), 2000);
  };
  const clusterRef = useRef<MotorsportClusterHandle | null>(null);
  const wheelSvgRef = useRef<SVGSVGElement | null>(null);
  const brakeFaceRef = useRef<HTMLDivElement | null>(null);
  const brakePctRef = useRef<HTMLSpanElement | null>(null);
  const gasFaceRef = useRef<HTMLDivElement | null>(null);
  const gasPctRef = useRef<HTMLSpanElement | null>(null);
  const brakePtrIdRef = useRef<number | null>(null);
  const gasPtrIdRef = useRef<number | null>(null);
  const freeCamKnobRef = useRef<HTMLDivElement | null>(null);

  const updateFreeCamStick = (clientX: number, clientY: number) => {
    const ptr = freeCamStickPtrRef.current;
    if (!ptr) return;
    let dx = clientX - ptr.cx;
    let dy = clientY - ptr.cy;
    const dist = Math.hypot(dx, dy);
    if (dist > ptr.maxR && dist > 1e-4) {
      const s = ptr.maxR / dist;
      dx *= s;
      dy *= s;
    }
    const nx = dx / ptr.maxR;
    const ny = dy / ptr.maxR;
    freeCamTouchRef.current.right = Math.abs(nx) < 0.06 ? 0 : nx;
    freeCamTouchRef.current.fwd = Math.abs(ny) < 0.06 ? 0 : -ny;
    if (freeCamKnobRef.current) {
      freeCamKnobRef.current.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
    }
    syncVehicleInputs();
  };

  const resetFreeCamStick = () => {
    freeCamStickPtrRef.current = null;
    freeCamTouchRef.current.fwd = 0;
    freeCamTouchRef.current.right = 0;
    if (freeCamKnobRef.current) {
      freeCamKnobRef.current.style.transform = 'translate3d(0px, 0px, 0)';
    }
    syncVehicleInputs();
  };

  const setFreeCamBtn = (field: 'up' | 'down' | 'fast', val: boolean) => {
    freeCamTouchRef.current[field] = val;
    setFreeCamTouchUI({
      up: freeCamTouchRef.current.up,
      down: freeCamTouchRef.current.down,
      fast: freeCamTouchRef.current.fast,
    });
    syncVehicleInputs();
  };

  useEffect(() => {
    if (stats?.cameraMode !== 'freecam') {
      freeCamStickPtrRef.current = null;
      freeCamTouchRef.current = { fwd: 0, right: 0, up: false, down: false, fast: false };
      setFreeCamTouchUI({ up: false, down: false, fast: false });
      if (freeCamKnobRef.current) {
        freeCamKnobRef.current.style.transform = 'translate3d(0px, 0px, 0)';
      }
    }
  }, [stats?.cameraMode]);

  const applyPedalDepress = (el: HTMLDivElement | null, val: number) => {
    if (!el) return;
    const v = Math.max(0, Math.min(1, val));
    el.style.transform = `perspective(260px) rotateX(${(v * 28).toFixed(1)}deg) translateY(${(v * 8).toFixed(1)}px) scale(${(1 - v * 0.09).toFixed(3)})`;
    el.style.filter = `brightness(${(1 - v * 0.28).toFixed(2)}) drop-shadow(0 ${(10 - v * 8).toFixed(1)}px ${(14 - v * 10).toFixed(1)}px rgba(0, 0, 0, ${(0.62 - v * 0.24).toFixed(2)}))`;
  };

  // Boot 3D Engine & discover cars
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const bootSeq = ++loadSeqRef.current;
    const engine = new EngineCore(el, (s) => setStats(s));
    engine.onHudFrame = (tel, fps, dt) => {
      const mph = settingsRef.current.speedUnit === 'mph';
      clusterRef.current?.update(tel, fps, mph, dt);
    };
    engineRef.current = engine;
    (window as unknown as { __flexweb?: EngineCore }).__flexweb = engine;
    engine.applySettings(settings);
    setHeadlightsOn(engine.getHeadlights());
    engine.setMenuDemoMode(true);
    setStats(engine.collectStats());

    let disposed = false;
    void (async () => {
      const [discoveredRaw, savedMeta] = await Promise.all([
        fetchPublicCarsFromServer(),
        listSavedCarsMetadata(),
      ]);
      if (disposed || bootSeq !== loadSeqRef.current) return;

      const discovered = discoveredRaw.filter(
        (c) => !/bmw_m4_f82\.glb$/i.test(c.url) && !REMOVED_CAR_RE.test(c.url),
      );
      const publicIds = new Set(discovered.map((c) => c.id));
      const publicNames = new Set(discovered.map((c) => c.name.toLowerCase()));
      const savedOptions: CarOption[] = savedMeta
        .filter((m) => !publicIds.has(m.id) && !publicNames.has(m.name.toLowerCase()))
        .map((m) => ({
          id: m.id,
          name: `${m.name} (Saved)`,
          savedInDB: true,
          bytes: m.bytes,
        }));

      const allOptions: CarOption[] = [
        ...GITHUB_CAR_OPTIONS,
        ...discovered.map((c) => ({ id: c.id, name: c.name, url: c.url, bytes: c.bytes })),
        ...savedOptions,
      ];
      setCarOptions(allOptions);

      const lastId = getLastSelectedCarId();
      if (lastId && !lastId.startsWith('builtin-') && !REMOVED_CAR_RE.test(lastId)) {
        const restored = allOptions.find(
          (c) =>
            c.id === lastId ||
            c.id === `models/${lastId}` ||
            c.url === lastId ||
            c.url === `/models/${lastId}`,
        );
        if (restored) setChosenCarId(restored.id);
      }
    })();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      engine.unlockAudio();

      if (e.code === 'Escape') {
        if (screenRef.current === 'playing') {
          setScreen('paused');
        } else if (screenRef.current === 'paused' || screenRef.current === 'mapview') {
          setScreen('playing');
        } else if (
          screenRef.current === 'cars' ||
          screenRef.current === 'showroom' ||
          screenRef.current === 'settings' ||
          screenRef.current === 'maps'
        ) {
          setScreen(returnScreen);
        }
        return;
      }

      if (screenRef.current !== 'playing') return;
      const k = keyState.current;
      switch (e.code) {
        case 'KeyW':
        case 'ArrowUp':
          k.up = true; syncVehicleInputs(); break;
        case 'KeyS':
        case 'ArrowDown':
          k.down = true; syncVehicleInputs(); break;
        case 'KeyA':
        case 'ArrowLeft':
          k.left = true; syncVehicleInputs(); break;
        case 'KeyD':
        case 'ArrowRight':
          k.right = true; syncVehicleInputs(); break;
        case 'Space':
          e.preventDefault();
          k.space = true; syncVehicleInputs(); break;
        case 'KeyR':
          engine.respawn(); break;
        case 'KeyL':
          setHeadlightsOn(engine.toggleHeadlights()); break;
        case 'KeyN':
          setSettings((prev) => {
            const nextTod = (prev.timeOfDay ?? 'day') === 'night' ? 'day' : 'night';
            const next = { ...prev, timeOfDay: nextTod } as SimulatorSettings;
            saveSimulatorSettings(next);
            engine.applySettings(next);
            setHeadlightsOn(engine.getHeadlights());
            return next;
          });
          break;
        case 'KeyH':
          setSettings((prev) => {
            const next = { ...prev, showHud: !prev.showHud };
            saveSimulatorSettings(next);
            return next;
          });
          break;
        case 'KeyB':
          engine.setShowLattice(!engine.showLattice); break;
        case 'KeyX':
          engine.setBodyOpacity(engine.bodyOpacity < 0.99 ? 1.0 : 0.14); break;
        case 'KeyC': {
          if (e.shiftKey) {
            changeCamera(engine.cameraMode === 'freecam' ? 'chase' : 'freecam');
          } else {
            const idx = CAMERA_MODES.findIndex((m) => m.id === engine.cameraMode);
            changeCamera(CAMERA_MODES[(idx + 1) % CAMERA_MODES.length].id);
          }
          syncVehicleInputs();
          break;
        }
        case 'KeyT': {
          const cur = engine.loop.timeScale;
          engine.loop.timeScale = cur === 1 ? 0.25 : cur === 0.25 ? 0.1 : 1;
          break;
        }
        case 'KeyE':
          if (engine.cameraMode === 'freecam') { k.e = true; syncVehicleInputs(); }
          else engine.vehicle.shiftUp();
          break;
        case 'KeyQ':
          if (engine.cameraMode === 'freecam') { k.q = true; syncVehicleInputs(); }
          else engine.vehicle.shiftDown();
          break;
        case 'ShiftLeft':
        case 'ShiftRight':
          k.shift = true; syncVehicleInputs(); break;
        case 'ControlLeft':
        case 'ControlRight':
          k.ctrl = true; syncVehicleInputs(); break;
        case 'KeyP':
          setScreen('paused'); break;
        case 'KeyM':
          setScreen('mapview'); break;
        case 'Digit1':
        case 'Digit2':
        case 'Digit3':
        case 'Digit4':
        case 'Digit5':
        case 'Digit6':
        case 'Digit7':
        case 'Digit8':
        case 'Digit9': {
          const p = engine.arena.presets[Number(e.code.replace('Digit', '')) - 1];
          if (p) engine.launchPreset(p);
          break;
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const k = keyState.current;
      switch (e.code) {
        case 'KeyW':
        case 'ArrowUp':
          k.up = false; syncVehicleInputs(); break;
        case 'KeyS':
        case 'ArrowDown':
          k.down = false; syncVehicleInputs(); break;
        case 'KeyA':
        case 'ArrowLeft':
          k.left = false; syncVehicleInputs(); break;
        case 'KeyD':
        case 'ArrowRight':
          k.right = false; syncVehicleInputs(); break;
        case 'Space':
          k.space = false; syncVehicleInputs(); break;
        case 'KeyE':
          k.e = false; syncVehicleInputs(); break;
        case 'KeyQ':
          k.q = false; syncVehicleInputs(); break;
        case 'ShiftLeft':
        case 'ShiftRight':
          k.shift = false; syncVehicleInputs(); break;
        case 'ControlLeft':
        case 'ControlRight':
          k.ctrl = false; syncVehicleInputs(); break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      disposed = true;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const setTouch = (field: keyof typeof touchState.current, val: boolean) => {
    if (val) engineRef.current?.unlockAudio();
    touchState.current[field] = val;
    setTouchPressed({ ...touchState.current });
    syncVehicleInputs();
  };

  const handleFileUpload = async (file: File) => {
    const eng = engineRef.current;
    if (!eng) return;
    const seq = ++loadSeqRef.current;
    setLoadingState({ title: file.name, step: 'Importing 3D model…', pct: 12 });
    try {
      const rawBuffer = await file.arrayBuffer();
      const isZip = /\.zip$/i.test(file.name);
      const [idbSaved, persisted] = await Promise.all([
        saveCarBufferToDB(file.name, rawBuffer).catch(() => null),
        isZip ? Promise.resolve(null) : persistCarToPublicFolder(file, rawBuffer),
      ]);
      if (persisted) {
        const opt: CarOption = { id: persisted.id, name: persisted.name, url: persisted.url, bytes: persisted.bytes };
        setLastSelectedCarId(opt.id);
        setCarOptions((prev) => [...prev.filter((c) => c.id !== opt.id && (!idbSaved || c.id !== idbSaved.meta.id)), opt]);
        await eng.loadGLBFromLocalBuffer(opt, rawBuffer.slice(0), (step, pct) => {
          if (seq === loadSeqRef.current) setLoadingState({ title: persisted.name, step, pct });
        });
        captureCarThumb(opt.id);
      } else if (idbSaved) {
        const opt: CarOption = { id: idbSaved.meta.id, name: `${idbSaved.meta.name} (Saved)`, savedInDB: true, bytes: idbSaved.meta.bytes };
        setLastSelectedCarId(opt.id);
        setCarOptions((prev) => [...prev.filter((c) => c.id !== opt.id), opt]);
        await eng.loadGLBFromLocalBuffer(opt, idbSaved.buffer, (step, pct) => {
          if (seq === loadSeqRef.current) setLoadingState({ title: idbSaved.meta.name, step, pct });
        });
        captureCarThumb(opt.id);
      } else {
        const opt = await eng.loadCustomGLBFile(file, (step, pct) => {
          if (seq === loadSeqRef.current) setLoadingState({ title: file.name, step, pct });
        });
        setCarOptions((prev) => [...prev.filter((c) => c.id !== opt.id), opt]);
        captureCarThumb(opt.id);
      }
      if (seq === loadSeqRef.current) {
        eng.applySettings(settings);
        setStats(eng.collectStats());
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setTimeout(() => { if (seq === loadSeqRef.current) setLoadingState(null); }, 180);
      }
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDeleteSavedCar = async (opt: CarOption) => {
    await deleteSavedCarGLB(opt.id);
    const remaining = carOptions.filter((c) => c.id !== opt.id);
    setCarOptions(remaining);
    const eng = engineRef.current;
    if (eng && eng.activeCarId === opt.id) {
      await handleSelectCar(GITHUB_CAR_OPTIONS[0]);
    }
  };

  useEffect(() => {
    let alive = true;
    void (async () => {
      const [savedMaps, hostedMaps, hostedCars] = await Promise.all([
        listSavedMapsMetadata(),
        fetchHostedMapMods(),
        fetchHostedCarMods(),
      ]);
      if (!alive) return;
      const mapById = new Map<string, SavedMapMetadata>();
      for (const hm of hostedMaps) mapById.set(hm.id, hm);
      for (const sm of savedMaps) mapById.set(sm.id, sm);
      setModMaps(Array.from(mapById.values()));

      if (hostedCars.length > 0) {
        setCarOptions((prev) => {
          const existing = new Set(prev.map((c) => c.id));
          const added: CarOption[] = hostedCars
            .filter((hc) => !existing.has(hc.id))
            .map((hc) => ({ id: hc.id, name: hc.name, url: hc.url, bytes: hc.bytes }));
          return added.length > 0 ? [...prev, ...added] : prev;
        });
      }
    })();
    return () => { alive = false; };
  }, []);

  const handleImportCarMod = async (file: File) => {
    setCarModError(null);
    const err = validateModFile(file, 'car');
    if (err) {
      setCarModError(err);
      return;
    }
    const eng = engineRef.current;
    if (!eng) return;
    setCarModStatus(`Importing ${file.name}...`);
    try {
      const { meta } = await saveUploadedCarGLB(file);
      const opt: CarOption = { id: meta.id, name: meta.name, bytes: meta.bytes, savedInDB: true };
      setCarOptions((prev) => [...prev.filter((c) => c.id !== opt.id), opt]);
      setCarModStatus(`Building soft-body chassis for ${meta.name}...`);
      await eng.selectCar(opt, (step, pct) => {
        setCarModStatus(`${step} (${Math.round(pct)}%)`);
      });
      setChosenCarId(opt.id);
      setLastSelectedCarId(opt.id);
      captureCarThumb(opt.id);
      eng.applySettings(settingsRef.current);
      setStats(eng.collectStats());
      setCarModStatus(`Loaded car mod: ${meta.name}`);
      setTimeout(() => setCarModStatus(null), 3200);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to import car mod file.';
      setCarModStatus(null);
      setCarModError(msg);
    }
  };

  const handleSelectStockMap = () => {
    const eng = engineRef.current;
    if (!eng) return;
    setMapModError(null);
    setMapModStatus('Restoring stock Proving Ground...');
    eng.restoreStockMap();
    setActiveMapId('stock-proving-ground');
    eng.recenterMap(false);
    setMapModStatus('Stock Proving Ground active');
    setTimeout(() => setMapModStatus(null), 2200);
  };

  const handleSelectModMap = async (map: SavedMapMetadata) => {
    const eng = engineRef.current;
    if (!eng) return;
    setMapModError(null);
    setMapModStatus(`Loading map mod: ${map.name}...`);
    try {
      if (map.url) {
        await eng.loadCustomMapFromUrl(map.id, map.name, map.url, (step, pct) => {
          setMapModStatus(`${step} (${Math.round(pct)}%)`);
        });
      } else {
        const buf = await loadSavedMapBuffer(map.id);
        if (!buf) {
          throw new Error(`Could not read saved map "${map.name}" from browser storage.`);
        }
        await eng.loadCustomMapFromBuffer(map.id, map.name, buf, (step, pct) => {
          setMapModStatus(`${step} (${Math.round(pct)}%)`);
        });
      }
      setActiveMapId(map.id);
      eng.recenterMap(true);
      setMapModStatus(`Loaded map mod: ${map.name}`);
      setTimeout(() => setMapModStatus(null), 2600);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to load custom map mod.';
      setMapModStatus(null);
      setMapModError(msg);
    }
  };

  const handleImportMapMod = async (file: File) => {
    setMapModError(null);
    const err = validateModFile(file, 'map');
    if (err) {
      setMapModError(err);
      return;
    }
    const eng = engineRef.current;
    if (!eng) return;
    setMapModStatus(`Importing ${file.name}...`);
    try {
      const { meta, buffer } = await saveUploadedMapGLB(file);
      setModMaps((prev) => [...prev.filter((m) => m.id !== meta.id), meta]);
      await eng.loadCustomMapFromBuffer(meta.id, meta.name, buffer, (step, pct) => {
        setMapModStatus(`${step} (${Math.round(pct)}%)`);
      });
      setActiveMapId(meta.id);
      eng.recenterMap(true);
      setMapModStatus(`Loaded map mod: ${meta.name}`);
      setTimeout(() => setMapModStatus(null), 2800);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to import custom map mod.';
      setMapModStatus(null);
      setMapModError(msg);
    }
  };

  const handleDeleteModMap = async (map: SavedMapMetadata) => {
    await deleteSavedMapGLB(map.id);
    setModMaps((prev) => prev.filter((m) => m.id !== map.id));
    if (activeMapId === map.id) {
      handleSelectStockMap();
    }
  };

  const openShowroom = async (explicitCar?: CarOption, fromScreen?: 'menu' | 'paused') => {
    const origin = fromScreen ?? (screenRef.current === 'paused' ? 'paused' : 'menu');
    setReturnScreen(origin);
    const eng = engineRef.current;
    const targetCar =
      explicitCar ??
      carOptions.find((c) => c.id === chosenCarId) ??
      GITHUB_CAR_OPTIONS[0];
    eng?.unlockAudio();
    if (eng && targetCar && eng.activeCarId !== targetCar.id) {
      await handleSelectCar(targetCar);
    }
    if (targetCar) {
      const fallbackHex = getDefaultPaintHex(targetCar);
      const cfg = loadVehicleCustomization(targetCar.id, fallbackHex);
      setActiveCustomization(cfg);
      if (eng) {
        eng.applyVehicleCustomization(cfg, targetCar.id);
        setShowroomBaseMassKg(Math.round(eng.vehicle.baseTotalMass));
        setShowroomMassKg(eng.getVehicleMassKg());
      }
    }
    setScreen('showroom');
  };

  const handleCustomizationChange = (next: VehicleCustomization) => {
    const eng = engineRef.current;
    const carId = eng?.activeCarId || chosenCarId;
    setActiveCustomization(next);
    saveVehicleCustomization(carId, next);
    if (eng) {
      eng.applyVehicleCustomization(next, carId);
      setShowroomMassKg(eng.getVehicleMassKg());
    }
  };

  const handleResetCustomization = () => {
    const eng = engineRef.current;
    const carId = eng?.activeCarId || chosenCarId;
    const target = carOptions.find((c) => c.id === carId);
    const fallbackHex = target ? getDefaultPaintHex(target) : '#8e969d';
    setActivePresetId(carId, null);
    handleCustomizationChange(createDefaultCustomization(fallbackHex));
  };

  const launchArenaPlay = async (explicitCar?: CarOption, forceStock = false) => {
    const eng = engineRef.current;
    const targetCar =
      explicitCar ??
      carOptions.find((c) => c.id === chosenCarId) ??
      GITHUB_CAR_OPTIONS[0];
    if (eng && targetCar && eng.activeCarId !== targetCar.id) {
      await handleSelectCar(targetCar);
    }
    if (eng) {
      eng.unlockAudio();
      if (forceStock && eng.activeMapId !== 'stock-proving-ground') {
        eng.restoreStockMap();
        setActiveMapId('stock-proving-ground');
      }
      eng.setShowroomMode(false);
      eng.setMenuDemoMode(false);
      eng.setOverheadMapMode(false);
      eng.loop.paused = false;
      eng.loop.timeScale = 1.0;
      eng.reset(0, 0, 0, 0);
    }
    setScreen('playing');
  };

  const launchSnowPlay = async (explicitCar?: CarOption) => {
    const eng = engineRef.current;
    const targetCar =
      explicitCar ??
      carOptions.find((c) => c.id === chosenCarId) ??
      GITHUB_CAR_OPTIONS[0];
    if (eng && targetCar && eng.activeCarId !== targetCar.id) {
      await handleSelectCar(targetCar);
    }
    if (eng) {
      eng.unlockAudio();
      if (eng.activeMapId !== SNOW_MAP_ID) {
        eng.loadSnowValley();
        setActiveMapId(SNOW_MAP_ID);
      }
      eng.setShowroomMode(false);
      eng.setMenuDemoMode(false);
      eng.setOverheadMapMode(false);
      eng.loop.paused = false;
      eng.loop.timeScale = 1.0;
    }
    setScreen('playing');
  };

  const launchModMapPlay = async (map: SavedMapMetadata) => {
    const eng = engineRef.current;
    const targetCar =
      carOptions.find((c) => c.id === chosenCarId) ??
      GITHUB_CAR_OPTIONS[0];
    if (eng && targetCar && eng.activeCarId !== targetCar.id) {
      await handleSelectCar(targetCar);
    }
    await handleSelectModMap(map);
    if (eng && eng.activeMapId === map.id) {
      eng.unlockAudio();
      eng.setMenuDemoMode(false);
      eng.setOverheadMapMode(false);
      eng.loop.paused = false;
      eng.loop.timeScale = 1.0;
      setScreen('playing');
    }
  };

  const handleTeleportToZone = (zone: ArenaMapZone) => {
    const eng = engineRef.current;
    if (eng) {
      eng.unlockAudio();
      eng.setOverheadMapMode(false);
      eng.loop.paused = false;
      eng.loop.timeScale = 1.0;
      eng.reset(zone.teleportX, zone.teleportZ, zone.yaw, 0, false);
    }
    setScreen('playing');
  };

  const handleLaunchCrashZone = (zone: ArenaMapZone, speedKmh: number) => {
    const eng = engineRef.current;
    if (eng) {
      eng.unlockAudio();
      eng.setOverheadMapMode(false);
      eng.loop.paused = false;
      eng.loop.timeScale = 1.0;
      eng.reset(zone.spawnX, zone.spawnZ, zone.yaw, speedKmh, Boolean(zone.lateral));
    }
    setScreen('playing');
  };

  const t = stats?.telemetry;
  const chosenCar = carOptions.find((c) => c.id === chosenCarId) ?? carOptions[0];
  const speedUnitLabel = settings.speedUnit === 'mph' ? 'mph' : 'km/h';

  return (
    <div
      className="app-shell"
      onDragOver={(e) => { e.preventDefault(); setDraggingFile(true); }}
      onDragLeave={() => setDraggingFile(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDraggingFile(false);
        const f = e.dataTransfer.files?.[0];
        if (f && /\.(glb|gltf|zip)$/i.test(f.name)) void handleFileUpload(f);
      }}
    >
      <div id="viewport-canvas" ref={viewportRef} className="viewport-canvas" />

      <input
        ref={fileInputRef}
        type="file"
        accept=".glb,.gltf,.zip"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFileUpload(f);
        }}
      />

      {draggingFile && (
        <div className="drop-banner">Drop a .GLB / .GLTF / .ZIP 3D vehicle file to import</div>
      )}

      {loadingState && (
        <div className="loading-overlay fx-load-overlay" role="status" aria-live="polite">
          <div className="fx-load-card">
            <div className="fx-load-head">
              <span className="fx-load-eyebrow">DOWNLOADING ASSETS</span>
              <span className="fx-load-pct">{Math.max(0, Math.min(100, Math.round(loadingState.pct)))}%</span>
            </div>
            <div className="fx-load-track" aria-hidden="true">
              <div
                className="fx-load-fill"
                style={{ width: `${Math.max(4, Math.min(100, Math.round(loadingState.pct)))}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* ---------------- 1. Full-Screen BeamNG Main Menu & Map Selector ---------------- */}
      {(screen === 'menu' || screen === 'maps') && (
        <MainMenu
          mode={screen === 'maps' ? 'maps' : 'home'}
          slides={menuSlides}
          activeCarName={chosenCar?.name.replace(/\s*\((public\/|Saved)\)$/i, '') ?? 'Bavaria K4 GT'}
          fps={stats?.fps ?? 60}
          modMaps={modMaps}
          onPlay={() => {
            engineRef.current?.unlockAudio();
            setScreen('maps');
          }}
          onOpenCars={() => { engineRef.current?.unlockAudio(); setReturnScreen('menu'); setScreen('cars'); }}
          onOpenMods={() => { engineRef.current?.unlockAudio(); setReturnScreen('menu'); setScreen('mods'); }}
          onOpenSettings={() => { engineRef.current?.unlockAudio(); setReturnScreen('menu'); setScreen('settings'); }}
          onBackHome={() => setScreen('menu')}
          onLaunchArena={() => { void launchArenaPlay(undefined, true); }}
          onLaunchSnow={() => { void launchSnowPlay(); }}
          onLaunchModMap={(m) => { void launchModMapPlay(m); }}
        />
      )}

      {/* ---------------- 1b. Main Menu Mods Manager (Cars & Maps) ---------------- */}
      {screen === 'mods' && (
        <ModsModal
          modCars={carOptions.filter((c) => Boolean(c.savedInDB || c.id.startsWith('hosted-car-')))}
          modMaps={modMaps}
          activeCarId={engineRef.current?.activeCarId || chosenCarId}
          activeMapId={activeMapId}
          carThumbs={carThumbs}
          carModStatus={carModStatus}
          carModError={carModError}
          mapModStatus={mapModStatus}
          mapModError={mapModError}
          onImportCarMod={handleImportCarMod}
          onSelectAndPlayCar={async (car) => {
            setChosenCarId(car.id);
            setLastSelectedCarId(car.id);
            await launchArenaPlay(car);
          }}
          onDeleteCarMod={handleDeleteSavedCar}
          onImportMapMod={handleImportMapMod}
          onPlayMapMod={launchModMapPlay}
          onDeleteMapMod={handleDeleteModMap}
          onClose={() => setScreen('menu')}
        />
      )}

      {/* ---------------- 2. Pro BeamNG Car Selector Modal ---------------- */}
      {screen === 'cars' && (
        <CarSelectorModal
          cars={carOptions}
          activeCarId={engineRef.current?.activeCarId || chosenCarId}
          carThumbs={carThumbs}
          onSelectCar={handleSelectCar}
          onPickPaint={(car, hex) => {
            const eng = engineRef.current;
            if (!eng) return;
            eng.setPaintColor(hex, car.id);
            const hexStr = `#${hex.toString(16).padStart(6, '0')}`;
            const cur = loadVehicleCustomization(car.id, hexStr);
            const next: VehicleCustomization = {
              ...cur,
              paint: { ...cur.paint, colorHex: hexStr },
            };
            saveVehicleCustomization(car.id, next);
            if (car.id === (eng.activeCarId || chosenCarId)) {
              setActiveCustomization(next);
            }
          }}
          onSelectConfig={(car, cfg, presetId) => {
            const eng = engineRef.current;
            setActivePresetId(car.id, presetId);
            saveVehicleCustomization(car.id, cfg);
            if (eng) {
              eng.applyVehicleCustomization(cfg, car.id);
              if (car.id === eng.activeCarId) {
                setShowroomMassKg(eng.getVehicleMassKg());
              }
            }
            if (car.id === (eng?.activeCarId || chosenCarId)) {
              setActiveCustomization(cfg);
            }
          }}
          onDeleteSavedCar={(opt) => void handleDeleteSavedCar(opt)}
          confirmLabel={returnScreen === 'paused' ? 'Resume with This Vehicle' : 'Select'}
          onConfirmPlay={(car) => {
            if (returnScreen === 'menu') {
              setChosenCarId(car.id);
              setLastSelectedCarId(car.id);
              setScreen('menu');
            } else {
              void launchArenaPlay(car);
            }
          }}
          onSpawnAdditionalCar={
            returnScreen === 'paused'
              ? async (car) => {
                  const eng = engineRef.current;
                  if (!eng) return;
                  const count = await eng.spawnAdditionalCar(car);
                  setSpawnedCarCount(count);
                  eng.loop.paused = false;
                  setScreen('playing');
                }
              : undefined
          }
          spawnedCarCount={spawnedCarCount}
          onClearSpawnedCars={() => {
            engineRef.current?.clearSpawnedCars();
            setSpawnedCarCount(0);
          }}
          onCustomizeCar={(car) => {
            setChosenCarId(car.id);
            setLastSelectedCarId(car.id);
            void openShowroom(car, returnScreen);
          }}
          onClose={() => setScreen(returnScreen)}
        />
      )}

      {/* ---------------- 2b. Live 3D Car Showroom & Customization ---------------- */}
      {screen === 'showroom' && (
        <CarShowroom
          carId={engineRef.current?.activeCarId || chosenCarId}
          carName={chosenCar?.name.replace(/\s*\((public\/|Saved)\)$/i, '') ?? 'Bavaria K4 GT'}
          baseMassKg={showroomBaseMassKg}
          currentMassKg={showroomMassKg}
          fps={stats?.fps ?? 60}
          customization={activeCustomization}
          onChange={handleCustomizationChange}
          onResetStock={handleResetCustomization}
          onCaptureThumbnail={() => engineRef.current?.captureConfigThumbnail(0.78) ?? ''}
          onSyncVinylGizmo={(state, cbs) => engineRef.current?.setShowroomVinylGizmo(state, cbs)}
          onFocusCamera={(focus) => engineRef.current?.setShowroomCameraFocus(focus)}
          onResetCamera={() => engineRef.current?.resetShowroomCamera()}
          onToggleAutoRotate={(enabled) => engineRef.current?.setShowroomAutoRotate(enabled)}
          onTestBounce={() => engineRef.current?.triggerShowroomBounce()}
          onOpenGarage={() => setScreen('cars')}
          onBack={() => setScreen(returnScreen)}
          onDrive={() => { void launchArenaPlay(); }}
        />
      )}

      {/* ---------------- 3. Pro Categorized Settings Modal ---------------- */}
      {screen === 'settings' && (
        <SettingsModal
          settings={settings}
          deviceLabel={device.label}
          onChange={updateSettings}
          onResetDefaults={() => updateSettings({ ...DEFAULT_SETTINGS })}
          onClose={() => setScreen(returnScreen)}
        />
      )}

      {/* ---------------- 4. Clean Pause Menu Overlay (Esc) ---------------- */}
      {screen === 'paused' && (
        <PauseMenu
          touchEnabled={touchEnabled}
          onContinue={() => setScreen('playing')}
          onOpenMap={() => setScreen('mapview')}
          onOpenCars={() => { setReturnScreen('paused'); setScreen('cars'); }}
          onOpenSettings={() => { setReturnScreen('paused'); setScreen('settings'); }}
          onToggleTouch={() => setTouchEnabled((v) => !v)}
          onMainMenu={() => {
            if (engineRef.current && engineRef.current.activeMapId !== 'stock-proving-ground') {
              engineRef.current.restoreStockMap();
              setActiveMapId('stock-proving-ground');
            }
            setScreen('menu');
          }}
        />
      )}

      {/* ---------------- 4b. Zoomed-Out Interactive Overhead Arena Map ---------------- */}
      {screen === 'mapview' && (
        <ArenaMapOverlay
          engine={engineRef.current}
          speedUnit={settings.speedUnit}
          onTeleport={handleTeleportToZone}
          onLaunchCrash={handleLaunchCrashZone}
          onClose={() => setScreen('playing')}
        />
      )}

      {/* ---------------- 5. Ultra-Clean In-Game Minimalist HUD ---------------- */}
      {screen === 'playing' && (
        <>
          {/* Top-left: Brushed-Steel & Carbon-Fiber FLEXWEB Game Header */}
          <header className="fx-metal-header" aria-label="Game Controls Header">
            <div className="fx-metal-topbar">
              <span className="fx-metal-brand">FLEXWEB</span>
              <div className="fx-metal-sheen" />
            </div>

            <div className="fx-metal-tray">
              <button
                id="pause-menu-btn"
                type="button"
                className="fx-alu-btn"
                title="Pause (Esc)"
                onClick={() => setScreen('paused')}
              >
                <svg viewBox="0 0 16 16" className="fx-alu-ico" aria-hidden="true">
                  <rect x="3" y="2.5" width="3.5" height="11" rx="0.8" fill="currentColor" />
                  <rect x="9.5" y="2.5" width="3.5" height="11" rx="0.8" fill="currentColor" />
                </svg>
                <span>PAUSE</span>
              </button>

              {settings.showHud && (
                <>
                  <button
                    id="quick-map-btn"
                    type="button"
                    className="fx-alu-btn"
                    title="Arena Map (M)"
                    onClick={() => setScreen('mapview')}
                  >
                    <svg viewBox="0 0 16 16" className="fx-alu-ico" aria-hidden="true">
                      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
                      <ellipse cx="8" cy="8" rx="2.7" ry="6" fill="none" stroke="currentColor" strokeWidth="1.2" />
                      <line x1="2.2" y1="8" x2="13.8" y2="8" stroke="currentColor" strokeWidth="1.2" />
                    </svg>
                    <span>MAP</span>
                  </button>

                  <button
                    id="cam-drawer-btn"
                    type="button"
                    className={`fx-alu-btn ${camDrawerOpen ? 'active' : ''}`}
                    title={`Camera: ${stats?.cameraMode ?? 'chase'} (C)`}
                    onClick={() => setCamDrawerOpen((v) => !v)}
                  >
                    <svg viewBox="0 0 18 16" className="fx-alu-ico" aria-hidden="true">
                      <rect x="1.5" y="4" width="10.5" height="8" rx="1.6" fill="currentColor" />
                      <polygon points="12.5,6.2 16.5,3.8 16.5,12.2 12.5,9.8" fill="currentColor" />
                    </svg>
                    <span>CAM</span>
                    <span className="fx-alu-caret">{camDrawerOpen ? '▴' : '▾'}</span>
                  </button>

                  <button
                    id="toggle-xray-btn"
                    type="button"
                    className={`fx-alu-btn ${(stats?.bodyOpacity ?? 1) < 0.99 ? 'active' : ''}`}
                    title="X-Ray Chassis, Engine & Suspension View (X)"
                    onClick={() => {
                      const eng = engineRef.current;
                      if (!eng) return;
                      eng.setBodyOpacity(eng.bodyOpacity < 0.99 ? 1.0 : 0.14);
                    }}
                  >
                    <svg viewBox="0 0 16 16" className="fx-alu-ico" aria-hidden="true">
                      <rect x="2" y="3" width="12" height="10" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
                      <line x1="5" y1="6.5" x2="11" y2="6.5" stroke="currentColor" strokeWidth="1.4" />
                      <line x1="5" y1="9.5" x2="11" y2="9.5" stroke="currentColor" strokeWidth="1.4" />
                      <line x1="8" y1="4.8" x2="8" y2="11.2" stroke="currentColor" strokeWidth="1.4" />
                    </svg>
                    <span>X-RAY</span>
                  </button>

                  <button
                    id="toggle-nodes-btn"
                    type="button"
                    className={`fx-alu-btn ${stats?.showLattice ? 'active' : ''}`}
                    title="Show JBeam Nodes & Beams (B)"
                    onClick={() => {
                      const eng = engineRef.current;
                      if (!eng) return;
                      eng.setShowLattice(!eng.showLattice);
                    }}
                  >
                    <svg viewBox="0 0 16 16" className="fx-alu-ico" aria-hidden="true">
                      <line x1="8" y1="3.5" x2="3.5" y2="12" stroke="currentColor" strokeWidth="1.6" />
                      <line x1="8" y1="3.5" x2="12.5" y2="12" stroke="currentColor" strokeWidth="1.6" />
                      <circle cx="8" cy="3.5" r="2.1" fill="currentColor" />
                      <circle cx="3.5" cy="12" r="2.1" fill="currentColor" />
                      <circle cx="12.5" cy="12" r="2.1" fill="currentColor" />
                    </svg>
                    <span>NODES</span>
                  </button>

                  <button
                    id="toggle-fullscreen-btn"
                    type="button"
                    className={`fx-alu-btn ${isFullscreen ? 'active' : ''}`}
                    title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
                    onClick={toggleFullscreen}
                  >
                    <svg viewBox="0 0 16 16" className="fx-alu-ico" aria-hidden="true">
                      <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span>{isPhone ? 'FULL' : 'FULL SCREEN'}</span>
                  </button>

                  <button
                    id="reset-vehicle-btn"
                    type="button"
                    className="fx-alu-btn"
                    title="Respawn Vehicle (R)"
                    onClick={() => engineRef.current?.respawn()}
                  >
                    <svg viewBox="0 0 16 16" className="fx-alu-ico" aria-hidden="true">
                      <path d="M13 8a5 5 0 1 1-1.4-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                      <polygon points="13.8,2.2 13.8,6.2 9.8,6.2" fill="currentColor" />
                    </svg>
                    <span>RESPAWN</span>
                  </button>

                  <button
                    id="repair-vehicle-btn"
                    type="button"
                    className="fx-alu-btn"
                    title="Repair in Place"
                    onClick={() => engineRef.current?.repairInPlace()}
                  >
                    <svg viewBox="0 0 16 16" className="fx-alu-ico" aria-hidden="true">
                      <path d="M10.8 2.4a3.3 3.3 0 0 0-3.9 4.2L2.6 10.9a1.4 1.4 0 0 0 2 2l4.3-4.3a3.3 3.3 0 0 0 4.2-3.9l-2 2-1.6-.4-.4-1.6 1.7-2.3z" fill="currentColor" />
                    </svg>
                    <span>REPAIR</span>
                  </button>

                  <button
                    id="toggle-headlights-btn"
                    type="button"
                    className={`fx-alu-btn compact ${headlightsOn ? 'active' : ''}`}
                    title="Headlights (L)"
                    onClick={() => {
                      const eng = engineRef.current;
                      if (!eng) return;
                      setHeadlightsOn(eng.toggleHeadlights());
                    }}
                  >
                    <span>{headlightsOn ? 'LIGHTS ON' : 'LIGHTS'}</span>
                  </button>

                  <button
                    type="button"
                    className={`fx-alu-btn compact ${stats?.timeScale === 0.25 ? 'active' : ''}`}
                    title="Slow Motion (T)"
                    onClick={() => {
                      const eng = engineRef.current;
                      if (!eng) return;
                      eng.loop.timeScale = eng.loop.timeScale === 1 ? 0.25 : 1;
                    }}
                  >
                    <span>{stats?.timeScale === 0.25 ? '0.25×' : '1×'}</span>
                  </button>

                  <button
                    type="button"
                    className={`fx-hud-pill ${stats?.replay?.active ? 'active' : ''}`}
                    title={
                      stats?.replay?.active
                        ? 'Return to live driving'
                        : stats?.replay?.canReplay
                          ? 'Instant Crash Replay (slow-motion timeline)'
                          : 'Replay unavailable — drive or crash first to record one (changing car clears the previous recording)'
                    }
                    disabled={!stats?.replay?.active && !stats?.replay?.canReplay}
                    onClick={() => {
                      const eng = engineRef.current;
                      if (!eng) return;
                      if (eng.replay.active) eng.exitReplay();
                      else eng.enterReplay();
                    }}
                  >
                    <span>{stats?.replay?.active ? 'LIVE' : 'REPLAY'}</span>
                  </button>
                </>
              )}
            </div>

            {/* Camera Modes Dropdown Drawer */}
            {settings.showHud && camDrawerOpen && (
              <div className="fx-cam-drawer" role="menu" aria-label="Camera Modes">
                {CAMERA_MODES.map((m) => {
                  const isActive = (stats?.cameraMode ?? 'chase') === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="menuitem"
                      className={`fx-cam-item ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        changeCamera(m.id);
                        setCamDrawerOpen(false);
                      }}
                    >
                      <span>{m.label}</span>
                      {isActive && <span className="fx-cam-dot" />}
                    </button>
                  );
                })}
              </div>
            )}
          </header>

          {cameraToast && (
            <div className="fx-camera-toast" role="status" aria-live="polite">
              {cameraToast}
            </div>
          )}

          {partToast && (
            <div className="fx-part-toast" role="status" aria-live="polite">
              {partToast}
            </div>
          )}

          {/* Instant Crash Replay Timeline Bar */}
          {stats?.replay?.active && (
            <div className="fx-replay-bar" role="region" aria-label="Replay Controls">
              <div className="fx-replay-top">
                <span className="fx-replay-badge">REPLAY</span>
                <button
                  type="button"
                  className="fx-replay-btn"
                  onClick={() => engineRef.current?.setReplayPlaying(!stats.replay.playing)}
                >
                  {stats.replay.playing ? 'PAUSE' : 'PLAY'}
                </button>
                <div className="fx-replay-speeds">
                  {[0.25, 0.5, 1, 2].map((spd) => (
                    <button
                      key={spd}
                      type="button"
                      className={`fx-replay-spd ${stats.replay.speed === spd ? 'active' : ''}`}
                      onClick={() => engineRef.current?.setReplaySpeed(spd)}
                    >
                      {spd}×
                    </button>
                  ))}
                </div>
                <span className="fx-replay-time">
                  {stats.replay.currentSec.toFixed(1)}s / {stats.replay.durationSec.toFixed(1)}s
                </span>
                <button
                  type="button"
                  className="fx-replay-exit"
                  onClick={() => engineRef.current?.exitReplay()}
                >
                  EXIT
                </button>
              </div>
              <input
                type="range"
                className="fx-replay-scrubber"
                aria-label="Replay Timeline"
                min={0}
                max={1000}
                value={Math.round(stats.replay.progress * 1000)}
                onChange={(e) => {
                  engineRef.current?.setReplayPlaying(false);
                  engineRef.current?.seekReplay(Number(e.target.value) / 1000);
                }}
              />
            </div>
          )}

          {/* Bottom-Center: Side-Oriented Horizontal Vehicle Diagnostics + Live Breakage Alerts ABOVE */}
          {settings.showHud && settings.showDiagnostics && !stats?.replay?.active && (
            <aside className="diag-bottom-center">
              <VehicleDiagnostics
                telemetry={t}
                collapsed={diagCollapsed}
                onToggle={() => setDiagCollapsed((v) => !v)}
              />
            </aside>
          )}

          {/* Free Cam Touch Controls (Virtual Joystick + UP/DOWN/FAST) */}
          {settings.showHud && touchEnabled && !stats?.replay?.active && stats?.cameraMode === 'freecam' && (
            <div className="touch-layer freecam-touch-layer">
              {/* Left: 360° Analog Flight Joystick */}
              <div className="touch-pad-group">
                <div
                  id="touch-freecam-joystick"
                  className="freecam-joystick-base"
                  role="application"
                  aria-label="Free Cam Movement Joystick"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    engineRef.current?.unlockAudio();
                    const rect = e.currentTarget.getBoundingClientRect();
                    freeCamStickPtrRef.current = {
                      id: e.pointerId,
                      cx: rect.left + rect.width * 0.5,
                      cy: rect.top + rect.height * 0.5,
                      maxR: Math.max(24, rect.width * 0.36),
                    };
                    updateFreeCamStick(e.clientX, e.clientY);
                  }}
                  onPointerMove={(e) => {
                    if (!freeCamStickPtrRef.current || freeCamStickPtrRef.current.id !== e.pointerId) return;
                    e.stopPropagation();
                    updateFreeCamStick(e.clientX, e.clientY);
                  }}
                  onPointerUp={(e) => {
                    if (!freeCamStickPtrRef.current || freeCamStickPtrRef.current.id !== e.pointerId) return;
                    e.stopPropagation();
                    resetFreeCamStick();
                  }}
                  onPointerCancel={(e) => {
                    if (!freeCamStickPtrRef.current || freeCamStickPtrRef.current.id !== e.pointerId) return;
                    e.stopPropagation();
                    resetFreeCamStick();
                  }}
                  onLostPointerCapture={() => {
                    if (freeCamStickPtrRef.current) resetFreeCamStick();
                  }}
                >
                  <div className="freecam-joystick-ring" />
                  <span className="freecam-joy-dir n">▲</span>
                  <span className="freecam-joy-dir s">▼</span>
                  <span className="freecam-joy-dir w">◀</span>
                  <span className="freecam-joy-dir e">▶</span>
                  <div ref={freeCamKnobRef} className="freecam-joystick-knob" />
                </div>
              </div>

              {/* Right: Altitude (UP / DOWN) & Speed Boost (FAST) */}
              <div className="freecam-vpad">
                <button
                  id="touch-freecam-fast"
                  type="button"
                  aria-label="Fast Speed"
                  className={`freecam-vbtn boost ${freeCamTouchUI.fast ? 'pressed' : ''}`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setFreeCamBtn('fast', true);
                  }}
                  onPointerUp={(e) => {
                    e.stopPropagation();
                    setFreeCamBtn('fast', false);
                  }}
                  onPointerCancel={(e) => {
                    e.stopPropagation();
                    setFreeCamBtn('fast', false);
                  }}
                  onLostPointerCapture={() => setFreeCamBtn('fast', false)}
                >
                  FAST
                </button>
                <div className="freecam-alt-col">
                  <button
                    id="touch-freecam-up"
                    type="button"
                    aria-label="Move Up"
                    className={`freecam-vbtn ${freeCamTouchUI.up ? 'pressed' : ''}`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setFreeCamBtn('up', true);
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      setFreeCamBtn('up', false);
                    }}
                    onPointerCancel={(e) => {
                      e.stopPropagation();
                      setFreeCamBtn('up', false);
                    }}
                    onLostPointerCapture={() => setFreeCamBtn('up', false)}
                  >
                    ▲ UP
                  </button>
                  <button
                    id="touch-freecam-down"
                    type="button"
                    aria-label="Move Down"
                    className={`freecam-vbtn ${freeCamTouchUI.down ? 'pressed' : ''}`}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setFreeCamBtn('down', true);
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      setFreeCamBtn('down', false);
                    }}
                    onPointerCancel={(e) => {
                      e.stopPropagation();
                      setFreeCamBtn('down', false);
                    }}
                    onLostPointerCapture={() => setFreeCamBtn('down', false)}
                  >
                    ▼ DOWN
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Upgraded Touch Controls (hidden during replay playback or Free Cam) */}
          {settings.showHud && touchEnabled && !stats?.replay?.active && stats?.cameraMode !== 'freecam' && (
            <div className="touch-layer">
              {/* Left: Steering Wheel OR Left/Right Arrows */}
              <div className="touch-pad-group">
                {settings.touchSteering === 'wheel' ? (
                  <div
                    id="touch-steering-wheel"
                    className="touch-wheel-wrap"
                    role="slider"
                    aria-label="Touch Steering Wheel"
                    aria-valuemin={-100}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(analogUI.steer * 100)}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      engineRef.current?.unlockAudio();
                      if (wheelReturnRafRef.current) {
                        cancelAnimationFrame(wheelReturnRafRef.current);
                        wheelReturnRafRef.current = 0;
                      }
                      const rect = e.currentTarget.getBoundingClientRect();
                      const cx = rect.left + rect.width * 0.5;
                      const cy = rect.top + rect.height * 0.5;
                      const startAngle = Math.atan2(e.clientY - cy, e.clientX - cx);
                      wheelPtrRef.current = {
                        id: e.pointerId,
                        cx,
                        cy,
                        lastAngle: startAngle,
                        accumRad: wheelAngleRadRef.current,
                      };
                    }}
                    onPointerMove={(e) => {
                      const ptr = wheelPtrRef.current;
                      if (!ptr || ptr.id !== e.pointerId) return;
                      const dx = e.clientX - ptr.cx;
                      const dy = e.clientY - ptr.cy;
                      // Ignore jitter right on the dead center hub; wheel only turns when rotated around the center
                      if (Math.hypot(dx, dy) < 12) return;
                      const curAngle = Math.atan2(dy, dx);
                      let delta = curAngle - ptr.lastAngle;
                      while (delta > Math.PI) delta -= Math.PI * 2;
                      while (delta < -Math.PI) delta += Math.PI * 2;
                      ptr.lastAngle = curAngle;

                      const maxRad = (225 * Math.PI) / 180;
                      ptr.accumRad = Math.max(-maxRad, Math.min(maxRad, ptr.accumRad + delta));
                      wheelAngleRadRef.current = ptr.accumRad;
                      const val = ptr.accumRad / maxRad;
                      analogTouchRef.current.steer = val;
                      if (wheelSvgRef.current) {
                        wheelSvgRef.current.style.transform = `rotate(${(ptr.accumRad * 180) / Math.PI}deg)`;
                      }
                      syncVehicleInputs();
                    }}
                    onPointerUp={(e) => {
                      if (!wheelPtrRef.current || wheelPtrRef.current.id !== e.pointerId) return;
                      wheelPtrRef.current = null;
                      const maxRad = (225 * Math.PI) / 180;
                      const returnStep = () => {
                        if (wheelPtrRef.current) return;
                        wheelAngleRadRef.current *= 0.72;
                        if (Math.abs(wheelAngleRadRef.current) < 0.015) {
                          wheelAngleRadRef.current = 0;
                          analogTouchRef.current.steer = 0;
                          if (wheelSvgRef.current) wheelSvgRef.current.style.transform = 'rotate(0deg)';
                          syncVehicleInputs();
                          wheelReturnRafRef.current = 0;
                          return;
                        }
                        analogTouchRef.current.steer = wheelAngleRadRef.current / maxRad;
                        if (wheelSvgRef.current) {
                          wheelSvgRef.current.style.transform = `rotate(${(wheelAngleRadRef.current * 180) / Math.PI}deg)`;
                        }
                        syncVehicleInputs();
                        wheelReturnRafRef.current = requestAnimationFrame(returnStep);
                      };
                      wheelReturnRafRef.current = requestAnimationFrame(returnStep);
                    }}
                    onPointerCancel={() => {
                      wheelPtrRef.current = null;
                      wheelAngleRadRef.current = 0;
                      analogTouchRef.current.steer = 0;
                      if (wheelSvgRef.current) wheelSvgRef.current.style.transform = 'rotate(0deg)';
                      syncVehicleInputs();
                    }}
                  >
                    <MetalSteeringWheelSvg svgRef={wheelSvgRef} angleDeg={(wheelAngleRadRef.current * 180) / Math.PI} />
                  </div>
                ) : (
                  <>
                    <button
                      id="touch-steer-left"
                      type="button"
                      aria-label="Steer Left"
                      className={`metal-steer-btn left ${touchPressed.left ? 'pressed' : ''}`}
                      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setTouch('left', true); }}
                      onPointerUp={() => setTouch('left', false)}
                      onPointerCancel={() => setTouch('left', false)}
                    >
                      <MetalSteerArrowSvg dir="left" />
                    </button>
                    <button
                      id="touch-steer-right"
                      type="button"
                      aria-label="Steer Right"
                      className={`metal-steer-btn right ${touchPressed.right ? 'pressed' : ''}`}
                      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setTouch('right', true); }}
                      onPointerUp={() => setTouch('right', false)}
                      onPointerCancel={() => setTouch('right', false)}
                    >
                      <MetalSteerArrowSvg dir="right" />
                    </button>
                  </>
                )}
              </div>

              {/* Right: Shift Buttons directly ABOVE Pedals + Hydraulic Drift Handbrake Lever + Brushed-Aluminum Brake & Gas Pedals */}
              <div className="touch-right-stack">
                {settings.transmissionMode !== 'auto' && (
                  <div className="touch-shift-row">
                    <button
                      id="touch-shift-down"
                      type="button"
                      className="touch-shift-btn"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        engineRef.current?.unlockAudio();
                        engineRef.current?.vehicle.shiftDown();
                      }}
                    >
                      − SHIFT
                    </button>
                    <button
                      id="touch-shift-up"
                      type="button"
                      className="touch-shift-btn up"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        engineRef.current?.unlockAudio();
                        engineRef.current?.vehicle.shiftUp();
                      }}
                    >
                      SHIFT +
                    </button>
                  </div>
                )}

                <div className="touch-pad-group touch-pedals-row metal-pedals-row">
                  <div
                    id="touch-handbrake"
                    role="slider"
                    aria-label="Hydraulic Drift Handbrake"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(handbrakePull * 100)}
                    className={`metal-hb-slot ${handbrakePull > 0.12 ? 'engaged' : ''}`}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      engineRef.current?.unlockAudio();
                      const rect = e.currentTarget.getBoundingClientRect();
                      handbrakePtrRef.current = {
                        id: e.pointerId,
                        startY: e.clientY,
                        maxTravel: Math.max(42, rect.height * 0.45),
                      };
                      // Engaging immediately on grip/tap gives instant drift lock, while pulling down modulates smoothly
                      const initialPull = 0.85;
                      analogTouchRef.current.handbrake = initialPull;
                      setHandbrakePull(initialPull);
                      syncVehicleInputs();
                    }}
                    onPointerMove={(e) => {
                      const ptr = handbrakePtrRef.current;
                      if (!ptr || ptr.id !== e.pointerId) return;
                      const dy = e.clientY - ptr.startY;
                      const pull = Math.max(0.25, Math.min(1, 0.55 + dy / ptr.maxTravel));
                      analogTouchRef.current.handbrake = pull;
                      setHandbrakePull(pull);
                      syncVehicleInputs();
                    }}
                    onPointerUp={(e) => {
                      if (!handbrakePtrRef.current || handbrakePtrRef.current.id !== e.pointerId) return;
                      handbrakePtrRef.current = null;
                      analogTouchRef.current.handbrake = 0;
                      setHandbrakePull(0);
                      syncVehicleInputs();
                    }}
                    onPointerCancel={() => {
                      handbrakePtrRef.current = null;
                      analogTouchRef.current.handbrake = 0;
                      setHandbrakePull(0);
                      syncVehicleInputs();
                    }}
                  >
                    <MetalHandbrakeLeverSvg pull={handbrakePull} />
                  </div>

                  <div
                    id="touch-brake"
                    role="slider"
                    aria-label="Brake Pedal"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round((analogUI.brake || (touchPressed.brake ? 1 : 0)) * 100)}
                    className={`metal-pedal-slot brake ${analogUI.brake > 0.05 || touchPressed.brake ? 'pressed' : ''}`}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      brakePtrIdRef.current = e.pointerId;
                      engineRef.current?.unlockAudio();
                      if (settings.analogPedals) {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const val = Math.max(0.15, Math.min(1, (rect.bottom - e.clientY) / rect.height));
                        analogTouchRef.current.brake = val;
                        applyPedalDepress(brakeFaceRef.current, val);
                        if (brakePctRef.current) brakePctRef.current.textContent = `${Math.round(val * 100)}%`;
                        setAnalogUI((prev) => ({ ...prev, brake: val }));
                        syncVehicleInputs();
                      } else {
                        applyPedalDepress(brakeFaceRef.current, 1);
                        setTouch('brake', true);
                      }
                    }}
                    onPointerMove={(e) => {
                      if (!settings.analogPedals || brakePtrIdRef.current !== e.pointerId) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const val = Math.max(0.05, Math.min(1, (rect.bottom - e.clientY) / rect.height));
                      analogTouchRef.current.brake = val;
                      applyPedalDepress(brakeFaceRef.current, val);
                      if (brakePctRef.current) brakePctRef.current.textContent = `${Math.round(val * 100)}%`;
                      syncVehicleInputs();
                    }}
                    onPointerUp={(e) => {
                      if (brakePtrIdRef.current !== null && brakePtrIdRef.current !== e.pointerId) return;
                      brakePtrIdRef.current = null;
                      analogTouchRef.current.brake = 0;
                      applyPedalDepress(brakeFaceRef.current, 0);
                      if (brakePctRef.current) brakePctRef.current.textContent = settings.analogPedals ? '0%' : '';
                      setAnalogUI((prev) => ({ ...prev, brake: 0 }));
                      setTouch('brake', false);
                    }}
                    onPointerCancel={() => {
                      brakePtrIdRef.current = null;
                      analogTouchRef.current.brake = 0;
                      applyPedalDepress(brakeFaceRef.current, 0);
                      if (brakePctRef.current) brakePctRef.current.textContent = settings.analogPedals ? '0%' : '';
                      setAnalogUI((prev) => ({ ...prev, brake: 0 }));
                      setTouch('brake', false);
                    }}
                  >
                    <div ref={brakeFaceRef} className="metal-pedal-face">
                      <MetalBrakePedalSvg />
                    </div>
                    {settings.analogPedals && (
                      <span ref={brakePctRef} className="metal-pedal-pct">
                        {Math.round(analogUI.brake * 100)}%
                      </span>
                    )}
                  </div>

                  <div
                    id="touch-throttle"
                    role="slider"
                    aria-label="Gas Pedal"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round((analogUI.throttle || (touchPressed.throttle ? 1 : 0)) * 100)}
                    className={`metal-pedal-slot gas ${analogUI.throttle > 0.05 || touchPressed.throttle ? 'pressed' : ''}`}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      gasPtrIdRef.current = e.pointerId;
                      engineRef.current?.unlockAudio();
                      if (settings.analogPedals) {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const val = Math.max(0.15, Math.min(1, (rect.bottom - e.clientY) / rect.height));
                        analogTouchRef.current.throttle = val;
                        applyPedalDepress(gasFaceRef.current, val);
                        if (gasPctRef.current) gasPctRef.current.textContent = `${Math.round(val * 100)}%`;
                        setAnalogUI((prev) => ({ ...prev, throttle: val }));
                        syncVehicleInputs();
                      } else {
                        applyPedalDepress(gasFaceRef.current, 1);
                        setTouch('throttle', true);
                      }
                    }}
                    onPointerMove={(e) => {
                      if (!settings.analogPedals || gasPtrIdRef.current !== e.pointerId) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const val = Math.max(0.05, Math.min(1, (rect.bottom - e.clientY) / rect.height));
                      analogTouchRef.current.throttle = val;
                      applyPedalDepress(gasFaceRef.current, val);
                      if (gasPctRef.current) gasPctRef.current.textContent = `${Math.round(val * 100)}%`;
                      syncVehicleInputs();
                    }}
                    onPointerUp={(e) => {
                      if (gasPtrIdRef.current !== null && gasPtrIdRef.current !== e.pointerId) return;
                      gasPtrIdRef.current = null;
                      analogTouchRef.current.throttle = 0;
                      applyPedalDepress(gasFaceRef.current, 0);
                      if (gasPctRef.current) gasPctRef.current.textContent = settings.analogPedals ? '0%' : '';
                      setAnalogUI((prev) => ({ ...prev, throttle: 0 }));
                      setTouch('throttle', false);
                    }}
                    onPointerCancel={() => {
                      gasPtrIdRef.current = null;
                      analogTouchRef.current.throttle = 0;
                      applyPedalDepress(gasFaceRef.current, 0);
                      if (gasPctRef.current) gasPctRef.current.textContent = settings.analogPedals ? '0%' : '';
                      setAnalogUI((prev) => ({ ...prev, throttle: 0 }));
                      setTouch('throttle', false);
                    }}
                  >
                    <div ref={gasFaceRef} className="metal-pedal-face">
                      <MetalGasPedalSvg />
                    </div>
                    {settings.analogPedals && (
                      <span ref={gasPctRef} className="metal-pedal-pct">
                        {Math.round(analogUI.throttle * 100)}%
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Top-Right: Dual-Pod Asymmetric Automotive Instrument Cluster */}
          {settings.showHud && (
            <MotorsportCluster ref={clusterRef} speedUnitLabel={speedUnitLabel} />
          )}
        </>
      )}

      {isPhonePortrait && (
        <div className="mobile-portrait-guard" role="dialog" aria-modal="true" aria-label="Landscape mode required">
          <svg className="mobile-portrait-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2.5" y="6" width="19" height="12" rx="2.5" />
            <line x1="18.5" y1="10" x2="18.5" y2="14" />
          </svg>
          <h2 className="mobile-portrait-title">Landscape Mode Only</h2>
          <p className="mobile-portrait-sub">
            Rotate your phone to landscape orientation to continue playing.
          </p>
        </div>
      )}
    </div>
  );
}
