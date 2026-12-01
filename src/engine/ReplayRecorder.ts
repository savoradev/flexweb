/**
 * ReplayRecorder.ts
 * -----------------
 * Zero-GC rolling ring-buffer replay recorder & interpolated slow-motion player
 * for SoftBodyVehicle (stores node positions + wheel states at 30 Hz).
 *
 * Memory budget:
 * - Desktop: 360 frames (12 s @ 30 Hz) ~ 1.0 MB
 * - Mobile/constrained: 240 frames (8 s @ 30 Hz) ~ 0.68 MB
 */

export interface ReplayUIState {
  active: boolean;
  playing: boolean;
  speed: number;
  progress: number;    // 0 .. 1
  currentSec: number;
  durationSec: number;
  canReplay: boolean;
}

const WHEEL_STRIDE = 8; // [s, spin, steer, detached, detX, detY, detZ, detYaw]
const CAPTURE_HZ = 30;
const CAPTURE_DT = 1 / CAPTURE_HZ;

export class ReplayRecorder {
  readonly capacity: number;
  private nodeCount = 0;
  private nodePos = new Float32Array(0);
  private wheelData = new Float32Array(0);
  private metaSpeed = new Float32Array(0);
  private metaRpm = new Float32Array(0);

  // Live state snapshot saved on enterReplay() so exitReplay() resumes seamlessly
  private livePx = new Float32Array(0);
  private livePy = new Float32Array(0);
  private livePz = new Float32Array(0);
  private liveVx = new Float32Array(0);
  private liveVy = new Float32Array(0);
  private liveVz = new Float32Array(0);
  private liveWheels = new Float32Array(4 * WHEEL_STRIDE);

  private writeHead = 0;
  private count = 0;
  private accumDt = 0;

  // Playback state
  active = false;
  playing = false;
  speed = 0.5;
  private playFrame = 0; // floating-point index in [0, count - 1]

  constructor(constrained: boolean) {
    this.capacity = constrained ? 240 : 360;
  }

  /** Re-allocates ring buffers only when vehicle nodeCount changes (never per frame). */
  ensureCapacity(nodeCount: number): void {
    if (nodeCount === this.nodeCount && this.nodePos.length > 0) return;
    this.nodeCount = nodeCount;
    this.nodePos = new Float32Array(this.capacity * nodeCount * 3);
    this.wheelData = new Float32Array(this.capacity * 4 * WHEEL_STRIDE);
    this.metaSpeed = new Float32Array(this.capacity);
    this.metaRpm = new Float32Array(this.capacity);
    this.livePx = new Float32Array(nodeCount);
    this.livePy = new Float32Array(nodeCount);
    this.livePz = new Float32Array(nodeCount);
    this.liveVx = new Float32Array(nodeCount);
    this.liveVy = new Float32Array(nodeCount);
    this.liveVz = new Float32Array(nodeCount);
    this.clear();
  }

  clear(): void {
    this.writeHead = 0;
    this.count = 0;
    this.accumDt = 0;
    this.active = false;
    this.playing = false;
    this.playFrame = 0;
  }

