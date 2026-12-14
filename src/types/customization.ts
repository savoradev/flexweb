export type PaintFinish = 'gloss' | 'metallic' | 'matte' | 'satin' | 'pearlescent';
export type RimStyleId = 'stock' | 'multispoke' | 'deepdish' | 'forgedmesh' | 'monoblock';
export type RimFinish = 'metallic' | 'gloss' | 'matte' | 'chrome';
export type TireCompoundId = 'street' | 'sport' | 'drift' | 'offroad';
export type RemovablePartId = 'hood' | 'bumperF' | 'bumperR' | 'doorL' | 'doorR' | 'trunk';
export type LiveryPatternId =
  | 'none'
  | 'text'
  | 'racing_stripes'
  | 'side_stripe'
  | 'two_tone'
  | 'chevron'
  | 'camo_geo'
  | 'flames'
  | 'tribal_drift'
  | 'cyber_hex'
  | 'rally_checker'
  | 'gulf_heritage'
  | 'lightning_bolt'
  | 'sunburst_jdm';
export type LiveryLayerKind =
  | 'square'
  | 'rect'
  | 'circle'
  | 'ring'
  | 'triangle'
  | 'diamond'
  | 'hexagon'
  | 'half_circle'
  | 'stripe'
  | 'slash'
  | 'chevron'
  | 'arrow'
  | 'bolt'
  | 'flame'
  | 'wing'
  | 'checker'
  | 'claw'
  | 'star'
  | 'shield'
  | 'heart'
  | 'number'
  | 'text';

export interface PaintConfig {
  colorHex: string;
  finish: PaintFinish;
  clearcoat: number; // 0 .. 1
  roughness: number; // 0.04 .. 0.92
  pearlHex: string;
}

export interface LiveryLayer {
  id: string;
  kind: LiveryLayerKind;
  text: string;
  color: string;
  x: number; // 0..1 cylindrical UV X (0.5 = center top, ~0.16 = right side, ~0.84 = left side)
  y: number; // 0..1 longitudinal Z (0 = rear, 1 = front)
  scale: number; // 0.15 .. 3.0
  scaleX?: number; // 0.25 .. 3.5 horizontal stretch
  scaleY?: number; // 0.25 .. 3.5 vertical stretch
  rotation: number; // -180 .. 180 deg
  opacity: number; // 0.1 .. 1.0
  mirror: boolean;
}

export interface LiveryConfig {
  pattern: LiveryPatternId;
  primaryColor: string;
  secondaryColor: string;
  patternScale: number; // 0.5 .. 2.0
  customText?: string;  // user text when pattern === 'text'
  layers: LiveryLayer[];
}

export interface WheelConfig {
  rimStyle: RimStyleId;
  rimColorHex: string;
  rimFinish: RimFinish;
  tireCompound: TireCompoundId;
  wheelSizeScale: number; // 0.90 .. 1.12
  wheelOffset: number; // -0.04 .. 0.06 m
}

export type RemovedPartsConfig = Record<RemovablePartId, boolean>;

export interface SuspensionConfig {
  rideHeight: number; // -0.055 .. +0.075 m
  frontCamberDeg: number; // -9 .. +2 deg
  rearCamberDeg: number; // -9 .. +2 deg
  springStiffness: number; // 0.65 .. 1.65 multiplier
  damperBump: number; // 0.55 .. 1.75 multiplier
  damperRebound: number; // 0.55 .. 1.75 multiplier
  frontAntiRoll: number; // 0 .. 2.2 multiplier (0 = off, 1 = stock)
  rearAntiRoll: number; // 0 .. 2.2 multiplier (0 = off, 1 = stock)
}

export type BodyKitId = 'stock' | 'street_lip' | 'gt_widebody' | 'track_aero' | 'drift_spec';
export type SpoilerId = 'none' | 'ducktail' | 'street_gt' | 'gt3_swan' | 'chassis_drift';
export type AeroFinish = 'carbon' | 'paint' | 'gloss_black';

export interface AeroConfig {
  bodyKit: BodyKitId;
  spoiler: SpoilerId;
  spoilerFinish: AeroFinish;
}

