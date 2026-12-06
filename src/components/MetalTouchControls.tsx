/**
 * Brushed-Aluminum Motorsport Touch Controls (SVGs)
 * Exact vector recreation of the user's machined aluminum BRAKE & GAS pedals
 * and matching brushed-metal < / > steering buttons with rubber grip inlays.
 */

export function MetalBrakePedalSvg() {
  return (
    <svg viewBox="0 0 180 108" className="metal-pedal-svg brake" aria-hidden="true">
      <defs>
        <linearGradient id="brushedAluBrake" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#d8dce1" />
          <stop offset="22%" stopColor="#b9bfc7" />
          <stop offset="52%" stopColor="#cfd4da" />
          <stop offset="82%" stopColor="#9aa0a8" />
          <stop offset="100%" stopColor="#777d85" />
        </linearGradient>
        <linearGradient id="rubberGrip" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#1c1e22" />
          <stop offset="50%" stopColor="#32353b" />
          <stop offset="100%" stopColor="#141619" />
        </linearGradient>
      </defs>

      {/* Outer black rubber bezel + brushed aluminum trapezoidal plate */}
      <path
        d="M 18 8 L 162 8 Q 173 8 170 20 L 157 90 Q 154 100 142 100 L 38 100 Q 26 100 23 90 L 10 20 Q 7 8 18 8 Z"
        fill="url(#brushedAluBrake)"
        stroke="#1b1d21"
        strokeWidth="4.5"
      />
      {/* Inner machined highlight rim */}
      <path
        d="M 21 12 L 159 12 Q 167 12 165 22 L 153 87 Q 150 95 140 95 L 40 95 Q 30 95 27 87 L 15 22 Q 13 12 21 12 Z"
        fill="none"
        stroke="rgba(255,255,255,0.45)"
        strokeWidth="1.2"
      />

      {/* Engraved BRAKE label */}
      <text
        x="90"
        y="27"
        textAnchor="middle"
        fill="#272a30"
        fontSize="13.5"
        fontWeight="800"
        fontFamily="Inter, system-ui, sans-serif"
        letterSpacing="0.06em"
      >
        BRAKE
      </text>

      {/* Left 3 angled rubber grip strips */}
      <line x1="25" y1="21" x2="36" y2="76" stroke="url(#rubberGrip)" strokeWidth="7.5" strokeLinecap="round" />
      <line x1="39" y1="21" x2="52" y2="87" stroke="url(#rubberGrip)" strokeWidth="7.5" strokeLinecap="round" />
      <line x1="53" y1="21" x2="66" y2="87" stroke="url(#rubberGrip)" strokeWidth="7.5" strokeLinecap="round" />
      <circle cx="38" cy="87" r="4.2" fill="#23262b" />

      {/* Right 3 angled rubber grip strips */}
      <line x1="127" y1="21" x2="114" y2="87" stroke="url(#rubberGrip)" strokeWidth="7.5" strokeLinecap="round" />
      <line x1="141" y1="21" x2="128" y2="87" stroke="url(#rubberGrip)" strokeWidth="7.5" strokeLinecap="round" />
      <line x1="155" y1="21" x2="144" y2="76" stroke="url(#rubberGrip)" strokeWidth="7.5" strokeLinecap="round" />
      <circle cx="142" cy="87" r="4.2" fill="#23262b" />

      {/* Center circular rubber grip studs */}
      {[38, 54, 70].map((cy, row) =>
        [70, 83, 97, 110].map((cx) => (
          <circle key={`${row}-${cx}`} cx={cx} cy={cy} r="4.1" fill="#23262b" />
        )),
      )}
      <circle cx="83" cy="87" r="4.1" fill="#23262b" />
      <circle cx="97" cy="87" r="4.1" fill="#23262b" />
    </svg>
  );
}

