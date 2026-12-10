/**
 * Vehicle Fundamentals (by Prototype Everything, v1.4.1) — Browser TypeScript Port
 * Zero-GC implementation preserving all documentation chapter names, constants, and identifiers:
 *  - Curves (`Key`, `Curve`, `key`)
 *  - Math toolbox (`clamp`, `clamp01`, `lerp`, `inverseLerp`, `moveTowards`, `signPos`, `fade`)
 *  - Parked car jitter and sliding on slopes (`SlipSearch`, `HOLD_SPEED`)
 *  - Tire grip curves (`DEFAULT_LONGITUDINAL_CURVE`, `DEFAULT_LATERAL_CURVE`, `TireCurveSettings`)
 *  - Combined slip and friction circle (`MAX_COMBINED_SLIP_ANGLE`, `combineSlip`)
 *  - Tire force (`ROLLING_RESISTANCE_SPEED`)
 *  - Wheel spin and inertia (`SPIN_OVERLOAD`, `MIN_SPIN_SPEED`, `AIRBORNE_DRAG_TORQUE`, `VISUAL_STEER_SPEED`)
 *  - Ackermann steering & Steering by turn radius (`ackermannSteer`)
 *  - Counter-steer detection (`CounterSteerDetector`, `slideAngleOf`)
 *  - Steering assist (`SteerLimit`, `limitedSteerAngle`, `forwardShare`)
 */

// ---- Math toolbox ----------------------------------------------------------

export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;

export const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** a at t = 0, b at t = 1; t is clamped to 0..1. */
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * clamp01(t);

/** Where v lies between a and b, 0..1, clamped. Works with a > b too. */
export const inverseLerp = (a: number, b: number, v: number): number =>
  a !== b ? clamp01((v - a) / (b - a)) : 0;

/** Moves current towards target by at most maxDelta, never past it. */
export function moveTowards(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) return target;
  return current + Math.sign(diff) * maxDelta;
}

/** Sign that is +1 at zero, like Unity's Mathf.Sign. Math.sign returns 0 at zero. */
export const signPos = (v: number): number => (v >= 0 ? 1 : -1);

/** From the value without an assist to the one with it; exactly `withAssist` at strength 1. */
export const fade = (without: number, withAssist: number, strength: number): number =>
  strength >= 1 ? withAssist : lerp(without, withAssist, strength);

// ---- Curves ----------------------------------------------------------------

export interface Key {
  time: number;
  value: number;
  inTangent: number;
  outTangent: number;
}

/** Shorthand for a key with the same slope on both sides. */
export const key = (time: number, value: number, slope = 0): Key => ({
  time,
  value,
  inTangent: slope,
  outTangent: slope,
});

export class Curve {
  readonly keys: Key[];

  constructor(keys: Key[]) {
    this.keys = keys;
  }

  evaluate(t: number): number {
    const k = this.keys;
    if (t <= k[0].time) return k[0].value;
    const last = k.length - 1;
    if (t >= k[last].time) return k[last].value;
    let i = 0;
    while (t > k[i + 1].time) i++;
    const a = k[i];
    const b = k[i + 1];
    const dt = b.time - a.time;
    const s = (t - a.time) / dt;
    const s2 = s * s;
    const s3 = s2 * s;
    // Cubic Hermite: values at both ends, slopes scaled to the interval
    return (
      (2 * s3 - 3 * s2 + 1) * a.value +
      (s3 - 2 * s2 + s) * dt * a.outTangent +
      (-2 * s3 + 3 * s2) * b.value +
      (s3 - s2) * dt * b.inTangent
    );
  }

  /** The highest key: with flat tangents at the peak, the most the curve gives. */
  peakValue(): number {
    let best = -Infinity;
    for (let i = 0; i < this.keys.length; i++) {
      if (this.keys[i].value > best) best = this.keys[i].value;
    }
    return best;
  }

  /** Where the highest key is. */
  peakTime(): number {
    let best = this.keys[0];
    for (let i = 1; i < this.keys.length; i++) {
      if (this.keys[i].value > best.value) best = this.keys[i];
    }
    return best.time;
  }
}

// ---- Parked car jitter and sliding on slopes: SlipSearch -------------------