  /** Captures a snapshot at 30 Hz during live physics stepping (zero heap allocations). */
  record(
    dt: number,
    px: Float32Array,
    py: Float32Array,
    pz: Float32Array,
    nodeCount: number,
    writeWheels: (out: Float32Array, offset: number) => void,
    speed: number,
    rpm: number,
  ): void {
    if (this.active) return;
    this.ensureCapacity(nodeCount);
    this.accumDt += dt;
    if (this.accumDt < CAPTURE_DT) return;
    this.accumDt -= CAPTURE_DT;
    if (this.accumDt > CAPTURE_DT) this.accumDt = 0;

    const slot = this.writeHead;
    const base = slot * nodeCount * 3;
    const buf = this.nodePos;
    for (let i = 0; i < nodeCount; i++) {
      const o = base + i * 3;
      buf[o] = px[i];
      buf[o + 1] = py[i];
      buf[o + 2] = pz[i];
    }
    writeWheels(this.wheelData, slot * 4 * WHEEL_STRIDE);
    this.metaSpeed[slot] = speed;
    this.metaRpm[slot] = rpm;

    this.writeHead = (slot + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  /** Enters replay playback mode, saving live physics state for seamless resume. */
  enter(
    px: Float32Array,
    py: Float32Array,
    pz: Float32Array,
    vx: Float32Array,
    vy: Float32Array,
    vz: Float32Array,
    writeWheels: (out: Float32Array, offset: number) => void,
  ): boolean {
    if (this.count < 2) return false;
    this.livePx.set(px.subarray(0, this.nodeCount));
    this.livePy.set(py.subarray(0, this.nodeCount));
    this.livePz.set(pz.subarray(0, this.nodeCount));
    this.liveVx.set(vx.subarray(0, this.nodeCount));
    this.liveVy.set(vy.subarray(0, this.nodeCount));
    this.liveVz.set(vz.subarray(0, this.nodeCount));
    writeWheels(this.liveWheels, 0);

    this.active = true;
    this.playing = true;
    // Start 4 seconds back (or at beginning if buffer shorter) for instant crash replay!
    const backFrames = Math.min(this.count - 1, CAPTURE_HZ * 5);
    this.playFrame = Math.max(0, this.count - 1 - backFrames);
    return true;
  }

  /** Restores live physics state and exits replay mode. */
  exit(
    px: Float32Array,
    py: Float32Array,
    pz: Float32Array,
    vx: Float32Array,
    vy: Float32Array,
    vz: Float32Array,
    applyWheels: (buf: Float32Array, offset: number) => void,
  ): void {
    if (!this.active) return;
    px.set(this.livePx);
    py.set(this.livePy);
    pz.set(this.livePz);
    vx.set(this.liveVx);
    vy.set(this.liveVy);
    vz.set(this.liveVz);
    applyWheels(this.liveWheels, 0);
    this.active = false;
    this.playing = false;
  }

  seek(norm01: number): void {
    if (this.count < 2) return;
    const clamped = Math.max(0, Math.min(1, norm01));
    this.playFrame = clamped * (this.count - 1);
  }

  /** Advances replay cursor and writes interpolated node & wheel state directly into solver/vehicle (zero GC). */
  stepPlayback(
    frameDt: number,
    px: Float32Array,
    py: Float32Array,
    pz: Float32Array,
    applyWheelsLerp: (buf: Float32Array, off0: number, off1: number, t: number) => void,
  ): { speed: number; rpm: number } {
    const maxIdx = Math.max(1, this.count - 1);
    if (this.playing) {
      this.playFrame += frameDt * CAPTURE_HZ * this.speed;
      if (this.playFrame >= maxIdx) {
        this.playFrame = 0; // smooth loop
      } else if (this.playFrame < 0) {
        this.playFrame = maxIdx;
      }
    }
    const f0 = Math.floor(this.playFrame);
    const f1 = Math.min(maxIdx, f0 + 1);
    const t = this.playFrame - f0;

    const oldest = this.count < this.capacity ? 0 : this.writeHead;
    const slot0 = (oldest + f0) % this.capacity;
    const slot1 = (oldest + f1) % this.capacity;

    const n = this.nodeCount;
    const b0 = slot0 * n * 3;
    const b1 = slot1 * n * 3;
    const buf = this.nodePos;
    const omt = 1 - t;
    for (let i = 0; i < n; i++) {
      const o0 = b0 + i * 3;
      const o1 = b1 + i * 3;
      px[i] = buf[o0] * omt + buf[o1] * t;
      py[i] = buf[o0 + 1] * omt + buf[o1 + 1] * t;
      pz[i] = buf[o0 + 2] * omt + buf[o1 + 2] * t;
    }

    applyWheelsLerp(this.wheelData, slot0 * 4 * WHEEL_STRIDE, slot1 * 4 * WHEEL_STRIDE, t);
    return {
      speed: this.metaSpeed[slot0] * omt + this.metaSpeed[slot1] * t,
      rpm: this.metaRpm[slot0] * omt + this.metaRpm[slot1] * t,
    };
  }

  getUIState(): ReplayUIState {
    const maxIdx = Math.max(1, this.count - 1);
    const durationSec = maxIdx / CAPTURE_HZ;
    const currentSec = this.playFrame / CAPTURE_HZ;
    return {
      active: this.active,
      playing: this.playing,
      speed: this.speed,
      progress: this.count > 1 ? this.playFrame / maxIdx : 0,
      currentSec,
      durationSec,
      canReplay: this.count >= 15,
    };
  }
}