export interface VehicleCustomization {
  paint: PaintConfig;
  livery: LiveryConfig;
  wheels: WheelConfig;
  aero: AeroConfig;
  removedParts: RemovedPartsConfig;
  suspension: SuspensionConfig;
}

export interface SavedCustomPreset {
  id: string;
  name: string;
  updatedAt: number;
  config: VehicleCustomization;
  thumbnail?: string;
}

export interface PaintPreset {
  name: string;
  hex: string;
  finish: PaintFinish;
  pearlHex?: string;
}

export const PAINT_PRESETS: PaintPreset[] = [
  { name: 'Papaya Orange', hex: '#ff8000', finish: 'metallic' },
  { name: 'Iridium Silver', hex: '#8e969d', finish: 'metallic' },
  { name: 'Obsidian Black', hex: '#181b1f', finish: 'gloss' },
  { name: 'Frozen Brooklyn Grey', hex: '#6b7280', finish: 'matte' },
  { name: 'Designo Crimson', hex: '#991b24', finish: 'metallic' },
  { name: 'Hellcat Plum', hex: '#4c1d95', finish: 'pearlescent', pearlHex: '#f59e0b' },
  { name: 'Solarbeam Gold', hex: '#d49b27', finish: 'metallic' },
  { name: 'Emerald Green', hex: '#174f38', finish: 'metallic' },
  { name: 'Alpine White', hex: '#e3e6eb', finish: 'gloss' },
  { name: 'Yas Marina Blue', hex: '#1d75c8', finish: 'satin' },
  { name: 'Acid Lime', hex: '#84cc16', finish: 'gloss' },
  { name: 'Midnight Sapphire', hex: '#13294b', finish: 'pearlescent', pearlHex: '#38bdf8' },
];

export const RIM_STYLE_OPTIONS: { id: RimStyleId; name: string; subtitle: string }[] = [
  { id: 'stock', name: 'Stock Factory', subtitle: 'OEM fitted assembly' },
  { id: 'multispoke', name: 'Multi-Spoke', subtitle: '10 split motorsport spokes' },
  { id: 'deepdish', name: 'Deep-Dish Drift', subtitle: 'Wide concave chrome lip' },
  { id: 'forgedmesh', name: 'Forged Mesh', subtitle: 'Classic cross-spoke basketweave' },
  { id: 'monoblock', name: 'Track Mono-Block', subtitle: '5-blade lightweight forged' },
];

export const RIM_COLOR_PRESETS: { name: string; hex: string }[] = [
  { name: 'Alloy Silver', hex: '#b8c0c8' },
  { name: 'Gunmetal', hex: '#4b525c' },
  { name: 'Satin Black', hex: '#191b1f' },
  { name: 'Bronze', hex: '#8c6d46' },
  { name: 'Champagne Gold', hex: '#c8a246' },
  { name: 'Track White', hex: '#e6e8ec' },
  { name: 'Crimson', hex: '#a31b24' },
];

export interface TireCompoundSpec {
  id: TireCompoundId;
  name: string;
  tagline: string;
  grip: number;
  driftability: number;
  response: number;
  tireMu: number;
  frontLateralGrip: number;
  rearLateralGrip: number;
  driftRearGripMultiplier: number;
  handbrakeRearGripMultiplier: number;
  frontCorneringStiffness: number;
  rearCorneringStiffness: number;
  lateralShapeC: number;
  longitudinalPeakFactor: number;
  steerTurnInRate: number;
  driftExtraLockRad: number;
  looseSurfaceGripBonus: number;
}

