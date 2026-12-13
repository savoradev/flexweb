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

export const REPLAY_WHEEL_STRIDE = 11; // [s, spin, steer, detached, detX, detY, detZ, detYaw, tyreFlat, bentCamber, axleDmg]
const PART_STRIDE = 8;  // up to 8 detachable body parts (0=attached, 1=unlatched, 2=detached)
const CAPTURE_HZ = 30;
const CAPTURE_DT = 1 / CAPTURE_HZ;

export interface ReplayPlaybackMeta {
  speed: number;
  rpm: number;
  brake: number;
}

export class ReplayRecorder {
  readonly capacity: number;
  private nodeCount = 0;
  private nodePos = new Float32Array(0);
  private wheelData = new Float32Array(0);
  private partData = new Uint8Array(0);
  private metaSpeed = new Float32Array(0);
  private metaRpm = new Float32Array(0);
  private metaBrake = new Float32Array(0);

  // Live state snapshot saved on enter() so exit() resumes seamlessly with zero swept-collision jump
  private livePx = new Float32Array(0);
  private livePy = new Float32Array(0);
  private livePz = new Float32Array(0);
  private liveQx = new Float32Array(0);
  private liveQy = new Float32Array(0);
  private liveQz = new Float32Array(0);
  private liveVx = new Float32Array(0);
  private liveVy = new Float32Array(0);
  private liveVz = new Float32Array(0);
  private liveWheels = new Float32Array(4 * REPLAY_WHEEL_STRIDE);
  private liveParts = new Uint8Array(PART_STRIDE);
  private liveBrake = 0;

  // Pre-allocated scratch return struct (strictly zero per-frame allocations during replay)
  private readonly playbackMeta: ReplayPlaybackMeta = { speed: 0, rpm: 0, brake: 0 };

