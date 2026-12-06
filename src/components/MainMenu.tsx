import React from 'react';
import type { SavedMapMetadata } from '../engine/SavedMapsDB';

interface MainMenuProps {
  mode: 'home' | 'maps';
  slides: string[];
  activeCarName: string;
  fps: number;
  modMaps: SavedMapMetadata[];
  racingAiCount: number;
  onPlay: () => void;
  onOpenCars: () => void;
  onOpenMods: () => void;
  onOpenSettings: () => void;
  onBackHome: () => void;
  onLaunchArena: () => void;
  onChangeRacingAiCount: (count: number) => void;
  onLaunchRacingTrack: (aiCount: number) => void;
  onLaunchModMap: (map: SavedMapMetadata) => void;
}

export function MainMenu({
  mode,
  slides,
  activeCarName,
  fps,
  modMaps,
  racingAiCount,
  onPlay,
  onOpenCars,
  onOpenMods,
  onOpenSettings,
  onBackHome,
  onLaunchArena,
  onChangeRacingAiCount,
  onLaunchRacingTrack,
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
                    <small>Proving Ground, GP Circuit &amp; Maps</small>
                  </span>
                </span>
              </button>

              <button
                id="menu-racing-btn"
                type="button"
                className="aaa-skew-btn"
                onClick={() => onLaunchRacingTrack(racingAiCount)}
              >
                <span className="aaa-unskew">
                  <span className="aaa-btn-icon">
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <path
                        d="M4 3v14M4 4h11l-2.2 3.5L15 11H4"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                  <span className="aaa-btn-copy">
                    <strong>RACING CIRCUIT</strong>
                    <small>Grand Prix Track · {racingAiCount} AI {racingAiCount === 1 ? 'Racer' : 'Racers'}</small>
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

              {/* Map 2: Grand Prix Racing Circuit + AI Racers */}
              <article className="bng-map-card playable">
                <div className="bng-map-thumb">
                  <div className="bng-map-placeholder circuit" aria-hidden="true">
                    <svg viewBox="0 0 220 124" className="bng-circuit-svg">
                      <path
                        d="M 46 96 L 46 34 C 46 18 68 18 82 28 C 98 38 112 18 138 18 C 166 18 182 32 182 54 L 182 88 C 182 104 156 106 144 92 C 132 76 122 50 104 52 C 88 54 90 88 76 98 C 66 106 46 108 46 96 Z"
                        fill="none"
                        stroke="rgba(255,255,255,0.16)"
                        strokeWidth="12"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <path
                        d="M 46 96 L 46 34 C 46 18 68 18 82 28 C 98 38 112 18 138 18 C 166 18 182 32 182 54 L 182 88 C 182 104 156 106 144 92 C 132 76 122 50 104 52 C 88 54 90 88 76 98 C 66 106 46 108 46 96 Z"
                        fill="none"
                        stroke="#f59e0b"
                        strokeWidth="2.4"
                        strokeDasharray="6 4"
                      />
                      <line x1="36" y1="62" x2="56" y2="62" stroke="#f8fafc" strokeWidth="3.2" />
                      <circle cx="44" cy="48" r="3.4" fill="#ff6b00" />
                      <circle cx="48" cy="54" r="3.2" fill="#0ea5e9" />
                      <circle cx="44" cy="69" r="3.4" fill="#10b981" />
                    </svg>
                    <span className="bng-circuit-caption">GP CIRCUIT · 1.65 KM · AI GRID</span>
                  </div>
                  <span className="bng-map-tag ready">RACING + AI</span>
                </div>
                <div className="bng-map-body">
                  <h3>Grand Prix Racing Circuit</h3>
                  <p>
                    1.65 km high-speed circuit with smooth apex curbs, 150m/100m/50m braking boards, start/finish gantry,
                    and competitive AI racers with realistic cornering &amp; full soft-body crash physics.
                  </p>
                  <div className="bng-ai-selector" role="group" aria-label="AI Opponents Count">
                    <span className="bng-ai-label">AI Opponents (Solarix X1 Grid):</span>
                    <div className="bng-ai-pills">
                      {[1, 2, 3, 4].map((n) => (
                        <button
                          key={n}
                          id={`ai-count-${n}-btn`}
                          type="button"
                          className={`bng-ai-pill ${racingAiCount === n ? 'active' : ''}`}
                          onClick={() => onChangeRacingAiCount(n)}
                        >
                          {n} AI
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="bng-map-meta">
                    <span>Vehicle: <strong>{activeCarName}</strong></span>
                  </div>
                  <button
                    id="launch-racing-track-btn"
                    type="button"
                    className="bng-cta-btn"
                    onClick={() => onLaunchRacingTrack(racingAiCount)}
                  >
                    Start Race ({racingAiCount} AI {racingAiCount === 1 ? 'Racer' : 'Racers'}) →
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