/** The slip at which a curve gives a grip on its rise to the peak; above the peak grip, the peak slip. */
export class SlipSearch {
  private static readonly STEPS = 10; // halvings: peak slip / 1024
  private readonly peakSlip: number;
  // Binary tree of curve evaluations at interval midpoints: children of i are 2i+1, 2i+2.
  private readonly grips = new Float32Array((1 << SlipSearch.STEPS) - 1);

  constructor(curve: Curve) {
    this.peakSlip = curve.peakTime();
    this.fill(curve, 0, 0, this.peakSlip);
  }

  slipAtGrip(grip: number): number {
    let low = 0;
    let high = this.peakSlip;
    let node = 0;
    for (let i = 0; i < SlipSearch.STEPS; i++) {
      const middle = (low + high) * 0.5;
      if (this.grips[node] < grip) {
        low = middle;
        node = 2 * node + 2;
      } else {
        high = middle;
        node = 2 * node + 1;
      }
    }
    return high;
  }

  private fill(curve: Curve, node: number, low: number, high: number): void {
    if (node >= this.grips.length) return;
    const middle = (low + high) * 0.5;
    this.grips[node] = curve.evaluate(middle);
    this.fill(curve, 2 * node + 1, low, middle);
    this.fill(curve, 2 * node + 2, middle, high);
  }
}

// ---- Tire grip curves, Combined slip, Tire force & Wheel spin constants ----

export const HOLD_SPEED = 0.4; // m/s: braked wheel below this holds with static friction
export const SPIN_OVERLOAD = 1.25; // share of peak torque above which a driven wheel breaks loose
export const MIN_SPIN_SPEED = 1.0; // m/s of slip speed below which a loose wheel grips again
export const AIRBORNE_DRAG_TORQUE = 5.0; // N·m: bearings and brake pads on a wheel in the air
export const ROLLING_RESISTANCE_SPEED = 0.1; // m/s: rolling resistance fade-in speed
export const MAX_COMBINED_SLIP_ANGLE = 1.5; // rad: keeps tan finite near 90°
export const VISUAL_STEER_SPEED = 200; // deg/s: display-only wheel steer smoothing
export const DEFAULT_WHEEL_MASS = 20; // kg: default wheel + tire mass for I = 0.5 * m * r^2

/** Default Sport tire curves from Vehicle Fundamentals (Tire grip curves chapter). */
export const DEFAULT_LONGITUDINAL_CURVE = new Curve([
  key(0, 0, 6.6667),
  key(0.15, 1.0),
  key(1, 0.7, 0.0058),
]);

export const DEFAULT_LATERAL_CURVE = new Curve([
  key(0, 0, 15.75),
  key(0.0667, 1.05),
  key(0.2, 1.0),
  key(1, 0.75),
]);

export interface TireCurveSettings {
  readonly longitudinal: Curve;
  readonly lateral: Curve;
  readonly rollingResistance: number;
  readonly longitudinalRelaxationLength: number;
  readonly lateralRelaxationLength: number;
  readonly longitudinalPeakSlip: number;
  readonly longitudinalPeakGrip: number;
  readonly lateralPeakAngleRad: number;
  readonly lateralPeakAngleDeg: number;
  readonly lateralPeakSlip: number; // tan(lateralPeakAngleRad)
  readonly lateralPeakGrip: number;
  readonly longitudinalSlipSearch: SlipSearch;
}

export function createTireCurveSettings(
  longitudinal: Curve = DEFAULT_LONGITUDINAL_CURVE,
  lateral: Curve = DEFAULT_LATERAL_CURVE,
  rollingResistance = 0.012,
  longitudinalRelaxationLength = 0.01,
  lateralRelaxationLength = 0.007,
): TireCurveSettings {
  const longitudinalPeakSlip = Math.max(longitudinal.peakTime(), 0.01);
  const longitudinalPeakGrip = Math.max(longitudinal.peakValue(), 0.01);
  const lateralPeakAngleRad = Math.max(lateral.peakTime() * (0.5 * Math.PI), 0.5 * DEG_TO_RAD);
  const lateralPeakAngleDeg = lateralPeakAngleRad * RAD_TO_DEG;
  const lateralPeakSlip = Math.tan(lateralPeakAngleRad);
  const lateralPeakGrip = Math.max(lateral.peakValue(), 0.01);
  const longitudinalSlipSearch = new SlipSearch(longitudinal);
  return {
    longitudinal,
    lateral,
    rollingResistance,
    longitudinalRelaxationLength,
    lateralRelaxationLength,
    longitudinalPeakSlip,
    longitudinalPeakGrip,
    lateralPeakAngleRad,
    lateralPeakAngleDeg,
    lateralPeakSlip,
    lateralPeakGrip,
    longitudinalSlipSearch,
  };
}

