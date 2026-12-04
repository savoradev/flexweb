import React, { useEffect, useRef, useState } from 'react';
import type { ArenaMapZone } from '../engine/CrashArena';
import type { EngineCore } from '../engine/EngineCore';
import type { SavedMapMetadata } from '../engine/SavedMapsDB';

interface ProjectedPin {
  num: number;
  x: number;
  y: number;
  visible: boolean;
}

interface ArenaMapOverlayProps {
  engine: EngineCore | null;
  speedUnit: 'kmh' | 'mph';
  modMaps?: SavedMapMetadata[];
  activeMapId?: string;
  mapModStatus?: string | null;
  mapModError?: string | null;
  onSelectStockMap?: () => void;
  onSelectModMap?: (map: SavedMapMetadata) => Promise<void>;
  onImportMapMod?: (file: File) => Promise<void>;
  onDeleteModMap?: (map: SavedMapMetadata) => Promise<void>;
  onTeleport: (zone: ArenaMapZone) => void;
  onLaunchCrash: (zone: ArenaMapZone, speedKmh: number) => void;
  onClose: () => void;
}

const SPEED_PRESETS_KMH = [50, 90, 140, 200, 250];

export function ArenaMapOverlay({
  engine,
  speedUnit,
  modMaps = [],
  activeMapId = 'stock-proving-ground',
  mapModStatus,
  mapModError,
  onSelectStockMap,
  onSelectModMap,
  onImportMapMod,
  onDeleteModMap,
  onTeleport,
  onLaunchCrash,
  onClose,
}: ArenaMapOverlayProps): React.ReactElement {
  const zones = engine?.arena.mapZones ?? [];
  const [selectedNum, setSelectedNum] = useState<number>(zones[0]?.num ?? 1);
  const selectedZone = zones.find((z) => z.num === selectedNum) ?? zones[0] ?? null;
  const [speedKmh, setSpeedKmh] = useState<number>(selectedZone?.defaultSpeedKmh ?? 120);
  const [pins, setPins] = useState<ProjectedPin[]>([]);
  const [carPin, setCarPin] = useState<{ x: number; y: number; visible: boolean }>({ x: 0, y: 0, visible: false });
  const mapModInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (selectedZone) {
      setSpeedKmh(selectedZone.defaultSpeedKmh);
    }
  }, [selectedZone?.num]);

  useEffect(() => {
    if (!engine) return;
    let rafId = 0;
    const tick = () => {
      const zs = engine.arena.mapZones;
      const nextPins: ProjectedPin[] = new Array(zs.length);
      for (let i = 0; i < zs.length; i++) {
        const z = zs[i];
        const p = engine.projectWorldToScreen(z.markerX, 1.8, z.markerZ);
        nextPins[i] = { num: z.num, x: p.x, y: p.y, visible: p.visible };
      }
      setPins(nextPins);
      const F = engine.vehicle.getFrame();
      setCarPin(engine.projectWorldToScreen(F[0], F[1] + 1.2, F[2]));
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [engine]);

  const fmtSpeed = (kmh: number) =>
    speedUnit === 'mph' ? `${Math.round(kmh * 0.621371)} mph` : `${Math.round(kmh)} km/h`;

  return (
    <div className="bng-mapview-layer" role="dialog" aria-label="Interactive Proving Ground Map">
      {/* Top Bar with Map Mods Switcher, Zoom +/-, Re-center & Exit */}
      <div className="bng-mapview-topbar" style={{ flexWrap: 'wrap', gap: '8px' }}>
        <div className="bng-mapview-title">
          <span className="bng-eyebrow">AERIAL MAP · PROVING GROUND &amp; MAP MODS</span>
          <strong>Drag to pan · Wheel or pinch to zoom · Click any station</strong>
        </div>
        <div className="bng-map-zoom-controls" style={{ flexWrap: 'wrap' }}>
          {onSelectStockMap && (
            <button
              type="button"
              className={`btn btn-menu ${activeMapId === 'stock-proving-ground' ? 'active' : ''}`}
              onClick={onSelectStockMap}
            >
              Stock Map
            </button>
          )}
          {modMaps.map((m) => (
            <span key={m.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '2px' }}>
              <button
                type="button"
                className={`btn btn-menu ${activeMapId === m.id ? 'active' : ''}`}
                title={`Load map mod: ${m.name}`}
                onClick={() => onSelectModMap && void onSelectModMap(m)}
              >
                {m.name}
              </button>
              {m.savedInDB && onDeleteModMap && (
                <button
                  type="button"
                  className="btn btn-menu"
                  title={`Delete ${m.name}`}
                  style={{ padding: '4px 7px' }}
                  onClick={() => void onDeleteModMap(m)}
                >
                  ×
                </button>
              )}
            </span>
          ))}
          {onImportMapMod && (
            <>
              <input
                ref={mapModInputRef}
                type="file"
                accept=".glb,.gltf"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void onImportMapMod(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="btn btn-menu"
                title="Import a custom .glb or .gltf map mod"
                onClick={() => mapModInputRef.current?.click()}
              >
                + Import Map (.glb)
              </button>
            </>
          )}
          <button
            id="map-zoom-in-btn"
            type="button"
            className="btn btn-menu"
            title="Zoom in"
            onClick={() => engine?.zoomMapBy(0.75)}
          >
            +
          </button>
          <button
            id="map-zoom-out-btn"
            type="button"
            className="btn btn-menu"
            title="Zoom out"
            onClick={() => engine?.zoomMapBy(1.33)}
          >
            −
          </button>
          <button
            id="map-recenter-btn"
            type="button"
            className="btn btn-menu"
            title="Re-center full map"
            onClick={() => engine?.recenterMap(false)}
          >
            Re-center
          </button>
          <button
            id="map-findcar-btn"
            type="button"
            className="btn btn-menu"
            title="Center on vehicle"
            onClick={() => engine?.recenterMap(true)}
          >
            My Car
          </button>
          <button id="close-mapview-btn" type="button" className="btn btn-menu" onClick={onClose}>
            ← Back (Esc)
          </button>
        </div>
        {(mapModStatus || mapModError) && (
          <div style={{ width: '100%', fontSize: '0.8rem', fontWeight: 600, color: mapModError ? '#f87171' : '#fbbf24' }}>
            {mapModError || mapModStatus}
          </div>
        )}
      </div>

      {/* Live 3D-Projected Numbered Pins on every Arena Test */}
      <div className="bng-mapview-pins">
        {carPin.visible && (
          <div
            className="bng-map-car-dot"
            style={{ left: `${carPin.x}px`, top: `${carPin.y}px` }}
            title="Current vehicle position"
          >
            YOU
          </div>
        )}
        {pins.map((p) => {
          if (!p.visible) return null;
          const z = zones.find((item) => item.num === p.num);
          if (!z) return null;
          const isSel = z.num === selectedNum;
          return (
            <button
              key={z.num}
              id={`map-pin-${z.num}`}
              type="button"
              className={`bng-map-pin ${z.category === 'suspension' ? 'susp' : 'crash'} ${isSel ? 'selected' : ''}`}
              style={{ left: `${p.x}px`, top: `${p.y}px` }}
              title={z.label}
              onClick={() => setSelectedNum(z.num)}
            >
              <span>{z.num}</span>
            </button>
          );
        })}
      </div>

      {/* Bottom Interactive Teleport / Crash Speed Control Dock */}
      {selectedZone && (
        <div className="bng-mapview-dock">
          <div className="bng-mapview-nums">
            {zones.map((z) => (
              <button
                key={z.num}
                type="button"
                className={`bng-num-chip ${z.num === selectedNum ? 'active' : ''}`}
                onClick={() => setSelectedNum(z.num)}
                title={z.label}
              >
                {z.num}
              </button>
            ))}
          </div>

          <div className="bng-mapview-card">
            <div className="bng-mapview-info">
              <span className="bng-zone-badge">STATION #{selectedZone.num}</span>
              <h3>{selectedZone.label}</h3>
            </div>

            <div className="bng-mapview-speed">
              <div className="bng-speed-head">
                <span>Launch / Impact Speed:</span>
                <strong>{fmtSpeed(speedKmh)}</strong>
              </div>
              <input
                type="range"
                min={20}
                max={260}
                step={5}
                value={speedKmh}
                onChange={(e) => setSpeedKmh(Number(e.target.value))}
              />
              <div className="bng-speed-pills">
                {SPEED_PRESETS_KMH.map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`btn ${speedKmh === s ? 'active' : ''}`}
                    onClick={() => setSpeedKmh(s)}
                  >
                    {fmtSpeed(s)}
                  </button>
                ))}
              </div>
            </div>

            <div className="bng-mapview-actions">
              <button
                id="map-teleport-btn"
                type="button"
                className="bng-pause-btn"
                onClick={() => onTeleport(selectedZone)}
              >
                Teleport Here (0 {speedUnit === 'mph' ? 'mph' : 'km/h'})
              </button>
              <button
                id="map-launch-crash-btn"
                type="button"
                className="bng-cta-btn"
                onClick={() => onLaunchCrash(selectedZone, speedKmh)}
              >
                Launch Crash at {fmtSpeed(speedKmh)} →
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
