import { forwardRef, useImperativeHandle, useRef } from 'react';
import type { VehicleTelemetry } from '../engine/SoftBodyVehicle';

export interface MotorsportClusterHandle {
  update(tel: VehicleTelemetry, fps: number, mph: boolean, dt?: number): void;
}

interface MotorsportClusterProps {
  speedUnitLabel: string;
}

const RPM_START_DEG = -135;
const RPM_SWEEP_DEG = 215; // 0 -> 7.5k RPM arc on left pod
const SPD_START_DEG = -135;
const SPD_SWEEP_DEG = 270; // 0 -> 300 km/h (or 0 -> 200 mph) arc on right pod

// Auxiliary Fuel & Temp gauge arc: bottom-left (-125 deg) -> top-right (+75 deg)
const AUX_START_DEG = -125;
const AUX_SWEEP_DEG = 200;

function polarPt(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = ((deg - 90) * Math.PI) / 180;
  return [cx + Math.cos(rad) * r, cy + Math.sin(rad) * r];
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const [x0, y0] = polarPt(cx, cy, r, startDeg);
  const [x1, y1] = polarPt(cx, cy, r, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${largeArc} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
}

/**
 * Dual-Pod Asymmetric Automotive Instrument Cluster + Brushed-Metal Fuel & Temp Gauge Pod
 * - Top Left pod: Analog Tachometer (0–7.5 x1000 RPM, redline band, orange needle, digital RPM box)
 * - Top Right pod: Large Analog Speedometer (0–300 km/h with red minor ticks, red needle, digital speed box)
 * - Bottom Brushed-Metal Pod: Dual Fuel (E->F) & Coolant Temp (C->H) analog gauges with digital readouts
 * - 100% direct DOM/SVG ref updates inside `update()` at full frame rate -> zero React re-renders!
 */
export const MotorsportCluster = forwardRef<MotorsportClusterHandle, MotorsportClusterProps>(
  function MotorsportCluster({ speedUnitLabel }, ref) {
    const smoothRpm = useRef(850);
    const smoothSpd = useRef(0);
    const smoothFuel = useRef(1);
    const smoothTemp = useRef(88);
    const slowTextTimer = useRef(0);
    const lastText = useRef({
      rpm: '',
      spd: '',
      gear: '',
      unit: '',
      fuel: '',
      fuelLow: false,
      temp: '',
      tempHot: false,
    });

    const rpmNeedleRef = useRef<SVGGElement | null>(null);
    const spdNeedleRef = useRef<SVGGElement | null>(null);
    const rpmDigitsRef = useRef<HTMLSpanElement | null>(null);
    const spdDigitsRef = useRef<HTMLSpanElement | null>(null);
    const spdUnitRef = useRef<HTMLSpanElement | null>(null);
    const gearTextRef = useRef<SVGTextElement | null>(null);

    const fuelNeedleRef = useRef<SVGGElement | null>(null);
    const tempNeedleRef = useRef<SVGGElement | null>(null);
    const fuelTextRef = useRef<HTMLSpanElement | null>(null);
    const tempTextRef = useRef<HTMLSpanElement | null>(null);

    useImperativeHandle(ref, () => ({
      update(tel: VehicleTelemetry, _fps: number, mph: boolean, dt = 1 / 60) {
        const clampedDt = Math.min(0.05, Math.max(0.001, dt));
        const rawSpeed = mph ? tel.speedKmh * 0.621371 : tel.speedKmh;
        const maxScale = mph ? 200 : 300;

        // Frame-rate-independent snappy damping (~35ms response time: instant feel, zero jitter)
        const rpmAlpha = 1 - Math.exp(-32 * clampedDt);
        const spdAlpha = 1 - Math.exp(-28 * clampedDt);
        const auxAlpha = 1 - Math.exp(-14 * clampedDt);

        smoothRpm.current += (tel.rpm - smoothRpm.current) * rpmAlpha;
        smoothSpd.current += (rawSpeed - smoothSpd.current) * spdAlpha;

        const targetFuel = Math.max(0, Math.min(1, tel.mech.fuelLevel));
        const targetTemp = Math.max(50, Math.min(130, tel.mech.engineTemp));
        smoothFuel.current += (targetFuel - smoothFuel.current) * auxAlpha;
        smoothTemp.current += (targetTemp - smoothTemp.current) * auxAlpha;

        const rpmFrac = Math.min(1, Math.max(0, smoothRpm.current / 7500));
        const spdFrac = Math.min(1, Math.max(0, smoothSpd.current / maxScale));
        const fuelFrac = Math.min(1, Math.max(0, smoothFuel.current));
        const tempFrac = Math.min(1, Math.max(0, (smoothTemp.current - 50) / 80));

        if (rpmNeedleRef.current) {
          const deg = RPM_START_DEG + rpmFrac * RPM_SWEEP_DEG;
          rpmNeedleRef.current.style.transform = `rotate(${deg.toFixed(2)}deg)`;
        }
        if (spdNeedleRef.current) {
          const deg = SPD_START_DEG + spdFrac * SPD_SWEEP_DEG;
          spdNeedleRef.current.style.transform = `rotate(${deg.toFixed(2)}deg)`;
        }
        if (fuelNeedleRef.current) {
          const deg = AUX_START_DEG + fuelFrac * AUX_SWEEP_DEG;
          fuelNeedleRef.current.style.transform = `rotate(${deg.toFixed(2)}deg)`;
        }
        if (tempNeedleRef.current) {
          const deg = AUX_START_DEG + tempFrac * AUX_SWEEP_DEG;
          tempNeedleRef.current.style.transform = `rotate(${deg.toFixed(2)}deg)`;
        }

        const c = lastText.current;

        // Digital readouts use the same smoothed values as the needles:
        // one displayed source, so digits and needle can no longer disagree
        // by several km/h during hard acceleration/braking.
        const rpmStr = String(Math.round(smoothRpm.current));
        if (rpmDigitsRef.current && c.rpm !== rpmStr) {
          c.rpm = rpmStr;
          rpmDigitsRef.current.textContent = rpmStr;
        }
        const spdStr = smoothSpd.current.toFixed(1);
        if (spdDigitsRef.current && c.spd !== spdStr) {
          c.spd = spdStr;
          spdDigitsRef.current.textContent = spdStr;
        }
        const gearStr = tel.gear || 'N';
        if (gearTextRef.current && c.gear !== gearStr) {
          c.gear = gearStr;
          gearTextRef.current.textContent = gearStr;
          gearTextRef.current.setAttribute('fill', gearStr === 'R' ? '#ef4444' : gearStr === 'N' ? '#94a3b8' : '#f59e0b');
        }
        const unitStr = mph ? 'MPH' : 'KM/H';
        if (spdUnitRef.current && c.unit !== unitStr) {
          c.unit = unitStr;
          spdUnitRef.current.textContent = unitStr;
        }

        // Update digital FUEL & TEMP boxes cleanly (~12 Hz)
        slowTextTimer.current += clampedDt;
        if (slowTextTimer.current >= 0.08) {
          slowTextTimer.current = 0;

          const fPct = Math.round(targetFuel * 100);
          const fuelStr = `FUEL: ${fPct}%`;
          const fuelLow = fPct <= 25;
          if (fuelTextRef.current && (c.fuel !== fuelStr || c.fuelLow !== fuelLow)) {
            c.fuel = fuelStr;
            c.fuelLow = fuelLow;
            fuelTextRef.current.textContent = fuelStr;
            fuelTextRef.current.classList.toggle('alert-red', fuelLow);
          }

          const tC = Math.round(tel.mech.engineTemp);
          const tempStr = `TEMP: ${tC}C`;
          const tempHot = tC >= 110;
          if (tempTextRef.current && (c.temp !== tempStr || c.tempHot !== tempHot)) {
            c.temp = tempStr;
            c.tempHot = tempHot;
            tempTextRef.current.textContent = tempStr;
            tempTextRef.current.classList.toggle('alert-red', tempHot);
          }
        }
      },
    }), []);

    // Top Left Pod (Tachometer) center=(78, 122), radius=58
    const rpmCx = 78;
    const rpmCy = 122;

    // Top Right Pod (Speedometer) center=(214, 108), radius=86
    const spdCx = 214;
    const spdCy = 108;

    // Bottom Dual Fuel & Temp Pod geometry (viewBox 0 0 268 122)
    const fuelCx = 72;
    const tempCx = 196;
    const auxCy = 62;
    const auxR = 36;
    const q1Deg = AUX_START_DEG + AUX_SWEEP_DEG * 0.25; // 1/4 from start (E -> 1/4 red on Fuel)
    const q3Deg = AUX_START_DEG + AUX_SWEEP_DEG * 0.75; // 1/4 down from end (H -> 1/4 red on Temp)
    const endDeg = AUX_START_DEG + AUX_SWEEP_DEG;

    return (
      <footer className="dual-cluster-hud" aria-label="Automotive Instrument Cluster">
        <div className="dual-cluster-dials">
          <svg viewBox="0 0 318 206" className="dual-cluster-svg" aria-hidden="true">
            <defs>
              <linearGradient id="bezelMetallic" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#4b4b52" />
                <stop offset="45%" stopColor="#27272a" />
                <stop offset="100%" stopColor="#3f3f46" />
              </linearGradient>
              <linearGradient id="housingDark" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#262930" />
                <stop offset="100%" stopColor="#121418" />
              </linearGradient>
              <radialGradient id="dialCharcoal" cx="50%" cy="42%" r="60%">
                <stop offset="0%" stopColor="#24262b" />
                <stop offset="100%" stopColor="#141518" />
              </radialGradient>
            </defs>

            {/* Unified dark matte outer housing silhouette */}
            <circle cx={rpmCx} cy={rpmCy} r="69" fill="url(#housingDark)" />
            <circle cx={spdCx} cy={spdCy} r="99" fill="url(#housingDark)" />
            <rect x="78" y="135" width="136" height="56" rx="8" fill="url(#housingDark)" />

            {/* Left Pod: Brushed metallic bezel + charcoal face */}
            <circle cx={rpmCx} cy={rpmCy} r="61" fill="url(#dialCharcoal)" stroke="url(#bezelMetallic)" strokeWidth="4.5" />
            <circle cx={rpmCx} cy={rpmCy} r="56.5" fill="none" stroke="rgba(0,0,0,0.65)" strokeWidth="1.2" />

            {/* Left Pod Redline Arc (6.0 -> 7.5k RPM) */}
            <path
              d={arcPath(rpmCx, rpmCy, 51.5, RPM_START_DEG + (6.0 / 7.5) * RPM_SWEEP_DEG, RPM_START_DEG + RPM_SWEEP_DEG)}
              fill="none"
              stroke="#dc2626"
              strokeWidth="5.5"
            />

            {/* Left Pod Ticks & Numerals (0..7) */}
            {Array.from({ length: 31 }, (_, i) => {
              const val = i * 0.25;
              if (val > 7.5) return null;
              const isMajor = i % 4 === 0;
              const deg = RPM_START_DEG + (val / 7.5) * RPM_SWEEP_DEG;
              const [x1, y1] = polarPt(rpmCx, rpmCy, isMajor ? 45.5 : 49, deg);
              const [x2, y2] = polarPt(rpmCx, rpmCy, 54, deg);
              const [tx, ty] = polarPt(rpmCx, rpmCy, 37.5, deg);
              const isRed = val >= 6.0;
              return (
                <g key={i}>
                  <line
                    x1={x1.toFixed(1)}
                    y1={y1.toFixed(1)}
                    x2={x2.toFixed(1)}
                    y2={y2.toFixed(1)}
                    stroke={isRed ? '#ef4444' : isMajor ? '#f1f5f9' : 'rgba(226,232,240,0.45)'}
                    strokeWidth={isMajor ? '1.8' : '0.9'}
                  />
                  {isMajor && val <= 7 && (
                    <text
                      x={tx.toFixed(1)}
                      y={(ty + 3.2).toFixed(1)}
                      textAnchor="middle"
                      fill={val >= 7 ? '#ef4444' : '#f1f5f9'}
                      fontSize="9.5"
                      fontWeight="700"
                      fontFamily="Inter, sans-serif"
                    >
                      {val}
                    </text>
                  )}
                </g>
              );
            })}
            <text x={rpmCx} y={rpmCy - 18} textAnchor="middle" fill="rgba(226,232,240,0.72)" fontSize="6.5" fontWeight="600" letterSpacing="0.04em">
              RPM x 1000
            </text>

            {/* Left Pod Orange Needle */}
            <g
              ref={rpmNeedleRef}
              className="cluster-needle-rpm"
              style={{ transformOrigin: `${rpmCx}px ${rpmCy}px`, transform: `rotate(${RPM_START_DEG}deg)` }}
            >
              <polygon
                points={`${rpmCx - 1.8},${rpmCy + 10} ${rpmCx + 1.8},${rpmCy + 10} ${rpmCx + 0.9},${rpmCy - 49} ${rpmCx - 0.9},${rpmCy - 49}`}
                fill="#f59e0b"
              />
              <circle cx={rpmCx} cy={rpmCy} r="5.5" fill="#181a1f" stroke="#52525b" strokeWidth="1.2" />
            </g>

            {/* Right Pod: Larger Speedometer overlapping cleanly */}
            <circle cx={spdCx} cy={spdCy} r="91" fill="url(#dialCharcoal)" stroke="url(#bezelMetallic)" strokeWidth="5.5" />
            <circle cx={spdCx} cy={spdCy} r="85.5" fill="none" stroke="rgba(0,0,0,0.7)" strokeWidth="1.4" />

            {/* Right Pod Ticks: Major white every 20, fine red minor ticks in between (0..300) */}
            {Array.from({ length: 76 }, (_, i) => {
              const val = i * 4;
              const isMajor = val % 20 === 0;
              const isMid = !isMajor && val % 10 === 0;
              const deg = SPD_START_DEG + (val / 300) * SPD_SWEEP_DEG;
              const [x1, y1] = polarPt(spdCx, spdCy, isMajor ? 72 : isMid ? 75.5 : 77.5, deg);
              const [x2, y2] = polarPt(spdCx, spdCy, 83, deg);
              const [tx, ty] = polarPt(spdCx, spdCy, 61, deg);
              const isEndRed = val === 300;
              return (
                <g key={i}>
                  <line
                    x1={x1.toFixed(1)}
                    y1={y1.toFixed(1)}
                    x2={x2.toFixed(1)}
                    y2={y2.toFixed(1)}
                    stroke={isMajor ? (isEndRed ? '#ef4444' : '#f8fafc') : 'rgba(220, 38, 38, 0.72)'}
                    strokeWidth={isMajor ? '2.1' : '0.95'}
                  />
                  {isMajor && (
                    <text
                      x={tx.toFixed(1)}
                      y={(ty + 3.6).toFixed(1)}
                      textAnchor="middle"
                      fill="#f1f5f9"
                      fontSize="10.2"
                      fontWeight="700"
                      fontFamily="Inter, sans-serif"
                    >
                      {val}
                    </text>
                  )}
                </g>
              );
            })}
            <text x={spdCx} y={spdCy - 38} textAnchor="middle" fill="rgba(226,232,240,0.72)" fontSize="8.5" fontWeight="600">
              {speedUnitLabel}
            </text>

            {/* Recessed Motorsport Gear Indicator Badge (N / R / D1–D7 / 1–7) */}
            <rect
              x={spdCx - 19}
              y={spdCy + 16}
              width="38"
              height="21"
              rx="4.5"
              fill="#0c0e12"
              stroke="rgba(245, 158, 11, 0.45)"
              strokeWidth="1.2"
            />
            <text
              ref={gearTextRef}
              x={spdCx}
              y={spdCy + 31}
              textAnchor="middle"
              fill="#94a3b8"
              fontSize="13.5"
              fontWeight="800"
              fontFamily="'JetBrains Mono', monospace"
              letterSpacing="0.04em"
            >
              N
            </text>

            {/* Right Pod Red Speed Needle with subtle center glow */}
            <circle cx={spdCx} cy={spdCy} r="12" fill="rgba(239, 68, 68, 0.14)" />
            <g
              ref={spdNeedleRef}
              className="cluster-needle-spd"
              style={{ transformOrigin: `${spdCx}px ${spdCy}px`, transform: `rotate(${SPD_START_DEG}deg)` }}
            >
              <polygon
                points={`${spdCx - 2.6},${spdCy + 16} ${spdCx + 2.6},${spdCy + 16} ${spdCx + 1.0},${spdCy - 78} ${spdCx - 1.0},${spdCy - 78}`}
                fill="#ef4444"
              />
              <circle cx={spdCx} cy={spdCy} r="8.5" fill="#181a1f" stroke="#3f3f46" strokeWidth="1.4" />
            </g>
          </svg>

          {/* Digital RPM Box (recessed at bottom of left pod) */}
          <div className="cluster-rpm-lcd">
            <span ref={rpmDigitsRef} className="cluster-rpm-val">850</span>
            <span className="cluster-lcd-unit">RPM</span>
          </div>

          {/* Digital Speed Box (recessed at bottom of right pod) */}
          <div className="cluster-spd-lcd">
            <span id="speed-value" ref={spdDigitsRef} className="cluster-spd-val">0.0</span>
            <span ref={spdUnitRef} className="cluster-lcd-unit">{speedUnitLabel.toUpperCase()}</span>
          </div>
        </div>

        {/* Brushed-Metal Dual Fuel & Coolant Temperature Gauge Pod */}
        <div className="aux-gauge-pod" aria-label="Fuel and Coolant Temperature Gauges">
          <svg viewBox="0 0 268 122" className="aux-gauge-svg" aria-hidden="true">
            <defs>
              <linearGradient id="auxBezel" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#52525b" />
                <stop offset="18%" stopColor="#27272a" />
                <stop offset="55%" stopColor="#18181b" />
                <stop offset="88%" stopColor="#3f3f46" />
                <stop offset="100%" stopColor="#262a30" />
              </linearGradient>
              <radialGradient id="auxHubGlow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="rgba(239, 68, 68, 0.36)" />
                <stop offset="100%" stopColor="rgba(239, 68, 68, 0)" />
              </radialGradient>
            </defs>

            {/* Outer brushed-metal rectangular bezel */}
            <rect x="2" y="2" width="264" height="118" rx="14" fill="url(#auxBezel)" stroke="#181b20" strokeWidth="2" />
            <rect x="4.5" y="4.5" width="259" height="113" rx="12" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="1" />
            {/* Recessed dark matte inner screen */}
            <rect x="13" y="12" width="242" height="98" rx="7" fill="#15171b" stroke="#0b0d10" strokeWidth="1.5" />

            {/* ================= LEFT GAUGE: FUEL (E bottom-left -> F top-right) ================= */}
            {/* Continuous RED zone: E (0%) -> 1/4 (25%) */}
            <path d={arcPath(fuelCx, auxCy, auxR, AUX_START_DEG, q1Deg)} fill="none" stroke="#ef4444" strokeWidth="6" strokeLinecap="butt" />
            {/* Continuous WHITE zone: 1/4 (25%) -> F (100%) */}
            <path d={arcPath(fuelCx, auxCy, auxR, q1Deg, endDeg)} fill="none" stroke="#f1f5f9" strokeWidth="6" strokeLinecap="butt" />
            {/* Subtle quarter tick notches */}
            {[0.25, 0.5, 0.75].map((frac) => {
              const d = AUX_START_DEG + AUX_SWEEP_DEG * frac;
              const [x1, y1] = polarPt(fuelCx, auxCy, auxR - 3.5, d);
              const [x2, y2] = polarPt(fuelCx, auxCy, auxR + 3.5, d);
              return <line key={`ft-${frac}`} x1={x1.toFixed(1)} y1={y1.toFixed(1)} x2={x2.toFixed(1)} y2={y2.toFixed(1)} stroke="#15171b" strokeWidth="1.8" />;
            })}

            {/* Markings: E at very beginning (bottom-left), F at very end (top-right) */}
            <text x={fuelCx - 30} y={auxCy + 30} textAnchor="middle" fill="#f87171" fontSize="11" fontWeight="800" fontFamily="Inter, sans-serif">
              E
            </text>
            <text x={fuelCx + 38} y={auxCy - 18} textAnchor="middle" fill="#f1f5f9" fontSize="11" fontWeight="800" fontFamily="Inter, sans-serif">
              F
            </text>

            {/* Fuel Pump Icon */}
            <g transform={`translate(${fuelCx - 7}, ${auxCy - 24})`} fill="#f1f5f9">
              <rect x="1" y="1" width="9" height="13" rx="1.4" />
              <rect x="2.8" y="2.8" width="5.4" height="4.2" rx="0.6" fill="#15171b" />
              <rect x="0" y="13.5" width="11" height="1.8" rx="0.6" />
              <path d="M 10 4.5 L 12.6 4.5 L 13.5 11.2 Q 13.7 13 12 13 L 10.5 13" fill="none" stroke="#f1f5f9" strokeWidth="1.4" strokeLinecap="round" />
            </g>

            {/* Fuel Needle */}
            <circle cx={fuelCx} cy={auxCy} r="12" fill="url(#auxHubGlow)" />
            <g
              ref={fuelNeedleRef}
              className="cluster-needle-rpm"
              style={{ transformOrigin: `${fuelCx}px ${auxCy}px`, transform: `rotate(${AUX_START_DEG + AUX_SWEEP_DEG}deg)` }}
            >
              <polygon
                points={`${fuelCx - 2.1},${auxCy + 6} ${fuelCx + 2.1},${auxCy + 6} ${fuelCx + 0.8},${auxCy - 35} ${fuelCx - 0.8},${auxCy - 35}`}
                fill="#f59e0b"
              />
              <circle cx={fuelCx} cy={auxCy} r="4.5" fill="#1a1d22" stroke="#52525b" strokeWidth="1" />
            </g>

            {/* ================= RIGHT GAUGE: TEMP (C bottom-left -> H top-right) ================= */}
            {/* Continuous WHITE zone: C (0%) -> 3/4 (1/4 below H) */}
            <path d={arcPath(tempCx, auxCy, auxR, AUX_START_DEG, q3Deg)} fill="none" stroke="#f1f5f9" strokeWidth="6" strokeLinecap="butt" />
            {/* Continuous RED zone: 1/4 below H (75%) -> H (100%) */}
            <path d={arcPath(tempCx, auxCy, auxR, q3Deg, endDeg)} fill="none" stroke="#ef4444" strokeWidth="6" strokeLinecap="butt" />
            {/* Subtle quarter tick notches */}
            {[0.25, 0.5, 0.75].map((frac) => {
              const d = AUX_START_DEG + AUX_SWEEP_DEG * frac;
              const [x1, y1] = polarPt(tempCx, auxCy, auxR - 3.5, d);
              const [x2, y2] = polarPt(tempCx, auxCy, auxR + 3.5, d);
              return <line key={`tt-${frac}`} x1={x1.toFixed(1)} y1={y1.toFixed(1)} x2={x2.toFixed(1)} y2={y2.toFixed(1)} stroke="#15171b" strokeWidth="1.8" />;
            })}

            {/* Markings: C at very beginning (bottom-left), H at very end (top-right) */}
            <text x={tempCx - 30} y={auxCy + 30} textAnchor="middle" fill="#f1f5f9" fontSize="11" fontWeight="800" fontFamily="Inter, sans-serif">
              C
            </text>
            <text x={tempCx + 38} y={auxCy - 18} textAnchor="middle" fill="#f87171" fontSize="11" fontWeight="800" fontFamily="Inter, sans-serif">
              H
            </text>

            {/* Coolant Thermometer + Waves Icon */}
            <g transform={`translate(${tempCx - 8}, ${auxCy - 25})`} stroke="#f1f5f9" fill="none" strokeLinecap="round">
              <line x1="8" y1="1.5" x2="8" y2="10.5" strokeWidth="2.1" />
              <circle cx="8" cy="11.5" r="2.2" fill="#f1f5f9" stroke="none" />
              <line x1="10.2" y1="3.2" x2="12.6" y2="3.2" strokeWidth="1.2" />
              <line x1="10.2" y1="5.8" x2="12.6" y2="5.8" strokeWidth="1.2" />
              <line x1="10.2" y1="8.4" x2="12.6" y2="8.4" strokeWidth="1.2" />
              <path d="M 1.5 14.2 Q 4.5 12.6 8 14.2 T 14.5 14.2" strokeWidth="1.4" />
            </g>

            {/* Temp Needle */}
            <circle cx={tempCx} cy={auxCy} r="12" fill="url(#auxHubGlow)" />
            <g
              ref={tempNeedleRef}
              className="cluster-needle-spd"
              style={{ transformOrigin: `${tempCx}px ${auxCy}px`, transform: `rotate(${AUX_START_DEG + AUX_SWEEP_DEG * 0.48}deg)` }}
            >
              <polygon
                points={`${tempCx - 2.1},${auxCy + 6} ${tempCx + 2.1},${auxCy + 6} ${tempCx + 0.8},${auxCy - 35} ${tempCx - 0.8},${auxCy - 35}`}
                fill="#f59e0b"
              />
              <circle cx={tempCx} cy={auxCy} r="4.5" fill="#1a1d22" stroke="#52525b" strokeWidth="1" />
            </g>
          </svg>

          {/* Digital Readout Boxes directly beneath each gauge */}
          <div className="aux-digital-row">
            <div className="aux-digital-box">
              <span ref={fuelTextRef}>FUEL: 100%</span>
            </div>
            <div className="aux-digital-box">
              <span ref={tempTextRef}>TEMP: 88C</span>
            </div>
          </div>
        </div>
      </footer>
    );
  },
);