/** Shared singleton default tire model (zero per-car allocation). */
export const DEFAULT_TIRE_SETTINGS: TireCurveSettings = createTireCurveSettings();

/** Zero-GC output container for `combineSlip`. */
export interface CombinedGripOut {
  longitudinal: number;
  lateral: number;
}

/**
 * Combined slip for locked and spinning wheels (Combined slip and friction circle chapter).
 * Writes result into `out` to avoid any per-substep heap allocation.
 */
export function combineSlip(
  tire: TireCurveSettings,
  slipAngle: number,
  longitudinalSlip: number,
  longitudinalGrip: number,
  lateralGrip: number,
  out: CombinedGripOut,
): void {
  const lateralSlip = Math.tan(Math.min(slipAngle, MAX_COMBINED_SLIP_ANGLE));
  const slip = Math.sqrt(longitudinalSlip * longitudinalSlip + lateralSlip * lateralSlip);
  if (slip === 0) {
    out.longitudinal = longitudinalGrip;
    out.lateral = lateralGrip;
    return;
  }

  const longitudinal = longitudinalSlip / tire.longitudinalPeakSlip;
  const lateral = lateralSlip / tire.lateralPeakSlip;
  const combined = Math.sqrt(longitudinal * longitudinal + lateral * lateral);
  const combinedSlipAngle = Math.atan(combined * tire.lateralPeakSlip);

  out.longitudinal = tire.longitudinal.evaluate(combined * tire.longitudinalPeakSlip) * (longitudinalSlip / slip);
  out.lateral = tire.lateral.evaluate(combinedSlipAngle / (0.5 * Math.PI)) * (lateralSlip / slip);
}

// ---- Counter-steer detection -----------------------------------------------

export const COUNTER_STEER_FADE_ANGLE = 1; // deg of rear slide over which it fades in
export const COUNTER_STEER_MEMORY = 1.5; // s it lasts after the rear stops sliding
export const SPINNING_ANGLE = 75; // deg between heading and travel where it fades out
export const BACKWARDS_ANGLE = 90; // deg: gone here (car going backwards)

/** deg, 0..90, between the vehicle's axis and a local velocity, forwards or backwards. */
export function slideAngleOf(vxRight: number, vzForward: number): number {
  return Math.atan2(Math.abs(vxRight), Math.abs(vzForward)) * RAD_TO_DEG;
}

export class CounterSteerDetector {
  private counterSteerSide = 1;
  private rearCounterSteered = 0;

  reset(): void {
    this.counterSteerSide = 1;
    this.rearCounterSteered = 0;
  }

  /**
   * steer: -1..1 (positive turning right, VF convention).
   * rearCounterSlide: deg, the rear axle's slide angle towards the side steered to; 0 otherwise.
   * vxRight, vzForward: local velocity (VF convention: +X right, +Z forward).
   */
  counterSteerShare(
    steer: number,
    rearCounterSlide: number,
    vxRight: number,
    vzForward: number,
    dt: number,
  ): number {
    const rearShare = inverseLerp(0, COUNTER_STEER_FADE_ANGLE, rearCounterSlide);
    if (rearShare > 0) this.counterSteerSide = signPos(steer);

    this.rearCounterSteered = Math.max(
      rearShare,
      moveTowards(this.rearCounterSteered, 0, dt / COUNTER_STEER_MEMORY),
    );
    const heading = Math.atan2(Math.abs(vxRight), vzForward) * RAD_TO_DEG;
    const share = steer * this.counterSteerSide > 0 ? this.rearCounterSteered : 0;
    return share * inverseLerp(BACKWARDS_ANGLE, SPINNING_ANGLE, heading);
  }
}

// ---- Steering assist: SteerLimit & limitedSteerAngle -----------------------

export const BASE_REACH = 0.7; // what a quick correction asks for
export const MAX_REACH = 1.2;
export const REACH_GROWTH = 1.5; // per second, while steer is held beyond the limit
export const REACH_DECAY = 0.5; // per second, back to base when not
export const REACH_BACK = 1.5; // per second, following a rear that starts to slide
export const REAR_GRIP = 0.5; // rear slip as a share of the peak: grip to spare up to here
export const REAR_SLIDING = 1.1; // no room left from here