export const TIRE_COMPOUND_SPECS: Record<TireCompoundId, TireCompoundSpec> = {
  street: {
    id: 'street',
    name: 'Street Performance',
    tagline: 'Balanced longitudinal & lateral grip with progressive breakaway.',
    grip: 72,
    driftability: 65,
    response: 74,
    tireMu: 0.94,
    frontLateralGrip: 0.98,
    rearLateralGrip: 1.03,
    driftRearGripMultiplier: 0.32,
    handbrakeRearGripMultiplier: 0.22,
    frontCorneringStiffness: 8.2,
    rearCorneringStiffness: 8.6,
    lateralShapeC: 1.72,
    longitudinalPeakFactor: 1.00,
    steerTurnInRate: 2.4,
    driftExtraLockRad: 0,
    looseSurfaceGripBonus: 0,
  },
  sport: {
    id: 'sport',
    name: 'Sport / Semi-Slick',
    tagline: 'High cornering bite, rapid turn-in & high traction threshold.',
    grip: 96,
    driftability: 42,
    response: 95,
    tireMu: 1.06,
    frontLateralGrip: 1.03,
    rearLateralGrip: 1.06,
    driftRearGripMultiplier: 0.42,
    handbrakeRearGripMultiplier: 0.28,
    frontCorneringStiffness: 9.6,
    rearCorneringStiffness: 9.8,
    lateralShapeC: 1.74,
    longitudinalPeakFactor: 1.10,
    steerTurnInRate: 2.7,
    driftExtraLockRad: 0,
    looseSurfaceGripBonus: 0,
  },
  drift: {
    id: 'drift',
    name: 'Drift Spec',
    tagline: 'Lower rear bite, smooth slip transitions & deep lock angle.',
    grip: 54,
    driftability: 98,
    response: 82,
    tireMu: 0.92,
    frontLateralGrip: 1.02,
    rearLateralGrip: 0.85,
    driftRearGripMultiplier: 0.24,
    handbrakeRearGripMultiplier: 0.17,
    frontCorneringStiffness: 8.8,
    rearCorneringStiffness: 7.0,
    lateralShapeC: 1.64,
    longitudinalPeakFactor: 0.96,
    steerTurnInRate: 2.8,
    driftExtraLockRad: 0.14,
    looseSurfaceGripBonus: 0,
  },
  offroad: {
    id: 'offroad',
    name: 'Off-Road / Rally',
    tagline: 'Tall sidewall compliance & strong dirt/wet traction.',
    grip: 78,
    driftability: 74,
    response: 60,
    tireMu: 0.90,
    frontLateralGrip: 0.95,
    rearLateralGrip: 0.98,
    driftRearGripMultiplier: 0.34,
    handbrakeRearGripMultiplier: 0.24,
    frontCorneringStiffness: 6.8,
    rearCorneringStiffness: 7.0,
    lateralShapeC: 1.64,
    longitudinalPeakFactor: 1.04,
    steerTurnInRate: 2.2,
    driftExtraLockRad: 0,
    looseSurfaceGripBonus: 0.38,
  },
};

export const REMOVABLE_PART_META: {
  id: RemovablePartId;
  label: string;
  massKg: number;
  note: string;
}[] = [
  { id: 'hood', label: 'Hood / Bonnet', massKg: 24, note: 'Exposes engine bay & sheds front weight' },
  { id: 'bumperF', label: 'Front Bumper', massKg: 22, note: 'Raw bash-bar & radiator core exposure' },
  { id: 'bumperR', label: 'Rear Bumper', massKg: 20, note: 'Reduced rear overhang mass' },
  { id: 'doorL', label: 'Left Door', massKg: 36, note: 'Open cockpit view & weight savings' },
  { id: 'doorR', label: 'Right Door', massKg: 36, note: 'Symmetrical track weight reduction' },
  { id: 'trunk', label: 'Trunk / Spoiler', massKg: 22, note: 'Lightens rear tail over the axle' },
];

export const LIVERY_PATTERN_OPTIONS: { id: LiveryPatternId; name: string }[] = [
  { id: 'none', name: 'Solid Paint' },
  { id: 'text', name: 'Text' },
  { id: 'racing_stripes', name: 'Twin Stripes' },
  { id: 'side_stripe', name: 'Side Flank' },
  { id: 'two_tone', name: 'Two-Tone' },
  { id: 'chevron', name: 'Apex Chevron' },
  { id: 'camo_geo', name: 'Geo Camo' },
  { id: 'flames', name: 'Hot Flames' },
  { id: 'tribal_drift', name: 'Drift Tribal' },
  { id: 'cyber_hex', name: 'Hex Carbon' },
  { id: 'rally_checker', name: 'Rally Checker' },
  { id: 'gulf_heritage', name: 'Le Mans' },
  { id: 'lightning_bolt', name: 'Thunder Bolt' },
  { id: 'sunburst_jdm', name: 'Rising Sun' },
];

