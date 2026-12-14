import React, { useEffect, useState } from 'react';
import type { CarOption } from '../engine/EngineCore';
import {
  captureMissingVehicleThumbnails,
  getCachedVehicleThumbnails,
} from '../engine/VehicleThumbnailCapturer';
import {
  cloneCustomization,
  createDefaultCustomization,
  deleteNamedPreset,
  getActivePresetId,
  getDefaultPaintHex,
  getPaintPresetName,
  listSavedPresets,
  loadVehicleCustomization,
  PAINT_PRESETS,
  setActivePresetId,
  type SavedCustomPreset,
  type VehicleCustomization,
} from '../types/customization';

// Derived from PAINT_PRESETS (single source of truth) so swatch name, hex and
// rendered mesh colour can never drift apart (Papaya Orange = #FF8000).
const PAINT_SWATCHES = PAINT_PRESETS.slice(0, 9).map((p) => ({
  name: p.name,
  hex: parseInt(p.hex.slice(1), 16),
  hexStr: p.hex.toUpperCase(),
  finish: p.finish.charAt(0).toUpperCase() + p.finish.slice(1),
}));

interface CarSpecInfo {
  engine: string;
  power: string;
  layout: string;
  redline: string;
  accent: string;
  badge: string;
}

function getCarSpecs(opt: CarOption): CarSpecInfo {
  const n = `${opt.id} ${opt.name}`.toLowerCase();
  if (n.includes('lamborghini') || n.includes('aventador') || n.includes('svj')) {
    return {
      engine: '6.5L Naturally-Aspirated V12 (L539)',
      power: '770 hp · 720 Nm',
      layout: 'Mid-Engine · AWD',
      redline: '8,500 RPM',
      accent: '#f2a900',
      badge: 'NA V12',
    };
  }
  if (n.includes('bugatti') || n.includes('chiron')) {
    return {
      engine: '8.0L Quad-Turbo W16',
      power: '1,500 hp · 1,600 Nm',
      layout: 'Mid-Engine · AWD',
      redline: '6,700 RPM',
      accent: '#38bdf8',
      badge: 'QUAD-TURBO W16',
    };
  }
  if (n.includes('competition') || n.includes('2024') || n.includes('g82')) {
    return {
      engine: '3.0L Twin-Turbo Inline-6 (S58)',
      power: '510 hp · 650 Nm',
      layout: 'Front-Engine · RWD',
      redline: '7,200 RPM',
      accent: '#0284c7',
      badge: 'S58 TWIN-TURBO I6',
    };
  }
  if (n.includes('f82') || n.includes('f80')) {
    return {
      engine: '3.0L Twin-Turbo Inline-6 (S55)',
      power: '450 hp · 550 Nm',
      layout: 'Front-Engine · RWD',
      redline: '7,400 RPM',
      accent: '#2563eb',
      badge: 'S55 TWIN-TURBO I6',
    };
  }
  if (n.includes('bavaria') || n.includes('k4') || n.includes('bmw') || n.includes('m4')) {
    return {
      engine: '3.0L Twin-Turbo Inline-6',
      power: '543 hp · 650 Nm',
      layout: 'Front-Engine · RWD',
      redline: '7,200 RPM',
      accent: '#f59e0b',
      badge: 'TWIN-TURBO I6',
    };
  }
  if (n.includes('solarix') || n.includes('x1') || n.includes('mclaren') || n.includes('p1')) {
    return {
      engine: '3.8L Twin-Turbo V8 + E-Boost Hybrid',
      power: '903 hp · 900 Nm',
      layout: 'Mid-Engine · Active Aero Wing',
      redline: '8,500 RPM',
      accent: '#f97316',
      badge: 'HYBRID V8',
    };
  }
  return {
    engine: '4.0L Twin-Turbo V8',
    power: '510 hp · 650 Nm',
    layout: 'Front-Engine · RWD',
    redline: '7,200 RPM',
    accent: '#a1a1aa',
    badge: 'V8 COUPE',
  };
}

interface CarSelectorModalProps {
  cars: CarOption[];
  activeCarId: string;
  carThumbs: Record<string, string>;
  onSelectCar: (opt: CarOption) => Promise<void>;
  onPickPaint: (car: CarOption, hex: number) => void;
  onSelectConfig?: (car: CarOption, cfg: VehicleCustomization, presetId: string | null) => void;
  onDeleteSavedCar: (opt: CarOption) => void;
  onConfirmPlay: (car: CarOption) => void;
  onSpawnAdditionalCar?: (car: CarOption) => Promise<void>;
  spawnedCarCount?: number;
  onClearSpawnedCars?: () => void;
  onCustomizeCar?: (car: CarOption) => void;
  onClose: () => void;
  confirmLabel?: string;
}