export const LEAD = 2;
export const MIN_SPEED_SQUARED = 1; // m²/s²
export const MIN_LEAD_SPEED = 3; // m/s, forwards
export const ROLL_MARGIN = 0.8; // share of static rollover threshold

export const STEER_LIMIT_START_SPEED = 1; // m/s at the mount
export const STEER_LIMIT_FULL_SPEED = 3;
export const SIDEWAYS_START_ANGLE = 75; // deg
export const SIDEWAYS_ANGLE = 90;
export const COUNTER_STEER_LEAD = 0.1; // s

export const REVERSE_STEERING_HELP = 0; // share of assist kept when reversing
export const REVERSE_FADE_START = 1; // m/s of travelSpeed
export const REVERSE_FADE_END = 3;

export const forwardShare = (travelSpeed: number): number =>
  lerp(1, REVERSE_STEERING_HELP, inverseLerp(-REVERSE_FADE_START, -REVERSE_FADE_END, travelSpeed));

export class SteerLimit {
  reach = BASE_REACH;

  reset(): void {
    this.reach = BASE_REACH;
  }

  private updateReach(steer: number, gripSteer: number, rearSlip: number, dt: number): void {
    const room = lerp(MAX_REACH, BASE_REACH, inverseLerp(REAR_GRIP, REAR_SLIDING, rearSlip));
    const asksMore = Math.abs(steer) > this.reach * gripSteer;

    const target = asksMore ? room : BASE_REACH;
    const rate = target > this.reach ? REACH_GROWTH : room < this.reach ? REACH_BACK : REACH_DECAY;
    this.reach = clamp(moveTowards(this.reach, target, rate * dt), BASE_REACH, MAX_REACH);
  }

  /**
   * Vehicle-level steer limit (Steering assist chapter).
   * VF convention: steer > 0 turns right, vxRight > 0 moves right, vzForward > 0 moves forward,
   * yawRateRight > 0 turns right (rad/s).
   */
  limit(
    steer: number,
    vxRight: number,
    vzForward: number,
    yawRateRight: number,
    rearSlipAngleDeg: number,
    peakGrip: number,
    peakSlipAngleDeg: number,
    minTurnRadius: number,
    rollGrip: number,
    driftIntent: number,
    counterSteer: number,
    dt: number,
  ): number {
    const speedSquared = Math.max(vxRight * vxRight + vzForward * vzForward, MIN_SPEED_SQUARED);
    const g = 9.81;
    const gripSteer = (peakGrip * g * minTurnRadius) / speedSquared;
    this.updateReach(steer, gripSteer, rearSlipAngleDeg / Math.max(0.5, peakSlipAngleDeg), dt);

    const maxSteer = this.reach * gripSteer;
    let limited = clamp(steer, -maxSteer, maxSteer);

    if (vzForward > MIN_LEAD_SPEED) {
      const yawingSteer = (yawRateRight * minTurnRadius) / vzForward;
      const led = limited + LEAD * (limited - yawingSteer);
      limited = steer > 0 ? clamp(led, 0, steer) : clamp(led, steer, 0);
    }

    // Counter-steering and a slide the driver asks for stay free.
    limited = lerp(limited, steer, counterSteer);
    limited = lerp(limited, steer, driftIntent);

    // Tall-vehicle rollover clamp stays active even in a slide.
    const rollSteer = (rollGrip * g * minTurnRadius) / speedSquared;
    return clamp(limited, -rollSteer, rollSteer);
  }
}

/**
 * Per-wheel steering limit (Steering assist chapter).
 * Operates in VF convention (deg, positive right; mountVxRight > 0 right, mountVzForward > 0 forward).
 */
