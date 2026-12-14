import React, { useEffect, useRef, useState } from 'react';
import type { ArenaMapZone } from '../engine/CrashArena';
import type { EngineCore } from '../engine/EngineCore';

interface ArenaMapOverlayProps {
  engine: EngineCore | null;
  speedUnit: 'kmh' | 'mph';
  onTeleport: (zone: ArenaMapZone) => void;
  onLaunchCrash: (zone: ArenaMapZone, speedKmh: number) => void;
  onClose: () => void;
}

const SPEED_PRESETS_KMH = [50, 90, 140, 200, 250];
const SPEED_MIN_KMH = 20;
const SPEED_FALLBACK_KMH = 50;

/**
 * Last station + launch speed chosen per map, kept for the whole session.
 * The overlay unmounts on close, so component state alone reset the
 * selection to STATION #1 and the speed to the zone default (0 km/h on
 * the snow map, below the slider minimum) at every reopening.
 */
const mapSelectionByMap = new Map<string, { num: number; speedKmh: number; speedChosen: boolean }>();

function defaultSpeedFor(zone: ArenaMapZone | null): number {
  const d = zone?.defaultSpeedKmh ?? 0;
  return d >= SPEED_MIN_KMH ? d : SPEED_FALLBACK_KMH;
}

export function ArenaMapOverlay({
  engine,
  speedUnit,
  onTeleport,
  onLaunchCrash,
  onClose,
}: ArenaMapOverlayProps): React.ReactElement {
  const zones = engine?.arena.mapZones ?? [];
  const mapId = engine?.activeMapId ?? 'stock';
  const saved = mapSelectionByMap.get(mapId);
  const [selectedNum, setSelectedNumState] = useState<number>(
    saved && zones.some((z) => z.num === saved.num) ? saved.num : zones[0]?.num ?? 1,
  );
  const selectedZone = zones.find((z) => z.num === selectedNum) ?? zones[0] ?? null;
  const [speedKmh, setSpeedKmhState] = useState<number>(
    saved ? saved.speedKmh : defaultSpeedFor(selectedZone),
  );
  const speedChosenRef = useRef<boolean>(saved?.speedChosen ?? false);
  const pinRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const carPinRef = useRef<HTMLDivElement | null>(null);

  const persist = (num: number, speed: number, chosen: boolean) => {
    mapSelectionByMap.set(mapId, { num, speedKmh: speed, speedChosen: chosen });
  };

  const setSelectedNum = (num: number) => {
    setSelectedNumState(num);
    // Follow the new station's default speed only until the player picks
    // a speed manually; after that their speed survives station changes
    // and map reopenings.
    if (!speedChosenRef.current) {
      const zone = zones.find((z) => z.num === num) ?? null;
      const speed = defaultSpeedFor(zone);
      setSpeedKmhState(speed);
      persist(num, speed, false);
    } else {
      persist(num, speedKmh, true);
    }
  };

  const setSpeedKmh = (speed: number) => {
    const clamped = Math.max(SPEED_MIN_KMH, Math.min(260, speed));
    speedChosenRef.current = true;
    setSpeedKmhState(clamped);
    persist(selectedNum, clamped, true);
  };

  // Pins are positioned by direct DOM writes: the old RAF loop called
  // setState twice per frame (full React re-render + allocations) for as
  // long as the map was open.
  useEffect(() => {
    if (!engine) return;
    let rafId = 0;
    const tick = () => {
      const zs = engine.arena.mapZones;
      for (let i = 0; i < zs.length; i++) {
        const el = pinRefs.current[i];
        if (!el) continue;
        const p = engine.projectWorldToScreen(zs[i].markerX, 1.8, zs[i].markerZ);
        el.style.display = p.visible ? '' : 'none';
        if (p.visible) {
          el.style.left = `${p.x}px`;
          el.style.top = `${p.y}px`;
        }
      }
      const carEl = carPinRef.current;
      if (carEl) {
        const F = engine.vehicle.getFrame();
        const p = engine.projectWorldToScreen(F[0], F[1] + 1.2, F[2]);
        carEl.style.display = p.visible ? '' : 'none';
        if (p.visible) {
          carEl.style.left = `${p.x}px`;
          carEl.style.top = `${p.y}px`;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [engine]);

  const fmtSpeed = (kmh: number) =>
    speedUnit === 'mph' ? `${Math.round(kmh * 0.621371)} mph` : `${Math.round(kmh)} km/h`;

  return (
    <div className="bng-mapview-layer" role="dialog" aria-label="Interactive Proving Ground Map">
      {/* Top Bar with Zoom +/-, Re-center & Exit */}
      <div className="bng-mapview-topbar">
        <div className="bng-mapview-title">
          <span className="bng-eyebrow">
            {engine?.activeMapId === 'alpine-snow-valley'
              ? 'AERIAL MAP · 8.4 KM × 8.4 KM ALPINE SNOW VALLEY'
              : 'AERIAL MAP · 2 KM × 2 KM PROVING GROUND'}
          </span>
          <strong>Drag to pan · Wheel or pinch to zoom · Click any station</strong>
        </div>
        <div className="bng-map-zoom-controls">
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
      </div>

      {/* Live 3D-Projected Numbered Pins on every Arena Test */}
      <div className="bng-mapview-pins">
        <div
          ref={carPinRef}
          className="bng-map-car-dot"
          style={{ display: 'none' }}
          title="Current vehicle position"
        >
          YOU
        </div>
        {zones.map((z, i) => (
          <button
            key={z.num}
            ref={(el) => { pinRefs.current[i] = el; }}
            id={`map-pin-${z.num}`}
            type="button"
            className={`bng-map-pin ${z.category === 'suspension' ? 'susp' : 'crash'} ${z.num === selectedNum ? 'selected' : ''}`}
            style={{ display: 'none' }}
            title={z.label}
            onClick={() => setSelectedNum(z.num)}
          >
            <span>{z.num}</span>
          </button>
        ))}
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
