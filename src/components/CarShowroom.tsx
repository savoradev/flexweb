import React, { useEffect, useRef, useState } from 'react';
import type { ShowroomCameraFocus, VinylGizmoCallbacks, VinylGizmoState } from '../engine/EngineCore';
import {
  AeroFinish,
  BODY_KIT_OPTIONS,
  LIVERY_PATTERN_OPTIONS,
  LiveryLayer,
  LiveryLayerKind,
  LiveryPatternId,
  PAINT_PRESETS,
  getPaintPresetName,
  PaintFinish,
  REMOVABLE_PART_META,
  RemovablePartId,
  RIM_COLOR_PRESETS,
  RIM_STYLE_OPTIONS,
  RimFinish,
  RimStyleId,
  SPOILER_OPTIONS,
  SUSPENSION_PRESETS,
  SavedCustomPreset,
  TIRE_COMPOUND_SPECS,
  TireCompoundId,
  VehicleCustomization,
  cloneCustomization,
  computeLiveTireStats,
  computeStrippedMassKg,
  deleteNamedPreset,
  listSavedPresets,
  saveNamedPreset,
  setActivePresetId,
} from '../types/customization';

type ShowroomTab = 'paint' | 'livery' | 'wheels' | 'parts' | 'suspension';

interface CarShowroomProps {
  carId: string;
  carName: string;
  baseMassKg: number;
  currentMassKg: number;
  fps: number;
  customization: VehicleCustomization;
  onChange: (next: VehicleCustomization) => void;
  onResetStock: () => void;
  onCaptureThumbnail?: () => string;
  onSyncVinylGizmo?: (state: VinylGizmoState | null, callbacks?: VinylGizmoCallbacks) => void;
  onFocusCamera: (focus: ShowroomCameraFocus) => void;
  onResetCamera: () => void;
  onToggleAutoRotate: (enabled: boolean) => void;
  onTestBounce: () => void;
  onOpenGarage: () => void;
  onBack: () => void;
  onDrive: () => void;
}

const TAB_META: { id: ShowroomTab; label: string; focus: ShowroomCameraFocus }[] = [
  { id: 'paint', label: 'Paint', focus: 'hero' },
  { id: 'livery', label: 'Livery', focus: 'hero' },
  { id: 'wheels', label: 'Wheels & Tires', focus: 'wheels' },
  { id: 'parts', label: 'Body & Aero', focus: 'hero' },
  { id: 'suspension', label: 'Suspension', focus: 'stance' },
];

const RIM_THUMBS: Record<RimStyleId, string> = {
  stock: '/thumbs/rims/stock.webp',
  multispoke: '/thumbs/rims/multispoke.webp',
  deepdish: '/thumbs/rims/deepdish.webp',
  forgedmesh: '/thumbs/rims/forgedmesh.webp',
  monoblock: '/thumbs/rims/monoblock.webp',
};

const FINISH_OPTIONS: { id: PaintFinish; label: string; clearcoat: number; roughness: number }[] = [
  { id: 'gloss', label: 'Gloss', clearcoat: 1.0, roughness: 0.08 },
  { id: 'metallic', label: 'Metallic', clearcoat: 1.0, roughness: 0.14 },
  { id: 'satin', label: 'Satin', clearcoat: 0.42, roughness: 0.34 },
  { id: 'matte', label: 'Matte', clearcoat: 0.05, roughness: 0.72 },
  { id: 'pearlescent', label: 'Pearl', clearcoat: 1.0, roughness: 0.12 },
];

const RIM_FINISH_OPTIONS: { id: RimFinish; label: string }[] = [
  { id: 'metallic', label: 'Alloy' },
  { id: 'chrome', label: 'Chrome' },
  { id: 'gloss', label: 'Gloss' },
  { id: 'matte', label: 'Matte' },
];

type ShapeCategory = 'all' | 'shapes' | 'racing' | 'text';

const SHAPE_CATALOG: {
  kind: LiveryLayerKind;
  label: string;
  cat: Exclude<ShapeCategory, 'all'>;
  defaultText: string;
  defaultColor: string;
}[] = [
  // Basic geometric shapes
  { kind: 'square', label: 'Square', cat: 'shapes', defaultText: '', defaultColor: '#ffffff' },
  { kind: 'rect', label: 'Bar', cat: 'shapes', defaultText: '', defaultColor: '#ffffff' },
  { kind: 'circle', label: 'Circle', cat: 'shapes', defaultText: '', defaultColor: '#ffffff' },
  { kind: 'ring', label: 'Ring', cat: 'shapes', defaultText: '', defaultColor: '#f59e0b' },
  { kind: 'triangle', label: 'Triangle', cat: 'shapes', defaultText: '', defaultColor: '#ffffff' },
  { kind: 'diamond', label: 'Diamond', cat: 'shapes', defaultText: '', defaultColor: '#f59e0b' },
  { kind: 'hexagon', label: 'Hexagon', cat: 'shapes', defaultText: '', defaultColor: '#ffffff' },
  { kind: 'half_circle', label: 'Arch', cat: 'shapes', defaultText: '', defaultColor: '#ffffff' },
  // Racing / drift vinyl shapes
  { kind: 'stripe', label: 'Stripe', cat: 'racing', defaultText: '', defaultColor: '#f59e0b' },
  { kind: 'slash', label: 'Slash', cat: 'racing', defaultText: '', defaultColor: '#ef4444' },
  { kind: 'chevron', label: 'Chevron', cat: 'racing', defaultText: '', defaultColor: '#f59e0b' },
  { kind: 'arrow', label: 'Arrow', cat: 'racing', defaultText: '', defaultColor: '#ffffff' },
  { kind: 'bolt', label: 'Bolt', cat: 'racing', defaultText: '', defaultColor: '#facc15' },
  { kind: 'flame', label: 'Flame', cat: 'racing', defaultText: '', defaultColor: '#f97316' },
  { kind: 'wing', label: 'Wing', cat: 'racing', defaultText: '', defaultColor: '#ffffff' },
  { kind: 'checker', label: 'Checker', cat: 'racing', defaultText: '', defaultColor: '#ffffff' },
  { kind: 'claw', label: 'Claw', cat: 'racing', defaultText: '', defaultColor: '#ef4444' },
  { kind: 'star', label: 'Star', cat: 'racing', defaultText: '', defaultColor: '#fbbf24' },
  { kind: 'shield', label: 'Crest', cat: 'racing', defaultText: '', defaultColor: '#ffffff' },
  { kind: 'heart', label: 'Heart', cat: 'racing', defaultText: '', defaultColor: '#f43f5e' },
  // Numbers & text
  { kind: 'number', label: 'Race #', cat: 'text', defaultText: '82', defaultColor: '#09090b' },
  { kind: 'text', label: 'Text', cat: 'text', defaultText: 'APEX', defaultColor: '#ffffff' },
];

const STICKER_PLACEMENTS: { label: string; x: number; y: number; mirror: boolean; focus: ShowroomCameraFocus }[] = [
  { label: 'Left Side', x: 0.83, y: 0.50, mirror: false, focus: 'hero' },
  { label: 'Right Side', x: 0.17, y: 0.50, mirror: false, focus: 'hero' },
  { label: 'Hood', x: 0.50, y: 0.74, mirror: false, focus: 'hero' },
  { label: 'Roof', x: 0.50, y: 0.46, mirror: false, focus: 'top' },
  { label: 'Rear', x: 0.50, y: 0.16, mirror: false, focus: 'rear' },
];

const LAYER_QUICK_COLORS = [
  '#ffffff', '#09090b', '#f59e0b', '#ea580c',
  '#ef4444', '#f43f5e', '#a855f7', '#38bdf8',
  '#2563eb', '#10b981', '#84cc16', '#facc15',
];

const CAMERA_ANGLES: { id: ShowroomCameraFocus; label: string }[] = [
  { id: 'hero', label: 'Hero' },
  { id: 'wheels', label: 'Wheels' },
  { id: 'stance', label: 'Stance' },
  { id: 'rear', label: 'Rear' },
  { id: 'top', label: 'Top' },
];

const TIRE_COMPOUND_ORDER: TireCompoundId[] = ['street', 'sport', 'drift', 'offroad'];
const MAX_STRIPPED_KG = REMOVABLE_PART_META.reduce((sum, p) => sum + p.massKg, 0);