export const SUSPENSION_PRESETS: { name: string; suspension: SuspensionConfig }[] = [
  {
    name: 'Stock',
    suspension: {
      rideHeight: 0,
      frontCamberDeg: -0.8,
      rearCamberDeg: -1.1,
      springStiffness: 1.0,
      damperBump: 1.0,
      damperRebound: 1.0,
      frontAntiRoll: 1.0,
      rearAntiRoll: 1.0,
    },
  },
  {
    name: 'Track',
    suspension: {
      rideHeight: -0.025,
      frontCamberDeg: -2.8,
      rearCamberDeg: -2.0,
      springStiffness: 1.42,
      damperBump: 1.35,
      damperRebound: 1.45,
      frontAntiRoll: 1.55,
      rearAntiRoll: 1.45,
    },
  },
  {
    name: 'Drift',
    suspension: {
      rideHeight: -0.020,
      frontCamberDeg: -4.2,
      rearCamberDeg: -0.6,
      springStiffness: 1.28,
      damperBump: 1.15,
      damperRebound: 1.25,
      frontAntiRoll: 1.25,
      rearAntiRoll: 1.75,
    },
  },
  {
    name: 'Slammed',
    suspension: {
      rideHeight: -0.048,
      frontCamberDeg: -6.5,
      rearCamberDeg: -7.5,
      springStiffness: 1.55,
      damperBump: 1.45,
      damperRebound: 1.50,
      frontAntiRoll: 1.65,
      rearAntiRoll: 1.60,
    },
  },
  {
    name: 'Rally',
    suspension: {
      rideHeight: 0.055,
      frontCamberDeg: -1.2,
      rearCamberDeg: -1.5,
      springStiffness: 0.78,
      damperBump: 0.85,
      damperRebound: 0.90,
      frontAntiRoll: 0.45,
      rearAntiRoll: 0.40,
    },
  },
];

export interface BodyKitOption {
  id: BodyKitId;
  name: string;
  subtitle: string;
  downforceCoef: number;
  wideTrackExtra: number;
}

export const BODY_KIT_OPTIONS: BodyKitOption[] = [
  { id: 'stock', name: 'Factory Stock', subtitle: 'Original clean OEM bodywork', downforceCoef: 0, wideTrackExtra: 0 },
  { id: 'street_lip', name: 'Street Carbon Aero', subtitle: 'Contoured carbon splitter, side blades & rear diffuser', downforceCoef: 0.22, wideTrackExtra: 0 },
  { id: 'gt_widebody', name: 'GT3 Widebody', subtitle: 'Sculpted widebody fenders, dive-planes & 6-fin diffuser', downforceCoef: 0.42, wideTrackExtra: 0.042 },
  { id: 'track_aero', name: 'Time Attack Pro', subtitle: 'Extended carbon splitter, twin canards, tie-rods & roof scoop', downforceCoef: 0.58, wideTrackExtra: 0.025 },
  { id: 'drift_spec', name: 'Drift Street Wide', subtitle: 'Flared widebody arches, aggressive skirts & twin angled pipes', downforceCoef: 0.28, wideTrackExtra: 0.045 },
];

export interface SpoilerOption {
  id: SpoilerId;
  name: string;
  subtitle: string;
  rearDownforceCoef: number;
}

export const SPOILER_OPTIONS: SpoilerOption[] = [
  { id: 'none', name: 'No Spoiler', subtitle: 'Clean stock trunk deck', rearDownforceCoef: 0 },
  { id: 'ducktail', name: 'Carbon Ducktail', subtitle: 'Sculpted trunk-hugging lip spoiler', rearDownforceCoef: 0.16 },
  { id: 'street_gt', name: 'Street GT Wing', subtitle: 'Cambered NACA airfoil wing on billet uprights', rearDownforceCoef: 0.38 },
  { id: 'gt3_swan', name: 'GT3 Swan-Neck', subtitle: 'Top-mount curved gooseneck carbon race wing', rearDownforceCoef: 0.62 },
  { id: 'chassis_drift', name: 'Chassis Drift Wing', subtitle: 'Tall wide dual-plane chassis-mount drift wing', rearDownforceCoef: 0.54 },
];