export function MetalGasPedalSvg() {
  return (
    <svg viewBox="0 0 92 216" className="metal-pedal-svg gas" aria-hidden="true">
      <defs>
        <linearGradient id="brushedAluGas" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#d8dce1" />
          <stop offset="28%" stopColor="#b8bec6" />
          <stop offset="56%" stopColor="#d1d6dc" />
          <stop offset="85%" stopColor="#949aa2" />
          <stop offset="100%" stopColor="#727880" />
        </linearGradient>
        <linearGradient id="rubberGripGas" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#1c1e22" />
          <stop offset="50%" stopColor="#32353b" />
          <stop offset="100%" stopColor="#141619" />
        </linearGradient>
      </defs>

      {/* Outer black rubber bezel + tall brushed aluminum gas plate */}
      <path
        d="M 16 8 L 76 8 Q 84 8 84 18 L 86 196 Q 86 208 74 208 L 18 208 Q 6 208 6 196 L 8 18 Q 8 8 16 8 Z"
        fill="url(#brushedAluGas)"
        stroke="#1b1d21"
        strokeWidth="4.5"
      />
      {/* Inner machined highlight rim */}
      <path
        d="M 18 12 L 74 12 Q 80 12 80 20 L 82 194 Q 82 203 72 203 L 20 203 Q 10 203 10 194 L 12 20 Q 12 12 18 12 Z"
        fill="none"
        stroke="rgba(255,255,255,0.45)"
        strokeWidth="1.2"
      />

      {/* Engraved GAS label */}
      <text
        x="46"
        y="29"
        textAnchor="middle"
        fill="#272a30"
        fontSize="13.5"
        fontWeight="800"
        fontFamily="Inter, system-ui, sans-serif"
        letterSpacing="0.06em"
      >
        GAS
      </text>

      {/* Top row: 3 vertical rubber bars + 2 outer studs */}
      <circle cx="19" cy="46" r="4" fill="#23262b" />
      <rect x="28" y="36" width="7.5" height="36" rx="3.75" fill="url(#rubberGripGas)" />
      <rect x="42.25" y="36" width="7.5" height="36" rx="3.75" fill="url(#rubberGripGas)" />
      <rect x="56.5" y="36" width="7.5" height="36" rx="3.75" fill="url(#rubberGripGas)" />
      <circle cx="73" cy="46" r="4" fill="#23262b" />

      {/* Middle section: side studs + staggered vertical grip bars */}
      {[84, 102, 120].map((cy) => (
        <g key={`m-${cy}`}>
          <circle cx="19" cy={cy} r="4" fill="#23262b" />
          <circle cx="73" cy={cy} r="4" fill="#23262b" />
        </g>
      ))}
      <circle cx="32" cy="84" r="4" fill="#23262b" />
      <circle cx="60" cy="84" r="4" fill="#23262b" />
      <rect x="28" y="96" width="7.5" height="36" rx="3.75" fill="url(#rubberGripGas)" />
      <rect x="42.25" y="82" width="7.5" height="50" rx="3.75" fill="url(#rubberGripGas)" />
      <rect x="56.5" y="96" width="7.5" height="36" rx="3.75" fill="url(#rubberGripGas)" />

      {/* Bottom section: side studs + staggered vertical grip bars */}
      {[144, 162, 180].map((cy) => (
        <g key={`b-${cy}`}>
          <circle cx="19" cy={cy} r="4" fill="#23262b" />
          <circle cx="73" cy={cy} r="4" fill="#23262b" />
        </g>
      ))}
      <circle cx="32" cy="144" r="4" fill="#23262b" />
      <circle cx="60" cy="144" r="4" fill="#23262b" />
      <rect x="28" y="156" width="7.5" height="36" rx="3.75" fill="url(#rubberGripGas)" />
      <rect x="42.25" y="142" width="7.5" height="50" rx="3.75" fill="url(#rubberGripGas)" />
      <rect x="56.5" y="156" width="7.5" height="36" rx="3.75" fill="url(#rubberGripGas)" />
    </svg>
  );
}