function normalizeHex(raw: string): string | null {
  const clean = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean.toLowerCase();
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean.toLowerCase()}`;
  return null;
}

/** Visual graphic swatch for each base livery wrap pattern */
function PatternPreviewSvg({
  pattern,
  baseColor,
  primary,
  secondary,
}: {
  pattern: LiveryPatternId;
  baseColor: string;
  primary: string;
  secondary: string;
}): React.ReactElement {
  return (
    <svg viewBox="0 0 120 56" className="shw-pattern-svg" aria-hidden="true">
      <rect x="0" y="0" width="120" height="56" rx="4" fill={baseColor} />
      {pattern === 'racing_stripes' && (
        <>
          <rect x="0" y="18" width="120" height="8" fill={primary} />
          <rect x="0" y="30" width="120" height="8" fill={primary} />
          <rect x="0" y="15.5" width="120" height="1.6" fill={secondary} />
          <rect x="0" y="38.9" width="120" height="1.6" fill={secondary} />
        </>
      )}
      {pattern === 'side_stripe' && (
        <>
          <polygon points="0,33 120,25 120,37 0,44" fill={primary} />
          <polygon points="0,45 120,38 120,41 0,48" fill={secondary} />
        </>
      )}
      {pattern === 'two_tone' && (
        <>
          <rect x="0" y="0" width="120" height="27" fill={primary} />
          <rect x="0" y="26" width="120" height="3.2" fill={secondary} />
        </>
      )}
      {pattern === 'chevron' && (
        <>
          <polygon points="10,56 36,0 54,0 28,56" fill={primary} />
          <polygon points="44,56 70,0 84,0 58,56" fill={secondary} />
          <polygon points="74,56 100,0 112,0 86,56" fill={primary} opacity="0.82" />
        </>
      )}
      {pattern === 'text' && (
        <>
          <text x="60" y="33" textAnchor="middle" fill={primary} stroke={secondary} strokeWidth="1.5" fontSize="19" fontWeight="900" fontStyle="italic">TEXT</text>
          <rect x="20" y="40" width="80" height="3" rx="1.5" fill={secondary} opacity="0.88" />
        </>
      )}
      {pattern === 'camo_geo' && (
        <>
          <polygon points="4,8 34,2 26,30" fill={primary} opacity="0.85" />
          <polygon points="30,18 68,4 58,40" fill={secondary} opacity="0.7" />
          <polygon points="62,6 102,14 78,48" fill={primary} opacity="0.82" />
          <polygon points="88,2 120,10 112,52 84,36" fill={secondary} opacity="0.65" />
          <polygon points="8,36 46,32 34,56 2,54" fill={secondary} opacity="0.68" />
        </>
      )}
      {pattern === 'flames' && (
        <>
          <path d="M0,56 Q22,12 46,32 Q66,6 88,28 Q106,12 120,24 L120,56 Z" fill={secondary} />
          <path d="M0,56 Q24,22 46,38 Q68,16 88,34 Q108,20 120,30 L120,56 Z" fill={primary} />
        </>
      )}
      {pattern === 'tribal_drift' && (
        <>
          <path d="M6,44 Q52,18 112,10 Q68,28 24,48 Z" fill={primary} />
          <path d="M16,52 Q62,30 116,24 Q74,38 36,54 Z" fill={secondary} />
        </>
      )}
      {pattern === 'cyber_hex' && (
        <>
          <polygon points="22,14 34,14 40,24 34,34 22,34 16,24" fill={primary} opacity="0.45" stroke={primary} strokeWidth="1.5" />
          <polygon points="46,14 58,14 64,24 58,34 46,34 40,24" fill="none" stroke={primary} strokeWidth="1.5" />
          <polygon points="70,14 82,14 88,24 82,34 70,34 64,24" fill={secondary} opacity="0.55" stroke={primary} strokeWidth="1.5" />
          <polygon points="34,34 46,34 52,44 46,54 34,54 28,44" fill={primary} opacity="0.35" stroke={primary} strokeWidth="1.5" />
          <polygon points="58,34 70,34 76,44 70,54 58,54 52,44" fill="none" stroke={primary} strokeWidth="1.5" />
        </>
      )}
      {pattern === 'rally_checker' && (
        <>
          <rect x="8" y="8" width="12" height="12" fill={primary} />
          <rect x="32" y="8" width="12" height="12" fill={secondary} />
          <rect x="20" y="20" width="12" height="12" fill={secondary} />
          <rect x="44" y="20" width="12" height="12" fill={primary} />
          <rect x="8" y="32" width="12" height="12" fill={secondary} />
          <rect x="32" y="32" width="12" height="12" fill={primary} />
          <rect x="56" y="32" width="12" height="12" fill={secondary} opacity="0.65" />
        </>
      )}
      {pattern === 'gulf_heritage' && (
        <>
          <rect x="0" y="18" width="120" height="20" fill={primary} />
          <rect x="0" y="14" width="120" height="2.2" fill={secondary} />
          <rect x="0" y="39.8" width="120" height="2.2" fill={secondary} />
          <circle cx="92" cy="28" r="11" fill={secondary} stroke={primary} strokeWidth="2.5" />
        </>
      )}
      {pattern === 'lightning_bolt' && (
        <>
          <polygon points="10,44 54,20 46,30 112,10 64,36 72,26" fill={secondary} />
          <polygon points="8,42 52,18 44,28 110,8 62,34 70,24" fill={primary} />
        </>
      )}
      {pattern === 'sunburst_jdm' && (
        <>
          <polygon points="60,34 0,0 24,0" fill={primary} opacity="0.85" />
          <polygon points="60,34 48,0 72,0" fill={primary} opacity="0.85" />
          <polygon points="60,34 96,0 120,0" fill={primary} opacity="0.85" />
          <polygon points="60,34 120,20 120,42" fill={primary} opacity="0.85" />
          <polygon points="60,34 0,20 0,42" fill={primary} opacity="0.85" />
          <circle cx="60" cy="34" r="10" fill={primary} />
        </>
      )}
      <rect x="0" y="0" width="120" height="22" fill="url(#shwGloss)" opacity="0.22" />
      <defs>
        <linearGradient id="shwGloss" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>
    </svg>
  );
}

/** Crisp visual artwork for all 22 vinyl shapes & stickers */
function StickerArtworkSvg({ kind, color }: { kind: LiveryLayerKind; color: string }): React.ReactElement {
  switch (kind) {
    case 'square':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <rect x="16" y="7" width="32" height="32" fill={color} />
        </svg>
      );
    case 'rect':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <rect x="6" y="14" width="52" height="18" fill={color} />
        </svg>
      );
    case 'circle':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <circle cx="32" cy="23" r="16" fill={color} />
        </svg>
      );
    case 'ring':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <circle cx="32" cy="23" r="14" fill="none" stroke={color} strokeWidth="5.5" />
        </svg>
      );
    case 'triangle':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="32,6 52,39 12,39" fill={color} />
        </svg>
      );
    case 'diamond':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="32,5 50,23 32,41 14,23" fill={color} />
        </svg>
      );
    case 'hexagon':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="32,5 48,14 48,32 32,41 16,32 16,14" fill={color} />
        </svg>
      );
    case 'half_circle':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <path d="M12,33 A20,20 0 0,1 52,33 Z" fill={color} />
        </svg>
      );
    case 'stripe':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="10,16 58,16 52,30 4,30" fill={color} />
        </svg>
      );
    case 'slash':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="10,39 20,7 27,7 17,39" fill={color} />
          <polygon points="24,39 34,7 41,7 31,39" fill={color} />
          <polygon points="38,39 48,7 55,7 45,39" fill={color} />
        </svg>
      );
    case 'chevron':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="14,35 32,10 50,35 41,35 32,22 23,35" fill={color} />
        </svg>
      );
    case 'arrow':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="32,6 48,22 38,22 38,40 26,40 26,22 16,22" fill={color} />
        </svg>
      );
    case 'bolt':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="36,4 19,25 31,25 27,42 45,20 33,20" fill={color} />
        </svg>
      );
    case 'flame':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <path d="M6,30 Q24,6 58,18 Q38,22 49,30 Q32,28 38,38 Q20,38 6,30 Z" fill={color} />
        </svg>
      );
    case 'wing':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="8,11 56,11 49,19 15,19" fill={color} />
          <polygon points="14,22 50,22 44,29 20,29" fill={color} />
          <polygon points="20,32 44,32 39,38 25,38" fill={color} />
        </svg>
      );
    case 'checker':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <rect x="8" y="13" width="12" height="10" fill={color} />
          <rect x="32" y="13" width="12" height="10" fill={color} />
          <rect x="20" y="23" width="12" height="10" fill={color} />
          <rect x="44" y="23" width="12" height="10" fill={color} />
        </svg>
      );
    case 'claw':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <path d="M18,7 Q23,23 19,39 Q20,23 14,7 Z" fill={color} />
          <path d="M31,7 Q36,23 32,39 Q33,23 27,7 Z" fill={color} />
          <path d="M44,7 Q49,23 45,39 Q46,23 40,7 Z" fill={color} />
        </svg>
      );
    case 'star':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="32,5 37,18 51,18 40,26 44,40 32,32 20,40 24,26 13,18 27,18" fill={color} />
        </svg>
      );
    case 'shield':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <path d="M32 5 L49 12 V24 C49 33 41 39 32 42 C23 39 15 33 15 24 V12 Z" fill={color} />
        </svg>
      );
    case 'heart':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <path d="M32,40 C10,27 12,7 32,18 C52,7 54,27 32,40 Z" fill={color} />
        </svg>
      );
    case 'number':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <rect x="6" y="6" width="52" height="34" rx="4" fill="#ffffff" stroke="#09090b" strokeWidth="2.5" />
          <text
            x="32"
            y="30"
            textAnchor="middle"
            fill="#09090b"
            fontFamily="Inter, system-ui, sans-serif"
            fontWeight="900"
            fontStyle="italic"
            fontSize="22"
          >
            82
          </text>
        </svg>
      );
    case 'text':
    default:
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <text
            x="32"
            y="29"
            textAnchor="middle"
            fill={color}
            fontFamily="Inter, system-ui, sans-serif"
            fontWeight="900"
            fontStyle="italic"
            fontSize="17"
            letterSpacing="1"
          >
            APEX
          </text>
        </svg>
      );
  }
}

export const CarShowroom: React.FC<CarShowroomProps> = ({
  carId,
  carName,
  baseMassKg,
  currentMassKg,
  fps,
  customization,
  onChange,
  onResetStock,
  onFocusCamera,
  onResetCamera,
  onToggleAutoRotate,
  onTestBounce,
  onOpenGarage,
  onBack,
  onCaptureThumbnail,
  onSyncVinylGizmo,
  onDrive,
}) => {
  const [activeTab, setActiveTab] = useState<ShowroomTab>('paint');
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [autoRotate, setAutoRotate] = useState(false);
  const [activeAngle, setActiveAngle] = useState<ShowroomCameraFocus>('hero');
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(
    () => customization.livery.layers[0]?.id ?? null,
  );
  const [shapeCategory, setShapeCategory] = useState<ShapeCategory>('all');
  const [hexDraft, setHexDraft] = useState(customization.paint.colorHex);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [presets, setPresets] = useState<SavedCustomPreset[]>(() => listSavedPresets(carId));

  const customRef = useRef(customization);
  customRef.current = customization;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    setHexDraft(customization.paint.colorHex);
  }, [customization.paint.colorHex]);

  useEffect(() => {
    setPresets(listSavedPresets(carId));
    setSelectedLayerId(customization.livery.layers[0]?.id ?? null);
  }, [carId]);

  useEffect(() => {
    if (selectedLayerId && !customization.livery.layers.some((l) => l.id === selectedLayerId)) {
      setSelectedLayerId(customization.livery.layers[0]?.id ?? null);
    }
  }, [customization.livery.layers, selectedLayerId]);

  // Sync 3D Showroom Blue Rotation Ring Gizmo & Direct-Drag on the car when on Livery tab
  useEffect(() => {
    if (!onSyncVinylGizmo) return;
    if (activeTab !== 'livery' || customization.livery.layers.length === 0) {
      onSyncVinylGizmo(null);
      return;
    }
    onSyncVinylGizmo(
      {
        layers: customization.livery.layers.map((l) => ({
          id: l.id,
          x: l.x,
          y: l.y,
          rotation: l.rotation,
          scale: l.scale,
        })),
        selectedId: selectedLayerId,
      },
      {
        onSelect: (id) => setSelectedLayerId(id),
        onTransform: (id, patch) => {
          const next = cloneCustomization(customRef.current);
          const target = next.livery.layers.find((l) => l.id === id);
          if (!target) return;
          if (patch.x !== undefined) target.x = patch.x;
          if (patch.y !== undefined) target.y = patch.y;
          if (patch.rotation !== undefined) target.rotation = patch.rotation;
          onChangeRef.current(next);
        },
      },
    );
  }, [activeTab, customization.livery.layers, selectedLayerId, onSyncVinylGizmo]);

  // Ensure auto-rotate & 3D vinyl gizmo turn off when unmounting showroom
  useEffect(() => {
    return () => {
      onToggleAutoRotate(false);
      onSyncVinylGizmo?.(null);
    };
  }, []);

  const strippedKg = computeStrippedMassKg(customization.removedParts);
  const stats = computeLiveTireStats(customization);
  const selectedLayer = customization.livery.layers.find((l) => l.id === selectedLayerId) ?? null;
  const visibleShapes = shapeCategory === 'all'
    ? SHAPE_CATALOG
    : SHAPE_CATALOG.filter((s) => s.cat === shapeCategory);

  const updateCustom = (mutator: (draft: VehicleCustomization) => void) => {
    const next = cloneCustomization(customization);
    mutator(next);
    onChange(next);
  };

  const handleTabSelect = (tab: (typeof TAB_META)[number]) => {
    setActiveTab(tab.id);
    setPanelCollapsed(false);
    setActiveAngle(tab.focus);
    onFocusCamera(tab.focus);
  };

  const handleAngleSelect = (focus: ShowroomCameraFocus) => {
    setActiveAngle(focus);
    onFocusCamera(focus);
  };

  const handleToggleAuto = () => {
    const next = !autoRotate;
    setAutoRotate(next);
    onToggleAutoRotate(next);
  };

  const handleAddLayer = (item: (typeof SHAPE_CATALOG)[number]) => {
    const id = `lyr_${Date.now().toString(36)}_${Math.floor(Math.random() * 999)}`;
    const layer: LiveryLayer = {
      id,
      kind: item.kind,
      text: item.defaultText,
      color: selectedLayer?.color ?? item.defaultColor,
      x: 0.50,
      y: 0.72,
      scale: 0.95,
      scaleX: 1.0,
      scaleY: 1.0,
      rotation: 0,
      opacity: 1.0,
      mirror: false,
    };
    updateCustom((d) => {
      d.livery.layers.push(layer);
    });
    setSelectedLayerId(id);
    setActiveAngle('hero');
    onFocusCamera('hero');
  };

  const handleDuplicateLayer = (id: string) => {
    const src = customization.livery.layers.find((l) => l.id === id);
    if (!src) return;
    const copyId = `lyr_${Date.now().toString(36)}_${Math.floor(Math.random() * 999)}`;
    const copy: LiveryLayer = {
      ...src,
      id: copyId,
      x: Math.min(0.96, src.x + 0.04),
      y: Math.max(0.06, src.y - 0.04),
    };
    updateCustom((d) => {
      d.livery.layers.push(copy);
    });
    setSelectedLayerId(copyId);
  };

  const handleMoveLayer = (id: string, dir: -1 | 1) => {
    updateCustom((d) => {
      const idx = d.livery.layers.findIndex((l) => l.id === id);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= d.livery.layers.length) return;
      const [item] = d.livery.layers.splice(idx, 1);
      d.livery.layers.splice(nextIdx, 0, item);
    });
  };

  const handleUpdateLayer = (id: string, patch: Partial<LiveryLayer>) => {
    updateCustom((d) => {
      const target = d.livery.layers.find((l) => l.id === id);
      if (target) Object.assign(target, patch);
    });
  };

  const handleDeleteLayer = (id: string) => {
    const remaining = customization.livery.layers.filter((l) => l.id !== id);
    updateCustom((d) => {
      d.livery.layers = d.livery.layers.filter((l) => l.id !== id);
    });
    setSelectedLayerId(remaining[0]?.id ?? null);
  };

  const handleSavePreset = () => {
    const label = presetName.trim() || `${TIRE_COMPOUND_SPECS[customization.wheels.tireCompound].name.split(' ')[0]} Setup`;
    const thumb = onCaptureThumbnail?.() || undefined;
    const updated = saveNamedPreset(carId, label, customization, thumb);
    setPresets(updated);
    setPresetName('');
    setSavedNotice(`Saved "${label}"`);
    window.setTimeout(() => setSavedNotice(null), 2200);
  };

  return (
    <div className="shw-root">
      {/* Top Studio Bar */}
      <header className="shw-topbar">
        <div className="shw-topbar-left">
          <button type="button" className="shw-ghost-btn" onClick={onBack}>
            ← Back
          </button>
          <div className="shw-brand-block">
            <span className="shw-eyebrow">SHOWROOM // CUSTOMIZE</span>
            <h1 className="shw-car-title">{carName}</h1>
          </div>
          <div className="shw-mass-pill" title={`Base stock mass: ${baseMassKg} kg`}>
            <span className="shw-mass-val">{currentMassKg} kg</span>
            {strippedKg > 0 && <span className="shw-mass-delta">-{strippedKg} kg</span>}
          </div>
        </div>

        <div className="shw-topbar-actions">
          <button type="button" className="shw-tool-btn" onClick={onOpenGarage}>
            Garage
          </button>
          <button
            type="button"
            className={`shw-tool-btn ${autoRotate ? 'active' : ''}`}
            onClick={handleToggleAuto}
          >
            {autoRotate ? 'Spin: ON' : 'Auto-Spin'}
          </button>
          <button
            type="button"
            className="shw-tool-btn"
            onClick={() => {
              setActiveAngle('hero');
              onResetCamera();
            }}
          >
            Reset View
          </button>
          <button
            type="button"
            className={`shw-tool-btn ${panelCollapsed ? 'active' : ''}`}
            onClick={() => setPanelCollapsed((v) => !v)}
          >
            {panelCollapsed ? 'Show Studio' : 'Hide Panel'}
          </button>
          <span className="shw-fps-pill">{Math.round(fps)} FPS</span>
        </div>
      </header>

      {/* Camera Quick-Angle Pills + Orbit Hint (floating bottom-right over 3D viewport) */}
      <div className="shw-cam-dock">
        <div className="shw-angle-pills">
          {CAMERA_ANGLES.map((ang) => (
            <button
              key={ang.id}
              type="button"
              className={`shw-angle-pill ${activeAngle === ang.id ? 'active' : ''}`}
              onClick={() => handleAngleSelect(ang.id)}
            >
              {ang.label}
            </button>
          ))}
        </div>
        <div className="shw-orbit-hint">Drag to Orbit • Scroll / Pinch to Zoom</div>
      </div>

      {/* Collapsed Floating CTA */}
      {panelCollapsed && (
        <div className="shw-collapsed-bar">
          <button
            type="button"
            className="shw-ghost-btn"
            onClick={() => setPanelCollapsed(false)}
          >
            Open Customizer
          </button>
          <button type="button" className="aaa-skew-btn primary shw-drive-compact" onClick={onDrive}>
            <span>DRIVE / ENTER ARENA →</span>
          </button>
        </div>
      )}

      {/* Main Collapsible Left Customization Drawer */}
      {!panelCollapsed && (
        <aside className="shw-drawer" aria-label="Vehicle Customization Panel">
          {/* Category Tabs */}
          <nav className="shw-tabs" role="tablist">
            {TAB_META.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`shw-tab-btn ${activeTab === tab.id ? 'active' : ''}`}
                onClick={() => handleTabSelect(tab)}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          {/* Scrollable Tab Body */}
          <div className="shw-drawer-body">
            {/* ---------------- 1. PAINT TAB ---------------- */}
            {activeTab === 'paint' && (
              <div className="shw-section-stack">
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Factory &amp; Studio Swatches</span>
                    <span className="shw-mono-tag">
                      {getPaintPresetName(customization.paint.colorHex)} · {customization.paint.colorHex.toUpperCase()}
                    </span>
                  </div>
                  <div className="shw-swatch-grid">
                    {PAINT_PRESETS.map((p) => {
                      const active = customization.paint.colorHex.toLowerCase() === p.hex.toLowerCase();
                      return (
                        <button
                          key={p.name}
                          type="button"
                          title={`${p.name} (${p.finish})`}
                          className={`shw-swatch-btn ${active ? 'active' : ''}`}
                          style={{ background: p.hex }}
                          onClick={() => {
                            const fMeta = FINISH_OPTIONS.find((f) => f.id === p.finish) ?? FINISH_OPTIONS[1];
                            updateCustom((d) => {
                              d.paint.colorHex = p.hex;
                              d.paint.finish = p.finish;
                              d.paint.clearcoat = fMeta.clearcoat;
                              d.paint.roughness = fMeta.roughness;
                              if (p.pearlHex) d.paint.pearlHex = p.pearlHex;
                            });
                          }}
                        />
                      );
                    })}
                  </div>
                </div>

                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Custom HEX Paint</span>
                  </div>
                  <div className="shw-hex-row">
                    <input
                      type="color"
                      aria-label="Custom Body Paint Color"
                      className="shw-color-picker"
                      value={customization.paint.colorHex}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateCustom((d) => {
                          d.paint.colorHex = val;
                        });
                      }}
                    />
                    <input
                      type="text"
                      aria-label="HEX Paint Code"
                      className="shw-hex-input"
                      maxLength={7}
                      value={hexDraft}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setHexDraft(raw);
                        const parsed = normalizeHex(raw);
                        if (parsed) {
                          updateCustom((d) => {
                            d.paint.colorHex = parsed;
                          });
                        }
                      }}
                    />
                  </div>
                </div>

                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Surface Finish</span>
                  </div>
                  <div className="shw-pill-row">
                    {FINISH_OPTIONS.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        className={`shw-pill-btn ${customization.paint.finish === f.id ? 'active' : ''}`}
                        onClick={() =>
                          updateCustom((d) => {
                            d.paint.finish = f.id;
                            d.paint.clearcoat = f.clearcoat;
                            d.paint.roughness = f.roughness;
                          })
                        }
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {customization.paint.finish === 'pearlescent' && (
                  <div className="shw-group">
                    <div className="shw-group-head">
                      <span>Pearlescent Sheen Accent</span>
                      <span className="shw-mono-tag">{customization.paint.pearlHex.toUpperCase()}</span>
                    </div>
                    <div className="shw-hex-row">
                      <input
                        type="color"
                        aria-label="Pearl Sheen Color"
                        className="shw-color-picker"
                        value={customization.paint.pearlHex}
                        onChange={(e) =>
                          updateCustom((d) => {
                            d.paint.pearlHex = e.target.value;
                          })
                        }
                      />
                      <div className="shw-mini-swatches">
                        {['#f59e0b', '#38bdf8', '#f43f5e', '#a855f7', '#22c55e'].map((hx) => (
                          <button
                            key={hx}
                            type="button"
                            className={`shw-mini-dot ${customization.paint.pearlHex === hx ? 'active' : ''}`}
                            style={{ background: hx }}
                            onClick={() =>
                              updateCustom((d) => {
                                d.paint.pearlHex = hx;
                              })
                            }
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                <div className="shw-group">
                  <div className="shw-slider-row">
                    <div className="shw-slider-head">
                      <span>Clearcoat Coat</span>
                      <span>{Math.round(customization.paint.clearcoat * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.02}
                      value={customization.paint.clearcoat}
                      onChange={(e) =>
                        updateCustom((d) => {
                          d.paint.clearcoat = parseFloat(e.target.value);
                        })
                      }
                    />
                  </div>
                  <div className="shw-slider-row">
                    <div className="shw-slider-head">
                      <span>Paint Roughness</span>
                      <span>{customization.paint.roughness.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.04}
                      max={0.92}
                      step={0.02}
                      value={customization.paint.roughness}
                      onChange={(e) =>
                        updateCustom((d) => {
                          d.paint.roughness = parseFloat(e.target.value);
                        })
                      }
                    />
                  </div>
                </div>
              </div>
            )}

            {/* ---------------- 2. LIVERY & VINYL SHAPES TAB ---------------- */}
            {activeTab === 'livery' && (
              <div className="shw-section-stack">
                {/* 22-Shape Vinyl Library */}
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Add Vinyl Shape ({SHAPE_CATALOG.length})</span>
                    {(customization.livery.pattern !== 'none' || customization.livery.layers.length > 0) && (
                      <button
                        type="button"
                        className="shw-inline-link"
                        onClick={() => {
                          updateCustom((d) => {
                            d.livery.pattern = 'none';
                            d.livery.layers = [];
                          });
                          setSelectedLayerId(null);
                        }}
                      >
                        Clear All
                      </button>
                    )}
                  </div>

                  <div className="shw-shape-cats">
                    {([
                      { id: 'all', label: 'All' },
                      { id: 'shapes', label: 'Shapes' },
                      { id: 'racing', label: 'Racing' },
                      { id: 'text', label: 'Text' },
                    ] as { id: ShapeCategory; label: string }[]).map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        className={`shw-pill-btn ${shapeCategory === cat.id ? 'active' : ''}`}
                        onClick={() => setShapeCategory(cat.id)}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>

                  <div className="shw-shape-grid">
                    {visibleShapes.map((item) => (
                      <button
                        key={item.kind}
                        type="button"
                        className="shw-sticker-card"
                        title={`Add ${item.label}`}
                        onClick={() => handleAddLayer(item)}
                      >
                        <div className="shw-sticker-thumb">
                          <StickerArtworkSvg kind={item.kind} color={item.defaultColor} />
                        </div>
                        <span className="shw-card-caption">{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Selected Shape Transform, Placement, Rotation, Stretch & Color */}
                {selectedLayer && (
                  <div className="shw-group">
                    <div className="shw-group-head">
                      <span>Edit Selected: {selectedLayer.kind.replace('_', ' ').toUpperCase()}</span>
                      <button
                        type="button"
                        className="shw-inline-link"
                        onClick={() => handleDuplicateLayer(selectedLayer.id)}
                      >
                        + Duplicate
                      </button>
                    </div>

                    <div className="shw-subbox">
                      <div className="shw-place-row">
                        {STICKER_PLACEMENTS.map((pl) => (
                          <button
                            key={pl.label}
                            type="button"
                            className="shw-pill-btn"
                            onClick={() => {
                              handleUpdateLayer(selectedLayer.id, {
                                x: pl.x,
                                y: pl.y,
                                mirror: pl.mirror,
                              });
                              setActiveAngle(pl.focus);
                              onFocusCamera(pl.focus);
                            }}
                          >
                            {pl.label}
                          </button>
                        ))}
                      </div>

                      {(selectedLayer.kind === 'text' || selectedLayer.kind === 'number') && (
                        <div className="shw-text-row">
                          <span>{selectedLayer.kind === 'number' ? 'Number' : 'Text'}</span>
                          <input
                            type="text"
                            maxLength={selectedLayer.kind === 'number' ? 4 : 14}
                            className="shw-hex-input"
                            value={selectedLayer.text}
                            onChange={(e) => handleUpdateLayer(selectedLayer.id, { text: e.target.value })}
                          />
                        </div>
                      )}

                      <div className="shw-hex-row">
                        <input
                          type="color"
                          aria-label="Shape Color"
                          className="shw-color-picker"
                          value={selectedLayer.color}
                          onChange={(e) => handleUpdateLayer(selectedLayer.id, { color: e.target.value })}
                        />
                        <div className="shw-mini-swatches">
                          {LAYER_QUICK_COLORS.map((c) => (
                            <button
                              key={c}
                              type="button"
                              className={`shw-mini-dot ${selectedLayer.color.toLowerCase() === c ? 'active' : ''}`}
                              style={{ background: c }}
                              onClick={() => handleUpdateLayer(selectedLayer.id, { color: c })}
                            />
                          ))}
                        </div>
                      </div>

                      {/* Intuitive 2D Drag-to-Move Pad + Fine D-Pad */}
                      <div className="shw-move-deck">
                        <div
                          className="shw-drag-pad"
                          role="application"
                          aria-label="Drag to position vinyl shape on car"
                          onPointerDown={(e) => {
                            e.currentTarget.setPointerCapture(e.pointerId);
                            const rect = e.currentTarget.getBoundingClientRect();
                            const nx = Math.max(0.01, Math.min(0.99, (e.clientX - rect.left) / Math.max(1, rect.width)));
                            const ny = Math.max(0.02, Math.min(0.98, 1 - (e.clientY - rect.top) / Math.max(1, rect.height)));
                            handleUpdateLayer(selectedLayer.id, {
                              x: Number(nx.toFixed(3)),
                              y: Number(ny.toFixed(3)),
                            });
                          }}
                          onPointerMove={(e) => {
                            if ((e.buttons & 1) === 0 && e.pointerType === 'mouse') return;
                            const rect = e.currentTarget.getBoundingClientRect();
                            const nx = Math.max(0.01, Math.min(0.99, (e.clientX - rect.left) / Math.max(1, rect.width)));
                            const ny = Math.max(0.02, Math.min(0.98, 1 - (e.clientY - rect.top) / Math.max(1, rect.height)));
                            handleUpdateLayer(selectedLayer.id, {
                              x: Number(nx.toFixed(3)),
                              y: Number(ny.toFixed(3)),
                            });
                          }}
                        >
                          <span className="shw-pad-lbl top">FRONT</span>
                          <span className="shw-pad-lbl bot">REAR</span>
                          <span className="shw-pad-lbl left">R</span>
                          <span className="shw-pad-lbl right">L</span>
                          <div className="shw-pad-guide-v" />
                          <div className="shw-pad-guide-h" />
                          <div
                            className="shw-pad-handle"
                            style={{
                              left: `${selectedLayer.x * 100}%`,
                              top: `${(1 - selectedLayer.y) * 100}%`,
                              background: selectedLayer.color,
                            }}
                          />
                        </div>

                        <div className="shw-dpad" aria-label="Nudge shape position">
                          <div />
                          <button
                            type="button"
                            className="shw-dpad-btn"
                            title="Move Forward"
                            onClick={() =>
                              handleUpdateLayer(selectedLayer.id, {
                                y: Math.min(0.98, Number((selectedLayer.y + 0.025).toFixed(3))),
                              })
                            }
                          >
                            ▲
                          </button>
                          <div />
                          <button
                            type="button"
                            className="shw-dpad-btn"
                            title="Move Left"
                            onClick={() =>
                              handleUpdateLayer(selectedLayer.id, {
                                x: Math.max(0.01, Number((selectedLayer.x - 0.025).toFixed(3))),
                              })
                            }
                          >
                            ◀
                          </button>
                          <button
                            type="button"
                            className="shw-dpad-btn center"
                            title="Center"
                            onClick={() => handleUpdateLayer(selectedLayer.id, { x: 0.5, y: 0.55 })}
                          >
                            ●
                          </button>
                          <button
                            type="button"
                            className="shw-dpad-btn"
                            title="Move Right"
                            onClick={() =>
                              handleUpdateLayer(selectedLayer.id, {
                                x: Math.min(0.99, Number((selectedLayer.x + 0.025).toFixed(3))),
                              })
                            }
                          >
                            ▶
                          </button>
                          <div />
                          <button
                            type="button"
                            className="shw-dpad-btn"
                            title="Move Back"
                            onClick={() =>
                              handleUpdateLayer(selectedLayer.id, {
                                y: Math.max(0.02, Number((selectedLayer.y - 0.025).toFixed(3))),
                              })
                            }
                          >
                            ▼
                          </button>
                          <div />
                        </div>
                      </div>

                      <div className="shw-slider-grid2">
                        <div className="shw-slider-row">
                          <div className="shw-slider-head">
                            <span>Size</span>
                            <span>{selectedLayer.scale.toFixed(2)}x</span>
                          </div>
                          <input
                            type="range"
                            min={0.15}
                            max={3.0}
                            step={0.05}
                            value={selectedLayer.scale}
                            onChange={(e) => handleUpdateLayer(selectedLayer.id, { scale: parseFloat(e.target.value) })}
                          />
                        </div>
                        <div className="shw-slider-row">
                          <div className="shw-slider-head">
                            <span>Rotate</span>
                            <span>{Math.round(selectedLayer.rotation)}°</span>
                          </div>
                          <input
                            type="range"
                            min={-180}
                            max={180}
                            step={1}
                            value={selectedLayer.rotation}
                            onChange={(e) => handleUpdateLayer(selectedLayer.id, { rotation: parseFloat(e.target.value) })}
                          />
                        </div>
                        <div className="shw-slider-row">
                          <div className="shw-slider-head">
                            <span>Width (X)</span>
                            <span>{(selectedLayer.scaleX ?? 1.0).toFixed(2)}x</span>
                          </div>
                          <input
                            type="range"
                            min={0.25}
                            max={3.5}
                            step={0.05}
                            value={selectedLayer.scaleX ?? 1.0}
                            onChange={(e) => handleUpdateLayer(selectedLayer.id, { scaleX: parseFloat(e.target.value) })}
                          />
                        </div>
                        <div className="shw-slider-row">
                          <div className="shw-slider-head">
                            <span>Height (Y)</span>
                            <span>{(selectedLayer.scaleY ?? 1.0).toFixed(2)}x</span>
                          </div>
                          <input
                            type="range"
                            min={0.25}
                            max={3.5}
                            step={0.05}
                            value={selectedLayer.scaleY ?? 1.0}
                            onChange={(e) => handleUpdateLayer(selectedLayer.id, { scaleY: parseFloat(e.target.value) })}
                          />
                        </div>
                      </div>

                      <div className="shw-layer-footer">
                        <div className="shw-slider-row" style={{ flex: 1 }}>
                          <div className="shw-slider-head">
                            <span>Opacity</span>
                            <span>{Math.round(selectedLayer.opacity * 100)}%</span>
                          </div>
                          <input
                            type="range"
                            min={0.1}
                            max={1}
                            step={0.05}
                            value={selectedLayer.opacity}
                            onChange={(e) => handleUpdateLayer(selectedLayer.id, { opacity: parseFloat(e.target.value) })}
                          />
                        </div>
                        <button
                          type="button"
                          className={`shw-pill-btn ${selectedLayer.mirror ? 'active' : ''}`}
                          onClick={() => handleUpdateLayer(selectedLayer.id, { mirror: !selectedLayer.mirror })}
                        >
                          Mirror L/R
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Applied Layers Stack (Reorder / Duplicate / Delete) */}
                {customization.livery.layers.length > 0 && (
                  <div className="shw-group">
                    <div className="shw-group-head">
                      <span>Layers ({customization.livery.layers.length})</span>
                    </div>
                    <div className="shw-layer-list">
                      {customization.livery.layers.map((lyr, idx) => (
                        <div
                          key={lyr.id}
                          className={`shw-layer-item ${lyr.id === selectedLayerId ? 'active' : ''}`}
                          onClick={() => setSelectedLayerId(lyr.id)}
                        >
                          <span className="shw-layer-dot" style={{ background: lyr.color }} />
                          <span className="shw-layer-name">
                            #{idx + 1} {lyr.kind.replace('_', ' ').toUpperCase()}
                            {lyr.text ? ` "${lyr.text}"` : ''}
                          </span>
                          <div className="shw-layer-actions">
                            <button
                              type="button"
                              className="shw-layer-act"
                              title="Move Up"
                              disabled={idx === 0}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveLayer(lyr.id, -1);
                              }}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              className="shw-layer-act"
                              title="Move Down"
                              disabled={idx === customization.livery.layers.length - 1}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleMoveLayer(lyr.id, 1);
                              }}
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              className="shw-layer-act"
                              title="Duplicate"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDuplicateLayer(lyr.id);
                              }}
                            >
                              ⧉
                            </button>
                            <button
                              type="button"
                              className="shw-layer-del"
                              aria-label="Delete shape"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteLayer(lyr.id);
                              }}
                            >
                              ✕
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Optional Base Wrap Patterns */}
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Base Wrap Pattern</span>
                  </div>
                  <div className="shw-livery-grid">
                    {LIVERY_PATTERN_OPTIONS.map((pat) => {
                      const active = customization.livery.pattern === pat.id;
                      return (
                        <button
                          key={pat.id}
                          type="button"
                          className={`shw-livery-card ${active ? 'active' : ''}`}
                          onClick={() =>
                            updateCustom((d) => {
                              d.livery.pattern = pat.id;
                            })
                          }
                        >
                          <PatternPreviewSvg
                            pattern={pat.id}
                            baseColor={customization.paint.colorHex}
                            primary={customization.livery.primaryColor}
                            secondary={customization.livery.secondaryColor}
                          />
                          <span className="shw-card-caption">{pat.name}</span>
                        </button>
                      );
                    })}
                  </div>

                  {customization.livery.pattern !== 'none' && (
                    <div className="shw-subbox">
                      {customization.livery.pattern === 'text' && (
                        <div className="shw-slider-row" style={{ marginBottom: 8 }}>
                          <div className="shw-slider-head">
                            <span>Custom Car Text</span>
                          </div>
                          <input
                            type="text"
                            maxLength={22}
                            placeholder="Enter your text..."
                            className="shw-text-input"
                            style={{ width: '100%' }}
                            value={customization.livery.customText ?? 'FLEXWEB'}
                            onChange={(e) =>
                              updateCustom((d) => {
                                d.livery.customText = e.target.value;
                              })
                            }
                          />
                        </div>
                      )}
                      <div className="shw-dual-colors">
                        <label className="shw-color-label">
                          <span>Wrap Color</span>
                          <input
                            type="color"
                            value={customization.livery.primaryColor}
                            onChange={(e) =>
                              updateCustom((d) => {
                                d.livery.primaryColor = e.target.value;
                              })
                            }
                          />
                        </label>
                        <label className="shw-color-label">
                          <span>Accent</span>
                          <input
                            type="color"
                            value={customization.livery.secondaryColor}
                            onChange={(e) =>
                              updateCustom((d) => {
                                d.livery.secondaryColor = e.target.value;
                              })
                            }
                          />
                        </label>
                      </div>
                      <div className="shw-slider-row">
                        <div className="shw-slider-head">
                          <span>Wrap Scale</span>
                          <span>{customization.livery.patternScale.toFixed(2)}x</span>
                        </div>
                        <input
                          type="range"
                          min={0.5}
                          max={2.0}
                          step={0.05}
                          value={customization.livery.patternScale}
                          onChange={(e) =>
                            updateCustom((d) => {
                              d.livery.patternScale = parseFloat(e.target.value);
                            })
                          }
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ---------------- 3. WHEELS & TIRES TAB ---------------- */}
            {activeTab === 'wheels' && (
              <div className="shw-section-stack">
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Rim Design</span>
                  </div>
                  <div className="shw-rim-grid">
                    {RIM_STYLE_OPTIONS.map((rim) => {
                      const active = customization.wheels.rimStyle === rim.id;
                      return (
                        <button
                          key={rim.id}
                          type="button"
                          className={`shw-rim-card ${active ? 'active' : ''}`}
                          onClick={() =>
                            updateCustom((d) => {
                              d.wheels.rimStyle = rim.id;
                            })
                          }
                        >
                          <div className="shw-rim-img-wrap">
                            <img src={RIM_THUMBS[rim.id]} alt={rim.name} loading="lazy" />
                          </div>
                          <div className="shw-rim-meta">
                            <div className="shw-option-title">{rim.name}</div>
                            <div className="shw-option-sub">{rim.subtitle}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Rim Color &amp; Finish</span>
                  </div>
                  <div className="shw-hex-row">
                    <input
                      type="color"
                      aria-label="Rim Color"
                      className="shw-color-picker"
                      value={customization.wheels.rimColorHex}
                      onChange={(e) =>
                        updateCustom((d) => {
                          d.wheels.rimColorHex = e.target.value;
                        })
                      }
                    />
                    <div className="shw-mini-swatches">
                      {RIM_COLOR_PRESETS.map((rc) => (
                        <button
                          key={rc.name}
                          type="button"
                          title={rc.name}
                          className={`shw-mini-dot ${customization.wheels.rimColorHex.toLowerCase() === rc.hex.toLowerCase() ? 'active' : ''}`}
                          style={{ background: rc.hex }}
                          onClick={() =>
                            updateCustom((d) => {
                              d.wheels.rimColorHex = rc.hex;
                            })
                          }
                        />
                      ))}
                    </div>
                  </div>

                  <div className="shw-pill-row" style={{ marginTop: 8 }}>
                    {RIM_FINISH_OPTIONS.map((rf) => (
                      <button
                        key={rf.id}
                        type="button"
                        className={`shw-pill-btn ${customization.wheels.rimFinish === rf.id ? 'active' : ''}`}
                        onClick={() =>
                          updateCustom((d) => {
                            d.wheels.rimFinish = rf.id;
                          })
                        }
                      >
                        {rf.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="shw-group">
                  <div className="shw-slider-grid2">
                    <div className="shw-slider-row">
                      <div className="shw-slider-head">
                        <span>Wheel Diameter</span>
                        <span>{Math.round(customization.wheels.wheelSizeScale * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.90}
                        max={1.12}
                        step={0.01}
                        value={customization.wheels.wheelSizeScale}
                        onChange={(e) =>
                          updateCustom((d) => {
                            d.wheels.wheelSizeScale = parseFloat(e.target.value);
                          })
                        }
                      />
                    </div>
                    <div className="shw-slider-row">
                      <div className="shw-slider-head">
                        <span>Stance Offset</span>
                        <span>{Math.round(customization.wheels.wheelOffset * 1000)} mm</span>
                      </div>
                      <input
                        type="range"
                        min={-0.04}
                        max={0.06}
                        step={0.005}
                        value={customization.wheels.wheelOffset}
                        onChange={(e) =>
                          updateCustom((d) => {
                            d.wheels.wheelOffset = parseFloat(e.target.value);
                          })
                        }
                      />
                    </div>
                  </div>
                </div>

                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Tire Compound (Physics Active)</span>
                  </div>
                  <div className="shw-card-list">
                    {TIRE_COMPOUND_ORDER.map((tid) => {
                      const spec = TIRE_COMPOUND_SPECS[tid];
                      const active = customization.wheels.tireCompound === tid;
                      return (
                        <button
                          key={tid}
                          type="button"
                          className={`shw-option-card ${active ? 'active' : ''}`}
                          onClick={() =>
                            updateCustom((d) => {
                              d.wheels.tireCompound = tid;
                            })
                          }
                        >
                          <div className="shw-option-row">
                            <span className="shw-option-title">{spec.name}</span>
                            <span className="shw-mono-tag">μ {spec.tireMu.toFixed(2)}</span>
                          </div>
                          <div className="shw-option-sub">{spec.tagline}</div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Live Stat Bars */}
                  <div className="shw-stats-card">
                    <div className="shw-stat-bar">
                      <div className="shw-stat-head">
                        <span>Lateral &amp; Launch Grip</span>
                        <span>{stats.grip}</span>
                      </div>
                      <div className="shw-stat-track">
                        <div className="shw-stat-fill grip" style={{ width: `${stats.grip}%` }} />
                      </div>
                    </div>
                    <div className="shw-stat-bar">
                      <div className="shw-stat-head">
                        <span>Driftability &amp; Breakaway</span>
                        <span>{stats.driftability}</span>
                      </div>
                      <div className="shw-stat-track">
                        <div className="shw-stat-fill drift" style={{ width: `${stats.driftability}%` }} />
                      </div>
                    </div>
                    <div className="shw-stat-bar">
                      <div className="shw-stat-head">
                        <span>Turn-In Response</span>
                        <span>{stats.response}</span>
                      </div>
                      <div className="shw-stat-track">
                        <div className="shw-stat-fill resp" style={{ width: `${stats.response}%` }} />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ---------------- 4. BODY KITS, SPOILERS & PANELS TAB ---------------- */}
            {activeTab === 'parts' && (
              <div className="shw-section-stack">
                {/* High-Poly Sculpted Body Kits */}
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Body Kits (Aero &amp; Widebody)</span>
                  </div>
                  <div className="shw-card-list">
                    {BODY_KIT_OPTIONS.map((kit) => {
                      const active = (customization.aero?.bodyKit ?? 'stock') === kit.id;
                      return (
                        <button
                          key={kit.id}
                          type="button"
                          className={`shw-option-card ${active ? 'active' : ''}`}
                          onClick={() => {
                            updateCustom((d) => {
                              d.aero.bodyKit = kit.id;
                            });
                            setActiveAngle('hero');
                            onFocusCamera('hero');
                          }}
                        >
                          <div className="shw-option-row">
                            <span className="shw-option-title">{kit.name}</span>
                            {kit.downforceCoef > 0 && (
                              <span className="shw-mono-tag">+{Math.round(kit.downforceCoef * 100)} DF</span>
                            )}
                          </div>
                          <div className="shw-option-sub">{kit.subtitle}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* High-Poly Spoilers & GT Wings */}
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Spoilers &amp; GT Wings</span>
                  </div>
                  <div className="shw-card-list">
                    {SPOILER_OPTIONS.map((sp) => {
                      const active = (customization.aero?.spoiler ?? 'none') === sp.id;
                      return (
                        <button
                          key={sp.id}
                          type="button"
                          className={`shw-option-card ${active ? 'active' : ''}`}
                          onClick={() => {
                            updateCustom((d) => {
                              d.aero.spoiler = sp.id;
                            });
                            setActiveAngle('rear');
                            onFocusCamera('rear');
                          }}
                        >
                          <div className="shw-option-row">
                            <span className="shw-option-title">{sp.name}</span>
                            {sp.rearDownforceCoef > 0 && (
                              <span className="shw-mono-tag">+{Math.round(sp.rearDownforceCoef * 100)} DF</span>
                            )}
                          </div>
                          <div className="shw-option-sub">{sp.subtitle}</div>
                        </button>
                      );
                    })}
                  </div>

                  {(customization.aero?.spoiler ?? 'none') !== 'none' && (
                    <div className="shw-pill-row" style={{ marginTop: 4 }}>
                      {([
                        { id: 'carbon', label: 'Carbon Fiber' },
                        { id: 'paint', label: 'Body Paint' },
                        { id: 'gloss_black', label: 'Gloss Black' },
                      ] as { id: AeroFinish; label: string }[]).map((fin) => (
                        <button
                          key={fin.id}
                          type="button"
                          className={`shw-pill-btn ${(customization.aero?.spoilerFinish ?? 'carbon') === fin.id ? 'active' : ''}`}
                          onClick={() =>
                            updateCustom((d) => {
                              d.aero.spoilerFinish = fin.id;
                            })
                          }
                        >
                          {fin.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Removable Weight-Reduction Panels */}
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Removable Body Panels</span>
                    <div className="shw-inline-btns">
                      <button
                        type="button"
                        className="shw-inline-link"
                        onClick={() =>
                          updateCustom((d) => {
                            (Object.keys(d.removedParts) as RemovablePartId[]).forEach((k) => {
                              d.removedParts[k] = false;
                            });
                          })
                        }
                      >
                        Install All
                      </button>
                      <button
                        type="button"
                        className="shw-inline-link"
                        onClick={() =>
                          updateCustom((d) => {
                            (Object.keys(d.removedParts) as RemovablePartId[]).forEach((k) => {
                              d.removedParts[k] = true;
                            });
                          })
                        }
                      >
                        Strip All
                      </button>
                    </div>
                  </div>

                  <div className="shw-weight-banner">
                    <div className="shw-stat-head">
                      <span>Weight Reduction Savings</span>
                      <span>
                        {strippedKg > 0 ? `-${strippedKg} kg (${currentMassKg} kg curb)` : `${baseMassKg} kg Stock`}
                      </span>
                    </div>
                    <div className="shw-stat-track">
                      <div
                        className="shw-stat-fill drift"
                        style={{ width: `${Math.min(100, Math.round((strippedKg / Math.max(1, MAX_STRIPPED_KG)) * 100))}%` }}
                      />
                    </div>
                  </div>

                  <div className="shw-parts-list">
                    {REMOVABLE_PART_META.map((part) => {
                      const isRemoved = customization.removedParts[part.id];
                      return (
                        <button
                          key={part.id}
                          type="button"
                          className={`shw-part-card ${isRemoved ? 'removed' : 'installed'}`}
                          onClick={() =>
                            updateCustom((d) => {
                              d.removedParts[part.id] = !d.removedParts[part.id];
                            })
                          }
                        >
                          <div className="shw-part-info">
                            <div className="shw-option-title">{part.label}</div>
                            <div className="shw-option-sub">
                              {part.note} • {part.massKg} kg
                            </div>
                          </div>
                          <span className={`shw-part-badge ${isRemoved ? 'removed' : 'installed'}`}>
                            {isRemoved ? 'REMOVED' : 'FITTED'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* ---------------- 5. SUSPENSION TAB ---------------- */}
            {activeTab === 'suspension' && (
              <div className="shw-section-stack">
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Geometry Presets</span>
                  </div>
                  <div className="shw-pill-row">
                    {SUSPENSION_PRESETS.map((sp) => (
                      <button
                        key={sp.name}
                        type="button"
                        className="shw-pill-btn"
                        onClick={() =>
                          updateCustom((d) => {
                            d.suspension = { ...sp.suspension };
                          })
                        }
                      >
                        {sp.name}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="shw-group">
                  <div className="shw-slider-row">
                    <div className="shw-slider-head">
                      <span>Ride Height</span>
                      <span>
                        {customization.suspension.rideHeight > 0 ? '+' : ''}
                        {Math.round(customization.suspension.rideHeight * 1000)} mm
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-0.055}
                      max={0.075}
                      step={0.002}
                      value={customization.suspension.rideHeight}
                      onChange={(e) =>
                        updateCustom((d) => {
                          d.suspension.rideHeight = parseFloat(e.target.value);
                        })
                      }
                    />
                  </div>

                  <div className="shw-slider-grid2">
                    <div className="shw-slider-row">
                      <div className="shw-slider-head">
                        <span>Front Camber</span>
                        <span>{customization.suspension.frontCamberDeg.toFixed(1)}°</span>
                      </div>
                      <input
                        type="range"
                        min={-9}
                        max={2}
                        step={0.2}
                        value={customization.suspension.frontCamberDeg}
                        onChange={(e) =>
                          updateCustom((d) => {
                            d.suspension.frontCamberDeg = parseFloat(e.target.value);
                          })
                        }
                      />
                    </div>
                    <div className="shw-slider-row">
                      <div className="shw-slider-head">
                        <span>Rear Camber</span>
                        <span>{customization.suspension.rearCamberDeg.toFixed(1)}°</span>
                      </div>
                      <input
                        type="range"
                        min={-9}
                        max={2}
                        step={0.2}
                        value={customization.suspension.rearCamberDeg}
                        onChange={(e) =>
                          updateCustom((d) => {
                            d.suspension.rearCamberDeg = parseFloat(e.target.value);
                          })
                        }
                      />
                    </div>
                  </div>

                  <div className="shw-slider-row">
                    <div className="shw-slider-head">
                      <span>Spring Stiffness</span>
                      <span>{Math.round(customization.suspension.springStiffness * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.65}
                      max={1.65}
                      step={0.05}
                      value={customization.suspension.springStiffness}
                      onChange={(e) =>
                        updateCustom((d) => {
                          d.suspension.springStiffness = parseFloat(e.target.value);
                        })
                      }
                    />
                  </div>

                  <div className="shw-slider-grid2">
                    <div className="shw-slider-row">
                      <div className="shw-slider-head">
                        <span>Bump Damper</span>
                        <span>{Math.round(customization.suspension.damperBump * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.55}
                        max={1.75}
                        step={0.05}
                        value={customization.suspension.damperBump}
                        onChange={(e) =>
                          updateCustom((d) => {
                            d.suspension.damperBump = parseFloat(e.target.value);
                          })
                        }
                      />
                    </div>
                    <div className="shw-slider-row">
                      <div className="shw-slider-head">
                        <span>Rebound Damper</span>
                        <span>{Math.round(customization.suspension.damperRebound * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.55}
                        max={1.75}
                        step={0.05}
                        value={customization.suspension.damperRebound}
                        onChange={(e) =>
                          updateCustom((d) => {
                            d.suspension.damperRebound = parseFloat(e.target.value);
                          })
                        }
                      />
                    </div>
                  </div>

                  <div className="shw-slider-grid2">
                    <div className="shw-slider-row">
                      <div className="shw-slider-head">
                        <span>Front Anti-Roll Bar</span>
                        <span>
                          {(customization.suspension.frontAntiRoll ?? 1) <= 0.01
                            ? 'Off'
                            : `${Math.round((customization.suspension.frontAntiRoll ?? 1) * 100)}%`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={2.2}
                        step={0.05}
                        value={customization.suspension.frontAntiRoll ?? 1}
                        onChange={(e) =>
                          updateCustom((d) => {
                            d.suspension.frontAntiRoll = parseFloat(e.target.value);
                          })
                        }
                      />
                    </div>
                    <div className="shw-slider-row">
                      <div className="shw-slider-head">
                        <span>Rear Anti-Roll Bar</span>
                        <span>
                          {(customization.suspension.rearAntiRoll ?? 1) <= 0.01
                            ? 'Off'
                            : `${Math.round((customization.suspension.rearAntiRoll ?? 1) * 100)}%`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={2.2}
                        step={0.05}
                        value={customization.suspension.rearAntiRoll ?? 1}
                        onChange={(e) =>
                          updateCustom((d) => {
                            d.suspension.rearAntiRoll = parseFloat(e.target.value);
                          })
                        }
                      />
                    </div>
                  </div>

                  <button type="button" className="shw-bounce-btn" onClick={onTestBounce}>
                    Test Suspension Travel &amp; Damping
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Preset Save/Load Drawer (inline expandable inside footer) */}
          {presetsOpen && (
            <div className="shw-preset-drawer">
              <div className="shw-preset-save-row">
                <input
                  type="text"
                  maxLength={24}
                  placeholder="Build name (e.g. Drift Missile)"
                  className="shw-hex-input"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                />
                <button type="button" className="shw-tool-btn active" onClick={handleSavePreset}>
                  Save
                </button>
              </div>
              {savedNotice && <div className="shw-saved-toast">{savedNotice}</div>}
              {presets.length > 0 && (
                <div className="shw-preset-list">
                  {presets.map((pr) => (
                    <div key={pr.id} className="shw-preset-item">
                      <button
                        type="button"
                        className="shw-preset-load"
                        onClick={() => {
                          setActivePresetId(carId, pr.id);
                          onChange(cloneCustomization(pr.config));
                        }}
                      >
                        {pr.thumbnail && (
                          <img
                            src={pr.thumbnail}
                            alt={pr.name}
                            style={{
                              width: 44,
                              height: 25,
                              objectFit: 'cover',
                              borderRadius: 4,
                              marginRight: 8,
                              verticalAlign: 'middle',
                              border: '1px solid rgba(255,255,255,0.16)',
                            }}
                          />
                        )}
                        <span>{pr.name}</span>
                      </button>
                      <button
                        type="button"
                        className="shw-layer-del"
                        aria-label={`Delete preset ${pr.name}`}
                        onClick={() => setPresets(deleteNamedPreset(carId, pr.id))}
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Persistent Drawer Footer */}
          <footer className="shw-drawer-footer">
            <div className="shw-footer-secondary">
              <button type="button" className="shw-tool-btn" onClick={onResetStock}>
                Reset Stock
              </button>
              <button
                type="button"
                className={`shw-tool-btn ${presetsOpen ? 'active' : ''}`}
                onClick={() => setPresetsOpen((v) => !v)}
              >
                Save Setup {presets.length > 0 ? `(${presets.length})` : ''}
              </button>
            </div>
            <button type="button" className="aaa-skew-btn primary shw-drive-btn" onClick={onDrive}>
              <span>DRIVE / ENTER ARENA →</span>
            </button>
          </footer>
        </aside>
      )}
    </div>
  );
};