  private writeHead = 0;
  private count = 0;
  private accumDt = 0;
  // Held = recording frozen after Repair/Respawn so the crash replay stays
  // available until the car actually drives off again (see EngineCore.step).
  private held = false;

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
    this.wheelData = new Float32Array(this.capacity * 4 * REPLAY_WHEEL_STRIDE);
    this.partData = new Uint8Array(this.capacity * PART_STRIDE);
    this.metaSpeed = new Float32Array(this.capacity);
    this.metaRpm = new Float32Array(this.capacity);
    this.metaBrake = new Float32Array(this.capacity);
    this.livePx = new Float32Array(nodeCount);
    this.livePy = new Float32Array(nodeCount);
    this.livePz = new Float32Array(nodeCount);
    this.liveQx = new Float32Array(nodeCount);
    this.liveQy = new Float32Array(nodeCount);
    this.liveQz = new Float32Array(nodeCount);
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
    this.held = false;
  }

  /** Freeze the ring buffer (Repair/Respawn) without discarding the crash. */
  hold(): void {
    if (this.count >= 2) this.held = true;
  }

  get isHeld(): boolean {
    return this.held;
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
    brake = 0,
    writeParts?: (out: Uint8Array, offset: number) => void,
  ): void {
    if (this.active || this.held) return;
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
      buf[o] = Number.isFinite(px[i]) ? px[i] : 0;
      buf[o + 1] = Number.isFinite(py[i]) ? py[i] : 0;
      buf[o + 2] = Number.isFinite(pz[i]) ? pz[i] : 0;
    }
    writeWheels(this.wheelData, slot * 4 * REPLAY_WHEEL_STRIDE);
    if (writeParts) writeParts(this.partData, slot * PART_STRIDE);
    this.metaSpeed[slot] = Number.isFinite(speed) ? speed : 0;
    this.metaRpm[slot] = Number.isFinite(rpm) ? rpm : 850;
    this.metaBrake[slot] = Number.isFinite(brake) ? brake : 0;

    this.writeHead = (slot + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  /** Enters replay playback mode, saving live physics state (including qx/qy/qz & part states) for seamless resume. */
  enter(
    px: Float32Array,
    py: Float32Array,
    pz: Float32Array,
    vx: Float32Array,
    vy: Float32Array,
    vz: Float32Array,
    writeWheels: (out: Float32Array, offset: number) => void,
    qx?: Float32Array,
    qy?: Float32Array,
    qz?: Float32Array,
    liveBrake = 0,
    writeParts?: (out: Uint8Array, offset: number) => void,
  ): boolean {
    if (this.count < 2) return false;
    this.livePx.set(px.subarray(0, this.nodeCount));
    this.livePy.set(py.subarray(0, this.nodeCount));
    this.livePz.set(pz.subarray(0, this.nodeCount));
    if (qx && qy && qz) {
      this.liveQx.set(qx.subarray(0, this.nodeCount));
      this.liveQy.set(qy.subarray(0, this.nodeCount));
      this.liveQz.set(qz.subarray(0, this.nodeCount));
    } else {
      this.liveQx.set(this.livePx);
      this.liveQy.set(this.livePy);
      this.liveQz.set(this.livePz);
    }
    this.liveVx.set(vx.subarray(0, this.nodeCount));
    this.liveVy.set(vy.subarray(0, this.nodeCount));
    this.liveVz.set(vz.subarray(0, this.nodeCount));
    writeWheels(this.liveWheels, 0);
    this.liveBrake = liveBrake;
    if (writeParts) writeParts(this.liveParts, 0);

    this.active = true;
    this.playing = true;
    // Start 5 seconds back (or at beginning if buffer shorter) for instant crash replay
    const backFrames = Math.min(this.count - 1, CAPTURE_HZ * 5);
    this.playFrame = Math.max(0, this.count - 1 - backFrames);
    return true;
  }

  /** Restores live physics state and exits replay mode without any velocity or collision discontinuity. */
  exit(
    px: Float32Array,
    py: Float32Array,
    pz: Float32Array,
    vx: Float32Array,
    vy: Float32Array,
    vz: Float32Array,
    applyWheels: (buf: Float32Array, offset: number) => void,
    qx?: Float32Array,
    qy?: Float32Array,
    qz?: Float32Array,
    applyParts?: (buf: Uint8Array, offset: number) => void,
  ): number {
    if (!this.active) return 0;
    px.set(this.livePx);
    py.set(this.livePy);
    pz.set(this.livePz);
    if (qx && qy && qz) {
      qx.set(this.liveQx);
      qy.set(this.liveQy);
      qz.set(this.liveQz);
    }
    vx.set(this.liveVx);
    vy.set(this.liveVy);
    vz.set(this.liveVz);
    applyWheels(this.liveWheels, 0);
    if (applyParts) applyParts(this.liveParts, 0);
    this.active = false;
    this.playing = false;
    return this.liveBrake;
  }

  seek(norm01: number): void {
    if (this.count < 2) return;
    const clamped = Number.isFinite(norm01) ? Math.max(0, Math.min(1, norm01)) : 0;
    this.playFrame = clamped * (this.count - 1);
  }

  /** Advances replay cursor and writes interpolated node & wheel state directly into solver/vehicle (zero GC). */
  stepPlayback(
    frameDt: number,
    px: Float32Array,
    py: Float32Array,
    pz: Float32Array,
    applyWheelsLerp: (buf: Float32Array, off0: number, off1: number, t: number) => void,
    applyParts?: (buf: Uint8Array, offset: number) => void,
  ): ReplayPlaybackMeta {
    const maxIdx = Math.max(1, this.count - 1);
    if (this.playing && Number.isFinite(frameDt)) {
      this.playFrame += frameDt * CAPTURE_HZ * this.speed;
      if (this.playFrame >= maxIdx) {
        this.playFrame = 0; // smooth loop
      } else if (this.playFrame < 0) {
        this.playFrame = maxIdx;
      }
    }
    const f0 = Math.max(0, Math.min(maxIdx, Math.floor(this.playFrame)));
    const f1 = Math.min(maxIdx, f0 + 1);
    const t = Math.max(0, Math.min(1, this.playFrame - f0));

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

    applyWheelsLerp(this.wheelData, slot0 * 4 * REPLAY_WHEEL_STRIDE, slot1 * 4 * REPLAY_WHEEL_STRIDE, t);
    if (applyParts) applyParts(this.partData, (t < 0.5 ? slot0 : slot1) * PART_STRIDE);

    const m = this.playbackMeta;
    m.speed = this.metaSpeed[slot0] * omt + this.metaSpeed[slot1] * t;
    m.rpm = this.metaRpm[slot0] * omt + this.metaRpm[slot1] * t;
    m.brake = this.metaBrake[slot0] * omt + this.metaBrake[slot1] * t;
    return m;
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
      // Same threshold as enter(): if a recording exists, the button must
      // be usable (previously greyed out below 15 frames with no reason).
      canReplay: this.count >= 2,
    };
  }
}