export function MetalSteerArrowSvg({ dir }: { dir: 'left' | 'right' }) {
  const isLeft = dir === 'left';
  return (
    <svg viewBox="0 0 124 106" className={`metal-steer-svg ${dir}`} aria-hidden="true">
      <defs>
        <linearGradient id={`brushedAluArrow-${dir}`} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#dce0e5" />
          <stop offset="32%" stopColor="#bcc2ca" />
          <stop offset="60%" stopColor="#d2d7dd" />
          <stop offset="100%" stopColor="#858b93" />
        </linearGradient>
      </defs>

      {/* Brushed aluminum trapezoidal keycap with dark rim */}
      <path
        d="M 16 8 L 108 8 Q 118 8 116 20 L 107 86 Q 105 98 93 98 L 31 98 Q 19 98 17 86 L 8 20 Q 6 8 16 8 Z"
        fill={`url(#brushedAluArrow-${dir})`}
        stroke="#22252a"
        strokeWidth="4"
      />
      <path
        d="M 19 12 L 105 12 Q 113 12 111 22 L 103 83 Q 101 93 91 93 L 33 93 Q 23 93 21 83 L 13 22 Q 11 12 19 12 Z"
        fill="none"
        stroke="rgba(255,255,255,0.48)"
        strokeWidth="1.2"
      />

      {/* Left & Right flanking dark rubber grip bars */}
      <line x1="22" y1="26" x2="29" y2="80" stroke="#25282e" strokeWidth="7" strokeLinecap="round" />
      <line x1="102" y1="26" x2="95" y2="80" stroke="#25282e" strokeWidth="7" strokeLinecap="round" />

      {/* Bold recessed chevron (< or >) */}
      {isLeft ? (
        <path
          d="M 76 31 L 44 53 L 76 75"
          fill="none"
          stroke="#23262c"
          strokeWidth="11"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M 48 31 L 80 53 L 48 75"
          fill="none"
          stroke="#23262c"
          strokeWidth="11"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/** Realistic 3-spoke motorsport steering wheel with stitched leather rim, 12-o'clock amber stripe, and CNC hub */
export function MetalSteeringWheelSvg({
  svgRef,
  angleDeg = 0,
}: {
  svgRef?: React.RefObject<SVGSVGElement | null>;
  angleDeg?: number;
}) {
  return (
    <svg
      ref={svgRef}
      viewBox="0 0 140 140"
      className="touch-wheel-svg"
      style={{ transform: `rotate(${angleDeg}deg)` }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="wheelRimLeather" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#323741" />
          <stop offset="48%" stopColor="#1b1f26" />
          <stop offset="100%" stopColor="#0f1217" />
        </linearGradient>
        <linearGradient id="wheelSpokeAlu" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#d4dae2" />
          <stop offset="50%" stopColor="#9aa2ae" />
          <stop offset="100%" stopColor="#5d646f" />
        </linearGradient>
      </defs>

      {/* Outer rim shadow + leather body */}
      <circle cx="70" cy="70" r="57" fill="none" stroke="rgba(0,0,0,0.62)" strokeWidth="17" />
      <circle cx="70" cy="70" r="57" fill="none" stroke="url(#wheelRimLeather)" strokeWidth="14" />
      {/* Subtle rim specular highlight & inner stitch */}
      <circle cx="70" cy="70" r="61.5" fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="1.2" />
      <circle cx="70" cy="70" r="52.5" fill="none" stroke="rgba(245,158,11,0.35)" strokeWidth="1" strokeDasharray="3 4" />

      {/* 12-o'clock top-center amber alignment band */}
      <rect x="65.5" y="6.5" width="9" height="14" rx="2.5" fill="#f59e0b" stroke="#09090b" strokeWidth="1" />

      {/* Thumb bolsters at 9:30 and 2:30 */}
      <path d="M 18 54 Q 24 62 18 70" fill="none" stroke="#2c313b" strokeWidth="6" strokeLinecap="round" />
      <path d="M 122 54 Q 116 62 122 70" fill="none" stroke="#2c313b" strokeWidth="6" strokeLinecap="round" />

      {/* 3 Brushed-aluminum motorsport spokes with lightening slots */}
      <path d="M 20 64 L 54 66 L 54 78 L 22 76 Z" fill="url(#wheelSpokeAlu)" stroke="#181b20" strokeWidth="1.4" />
      <path d="M 120 64 L 86 66 L 86 78 L 118 76 Z" fill="url(#wheelSpokeAlu)" stroke="#181b20" strokeWidth="1.4" />
      <path d="M 62 84 L 78 84 L 76 120 L 64 120 Z" fill="url(#wheelSpokeAlu)" stroke="#181b20" strokeWidth="1.4" />
      {/* Weight-reduction slots in spokes */}
      <rect x="29" y="68.5" width="16" height="4.2" rx="2" fill="#14171c" />
      <rect x="95" y="68.5" width="16" height="4.2" rx="2" fill="#14171c" />
      <rect x="67.5" y="93" width="5" height="17" rx="2.5" fill="#14171c" />

      {/* Center billet hub + 6 hex bolts + horn emblem */}
      <circle cx="70" cy="70" r="20" fill="#181c22" stroke="#9aa2ae" strokeWidth="2.5" />
      <circle cx="70" cy="70" r="14.5" fill="#0d1015" stroke="rgba(245,158,11,0.75)" strokeWidth="1.8" />
      {[0, 60, 120, 180, 240, 300].map((deg) => {
        const rad = (deg * Math.PI) / 180;
        return (
          <circle
            key={deg}
            cx={70 + Math.cos(rad) * 17.2}
            cy={70 + Math.sin(rad) * 17.2}
            r="1.35"
            fill="#d4dae2"
          />
        );
      })}
      <circle cx="70" cy="70" r="5" fill="#f59e0b" opacity="0.9" />
    </svg>
  );
}

/** Realistic vertical hydraulic drift / rally handbrake lever with live pull travel & LED lock status */
export function MetalHandbrakeLeverSvg({ pull = 0 }: { pull: number }) {
  const clamped = Math.max(0, Math.min(1, pull));
  const engaged = clamped > 0.12;
  // Lever handle slides down along the hydraulic guide track & slightly enlarges (pulling toward driver)
  const travelY = clamped * 44;
  const handleScale = 1 + clamped * 0.09;

  return (
    <svg viewBox="0 0 86 196" className="metal-hb-svg" aria-hidden="true">
      <defs>
        <linearGradient id="hbHousing" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#1c2028" />
          <stop offset="50%" stopColor="#2c323d" />
          <stop offset="100%" stopColor="#14171d" />
        </linearGradient>
        <linearGradient id="hbBilletShaft" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#9aa2ae" />
          <stop offset="45%" stopColor="#e4e8ee" />
          <stop offset="100%" stopColor="#69707c" />
        </linearGradient>
        <linearGradient id="hbRedGrip" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#88131b" />
          <stop offset="35%" stopColor="#e11d2a" />
          <stop offset="68%" stopColor="#b91c1c" />
          <stop offset="100%" stopColor="#690e14" />
        </linearGradient>
      </defs>

      {/* Machined hydraulic base housing */}
      <rect
        x="13"
        y="12"
        width="60"
        height="174"
        rx="12"
        fill="url(#hbHousing)"
        stroke={engaged ? '#ef4444' : '#3f4654'}
        strokeWidth="2.5"
      />
      {/* Mounting flange bolts */}
      <circle cx="22" cy="22" r="3" fill="#8b93a0" stroke="#0f1116" strokeWidth="1" />
      <circle cx="64" cy="22" r="3" fill="#8b93a0" stroke="#0f1116" strokeWidth="1" />
      <circle cx="22" cy="176" r="3" fill="#8b93a0" stroke="#0f1116" strokeWidth="1" />
      <circle cx="64" cy="176" r="3" fill="#8b93a0" stroke="#0f1116" strokeWidth="1" />

      {/* Recessed vertical slot track */}
      <rect x="36" y="34" width="14" height="120" rx="7" fill="#090b0f" stroke="#475060" strokeWidth="1.2" />
      {/* Active crimson hydraulic pressure bar inside slot */}
      {engaged && (
        <rect
          x="39"
          y="38"
          width="8"
          height={Math.max(12, 22 + travelY * 1.45)}
          rx="4"
          fill="#ef4444"
          opacity="0.88"
        />
      )}

      {/* Hydraulic master cylinder barrel at bottom */}
      <rect x="26" y="142" width="34" height="24" rx="5" fill="#171a21" stroke="#64748b" strokeWidth="1.5" />
      <circle cx="43" cy="154" r="6" fill="#94a3b8" stroke="#0f1116" strokeWidth="1.5" />

      {/* Moving CNC Billet Shaft + Anodized Red Knurled Handle */}
      <g transform={`translate(43, ${66 + travelY}) scale(${handleScale}) translate(-43, -66)`}>
        {/* Billet aluminum shaft connecting pivot to grip */}
        <rect x="37.5" y="72" width="11" height="82" rx="4" fill="url(#hbBilletShaft)" stroke="#181b20" strokeWidth="1.4" />
        {/* Lightening holes in CNC shaft */}
        <circle cx="43" cy="96" r="2.8" fill="#11141a" />
        <circle cx="43" cy="112" r="2.8" fill="#11141a" />
        <circle cx="43" cy="128" r="2.8" fill="#11141a" />

        {/* Anodized Red Motorsport Grip Handle */}
        <rect x="27" y="18" width="32" height="62" rx="10" fill="url(#hbRedGrip)" stroke="#140708" strokeWidth="2.2" />
        {/* Knurled grip grooves */}
        {[28, 36, 44, 52, 60, 68].map((gy) => (
          <line key={gy} x1="30" y1={gy} x2="56" y2={gy} stroke="rgba(0,0,0,0.42)" strokeWidth="2.2" strokeLinecap="round" />
        ))}
        {/* Top anodized billet cap */}
        <rect x="31" y="14" width="24" height="7" rx="3.5" fill="#d4dae2" stroke="#181b20" strokeWidth="1.2" />
      </g>

      {/* Status LED + engraved label at bottom */}
      <circle cx="24" cy="154" r="3.4" fill={engaged ? '#ff2020' : '#334155'} />
      <text
        x="43"
        y="179"
        textAnchor="middle"
        fill={engaged ? '#fca5a5' : '#94a3b8'}
        fontSize="8.5"
        fontWeight="900"
        fontFamily="JetBrains Mono, ui-monospace, monospace"
        letterSpacing="0.08em"
      >
        {engaged ? 'LOCKED' : 'E-BRAKE'}
      </text>
    </svg>
  );
}

