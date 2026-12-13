import React from 'react';
import type { SavedMapMetadata } from '../engine/SavedMapsDB';

interface MainMenuProps {
  mode: 'home' | 'maps';
  slides: string[];
  activeCarName: string;
  fps: number;
  modMaps: SavedMapMetadata[];
  onPlay: () => void;
  onOpenCars: () => void;
  onOpenMods: () => void;
  onOpenSettings: () => void;
  onBackHome: () => void;
  onLaunchArena: () => void;
  onLaunchDesert: () => void;
  onLaunchSnow: () => void;
  onLaunchModMap: (map: SavedMapMetadata) => void;
}

export function MainMenu({
  mode,
  slides,
  activeCarName,
  fps,
  modMaps,
  onPlay,
  onOpenCars,
  onOpenMods,
  onOpenSettings,
  onBackHome,
  onLaunchArena,
  onLaunchDesert,
  onLaunchSnow,
  onLaunchModMap,
}: MainMenuProps): React.ReactElement {
  const mapThumb = slides.length > 0 ? slides[slides.length - 1] : null;

  return (
    <div className="aaa-menu-root" role="dialog" aria-label="FlexWeb Main Menu">
      {mode === 'home' ? (
        <>
          {/* Subtle left-to-right dark gradient scrim — keeps 3D car on the right 100% unobstructed */}
          <div className="aaa-scrim" aria-hidden="true" />

          {/* Left-Aligned Motorsport Navigation Column */}
          <div className="aaa-left-col">
            <header className="aaa-brand-block">
              <span className="aaa-engine-pill">FLEXCORE SOFT-BODY ENGINE</span>
              <div className="aaa-title-row">
                <span className="aaa-accent-bar" aria-hidden="true" />
                <h1 className="aaa-title">FLEXWEB</h1>
              </div>
              <div className="aaa-chassis-tag">
                <span className="aaa-chassis-dot" aria-hidden="true" />
                <span>ACTIVE CHASSIS // {activeCarName.toUpperCase()}</span>
              </div>
            </header>

            <nav className="aaa-nav-stack" aria-label="Main Menu">
              <button
                id="menu-play-btn"
                type="button"
                className="aaa-skew-btn primary"
                onClick={onPlay}
              >
                <span className="aaa-unskew">
                  <span className="aaa-btn-icon">
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <polygon points="4,2.5 13.5,8 4,13.5" fill="currentColor" />
                    </svg>
                  </span>
                  <span className="aaa-btn-copy">
                    <strong>PLAY</strong>
                    <small>Crash Test &amp; Proving Ground</small>
                  </span>
                </span>
              </button>

              <button
                id="menu-cars-btn"
                type="button"
                className="aaa-skew-btn"
                onClick={onOpenCars}
              >
                <span className="aaa-unskew">
                  <span className="aaa-btn-icon">
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeWidth="1.8" />
                      <circle cx="10" cy="10" r="2" fill="currentColor" />
                      <line x1="3.8" y1="9.4" x2="16.2" y2="9.4" stroke="currentColor" strokeWidth="1.6" />
                      <line x1="10" y1="12" x2="10" y2="16.5" stroke="currentColor" strokeWidth="1.6" />
                    </svg>
                  </span>
                  <span className="aaa-btn-copy">
                    <strong>GARAGE / CARS</strong>
                    <small>Showroom, Customize &amp; Specs</small>
                  </span>
                </span>
              </button>

              <button
                id="menu-mods-btn"
                type="button"
                className="aaa-skew-btn"
                onClick={onOpenMods}
              >
                <span className="aaa-unskew">
                  <span className="aaa-btn-icon">
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <path
                        d="M10 2.5L17 6.5v7L10 17.5 3 13.5v-7L10 2.5zm0 2.1L5.1 7.4 10 10.2l4.9-2.8L10 4.6zm-5 4.4v3.4l4.1 2.3v-3.4L5 9zm10 0l-4.1 2.3v3.4l4.1-2.3V9z"
                        fill="currentColor"
                      />
                    </svg>
                  </span>
                  <span className="aaa-btn-copy">
                    <strong>MODS</strong>
                    <small>Custom Cars &amp; Custom Maps (.glb)</small>
                  </span>
                </span>
              </button>

              <button
                id="menu-settings-btn-main"
                type="button"
                className="aaa-skew-btn"
                onClick={onOpenSettings}
              >
                <span className="aaa-unskew">
                  <span className="aaa-btn-icon">
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <path
                        d="M10 6.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4zm7.2 4.1l-1.4.5a5.6 5.6 0 0 1-.5 1.1l.7 1.3-1.5 1.5-1.3-.7a5.6 5.6 0 0 1-1.1.5l-.5 1.4H8.4l-.5-1.4a5.6 5.6 0 0 1-1.1-.5l-1.3.7-1.5-1.5.7-1.3a5.6 5.6 0 0 1-.5-1.1l-1.4-.5V9.1l1.4-.5a5.6 5.6 0 0 1 .5-1.1l-.7-1.3 1.5-1.5 1.3.7a5.6 5.6 0 0 1 1.1-.5l.5-1.4h3.2l.5 1.4a5.6 5.6 0 0 1 1.1.5l1.3-.7 1.5 1.5-.7 1.3c.2.4.4.7.5 1.1l1.4.5v1.8z"
                        fill="currentColor"
                      />
                    </svg>
                  </span>
                  <span className="aaa-btn-copy">
                    <strong>SETTINGS</strong>
                    <small>Controls, Web Audio &amp; Graphics</small>
                  </span>
                </span>
              </button>
            </nav>
          </div>

          {/* Bottom-left minimal monospace FPS pill badge */}
          <div className="aaa-fps-pill" aria-label="Frame Rate">
            {Math.round(fps)} FPS
          </div>
        </>
      ) : (
        <div className="bng-menu-backdrop">
          <div className="bng-modal-shell">
            <div className="bng-modal-header">
              <div>
                <span className="bng-eyebrow">MAP SELECTION</span>
                <h2 className="bng-modal-title">Choose an Environment</h2>
              </div>
              <button type="button" className="btn btn-menu" onClick={onBackHome}>
                ← Back
              </button>
            </div>

            <div className="bng-map-grid">
              {/* Map 1: Crash Test Arena (Playable immediately) */}
              <article className="bng-map-card playable">
                <div className="bng-map-thumb">
                  {mapThumb ? (
                    <img src={mapThumb} alt="Crash Test Arena" />
                  ) : (
                    <div className="bng-map-placeholder arena">PROVING GROUND 2 km × 2 km</div>
                  )}
                  <span className="bng-map-tag ready">PLAYABLE</span>
                </div>
                <div className="bng-map-body">
                  <h3>Crash Test Arena</h3>
                  <p>
                    2 km × 2 km Proving Ground (44 stations): banked perimeter speedway, 500 m NCAP radar runway,
                    360° drift bowl, touge hairpin circuit, skyway viaducts, twin box tunnels, multi-level stunt deck, and rallycross.
                  </p>
                  <div className="bng-map-meta">
                    <span>Vehicle: <strong>{activeCarName}</strong></span>
                  </div>
                  <button
                    id="launch-arena-btn"
                    type="button"
                    className="bng-cta-btn"
                    onClick={onLaunchArena}
                  >
                    Start on Crash Test Arena →
                  </button>
                </div>
              </article>

              {/* Map 2: Desert Proving Grounds (Playable Off-Road Desert) */}
              <article className="bng-map-card playable">
                <div className="bng-map-thumb">
                  <div
                    className="bng-map-placeholder"
                    style={{
                      background: 'linear-gradient(180deg, #2d6ec4 0%, #86b6e0 38%, #e2c89f 55%, #b86f42 78%, #6d3d22 100%)',
                      color: '#fff8ee',
                      textShadow: '0 2px 10px rgba(0,0,0,0.55)',
                      fontWeight: 800,
                      letterSpacing: '0.09em',
                    }}
                  >
                    DESERT PROVING GROUNDS · OFF-ROAD
                  </div>
                  <span className="bng-map-tag ready">NEW · OFF-ROAD</span>
                </div>
                <div className="bng-map-body">
                  <h3>Desert Proving Grounds</h3>
                  <p>
                    Johnson Valley-inspired Mojave desert: rippled sand dunes, banked red-ochre dirt rally loop,
                    weathered asphalt airstrip, corrugated washboard, rock-crawl articulation humps, and canyon mesas.
                  </p>
                  <div className="bng-map-meta">
                    <span>Vehicle: <strong>{activeCarName}</strong></span>
                  </div>
                  <button
                    id="launch-desert-btn"
                    type="button"
                    className="bng-cta-btn"
                    onClick={onLaunchDesert}
                  >
                    Start on Desert Proving Grounds →
                  </button>
                </div>
              </article>

              {/* Map 3: Alpine Snow Valley (Giant Open-World Snowy Roads with Dynamic Tire Clearing) */}
              <article className="bng-map-card playable">
                <div className="bng-map-thumb">
                  <div
                    className="bng-map-placeholder"
                    style={{
                      background: 'linear-gradient(180deg, #1d4e89 0%, #7ba7d7 38%, #dce8f5 62%, #eef4fb 82%, #9eb3c8 100%)',
                      color: '#0f2540',
                      textShadow: '0 1px 8px rgba(255,255,255,0.85)',
                      fontWeight: 800,
                      letterSpacing: '0.09em',
                    }}
                  >
                    ALPINE SNOW VALLEY · OPEN WORLD
                  </div>
                  <span className="bng-map-tag ready">NEW · DYNAMIC SNOW</span>
                </div>
                <div className="bng-map-body">
                  <h3>Alpine Snow Valley</h3>
                  <p>
                    Immense 5.2 km open-world alpine snow region: 9.5 km ring highway, frozen lake,
                    village, glacier plateau and deep powder — grip changes with the surface and
                    your tires carve real 3D ruts in the snow.
                  </p>
                  <div className="bng-map-meta">
                    <span>Vehicle: <strong>{activeCarName}</strong></span>
                  </div>
                  <button
                    id="launch-snow-btn"
                    type="button"
                    className="bng-cta-btn"
                    onClick={onLaunchSnow}
                  >
                    Start on Alpine Snow Valley →
                  </button>
                </div>
              </article>

              {/* Imported / Hosted Custom Map Mods */}
              {modMaps.map((m) => (
                <article key={m.id} className="bng-map-card playable">
                  <div className="bng-map-thumb">
                    <div className="bng-map-placeholder arena">CUSTOM MAP MOD (.GLB)</div>
                    <span className="bng-map-tag ready">MOD MAP</span>
                  </div>
                  <div className="bng-map-body">
                    <h3>{m.name}</h3>
                    <p>
                      Custom imported 3D environment with automatic drivable ground &amp; obstacle collision meshes.
                    </p>
                    <div className="bng-map-meta">
                      <span>Vehicle: <strong>{activeCarName}</strong></span>
                    </div>
                    <button
                      type="button"
                      className="bng-cta-btn"
                      onClick={() => onLaunchModMap(m)}
                    >
                      Start on {m.name} →
                    </button>
                  </div>
                </article>
              ))}

              {/* Map 2: City (Locked — Coming Soon) */}
              <article className="bng-map-card locked" aria-disabled="true">
                <div className="bng-map-thumb">
                  <div className="bng-map-placeholder city">
                    <div className="bng-city-grid" />
                    <span className="bng-coming-soon-banner">COMING SOON</span>
                  </div>
                  <span className="bng-map-tag soon">LOCKED</span>
                </div>
                <div className="bng-map-body">
                  <h3>Metro City</h3>
                  <p>
                    Dense urban grid with highway overpasses, intersections, parking garages, and live traffic AI.
                  </p>
                  <div className="bng-map-meta">
                    <span>Status: <strong>In Development</strong></span>
                  </div>
                  <button type="button" className="bng-cta-btn locked" disabled>
                    Coming Soon
                  </button>
                </div>
              </article>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
