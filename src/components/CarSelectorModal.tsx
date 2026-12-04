import React, { useEffect, useState } from 'react';
import type { CarOption } from '../engine/EngineCore';
import {
  captureMissingVehicleThumbnails,
  getCachedVehicleThumbnails,
} from '../engine/VehicleThumbnailCapturer';

const PAINT_SWATCHES = [
  { name: 'Papaya Orange', hex: 0xe06a10, finish: 'Metallic' },
  { name: 'Iridium Silver', hex: 0x8e969d, finish: 'Metallic' },
  { name: 'Obsidian Black', hex: 0x181b1f, finish: 'Gloss' },
  { name: 'Frozen Brooklyn Grey', hex: 0x6b7280, finish: 'Matte' },
  { name: 'Designo Crimson', hex: 0x991b24, finish: 'Metallic' },
  { name: 'Hellcat Plum', hex: 0x4c1d95, finish: 'Metallic' },
  { name: 'Solarbeam Gold', hex: 0xd49b27, finish: 'Metallic' },
  { name: 'Emerald Green', hex: 0x174f38, finish: 'Metallic' },
  { name: 'Alpine White', hex: 0xe3e6eb, finish: 'Gloss' },
];

interface CarSpecInfo {
  engine: string;
  power: string;
  layout: string;
  redline: string;
  accent: string;
  badge: string;
}

function getCarSpecs(opt: CarOption): CarSpecInfo {
  const n = opt.name.toLowerCase();
  if (n.includes('bmw') || n.includes('m4')) {
    return {
      engine: '3.0L Twin-Turbo I6 (S58)',
      power: '543 hp · 650 Nm',
      layout: 'Front-Engine · RWD',
      redline: '7,200 RPM',
      accent: '#f59e0b',
      badge: 'TWIN-TURBO I6',
    };
  }
  if (n.includes('mclaren') || n.includes('p1')) {
    return {
      engine: '3.8L Twin-Turbo V8 + IPAS Hybrid',
      power: '903 hp · 900 Nm',
      layout: 'Mid-Engine · Active Aero Wing',
      redline: '8,500 RPM',
      accent: '#f97316',
      badge: 'HYBRID V8',
    };
  }
  if (n.includes('dodge') || n.includes('demon') || n.includes('challenger')) {
    return {
      engine: '6.2L Supercharged HEMI V8',
      power: '840 hp · 1,044 Nm',
      layout: 'Front-Engine · Supercharged RWD',
      redline: '6,500 RPM',
      accent: '#fbbf24',
      badge: 'HEMI V8 SC',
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
  onDeleteSavedCar: (opt: CarOption) => void;
  onImportCarMod?: (file: File) => Promise<void>;
  modStatus?: string | null;
  modError?: string | null;
  onConfirmPlay: (car: CarOption) => void;
  onClose: () => void;
  confirmLabel?: string;
}

function getStaticCarThumb(opt: CarOption): string | undefined {
  const key = `${opt.id} ${opt.name}`.toLowerCase();
  if (key.includes('bmw') || key.includes('m4')) return '/thumbs/bmw-m4-f82.webp';
  if (key.includes('dodge') || key.includes('demon') || key.includes('challenger')) return '/thumbs/dodge-challenger-srt-demon.webp';
  if (key.includes('mclaren') || key.includes('p1')) return '/thumbs/mclaren-p1.webp';
  return undefined;
}

export function CarSelectorModal({
  cars,
  activeCarId,
  carThumbs,
  onSelectCar,
  onPickPaint,
  onDeleteSavedCar,
  onImportCarMod,
  modStatus,
  modError,
  onConfirmPlay,
  onClose,
  confirmLabel = 'Resume with This Vehicle',
}: CarSelectorModalProps): React.ReactElement {
  const [pickedCar, setPickedCar] = useState<CarOption | null>(null);
  const [pickedHexByCar, setPickedHexByCar] = useState<Record<string, number>>({});
  const [filterMode, setFilterMode] = useState<'all' | 'glb' | 'builtin'>('all');
  const [confirming, setConfirming] = useState(false);
  const [capturedThumbs, setCapturedThumbs] = useState<Record<string, string>>(() => getCachedVehicleThumbnails());
  const carModInputRef = React.useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let alive = true;
    const customWithoutStatic = cars.filter((c) => !getStaticCarThumb(c));
    if (customWithoutStatic.length === 0) return;
    const merged = { ...getCachedVehicleThumbnails(), ...carThumbs };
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

            {/* Bottom Dark-Glass Filter & Car Mod Import Bar */}
            <div className="fx-selector-toolbar" style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <button type="button" className="fx-metal-tool-btn" onClick={cycleFilter}>
                <span>{filterLabel}</span>
                <span className="fx-alu-caret">▾</span>
              </button>
              {onImportCarMod && (
                <>
                  <input
                    ref={carModInputRef}
                    type="file"
                    accept=".glb,.gltf"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void onImportCarMod(file);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    className="fx-metal-tool-btn"
                    onClick={() => carModInputRef.current?.click()}
                  >
                    <span>+ IMPORT CAR MOD (.GLB)</span>
                  </button>
                </>
              )}
              {modStatus && (
                <span style={{ fontSize: '0.78rem', color: '#fbbf24', fontWeight: 600 }}>{modStatus}</span>
              )}
              {modError && (
                <span style={{ fontSize: '0.78rem', color: '#f87171', fontWeight: 600 }}>{modError}</span>
              )}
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

            <div className="fx-paint-popup-preview">
              {getThumb(pickedCar) ? (
                <img src={getThumb(pickedCar)} alt={pickedCar.name} />
              ) : (
                <div className="fx-car-tile-fallback">
                  <span className="fx-car-render-pill">RENDERING 3D…</span>
                  <strong style={{ color: '#f4f4f5', fontSize: '1rem' }}>
                    {pickedCar.name.replace(/\s*\((public\/|Saved)\)$/i, '')}
                  </strong>
                </div>
              )}
              <div className="fx-car-media-vignette" aria-hidden="true" />
            </div>

            <div className="bng-detail-paint">
              <span className="popover-label">Body Paint (Real-Time)</span>
              <div className="bng-swatch-grid">
                {PAINT_SWATCHES.map((sw) => {
                  const isPicked = pickedHexByCar[pickedCar.id] === sw.hex;
                  return (
                    <button
                      key={sw.name}
                      type="button"
                      className={`bng-swatch-btn ${isPicked ? 'active' : ''}`}
                      style={isPicked ? { borderColor: '#f59e0b', boxShadow: '0 0 0 1px rgba(245,158,11,0.55)' } : undefined}
                      title={`${sw.name} (${sw.finish})`}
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
          </div>
        </div>
      )}
    </div>
  );
}