function getStaticCarThumb(opt: CarOption): string | undefined {
  const key = `${opt.id} ${opt.name}`.toLowerCase();
  // Only the F82-shaped cars reuse the existing F82 render. The M4 Competition
  // 2024 and Chiron have no static thumb: VehicleThumbnailCapturer renders one
  // from the actual model at runtime (no new binary asset needed).
  if (key.includes('bavaria') || key.includes('k4') || key.includes('f82')) return '/thumbs/bmw-m4-f82.webp';
  if (key.includes('solarix') || key.includes('x1') || key.includes('mclaren') || key.includes('p1')) return '/thumbs/mclaren-p1.webp';
  return undefined;
}

export function CarSelectorModal({
  cars,
  activeCarId,
  carThumbs,
  onSelectCar,
  onPickPaint,
  onSelectConfig,
  onDeleteSavedCar,
  onConfirmPlay,
  onSpawnAdditionalCar,
  spawnedCarCount = 0,
  onClearSpawnedCars,
  onCustomizeCar,
  onClose,
  confirmLabel = 'Resume with This Vehicle',
}: CarSelectorModalProps): React.ReactElement {
  const [pickedCar, setPickedCar] = useState<CarOption | null>(null);
  const [pickedHexByCar, setPickedHexByCar] = useState<Record<string, number>>({});
  const [pickedPresets, setPickedPresets] = useState<SavedCustomPreset[]>([]);
  const [activePresetId, setActivePresetIdState] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'glb' | 'builtin'>('all');
  const [confirming, setConfirming] = useState(false);
  const [capturedThumbs, setCapturedThumbs] = useState<Record<string, string>>(() => getCachedVehicleThumbnails(cars));

  useEffect(() => {
    if (!pickedCar) {
      setPickedPresets([]);
      setActivePresetIdState(null);
      return;
    }
    setPickedPresets(listSavedPresets(pickedCar.id));
    setActivePresetIdState(getActivePresetId(pickedCar.id));
    // Highlight the swatch matching the car's actual saved/stock paint.
    const currentHex = loadVehicleCustomization(pickedCar.id, getDefaultPaintHex(pickedCar)).paint.colorHex;
    setPickedHexByCar((prev) => ({ ...prev, [pickedCar.id]: parseInt(currentHex.replace('#', ''), 16) }));
  }, [pickedCar]);

  useEffect(() => {
    let alive = true;
    const customWithoutStatic = cars.filter((c) => !getStaticCarThumb(c));
    if (customWithoutStatic.length === 0) return;
    const merged = { ...getCachedVehicleThumbnails(cars), ...carThumbs };
    void captureMissingVehicleThumbnails(customWithoutStatic, merged, (carId, dataUrl) => {
      if (!alive) return;
      setCapturedThumbs((prev) => (prev[carId] === dataUrl ? prev : { ...prev, [carId]: dataUrl }));
    });
    return () => {
      alive = false;
    };
  }, [cars, carThumbs]);

  const getThumb = (car: CarOption): string | undefined =>
    getStaticCarThumb(car) || capturedThumbs[car.id] || carThumbs[car.id];

  const filteredCars = cars.filter((c) => {
    if (filterMode === 'glb') return Boolean(c.url || c.savedInDB || (c.remoteUrls && c.remoteUrls.length > 0));
    if (filterMode === 'builtin') return !c.url && !c.savedInDB && !(c.remoteUrls && c.remoteUrls.length > 0);
    return true;
  });
  const displayCars = filteredCars.length > 0 ? filteredCars : cars;

  const handleCardClick = (opt: CarOption) => {
    setPickedCar(opt);
  };

  const cycleFilter = () => {
    setFilterMode((prev) => (prev === 'all' ? 'glb' : prev === 'glb' ? 'builtin' : 'all'));
  };

  const filterLabel =
    filterMode === 'all' ? 'FILTERS: ALL' : filterMode === 'glb' ? 'FILTERS: 3D & MODS' : 'FILTERS: BUILT-IN';

  const pickedSpecs = pickedCar ? getCarSpecs(pickedCar) : null;

  return (
    <div className="bng-overlay-backdrop" role="dialog" aria-label="Vehicle Selector">
      <div className="fx-selector-shell">
        {/* Motorsport Dark-Glass FLEXWEB Top Header */}
        <div className="fx-selector-header">
          <div className="fx-metal-topbar">
            <span className="fx-metal-brand">FLEXWEB</span>
            <div className="fx-metal-sheen" />
          </div>
          <div className="fx-selector-headbar">
            <div className="fx-selector-title">
              <span>GARAGE • SHOWROOM • MODS</span>
              <h2>VEHICLE SELECTOR</h2>
            </div>
            <button type="button" className="fx-selector-close-btn" onClick={onClose}>
              <span>← CLOSE</span>
            </button>
          </div>
        </div>

        {/* Full-Width Responsive Vehicle Showcase Grid */}
        <div className="fx-selector-full">
          <div className="fx-selector-catalog fx-catalog-full">
            <div className="fx-car-grid fx-car-grid-big">
              {displayCars.map((car) => {
                const sp = getCarSpecs(car);
                const thumb = getThumb(car);
                const isSelected = car.id === (pickedCar?.id ?? activeCarId);
                const cleanTitle = car.name.replace(/\s*\((public\/|Saved)\)$/i, '');
                const isModCar = Boolean(car.savedInDB || car.id.startsWith('hosted-car-'));
                return (
                  <div
                    key={car.id}
                    role="button"
                    tabIndex={0}
                    className={`fx-car-tile fx-car-tile-big ${isSelected ? 'selected' : ''}`}
                    onClick={() => handleCardClick(car)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleCardClick(car); }}
                  >
                    <div className="fx-car-tile-media fx-car-media-big">
                      {thumb ? (
                        <img src={thumb} alt={cleanTitle} />
                      ) : (
                        <div className="fx-car-tile-fallback">
                          <span className="fx-car-render-pill">RENDERING 3D…</span>
                          <span className="fx-car-code">{cleanTitle}</span>
                        </div>
                      )}
                      <div className="fx-car-media-vignette" aria-hidden="true" />
                      {car.id === activeCarId && <span className="fx-active-tag">ACTIVE</span>}
                      {car.savedInDB && (
                        <button
                          type="button"
                          className="bng-car-del"
                          title={`Delete ${cleanTitle}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteSavedCar(car);
                          }}
                        >
                          ×
                        </button>
                      )}
                    </div>
                    <div className="fx-car-tile-footer">
                      <span className="fx-car-class-tag">{isModCar ? 'CAR MOD' : sp.badge}</span>
                      <strong>{cleanTitle.toUpperCase()}</strong>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Bottom Dark-Glass Filter Bar */}
            <div className="fx-selector-toolbar">
              <button type="button" className="fx-metal-tool-btn" onClick={cycleFilter}>
                <span>{filterLabel}</span>
                <span className="fx-alu-caret">▾</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Color Picker & Confirmation Pop-Up when a car is clicked */}
      {pickedCar && pickedSpecs && (
        <div
          className="fx-paint-popup-backdrop"
          role="dialog"
          aria-label="Customize Vehicle Color"
          onClick={() => setPickedCar(null)}
        >
          <div className="fx-paint-popup-card" onClick={(e) => e.stopPropagation()}>
            <div className="fx-paint-popup-head">
              <div>
                <span className="fx-selector-eyebrow">{pickedSpecs.badge}</span>
                <h3>{pickedCar.name.replace(/\s*\((public\/|Saved)\)$/i, '')}</h3>
              </div>
              <button type="button" className="fx-selector-close-btn compact" onClick={() => setPickedCar(null)}>
                ✕
              </button>
            </div>

            {(() => {
              const activePreset = pickedPresets.find((p) => p.id === activePresetId) ?? null;
              const previewImg = activePreset?.thumbnail || getThumb(pickedCar);
              // The preview image is a static render, so tint it with the
              // currently picked paint (blend-mode: color keeps the shading)
              // and label it with the exact preset name + hex. Clicking a
              // swatch therefore changes the preview immediately, in sync
              // with the mesh colour applied in game.
              const pickedHex = pickedHexByCar[pickedCar.id];
              const pickedHexStr =
                pickedHex !== undefined ? `#${pickedHex.toString(16).padStart(6, '0')}` : null;
              return (
                <div className="fx-paint-popup-preview">
                  {previewImg ? (
                    <img src={previewImg} alt={activePreset ? activePreset.name : pickedCar.name} />
                  ) : (
                    <div className="fx-car-tile-fallback">
                      <span className="fx-car-render-pill">RENDERING 3D…</span>
                      <strong style={{ color: '#f4f4f5', fontSize: '1rem' }}>
                        {pickedCar.name.replace(/\s*\((public\/|Saved)\)$/i, '')}
                      </strong>
                    </div>
                  )}
                  {previewImg && pickedHexStr && (
                    <div
                      aria-hidden="true"
                      style={{
                        position: 'absolute',
                        inset: 0,
                        background: pickedHexStr,
                        mixBlendMode: 'color',
                        opacity: 0.55,
                        pointerEvents: 'none',
                      }}
                    />
                  )}
                  <div className="fx-car-media-vignette" aria-hidden="true" />
                  <span className="fx-preview-config-badge">
                    {activePreset ? activePreset.name : 'STOCK'}
                  </span>
                  {pickedHexStr && (
                    <span
                      className="fx-preview-config-badge"
                      style={{ left: 'auto', right: 10 }}
                    >
                      {getPaintPresetName(pickedHexStr)} {pickedHexStr.toUpperCase()}
                    </span>
                  )}
                </div>
              );
            })()}

            {/* Visual Saved Configs Photo Picker (1-click switch without opening Customize) */}
            <div className="fx-config-section">
              <div className="fx-config-section-head">
                <span className="popover-label">Saved Configs</span>
                <span className="fx-config-count">
                  {pickedPresets.length > 0 ? `${pickedPresets.length} saved` : 'Stock only'}
                </span>
              </div>
              <div className="fx-config-grid">
                {/* Stock Factory Card */}
                <button
                  type="button"
                  className={`fx-config-card ${activePresetId === null ? 'active' : ''}`}
                  onClick={() => {
                    const fallbackHex = getDefaultPaintHex(pickedCar);
                    const stockCfg = createDefaultCustomization(fallbackHex);
                    setActivePresetId(pickedCar.id, null);
                    setActivePresetIdState(null);
                    onSelectConfig?.(pickedCar, stockCfg, null);
                  }}
                >
                  <div className="fx-config-thumb">
                    {getThumb(pickedCar) ? (
                      <img src={getThumb(pickedCar)} alt="Stock" />
                    ) : (
                      <div className="fx-config-thumb-empty">STOCK</div>
                    )}
                    {activePresetId === null && <span className="fx-config-active-dot">ACTIVE</span>}
                  </div>
                  <span className="fx-config-name">Stock</span>
                </button>

                {/* User Saved Config Cards with Captured Photo + Name */}
                {pickedPresets.map((preset) => {
                  const isActive = activePresetId === preset.id;
                  const photo = preset.thumbnail || getThumb(pickedCar);
                  return (
                    <div
                      key={preset.id}
                      role="button"
                      tabIndex={0}
                      className={`fx-config-card ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        setActivePresetId(pickedCar.id, preset.id);
                        setActivePresetIdState(preset.id);
                        onSelectConfig?.(pickedCar, cloneCustomization(preset.config), preset.id);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setActivePresetId(pickedCar.id, preset.id);
                          setActivePresetIdState(preset.id);
                          onSelectConfig?.(pickedCar, cloneCustomization(preset.config), preset.id);
                        }
                      }}
                    >
                      <div className="fx-config-thumb">
                        {photo ? (
                          <img src={photo} alt={preset.name} />
                        ) : (
                          <div
                            className="fx-config-thumb-empty"
                            style={{ background: preset.config.paint.colorHex }}
                          />
                        )}
                        {isActive && <span className="fx-config-active-dot">ACTIVE</span>}
                        <button
                          type="button"
                          className="fx-config-del-btn"
                          title={`Delete ${preset.name}`}
                          aria-label={`Delete ${preset.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            const nextList = deleteNamedPreset(pickedCar.id, preset.id);
                            setPickedPresets(nextList);
                            if (activePresetId === preset.id) {
                              setActivePresetIdState(null);
                            }
                          }}
                        >
                          ×
                        </button>
                      </div>
                      <span className="fx-config-name">
                        <span
                          className="fx-config-color-pip"
                          style={{ background: preset.config.paint.colorHex }}
                        />
                        <span className="fx-config-name-text">{preset.name}</span>
                      </span>
                    </div>
                  );
                })}

                {/* Quick "+ New Config" card when user hasn't saved any yet */}
                {pickedPresets.length === 0 && onCustomizeCar && (
                  <button
                    type="button"
                    className="fx-config-card fx-config-card-add"
                    onClick={() => {
                      const target = pickedCar;
                      setPickedCar(null);
                      onCustomizeCar(target);
                    }}
                  >
                    <div className="fx-config-thumb fx-config-thumb-add">
                      <span>+</span>
                    </div>
                    <span className="fx-config-name">Create Config</span>
                  </button>
                )}
              </div>
            </div>

            <div className="bng-detail-paint">
              <span className="popover-label">
                Body Paint (Real-Time)
                {pickedHexByCar[pickedCar.id] !== undefined &&
                  ` — ${getPaintPresetName(`#${pickedHexByCar[pickedCar.id].toString(16).padStart(6, '0')}`)} #${pickedHexByCar[pickedCar.id].toString(16).padStart(6, '0').toUpperCase()}`}
              </span>
              <div className="bng-swatch-grid">
                {PAINT_SWATCHES.map((sw) => {
                  const isPicked = pickedHexByCar[pickedCar.id] === sw.hex;
                  return (
                    <button
                      key={sw.name}
                      type="button"
                      className={`bng-swatch-btn ${isPicked ? 'active' : ''}`}
                      style={isPicked ? { borderColor: '#f59e0b', boxShadow: '0 0 0 1px rgba(245,158,11,0.55)' } : undefined}
                      title={`${sw.name} ${sw.hexStr} (${sw.finish})`}
                      onClick={() => {
                        setPickedHexByCar((prev) => ({ ...prev, [pickedCar.id]: sw.hex }));
                        onPickPaint(pickedCar, sw.hex);
                      }}
                    >
                      <span
                        className="bng-swatch-dot"
                        style={{ background: `#${sw.hex.toString(16).padStart(6, '0')}` }}
                      />
                      <span className="bng-swatch-name">{sw.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {pickedCar.attribution && (
              <div className="bng-car-credit" role="contentinfo">
                <span className="attr-badge">3D CREDIT</span>
                <span>
                  &ldquo;{pickedCar.attribution.title}&rdquo; (
                  <a href={pickedCar.attribution.modelUrl} target="_blank" rel="noopener noreferrer">
                    {pickedCar.attribution.modelUrl}
                  </a>
                  ) by {pickedCar.attribution.author} ({pickedCar.attribution.licenseName}).
                </span>
              </div>
            )}

            {spawnedCarCount > 0 && onClearSpawnedCars && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, fontSize: 12, color: '#a1a1aa' }}>
                <span>Extra spawned cars: <strong style={{ color: '#fbbf24' }}>{spawnedCarCount}/3</strong></span>
                <button
                  type="button"
                  onClick={onClearSpawnedCars}
                  style={{
                    background: 'rgba(239,68,68,0.16)',
                    border: '1px solid rgba(239,68,68,0.45)',
                    color: '#fca5a5',
                    borderRadius: 6,
                    padding: '4px 10px',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Clear Spawned
                </button>
              </div>
            )}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  onSpawnAdditionalCar && onCustomizeCar
                    ? '1.15fr 0.85fr 1fr'
                    : onCustomizeCar || onSpawnAdditionalCar
                      ? '1fr 1fr'
                      : '1fr',
                gap: '8px',
              }}
            >
              <button
                id="confirm-select-car-btn"
                type="button"
                className="fx-selector-cta"
                disabled={confirming}
                onClick={async () => {
                  if (confirming) return;
                  setConfirming(true);
                  try {
                    await onSelectCar(pickedCar);
                    onConfirmPlay(pickedCar);
                  } finally {
                    setConfirming(false);
                  }
                }}
              >
                {confirming ? 'Loading Vehicle…' : confirmLabel}
              </button>

              {onSpawnAdditionalCar && (
                <button
                  id="spawn-additional-car-btn"
                  type="button"
                  className="fx-selector-cta"
                  style={{
                    background: 'rgba(16, 185, 129, 0.18)',
                    border: '1.5px solid rgba(52, 211, 153, 0.85)',
                    color: '#6ee7b7',
                    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
                  }}
                  disabled={confirming}
                  onClick={async () => {
                    if (confirming) return;
                    setConfirming(true);
                    try {
                      await onSpawnAdditionalCar(pickedCar);
                    } finally {
                      setConfirming(false);
                    }
                  }}
                >
                  {confirming ? 'Spawning…' : '+ Spawn'}
                </button>
              )}

              {onCustomizeCar && (
                <button
                  id="customize-car-showroom-btn"
                  type="button"
                  className="fx-selector-cta"
                  style={{
                    background: 'rgba(24, 24, 27, 0.92)',
                    border: '1.5px solid rgba(245, 158, 11, 0.85)',
                    color: '#fbbf24',
                    boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
                  }}
                  disabled={confirming}
                  onClick={() => {
                    const target = pickedCar;
                    setPickedCar(null);
                    onCustomizeCar(target);
                  }}
                >
                  Customize
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
