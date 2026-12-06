import React, { useEffect, useState } from 'react';
import type { ShowroomCameraFocus } from '../engine/EngineCore';
import {
  LIVERY_PATTERN_OPTIONS,
  LiveryLayer,
  LiveryLayerKind,
  LiveryPatternId,
  PAINT_PRESETS,
  PaintFinish,
  REMOVABLE_PART_META,
  RemovablePartId,
  RIM_COLOR_PRESETS,
  RIM_STYLE_OPTIONS,
  RimFinish,
  RimStyleId,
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
  { id: 'parts', label: 'Body Parts', focus: 'hero' },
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

const STICKER_CATALOG: { kind: LiveryLayerKind; label: string; defaultText: string; defaultColor: string }[] = [
  { kind: 'number', label: 'Race #82', defaultText: '82', defaultColor: '#09090b' },
  { kind: 'text', label: 'APEX Banner', defaultText: 'APEX', defaultColor: '#ffffff' },
  { kind: 'stripe', label: 'Speed Bar', defaultText: '', defaultColor: '#f59e0b' },
  { kind: 'star', label: 'Star Emblem', defaultText: '', defaultColor: '#fbbf24' },
  { kind: 'chevron', label: 'Aero Arrow', defaultText: '', defaultColor: '#ef4444' },
  { kind: 'circle', label: 'Track Disc', defaultText: '', defaultColor: '#38bdf8' },
  { kind: 'shield', label: 'Team Crest', defaultText: '', defaultColor: '#ffffff' },
];

const STICKER_PLACEMENTS: { label: string; x: number; y: number; mirror: boolean; focus: ShowroomCameraFocus }[] = [
  { label: 'Side Doors', x: 0.17, y: 0.48, mirror: true, focus: 'hero' },
  { label: 'Hood', x: 0.50, y: 0.74, mirror: false, focus: 'hero' },
  { label: 'Roof', x: 0.50, y: 0.46, mirror: false, focus: 'top' },
  { label: 'Rear', x: 0.50, y: 0.16, mirror: false, focus: 'rear' },
];

const LAYER_QUICK_COLORS = ['#ffffff', '#09090b', '#f59e0b', '#ef4444', '#38bdf8', '#84cc16', '#facc15'];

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
      {pattern === 'camo_geo' && (
        <>
          <polygon points="4,8 34,2 26,30" fill={primary} opacity="0.85" />
          <polygon points="30,18 68,4 58,40" fill={secondary} opacity="0.7" />
          <polygon points="62,6 102,14 78,48" fill={primary} opacity="0.82" />
          <polygon points="88,2 120,10 112,52 84,36" fill={secondary} opacity="0.65" />
          <polygon points="8,36 46,32 34,56 2,54" fill={secondary} opacity="0.68" />
        </>
      )}
      {/* Subtle studio gloss highlight */}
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

/** Crisp visual artwork for each sticker/decal tile */
function StickerArtworkSvg({ kind, color }: { kind: LiveryLayerKind; color: string }): React.ReactElement {
  switch (kind) {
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
          <rect x="10" y="33" width="44" height="3" rx="1" fill="#f59e0b" />
        </svg>
      );
    case 'stripe':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="8,16 56,16 50,24 2,24" fill={color} />
          <polygon points="14,27 62,27 58,32 10,32" fill="#ffffff" opacity="0.85" />
        </svg>
      );
    case 'star':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon
            points="32,5 37,18 51,18 40,26 44,40 32,32 20,40 24,26 13,18 27,18"
            fill={color}
          />
        </svg>
      );
    case 'chevron':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <polygon points="14,34 32,12 50,34 41,34 32,22 23,34" fill={color} />
          <polygon points="20,41 32,26 44,41 37,41 32,34 27,41" fill={color} opacity="0.65" />
        </svg>
      );
    case 'circle':
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <circle cx="32" cy="23" r="16" fill="none" stroke={color} strokeWidth="5" />
          <circle cx="32" cy="23" r="7" fill={color} />
        </svg>
      );
    case 'shield':
    default:
      return (
        <svg viewBox="0 0 64 46" className="shw-sticker-svg" aria-hidden="true">
          <path
            d="M32 5 L49 12 V24 C49 33 41 39 32 42 C23 39 15 33 15 24 V12 Z"
            fill={color}
          />
          <path
            d="M32 10 L43 14.5 V23.5 C43 29.5 38 34 32 36.5 V10 Z"
            fill="#f59e0b"
            opacity="0.75"
          />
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
  onDrive,
}) => {
  const [activeTab, setActiveTab] = useState<ShowroomTab>('paint');
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [autoRotate, setAutoRotate] = useState(false);
  const [activeAngle, setActiveAngle] = useState<ShowroomCameraFocus>('hero');
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(
    () => customization.livery.layers[0]?.id ?? null,
  );
  const [hexDraft, setHexDraft] = useState(customization.paint.colorHex);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [presets, setPresets] = useState<SavedCustomPreset[]>(() => listSavedPresets(carId));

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

  // Ensure auto-rotate off when unmounting showroom
  useEffect(() => {
    return () => {
      onToggleAutoRotate(false);
    };
  }, []);

  const strippedKg = computeStrippedMassKg(customization.removedParts);
  const stats = computeLiveTireStats(customization);
  const selectedLayer = customization.livery.layers.find((l) => l.id === selectedLayerId) ?? null;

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

  const handleAddLayer = (item: (typeof STICKER_CATALOG)[number]) => {
    const id = `lyr_${Date.now().toString(36)}_${Math.floor(Math.random() * 999)}`;
    const isSideDefault = item.kind === 'number' || item.kind === 'stripe';
    const layer: LiveryLayer = {
      id,
      kind: item.kind,
      text: item.defaultText,
      color: item.defaultColor,
      x: isSideDefault ? 0.17 : 0.50,
      y: item.kind === 'number' ? 0.48 : item.kind === 'text' ? 0.74 : 0.68,
      scale: item.kind === 'stripe' ? 1.25 : 1.0,
      rotation: 0,
      opacity: 1.0,
      mirror: isSideDefault,
    };
    updateCustom((d) => {
      d.livery.layers.push(layer);
    });
    setSelectedLayerId(id);
    setActiveAngle('hero');
    onFocusCamera('hero');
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
    const updated = saveNamedPreset(carId, label, customization);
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
                    <span className="shw-mono-tag">{customization.paint.colorHex.toUpperCase()}</span>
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

            {/* ---------------- 2. LIVERY & STICKERS TAB ---------------- */}
            {activeTab === 'livery' && (
              <div className="shw-section-stack">
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Body Livery Wraps</span>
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

                  {/* Visual Livery Wrap Cards */}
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

                {/* Visual Sticker & Decal Gallery */}
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Stickers &amp; Decals</span>
                    <span className="shw-mono-tag">Tap to Apply</span>
                  </div>
                  <div className="shw-sticker-grid">
                    {STICKER_CATALOG.map((item) => (
                      <button
                        key={item.kind}
                        type="button"
                        className="shw-sticker-card"
                        onClick={() => handleAddLayer(item)}
                      >
                        <div className="shw-sticker-thumb">
                          <StickerArtworkSvg kind={item.kind} color={item.defaultColor} />
                        </div>
                        <span className="shw-card-caption">{item.label}</span>
                      </button>
                    ))}
                  </div>

                  {/* Applied Stickers Stack */}
                  {customization.livery.layers.length > 0 && (
                    <div className="shw-layer-list">
                      {customization.livery.layers.map((lyr, idx) => (
                        <div
                          key={lyr.id}
                          className={`shw-layer-item ${lyr.id === selectedLayerId ? 'active' : ''}`}
                          onClick={() => setSelectedLayerId(lyr.id)}
                        >
                          <span className="shw-layer-dot" style={{ background: lyr.color }} />
                          <span className="shw-layer-name">
                            #{idx + 1} {lyr.kind.toUpperCase()}
                            {lyr.text ? ` "${lyr.text}"` : ''}
                          </span>
                          <button
                            type="button"
                            className="shw-layer-del"
                            aria-label="Delete sticker"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteLayer(lyr.id);
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Selected Sticker Controls */}
                  {selectedLayer && (
                    <div className="shw-subbox">
                      <div className="shw-group-head">
                        <span>Sticker Placement</span>
                      </div>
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
                          aria-label="Sticker Color"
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

                      <div className="shw-slider-grid2">
                        <div className="shw-slider-row">
                          <div className="shw-slider-head">
                            <span>Position X</span>
                            <span>{Math.round(selectedLayer.x * 100)}%</span>
                          </div>
                          <input
                            type="range"
                            min={0.02}
                            max={0.98}
                            step={0.01}
                            value={selectedLayer.x}
                            onChange={(e) => handleUpdateLayer(selectedLayer.id, { x: parseFloat(e.target.value) })}
                          />
                        </div>
                        <div className="shw-slider-row">
                          <div className="shw-slider-head">
                            <span>Position Y</span>
                            <span>{Math.round(selectedLayer.y * 100)}%</span>
                          </div>
                          <input
                            type="range"
                            min={0.04}
                            max={0.96}
                            step={0.01}
                            value={selectedLayer.y}
                            onChange={(e) => handleUpdateLayer(selectedLayer.id, { y: parseFloat(e.target.value) })}
                          />
                        </div>
                        <div className="shw-slider-row">
                          <div className="shw-slider-head">
                            <span>Size</span>
                            <span>{selectedLayer.scale.toFixed(2)}x</span>
                          </div>
                          <input
                            type="range"
                            min={0.25}
                            max={2.4}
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
                            step={5}
                            value={selectedLayer.rotation}
                            onChange={(e) => handleUpdateLayer(selectedLayer.id, { rotation: parseFloat(e.target.value) })}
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
                            min={0.15}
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

            {/* ---------------- 4. BODY PARTS TAB ---------------- */}
            {activeTab === 'parts' && (
              <div className="shw-section-stack">
                <div className="shw-group">
                  <div className="shw-group-head">
                    <span>Removable Aero &amp; Body Panels</span>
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
                        onClick={() => onChange(cloneCustomization(pr.config))}
                      >
                        {pr.name}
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