export function cloneCustomization(cfg: VehicleCustomization): VehicleCustomization {
  return {
    paint: { ...cfg.paint },
    livery: {
      ...cfg.livery,
      layers: cfg.livery.layers.map((l) => ({ ...l })),
    },
    wheels: { ...cfg.wheels },
    aero: { ...(cfg.aero ?? { bodyKit: 'stock', spoiler: 'none', spoilerFinish: 'carbon' }) },
    removedParts: { ...cfg.removedParts },
    suspension: { ...cfg.suspension },
  };
}

/**
 * Single source of truth for a car's stock paint. The McLaren P1 ships in
 * Papaya Orange (#FF8000) so preset name, displayed hex and mesh colour agree
 * out of the box; other cars keep their declared paint or Iridium Silver.
 */
export function getDefaultPaintHex(car: { id?: string; name?: string; paint?: number } | string): string {
  if (typeof car !== 'string' && car.paint !== undefined) {
    return `#${car.paint.toString(16).padStart(6, '0')}`;
  }
  const key = typeof car === 'string' ? car : `${car.id ?? ''} ${car.name ?? ''}`;
  if (/mclaren|\bp1\b/i.test(key)) return '#ff8000';
  if (/lamborghini|aventador|svj/i.test(key)) return '#f2a900';
  return '#8e969d';
}

/** Display name of the paint preset matching a hex, or 'Custom' when none matches. */
export function getPaintPresetName(hex: string): string {
  const norm = hex.trim().toLowerCase();
  return PAINT_PRESETS.find((p) => p.hex.toLowerCase() === norm)?.name ?? 'Custom';
}

export function createDefaultCustomization(defaultHex = '#8e969d'): VehicleCustomization {
  return {
    paint: {
      colorHex: defaultHex,
      finish: 'metallic',
      clearcoat: 1.0,
      roughness: 0.14,
      pearlHex: '#f59e0b',
    },
    livery: {
      pattern: 'none',
      primaryColor: '#f59e0b',
      secondaryColor: '#ffffff',
      patternScale: 1.0,
      customText: 'FLEXWEB',
      layers: [],
    },
    wheels: {
      rimStyle: 'stock',
      rimColorHex: '#b8c0c8',
      rimFinish: 'metallic',
      tireCompound: 'street',
      wheelSizeScale: 1.0,
      wheelOffset: 0,
    },
    aero: {
      bodyKit: 'stock',
      spoiler: 'none',
      spoilerFinish: 'carbon',
    },
    removedParts: {
      hood: false,
      bumperF: false,
      bumperR: false,
      doorL: false,
      doorR: false,
      trunk: false,
    },
    suspension: {
      rideHeight: 0,
      frontCamberDeg: 0,
      rearCamberDeg: 0,
      springStiffness: 1.0,
      damperBump: 1.0,
      damperRebound: 1.0,
      frontAntiRoll: 1.0,
      rearAntiRoll: 1.0,
    },
  };
}

export function computeStrippedMassKg(removed: RemovedPartsConfig): number {
  let saved = 0;
  for (let i = 0; i < REMOVABLE_PART_META.length; i++) {
    const item = REMOVABLE_PART_META[i];
    if (removed[item.id]) saved += item.massKg;
  }
  return saved;
}