export function limitedSteerAngle(
  steerAngleDeg: number,
  maxSlipAngleDeg: number,
  mountVxRight: number,
  mountVzForward: number,
  strength: number,
  counterSteerStrength: number,
  counterSteerClosing: number,
): number {
  if (steerAngleDeg === 0) return steerAngleDeg;

  const speed = Math.hypot(mountVxRight, mountVzForward);
  const travelAngle =
    Math.atan2(mountVxRight * signPos(mountVzForward), Math.abs(mountVzForward)) * RAD_TO_DEG;

  let f = Math.max(strength, counterSteerStrength);
  f *=
    inverseLerp(STEER_LIMIT_START_SPEED, STEER_LIMIT_FULL_SPEED, speed) *
    inverseLerp(SIDEWAYS_ANGLE, SIDEWAYS_START_ANGLE, Math.abs(travelAngle));
  if (f === 0) return steerAngleDeg;

  const closing = counterSteerClosing * signPos(steerAngleDeg);
  let limited = clamp(
    steerAngleDeg,
    travelAngle - maxSlipAngleDeg - closing,
    travelAngle + maxSlipAngleDeg - closing,
  );
  limited = steerAngleDeg > 0 ? clamp(limited, 0, steerAngleDeg) : clamp(limited, steerAngleDeg, 0);
  return lerp(steerAngleDeg, limited, f);
}

// ---- Ackermann steering ----------------------------------------------------

/** Zero-GC output container for `ackermannSteer`. */
export interface AckermannOut {
  leftRad: number;
  rightRad: number;
}

/**
 * Axle.steer (Ackermann steering & Steering by turn radius chapters).
 * `steerRight`: -1..1 (positive turning right, VF convention).
 * Writes wheel angles in radians in VF convention (positive = right).
 */
export function ackermannSteer(
  steerRight: number,
  minTurnRadius: number,
  axleOffset: number,
  halfTrack: number,
  out: AckermannOut,
): void {
  if (axleOffset === 0 || Math.abs(steerRight) < 1e-5) {
    out.leftRad = 0;
    out.rightRad = 0;
    return;
  }
  const turnRadius = minTurnRadius / Math.abs(steerRight);
  const inner = Math.atan2(axleOffset, Math.max(0.55, turnRadius - halfTrack));
  const outer = Math.atan2(axleOffset, turnRadius + halfTrack);

  if (steerRight > 0) {
    // Turning right: right wheel is on the inside
    out.leftRad = outer;
    out.rightRad = inner;
  } else {
    out.leftRad = -inner;
    out.rightRad = -outer;
  }
}

// ---- Suspension: Spring and damper, Anti-roll bar, Weight transfer & wheel load ----

export const MIN_STRUT_ALIGNMENT = 0.25; // least share of ground normal along strut
export const LEVEL_GROUND_NORMAL = 0.9986; // up component of normal: level up to 3 deg
export const TILTED_GROUND_NORMAL = 0.985; // tilted from 10 deg
export const STEEP_GROUND_NORMAL = 0.5; // up component of ground normal: 60 deg

/**
 * Compression speed along the suspension strut from body velocity relative to ground
 * (Spring and damper chapter: updateSuspension).
 * Positive when compressing (moving down toward ground).
 */
export function suspensionCompressionSpeed(
  relVx: number,
  relVy: number,
  relVz: number,
  upX: number,
  upY: number,
  upZ: number,
  nx: number,
  ny: number,
  nz: number,
): number {
  let compressionSpeed = -(relVx * upX + relVy * upY + relVz * upZ);
  if (ny < LEVEL_GROUND_NORMAL) {
    const dotUpNormal = upX * nx + upY * ny + upZ * nz;
    const exact = -(relVx * nx + relVy * ny + relVz * nz) / Math.max(dotUpNormal, MIN_STRUT_ALIGNMENT);
    compressionSpeed = lerp(exact, compressionSpeed, inverseLerp(TILTED_GROUND_NORMAL, LEVEL_GROUND_NORMAL, ny));
  }
  return compressionSpeed;
}

/**
 * Upright share of the suspension force applied along the ground normal
 * (Weight transfer and wheel load chapter: uprightPart).
 */
export function uprightPart(upY: number, dotUpNormal: number, normalY: number): number {
  if (normalY < STEEP_GROUND_NORMAL) {
    return lerp(dotUpNormal, upY, Math.max(normalY, 0) / STEEP_GROUND_NORMAL);
  }
  return upY;
}

/**
 * Anti-roll bar force pair transferred from right wheel to left wheel
 * (Anti-roll bar chapter: applyAntiRoll).
 */
export function computeAntiRollForce(
  leftCompression: number,
  rightCompression: number,
  antiRollRate: number,
): number {
  return (leftCompression - rightCompression) * antiRollRate;
}
