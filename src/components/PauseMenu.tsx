import React from 'react';

interface PauseMenuProps {
  touchEnabled: boolean;
  onContinue: () => void;
  onOpenMap: () => void;
  onOpenMapSelect: () => void;
  onOpenCars: () => void;
  onOpenSettings: () => void;
  onMainMenu: () => void;
  onToggleTouch: () => void;
}

export function PauseMenu({
  onContinue,
  onOpenMap,
  onOpenMapSelect,
  onOpenCars,
  onOpenSettings,
  onMainMenu,
}: PauseMenuProps): React.ReactElement {
  return (
    <div className="bng-overlay-backdrop" role="dialog" aria-label="Pause Menu">
      <div className="fx-pause-card">
        <div className="fx-pause-header">
          <div className="fx-pause-title-block">
            <span className="fx-pause-eyebrow">SIMULATION PAUSED</span>
            <h2>FLEXWEB</h2>
          </div>

          {/* Subtle wireframe chassis silhouette emblem */}
          <svg
            viewBox="0 0 92 42"
            className="fx-pause-emblem"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {/* Chassis body outline */}
            <path d="M 10 26 L 18 18 L 36 16 L 52 9 L 72 9 L 82 17 L 84 24 L 74 28 L 22 33 Z" opacity="0.65" />
            {/* Internal frame rails */}
            <line x1="25" y1="29" x2="72" y2="21" opacity="0.85" />
            <line x1="36" y1="16" x2="54" y2="25" opacity="0.45" />
            <line x1="52" y1="9" x2="64" y2="22" opacity="0.45" />
            {/* 4 Wireframe wheels */}
            <ellipse cx="26" cy="31" rx="6.5" ry="6.5" opacity="0.9" />
            <ellipse cx="26" cy="31" rx="2.6" ry="2.6" opacity="0.55" />
            <ellipse cx="75" cy="22" rx="6" ry="6" opacity="0.9" />
            <ellipse cx="75" cy="22" rx="2.4" ry="2.4" opacity="0.55" />
            <ellipse cx="16" cy="24" rx="4.5" ry="4.5" opacity="0.5" />
            <ellipse cx="60" cy="15" rx="4.2" ry="4.2" opacity="0.5" />
          </svg>
        </div>

        <div className="fx-pause-divider" />

        <nav className="fx-pause-actions" aria-label="Pause Actions">
          <button id="pause-continue-btn" type="button" className="fx-pause-btn primary" onClick={onContinue}>
            <svg viewBox="0 0 20 20" className="fx-pause-ico" aria-hidden="true">
              <path d="M5 5.5L9.5 10 5 14.5M10.5 5.5L15 10l-4.5 4.5" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>Continue</span>
          </button>

          <button id="pause-map-btn" type="button" className="fx-pause-btn" onClick={onOpenMap}>
            <svg viewBox="0 0 20 20" className="fx-pause-ico" aria-hidden="true">
              <path d="M3 6.5l4.5-1.8 5 1.8L17 4.7v10.2l-4.5 1.8-5-1.8L3 16.7V6.5z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
              <line x1="7.5" y1="4.7" x2="7.5" y2="14.9" stroke="currentColor" strokeWidth="1.2" />
              <line x1="12.5" y1="6.5" x2="12.5" y2="16.7" stroke="currentColor" strokeWidth="1.2" />
              <circle cx="10" cy="9" r="2.2" fill="currentColor" />
            </svg>
            <span>Map</span>
          </button>

          <button id="pause-switch-map-btn" type="button" className="fx-pause-btn" onClick={onOpenMapSelect}>
            <svg viewBox="0 0 20 20" className="fx-pause-ico" aria-hidden="true">
              <path d="M4 3.5v13M4 4.5h11l-2.2 3.2L15 11H4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>Switch Map / Racing AI</span>
          </button>

          <button id="pause-cars-btn" type="button" className="fx-pause-btn" onClick={onOpenCars}>
            <svg viewBox="0 0 20 20" className="fx-pause-ico" aria-hidden="true">
              <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeWidth="1.9" />
              <circle cx="10" cy="10" r="2.1" fill="currentColor" />
              <line x1="3.6" y1="9.2" x2="16.4" y2="9.2" stroke="currentColor" strokeWidth="1.8" />
              <line x1="10" y1="12" x2="10" y2="16.6" stroke="currentColor" strokeWidth="1.8" />
            </svg>
            <span>Cars</span>
          </button>

          <button id="pause-settings-btn" type="button" className="fx-pause-btn" onClick={onOpenSettings}>
            <svg viewBox="0 0 20 20" className="fx-pause-ico" aria-hidden="true">
              <path
                d="M10 6.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4zm7.4 4.2l-1.5.5a5.8 5.8 0 0 1-.5 1.2l.8 1.4-1.6 1.6-1.4-.8a5.8 5.8 0 0 1-1.2.5l-.5 1.5H8.5l-.5-1.5a5.8 5.8 0 0 1-1.2-.5l-1.4.8-1.6-1.6.8-1.4a5.8 5.8 0 0 1-.5-1.2l-1.5-.5V8.9l1.5-.5a5.8 5.8 0 0 1 .5-1.2l-.8-1.4 1.6-1.6 1.4.8a5.8 5.8 0 0 1 1.2-.5L8.5 3h3l.5 1.5a5.8 5.8 0 0 1 1.2.5l1.4-.8 1.6 1.6-.8 1.4c.2.4.4.8.5 1.2l1.5.5V11z"
                fill="currentColor"
              />
            </svg>
            <span>Settings</span>
          </button>

          <button id="pause-mainmenu-btn" type="button" className="fx-pause-btn danger" onClick={onMainMenu}>
            <svg viewBox="0 0 20 20" className="fx-pause-ico" aria-hidden="true">
              <path d="M9 4h6.5a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              <path d="M3.5 10h8M8.8 7l3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>Main Menu</span>
          </button>
        </nav>
      </div>
    </div>
  );
}