export function computeLiveTireStats(custom: VehicleCustomization): {
  grip: number;
  driftability: number;
  response: number;
} {
  const spec = TIRE_COMPOUND_SPECS[custom.wheels.tireCompound] ?? TIRE_COMPOUND_SPECS.street;
  const s = custom.suspension;
  const strippedKg = computeStrippedMassKg(custom.removedParts);
  const weightBonus = Math.min(8, strippedKg * 0.045);

  const kitSpec = BODY_KIT_OPTIONS.find((k) => k.id === custom.aero?.bodyKit) ?? BODY_KIT_OPTIONS[0];
  const spSpec = SPOILER_OPTIONS.find((sp) => sp.id === custom.aero?.spoiler) ?? SPOILER_OPTIONS[0];
  const aeroGripBonus = Math.round((kitSpec.downforceCoef + spSpec.rearDownforceCoef) * 6.5);

  const fCam = s.frontCamberDeg;
  const rCam = s.rearCamberDeg;
  const frontOptBonus = fCam < -0.5 && fCam > -4.5 ? Math.min(4, Math.abs(fCam) * 1.1) : -Math.max(0, Math.abs(fCam) - 4.5) * 1.8;
  const rearStanceDrop = rCam < -4.5 ? (Math.abs(rCam) - 4.5) * 2.5 : 0;

  const heightDelta = s.rideHeight;
  const lowCgBonus = heightDelta < 0 ? Math.min(5, Math.abs(heightDelta) * 85) : -Math.min(7, heightDelta * 90);
  const fArb = s.frontAntiRoll ?? 1.0;
  const rArb = s.rearAntiRoll ?? 1.0;
  const arbAvg = 0.5 * (fArb + rArb);
  const arbRespBonus = (arbAvg - 1.0) * 6.5;
  const arbDriftBias = Math.max(-5, Math.min(7, (rArb - fArb) * 5.5));
  const stiffResp = (s.springStiffness - 1.0) * 14 + (s.damperBump - 1.0) * 6 + arbRespBonus;
  const frontDriftSplit = Math.max(-4, Math.min(8, (rCam - fCam) * 1.4));

  const clampPct = (v: number) => Math.max(8, Math.min(100, Math.round(v)));
  return {
    grip: clampPct(spec.grip + aeroGripBonus + frontOptBonus - rearStanceDrop * 0.7 + lowCgBonus * 0.5 + weightBonus * 0.4),
    driftability: clampPct(spec.driftability + rearStanceDrop * 1.2 + frontDriftSplit + arbDriftBias + weightBonus * 0.6),
    response: clampPct(spec.response + aeroGripBonus * 0.4 + stiffResp + lowCgBonus + weightBonus * 0.8),
  };
}

const ACTIVE_CUSTOM_STORAGE_KEY = 'flexweb_vehicle_custom_v1';
const PAINT_MIGRATION_STORAGE_KEY = 'flexweb_paint_migration_v1';
const SAVED_PRESETS_STORAGE_KEY = 'flexweb_custom_presets_v1';
const ACTIVE_PRESET_STORAGE_KEY = 'flexweb_active_preset_v1';

function readJsonStorage<T>(key: string): T | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJsonStorage(key: string, value: unknown): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function getActivePresetId(carId: string): string | null {
  const store = readJsonStorage<Record<string, string | null>>(ACTIVE_PRESET_STORAGE_KEY);
  return store?.[carId] ?? null;
}

export function setActivePresetId(carId: string, presetId: string | null): void {
  const store = readJsonStorage<Record<string, string | null>>(ACTIVE_PRESET_STORAGE_KEY) ?? {};
  store[carId] = presetId;
  writeJsonStorage(ACTIVE_PRESET_STORAGE_KEY, store);
}

function isPapayaMigrationCar(carId: string): boolean {
  return /mclaren|p1/i.test(carId);
}

function paintMigrationDone(carId: string): boolean {
  const store = readJsonStorage<Record<string, boolean>>(PAINT_MIGRATION_STORAGE_KEY);
  return store?.[carId] === true;
}

/**
 * One-time P1 paint migration. Before the Papaya Orange fix, the P1 could be
 * persisted with the generic Iridium Silver default (#8e969d) or the old
 * Papaya value (#e06a10) even though the player never deliberately picked
 * them, so the preset name, hex and mesh disagreed. Until the player saves a
 * customization deliberately (saveVehicleCustomization marks the migration
 * done), those two legacy values resolve to Papaya Orange #ff8000 for the P1
 * only. A deliberate later choice of Iridium Silver is therefore preserved,
 * and other cars' saved paints are never touched.
 */
export function migrateLegacyPaintHex(carId: string, hex: string): string {
  const norm = hex.trim().toLowerCase();
  if (
    isPapayaMigrationCar(carId) &&
    !paintMigrationDone(carId) &&
    (norm === '#8e969d' || norm === '#e06a10')
  ) {
    return '#ff8000';
  }
  return hex;
}

