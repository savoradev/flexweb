import React, { useRef, useState } from 'react';
import type { CarOption } from '../engine/EngineCore';
import type { SavedMapMetadata } from '../engine/SavedMapsDB';

interface ModsModalProps {
  modCars: CarOption[];
  modMaps: SavedMapMetadata[];
  activeCarId: string;
  activeMapId: string;
  carThumbs: Record<string, string>;
  carModStatus: string | null;
  carModError: string | null;
  mapModStatus: string | null;
  mapModError: string | null;
  onImportCarMod: (file: File) => Promise<void>;
  onSelectAndPlayCar: (car: CarOption) => Promise<void>;
  onDeleteCarMod: (car: CarOption) => Promise<void>;
  onImportMapMod: (file: File) => Promise<void>;
  onPlayMapMod: (map: SavedMapMetadata) => Promise<void>;
  onDeleteMapMod: (map: SavedMapMetadata) => Promise<void>;
  onClose: () => void;
}

function fmtSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return 'Custom .GLB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ModsModal({
  modCars,
  modMaps,
  activeCarId,
  activeMapId,
  carThumbs,
  carModStatus,
  carModError,
  mapModStatus,
  mapModError,
  onImportCarMod,
  onSelectAndPlayCar,
  onDeleteCarMod,
  onImportMapMod,
  onPlayMapMod,
  onDeleteMapMod,
  onClose,
}: ModsModalProps): React.ReactElement {
  const [tab, setTab] = useState<'cars' | 'maps'>('cars');
  const [busyId, setBusyId] = useState<string | null>(null);
  const carInputRef = useRef<HTMLInputElement | null>(null);
  const mapInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="bng-menu-backdrop" role="dialog" aria-label="FlexWeb Mods Manager">
      <div className="bng-modal-shell" style={{ maxWidth: '860px', width: '92vw' }}>
        <div className="bng-modal-header">
          <div>
            <span className="bng-eyebrow">FLEXCORE MODS MANAGER</span>
            <h2 className="bng-modal-title">Custom Cars &amp; Maps</h2>
          </div>
          <button type="button" className="btn btn-menu" onClick={onClose}>
            ← Back
          </button>
        </div>

        {/* Category Tabs: Cars / Maps */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginBottom: '16px' }}>
          <div className="bng-seg-group">
            <button
              type="button"
              className={`btn ${tab === 'cars' ? 'active' : ''}`}
              onClick={() => setTab('cars')}
            >
              Cars ({modCars.length})
            </button>
            <button
              type="button"
              className={`btn ${tab === 'maps' ? 'active' : ''}`}
              onClick={() => setTab('maps')}
            >
              Maps ({modMaps.length})
            </button>
          </div>

          {tab === 'cars' ? (
            <>
              <input
                ref={carInputRef}
                type="file"
                accept=".glb,.gltf"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void onImportCarMod(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="bng-cta-btn"
                style={{ width: 'auto', padding: '10px 18px' }}
                onClick={() => carInputRef.current?.click()}
              >
                + Import Car Mod (.glb)
              </button>
            </>
          ) : (
            <>
              <input
                ref={mapInputRef}
                type="file"
                accept=".glb,.gltf"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void onImportMapMod(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="bng-cta-btn"
                style={{ width: 'auto', padding: '10px 18px' }}
                onClick={() => mapInputRef.current?.click()}
              >
                + Import Map Mod (.glb)
              </button>
            </>
          )}
        </div>

        {/* Status / Error Feedback */}
        {tab === 'cars' && (carModStatus || carModError) && (
          <div
            style={{
              marginBottom: '14px',
              padding: '10px 14px',
              borderRadius: '8px',
              background: carModError ? 'rgba(239,68,68,0.14)' : 'rgba(245,158,11,0.14)',
              border: `1px solid ${carModError ? 'rgba(239,68,68,0.45)' : 'rgba(245,158,11,0.45)'}`,
              color: carModError ? '#fca5a5' : '#fde68a',
              fontSize: '0.84rem',
              fontWeight: 600,
            }}
          >
            {carModError || carModStatus}
          </div>
        )}
        {tab === 'maps' && (mapModStatus || mapModError) && (
          <div
            style={{
              marginBottom: '14px',
              padding: '10px 14px',
              borderRadius: '8px',
              background: mapModError ? 'rgba(239,68,68,0.14)' : 'rgba(245,158,11,0.14)',
              border: `1px solid ${mapModError ? 'rgba(239,68,68,0.45)' : 'rgba(245,158,11,0.45)'}`,
              color: mapModError ? '#fca5a5' : '#fde68a',
              fontSize: '0.84rem',
              fontWeight: 600,
            }}
          >
            {mapModError || mapModStatus}
          </div>
        )}

        {/* Cars Category */}
        {tab === 'cars' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '14px', maxHeight: '52vh', overflowY: 'auto', paddingRight: '4px' }}>
            {modCars.length === 0 ? (
              <div
                style={{
                  gridColumn: '1 / -1',
                  padding: '32px 20px',
                  textAlign: 'center',
                  borderRadius: '10px',
                  background: 'rgba(15, 18, 24, 0.6)',
                  border: '1px dashed rgba(255, 255, 255, 0.14)',
                  color: '#9ca3af',
                  fontSize: '0.9rem',
                }}
              >
                No custom car mods imported yet. Click <strong>+ Import Car Mod (.glb)</strong> to add a vehicle.
              </div>
            ) : (
              modCars.map((car) => {
                const cleanTitle = car.name.replace(/\s*\((public\/|Saved)\)$/i, '');
                const thumb = carThumbs[car.id];
                const isActive = car.id === activeCarId;
                return (
                  <article
                    key={car.id}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                      padding: '12px',
                      borderRadius: '10px',
                      background: 'rgba(15, 18, 24, 0.85)',
                      border: `1px solid ${isActive ? 'rgba(245, 158, 11, 0.7)' : 'rgba(255, 255, 255, 0.1)'}`,
                    }}
                  >
                    <div
                      style={{
                        height: '112px',
                        borderRadius: '8px',
                        overflow: 'hidden',
                        background: 'rgba(24, 28, 38, 0.9)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        position: 'relative',
                      }}
                    >
                      {thumb ? (
                        <img src={thumb} alt={cleanTitle} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      ) : (
                        <span style={{ color: '#9ca3af', fontSize: '0.78rem', fontWeight: 700, letterSpacing: '0.08em' }}>
                          3D CAR MOD
                        </span>
                      )}
                      {isActive && (
                        <span
                          style={{
                            position: 'absolute',
                            top: '8px',
                            right: '8px',
                            padding: '2px 7px',
                            borderRadius: '4px',
                            background: '#f59e0b',
                            color: '#111827',
                            fontSize: '0.68rem',
                            fontWeight: 800,
                          }}
                        >
                          ACTIVE
                        </span>
                      )}
                    </div>
                    <div>
                      <strong style={{ display: 'block', color: '#f4f4f5', fontSize: '0.95rem' }}>{cleanTitle}</strong>
                      <span style={{ color: '#9ca3af', fontSize: '0.76rem' }}>{fmtSize(car.bytes)}</span>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', marginTop: 'auto' }}>
                      <button
                        type="button"
                        className="bng-cta-btn"
                        style={{ flex: 1, padding: '8px 10px', fontSize: '0.82rem' }}
                        disabled={busyId === car.id}
                        onClick={async () => {
                          setBusyId(car.id);
                          try {
                            await onSelectAndPlayCar(car);
                          } finally {
                            setBusyId(null);
                          }
                        }}
                      >
                        {busyId === car.id ? 'Loading...' : 'Select & Play →'}
                      </button>
                      {car.savedInDB && (
                        <button
                          type="button"
                          className="btn btn-menu"
                          title={`Delete ${cleanTitle}`}
                          style={{ padding: '8px 10px' }}
                          onClick={() => void onDeleteCarMod(car)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        )}

        {/* Maps Category */}
        {tab === 'maps' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '14px', maxHeight: '52vh', overflowY: 'auto', paddingRight: '4px' }}>
            {modMaps.length === 0 ? (
              <div
                style={{
                  gridColumn: '1 / -1',
                  padding: '32px 20px',
                  textAlign: 'center',
                  borderRadius: '10px',
                  background: 'rgba(15, 18, 24, 0.6)',
                  border: '1px dashed rgba(255, 255, 255, 0.14)',
                  color: '#9ca3af',
                  fontSize: '0.9rem',
                }}
              >
                No custom map mods imported yet. Click <strong>+ Import Map Mod (.glb)</strong> — imported maps also appear in the <strong>Play → Map Selection</strong> screen.
              </div>
            ) : (
              modMaps.map((m) => {
                const isActive = m.id === activeMapId;
                return (
                  <article
                    key={m.id}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                      padding: '12px',
                      borderRadius: '10px',
                      background: 'rgba(15, 18, 24, 0.85)',
                      border: `1px solid ${isActive ? 'rgba(245, 158, 11, 0.7)' : 'rgba(255, 255, 255, 0.1)'}`,
                    }}
                  >
                    <div
                      style={{
                        height: '92px',
                        borderRadius: '8px',
                        background: 'linear-gradient(135deg, rgba(245,158,11,0.18), rgba(15,23,42,0.95))',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        position: 'relative',
                        border: '1px solid rgba(255,255,255,0.06)',
                      }}
                    >
                      <span style={{ color: '#fbbf24', fontSize: '0.78rem', fontWeight: 800, letterSpacing: '0.1em' }}>
                        CUSTOM MAP MOD
                      </span>
                      {isActive && (
                        <span
                          style={{
                            position: 'absolute',
                            top: '8px',
                            right: '8px',
                            padding: '2px 7px',
                            borderRadius: '4px',
                            background: '#f59e0b',
                            color: '#111827',
                            fontSize: '0.68rem',
                            fontWeight: 800,
                          }}
                        >
                          ACTIVE
                        </span>
                      )}
                    </div>
                    <div>
                      <strong style={{ display: 'block', color: '#f4f4f5', fontSize: '0.95rem' }}>{m.name}</strong>
                      <span style={{ color: '#9ca3af', fontSize: '0.76rem' }}>{fmtSize(m.bytes)} · Listed in Map Selection</span>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', marginTop: 'auto' }}>
                      <button
                        type="button"
                        className="bng-cta-btn"
                        style={{ flex: 1, padding: '8px 10px', fontSize: '0.82rem' }}
                        disabled={busyId === m.id}
                        onClick={async () => {
                          setBusyId(m.id);
                          try {
                            await onPlayMapMod(m);
                          } finally {
                            setBusyId(null);
                          }
                        }}
                      >
                        {busyId === m.id ? 'Loading...' : 'Play on Map →'}
                      </button>
                      {m.savedInDB && (
                        <button
                          type="button"
                          className="btn btn-menu"
                          title={`Delete ${m.name}`}
                          style={{ padding: '8px 10px' }}
                          onClick={() => void onDeleteMapMod(m)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}
