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