export function loadVehicleCustomization(carId: string, fallbackHex = '#8e969d'): VehicleCustomization {
  const def = createDefaultCustomization(migrateLegacyPaintHex(carId, fallbackHex));
  const store = readJsonStorage<Record<string, Partial<VehicleCustomization>>>(ACTIVE_CUSTOM_STORAGE_KEY);
  const saved = store?.[carId];
  if (!saved) return def;
  const savedPaint = { ...(saved.paint ?? {}) };
  // Migrate pre-fix P1 values (old Papaya / generic silver default) so
  // preset name, hex, preview and mesh stay in sync. See migrateLegacyPaintHex.
  if (savedPaint.colorHex) savedPaint.colorHex = migrateLegacyPaintHex(carId, savedPaint.colorHex);
  return {
    paint: { ...def.paint, ...savedPaint },
    livery: {
      ...def.livery,
      ...(saved.livery ?? {}),
      layers: Array.isArray(saved.livery?.layers) ? saved.livery.layers.map((l) => ({ ...l })) : [],
    },
    wheels: { ...def.wheels, ...(saved.wheels ?? {}) },
    aero: { ...def.aero, ...(saved.aero ?? {}) },
    removedParts: { ...def.removedParts, ...(saved.removedParts ?? {}) },
    suspension: { ...def.suspension, ...(saved.suspension ?? {}) },
  };
}

export function saveVehicleCustomization(carId: string, cfg: VehicleCustomization): void {
  const store = readJsonStorage<Record<string, VehicleCustomization>>(ACTIVE_CUSTOM_STORAGE_KEY) ?? {};
  store[carId] = cloneCustomization(cfg);
  writeJsonStorage(ACTIVE_CUSTOM_STORAGE_KEY, store);
  // A deliberate save ends the one-time legacy paint migration for this car:
  // whatever colour the player just chose (even Iridium Silver on the P1)
  // must be preserved from now on.
  const mig = readJsonStorage<Record<string, boolean>>(PAINT_MIGRATION_STORAGE_KEY) ?? {};
  if (!mig[carId]) {
    mig[carId] = true;
    writeJsonStorage(PAINT_MIGRATION_STORAGE_KEY, mig);
  }
}

export function listSavedPresets(carId: string): SavedCustomPreset[] {
  const store = readJsonStorage<Record<string, SavedCustomPreset[]>>(SAVED_PRESETS_STORAGE_KEY);
  const list = store?.[carId];
  return Array.isArray(list) ? list : [];
}

export function saveNamedPreset(
  carId: string,
  name: string,
  cfg: VehicleCustomization,
  thumbnail?: string,
): SavedCustomPreset[] {
  const store = readJsonStorage<Record<string, SavedCustomPreset[]>>(SAVED_PRESETS_STORAGE_KEY) ?? {};
  const list = Array.isArray(store[carId]) ? store[carId].slice(0, 7) : [];
  const next: SavedCustomPreset = {
    id: `preset_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e4).toString(36)}`,
    name: name.trim() || 'Custom Setup',
    updatedAt: Date.now(),
    config: cloneCustomization(cfg),
    ...(thumbnail ? { thumbnail } : {}),
  };
  const updated = [next, ...list].slice(0, 8);
  store[carId] = updated;
  if (!writeJsonStorage(SAVED_PRESETS_STORAGE_KEY, store)) {
    // Quota fallback: drop oldest thumbnails and retry so config is always saved
    for (let i = updated.length - 1; i >= 1; i--) {
      if (updated[i].thumbnail) {
        updated[i] = { ...updated[i], thumbnail: undefined };
        store[carId] = updated;
        if (writeJsonStorage(SAVED_PRESETS_STORAGE_KEY, store)) break;
      }
    }
  }
  setActivePresetId(carId, next.id);
  return updated;
}

export function deleteNamedPreset(carId: string, presetId: string): SavedCustomPreset[] {
  const store = readJsonStorage<Record<string, SavedCustomPreset[]>>(SAVED_PRESETS_STORAGE_KEY) ?? {};
  const list = Array.isArray(store[carId]) ? store[carId] : [];
  const updated = list.filter((p) => p.id !== presetId);
  store[carId] = updated;
  writeJsonStorage(SAVED_PRESETS_STORAGE_KEY, store);
  if (getActivePresetId(carId) === presetId) {
    setActivePresetId(carId, null);
  }
  return updated;
}
