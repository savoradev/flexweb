import { AdditiveBlending, Box3, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, CylinderGeometry, DoubleSide, Group, Material, Matrix4, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Object3D, PointLight, SpotLight, Sprite, SpriteMaterial, TorusGeometry, Vector2, Vector3 } from 'three';
import { CarProfile, createSedanProfile, createSupercarProfile } from './CarProfile';
import { MeshDeformer, ensurePlainAttributes } from './MeshDeformer';
import type { PrecomputedBindingData } from './MeshCacheDB';
import { BaselineSnapshot, createDetachedPartPool, DetachedPartSlot, resetDetachedPartPool } from './MemoryGuard';
import {
  CarMaterials, CarPart, DEFORM_GROUP_COUNT, DeformGroup, WheelGeometrySet, buildDetailedEngineAssembly, buildProceduralCar, buildProceduralSuspensionAndChassis, buildWheelVisual, createCarMaterials, createWheelGeometries,
} from './ProceduralCar';
import { LiveryRenderer, applyCylindricalLiveryUV, restoreOriginalUV } from './LiveryRenderer';
import { SharedAftermarketWheelSet, buildSharedAftermarketWheelSet } from './WheelBuilder';
import { BuiltAeroKit, VehicleSurfaceFit, buildAeroBodyKit, measureVehicleSurfaceFit } from './BodyKitBuilder';
import {
  BODY_KIT_OPTIONS,
  RemovedPartsConfig,
  SPOILER_OPTIONS,
  TIRE_COMPOUND_SPECS,
  VehicleCustomization,
  cloneCustomization,
  computeStrippedMassKg,
  createDefaultCustomization,
} from '../types/customization';
import {
  getBrakeDiscTextures, getCarbonFiberTextures, isSharedProceduralTexture,
} from './ProceduralTextures';
import {
  BEAM_BROKEN, BEAM_COLLIDE, BEAM_HOOD_LONG, BEAM_UNBREAKABLE, BOX_STRIDE, CYL_STRIDE, CollisionWorld, DEFAULT_ZONES, GroundSample,
  SoftBodySolver, SolverBuildBeam, SolverBuildColtri, SolverBuildNode, SubstepForceProvider, Zone,
  SURFACE_FX_GENERIC, SURFACE_FX_SNOW, SURFACE_FX_ICE, SURFACE_FX_DIRT,
} from './SoftBodySolver';
import { applyPaintFinish } from './PaintMaterial';
import { GlassShatterSystem } from './GlassShatterSystem';
import { FluidEmitFrame, FluidLeakSystem, SURFACE_SPRAY_COLORS } from './FluidLeakSystem';
import { REPLAY_WHEEL_STRIDE } from './ReplayRecorder';
import {
  AIRBORNE_DRAG_TORQUE,
  AckermannOut,
  COUNTER_STEER_LEAD,
  CombinedGripOut,
  CounterSteerDetector,
  DEFAULT_TIRE_SETTINGS,
  DEFAULT_WHEEL_MASS,
  DEG_TO_RAD,
  HOLD_SPEED,
  MIN_SPIN_SPEED,
  RAD_TO_DEG,
  ROLLING_RESISTANCE_SPEED,
  ROLL_MARGIN,
  SPIN_OVERLOAD,
  SteerLimit,
  VISUAL_STEER_SPEED,
  ackermannSteer,
  clamp,
  combineSlip,
  computeAntiRollForce,
  fade,
  forwardShare,
  inverseLerp,
  lerp,
  limitedSteerAngle,
  moveTowards,
  slideAngleOf,
  suspensionCompressionSpeed,
  uprightPart,
} from './VehicleFundamentals';

const GEAR_RATIOS = [3.55, 2.42, 1.78, 1.36, 1.08, 0.88, 0.72] as const;
/** Front-latch release threshold (normal impact speed in m/s on a front node, ~48 km/h). Below this the hood stays locked flat. */
const HOOD_LATCH_BREAK_IMPULSE = 13.5;

let sharedTailGlowTex: CanvasTexture | null = null;
function getSharedTaillightGlowTexture(): CanvasTexture {
  if (sharedTailGlowTex) return sharedTailGlowTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    grad.addColorStop(0.0, 'rgba(255, 195, 180, 1.0)');
    grad.addColorStop(0.24, 'rgba(255, 42, 42, 0.88)');
    grad.addColorStop(0.55, 'rgba(220, 10, 22, 0.34)');
    grad.addColorStop(1.0, 'rgba(180, 0, 12, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  sharedTailGlowTex = new CanvasTexture(c);
  return sharedTailGlowTex;
}

/**
 * SoftBodyVehicle (JBeam High-Frequency Architecture)
 * ---------------------------------------------------
 *  - Multi-zone JBeam node-and-beam lattice (~140 nodes, ~950 beams, ~140 coltris):
 *    1. Survival cell (`Zone.Cabin`) with diagonal cross-braced roll-cage.
 *    2. Rigid cross-braced engine cradle (`Zone.EngineSubframe`) that resists crushing
 *       and pushes into the cabin firewall (`tablier`) under extreme frontal impacts.
 *    3. Front & rear accordion crumple zones (`Zone.Crumple`) + longerons (`Zone.Longeron`).
 *    4. Triangulated wheel suspension knuckles (`Zone.Suspension`) supporting permanent
 *       camber/toe bending (`wheelBent`) and violent wheel detachment (`wheelDetached`).
 *  - Surface Collision Triangles (`coltris`) preventing thin poles, barrier corners,
 *    and detached parts from clipping between lattice nodes.
 *  - Cascading hinged & latched panels (Hood with V-fold + aerodynamic wind lift,
 *    Doors swinging open on B-pillar latch break or tearing off on hinge shear,
 *    Trunk, and Bumpers hanging from one corner before full detachment) + instanced
 *    3D glass shattering (`GlassShatterSystem`).
 */

export interface CustomWheelAssembly {
  spinner: Object3D;
  caliper?: Object3D;
  hubX: number;
  hubY: number;
  hubZ: number;
  radius: number;
}

export type AnimatedPartKind =
  | 'steeringWheel'
  | 'gasPedal'
  | 'brakePedal'
  | 'signalStalk'
  | 'needleTacho'
  | 'needleSpeedo'
  | 'needleTemp'
  | 'needleFuel'
  | 'strut'
  | 'controlArm'
  | 'tieRod'
  | 'frontHub'
  | 'swayBar'
  | 'driveshaft'
  | 'halfShaft'
  | 'exhaust';

export interface AnimatedMechanicalPart {
  kind: AnimatedPartKind;
  group: Object3D;
  innerGroup?: Object3D;
  wheelIndex?: number; // 0: FL, 1: FR, 2: RL, 3: RR
  sideSign?: 1 | -1;   // +1: Left (+X), -1: Right (-X)
  pivot: [number, number, number];
  axis: [number, number, number];
  span: number;
}

export interface VehicleVisualSource {
  name: string;
  profile: CarProfile;
  parts: CarPart[];
  /** Optional rigid interior cockpit meshes that move with the cabin root frame without per-vertex skinning. */
  rigidMeshes?: Mesh[];
  /** Optional 3D engine block meshes that physically push back, tilt, and deform on frontal/engine impact. */
  engineMeshes?: Mesh[];
  /** Optional car-local pivot [x, y, z] for engineMeshes (so torque rock & idle vibration pivot around engine center). */
  enginePivot?: [number, number, number];
  /** Optional animated suspension, drivetrain, steering & cockpit gauge sub-assemblies (e.g. BMW M4 F82). */
  animatedParts?: AnimatedMechanicalPart[];
  /** Optional active rear spoiler / wing meshes animated by speed and airbrake braking. */
  spoilerMeshes?: Mesh[];
  /** Car-local pivot [x, y, z] for the active rear spoiler. */
  spoilerPivot?: [number, number, number];
  /** Optional custom wheel objects centred at their hub, order FL, FR, RL, RR. */
  wheels: CustomWheelAssembly[] | null;
  /** When true (imported .glb models), never spawn 4 extra procedural wheels if the GLB's wheels are embedded in body meshes. */
  suppressProceduralWheels?: boolean;
  materials: CarMaterials;
  paintMaterials?: MeshStandardMaterial[];
  taillightMaterials?: MeshStandardMaterial[];
  reverseMaterials?: MeshStandardMaterial[];
  headlightMaterials?: MeshStandardMaterial[];
  drlMaterials?: MeshStandardMaterial[];
  dispose(): void;
}

export interface VehicleInput { throttle: number; brake: number; steer: number; handbrake: number; }

export interface VehicleHandlingConfig {
  /** Baseline front axle lateral grip multiplier (gives front tires crisp turn-in authority). */
  frontLateralGrip: number;
  /** Baseline rear axle lateral grip multiplier. */
  rearLateralGrip: number;
  /** Minimum rear lateral grip multiplier under full throttle power-oversteer / drift. */
  driftRearGripMultiplier: number;
  /** Minimum rear lateral grip multiplier when handbrake (Space) is fully engaged. */
  handbrakeRearGripMultiplier: number;
  /** Longitudinal & lateral dynamic weight transfer scale (braking loads front, throttle loads rear). */
  weightTransferFactor: number;
  /** Cornering stiffness B for front and rear lateral slip-angle curves. */
  frontCorneringStiffness: number;
  rearCorneringStiffness: number;
  /** Peak lateral force shape factor C (1.18..1.24 keeps a broad, progressive drift plateau without cliff drop-off). */
  lateralShapeC: number;
  /** Longitudinal slip-ratio stiffness B and peak factor. */
  longitudinalStiffness: number;
  longitudinalPeakFactor: number;
  /** Self-aligning counter-steer assistance gain proportional to chassis slip angle beta + yaw rate. */
  counterSteerAssist: number;
  /** Maximum counter-steer assist angle (rad). */
  maxCounterSteerRad: number;
  /** Base low-speed max steering lock (rad) and high-speed decay scale (m/s). */
  maxSteerLowSpeedRad: number;
  steerSpeedDecayMs: number;
  /** Extra steering lock unlocked smoothly during active drift counter-steering (rad). */
  driftExtraLockRad: number;
  /** Steering actuator turn-in and return-to-center response rates (rad/s). */
  steerTurnInRate: number;
  steerCenteringRate: number;
  /** Continuous yaw-rate damping gain and hard angular velocity ceiling (rad/s) to prevent spin-outs. */
  yawDamping: number;
  overRotationDamping: number;
  maxYawRate: number;
  /** Target controllable drift slip-angle envelope (rad, ~38 deg) beyond which restoring yaw damping ramps up. */
  controllableDriftAngleRad: number;
  /** Rigid chassis reference frame blend (0..1) for wheel hardpoints & contact velocity (eliminates soft-body hop). */
  rigidFrameBlend: number;
  /** Fraction of horizontal tire force transferred to the rigid cabin reference backbone vs local axle floor nodes. */
  chassisBackboneForceShare: number;
  /** Strut compression low-pass filter rate (1/s) to prevent high-frequency wheel-hop feedback loops. */
  suspensionFilterRate: number;
}

export const DEFAULT_HANDLING_CONFIG: VehicleHandlingConfig = {
  frontLateralGrip: 0.98,
  rearLateralGrip: 1.03,
  driftRearGripMultiplier: 0.32,
  handbrakeRearGripMultiplier: 0.22,
  weightTransferFactor: 0.55,
  frontCorneringStiffness: 8.2,
  rearCorneringStiffness: 8.6,
  lateralShapeC: 1.72,
  longitudinalStiffness: 11.0,
  longitudinalPeakFactor: 1.00,
  counterSteerAssist: 0,
  maxCounterSteerRad: 0,
  maxSteerLowSpeedRad: 0.628,
  steerSpeedDecayMs: 28.0,
  driftExtraLockRad: 0,
  steerTurnInRate: 3.4,
  steerCenteringRate: 5.2,
  yawDamping: 0.28,
  overRotationDamping: 0.12,
  maxYawRate: 8.0,
  controllableDriftAngleRad: 0.82,
  rigidFrameBlend: 0.86,
  chassisBackboneForceShare: 0.62,
  suspensionFilterRate: 42.0,
};

export interface PartState {
  name: string;
  label: string;
  group: DeformGroup;
  beams: number[];
  hingeBeams: number[];
  latchBeams: number[];
  leftBeams?: number[];
  rightBeams?: number[];
  state: 'attached' | 'unlatched' | 'detached';
  /** Plastic strain on latch beams that pops the latch (stage 1). */
  latchBreakStrain: number;
  /** Plastic strain on hinge/mount beams that tears the part off (stage 2). */
  breakThreshold: number;
}

export type TransmissionMode = 'auto' | 'semi' | 'manual';

export interface VehicleMechanicalState {
  engineHealth: number;
  engineStalled: boolean;
  engineBroken: boolean;
  engineTemp: number;
  overheating: boolean;
  radiatorDamaged: boolean;
  fuelLevel: number;
  coolantLevel: number;
  frontAxleDamage: number;
  rearAxleDamage: number;
  axleDamage: [number, number, number, number];
  flatTires: [boolean, boolean, boolean, boolean];
  headlightBrokenL: boolean;
  headlightBrokenR: boolean;
  steeringDamage: number;
  steeringLocked: boolean;
  steeringBiasDeg: number;
  oilLeak: boolean;
  coolantLeak: boolean;
  fuelLeak: boolean;
  coolantSeverity: number;
  oilSeverity: number;
  fuelSeverity: number;
}

export interface VehicleTelemetry {
  speedKmh: number;
  gear: string;
  transmissionMode: TransmissionMode;
  rpm: number;
  throttle: number;
  brake: number;
  steer: number;
  absActive: boolean;
  headlightsOn: boolean;
  maxTireSlip: number;
  shiftCount: number;
  gForce: number;
  peakGForce: number;
  impactKmh: number;
  peakImpactKmh: number;
  absorbedKJ: number;
  brokenBeams: number;
  suspCompression: [number, number, number, number];
  damage: { front: number; cabin: number; rear: number; hood: number; bumpers: number; fenders: number; engine: number };
  mech: VehicleMechanicalState;
  midRearEngine: boolean;
  parts: { label: string; state: string }[];
  /** Latest detachable-part event for the HUD toast ('' = none yet). */
  partEvent: string;
  /** Monotonic counter bumped on every part event; HUD watches for changes. */
  partEventSeq: number;
  /** Ring of the last 4 part-event messages, indexed by (seq - 1) % 4. */
  partEventRing: string[];
  nodes: number;
  beams: number;
  skinnedVerts: number;
  simBytes: number;
}

interface WheelState {
  left: boolean; front: boolean; driven: boolean;
  nodes: number[]; weights: number[];
  hubNode: number;
  suspBeams: number[]; // [lowerF, lowerR, upperF, upperR, tieF, tieR]
  hardLocal: [number, number, number];
  anchorRest: [number, number, number];
  radius: number;
  s: number; sPrev: number; contact: boolean; load: number;
  spin: number; omega: number; steer: number; slip: number;
  slipRatio: number; combinedSlip: number; camberDyn: number;
  contactX: number; contactY: number; contactZ: number; surfaceMu: number; surfaceFx: number;
  prevSkidX: number; prevSkidZ: number; hasPrevSkid: boolean;
  bentCamber: number; bentToe: number; detached: boolean;
  tyreFlat: number; tyreLeaking: number;
  detX: number; detY: number; detZ: number;
  detVx: number; detVy: number; detVz: number;
  detYaw: number;
  detSleeping: boolean; detSleepTimer: number; bentNotified: boolean;
  knuckle: Object3D; spinner: Object3D;
  // Vehicle Fundamentals tire & wheel-spin state
  longitudinalGrip: number;
  lateralGrip: number;
  isRolling: boolean;
  isSpinning: boolean;
  hasOwnSpin: boolean;
  isAntiLocked: boolean;
  shownAngularVelocity: number;
  slipAngleDeg: number;
  visualSteerAngle: number;
}

const NODE_BODY = 0;
const NODE_SUSPENSION = 250;
const NODE_ENGINE = 251;

export class SoftBodyVehicle implements SubstepForceProvider {
  readonly solver: SoftBodySolver;
  readonly profile: CarProfile;
  readonly root = new Group();
  readonly glass = new GlassShatterSystem();
  readonly fluids = new FluidLeakSystem();
  readonly deformer: MeshDeformer;
  readonly parts: PartState[] = [];
  readonly input: VehicleInput = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
  readonly telemetry: VehicleTelemetry;
  totalMass: number;
  readonly name: string;

  /** Rest positions in car-local space (3 per node, contiguous Float32Array). */
  readonly restLocal: Float32Array;

  autopilotSpeed = 0; // m/s, crash-test cruise control (0 = off)
  autopilotYaw = 0;
  autopilotOriginX = 0;
  autopilotOriginZ = 0;
  /** Dynamic road wetness (0 = dry, 1 = heavy rain) reducing peak tire friction from ~1.06 down to ~0.72. */
  wetness = 0;

  // Tuned independent multi-link spring-damper suspension & RWD drivetrain parameters
  springK = 48000;
  rearSpringK = 44500;
  damperBump = 5200;
  damperRebound = 8200;
  rearDamperBump = 4600;
  rearDamperRebound = 7900;
  restLen = 0.29;
  rearRestLen = 0.29;
  suspTop = 0.20;
  sMin = 0.048;
  sMax = 0.38;
  antiRoll = 22000;
  frontAntiRoll = 26000;
  rearAntiRoll = 18500;
  enginePower = 398000;
  maxDriveForce = 14400;
  maxBrakeForce = 11500;
  tireMu = 0.94;

  private readonly src: VehicleVisualSource;
  private readonly wheels: WheelState[] = [];
  private readonly wheelGeo: WheelGeometrySet | null;
  private readonly refNodes: number[]; // FL, FR, RL, RR cabin floor nodes
  private readonly refRestCentroid = [0, 0, 0];
  private readonly frame = new Float64Array(12); // O(3), X(3), Y(3), Z(3) world
  private readonly renderWorld: Float32Array;
  private readonly renderLocal: Float32Array;
  private readonly baseline = new BaselineSnapshot();
  private readonly ground: GroundSample = { h: 0, nx: 0, ny: 1, nz: 0, mu: 1 };
  private readonly rootMatrix = new Matrix4();
  private readonly hoodColumns: number[][] = [];
  private readonly hoodColumnRest: number[] = [];
  private readonly doorLNodes: { low: number[]; high: number[] };
  private readonly doorRNodes: { low: number[]; high: number[] };
  private readonly bodyNodeList: Uint16Array;
  private readonly engineNodes: Uint16Array;
  private readonly isLatchBeam: Uint8Array;
  private readonly glassShattered = new Uint8Array(4); // 0: windshield, 1: left, 2: right, 3: rear
  private readonly engineMount = new Group();
  private readonly axleDmg = new Float32Array(4);
  private engineDmg = 0;
  private engineStalled = false;
  private frontAxleDmg = 0;
  private rearAxleDmg = 0;
  private steeringDmg = 0;
  private steeringBias = 0;
  private steeringLocked = false;
  private steeringLockAngle = 0;
  private oilLeak = false;
  private coolantLeak = false;
  private fuelLeak = false;
  private coolantSeverity = 0;
  private oilSeverity = 0;
  private fuelSeverity = 0;
  /** Headlights toggle (auto-enabled in Night Mode or manually toggled). */
  headlightsOn = false;
  nightFactor = 0;
  private headlightBrokenL = false;
  private headlightBrokenR = false;
  private fuelLevel = 1.0;
  private coolantLevel = 1.0;
  private engineTemp = 88.0;
  private radiatorDamaged = false;
  private engineBroken = false;
  private readonly headlightL: SpotLight;
  private readonly headlightR: SpotLight;
  private readonly rearBounceLight: PointLight;
  private readonly tailHaloL: Sprite;
  private readonly tailHaloR: Sprite;
  private readonly tailHaloMat: SpriteMaterial;
  private readonly radiatorNode: number;
  private readonly oilPanNodeA: number;
  private readonly oilPanNodeB: number;
  private readonly fuelTankNode: number;
  private readonly fluidEmit: FluidEmitFrame = {
    radX: 0, radY: 0, radZ: 0,
    oilX: 0, oilY: 0, oilZ: 0,
    fuelX: 0, fuelY: 0, fuelZ: 0,
    carVx: 0, carVy: 0, carVz: 0,
    coolantSeverity: 0,
    oilSeverity: 0,
    fuelSeverity: 0,
    engineDamage: 0,
  };
  private misfirePhase = 0;
  private impactFxCooldown = 0;
  private scrapeFxCooldown = 0;
  /** Non-negative during Replay playback so brake lights flare accurately on recorded braking frames. */
  replayBrakeOverride = -1;
  private steerAngle = 0;
  private readonly vfSteerLimit = new SteerLimit();
  private readonly vfCounterSteer = new CounterSteerDetector();
  private readonly vfCombinedOut: CombinedGripOut = { longitudinal: 0, lateral: 0 };
  private readonly vfAckermannOut: AckermannOut = { leftRad: 0, rightRad: 0 };
  private vfSlideAngleDeg = 0;
  private vfDriftIntent = 0;
  private gear: 1 | -1 = 1;
  private autoGear = 1;
  private engineRpm = 850;
  private readonly baseRedlineRpm: number;
  private readonly drivetrainRpmScale: number;
  private revLimiterPhase = 0;
  private speed = 0;
  private prevSpeed = 0;
  private gFiltered = 0;
  private peakG = 0;
  private maxBroken = 0;
  private lateralSledActive = false;
  private frontImpacted = false;
  private rearImpacted = false;
  private leftImpacted = false;
  private rightImpacted = false;
  private readonly doorAngle = new Float32Array(2);
  private readonly doorAngVel = new Float32Array(2);
  private readonly doorHyperExt = new Float32Array(2);
  private readonly doorDent = new Float32Array(16);
  private readonly detachedPool: DetachedPartSlot[] = createDetachedPartPool();
  private readonly debrisQueryIds = new Int32Array(16);
  /** Hood / trunk / bumper node ids for the stamped sheet-metal settle pass (built once, lazily). */
  private panelNodes: Int32Array | null = null;
  /** Per panel node role: 0 = hood interior, 1 = hood cowl hinge row, 2 = hood front latch edge, 3 = trunk, 4 = trunk hinge row, 5 = bumper. */
  private panelRole: Uint8Array | null = null;
  /** Previous-frame car-local position of each panel node (relative-velocity damping in the body frame). */
  private panelPrevLocal: Float32Array | null = null;
  private panelPrevValid = false;
  /** Peak visual vertex displacement per DeformGroup, refreshed at telemetry rate for the damage diagram. */
  private readonly groupVisualDisp = new Float32Array(DEFORM_GROUP_COUNT);
  private groupVisualDispAt = 0;
  private hoodHingeZ = 0;
  private trunkHingeZ = 0;
  /** True when a hood / front-bumper / front-body node is in obstacle contact on this frame. */
  private frontContactNow = false;
  /** Cached upper cabin / roof / pillar node indices for zero-GC rollover crush & asphalt sliding. */
  private roofNodes: Int32Array | null = null;
  private spoilerGroup: Group | null = null;
  private spoilerPivot: [number, number, number] = [0, 0, 0];
  private spoilerDeploy = 0;
  private spoilerPitch = 0;
  private spoilerHoldTimer = 0;
  private absActive = false;
  private absPhase = 0;
  private shiftTimer = 0;
  private shiftKickTimer = 0;
  private shiftCount = 0;

  // Live settings controls (wired from Settings -> General)
  steeringSensitivity = 1.0;
  absEnabled = true;
  tcsEnabled = true;
  escEnabled = true;
  tcsActive = false;
  escActive = false;
  transmissionMode: TransmissionMode = 'auto';
  /** Current gear in semi/manual mode: -1 = R, 0 = N, 1..7 = forward gears. */
  manualGear = 1;

  /** Centralized, tunable handling & drift physics parameters. */
  readonly handling: VehicleHandlingConfig = { ...DEFAULT_HANDLING_CONFIG };

  // Zero-GC dynamic weight transfer, yaw-rate & per-wheel substep scratch buffers
  readonly chassisVel = new Float32Array(3);
  private readonly bodyCgX: number;
  private readonly bodyCgZ: number;
  private readonly vehicleCgZ: number;
  private bodyMassSum: number;
  private bodyYawInertia: number;
  private readonly yawInertiaComp: number;
  private prevBvx = 0;
  private prevBvy = 0;
  private prevBvz = 0;
  private longAccelFilt = 0;
  private latAccelFilt = 0;
  private yawRate = 0;
  private pitchRate = 0;
  private rollRate = 0;
  private bodyBetaFilt = 0;
  private handbrakeFilt = 0;
  private tireSmokeTimer = 0;
  private readonly animatedParts: AnimatedMechanicalPart[];
  private readonly enginePivot: [number, number, number];
  private readonly wDispY = new Float32Array(4);
  private readonly animAxis = new Vector3();
  private driveshaftSpin = 0;
  private engineVibPhase = 0;
  private engineTorqueRoll = 0;
  private readonly wFs = new Float32Array(4);
  private readonly wComp = new Float32Array(4);
  private readonly wSVelFilt = new Float32Array(4);
  private readonly wArbLoad = new Float32Array(4);
  private readonly wAvx = new Float32Array(4);
  private readonly wAvy = new Float32Array(4);
  private readonly wAvz = new Float32Array(4);
  private readonly wGnx = new Float32Array(4);
  private readonly wGny = new Float32Array(4);
  private readonly wGnz = new Float32Array(4);
  private readonly wGmu = new Float32Array(4);
  private readonly wEffR = new Float32Array(4);

  // Baseline physics & visual caches for non-destructive live Showroom customization
  readonly baseTotalMass: number;
  private readonly baseBodyMassSum: number;
  private readonly baseBodyYawInertia: number;
  private readonly baseNodeMass: Float32Array;
  private readonly baseWheelRadius = new Float32Array(4);
  private readonly baseWheelHardX = new Float32Array(4);
  private readonly baseSpringK: number;
  private readonly baseRearSpringK: number;
  private readonly baseDamperBump: number;
  private readonly baseDamperRebound: number;
  private readonly baseRearDamperBump: number;
  private readonly baseRearDamperRebound: number;
  private readonly baseFrontAntiRoll: number;
  private readonly baseRearAntiRoll: number;
  private readonly baseSMin: number;
  private readonly baseSMax: number;
  private readonly baseFrontWeightShare: number;
  private readonly strippedPartGroups = new Uint8Array(DEFORM_GROUP_COUNT);
  private customRideHeight = 0;
  private customFrontCamberRad = 0;
  private customRearCamberRad = 0;
  private looseSurfaceGripBonus = 0;
  private currentCustomization: VehicleCustomization = createDefaultCustomization();
  private liveryRenderer: LiveryRenderer | null = null;
  private customWheelSet: SharedAftermarketWheelSet | null = null;
  private readonly customWheelGroups: (Group | null)[] = [null, null, null, null];
  private readonly stockWheelChildren: Object3D[][] = [[], [], [], []];
  private activeCustomWheelKey = '';
  private aeroKit: BuiltAeroKit | null = null;
  private activeAeroKey = '';
  private surfaceFit: VehicleSurfaceFit | null = null;
  private customAeroDownforceCoef = 0;
  private hasCustomDiffuserAndExhaust = false;
  private showroomPoseActive = false;
  private showroomStageY = 0;
  private showroomBounceY = 0;
  private showroomBounceVel = 0;
  private showroomTurntableY = 0;

  /** Shift up one gear: Semi = R -> N -> D; Manual = R -> N -> 1..7. */
  shiftUp(): void {
    if (this.transmissionMode === 'auto') return;
    const maxG = this.transmissionMode === 'semi' ? 1 : 7;
    if (this.manualGear < maxG) {
      this.manualGear++;
      this.shiftCount++;
      this.shiftTimer = 0.08;
      if (this.manualGear > 0) {
        this.gear = 1;
        if (this.transmissionMode === 'manual') this.autoGear = this.manualGear;
        else this.autoGear = 1;
      } else if (this.manualGear === -1) {
        this.gear = -1;
      }
    }
  }

  /** Shift down one gear: Semi = D -> N -> R; Manual = 7..1 -> N -> R. */
  shiftDown(): void {
    if (this.transmissionMode === 'auto') return;
    if (this.transmissionMode === 'semi' && this.manualGear > 1) this.manualGear = 1;
    if (this.manualGear > -1) {
      // Prevent shifting directly into Reverse while rolling forward > 12 km/h
      if (this.manualGear === 0 && this.speed > 3.5) return;
      this.manualGear--;
      this.shiftCount++;
      this.shiftTimer = 0.09;
      if (this.manualGear > 0) {
        this.gear = 1;
        if (this.transmissionMode === 'manual') {
          this.autoGear = this.manualGear;
          this.engineRpm = Math.min(7200, this.engineRpm + 950);
        }
      } else if (this.manualGear === -1) {
        this.gear = -1;
      }
    }
  }

  constructor(src: VehicleVisualSource, world: CollisionWorld, precomputedBindings?: PrecomputedBindingData[] | 'defer') {
    this.src = src;
    this.name = src.name;
    this.profile = src.profile;
    const P = this.profile;
    // Rear/mid-engine layout (engine block, mass bias, weight share, damage
    // zones): the Chiron's W16 sits behind the cabin, like the P1's V8.
    const isMidRear = /solarix|x1|mclaren|p1|ferrari|bugatti|chiron|mid.?engine/i.test(src.name);
    const isMuscleCar = /vanguard|dominator|dodge|challenger|demon|hemi|hellcat/i.test(src.name);
    // Redline/gearing stay with the high-revving mid-engine cars only: the
    // Chiron W16 is not an 8500 rpm engine, so it keeps the standard values.
    const isHighRevMidRear = /solarix|x1|mclaren|p1|ferrari|mid.?engine/i.test(src.name);
    this.baseRedlineRpm = isHighRevMidRear ? 8500 : isMuscleCar ? 6600 : 7200;
    // Shorter effective gearing (Hugo: revs climbed too slowly): the needle
    // sweeps ~15% faster per km/h in every gear; 7th still tops out by power.
    this.drivetrainRpmScale = isHighRevMidRear ? 4.35 : isMuscleCar ? 3.45 : 3.85;

    // ------------------------------------------------------------ lattice
    const nodes: SolverBuildNode[] = [];
    const beams: SolverBuildBeam[] = [];
    const coltris: SolverBuildColtri[] = [];
    const nodeZone: Zone[] = [];
    const addNode = (x: number, y: number, z: number, mass: number, group: number, zone: Zone, radius = 0.12, friction = 1) => {
      nodes.push({ x, y, z, mass, radius: Math.max(0.115, radius), group, friction });
      nodeZone.push(zone);
      return nodes.length - 1;
    };
    const addColtri = (a: number, b: number, c: number) => {
      if (a < 0 || b < 0 || c < 0 || a === b || b === c || a === c) return;
      coltris.push({ a, b, c });
    };
    const addColQuad = (a: number, b: number, c: number, d: number) => {
      addColtri(a, b, c);
      addColtri(a, c, d);
    };
    const beamSet = new Set<string>();
    const addBeam = (
      a: number,
      b: number,
      zone?: Zone,
      flags = 0,
      springScale = 1,
      dampScale = 1,
      plasticScale = 1,
      strengthScale = 1,
    ) => {
      if (a === b || a < 0 || b < 0) return -1;
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      if (beamSet.has(key)) return -1;
      beamSet.add(key);
      const z = zone ?? weakestZone(nodeZone[a], nodeZone[b]);
      beams.push({ a, b, zone: z, flags, springScale, dampScale, plasticScale, strengthScale });
      return beams.length - 1;
    };

    const S = 11;
    const zF = P.halfL - 0.13, zR = -P.halfL + 0.15;
    const hs = P.height / 1.38;
    const stations: number[][] = []; // lanes: 0 floorL,1 floorC,2 floorR,3 midR,4 beltR,5 roofR,6 roofL,7 beltL,8 midL
    const stationZ: number[] = [];
    const stationCoreZone: Zone[] = [];
    let firstCabin = -1, lastCabin = -1;
    for (let s = 0; s < S; s++) {
      const z = zF + (zR - zF) * (s / (S - 1));
      stationZ.push(z);
      let zone: Zone;
      if (z > P.frontAxleZ + 0.2) zone = Zone.Crumple;
      else if (z > P.cowlZ + 0.02) zone = Zone.Longeron;
      else if (z > P.deckZ + 0.02) zone = Zone.Cabin;
      else if (z > P.rearAxleZ - 0.3) zone = Zone.Longeron;
      else zone = Zone.Crumple;
      stationCoreZone.push(zone);
      if (zone === Zone.Cabin) { if (firstCabin < 0) firstCabin = s; lastCabin = s; }

      const fy = P.floorY + 0.02;
      // Pull inner cabin floor sill rails inboard (~22 cm inside the outer skin) so outer doors/flanks have a real lateral crush zone
      const fw = P.planHalfW(z) - (zone === Zone.Cabin ? 0.22 : 0.13);
      const my = 0.5 * hs;
      const mw = P.sideHalfW(z, my) - 0.03;
      const by = P.beltY(z) - 0.03;
      const bw = P.sideHalfW(z, by) - 0.045;
      const lanes = new Array<number>(9).fill(-1);
      // Balanced front/rear chassis mass distribution (~53/47 with front engine block) for neutral turn-in & tail rotation
      const massBias = isMidRear ? (z < 0 ? 1.08 : 0.92) : (z > 0 ? 1.04 : 0.96);
      // Inner structural core (floor pan, central tunnel, longerons, and cabin roll-cage) -> DeformGroup.Body
      lanes[0] = addNode(fw, fy, z, 20 * massBias, NODE_BODY, zone);
      lanes[1] = addNode(0, fy, z, 13 * massBias, NODE_BODY, zone);
      lanes[2] = addNode(-fw, fy, z, 20 * massBias, NODE_BODY, zone);
      // Outer side body panels (leftSide = SideL, rightSide = SideR) -> separated from inner roll-cage with lower plasticThreshold (Zone.Fender)
      lanes[3] = addNode(-mw, my, z, 7.5, DeformGroup.SideR, Zone.Fender, 0.085, 0.85);
      lanes[4] = addNode(-bw, by, z, 5.5, DeformGroup.SideR, Zone.Fender, 0.085, 0.85);
      lanes[7] = addNode(bw, by, z, 5.5, DeformGroup.SideL, Zone.Fender, 0.085, 0.85);
      lanes[8] = addNode(mw, my, z, 7.5, DeformGroup.SideL, Zone.Fender, 0.085, 0.85);
      const top = P.topY(z);
      if (zone === Zone.Cabin && top - P.beltY(z) > 0.16) {
        const ry = top - 0.045;
        const rw = Math.min(P.roofHalfWidth(z) * 0.86, bw - 0.05);
        lanes[5] = addNode(-rw, ry, z, 6.5, NODE_BODY, Zone.Cabin);
        lanes[6] = addNode(rw, ry, z, 6.5, NODE_BODY, Zone.Cabin);
      }
      stations.push(lanes);
    }

    // ------------------------------------------------------------ Rigid Engine Subframe / Cradle (Zone.EngineSubframe)
    // 6-node cross-braced engine block that does NOT pancake during frontal crashes and pushes into the firewall (tablier) on extreme hits.
    {
      const engZ0 = isMidRear ? P.rearAxleZ + 0.06 : P.cowlZ + 0.12;
      const engZ1 = isMidRear ? P.deckZ - 0.06 : P.frontAxleZ + 0.22;
      const engY0 = P.floorY + 0.08;
      const engMidZ = (engZ0 + engZ1) * 0.5;
      const engY1 = isMidRear
        ? P.floorY + 0.44
        : Math.max(P.floorY + 0.48, P.beltY(engMidZ) - 0.12);
      const engHW = 0.28;
      const engM = isMidRear ? 24 : 28;
      const engNodes = [
        addNode(engHW, engY0, engZ0, engM, NODE_ENGINE, Zone.EngineSubframe, 0.09, 0.9),
        addNode(-engHW, engY0, engZ0, engM, NODE_ENGINE, Zone.EngineSubframe, 0.09, 0.9),
        addNode(0, engY1, engZ0, engM - 2, NODE_ENGINE, Zone.EngineSubframe, 0.09, 0.9),
        addNode(engHW, engY0, engZ1, engM, NODE_ENGINE, Zone.EngineSubframe, 0.09, 0.9),
        addNode(-engHW, engY0, engZ1, engM, NODE_ENGINE, Zone.EngineSubframe, 0.09, 0.9),
        addNode(0, engY1, engZ1, engM - 2, NODE_ENGINE, Zone.EngineSubframe, 0.09, 0.9),
      ];
      this.radiatorNode = stations[0][1];
      this.oilPanNodeA = engNodes[0];
      this.oilPanNodeB = engNodes[4];
      this.fuelTankNode = stations[S - 2][1];
      // Cross-bracing across all 15 pairs of the engine block (heavy cast metal that visibly crushes & bends on hard crashes)
      for (let i = 0; i < engNodes.length; i++) {
        for (let j = i + 1; j < engNodes.length; j++) {
          addBeam(engNodes[i], engNodes[j], Zone.EngineSubframe, BEAM_COLLIDE | BEAM_UNBREAKABLE, 0.85, 1.0, 0.85);
        }
      }
      // Mount engine cradle to firewall (tablier) + subframe longerons
      const fwStation = isMidRear ? stations[lastCabin] : stations[firstCabin];
      for (const en of engNodes.slice(0, 3)) {
        addBeam(en, fwStation[0], Zone.EngineSubframe, BEAM_UNBREAKABLE, 0.95, 1.15, 1.1);
        addBeam(en, fwStation[1], Zone.EngineSubframe, BEAM_UNBREAKABLE, 1.05, 1.15, 1.1);
        addBeam(en, fwStation[2], Zone.EngineSubframe, BEAM_UNBREAKABLE, 0.95, 1.15, 1.1);
      }
      // Connect forward/outboard end to crumple/longeron rails so accordion crumple absorbs energy ahead of engine block
      for (let s = 0; s < S; s++) {
        const dz = Math.abs(stationZ[s] - engZ1);
        if (dz < 0.55) {
          const st = stations[s];
          addBeam(engNodes[3], st[0], Zone.Longeron, BEAM_UNBREAKABLE, 1.0, 1.1, 1.0);
          addBeam(engNodes[4], st[2], Zone.Longeron, BEAM_UNBREAKABLE, 1.0, 1.1, 1.0);
          addBeam(engNodes[5], st[1], Zone.Longeron, BEAM_UNBREAKABLE, 1.0, 1.1, 1.0);
        }
      }
    }

    // Secondary axle / differential / fuel tank mass distribution
    for (let s = 0; s < S; s++) {
      const z = stationZ[s];
      const L = stations[s];
      const otherAxleZ = isMidRear ? P.frontAxleZ : P.rearAxleZ;
      if (Math.abs(z - otherAxleZ) < 0.45) {
        nodes[L[1]].mass += 26;
        nodes[L[0]].mass += 12;
        nodes[L[2]].mass += 12;
      }
    }

    const coreRing = [0, 1, 2, 5, 6];
    const sideRing = [3, 4, 7, 8];
    for (let s = 0; s < S; s++) {
      const A = stations[s];
      const coreZone = stationCoreZone[s];
      const isCabin = coreZone === Zone.Cabin;
      const rearStation = s >= lastCabin;
      const dScale = rearStation ? 1.8 : 1.0;
      const pScale = rearStation ? 1.9 : 1.0;

      // 1. Inner Roll-Cage & Floor Core Bracing (ultra-rigid in Cabin so roof/pillars never collapse on side pole impacts)
      const coreNodes = coreRing.map((k) => A[k]).filter((v) => v >= 0);
      for (let i = 0; i < coreNodes.length; i++) {
        for (let j = i + 1; j < coreNodes.length; j++) {
          addBeam(coreNodes[i], coreNodes[j], coreZone, 0, isCabin ? 1.15 : 1.0, dScale, isCabin ? 1.25 : pScale);
        }
      }

      // 2. Outer Side Body Skins (SideL = [7,8], SideR = [3,4]) connected inward via deformable lateral crush struts
      const latSpring = isCabin ? 0.34 : rearStation ? 0.95 : 0.62;
      const latDamp = isCabin ? 1.45 : 1.25 * dScale;
      const latPlastic = isCabin ? 0.42 : rearStation ? 1.5 : 0.72;
      // vertical side skin ribs
      addBeam(A[3], A[4], Zone.Fender, BEAM_COLLIDE, 0.85, dScale, latPlastic * 1.15);
      addBeam(A[7], A[8], Zone.Fender, BEAM_COLLIDE, 0.85, dScale, latPlastic * 1.15);
      // right outer skin -> right inner sill (A[2]) & center tunnel (A[1])
      addBeam(A[3], A[2], Zone.Fender, 0, latSpring, latDamp, latPlastic);
      addBeam(A[4], A[2], Zone.Fender, 0, latSpring, latDamp, latPlastic);
      addBeam(A[3], A[1], Zone.Fender, 0, latSpring * 0.85, latDamp, latPlastic);
      addBeam(A[4], A[1], Zone.Fender, 0, latSpring * 0.75, latDamp, latPlastic);
      if (A[5] >= 0) addBeam(A[4], A[5], Zone.Fender, 0, 0.42, latDamp, 0.55);
      // left outer skin -> left inner sill (A[0]) & center tunnel (A[1])
      addBeam(A[8], A[0], Zone.Fender, 0, latSpring, latDamp, latPlastic);
      addBeam(A[7], A[0], Zone.Fender, 0, latSpring, latDamp, latPlastic);
      addBeam(A[8], A[1], Zone.Fender, 0, latSpring * 0.85, latDamp, latPlastic);
      addBeam(A[7], A[1], Zone.Fender, 0, latSpring * 0.75, latDamp, latPlastic);
      if (A[6] >= 0) addBeam(A[7], A[6], Zone.Fender, 0, 0.42, latDamp, 0.55);

      if (s + 1 < S) {
        const B = stations[s + 1];
        const nextCabin = stationCoreZone[s + 1] === Zone.Cabin;
        const segLatSpring = (isCabin || nextCabin) ? 0.32 : latSpring;
        const segLatPlastic = (isCabin || nextCabin) ? 0.42 : latPlastic;

        // Inner core longitudinal & diagonal shear bracing
        for (const k of coreRing) {
          if (A[k] >= 0 && B[k] >= 0) addBeam(A[k], B[k], undefined, BEAM_COLLIDE, 1.0, dScale, pScale);
        }
        const corePairs: [number, number][] = [[0, 1], [1, 2], [0, 2], [5, 6], [0, 6], [2, 5], [1, 5], [1, 6]];
        for (const [p, q] of corePairs) {
          if (A[p] >= 0 && B[q] >= 0) addBeam(A[p], B[q], undefined, 0, 1.0, dScale, pScale);
          if (A[q] >= 0 && B[p] >= 0) addBeam(A[q], B[p], undefined, 0, 1.0, dScale, pScale);
        }
        // Roof A-pillar / C-pillar transitions into inner floor longerons & belt shoulders
        for (const k of [5, 6]) {
          const sill = k === 5 ? 2 : 0;
          const shoulder = k === 5 ? 4 : 7;
          if (A[k] >= 0 && B[k] < 0) {
            addBeam(A[k], B[sill], Zone.Cabin, 0, 1.1, dScale, pScale);
            addBeam(A[k], B[1], Zone.Cabin, 0, 1.0, dScale, pScale);
            addBeam(A[k], B[shoulder], Zone.Fender, 0, 0.55, dScale, pScale);
          }
          if (B[k] >= 0 && A[k] < 0) {
            addBeam(B[k], A[sill], Zone.Cabin, 0, 1.1, dScale, pScale);
            addBeam(B[k], A[1], Zone.Cabin, 0, 1.0, dScale, pScale);
            addBeam(B[k], A[shoulder], Zone.Fender, 0, 0.55, dScale, pScale);
          }
        }

        // Outer side skin longitudinal & shear diagonals (with BEAM_COLLIDE so poles/bollards catch side beams)
        for (const k of sideRing) {
          addBeam(A[k], B[k], Zone.Fender, BEAM_COLLIDE, 0.65, dScale, segLatPlastic);
        }
        addBeam(A[3], B[4], Zone.Fender, BEAM_COLLIDE, 0.58, dScale, segLatPlastic);
        addBeam(A[4], B[3], Zone.Fender, BEAM_COLLIDE, 0.58, dScale, segLatPlastic);
        addBeam(A[7], B[8], Zone.Fender, BEAM_COLLIDE, 0.58, dScale, segLatPlastic);
        addBeam(A[8], B[7], Zone.Fender, BEAM_COLLIDE, 0.58, dScale, segLatPlastic);

        // Diagonal lateral crush struts from outer side skin to adjacent station inner floor sill
        addBeam(A[3], B[2], Zone.Fender, 0, segLatSpring, latDamp, segLatPlastic);
        addBeam(B[3], A[2], Zone.Fender, 0, segLatSpring, latDamp, segLatPlastic);
        addBeam(A[4], B[2], Zone.Fender, 0, segLatSpring * 0.85, latDamp, segLatPlastic);
        addBeam(B[4], A[2], Zone.Fender, 0, segLatSpring * 0.85, latDamp, segLatPlastic);

        addBeam(A[8], B[0], Zone.Fender, 0, segLatSpring, latDamp, segLatPlastic);
        addBeam(B[8], A[0], Zone.Fender, 0, segLatSpring, latDamp, segLatPlastic);
        addBeam(A[7], B[0], Zone.Fender, 0, segLatSpring * 0.85, latDamp, segLatPlastic);
        addBeam(B[7], A[0], Zone.Fender, 0, segLatSpring * 0.85, latDamp, segLatPlastic);

        // Surface Collision Triangles (`coltris`) along left/right flanks, sills, and roof
        addColQuad(A[8], A[7], B[7], B[8]); // Left flank outer skin
        addColQuad(A[0], A[8], B[8], B[0]); // Left rocker sill
        addColQuad(A[3], A[4], B[4], B[3]); // Right flank outer skin
        addColQuad(A[2], A[3], B[3], B[2]); // Right rocker sill
        if (A[5] >= 0 && A[6] >= 0 && B[5] >= 0 && B[6] >= 0) {
          addColQuad(A[5], A[6], B[6], B[5]); // Roof panel
        }
      }

      // Next-neighbour bending beams (softer in front/rear crumple zones so accordion folding progresses smoothly)
      if (s + 2 < S) {
        const C = stations[s + 2];
        const isCrumpleSpan = coreZone === Zone.Crumple || stationCoreZone[s + 2] === Zone.Crumple;
        const bendScale = isCrumpleSpan ? 0.36 : rearStation ? 0.85 : 0.58;
        for (const k of coreRing) {
          if (A[k] >= 0 && C[k] >= 0) addBeam(A[k], C[k], undefined, 0, bendScale, dScale, pScale);
        }
        for (const k of sideRing) {
          if (A[k] >= 0 && C[k] >= 0) addBeam(A[k], C[k], Zone.Fender, 0, rearStation ? 0.65 : 0.35, dScale, latPlastic);
        }
      }
    }
    // Cross-diagonal survival cell X-brace across cabin floor & roof corners
    addBeam(stations[firstCabin][0], stations[lastCabin][2], Zone.Cabin, BEAM_UNBREAKABLE, 1.25, 1.2, 1.4);
    addBeam(stations[firstCabin][2], stations[lastCabin][0], Zone.Cabin, BEAM_UNBREAKABLE, 1.25, 1.2, 1.4);
    if (stations[firstCabin][5] >= 0 && stations[lastCabin][6] >= 0) {
      addBeam(stations[firstCabin][5], stations[lastCabin][6], Zone.Cabin, BEAM_UNBREAKABLE, 1.15, 1.2, 1.4);
      addBeam(stations[firstCabin][6], stations[lastCabin][5], Zone.Cabin, BEAM_UNBREAKABLE, 1.15, 1.2, 1.4);
    }

    this.refNodes = [stations[firstCabin][0], stations[firstCabin][2], stations[lastCabin][0], stations[lastCabin][2]];

    // ------------------------------------------------------------ hood (4 x 5 grid: laterally rigid, longitudinally V-foldable)
    const hoodRows = 5, hoodCols = 4;
    const hoodGrid: number[][] = [];
    for (let r = 0; r < hoodRows; r++) {
      const z = (P.cowlZ + 0.05) + ((P.hoodFrontZ - 0.07) - (P.cowlZ + 0.05)) * (r / (hoodRows - 1));
      const belt = P.beltY(z), top = P.topY(z);
      const hw = P.sideHalfW(z, belt) - 0.06;
      const row: number[] = [];
      for (let c = 0; c < hoodCols; c++) {
        const v = -0.88 + (1.76 * c) / (hoodCols - 1);
        const crown = Math.pow(Math.max(0, 1 - v * v), 0.55);
        row.push(addNode(v * hw, belt + (top - belt) * crown - 0.012, z, 1.6, DeformGroup.Hood, Zone.Hood, 0.05, 0.8));
      }
      hoodGrid.push(row);
    }
    for (let r = 0; r < hoodRows; r++) for (let c = 0; c < hoodCols; c++) {
      const n = hoodGrid[r][c];
      if (c + 1 < hoodCols) addBeam(n, hoodGrid[r][c + 1], Zone.Hood, BEAM_COLLIDE, 2.6, 2.8, 3.2);
      if (r + 1 < hoodRows) addBeam(n, hoodGrid[r + 1][c], Zone.Hood, BEAM_COLLIDE | BEAM_HOOD_LONG, 0.92, 1.9, 0.95);
      if (r + 1 < hoodRows && c + 1 < hoodCols) {
        addBeam(n, hoodGrid[r + 1][c + 1], Zone.Hood, 0, 1.55, 2.4, 2.2);
        addBeam(hoodGrid[r][c + 1], hoodGrid[r + 1][c], Zone.Hood, 0, 1.55, 2.4, 2.2);
        addColQuad(n, hoodGrid[r][c + 1], hoodGrid[r + 1][c + 1], hoodGrid[r + 1][c]);
      }
      if (c + 2 < hoodCols) addBeam(n, hoodGrid[r][c + 2], Zone.Hood, 0, 2.2, 2.6, 3.0);
      if (r + 2 < hoodRows) addBeam(n, hoodGrid[r + 2][c], Zone.Hood, 0, 0.68, 1.9, 0.95);
    }
    for (let c = 0; c < hoodCols; c++) {
      const col: number[] = [];
      for (let r = 0; r < hoodRows; r++) col.push(hoodGrid[r][c]);
      this.hoodColumns.push(col);
      this.hoodColumnRest.push(dist(nodes[col[0]], nodes[col[hoodRows - 1]]));
    }

    // ------------------------------------------------------------ trunk lid (3 x 3, heavily cross-braced & damped)
    const trunkGrid: number[][] = [];
    for (let r = 0; r < 3; r++) {
      const z = (P.deckZ - 0.06) + ((P.trunkEndZ + 0.02) - (P.deckZ - 0.06)) * (r / 2);
      const belt = P.beltY(z), top = P.topY(z);
      const hw = P.sideHalfW(z, belt) - 0.08;
      const row: number[] = [];
      for (let c = 0; c < 3; c++) {
        const v = -0.85 + 0.85 * c;
        const crown = Math.pow(Math.max(0, 1 - v * v), 0.55);
        row.push(addNode(v * hw, belt + (top - belt) * crown - 0.015, z, 1.8, DeformGroup.Trunk, Zone.Trunk, 0.05, 0.8));
      }
      trunkGrid.push(row);
    }
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const n = trunkGrid[r][c];
      if (c + 1 < 3) addBeam(n, trunkGrid[r][c + 1], Zone.Trunk, BEAM_COLLIDE, 1.2, 1.8, 1.8);
      if (r + 1 < 3) addBeam(n, trunkGrid[r + 1][c], Zone.Trunk, BEAM_COLLIDE, 1.2, 1.8, 1.8);
      if (r + 1 < 3 && c + 1 < 3) {
        addBeam(n, trunkGrid[r + 1][c + 1], Zone.Trunk, 0, 1.15, 1.8, 1.8);
        addBeam(trunkGrid[r][c + 1], trunkGrid[r + 1][c], Zone.Trunk, 0, 1.15, 1.8, 1.8);
        addColQuad(n, trunkGrid[r][c + 1], trunkGrid[r + 1][c + 1], trunkGrid[r + 1][c]);
      }
    }
    addBeam(trunkGrid[0][0], trunkGrid[2][0], Zone.Trunk, 0, 1.0, 1.8, 1.8);
    addBeam(trunkGrid[0][1], trunkGrid[2][1], Zone.Trunk, 0, 1.0, 1.8, 1.8);
    addBeam(trunkGrid[0][2], trunkGrid[2][2], Zone.Trunk, 0, 1.0, 1.8, 1.8);
    addBeam(trunkGrid[0][0], trunkGrid[0][2], Zone.Trunk, 0, 1.0, 1.8, 1.8);
    addBeam(trunkGrid[1][0], trunkGrid[1][2], Zone.Trunk, 0, 1.0, 1.8, 1.8);
    addBeam(trunkGrid[2][0], trunkGrid[2][2], Zone.Trunk, 0, 1.0, 1.8, 1.8);
    addBeam(trunkGrid[0][0], trunkGrid[2][2], Zone.Trunk, 0, 1.0, 1.8, 1.8);
    addBeam(trunkGrid[0][2], trunkGrid[2][0], Zone.Trunk, 0, 1.0, 1.8, 1.8);

    // ------------------------------------------------------------ Front Bumper (2-tier 10-node box beam)
    const bumperFLow: number[] = [];
    const bumperFHigh: number[] = [];
    {
      const zc = P.halfL - 0.425;
      const depth = 0.425;
      const A = 0.935 * (P.width / 1.88);
      const yLow = Math.max(0.18, P.floorY + 0.02);
      const yHigh = Math.max(yLow + 0.16, Math.min(0.50 * hs, P.topY(P.halfL - 0.18) - 0.05));
      for (const phi of [-1.15, -0.55, 0, 0.55, 1.15]) {
        const sp = Math.sin(phi), cp = Math.cos(phi);
        const x = A * Math.sign(sp) * Math.sqrt(Math.abs(sp)) * 0.93;
        const zz = depth * Math.sqrt(Math.abs(cp)) * 0.93 - 0.05;
        bumperFLow.push(addNode(x, yLow, zc + zz, 2.2, DeformGroup.BumperF, Zone.Bumper, 0.165, 0.85));
        bumperFHigh.push(addNode(x, yHigh, zc + zz - 0.015, 2.2, DeformGroup.BumperF, Zone.Bumper, 0.125, 0.85));
      }
      for (let i = 0; i + 1 < 5; i++) {
        addBeam(bumperFLow[i], bumperFLow[i + 1], Zone.Bumper, BEAM_COLLIDE | BEAM_UNBREAKABLE, 1.4, 1.6, 1.15);
        addBeam(bumperFHigh[i], bumperFHigh[i + 1], Zone.Bumper, BEAM_COLLIDE | BEAM_UNBREAKABLE, 1.4, 1.6, 1.15);
        addColQuad(bumperFLow[i], bumperFLow[i + 1], bumperFHigh[i + 1], bumperFHigh[i]);
      }
      // Anti-clipping front nose coltris bridging station[0] to front bumper
      addColQuad(stations[0][2], stations[0][1], bumperFLow[2], bumperFLow[0]);
      addColQuad(stations[0][1], stations[0][0], bumperFLow[4], bumperFLow[2]);
      addColQuad(stations[0][4], stations[0][1], bumperFHigh[2], bumperFHigh[0]);
      addColQuad(stations[0][1], stations[0][7], bumperFHigh[4], bumperFHigh[2]);

      for (let i = 0; i < 5; i++) {
        addBeam(bumperFLow[i], bumperFHigh[i], Zone.Bumper, BEAM_COLLIDE | BEAM_UNBREAKABLE, 2.1, 2.0, 2.4);
      }
      for (let i = 0; i + 1 < 5; i++) {
        addBeam(bumperFLow[i], bumperFHigh[i + 1], Zone.Bumper, BEAM_COLLIDE | BEAM_UNBREAKABLE, 1.6, 1.8, 1.6);
        addBeam(bumperFHigh[i], bumperFLow[i + 1], Zone.Bumper, BEAM_COLLIDE | BEAM_UNBREAKABLE, 1.6, 1.8, 1.6);
      }
      for (let i = 0; i + 2 < 5; i++) {
        addBeam(bumperFLow[i], bumperFLow[i + 2], Zone.Bumper, BEAM_UNBREAKABLE, 1.45, 1.7, 1.4);
        addBeam(bumperFHigh[i], bumperFHigh[i + 2], Zone.Bumper, BEAM_UNBREAKABLE, 1.45, 1.7, 1.4);
        addBeam(bumperFLow[i], bumperFHigh[i + 2], Zone.Bumper, BEAM_UNBREAKABLE, 1.35, 1.7, 1.5);
        addBeam(bumperFHigh[i], bumperFLow[i + 2], Zone.Bumper, BEAM_UNBREAKABLE, 1.35, 1.7, 1.5);
      }
      addBeam(bumperFLow[0], bumperFLow[3], Zone.Bumper, BEAM_UNBREAKABLE, 1.3, 1.6, 1.4);
      addBeam(bumperFLow[1], bumperFLow[4], Zone.Bumper, BEAM_UNBREAKABLE, 1.3, 1.6, 1.4);
      addBeam(bumperFLow[0], bumperFLow[4], Zone.Bumper, BEAM_UNBREAKABLE, 1.25, 1.6, 1.4);
      addBeam(bumperFHigh[0], bumperFHigh[3], Zone.Bumper, BEAM_UNBREAKABLE, 1.3, 1.6, 1.4);
      addBeam(bumperFHigh[1], bumperFHigh[4], Zone.Bumper, BEAM_UNBREAKABLE, 1.3, 1.6, 1.4);
      addBeam(bumperFHigh[0], bumperFHigh[4], Zone.Bumper, BEAM_UNBREAKABLE, 1.25, 1.6, 1.4);
    }

    // ------------------------------------------------------------ Rear Bumper (5-node heavily damped beam)
    const bumperR: number[] = [];
    {
      const zc = -P.halfL + 0.375;
      const depth = 0.375;
      const A = 0.935 * (P.width / 1.88);
      for (const phi of [-1.15, -0.55, 0, 0.55, 1.15]) {
        const sp = Math.sin(phi), cp = Math.cos(phi);
        const x = A * Math.sign(sp) * Math.sqrt(Math.abs(sp)) * 0.93;
        const zz = depth * Math.sqrt(Math.abs(cp)) * 0.93 - 0.05;
        const y = 0.44 * hs;
        bumperR.push(addNode(x, y, zc - zz, 3.5, DeformGroup.BumperR, Zone.Bumper, 0.16, 0.8));
      }
      for (let i = 0; i + 1 < bumperR.length; i++) addBeam(bumperR[i], bumperR[i + 1], Zone.Bumper, BEAM_COLLIDE | BEAM_UNBREAKABLE, 1.6, 2.2, 2.5);
      for (let i = 0; i + 2 < bumperR.length; i++) addBeam(bumperR[i], bumperR[i + 2], Zone.Bumper, BEAM_UNBREAKABLE, 1.36, 2.2, 2.5);
      addBeam(bumperR[0], bumperR[3], Zone.Bumper, BEAM_UNBREAKABLE, 1.2, 2.2, 2.5);
      addBeam(bumperR[1], bumperR[4], Zone.Bumper, BEAM_UNBREAKABLE, 1.2, 2.2, 2.5);
      addBeam(bumperR[0], bumperR[4], Zone.Bumper, BEAM_UNBREAKABLE, 1.1, 2.2, 2.5);
      // Rear tail coltris
      const SR = stations[S - 1];
      addColQuad(SR[2], SR[1], bumperR[2], bumperR[0]);
      addColQuad(SR[1], SR[0], bumperR[4], bumperR[2]);
    }

    // ------------------------------------------------------------ Doors (4 x 2 = 8-node rigid stamped-steel door panel per side)
    const doorCols = 4;
    const buildDoor = (side: 1 | -1, grp: DeformGroup): { low: number[]; high: number[]; all: number[] } => {
      const zFront = P.cowlZ - 0.05;
      const zRear = P.rearAxleZ + 0.44;
      const yLow = P.floorY + 0.16;
      const low: number[] = [];
      const high: number[] = [];
      for (let c = 0; c < doorCols; c++) {
        const z = zFront + (zRear - zFront) * (c / (doorCols - 1));
        const yHigh = P.beltY(z) - 0.025;
        low.push(addNode(side * (P.sideHalfW(z, yLow) - 0.015), yLow, z, 2.2, grp, Zone.Longeron, 0.085, 0.85));
        high.push(addNode(side * (P.sideHalfW(z, yHigh) - 0.02), yHigh, z, 2.0, grp, Zone.Longeron, 0.085, 0.85));
      }
      for (let c = 0; c < doorCols; c++) {
        // Stiff stamped-steel door structure (firm, never floppy/rubbery)
        addBeam(low[c], high[c], Zone.Longeron, BEAM_COLLIDE | BEAM_UNBREAKABLE, 1.35, 1.9, 1.35);
        if (c + 1 < doorCols) {
          addBeam(low[c], low[c + 1], Zone.Longeron, BEAM_COLLIDE | BEAM_UNBREAKABLE, 1.25, 1.9, 1.2);
          addBeam(high[c], high[c + 1], Zone.Longeron, BEAM_COLLIDE | BEAM_UNBREAKABLE, 1.25, 1.9, 1.2);
          addBeam(low[c], high[c + 1], Zone.Longeron, BEAM_COLLIDE | BEAM_UNBREAKABLE, 1.15, 1.9, 1.2);
          addBeam(high[c], low[c + 1], Zone.Longeron, BEAM_COLLIDE | BEAM_UNBREAKABLE, 1.15, 1.9, 1.2);
          addColQuad(low[c], low[c + 1], high[c + 1], high[c]);
        }
        if (c + 2 < doorCols) {
          addBeam(low[c], low[c + 2], Zone.Longeron, BEAM_UNBREAKABLE, 1.05, 1.85, 1.15);
          addBeam(high[c], high[c + 2], Zone.Longeron, BEAM_UNBREAKABLE, 1.05, 1.85, 1.15);
        }
      }
      // Full-length door intrusion beam (keeps door frame rigid when swinging open)
      addBeam(low[0], low[doorCols - 1], Zone.Longeron, BEAM_UNBREAKABLE, 1.15, 1.9, 1.25);
      addBeam(high[0], high[doorCols - 1], Zone.Longeron, BEAM_UNBREAKABLE, 1.15, 1.9, 1.25);
      addBeam(low[0], high[doorCols - 1], Zone.Longeron, BEAM_UNBREAKABLE, 1.05, 1.9, 1.25);
      addBeam(high[0], low[doorCols - 1], Zone.Longeron, BEAM_UNBREAKABLE, 1.05, 1.9, 1.25);
      return { low, high, all: [...low, ...high] };
    };
    const doorL = buildDoor(1, DeformGroup.DoorL);
    const doorR = buildDoor(-1, DeformGroup.DoorR);
    this.doorLNodes = doorL;
    this.doorRNodes = doorR;

    // ------------------------------------------------------------ Cascading Hinged & Latched Panel Attachments
    const bodyIdx: number[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const g = nodes[i].group;
      if (g === NODE_BODY || g === DeformGroup.SideL || g === DeformGroup.SideR) bodyIdx.push(i);
    }
    const coreBodyIdx: number[] = [];
    for (let i = 0; i < nodes.length; i++) if (nodes[i].group === NODE_BODY) coreBodyIdx.push(i);

    const nearestBody = (n: number, k: number, filter?: (i: number) => boolean): number[] => {
      return bodyIdx.filter((i) => !filter || filter(i)).map((i) => [i, dist(nodes[i], nodes[n])]).sort((a, b) => a[1] - b[1]).slice(0, k).map((p) => p[0]);
    };
    const attach = (
      part: PartState,
      n: number,
      k: number,
      zone: Zone,
      role: 'hinge' | 'latch' | 'mount',
      flags = 0,
      springScale = 1,
      dampScale = 1,
      plasticScale = 1,
      filter?: (i: number) => boolean,
      strengthScale = 1,
    ): number[] => {
      const out: number[] = [];
      for (const b of nearestBody(n, k, filter)) {
        const id = addBeam(n, b, zone, flags, springScale, dampScale, plasticScale, strengthScale);
        if (id < 0) continue;
        part.beams.push(id);
        if (role === 'hinge') part.hingeBeams.push(id);
        else if (role === 'latch') part.latchBeams.push(id);
        out.push(id);
      }
      return out;
    };
    const attachDirect = (
      part: PartState,
      a: number,
      b: number,
      zone: Zone,
      flags = 0,
      springScale = 1,
      dampScale = 1,
      plasticScale = 1,
      role: 'hinge' | 'latch' | 'mount' = 'mount',
      strengthScale = 1,
    ): number => {
      const id = addBeam(a, b, zone, flags, springScale, dampScale, plasticScale, strengthScale);
      if (id >= 0) {
        part.beams.push(id);
        if (role === 'hinge') part.hingeBeams.push(id);
        else if (role === 'latch') part.latchBeams.push(id);
      }
      return id;
    };

    const isCoreBody = (i: number) => nodes[i].group === NODE_BODY;

    // 1. Hood: hinged at LEFT & RIGHT cowl corners (unbreakable hinges), front latches pop open on medium crashes
    const hood: PartState = { name: 'hood', label: 'Hood', group: DeformGroup.Hood, beams: [], hingeBeams: [], latchBeams: [], state: 'attached', latchBreakStrain: 0.10, breakThreshold: 0.34 };
    attach(hood, hoodGrid[0][0], 3, Zone.Hinge, 'hinge', BEAM_UNBREAKABLE, 1.55, 1.8, 2.2, isCoreBody, 3.0);
    attach(hood, hoodGrid[0][hoodCols - 1], 3, Zone.Hinge, 'hinge', BEAM_UNBREAKABLE, 1.55, 1.8, 2.2, isCoreBody, 3.0);
    for (let c = 0; c < hoodCols; c++) {
      attach(hood, hoodGrid[hoodRows - 1][c], 2, Zone.Latch, 'latch', 0, 1.0, 1.4, 1.0, isCoreBody, 1.15);
    }
    for (let r = 1; r < hoodRows - 1; r++) {
      attach(hood, hoodGrid[r][0], 1, Zone.Latch, 'latch', 0, 0.75, 1.4, 1.0, isCoreBody, 1.15);
      attach(hood, hoodGrid[r][hoodCols - 1], 1, Zone.Latch, 'latch', 0, 0.75, 1.4, 1.0, isCoreBody, 1.15);
    }

    // 2. Trunk: hinged at front deck (Zone.Hinge), latched at rear tail (Zone.Latch)
    const trunk: PartState = { name: 'trunk', label: 'Trunk', group: DeformGroup.Trunk, beams: [], hingeBeams: [], latchBeams: [], state: 'attached', latchBreakStrain: 0.14, breakThreshold: 0.42 };
    for (let c = 0; c < 3; c++) {
      attach(trunk, trunkGrid[0][c], 3, Zone.Hinge, 'hinge', 0, 1.5, 2.2, 2.2, isCoreBody, 3.20);
    }
    for (let r = 1; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        attach(trunk, trunkGrid[r][c], 3, Zone.Latch, 'latch', 0, 1.35, 2.2, 1.8, isCoreBody, 1.20);
      }
    }

    // 3. Front Bumper: left (i=0,1), center (i=2), and right (i=3,4) mounts — crumples with nose before tearing
    const bf: PartState = {
      name: 'bumperF', label: 'Front bumper', group: DeformGroup.BumperF,
      beams: [], hingeBeams: [], latchBeams: [], leftBeams: [], rightBeams: [], state: 'attached', latchBreakStrain: 0.22, breakThreshold: 0.32,
    };
    {
      const F0 = stations[0];
      const floorTargets = [F0[2], F0[2], F0[1], F0[0], F0[0]];
      const midTargets = [F0[3], F0[3], F0[1], F0[8], F0[8]];
      const beltTargets = [F0[4], F0[4], F0[1], F0[7], F0[7]];
      for (let i = 0; i < 5; i++) {
        const nL = bumperFLow[i], nH = bumperFHigh[i];
        const isCenter = i === 2;
        const pScale = isCenter ? 1.30 : 1.15;
        const role = isCenter ? 'mount' : 'latch';
        const b1 = attachDirect(bf, nL, floorTargets[i], Zone.Bumper, 0, 1.55, 1.85, pScale, role, 1.70);
        const b2 = attachDirect(bf, nL, midTargets[i], Zone.Bumper, 0, 1.45, 1.85, pScale, role, 1.70);
        const b3 = attachDirect(bf, nH, midTargets[i], Zone.Bumper, 0, 1.55, 1.85, pScale, role, 1.70);
        const b4 = attachDirect(bf, nH, beltTargets[i], Zone.Bumper, 0, 1.40, 1.85, pScale, role, 1.70);
        for (const bid of [b1, b2, b3, b4]) {
          if (bid < 0) continue;
          if (i < 2) bf.leftBeams!.push(bid); // i=0,1 is right-side (-X), i=3,4 is left-side (+X)
          else if (i > 2) bf.rightBeams!.push(bid);
        }
      }
    }

    // 4. Rear Bumper: isolated on head-on, crumples & hangs before full rear tear-off
    const br: PartState = {
      name: 'bumperR', label: 'Rear bumper', group: DeformGroup.BumperR,
      beams: [], hingeBeams: [], latchBeams: [], leftBeams: [], rightBeams: [], state: 'attached', latchBreakStrain: 0.22, breakThreshold: 0.32,
    };
    for (let i = 0; i < bumperR.length; i++) {
      const isCenter = i === 2;
      const ids = attach(br, bumperR[i], 3, Zone.Bumper, isCenter ? 'mount' : 'latch', 0, 1.8, 2.5, isCenter ? 1.6 : 1.35, isCoreBody, 1.70);
      if (i < 2) br.leftBeams!.push(...ids);
      else if (i > 2) br.rightBeams!.push(...ids);
    }

    // 5. Left & Right Doors: front A-pillar hinges (c = 0, unbreakable until hyper-extended) + rear B-pillar latches (c = 3, Zone.Latch)
    const wireDoorAttachments = (part: PartState, door: { low: number[]; high: number[] }, sideGrp: DeformGroup, sideSign: 1 | -1) => {
      const isSideNode = (i: number) => nodes[i].group === sideGrp;
      const isInnerCabinFloor = (i: number) => nodes[i].group === NODE_BODY && nodes[i].y < P.floorY + 0.25 && nodes[i].x * sideSign >= -0.05;
      // Front A-pillar hinge column (c = 0) — stays intact through frontal & closed-door crashes; only breaks when forced past stop
      attach(part, door.low[0], 2, Zone.Hinge, 'hinge', BEAM_UNBREAKABLE, 1.05, 1.5, 1.15, isSideNode, 2.80);
      attach(part, door.high[0], 2, Zone.Hinge, 'hinge', BEAM_UNBREAKABLE, 1.05, 1.5, 1.15, isSideNode, 2.80);
      attach(part, door.low[0], 2, Zone.Hinge, 'hinge', BEAM_UNBREAKABLE, 0.75, 1.5, 1.15, isInnerCabinFloor, 2.80);
      attach(part, door.high[0], 2, Zone.Hinge, 'hinge', BEAM_UNBREAKABLE, 0.70, 1.5, 1.15, isInnerCabinFloor, 2.80);
      // Rear B-pillar latch column (c = 3) — pops on medium side/frontal crash so door swings open
      attach(part, door.low[doorCols - 1], 2, Zone.Latch, 'latch', 0, 0.95, 1.4, 0.95, isSideNode, 1.25);
      attach(part, door.high[doorCols - 1], 2, Zone.Latch, 'latch', 0, 0.95, 1.4, 0.95, isSideNode, 1.25);
      attach(part, door.low[doorCols - 1], 2, Zone.Latch, 'latch', 0, 0.55, 1.4, 0.95, isInnerCabinFloor, 1.25);
      // Middle door columns (c = 1, 2) — breakable striker & bolster links
      for (let c = 1; c < doorCols - 1; c++) {
        attach(part, door.low[c], 2, Zone.Latch, 'latch', BEAM_COLLIDE, 0.75, 1.35, 0.90, isSideNode, 1.20);
        attach(part, door.high[c], 2, Zone.Latch, 'latch', BEAM_COLLIDE, 0.75, 1.35, 0.90, isSideNode, 1.20);
        attach(part, door.low[c], 2, Zone.Latch, 'latch', 0, 0.42, 1.5, 0.90, isInnerCabinFloor, 1.20);
      }
    };
    const dl: PartState = { name: 'doorL', label: 'Left door', group: DeformGroup.DoorL, beams: [], hingeBeams: [], latchBeams: [], state: 'attached', latchBreakStrain: 0.08, breakThreshold: 0.42 };
    wireDoorAttachments(dl, doorL, DeformGroup.SideL, 1);
    const dr: PartState = { name: 'doorR', label: 'Right door', group: DeformGroup.DoorR, beams: [], hingeBeams: [], latchBeams: [], state: 'attached', latchBreakStrain: 0.08, breakThreshold: 0.42 };
    wireDoorAttachments(dr, doorR, DeformGroup.SideR, -1);
    this.parts.push(hood, trunk, bf, br, dl, dr);

    // ------------------------------------------------------------ Triangulated Wheel Suspension Knuckles (Zone.Suspension)
    const wheelZs = [P.frontAxleZ, P.frontAxleZ, P.rearAxleZ, P.rearAxleZ];
    const lefts = [true, false, true, false];
    const buildProceduralWheels = !src.wheels && !src.suppressProceduralWheels;
    this.wheelGeo = buildProceduralWheels ? createWheelGeometries(P.wheelRadius, P.wheelWidth) : null;

    interface WheelBuildPlan {
      left: boolean;
      z: number;
      x: number;
      wRadius: number;
      wn: number[];
      ww: number[];
      hubNode: number;
      suspBeams: number[];
      customW: CustomWheelAssembly | null;
    }
    const wheelPlans: WheelBuildPlan[] = [];
    for (let w = 0; w < 4; w++) {
      const customW = src.wheels ? src.wheels[w] : null;
      const z = customW ? customW.hubZ : wheelZs[w];
      const wRadius = customW ? customW.radius : P.wheelRadius;
      const x = customW ? customW.hubX : (lefts[w] ? 1 : -1) * P.trackHalf;
      let s0 = 0;
      while (s0 < S - 2 && stationZ[s0 + 1] > z) s0++;
      const t = Math.min(1, Math.max(0, (stationZ[s0] - z) / (stationZ[s0] - stationZ[s0 + 1])));
      const floorLane = lefts[w] ? 0 : 2, midLane = lefts[w] ? 8 : 3;
      const wn = [stations[s0][floorLane], stations[s0][midLane], stations[s0 + 1][floorLane], stations[s0 + 1][midLane]];
      const ww = [(1 - t) * 0.5, (1 - t) * 0.5, t * 0.5, t * 0.5];
      // Dedicated spindle/hub JBeam node at wheel outer track (catches offset barriers, curbs & poles)
      const hubNode = addNode(x, wRadius + 0.04, z, 11.5, NODE_SUSPENSION, Zone.Suspension, 0.135, 0.85);
      const suspBeams = [
        addBeam(hubNode, stations[s0][floorLane], Zone.Suspension, BEAM_COLLIDE, 1.0, 1.1, 1.0, 1.35),     // 0: lower front wishbone
        addBeam(hubNode, stations[s0 + 1][floorLane], Zone.Suspension, BEAM_COLLIDE, 1.0, 1.1, 1.0, 1.35), // 1: lower rear wishbone
        addBeam(hubNode, stations[s0][midLane], Zone.Suspension, 0, 0.85, 1.1, 0.95, 1.30),                 // 2: upper front strut
        addBeam(hubNode, stations[s0 + 1][midLane], Zone.Suspension, 0, 0.85, 1.1, 0.95, 1.30),             // 3: upper rear strut
        addBeam(hubNode, stations[s0][1], Zone.Suspension, 0, 0.95, 1.2, 1.05, 1.40),                      // 4: front tie-rod / subframe link
        addBeam(hubNode, stations[s0 + 1][1], Zone.Suspension, 0, 0.95, 1.2, 1.05, 1.40),                  // 5: rear track-rod / subframe link
      ].filter((id) => id >= 0);
      wheelPlans.push({ left: lefts[w], z, x, wRadius, wn, ww, hubNode, suspBeams, customW });
    }

    // ------------------------------------------------------------ normalise mass
    const target = 1650;
    let sum = 0, partMass = 0;
    for (const n of nodes) {
      if (n.group === NODE_BODY || n.group === NODE_ENGINE) sum += n.mass;
      else partMass += n.mass;
    }
    const scale = (target - partMass) / Math.max(1, sum);
    for (const n of nodes) {
      if (n.group === NODE_BODY || n.group === NODE_ENGINE) n.mass *= scale;
    }
    this.totalMass = target;

    this.solver = new SoftBodySolver(nodes, beams, DEFAULT_ZONES, coltris);
    this.solver.world = world;
    this.solver.forceProvider = this;

    // Precompute zero-allocation latch lookup table (`isLatchBeam`)
    this.isLatchBeam = new Uint8Array(beams.length);
    for (const p of this.parts) {
      for (const lb of p.latchBeams) {
        if (lb >= 0 && lb < beams.length) this.isLatchBeam[lb] = 1;
      }
    }

    const n = nodes.length;
    this.restLocal = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      this.restLocal[i * 3] = nodes[i].x;
      this.restLocal[i * 3 + 1] = nodes[i].y;
      this.restLocal[i * 3 + 2] = nodes[i].z;
    }
    for (const r of this.refNodes) for (let k = 0; k < 3; k++) this.refRestCentroid[k] += this.restLocal[r * 3 + k] / 4;
    this.bodyNodeList = new Uint16Array(coreBodyIdx);
    let massXSum = 0, massZSum = 0, massSum = 0;
    for (let k = 0; k < this.bodyNodeList.length; k++) {
      const i = this.bodyNodeList[k];
      const m = this.solver.mass[i];
      massXSum += m * this.restLocal[i * 3];
      massZSum += m * this.restLocal[i * 3 + 2];
      massSum += m;
    }
    this.bodyMassSum = Math.max(100, massSum);
    this.bodyCgX = massSum > 1 ? massXSum / massSum : 0;
    this.bodyCgZ = massSum > 1 ? massZSum / massSum : 0;
    let izSum = 0;
    for (let k = 0; k < this.bodyNodeList.length; k++) {
      const i = this.bodyNodeList[k];
      const dx = this.restLocal[i * 3] - this.bodyCgX;
      const dz = this.restLocal[i * 3 + 2] - this.bodyCgZ;
      izSum += this.solver.mass[i] * (dx * dx + dz * dz);
    }
    this.bodyYawInertia = Math.max(500, izSum);
    this.baseTotalMass = this.totalMass;
    this.baseBodyMassSum = this.bodyMassSum;
    this.baseBodyYawInertia = this.bodyYawInertia;
    this.baseNodeMass = new Float32Array(this.solver.mass);
    let fullIz = 0;
    for (let i = 0; i < n; i++) {
      const dx = this.restLocal[i * 3] - this.bodyCgX;
      const dz = this.restLocal[i * 3 + 2] - this.bodyCgZ;
      fullIz += this.solver.mass[i] * (dx * dx + dz * dz);
    }
    const targetRealIz = this.totalMass * 1.45; // ~2,390 kg*m^2 (real BMW M4 F82 / sports coupe Izz)
    this.yawInertiaComp = Math.max(1.0, Math.min(1.18, fullIz / Math.max(800, targetRealIz)));
    const engIdx: number[] = [];
    for (let i = 0; i < n; i++) if (nodes[i].group === NODE_ENGINE) engIdx.push(i);
    this.engineNodes = new Uint16Array(engIdx);
    this.renderWorld = this.solver.pool.f32(n * 3);
    this.renderLocal = this.solver.pool.f32(n * 3);

    // ------------------------------------------------------------ build wheel visuals & state
    for (let w = 0; w < 4; w++) {
      const wp = wheelPlans[w];
      const anchor: [number, number, number] = [0, 0, 0];
      for (let k = 0; k < 4; k++) for (let c = 0; c < 3; c++) anchor[c] += wp.ww[k] * this.restLocal[wp.wn[k] * 3 + c];
      let knuckle: Object3D, spinner: Object3D;
      if (wp.customW) {
        knuckle = new Group();
        spinner = new Group();
        spinner.add(wp.customW.spinner);
        knuckle.add(spinner);
        if (wp.customW.caliper) knuckle.add(wp.customW.caliper);
      } else if (buildProceduralWheels && this.wheelGeo) {
        const v = buildWheelVisual(this.wheelGeo, src.materials, wp.left);
        knuckle = v.knuckle; spinner = v.spinner;
      } else {
        knuckle = new Group();
        spinner = new Group();
        knuckle.add(spinner);
      }
      this.stockWheelChildren[w] = spinner.children.slice();
      this.baseWheelRadius[w] = wp.wRadius;
      this.baseWheelHardX[w] = wp.x;
      this.root.add(knuckle);
      this.wheels.push({
        left: wp.left, front: w < 2, driven: w >= 2,
        nodes: wp.wn, weights: wp.ww,
        hubNode: wp.hubNode,
        suspBeams: wp.suspBeams,
        hardLocal: [wp.x, wp.wRadius + this.suspTop, wp.z],
        anchorRest: anchor,
        radius: wp.wRadius,
        s: this.suspTop, sPrev: this.suspTop, contact: false, load: 0,
        spin: 0, omega: 0, steer: 0, slip: 0,
        slipRatio: 0, combinedSlip: 0, camberDyn: 0,
        contactX: 0, contactY: 0, contactZ: 0, surfaceMu: 1.0, surfaceFx: 0,
        prevSkidX: 0, prevSkidZ: 0, hasPrevSkid: false,
        bentCamber: 0, bentToe: 0, detached: false,
        tyreFlat: 0, tyreLeaking: 0,
        detX: 0, detY: 0, detZ: 0, detVx: 0, detVy: 0, detVz: 0, detYaw: 0, detSleeping: false, detSleepTimer: 0, bentNotified: false,
        knuckle, spinner,
        longitudinalGrip: 0,
        lateralGrip: 0,
        isRolling: true,
        isSpinning: false,
        hasOwnSpin: false,
        isAntiLocked: false,
        shownAngularVelocity: 0,
        slipAngleDeg: 0,
        visualSteerAngle: 0,
      });
    }
    // Static load balance per axle (accounts for front-engine vs mid-rear-engine weight distribution)
    const frontWeightShare = isMidRear ? 0.44 : 0.54;
    const rearWeightShare = 1 - frontWeightShare;
    this.vehicleCgZ = P.frontAxleZ * frontWeightShare + P.rearAxleZ * rearWeightShare;
    this.rearSpringK = this.springK * (rearWeightShare / frontWeightShare) * 0.96;
    this.rearDamperBump = this.damperBump * Math.sqrt(this.rearSpringK / this.springK) * 0.92;
    this.rearDamperRebound = this.damperRebound * Math.sqrt(this.rearSpringK / this.springK) * 1.04;
    this.restLen = this.suspTop + (this.totalMass * 9.81 * frontWeightShare * 0.5) / this.springK;
    this.rearRestLen = this.suspTop + (this.totalMass * 9.81 * rearWeightShare * 0.5) / this.rearSpringK;
    this.baseSpringK = this.springK;
    this.baseRearSpringK = this.rearSpringK;
    this.baseDamperBump = this.damperBump;
    this.baseDamperRebound = this.damperRebound;
    this.baseRearDamperBump = this.rearDamperBump;
    this.baseRearDamperRebound = this.rearDamperRebound;
    this.baseFrontAntiRoll = this.frontAntiRoll;
    this.baseRearAntiRoll = this.rearAntiRoll;
    this.baseSMin = this.sMin;
    this.baseSMax = this.sMax;
    this.baseFrontWeightShare = frontWeightShare;

    // ------------------------------------------------------------ visuals & skinning
    this.root.matrixAutoUpdate = false;
    const neighbours: number[][] = Array.from({ length: n }, () => []);
    for (const b of beams) {
      if (nodes[b.a].group === nodes[b.b].group) { neighbours[b.a].push(b.b); neighbours[b.b].push(b.a); }
    }
    this.deformer = new MeshDeformer(this.restLocal, this.solver.group, DEFORM_GROUP_COUNT, neighbours);
    for (let i = 0; i < src.parts.length; i++) {
      const part = src.parts[i];
      if (Array.isArray(precomputedBindings) && precomputedBindings[i]) {
        this.deformer.bindPrecomputed(part.mesh, precomputedBindings[i]);
      } else if (precomputedBindings !== 'defer') {
        this.deformer.bind(part.mesh, part.group, this.restLocal);
      }
      part.mesh.matrixAutoUpdate = false;
      part.mesh.updateMatrix();
      this.root.add(part.mesh);
    }
    if (src.rigidMeshes) {
      for (const rm of src.rigidMeshes) {
        rm.matrixAutoUpdate = false;
        rm.updateMatrix();
        this.root.add(rm);
      }
    }
    this.enginePivot = src.enginePivot ? [src.enginePivot[0], src.enginePivot[1], src.enginePivot[2]] : [0, 0, 0];
    this.engineMount.name = 'engineMount';
    this.engineMount.position.set(this.enginePivot[0], this.enginePivot[1], this.enginePivot[2]);
    if (src.engineMeshes && src.engineMeshes.length > 0) {
      for (const em of src.engineMeshes) {
        this.engineMount.add(em);
      }
    }
    this.root.add(this.engineMount);
    this.animatedParts = src.animatedParts ?? [];
    for (let i = 0; i < this.animatedParts.length; i++) {
      this.root.add(this.animatedParts[i].group);
    }
    if (src.spoilerMeshes && src.spoilerMeshes.length > 0 && src.spoilerPivot) {
      this.spoilerPivot = [src.spoilerPivot[0], src.spoilerPivot[1], src.spoilerPivot[2]];
      this.spoilerGroup = new Group();
      this.spoilerGroup.name = 'activeSpoiler';
      this.spoilerGroup.position.set(this.spoilerPivot[0], this.spoilerPivot[1], this.spoilerPivot[2]);
      for (const sm of src.spoilerMeshes) {
        this.spoilerGroup.add(sm);
      }
      this.root.add(this.spoilerGroup);
    }
    if (precomputedBindings !== 'defer') {
      this.deformer.warmup();
    }

    // Twin real-time headlight beams (car-local, zero per-frame allocations) + high-intensity rear brake/ABS glow
    const hlY = Math.max(0.58, P.beltY(P.halfL - 0.15) - 0.14);
    const hlX = P.width * 0.34;
    const hlZ = P.halfL - 0.08;
    this.headlightL = new SpotLight(0xeef6ff, 0, 58, Math.PI * 0.24, 0.48, 1.35);
    this.headlightL.position.set(hlX, hlY, hlZ);
    this.headlightL.target.position.set(hlX * 0.7, Math.max(0.05, hlY - 0.42), hlZ + 22);
    this.headlightL.castShadow = false;
    this.root.add(this.headlightL);
    this.root.add(this.headlightL.target);

    this.headlightR = new SpotLight(0xeef6ff, 0, 58, Math.PI * 0.24, 0.48, 1.35);
    this.headlightR.position.set(-hlX, hlY, hlZ);
    this.headlightR.target.position.set(-hlX * 0.7, Math.max(0.05, hlY - 0.42), hlZ + 22);
    this.headlightR.castShadow = false;
    this.root.add(this.headlightR);
    this.root.add(this.headlightR.target);

    // Tight, weak red PointLight just aft of the taillight glass (2.0 m range, physical decay 2) so it never bleeds through bumper/trunk paint
    const tlX = P.width * 0.36;
    const tlY = Math.max(0.68, P.beltY(-P.halfL + 0.14) - 0.03);
    this.rearBounceLight = new PointLight(0xff0400, 0, 2.0, 2);
    this.rearBounceLight.position.set(0, tlY, -P.halfL - 0.28);
    this.rearBounceLight.castShadow = false;
    this.root.add(this.rearBounceLight);

    // Vivid optical crimson taillight bloom halos (zero post-processing cost)
    this.tailHaloMat = new SpriteMaterial({
      map: getSharedTaillightGlowTexture(),
      color: 0xff0006,
      transparent: true,
      opacity: 0.45,
      blending: AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.tailHaloL = new Sprite(this.tailHaloMat);
    this.tailHaloL.position.set(tlX, tlY, -P.halfL - 0.08);
    this.tailHaloL.scale.set(0.42, 0.2, 1);
    this.root.add(this.tailHaloL);

    this.tailHaloR = new Sprite(this.tailHaloMat);
    this.tailHaloR.position.set(-tlX, tlY, -P.halfL - 0.08);
    this.tailHaloR.scale.set(0.42, 0.2, 1);
    this.root.add(this.tailHaloR);

    this.baseline.track(this.solver.rest);
    this.telemetry = {
      speedKmh: 0, gear: 'N', transmissionMode: 'auto', rpm: 850, throttle: 0, brake: 0, steer: 0, absActive: false, headlightsOn: false, maxTireSlip: 0, shiftCount: 0, gForce: 0, peakGForce: 0,
      impactKmh: 0, peakImpactKmh: 0, absorbedKJ: 0, brokenBeams: 0,
      suspCompression: [0, 0, 0, 0],
      damage: { front: 0, cabin: 0, rear: 0, hood: 0, bumpers: 0, fenders: 0, engine: 0 },
      mech: {
        engineHealth: 1,
        engineStalled: false,
        engineBroken: false,
        engineTemp: 88,
        overheating: false,
        radiatorDamaged: false,
        fuelLevel: 1,
        coolantLevel: 1,
        frontAxleDamage: 0,
        rearAxleDamage: 0,
        axleDamage: [0, 0, 0, 0],
        flatTires: [false, false, false, false],
        headlightBrokenL: false,
        headlightBrokenR: false,
        steeringDamage: 0,
        steeringLocked: false,
        steeringBiasDeg: 0,
        oilLeak: false,
        coolantLeak: false,
        fuelLeak: false,
        coolantSeverity: 0,
        oilSeverity: 0,
        fuelSeverity: 0,
      },
      midRearEngine: isMidRear,
      parts: this.parts.map((p) => ({ label: p.label, state: p.state })),
      partEvent: '', partEventSeq: 0, partEventRing: ['', '', '', ''],
      nodes: n, beams: beams.length, skinnedVerts: 0,
      simBytes: this.solver.pool.totalBytes + this.deformer.bytes + this.baseline.bytes,
    };
    this.spawn(0, 0, 0, 0);
  }

  /** Hydrates deferred deformer bindings produced by skinningWorker.ts or IndexedDB cache. */
  applyPrecomputedBindings(bindings: PrecomputedBindingData[]): void {
    for (let i = 0; i < this.src.parts.length; i++) {
      const part = this.src.parts[i];
      if (bindings[i]) {
        this.deformer.bindPrecomputed(part.mesh, bindings[i]);
      } else {
        this.deformer.bind(part.mesh, part.group, this.restLocal);
      }
    }
    this.deformer.warmup();
    this.telemetry.simBytes = this.solver.pool.totalBytes + this.deformer.bytes + this.baseline.bytes;
  }

  /** Non-blocking chunked binding hydration that yields between heavy meshes so the loading UI never freezes. */
  async applyPrecomputedBindingsAsync(bindings: PrecomputedBindingData[]): Promise<void> {
    let sliceStart = performance.now();
    for (let i = 0; i < this.src.parts.length; i++) {
      const part = this.src.parts[i];
      if (bindings[i]) {
        this.deformer.bindPrecomputed(part.mesh, bindings[i]);
      } else {
        this.deformer.bind(part.mesh, part.group, this.restLocal);
      }
      if (performance.now() - sliceStart > 10) {
        await new Promise<void>((r) => setTimeout(r, 0));
        sliceStart = performance.now();
      }
    }
    this.deformer.warmup();
    this.telemetry.simBytes = this.solver.pool.totalBytes + this.deformer.bytes + this.baseline.bytes;
  }

  /** Returns the visual source parts list (used by EngineCore for Web Worker skinning input). */
  getVisualParts(): CarPart[] {
    return this.src.parts;
  }

  // ================================================================ live customization & showroom pose

  getCustomization(): VehicleCustomization {
    return cloneCustomization(this.currentCustomization);
  }

  /** Applies live Paint, Livery CanvasTexture, Wheels/Tires physics, Body Kit & Spoiler Aero, Removable Body Parts & Suspension tuning. */
  applyCustomization(cfg: VehicleCustomization, lowSpec = false): void {
    this.currentCustomization = cloneCustomization(cfg);
    this.applyPaintAndLivery(this.currentCustomization, lowSpec);
    this.applyWheelsAndTires(this.currentCustomization, lowSpec);
    this.applyAeroAndBodyKit(this.currentCustomization, lowSpec);
    this.applyRemovedParts(this.currentCustomization.removedParts);
    this.applySuspensionTuning(this.currentCustomization);
    if (this.showroomPoseActive) {
      this.updateShowroomPose(0, this.showroomTurntableY);
    }
  }

  private applyAeroAndBodyKit(cfg: VehicleCustomization, lowSpec: boolean): void {
    const aero = cfg.aero ?? { bodyKit: 'stock', spoiler: 'none', spoilerFinish: 'carbon' };
    const kitSpec = BODY_KIT_OPTIONS.find((k) => k.id === aero.bodyKit) ?? BODY_KIT_OPTIONS[0];
    const spSpec = SPOILER_OPTIONS.find((sp) => sp.id === aero.spoiler) ?? SPOILER_OPTIONS[0];
    this.customAeroDownforceCoef = kitSpec.downforceCoef + spSpec.rearDownforceCoef;
    this.hasCustomDiffuserAndExhaust = aero.bodyKit !== 'stock';

    // Replace stock exhaust assembly whenever a custom diffuser + exhaust kit is equipped
    if (this.src.animatedParts) {
      for (let i = 0; i < this.src.animatedParts.length; i++) {
        const ap = this.src.animatedParts[i];
        if (ap.kind === 'exhaust') {
          ap.group.visible = !this.hasCustomDiffuserAndExhaust;
        }
      }
    }

    const key = `${aero.bodyKit}:${aero.spoiler}:${aero.spoilerFinish}:${lowSpec ? 1 : 0}`;
    if (this.activeAeroKey !== key) {
      if (this.aeroKit) {
        for (let i = 0; i < this.aeroKit.parts.length; i++) {
          this.deformer.unbind(this.aeroKit.parts[i].mesh);
        }
        this.aeroKit.dispose();
        this.aeroKit = null;
      }
      this.activeAeroKey = key;
      if (!this.surfaceFit) {
        this.surfaceFit = measureVehicleSurfaceFit(this.src.parts, this.profile);
      }
      const built = buildAeroBodyKit(this.profile, this.surfaceFit, aero, cfg.paint, lowSpec);
      if (built) {
        this.aeroKit = built;
        this.root.add(built.group);
        // Bind every body kit & spoiler mesh to its soft-body DeformGroup so it crumples & detaches with crashes!
        for (let i = 0; i < built.parts.length; i++) {
          const kp = built.parts[i];
          this.deformer.bind(kp.mesh, kp.group, this.restLocal, true);
        }
      }
    } else if (this.aeroKit) {
      this.aeroKit.syncPaint(cfg.paint);
    }
  }

  /** Returns visible deformable body meshes for Showroom 3D vinyl surface raycasting. */
  getVisibleBodyMeshes(): Mesh[] {
    const out: Mesh[] = [];
    for (let i = 0; i < this.src.parts.length; i++) {
      const m = this.src.parts[i].mesh;
      if (m.visible) out.push(m);
    }
    return out;
  }

  private collectPaintMaterials(): MeshStandardMaterial[] {
    const out: MeshStandardMaterial[] = [];
    const seen = new Set<Material>();
    const addMat = (m: Material | null | undefined) => {
      if (!m || seen.has(m)) return;
      const sm = m as MeshStandardMaterial;
      if (!sm.isMeshStandardMaterial) return;
      seen.add(m);
      out.push(sm);
    };
    addMat(this.src.materials.paint);
    if (this.src.paintMaterials) {
      for (let i = 0; i < this.src.paintMaterials.length; i++) addMat(this.src.paintMaterials[i]);
    }
    this.root.traverse((obj) => {
      const mesh = obj as Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (let i = 0; i < mats.length; i++) {
        const sm = mats[i] as MeshStandardMaterial;
        if (sm?.name && /^(Car_?paint|Car_?Paint_?\.?\d*|CARS|carpaint_second|ARm4_main|[A-Za-z0-9_]+_paint)$/i.test(sm.name)) {
          addMat(sm);
        }
      }
    });
    // Fallback for custom mod GLBs whose body material uses an unusual name
    if (out.length <= 1) {
      for (let i = 0; i < this.src.parts.length; i++) {
        const part = this.src.parts[i];
        if (part.group !== DeformGroup.Hood && part.group !== DeformGroup.Body) continue;
        const mats = Array.isArray(part.mesh.material) ? part.mesh.material : [part.mesh.material];
        for (let m = 0; m < mats.length; m++) {
          const sm = mats[m] as MeshStandardMaterial;
          if (!sm || !sm.isMeshStandardMaterial || sm.transparent) continue;
          if (/glass|window|rubber|tire|rim|chrome|disc|brake|light|plastic|interior/i.test(sm.name || '')) continue;
          addMat(sm);
          break;
        }
      }
    }
    return out;
  }

  private applyPaintAndLivery(cfg: VehicleCustomization, lowSpec: boolean): void {
    const { paint, livery } = cfg;
    const paintMats = this.collectPaintMaterials();
    const paintSet = new Set<Material>(paintMats);
    const hasLivery = livery.pattern !== 'none' || livery.layers.length > 0;

    let liveryTex: CanvasTexture | null = null;
    if (hasLivery) {
      if (!this.liveryRenderer) this.liveryRenderer = new LiveryRenderer(lowSpec);
      liveryTex = this.liveryRenderer.render(paint, livery);
    }

    for (let i = 0; i < this.src.parts.length; i++) {
      const part = this.src.parts[i];
      const mats = Array.isArray(part.mesh.material) ? part.mesh.material : [part.mesh.material];
      let usesPaint = false;
      for (let m = 0; m < mats.length; m++) {
        if (paintSet.has(mats[m])) { usesPaint = true; break; }
      }
      if (!usesPaint) continue;
      if (hasLivery && liveryTex) {
        applyCylindricalLiveryUV(part.mesh.geometry, this.profile);
      } else {
        restoreOriginalUV(part.mesh.geometry);
      }
    }

    for (let i = 0; i < paintMats.length; i++) {
      const sm = paintMats[i];
      if (sm.userData.__origMap === undefined) {
        sm.userData.__origMap = sm.map ?? null;
      }
      if (hasLivery && liveryTex) {
        sm.map = liveryTex;
        sm.color.setHex(0xffffff);
      } else {
        sm.map = (sm.userData.__origMap as CanvasTexture | null) ?? null;
        sm.color.set(paint.colorHex);
      }
      // If X-Ray is active, its saved base colour must follow the new paint
      // so exiting X-Ray does not resurrect the previous colour.
      if (sm.userData.__baseTransparent !== undefined) {
        sm.userData.__baseColor = hasLivery && liveryTex ? 0xffffff : parseInt(paint.colorHex.replace('#', ''), 16);
      }

      applyPaintFinish(sm, paint);
    }
  }

  private applyWheelsAndTires(cfg: VehicleCustomization, lowSpec: boolean): void {
    const wCfg = cfg.wheels;
    const spec = TIRE_COMPOUND_SPECS[wCfg.tireCompound] ?? TIRE_COMPOUND_SPECS.street;
    this.tireMu = spec.tireMu;
    this.handling.frontLateralGrip = spec.frontLateralGrip;
    this.handling.rearLateralGrip = spec.rearLateralGrip;
    this.handling.driftRearGripMultiplier = spec.driftRearGripMultiplier;
    this.handling.handbrakeRearGripMultiplier = spec.handbrakeRearGripMultiplier;
    this.handling.frontCorneringStiffness = spec.frontCorneringStiffness;
    this.handling.rearCorneringStiffness = spec.rearCorneringStiffness;
    this.handling.lateralShapeC = spec.lateralShapeC;
    this.handling.longitudinalPeakFactor = spec.longitudinalPeakFactor;
    this.handling.steerTurnInRate = spec.steerTurnInRate;
    this.handling.driftExtraLockRad = spec.driftExtraLockRad;
    this.looseSurfaceGripBonus = spec.looseSurfaceGripBonus;

    const sizeScale = Math.max(0.88, Math.min(1.14, wCfg.wheelSizeScale || 1.0));
    const offset = Math.max(-0.04, Math.min(0.06, wCfg.wheelOffset || 0));

    if (wCfg.rimStyle === 'stock') {
      if (this.customWheelSet) {
        for (let w = 0; w < 4; w++) {
          const cg = this.customWheelGroups[w];
          if (cg) {
            cg.removeFromParent();
            this.customWheelGroups[w] = null;
          }
        }
        this.customWheelSet.dispose();
        this.customWheelSet = null;
        this.activeCustomWheelKey = '';
      }
      for (let w = 0; w < 4; w++) {
        const stockList = this.stockWheelChildren[w];
        for (let c = 0; c < stockList.length; c++) stockList[c].visible = true;
      }
      // Tint stock procedural/GLB rim material when customized (works on all GLB & procedural wheels)
      const isDefaultStockColor = wCfg.rimColorHex.toLowerCase() === '#b8c0c8' && wCfg.rimFinish === 'metallic';
      const rimMatSet = new Set<MeshStandardMaterial>([this.src.materials.rim]);
      const excludeRe = /tire|tyre|rubber|tread|sidewall|brake|disc|disk|rotor|caliper|logo|emblem|badge/i;
      const clonedMap = new Map<MeshStandardMaterial, MeshStandardMaterial>();
      for (let w = 0; w < 4; w++) {
        const stockList = this.stockWheelChildren[w];
        for (let c = 0; c < stockList.length; c++) {
          stockList[c].traverse((o) => {
            const m = o as Mesh;
            if (!m.isMesh) return;
            const ml = Array.isArray(m.material) ? m.material : [m.material];
            let changedArr = false;
            for (let mi = 0; mi < ml.length; mi++) {
              let sm = ml[mi] as MeshStandardMaterial;
              if (!sm?.isMeshStandardMaterial) continue;
              const tag = `${sm.name} ${m.name}`;
              if (excludeRe.test(tag)) continue;
              // Skip dark matte rubber-like unnamed materials (likely tire sidewalls)
              const lum = sm.color.r * 0.299 + sm.color.g * 0.587 + sm.color.b * 0.114;
              if (!/rim|wheel|alloy|spoke|felge|chrome|metal|silver/i.test(tag) && sm.roughness > 0.72 && sm.metalness < 0.2 && lum < 0.14) {
                continue;
              }
              // Clone once so tinting stock rims never accidentally tints shared body/trim materials
              if (!sm.userData.__stockRimOwned && sm !== this.src.materials.rim) {
                let owned = clonedMap.get(sm);
                if (!owned) {
                  owned = sm.clone();
                  owned.userData.__stockRimOwned = true;
                  clonedMap.set(sm, owned);
                }
                sm = owned;
                if (Array.isArray(m.material)) {
                  ml[mi] = sm;
                  changedArr = true;
                } else {
                  m.material = sm;
                }
              }
              rimMatSet.add(sm);
            }
            if (changedArr && Array.isArray(m.material)) m.material = ml;
          });
        }
      }
      rimMatSet.forEach((sm) => {
        if (sm.userData.__origRimHex === undefined) {
          sm.userData.__origRimHex = sm.color.getHex();
          sm.userData.__origRimMetal = sm.metalness;
          sm.userData.__origRimRough = sm.roughness;
          sm.userData.__origRimMap = sm.map ?? null;
        }
        if (isDefaultStockColor) {
          sm.color.setHex(sm.userData.__origRimHex as number);
          sm.metalness = sm.userData.__origRimMetal as number;
          sm.roughness = sm.userData.__origRimRough as number;
          sm.map = (sm.userData.__origRimMap as CanvasTexture | null) ?? null;
        } else {
          sm.map = null;
          sm.color.set(wCfg.rimColorHex);
          sm.metalness = wCfg.rimFinish === 'matte' ? 0.30 : wCfg.rimFinish === 'gloss' ? 0.42 : wCfg.rimFinish === 'chrome' ? 1.0 : 0.90;
          sm.roughness = wCfg.rimFinish === 'matte' ? 0.65 : wCfg.rimFinish === 'gloss' ? 0.14 : wCfg.rimFinish === 'chrome' ? 0.05 : 0.20;
        }
        sm.needsUpdate = true;
      });
    } else {
      for (let w = 0; w < 4; w++) {
        const stockList = this.stockWheelChildren[w];
        for (let c = 0; c < stockList.length; c++) stockList[c].visible = false;
      }
      const key = `${wCfg.rimStyle}:${wCfg.tireCompound}:${this.baseWheelRadius[0].toFixed(3)}`;
      if (this.activeCustomWheelKey !== key || !this.customWheelSet) {
        for (let w = 0; w < 4; w++) {
          const cg = this.customWheelGroups[w];
          if (cg) {
            cg.removeFromParent();
            this.customWheelGroups[w] = null;
          }
        }
        this.customWheelSet?.dispose();
        this.customWheelSet = buildSharedAftermarketWheelSet(
          wCfg.rimStyle,
          wCfg.rimColorHex,
          wCfg.rimFinish,
          wCfg.tireCompound,
          this.baseWheelRadius[0],
          this.profile.wheelWidth,
          lowSpec,
        );
        for (let w = 0; w < 4; w++) {
          const W = this.wheels[w];
          const sxSign = W.spinner.scale.x < 0 ? -1 : 1;
          const needsMirror = (W.left ? 1 : -1) * sxSign < 0;
          const visual = this.customWheelSet.createWheelVisual(!needsMirror);
          W.spinner.add(visual);
          this.customWheelGroups[w] = visual;
        }
        this.activeCustomWheelKey = key;
      } else {
        this.customWheelSet.updateRimMaterial(wCfg.rimColorHex, wCfg.rimFinish);
      }
    }

    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      W.radius = this.baseWheelRadius[w] * sizeScale;
      W.hardLocal[0] = this.baseWheelHardX[w] + (W.left ? 1 : -1) * offset;
      W.hardLocal[1] = W.radius + this.suspTop;
      const sxSign = W.spinner.scale.x < 0 ? -1 : 1;
      W.spinner.scale.set(sxSign * sizeScale, sizeScale, sizeScale);
    }
  }

  private applyRemovedParts(removed: RemovedPartsConfig): void {
    this.strippedPartGroups[DeformGroup.Hood] = removed.hood ? 1 : 0;
    this.strippedPartGroups[DeformGroup.BumperF] = removed.bumperF ? 1 : 0;
    this.strippedPartGroups[DeformGroup.BumperR] = removed.bumperR ? 1 : 0;
    this.strippedPartGroups[DeformGroup.DoorL] = removed.doorL ? 1 : 0;
    this.strippedPartGroups[DeformGroup.DoorR] = removed.doorR ? 1 : 0;
    this.strippedPartGroups[DeformGroup.Trunk] = removed.trunk ? 1 : 0;

    for (let i = 0; i < this.src.parts.length; i++) {
      const part = this.src.parts[i];
      const replacedByCustomKit =
        this.hasCustomDiffuserAndExhaust &&
        (part.mesh.userData.isStockDiffuser === true ||
          part.mesh.userData.isStockExhaust === true ||
          part.name === 'diffuser' ||
          part.name === 'exhaust');
      part.mesh.visible = this.strippedPartGroups[part.group] === 0 && !replacedByCustomKit;
    }
    if (this.spoilerGroup) {
      this.spoilerGroup.visible = !removed.trunk;
    }
    if (this.aeroKit) {
      for (let i = 0; i < this.aeroKit.parts.length; i++) {
        const kp = this.aeroKit.parts[i];
        kp.mesh.visible = this.strippedPartGroups[kp.group] === 0;
      }
    }

    let strippedKg = computeStrippedMassKg(removed);
    // Keep weight scale conservative on custom vehicles with very few parts
    if (this.parts.length === 0) strippedKg = 0;
    const nextMass = Math.max(950, this.baseTotalMass - strippedKg);
    const massRatio = nextMass / Math.max(500, this.baseTotalMass);
    this.totalMass = nextMass;
    this.bodyMassSum = this.baseBodyMassSum * massRatio;
    this.bodyYawInertia = this.baseBodyYawInertia * (0.35 + 0.65 * massRatio);

    const S = this.solver;
    // Keep per-node solver mass within the substep stability envelope (>= 0.94) so stripping panels
    // never lowers m relative to beam stiffness k (which caused front/engine/trunk wobble), while
    // totalMass & bodyMassSum carry the real weight-reduction acceleration & handling benefit!
    const solverMassScale = Math.max(0.94, massRatio);
    for (let i = 0; i < S.nodeCount; i++) {
      S.mass[i] = this.baseNodeMass[i] * solverMassScale;
    }
    this.applyStrippedPartsToSolver();
  }

  private applyStrippedPartsToSolver(): void {
    const S = this.solver;
    const stripLen = this.strippedPartGroups.length;
    for (let i = 0; i < S.nodeCount; i++) {
      const grp = S.group[i];
      if (grp < stripLen && this.strippedPartGroups[grp] !== 0) {
        S.nodeDetached[i] = 2;
        S.invMass[i] = 0;
        S.vx[i] = 0; S.vy[i] = 0; S.vz[i] = 0;
      } else if (S.nodeDetached[i] === 2) {
        S.nodeDetached[i] = 0;
        S.invMass[i] = S.mass[i] > 0 ? 1 / S.mass[i] : 0;
      } else {
        S.invMass[i] = S.mass[i] > 0 ? 1 / S.mass[i] : 0;
      }
    }
    for (let b = 0; b < S.beamCount; b++) {
      const ga = S.group[S.beamA[b]];
      const gb = S.group[S.beamB[b]];
      const aDet = ga < stripLen && this.strippedPartGroups[ga] !== 0;
      const bDet = gb < stripLen && this.strippedPartGroups[gb] !== 0;
      if (aDet || bDet) {
        S.beamState[b] = 2;
        S.flags[b] |= BEAM_BROKEN;
      } else if (S.beamState[b] === 2) {
        S.beamState[b] = 0;
        S.flags[b] = S.flags0[b];
      }
    }
    for (let i = 0; i < this.parts.length; i++) {
      const p = this.parts[i];
      if (this.strippedPartGroups[p.group] !== 0) {
        p.state = 'detached';
      } else if (p.state === 'detached' && S.lastImpact < 0.1) {
        p.state = 'attached';
      }
    }
  }

  private applySuspensionTuning(cfg: VehicleCustomization): void {
    const s = cfg.suspension;
    this.customRideHeight = Math.max(-0.06, Math.min(0.085, s.rideHeight || 0));
    this.customFrontCamberRad = (Math.max(-10, Math.min(3, s.frontCamberDeg || 0)) * Math.PI) / 180;
    this.customRearCamberRad = (Math.max(-10, Math.min(3, s.rearCamberDeg || 0)) * Math.PI) / 180;

    const stiff = Math.max(0.60, Math.min(1.80, s.springStiffness || 1.0));
    const bump = Math.max(0.50, Math.min(1.90, s.damperBump || 1.0));
    const reb = Math.max(0.50, Math.min(1.90, s.damperRebound || 1.0));
    const frontArb = Math.max(0, Math.min(2.5, typeof s.frontAntiRoll === 'number' && Number.isFinite(s.frontAntiRoll) ? s.frontAntiRoll : 1.0));
    const rearArb = Math.max(0, Math.min(2.5, typeof s.rearAntiRoll === 'number' && Number.isFinite(s.rearAntiRoll) ? s.rearAntiRoll : 1.0));

    this.springK = this.baseSpringK * stiff;
    this.rearSpringK = this.baseRearSpringK * stiff;
    this.frontAntiRoll = this.baseFrontAntiRoll * frontArb;
    this.rearAntiRoll = this.baseRearAntiRoll * rearArb;
    this.damperBump = this.baseDamperBump * bump;
    this.rearDamperBump = this.baseRearDamperBump * bump;
    this.damperRebound = this.baseDamperRebound * reb;
    this.rearDamperRebound = this.baseRearDamperRebound * reb;

    const frontWeightShare = this.baseFrontWeightShare;
    const rearWeightShare = 1 - frontWeightShare;
    this.restLen = this.suspTop + this.customRideHeight + (this.totalMass * 9.81 * frontWeightShare * 0.5) / this.springK;
    this.rearRestLen = this.suspTop + this.customRideHeight + (this.totalMass * 9.81 * rearWeightShare * 0.5) / this.rearSpringK;
    this.sMin = Math.max(0.018, this.baseSMin + Math.min(0, this.customRideHeight * 0.55));
    this.sMax = this.baseSMax + Math.max(0, this.customRideHeight);
  }

  enterShowroomPose(stageY: number): void {
    this.showroomPoseActive = true;
    this.showroomStageY = stageY;
    this.showroomBounceY = 0;
    this.showroomBounceVel = 0;
    this.showroomTurntableY = 0;
    this.deformer.restore(this.restLocal);
    this.applyStrippedPartsToSolver();
    if (this.src.drlMaterials) {
      for (let i = 0; i < this.src.drlMaterials.length; i++) {
        this.src.drlMaterials[i].emissiveIntensity = 2.4;
      }
    }
    if (this.src.headlightMaterials) {
      const hlE = this.headlightsOn ? 2.8 : 0.06;
      for (let i = 0; i < this.src.headlightMaterials.length; i++) {
        this.src.headlightMaterials[i].emissiveIntensity = hlE;
      }
    }
    if (this.src.taillightMaterials) {
      for (let i = 0; i < this.src.taillightMaterials.length; i++) {
        this.src.taillightMaterials[i].emissive?.setHex(0xff1a1a);
        this.src.taillightMaterials[i].emissiveIntensity = 2.2;
      }
    }
    if (this.src.reverseMaterials) {
      for (let i = 0; i < this.src.reverseMaterials.length; i++) {
        this.src.reverseMaterials[i].emissiveIntensity = 0;
      }
    }
    this.updateShowroomPose(0, 0);
  }

  exitShowroomPose(): void {
    this.showroomPoseActive = false;
    this.showroomBounceY = 0;
    this.showroomBounceVel = 0;
    this.updateFrame(this.solver.px, this.solver.py, this.solver.pz);
  }

  triggerShowroomBounce(): void {
    this.showroomBounceVel = -0.92;
  }

  isShowroomBouncing(): boolean {
    return Math.abs(this.showroomBounceY) > 0.0004 || Math.abs(this.showroomBounceVel) > 0.005;
  }

  updateShowroomPose(dt: number, yawRad: number): void {
    this.showroomTurntableY = yawRad;
    if (dt > 0) {
      const safeDt = Math.min(0.033, dt);
      const wheelMass = Math.max(150, this.totalMass * 0.25);
      const damp = this.showroomBounceVel < 0 ? this.damperBump : this.damperRebound;
      const acc = (-this.springK * this.showroomBounceY - damp * this.showroomBounceVel) / wheelMass;
      this.showroomBounceVel += acc * safeDt;
      this.showroomBounceY += this.showroomBounceVel * safeDt;
      if (Math.abs(this.showroomBounceY) < 0.0004 && Math.abs(this.showroomBounceVel) < 0.005) {
        this.showroomBounceY = 0;
        this.showroomBounceVel = 0;
      }
    }

    const rDelta = this.wheels[0].radius - this.baseWheelRadius[0];
    const visualBodyLift = Math.max(-0.068, Math.min(0.095, this.customRideHeight + this.showroomBounceY)) + rDelta;
    this.root.matrix.makeRotationY(yawRad);
    this.root.matrix.setPosition(0, this.showroomStageY + visualBodyLift, 0);
    this.root.matrixWorldNeedsUpdate = true;

    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      const camberRad = W.front ? this.customFrontCamberRad : this.customRearCamberRad;
      const camberZ = -camberRad * (W.left ? 1 : -1);
      W.knuckle.position.set(W.hardLocal[0], W.radius - visualBodyLift, W.hardLocal[2]);
      W.knuckle.scale.set(1, 1, 1);
      W.knuckle.rotation.set(0, 0, camberZ);
      W.spinner.rotation.x = 0;
      this.wDispY[w] = -visualBodyLift;
    }

    this.engineMount.position.set(this.enginePivot[0], this.enginePivot[1], this.enginePivot[2]);
    this.engineMount.rotation.set(0, 0, 0);
    this.engineMount.scale.set(1, 1, 1);

    for (let i = 0; i < this.animatedParts.length; i++) {
      const p = this.animatedParts[i];
      const wIdx = p.wheelIndex ?? 0;
      const sgn = p.sideSign ?? 1;
      switch (p.kind) {
        case 'strut':
          p.group.scale.set(1, Math.max(0.45, Math.min(1.45, (Math.max(0.08, p.span) - this.wDispY[wIdx]) / Math.max(0.08, p.span))), 1);
          p.group.rotation.y = 0;
          break;
        case 'controlArm':
        case 'tieRod':
          p.group.position.set(p.pivot[0], p.pivot[1], p.pivot[2]);
          p.group.rotation.z = sgn * Math.atan2(this.wDispY[wIdx], Math.max(0.08, p.span));
          break;
        case 'frontHub':
          p.group.position.set(p.pivot[0], p.pivot[1] + this.wDispY[wIdx], p.pivot[2]);
          p.group.rotation.set(0, 0, -(this.customFrontCamberRad) * (this.wheels[wIdx].left ? 1 : -1));
          break;
        case 'swayBar':
          p.group.position.set(p.pivot[0], p.pivot[1] + 0.5 * (this.wDispY[0] + this.wDispY[1]) * 0.35, p.pivot[2]);
          p.group.rotation.z = 0;
          break;
        case 'halfShaft':
          p.group.rotation.z = sgn * Math.atan2(this.wDispY[wIdx], Math.max(0.10, p.span));
          break;
        default:
          break;
      }
    }
  }

  // ================================================================ spawn / reset

  /** Teleport to (x, z) with heading `yaw`, optional initial speed. Allocation free, well under 2 ms. */
  spawn(x: number, z: number, yaw: number, speed: number, lateral = false): void {
    const safeX = Number.isFinite(x) ? x : 0;
    const safeZ = Number.isFinite(z) ? z : 0;
    const safeYaw = Number.isFinite(yaw) ? yaw : 0;
    const safeSpeed = Number.isFinite(speed) ? speed : 0;
    const S = this.solver;
    const c = Math.cos(safeYaw), s = Math.sin(safeYaw);
    // forward = (sin, 0, cos); left = (cos, 0, -sin)
    const vx = lateral ? c * safeSpeed : s * safeSpeed;
    const vz = lateral ? -s * safeSpeed : c * safeSpeed;
    const R = this.restLocal;
    let groundY = 0;
    // Basis vectors (right / up / forward). Flat by default; for a stopped
    // spawn (Repair / Respawn / teleport) they are aligned to the terrain
    // plane under the car. Placing the car flat at the centre height used
    // to bury the uphill nodes in any slope: the first physics steps then
    // plastically re-crushed the freshly repaired bodywork (measured:
    // 28 % bumper damage and 4 broken beams just settling on an 8 % grade,
    // 80 % fender damage on 15 %). A moving launch keeps the legacy flat
    // placement its presets were tuned with.
    let rX = c, rY = 0, rZ = -s;
    let uX = 0, uY = 1, uZ = 0;
    let fX = s, fY = 0, fZ = c;
    if (S.world) {
      S.world.groundAt(safeX, safeZ, this.ground);
      groundY = Number.isFinite(this.ground.h) ? this.ground.h : 0;
      if (safeSpeed === 0) {
        // Fit the terrain plane from the four wheel contact patches so a
        // rut, kerb or snow bank under one corner cannot tilt the car.
        const hw = 0.8, hl = 1.4;
        const sampleH = (lx: number, lz: number): number => {
          S.world!.groundAt(safeX + lx * c + lz * s, safeZ - lx * s + lz * c, this.ground);
          return Number.isFinite(this.ground.h) ? this.ground.h : groundY;
        };
        const hFL = sampleH(-hw, hl), hFR = sampleH(hw, hl);
        const hRL = sampleH(-hw, -hl), hRR = sampleH(hw, -hl);
        // Gradient in car-local axes, capped so a cliff face cannot stand
        // the car on its nose (the clearance lift below covers the rest).
        let gRight = ((hFR + hRR) - (hFL + hRL)) / (4 * hw);
        let gFwd = ((hFL + hFR) - (hRL + hRR)) / (4 * hl);
        const gMag = Math.hypot(gRight, gFwd);
        const gCap = 0.65;
        if (gMag > gCap) { gRight *= gCap / gMag; gFwd *= gCap / gMag; }
        groundY = (hFL + hFR + hRL + hRR) * 0.25;
        // Forward/right lifted onto the plane, then orthonormalised.
        fX = s; fY = gFwd; fZ = c;
        const fInv = 1 / Math.hypot(fX, fY, fZ);
        fX *= fInv; fY *= fInv; fZ *= fInv;
        rX = c; rY = gRight; rZ = -s;
        const rDotF = rX * fX + rY * fY + rZ * fZ;
        rX -= rDotF * fX; rY -= rDotF * fY; rZ -= rDotF * fZ;
        const rInv = 1 / Math.max(1e-6, Math.hypot(rX, rY, rZ));
        rX *= rInv; rY *= rInv; rZ *= rInv;
        // up = forward x right
        uX = fY * rZ - fZ * rY;
        uY = fZ * rX - fX * rZ;
        uZ = fX * rY - fY * rX;
      }
    }
    for (let i = 0; i < S.nodeCount; i++) {
      const lx = R[i * 3], ly = R[i * 3 + 1], lz = R[i * 3 + 2];
      S.px[i] = safeX + lx * rX + ly * uX + lz * fX;
      S.py[i] = groundY + 0.01 + lx * rY + ly * uY + lz * fY;
      S.pz[i] = safeZ + lx * rZ + ly * uZ + lz * fZ;
      S.vx[i] = vx; S.vy[i] = 0; S.vz[i] = vz;
      S.fx[i] = 0; S.fy[i] = 0; S.fz[i] = 0;
    }
    if (S.world && safeSpeed === 0) {
      // Clearance pass: on broken ground (bank, rut edge, rock) the fitted
      // plane can still leave a low node buried. Lift the whole car just
      // enough that no low node starts in penetration; the suspension
      // absorbs the small drop instead of the bodywork absorbing a crush.
      let lift = 0;
      for (let i = 0; i < S.nodeCount; i++) {
        if (R[i * 3 + 1] > 0.65) continue;
        S.world.groundAt(S.px[i], S.pz[i], this.ground);
        if (!Number.isFinite(this.ground.h)) continue;
        const need = this.ground.h + S.radius[i] * 0.92 - S.py[i];
        if (need > lift) lift = need;
      }
      if (lift > 0) {
        const capped = Math.min(lift, 0.6);
        for (let i = 0; i < S.nodeCount; i++) S.py[i] += capped;
      }
    }
    S.qx.set(S.px); S.qy.set(S.py); S.qz.set(S.pz);
    S.snapshotStepStart();
    S.resetBeams();
    this.deformer.restore(this.restLocal);
    for (let i = 0; i < this.src.parts.length; i++) {
      const part = this.src.parts[i];
      part.mesh.frustumCulled = true;
      // Mirror applyRemovedParts: stock diffuser/exhaust replaced by a
      // custom kit must stay hidden after Repair, not pop back through it.
      const replacedByCustomKit =
        this.hasCustomDiffuserAndExhaust &&
        (part.mesh.userData.isStockDiffuser === true ||
          part.mesh.userData.isStockExhaust === true ||
          part.name === 'diffuser' ||
          part.name === 'exhaust');
      part.mesh.visible = this.strippedPartGroups[part.group] === 0 && !replacedByCustomKit;
    }
    if (this.aeroKit) {
      for (let i = 0; i < this.aeroKit.parts.length; i++) {
        const kp = this.aeroKit.parts[i];
        kp.mesh.frustumCulled = true;
        kp.mesh.visible = this.strippedPartGroups[kp.group] === 0;
      }
    }
    if (this.spoilerGroup) {
      this.spoilerGroup.visible = this.strippedPartGroups[DeformGroup.Trunk] === 0;
    }
    this.glass.reset();
    this.fluids.reset();
    this.glassShattered.fill(0);
    this.axleDmg.fill(0);
    this.engineDmg = 0;
    this.engineStalled = false;
    this.frontAxleDmg = 0;
    this.rearAxleDmg = 0;
    this.steeringDmg = 0;
    this.steeringBias = 0;
    this.steeringLocked = false;
    this.steeringLockAngle = 0;
    this.oilLeak = false;
    this.coolantLeak = false;
    this.fuelLeak = false;
    this.coolantSeverity = 0;
    this.oilSeverity = 0;
    this.fuelSeverity = 0;
    this.fuelLevel = 1.0;
    this.coolantLevel = 1.0;
    this.engineTemp = 88.0;
    this.radiatorDamaged = false;
    this.engineBroken = false;
    this.headlightBrokenL = false;
    this.headlightBrokenR = false;
    this.misfirePhase = 0;
    this.impactFxCooldown = 0;
    this.scrapeFxCooldown = 0;
    this.replayBrakeOverride = -1;
    this.absActive = false;
    this.absPhase = 0;
    this.engineMount.position.set(this.enginePivot[0], this.enginePivot[1], this.enginePivot[2]);
    this.engineMount.rotation.set(0, 0, 0);
    this.engineMount.scale.set(1, 1, 1);
    this.driveshaftSpin = 0;
    this.engineVibPhase = 0;
    this.engineTorqueRoll = 0;
    this.wDispY.fill(0);
    for (let i = 0; i < this.animatedParts.length; i++) {
      const ap = this.animatedParts[i];
      ap.group.visible = !(ap.kind === 'exhaust' && this.hasCustomDiffuserAndExhaust);
      ap.group.position.set(ap.pivot[0], ap.pivot[1], ap.pivot[2]);
      ap.group.rotation.set(0, 0, 0);
      ap.group.scale.set(1, 1, 1);
      if (ap.innerGroup) ap.innerGroup.rotation.set(0, 0, 0);
    }
    const initOmega = lateral ? 0 : safeSpeed / Math.max(0.25, this.wheels[0]?.radius ?? this.profile.wheelRadius);
    for (const w of this.wheels) {
      w.s = this.suspTop; w.sPrev = this.suspTop; w.spin = 0; w.omega = initOmega; w.steer = 0; w.contact = false;
      w.slip = 0; w.slipRatio = 0; w.combinedSlip = 0; w.camberDyn = 0; w.hasPrevSkid = false;
      w.bentCamber = 0; w.bentToe = 0; w.detached = false;
      w.tyreFlat = 0; w.tyreLeaking = 0;
      w.detX = 0; w.detY = 0; w.detZ = 0; w.detVx = 0; w.detVy = 0; w.detVz = 0; w.detYaw = 0; w.detSleeping = false; w.detSleepTimer = 0; w.bentNotified = false;
      w.longitudinalGrip = 0;
      w.lateralGrip = 0;
      w.isRolling = true;
      w.isSpinning = false;
      w.hasOwnSpin = false;
      w.isAntiLocked = false;
      w.shownAngularVelocity = initOmega;
      w.slipAngleDeg = 0;
      w.visualSteerAngle = 0;
      w.spinner.rotation.x = 0;
      w.knuckle.rotation.set(0, 0, 0);
      w.knuckle.scale.set(1, 1, 1);
    }
    this.vfSteerLimit.reset();
    this.vfCounterSteer.reset();
    this.vfSlideAngleDeg = 0;
    this.vfDriftIntent = 0;
    this.chassisVel[0] = vx;
    this.chassisVel[1] = 0;
    this.chassisVel[2] = vz;
    this.prevBvx = vx;
    this.prevBvy = 0;
    this.prevBvz = vz;
    this.longAccelFilt = 0;
    this.latAccelFilt = 0;
    this.yawRate = 0;
    this.pitchRate = 0;
    this.rollRate = 0;
    this.bodyBetaFilt = 0;
    this.handbrakeFilt = 0;
    this.wSVelFilt.fill(0);
    this.tcsActive = false;
    this.escActive = false;
    this.tireSmokeTimer = 0;
    for (const p of this.parts) p.state = 'attached';
    this.applyStrippedPartsToSolver();
    resetDetachedPartPool(this.detachedPool);
    this.doorAngle.fill(0);
    this.doorAngVel.fill(0);
    this.doorDent.fill(0);
    this.doorHyperExt.fill(0);
    this.panelPrevValid = false;
    // Damage diagram reads a 200 ms-throttled visual-displacement cache;
    // without this, DAMAGE/diagram stayed at crash values right after
    // Repair even though the car was already pristine.
    this.groupVisualDisp.fill(0);
    this.groupVisualDispAt = 0;
    this.frontContactNow = false;
    this.steerAngle = 0;
    this.gear = 1;
    this.autoGear = 1;
    this.manualGear = 1;
    this.engineRpm = 850;
    this.revLimiterPhase = 0;
    this.speed = safeSpeed;
    this.prevSpeed = safeSpeed;
    this.gFiltered = 0;
    this.peakG = 0;
    this.maxBroken = 0;
    this.telemetry.brokenBeams = 0;
    this.autopilotSpeed = 0;
    this.autopilotYaw = safeYaw;
    this.autopilotOriginX = safeX;
    this.autopilotOriginZ = safeZ;
    this.lateralSledActive = lateral && safeSpeed > 0;
    this.frontImpacted = false;
    this.rearImpacted = false;
    this.leftImpacted = false;
    this.rightImpacted = false;
    this.spoilerDeploy = 0;
    this.spoilerPitch = 0;
    this.spoilerHoldTimer = 0;
    this.shiftTimer = 0;
    this.shiftKickTimer = 0;
    if (this.spoilerGroup) {
      this.spoilerGroup.position.set(this.spoilerPivot[0], this.spoilerPivot[1], this.spoilerPivot[2]);
      this.spoilerGroup.rotation.x = 0;
    }
    this.updateFrame(S.px, S.py, S.pz);
    this.render(1, 0);
    this.updateTelemetry();
  }

  // ================================================================ physics

  /** Body frame (origin + orthonormal axes) from the four cabin floor reference nodes, guarded against NaN/Infinity. */
  private updateFrame(px: ArrayLike<number>, py: ArrayLike<number>, pz: ArrayLike<number>): void {
    const [a, b, c, d] = this.refNodes;
    const F = this.frame;
    if (
      !Number.isFinite(px[a]) || !Number.isFinite(py[a]) || !Number.isFinite(pz[a]) ||
      !Number.isFinite(px[b]) || !Number.isFinite(py[b]) || !Number.isFinite(pz[b]) ||
      !Number.isFinite(px[c]) || !Number.isFinite(py[c]) || !Number.isFinite(pz[c]) ||
      !Number.isFinite(px[d]) || !Number.isFinite(py[d]) || !Number.isFinite(pz[d])
    ) {
      if (!Number.isFinite(F[0])) { F[0] = 0; F[1] = 0.5; F[2] = 0; }
      F[3] = 1; F[4] = 0; F[5] = 0;
      F[6] = 0; F[7] = 1; F[8] = 0;
      F[9] = 0; F[10] = 0; F[11] = 1;
      return;
    }
    let zx = (px[a] + px[b] - px[c] - px[d]) * 0.5, zy = (py[a] + py[b] - py[c] - py[d]) * 0.5, zz = (pz[a] + pz[b] - pz[c] - pz[d]) * 0.5;
    let l = Math.sqrt(zx * zx + zy * zy + zz * zz);
    if (!Number.isFinite(l) || l < 1e-4) { zx = 0; zy = 0; zz = 1; l = 1; }
    zx /= l; zy /= l; zz /= l;
    let xx = px[a] - px[b] + px[c] - px[d], xy = py[a] - py[b] + py[c] - py[d], xz = pz[a] - pz[b] + pz[c] - pz[d];
    // Y = Z x X
    let yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    l = Math.sqrt(yx * yx + yy * yy + yz * yz);
    if (!Number.isFinite(l) || l < 1e-4) { yx = 0; yy = 1; yz = 0; l = 1; }
    yx /= l; yy /= l; yz /= l;
    // X = Y x Z
    xx = yy * zz - yz * zy; xy = yz * zx - yx * zz; xz = yx * zy - yy * zx;
    const xl = Math.sqrt(xx * xx + xy * xy + xz * xz);
    if (!Number.isFinite(xl) || xl < 1e-4) {
      xx = 1; xy = 0; xz = 0;
      yx = 0; yy = 1; yz = 0;
      zx = 0; zy = 0; zz = 1;
    } else {
      xx /= xl; xy /= xl; xz /= xl;
    }
    F[3] = xx; F[4] = xy; F[5] = xz;
    F[6] = yx; F[7] = yy; F[8] = yz;
    F[9] = zx; F[10] = zy; F[11] = zz;
    const cx = (px[a] + px[b] + px[c] + px[d]) * 0.25, cy = (py[a] + py[b] + py[c] + py[d]) * 0.25, cz = (pz[a] + pz[b] + pz[c] + pz[d]) * 0.25;
    const r = this.refRestCentroid;
    F[0] = cx - (xx * r[0] + yx * r[1] + zx * r[2]);
    F[1] = cy - (xy * r[0] + yy * r[1] + zy * r[2]);
    F[2] = cz - (xz * r[0] + yz * r[1] + zz * r[2]);
  }

  /** Called by the solver once per substep: decoupled rigid-chassis suspension, progressive tyres, drivetrain, aero, drift & yaw stability. */
  applySubstepForces(h: number): void {
    if (!Number.isFinite(h) || h <= 0) return;
    const S = this.solver;
    const H = this.handling;
    const R = this.restLocal;
    const { px, py, pz, vx, vy, vz, fx, fy, fz } = S;
    this.updateFrame(px, py, pz);
    const F = this.frame;
    const Xx = F[3], Xy = F[4], Xz = F[5], Yx = F[6], Yy = F[7], Yz = F[8], Zx = F[9], Zy = F[10], Zz = F[11];

    // Filtered rigid-chassis kinematics from survival-cell floor reference nodes (zero GC)
    let bvx = 0, bvy = 0, bvz = 0;
    for (let k = 0; k < 4; k++) {
      const r = this.refNodes[k];
      if (Number.isFinite(vx[r])) bvx += vx[r];
      if (Number.isFinite(vy[r])) bvy += vy[r];
      if (Number.isFinite(vz[r])) bvz += vz[r];
    }
    bvx *= 0.25; bvy *= 0.25; bvz *= 0.25;
    this.chassisVel[0] = bvx;
    this.chassisVel[1] = bvy;
    this.chassisVel[2] = bvz;
    const vForward = bvx * Zx + bvy * Zy + bvz * Zz;
    const vBodyLat = bvx * Xx + bvy * Xy + bvz * Xz;
    const vBodyUp = bvx * Yx + bvy * Yy + bvz * Yz;
    const vAbs = Math.sqrt(bvx * bvx + bvy * bvy + bvz * bvz);
    this.speed = this.lateralSledActive ? vAbs : vForward;

    // Chassis longitudinal & lateral acceleration (clamped to ±2.4g so crash spikes don't distort weight transfer)
    const invH = h > 1e-5 ? 1 / h : 0;
    const dvx = (bvx - this.prevBvx) * invH;
    const dvy = (bvy - this.prevBvy) * invH;
    const dvz = (bvz - this.prevBvz) * invH;
    this.prevBvx = bvx; this.prevBvy = bvy; this.prevBvz = bvz;
    const rawLongA = Math.max(-24, Math.min(24, dvx * Zx + dvy * Zy + dvz * Zz));
    const rawLatA = Math.max(-24, Math.min(24, dvx * Xx + dvy * Xy + dvz * Xz));
    const accelAlpha = Math.min(1, h * 18);
    this.longAccelFilt += (rawLongA - this.longAccelFilt) * accelAlpha;
    this.latAccelFilt += (rawLatA - this.latAccelFilt) * accelAlpha;
    if (!Number.isFinite(this.longAccelFilt)) this.longAccelFilt = 0;
    if (!Number.isFinite(this.latAccelFilt)) this.latAccelFilt = 0;

    // Instantaneous chassis yaw, pitch & roll rates from survival-cell floor reference nodes
    const r0 = this.refNodes[0], r1 = this.refNodes[1], r2 = this.refNodes[2], r3 = this.refNodes[3];
    const vFrontLat = 0.5 * ((vx[r0] + vx[r1]) * Xx + (vy[r0] + vy[r1]) * Xy + (vz[r0] + vz[r1]) * Xz);
    const vRearLat = 0.5 * ((vx[r2] + vx[r3]) * Xx + (vy[r2] + vy[r3]) * Xy + (vz[r2] + vz[r3]) * Xz);
    const refWb = Math.max(0.8, 0.5 * (R[r0 * 3 + 2] + R[r1 * 3 + 2]) - 0.5 * (R[r2 * 3 + 2] + R[r3 * 3 + 2]));
    const rawYawRate = (vFrontLat - vRearLat) / refWb;
    if (Number.isFinite(rawYawRate)) {
      this.yawRate += (rawYawRate - this.yawRate) * Math.min(1, h * 28);
    } else {
      this.yawRate = 0;
    }

    const vFrontUp = 0.5 * ((vx[r0] + vx[r1]) * Yx + (vy[r0] + vy[r1]) * Yy + (vz[r0] + vz[r1]) * Yz);
    const vRearUp = 0.5 * ((vx[r2] + vx[r3]) * Yx + (vy[r2] + vy[r3]) * Yy + (vz[r2] + vz[r3]) * Yz);
    const rawPitchRate = (vFrontUp - vRearUp) / refWb;
    if (Number.isFinite(rawPitchRate)) {
      this.pitchRate += (rawPitchRate - this.pitchRate) * Math.min(1, h * 26);
    } else {
      this.pitchRate = 0;
    }

    const vLeftUp = 0.5 * ((vx[r0] + vx[r2]) * Yx + (vy[r0] + vy[r2]) * Yy + (vz[r0] + vz[r2]) * Yz);
    const vRightUp = 0.5 * ((vx[r1] + vx[r3]) * Yx + (vy[r1] + vy[r3]) * Yy + (vz[r1] + vz[r3]) * Yz);
    const refTrack = Math.max(0.6, 0.5 * (R[r0 * 3] + R[r2 * 3]) - 0.5 * (R[r1 * 3] + R[r3 * 3]));
    const rawRollRate = (vLeftUp - vRightUp) / refTrack;
    if (Number.isFinite(rawRollRate)) {
      this.rollRate += (rawRollRate - this.rollRate) * Math.min(1, h * 26);
    } else {
      this.rollRate = 0;
    }

    // Filtered chassis slip angle beta (+ when velocity is left of nose, - when sliding with rear out right)
    const rawBeta = vAbs > 2.2 ? Math.atan2(vBodyLat, Math.max(Math.abs(vForward), 2.2)) : 0;
    const trueAbsBeta = vAbs > 2.2 ? Math.abs(Math.atan2(vBodyLat, vForward)) : 0;
    if (Number.isFinite(rawBeta)) {
      this.bodyBetaFilt += (rawBeta - this.bodyBetaFilt) * Math.min(1, h * 28);
    } else {
      this.bodyBetaFilt = 0;
    }

    // ---- driver / autopilot
    const inp = this.input;
    if (this.lateralSledActive && (S.lastImpact > 1.0 || S.peakImpact > 1.0 || inp.throttle > 0 || inp.brake > 0 || Math.abs(inp.steer) > 0.05)) {
      this.lateralSledActive = false;
    }
    const hbTarget = inp.handbrake > 0 ? 1 : 0;
    const hbFilterRate = hbTarget > this.handbrakeFilt ? 16 : 12;
    this.handbrakeFilt += (hbTarget - this.handbrakeFilt) * Math.min(1, h * hbFilterRate);
    if (!Number.isFinite(this.handbrakeFilt)) this.handbrakeFilt = 0;

    let throttle = inp.throttle, brake = inp.brake;
    let autopilotSteerTarget: number | null = null;
    if (this.autopilotSpeed > 0) {
      if (S.lastImpact > 2 || inp.brake > 0 || inp.throttle > 0 || Math.abs(inp.steer) > 0.05 || this.engineStalled) {
        this.autopilotSpeed = 0;
      } else {
        const err = this.autopilotSpeed - vForward;
        throttle = Math.max(0, Math.min(1, err * 0.8));
        brake = err < -1 ? 0.3 : 0;
        // Precision straight-line lane-keeping so high-speed map launches stay dead-center on target
        const curYaw = Math.atan2(Zx, Zz);
        let yawErr = this.autopilotYaw - curYaw;
        while (yawErr > Math.PI) yawErr -= Math.PI * 2;
        while (yawErr < -Math.PI) yawErr += Math.PI * 2;
        const dx = F[0] - this.autopilotOriginX;
        const dz = F[2] - this.autopilotOriginZ;
        const latErr = dx * Math.cos(this.autopilotYaw) - dz * Math.sin(this.autopilotYaw);
        autopilotSteerTarget = Math.max(-0.28, Math.min(0.28, yawErr * 1.5 - latErr * 0.14));
      }
    }

    let drive = 0, brakeIn = 0;
    if (this.engineStalled) {
      // Stalled engine: ZERO forward or reverse propulsion, brakes ALWAYS work at 100%!
      drive = 0;
      brakeIn = Math.max(brake, inp.handbrake);
    } else if (this.transmissionMode === 'auto') {
      if (this.gear === 1 && brake > 0.1 && vAbs < 1.5 && vForward < 0.6 && throttle < 0.05) this.gear = -1;
      else if (this.gear === -1 && throttle > 0.1 && vForward > -0.6) this.gear = 1;
      if (this.gear === 1) { drive = throttle; brakeIn = brake; }
      else { drive = -brake; brakeIn = throttle; }
    } else {
      // Semi-Automatic & Full Manual: throttle drives in selected gear (R / N / 1..7), brake ALWAYS brakes!
      brakeIn = brake;
      if (this.manualGear === 0) {
        drive = 0; // Neutral: free rev, zero drive
      } else if (this.manualGear === -1) {
        this.gear = -1;
        drive = -throttle;
      } else {
        this.gear = 1;
        if (this.transmissionMode === 'manual') {
          this.autoGear = this.manualGear;
        }
        drive = throttle;
      }
    }
    const autoHold = !this.lateralSledActive && Math.abs(drive) < 0.02 && vAbs < 0.28 && Math.abs(this.yawRate) < 0.25 && this.autopilotSpeed === 0;

    // ---- Vehicle Fundamentals Steering (Steering by turn radius, Ackermann steering, Counter-steer detection, Steering assist)
    const vSteer = Math.abs(vForward);
    const rackEfficiency = Math.max(0.28, 1 - this.steeringDmg * 0.72);
    const bodyBeta = this.bodyBetaFilt;
    const absBeta = Math.max(Math.abs(bodyBeta), trueAbsBeta);
    const wheelbase = Math.max(2.0, this.profile.frontAxleZ - this.profile.rearAxleZ);
    const trackHalf = this.profile.trackHalf;
    const trackWidth = Math.max(1.2, trackHalf * 2);
    const maxSteerLow = Math.min(0.663, H.maxSteerLowSpeedRad + Math.max(0, H.driftExtraLockRad));
    const minTurnRadius = wheelbase / Math.tan(Math.max(0.25, maxSteerLow));

    // Convert FLEXWEB right-handed (+X left, +yaw CCW/left) to VF (+X right, +yaw CW/right)
    const vxRight = -vBodyLat;
    const vzForward = vForward;
    const yawRateRight = -this.yawRate;
    const rearVxRight = vxRight + yawRateRight * (this.profile.rearAxleZ - this.vehicleCgZ);
    const rearSlideAngleDeg = slideAngleOf(rearVxRight, vzForward);
    const rearCounterSlide = inp.steer * rearVxRight * vzForward > 0 ? rearSlideAngleDeg : 0;
    const counterSteer = this.vfCounterSteer.counterSteerShare(inp.steer, rearCounterSlide, vxRight, vzForward, h);

    const slideAngleDeg = slideAngleOf(vxRight, vzForward);
    const slideRateDeg = (slideAngleDeg - this.vfSlideAngleDeg) * invH;
    this.vfSlideAngleDeg = slideAngleDeg;

    // Drift intent rises at 3.3/s on handbrake (Fixed time step / Drift assist) or throttle slides with assists off
    const assistsOff = !this.tcsEnabled && !this.escEnabled;
    if (this.handbrakeFilt > 0.05) {
      this.vfDriftIntent = moveTowards(this.vfDriftIntent, 1, 3.3 * this.handbrakeFilt * h);
    } else if (assistsOff && drive > 0.25 && slideAngleDeg > 8) {
      this.vfDriftIntent = moveTowards(this.vfDriftIntent, 1, 2.8 * h);
    } else if (slideAngleDeg < 8) {
      this.vfDriftIntent = moveTowards(this.vfDriftIntent, 0, 1.4 * h);
    } else {
      this.vfDriftIntent = moveTowards(this.vfDriftIntent, 0, 0.45 * h);
    }

    const cgHSteer = Math.max(0.38, 0.54 + this.customRideHeight * 1.15);
    const wetGripSteer = Math.max(0.46, 1 - this.wetness * 0.36);
    const peakLatGrip = Math.max(
      0.35,
      this.tireMu * Math.min(H.frontLateralGrip, H.rearLateralGrip) * wetGripSteer * DEFAULT_TIRE_SETTINGS.lateralPeakGrip,
    );
    const peakSlipAngleDeg = DEFAULT_TIRE_SETTINGS.lateralPeakAngleDeg;
    const rolloverThreshold = trackWidth / (2 * Math.max(cgHSteer, 0.25));
    const rollGrip = rolloverThreshold < peakLatGrip ? ROLL_MARGIN * rolloverThreshold : Infinity;
    const rearSlipAngleDeg = Math.max(this.wheels[2].slipAngleDeg, this.wheels[3].slipAngleDeg);
    const steeringHelp = forwardShare(vzForward) * (assistsOff ? 0.35 : 1.0);

    let steerFL = 0, steerFR = 0;
    if (this.steeringLocked) {
      // Steering rack jammed solid — player input can barely flex the bent column (±0.035 rad)
      const jammedTarget = this.steeringLockAngle - inp.steer * 0.035;
      this.steerAngle += (jammedTarget - this.steerAngle) * Math.min(1, 14 * h);
      const effSteerRight = clamp(-this.steerAngle / Math.max(0.25, maxSteerLow), -1, 1);
      ackermannSteer(effSteerRight, minTurnRadius, wheelbase, trackHalf, this.vfAckermannOut);
      steerFL = -this.vfAckermannOut.leftRad;
      steerFR = -this.vfAckermannOut.rightRad;
    } else if (autopilotSteerTarget !== null) {
      const targetRad = clamp(autopilotSteerTarget, -maxSteerLow, maxSteerLow);
      this.steerAngle += clamp(targetRad - this.steerAngle, -H.steerTurnInRate * h, H.steerTurnInRate * h);
      const effSteerRight = clamp(-this.steerAngle / Math.max(0.25, maxSteerLow), -1, 1);
      ackermannSteer(effSteerRight, minTurnRadius, wheelbase, trackHalf, this.vfAckermannOut);
      steerFL = -this.vfAckermannOut.leftRad;
      steerFR = -this.vfAckermannOut.rightRad;
    } else {
      let steerRight = clamp(inp.steer * Math.max(0.55, Math.min(1.6, this.steeringSensitivity)), -1, 1);
      if (steeringHelp > 0) {
        const freeCounterSteer =
          counterSteer * inverseLerp(0.5 * peakSlipAngleDeg, peakSlipAngleDeg, Math.max(rearCounterSlide, slideAngleDeg));
        const limited = this.vfSteerLimit.limit(
          steerRight,
          vxRight,
          vzForward,
          yawRateRight,
          rearSlipAngleDeg,
          peakLatGrip,
          peakSlipAngleDeg,
          minTurnRadius,
          rollGrip,
          this.vfDriftIntent,
          freeCounterSteer,
          h,
        );
        steerRight = fade(steerRight, limited, steeringHelp);
      }
      // Apply crash-damage rack efficiency & bent-column pull bias
      const damagedSteerRight = clamp(steerRight * rackEfficiency - this.steeringBias / Math.max(0.25, maxSteerLow), -1, 1);
      ackermannSteer(damagedSteerRight, minTurnRadius, wheelbase, trackHalf, this.vfAckermannOut);
      let flDegRight = this.vfAckermannOut.leftRad * RAD_TO_DEG;
      let frDegRight = this.vfAckermannOut.rightRad * RAD_TO_DEG;

      // Per-wheel steering limit (Steering assist: limitedSteerAngle)
      if (steeringHelp > 0) {
        const closing = counterSteer * Math.max(0, -slideRateDeg) * COUNTER_STEER_LEAD;
        const wheelStrength = (1 - this.vfDriftIntent) * steeringHelp;
        const csStrength = counterSteer * steeringHelp;
        const flDz = this.wheels[0].hardLocal[2] - this.vehicleCgZ;
        const flDxRight = -this.wheels[0].hardLocal[0];
        const frDz = this.wheels[1].hardLocal[2] - this.vehicleCgZ;
        const frDxRight = -this.wheels[1].hardLocal[0];
        flDegRight = limitedSteerAngle(
          flDegRight,
          peakSlipAngleDeg,
          vxRight + yawRateRight * flDz,
          vzForward - yawRateRight * flDxRight,
          wheelStrength,
          csStrength,
          closing,
        );
        frDegRight = limitedSteerAngle(
          frDegRight,
          peakSlipAngleDeg,
          vxRight + yawRateRight * frDz,
          vzForward - yawRateRight * frDxRight,
          wheelStrength,
          csStrength,
          closing,
        );
      }
      steerFL = -flDegRight * DEG_TO_RAD;
      steerFR = -frDegRight * DEG_TO_RAD;
      this.steerAngle = 0.5 * (steerFL + steerFR);
    }
    if (!Number.isFinite(this.steerAngle)) this.steerAngle = 0;

    // ---- 7-speed transmission, rear-wheel-coupled redline rev-limiter & engine damage power loss
    const gRatio = this.gear === -1 ? GEAR_RATIOS[0] : GEAR_RATIOS[Math.max(0, Math.min(6, this.autoGear - 1))];
    const effectiveRedline = this.baseRedlineRpm * Math.max(0.45, 1 - this.engineDmg * 0.42);
    const gearRedlineOmega = Math.max(25, ((effectiveRedline - 850) / (gRatio * this.drivetrainRpmScale)) * ((2 * Math.PI) / 60));
    const rwL = this.wheels[2];
    const rwR = this.wheels[3];
    const omL = !rwL.detached ? Math.abs(rwL.omega) : -1;
    const omR = !rwR.detached ? Math.abs(rwR.omega) : -1;
    let drivenOmegaNow = Math.abs(vForward) / Math.max(0.25, this.profile.wheelRadius);
    if (omL >= 0 && omR >= 0) {
      drivenOmegaNow = 0.35 * (0.5 * (omL + omR)) + 0.65 * Math.max(omL, omR);
    } else if (omL >= 0) {
      drivenOmegaNow = omL;
    } else if (omR >= 0) {
      drivenOmegaNow = omR;
    }
    const coupledRpmNow = 850 + drivenOmegaNow * (60 / (2 * Math.PI)) * gRatio * this.drivetrainRpmScale;

    // Realistic hard rev-limiter with drift-throttle hold at redline
    let revLimitFactor = 1.0;
    if (coupledRpmNow >= effectiveRedline - 140) {
      revLimitFactor = Math.max(0, (effectiveRedline + 40 - coupledRpmNow) / 180);
      if (drive > 0.45 && absBeta > 0.18 && coupledRpmNow <= effectiveRedline + 60) {
        revLimitFactor = Math.max(0.18, revLimitFactor);
      }
    }

    const rpmNorm = Math.max(0, Math.min(1, (this.engineRpm - 850) / Math.max(1000, effectiveRedline - 850)));
    const torqueCurve = 0.79 + 0.31 * Math.sin(rpmNorm * Math.PI * 0.92);
    const clutchFactor = this.shiftTimer > 0 ? 0.46 : this.shiftKickTimer > 0 ? 1.18 : 1.0;
    let enginePowerFactor = 1.0;
    if (this.engineStalled) {
      enginePowerFactor = 0;
    } else if (this.engineDmg > 0.04) {
      enginePowerFactor = Math.max(0.14, 1 - this.engineDmg * 0.88);
      if (this.engineDmg > 0.35) {
        this.misfirePhase += h * (28 + rpmNorm * 42);
        const misfireDip = Math.sin(this.misfirePhase) > 0.45 ? (1 - this.engineDmg * 0.52) : 1.0;
        enginePowerFactor *= misfireDip;
      }
    }
    const rawDrive = Math.min(
      this.maxDriveForce * Math.max(0.15, enginePowerFactor),
      ((this.enginePower * enginePowerFactor) / Math.max(4.5, Math.abs(vForward))) * torqueCurve * Math.min(1.25, 0.62 + gRatio * 0.22),
    );
    let driveForce = drive * rawDrive * clutchFactor * revLimitFactor;
    if (coupledRpmNow > effectiveRedline + 60 && !this.lateralSledActive) {
      driveForce -= Math.sign(vForward || this.gear) * Math.min(3600, (coupledRpmNow - effectiveRedline) * 4.5);
    }
    // Progressive engine compression braking when lifting throttle in forward gears (balanced to decelerate without lift-off spin)
    if (this.gear === 1 && drive < 0.05 && brakeIn < 0.02 && vForward > 3.0 && !this.lateralSledActive) {
      driveForce -= gRatio * (35 + rpmNorm * 65);
    }
    const massShare = this.totalMass / 4;
    const nomWheelLoad = massShare * 9.81;
    const gs = this.ground;

    // ---- PASS 1: Decoupled Chassis Reference Wheel Suspension, Filtered Damper & Ground Contact
    const wFs = this.wFs;
    const wComp = this.wComp;
    const wArbLoad = this.wArbLoad;
    const wAvx = this.wAvx;
    const wAvy = this.wAvy;
    const wAvz = this.wAvz;
    const wGnx = this.wGnx;
    const wGny = this.wGny;
    const wGnz = this.wGnz;
    const wGmu = this.wGmu;
    const wEffR = this.wEffR;
    wFs.fill(0);
    wComp.fill(0);
    wArbLoad.fill(0);

    const rigidBlend = H.rigidFrameBlend;
    const localBlend = 1 - rigidBlend;
    const suspFiltAlpha = Math.min(1, h * H.suspensionFilterRate);

    let groundedCount = 0;
    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      if (W.detached) {
        // Sleeping detached wheel: zero cost until the car drives into it.
        if (W.detSleeping) {
          const dxW = W.detX - F[0], dzW = W.detZ - F[2];
          const carSpdW = Math.abs(this.speed);
          if (carSpdW > 1.2 && dxW * dxW + dzW * dzW < 6.25 && Math.abs(W.detY - F[1]) < 1.35) {
            W.detSleeping = false; W.detSleepTimer = 0;
            const dW = Math.hypot(dxW, dzW) || 1;
            W.detVx = (dxW / dW) * Math.min(6, carSpdW * 0.5);
            W.detVy = Math.min(2.4, 0.7 + carSpdW * 0.1);
            W.detVz = (dzW / dW) * Math.min(6, carSpdW * 0.5);
          } else {
            W.contact = false; W.load = 0;
            continue;
          }
        }
        // Lightweight rigid-wheel rolling, ground bounce & barrier bounce in world space (zero allocations)
        if (!Number.isFinite(W.detX) || !Number.isFinite(W.detY) || !Number.isFinite(W.detZ)) {
          W.detX = F[0]; W.detY = Math.max(0.5, F[1]); W.detZ = F[2];
          W.detVx = 0; W.detVy = 0; W.detVz = 0;
        }
        W.detVy -= 9.81 * h;
        W.detVx *= 1 - 0.18 * h;
        W.detVz *= 1 - 0.18 * h;
        W.detX += W.detVx * h;
        W.detY += W.detVy * h;
        W.detZ += W.detVz * h;
        if (S.world) {
          S.world.groundAt(W.detX, W.detZ, gs, W.detY);
          const minY = gs.h + W.radius * 0.92;
          if (W.detY < minY) {
            W.detY = minY;
            W.detVy = W.detVy < -0.8 ? -W.detVy * 0.36 : 0;
            W.detVx *= 1 - 0.65 * h;
            W.detVz *= 1 - 0.65 * h;
            const fwdV = W.detVx * Math.sin(W.detYaw) + W.detVz * Math.cos(W.detYaw);
            W.omega = fwdV / Math.max(0.2, W.radius);
            W.shownAngularVelocity = W.omega;
          }
          // Collide detached wheel against nearby barriers/walls so it bounces off cleanly instead of passing through
          const wr = W.radius;
          const bFound = S.world.queryBoxes
            ? S.world.queryBoxes(W.detX - wr, W.detZ - wr, W.detX + wr, W.detZ + wr, this.debrisQueryIds, 8)
            : 0;
          const B = S.world.boxes;
          for (let bi = 0; bi < bFound; bi++) {
            const bIdx = this.debrisQueryIds[bi];
            const o = bIdx * BOX_STRIDE;
            const dy = W.detY - B[o + 1];
            if (Math.abs(dy) > B[o + 4] + wr) continue;
            const rx = W.detX - B[o], rz = W.detZ - B[o + 2];
            const bc = B[o + 6], bs = B[o + 7];
            const lx = rx * bc - rz * bs, lz = rx * bs + rz * bc;
            const ex = B[o + 3] + wr, ez = B[o + 5] + wr;
            const dxPen = ex - Math.abs(lx), dzPen = ez - Math.abs(lz);
            if (dxPen > 0 && dzPen > 0) {
              let nx = 0, nz = 0, pen = 0;
              if (dxPen < dzPen) {
                pen = dxPen;
                const sgn = lx >= 0 ? 1 : -1;
                nx = sgn * bc; nz = -sgn * bs;
              } else {
                pen = dzPen;
                const sgn = lz >= 0 ? 1 : -1;
                nx = sgn * bs; nz = sgn * bc;
              }
              W.detX += nx * pen;
              W.detZ += nz * pen;
              const vn = W.detVx * nx + W.detVz * nz;
              if (vn < 0) {
                W.detVx -= 1.32 * vn * nx;
                W.detVz -= 1.32 * vn * nz;
                W.detYaw = Math.atan2(W.detVx, W.detVz);
              }
            }
          }
        }
        if (S.world) {
          const wr2 = W.radius;
          const cFound = S.world.queryCyls
            ? S.world.queryCyls(W.detX - wr2, W.detZ - wr2, W.detX + wr2, W.detZ + wr2, this.debrisQueryIds, 8)
            : 0;
          const C = S.world.cyls;
          for (let ci = 0; ci < cFound; ci++) {
            const o = this.debrisQueryIds[ci] * CYL_STRIDE;
            if (W.detY + wr2 < C[o + 3] || W.detY - wr2 > C[o + 4]) continue;
            const dx = W.detX - C[o], dz = W.detZ - C[o + 1];
            const rr = C[o + 2] + wr2;
            const d2 = dx * dx + dz * dz;
            if (d2 < rr * rr && d2 > 1e-8) {
              const d = Math.sqrt(d2);
              const nx = dx / d, nz = dz / d;
              W.detX = C[o] + nx * rr;
              W.detZ = C[o + 1] + nz * rr;
              const vn = W.detVx * nx + W.detVz * nz;
              if (vn < 0) {
                W.detVx -= 1.32 * vn * nx;
                W.detVz -= 1.32 * vn * nz;
                W.detYaw = Math.atan2(W.detVx, W.detVz);
              }
            }
          }
          // Sleep once settled on the ground to save CPU.
          S.world.groundAt(W.detX, W.detZ, gs, W.detY);
          const onGroundW = W.detY <= gs.h + W.radius * 0.95;
          const spd2W = W.detVx * W.detVx + W.detVy * W.detVy + W.detVz * W.detVz;
          if (onGroundW && spd2W < 0.04) {
            W.detSleepTimer += h;
            if (W.detSleepTimer > 0.4) {
              W.detVx = 0; W.detVy = 0; W.detVz = 0; W.omega = 0;
              W.detSleeping = true;
            }
          } else {
            W.detSleepTimer = 0;
          }
        }
        W.contact = false;
        W.load = 0;
        W.slip = 0;
        W.slipRatio = 0;
        W.combinedSlip = 0;
        this.wSVelFilt[w] = 0;
        continue;
      }

      // Compute anchor strictly from stiff structural floor longeron nodes (wn[0], wn[2]), excluding soft outer fenders
      const wn = W.nodes, ww = W.weights;
      const i0 = wn[0], i2 = wn[2];
      const wFloorSum = (ww[0] + ww[2]) || 1;
      const wf0 = ww[0] / wFloorSum;
      const wf2 = ww[2] / wFloorSum;
      const axFloor = px[i0] * wf0 + px[i2] * wf2;
      const ayFloor = py[i0] * wf0 + py[i2] * wf2;
      const azFloor = pz[i0] * wf0 + pz[i2] * wf2;
      const vxFloor = vx[i0] * wf0 + vx[i2] * wf2;
      const vyFloor = vy[i0] * wf0 + vy[i2] * wf2;
      const vzFloor = vz[i0] * wf0 + vz[i2] * wf2;

      const rxFloor = R[i0 * 3] * wf0 + R[i2 * 3] * wf2;
      const ryFloor = R[i0 * 3 + 1] * wf0 + R[i2 * 3 + 1] * wf2;
      const rzFloor = R[i0 * 3 + 2] * wf0 + R[i2 * 3 + 2] * wf2;
      const oxF = W.hardLocal[0] - rxFloor;
      const oyF = W.hardLocal[1] - ryFloor;
      const ozF = W.hardLocal[2] - rzFloor;

      const hxLocal = axFloor + Xx * oxF + Yx * oyF + Zx * ozF;
      const hyLocal = ayFloor + Xy * oxF + Yy * oyF + Zy * ozF;
      const hzLocal = azFloor + Xz * oxF + Yz * oyF + Zz * ozF;

      const hlx = W.hardLocal[0], hly = W.hardLocal[1], hlz = W.hardLocal[2];
      const hxRigid = F[0] + Xx * hlx + Yx * hly + Zx * hlz;
      const hyRigid = F[1] + Xy * hlx + Yy * hly + Zy * hlz;
      const hzRigid = F[2] + Xz * hlx + Yz * hly + Zz * hlz;

      const hx = hxRigid * rigidBlend + hxLocal * localBlend;
      const hy = hyRigid * rigidBlend + hyLocal * localBlend;
      const hz = hzRigid * rigidBlend + hzLocal * localBlend;

      // Rigid-chassis kinematic velocity field v_chassis + omega_chassis × r_wheel (eliminates single-node oscillation!)
      const rxW = hlx - this.refRestCentroid[0];
      const rzW = hlz - this.refRestCentroid[2];
      const vRigX = vBodyLat + this.yawRate * rzW;
      const vRigY = vBodyUp + this.pitchRate * rzW + this.rollRate * rxW;
      const vRigZ = vForward - this.yawRate * rxW;
      const rigVx = Xx * vRigX + Yx * vRigY + Zx * vRigZ;
      const rigVy = Xy * vRigX + Yy * vRigY + Zy * vRigZ;
      const rigVz = Xz * vRigX + Yz * vRigY + Zz * vRigZ;
      const avx = rigVx * rigidBlend + vxFloor * localBlend;
      const avy = rigVy * rigidBlend + vyFloor * localBlend;
      const avz = rigVz * rigidBlend + vzFloor * localBlend;

      const wasContact = W.contact;
      W.sPrev = W.s;
      W.contact = false;
      W.load = 0;
      W.steer = (W.front ? (W.left ? steerFL : steerFR) : 0) + W.bentToe;
      // Dynamic caster/camber gain on front turn-in + realistic rear multi-link bump compression negative camber
      const wheelRestLen = W.front ? this.restLen : this.rearRestLen;
      const wheelCompPre = Math.max(0, wheelRestLen - W.s);
      if (W.front) {
        W.camberDyn = (Math.sin(W.steer) * 0.11 - wheelCompPre * 0.18) * (W.left ? 1 : -1);
      } else {
        const rearNegCamber = 0.020 + Math.min(0.065, wheelCompPre * 0.42);
        W.camberDyn = rearNegCamber * (W.left ? -1 : 1);
      }

      if (Yy < 0.25) {
        W.s = Math.min(this.sMax, W.s + 1.35 * h);
        const airInertia = 0.5 * DEFAULT_WHEEL_MASS * W.radius * W.radius;
        W.omega = moveTowards(W.omega, 0, (AIRBORNE_DRAG_TORQUE / airInertia) * h);
        W.shownAngularVelocity = W.omega;
        W.longitudinalGrip = 0;
        W.lateralGrip = 0;
        W.isRolling = false;
        W.isSpinning = false;
        W.hasOwnSpin = true;
        W.isAntiLocked = false;
        W.slipAngleDeg = 0;
        W.slip = 0;
        W.slipRatio = 0;
        W.combinedSlip = 0;
        this.wSVelFilt[w] *= 1 - Math.min(1, h * 15);
        continue;
      }
      if (W.tyreLeaking > 0 && W.tyreFlat < 1) {
        const rollBoost = 1 + Math.min(1.5, Math.abs(W.omega) * 0.04);
        W.tyreFlat = Math.min(1, W.tyreFlat + W.tyreLeaking * rollBoost * h);
      }
      const effRadius = W.radius * (1 - W.tyreFlat * 0.22);
      S.world!.groundAt(hx, hz, gs, hy);
      const t = (hy - gs.h) / Math.max(0.25, Yy);
      let s = t - effRadius;
      if (s > this.sMax) {
        // Smooth hydraulic rebound-damper droop extension + VF airborne coasting (AIRBORNE_DRAG_TORQUE)
        W.s = Math.min(this.sMax, W.s + 1.35 * h);
        const airInertia = 0.5 * DEFAULT_WHEEL_MASS * effRadius * effRadius;
        W.omega = moveTowards(W.omega, 0, (AIRBORNE_DRAG_TORQUE / airInertia) * h);
        W.shownAngularVelocity = W.omega;
        W.longitudinalGrip = 0;
        W.lateralGrip = 0;
        W.isRolling = false;
        W.isSpinning = false;
        W.hasOwnSpin = true;
        W.isAntiLocked = false;
        W.slipAngleDeg = 0;
        W.slip = 0;
        W.slipRatio = 0;
        W.combinedSlip = 0;
        this.wSVelFilt[w] *= 1 - Math.min(1, h * 15);
        continue;
      }
      if (s < 0) s = 0;
      W.s = s;
      W.contact = true;
      groundedCount++;

      // World contact patch coordinates & ground friction (zero-GC for skidmarks, smoke & surface dust)
      W.contactX = hx - Yx * (s + effRadius);
      W.contactY = gs.h;
      W.contactZ = hz - Yz * (s + effRadius);
      W.surfaceMu = gs.mu;
      W.surfaceFx = gs.fx ?? 0;

      // Vehicle Fundamentals Spring and damper (updateSuspension): compression speed from relative body velocity
      const axleSpringK = W.front ? this.springK : this.rearSpringK;
      const axleDampBump = W.front ? this.damperBump : this.rearDamperBump;
      const axleDampReb = W.front ? this.damperRebound : this.rearDamperRebound;
      const axleTravel = Math.max(0.08, wheelRestLen - this.sMin);
      const comp = Math.max(0, wheelRestLen - s);
      const compNorm = Math.min(1.4, comp / axleTravel);
      const progExcess = Math.max(0, compNorm - 0.42);
      const kProgressive = axleSpringK * (1 + (W.front ? 0.52 : 0.68) * progExcess * progExcess);

      let rawCompSpeed = clamp(
        suspensionCompressionSpeed(avx, avy, avz, Yx, Yy, Yz, gs.nx, gs.ny, gs.nz),
        -3.6,
        3.6,
      );
      if (vAbs < 0.5 && Math.abs(rawCompSpeed) < 0.03) rawCompSpeed = 0;
      if (!wasContact) {
        this.wSVelFilt[w] = rawCompSpeed * 0.5;
      } else {
        this.wSVelFilt[w] += (rawCompSpeed - this.wSVelFilt[w]) * suspFiltAlpha;
      }
      const compSpeed = clamp(this.wSVelFilt[w], -3.0, 3.0);
      const dampC = compSpeed > 0 ? axleDampBump : axleDampReb;
      let Fs = Math.max(0, kProgressive * comp + dampC * compSpeed);

      // Progressive bump-stop near full compression (bounds nose dive without bumper clipping or trampoline launch)
      const bsZone = this.sMin + 0.055;
      if (s < bsZone) {
        const bs = bsZone - s;
        const bsRatio = bs / 0.055;
        const bumpDamp = compSpeed > 0 ? compSpeed * 15500 : 0;
        Fs += Math.min(92000, (120000 + 85000 * bsRatio) * bs + bumpDamp);
        if (avy < -5.2) {
          const excessV = Math.min(22, -avy - 5.2);
          if (excessV > 1.2) {
            W.tyreLeaking = Math.max(W.tyreLeaking, 0.38 + excessV * 0.09);
            if (excessV > 8.0) W.tyreFlat = Math.min(1, W.tyreFlat + 0.45);
          }
          const slamForce = excessV * massShare * 18.5;
          if (W.hubNode >= 0) {
            fy[W.hubNode] += slamForce * 0.55;
            vy[W.hubNode] *= 0.82;
          }
          for (let k = 0; k < 4; k++) {
            const ni = wn[k];
            fy[ni] += slamForce * ww[k] * 0.45;
          }
          const slamDmg = Math.min(0.28, excessV * 0.012 * h * 60);
          this.axleDmg[w] = Math.min(1, this.axleDmg[w] + slamDmg);
          if (excessV + 5.2 > S.lastImpact) S.lastImpact = excessV + 5.2;
          if (S.lastImpact > S.peakImpact) S.peakImpact = S.lastImpact;
        }
      }
      if (Fs < 0 || !Number.isFinite(Fs)) Fs = 0;
      else if (Fs > 68000) Fs = 68000;

      wFs[w] = Fs;
      wComp[w] = comp;
      wAvx[w] = avx; wAvy[w] = avy; wAvz[w] = avz;
      wGnx[w] = gs.nx; wGny[w] = gs.ny; wGnz[w] = gs.nz; wGmu[w] = gs.mu;
      wEffR[w] = effRadius;
    }

    // ---- Vehicle Fundamentals Anti-roll bar (applyAntiRoll): F_ar = (x_left - x_right) * k_ar
    // Adds to left suspensionForce and subtracts from right (clamped >= 0) so tire load reflects ARB transfer.
    if (!this.wheels[0].detached && !this.wheels[1].detached) {
      const fArbF = computeAntiRollForce(
        this.wheels[0].contact ? wComp[0] : 0,
        this.wheels[1].contact ? wComp[1] : 0,
        this.frontAntiRoll,
      );
      if (this.wheels[0].contact) wFs[0] = Math.min(68000, Math.max(0, wFs[0] + fArbF));
      if (this.wheels[1].contact) wFs[1] = Math.min(68000, Math.max(0, wFs[1] - fArbF));
      wArbLoad[0] = fArbF;
      wArbLoad[1] = -fArbF;
    }
    if (!this.wheels[2].detached && !this.wheels[3].detached) {
      const fArbR = computeAntiRollForce(
        this.wheels[2].contact ? wComp[2] : 0,
        this.wheels[3].contact ? wComp[3] : 0,
        this.rearAntiRoll,
      );
      if (this.wheels[2].contact) wFs[2] = Math.min(68000, Math.max(0, wFs[2] + fArbR));
      if (this.wheels[3].contact) wFs[3] = Math.min(68000, Math.max(0, wFs[3] - fArbR));
      wArbLoad[2] = fArbR;
      wArbLoad[3] = -fArbR;
    }

    // ---- Roll-Over Initiation & Barrel-Roll Angular Momentum (zero-GC, strictly gated)
    const cgH = Math.max(0.38, 0.54 + this.customRideHeight * 1.15);
    if (Yy > 0.25 && this.autopilotSpeed === 0) {
      const leftGrounded = (this.wheels[0].contact ? 1 : 0) + (this.wheels[2].contact ? 1 : 0);
      const rightGrounded = (this.wheels[1].contact ? 1 : 0) + (this.wheels[3].contact ? 1 : 0);
      const vLateral = bvx * Xx + bvy * Xy + bvz * Xz;
      const vLatAbs = Math.abs(vLateral);
      if (groundedCount >= 1 && groundedCount <= 2 && Math.abs(vForward) > 13.0 && leftGrounded !== rightGrounded) {
        const compDiff = (wComp[0] + wComp[2]) - (wComp[1] + wComp[3]);
        const rampTilt = Math.max(0, 1 - gs.ny);
        if (Math.abs(compDiff) > 0.045 && (rampTilt > 0.012 || vLatAbs > 4.5)) {
          const speedFactor = Math.min(2.2, Math.abs(vForward) * 0.055);
          const rollForce = Math.max(-14500, Math.min(14500, compDiff * 32000 * cgH * speedFactor * (1 + rampTilt * 8.0)));
          this.applyAntiRollForce(0, 1, -rollForce, Yx, Yy, Yz);
          this.applyAntiRollForce(2, 3, -rollForce, Yx, Yy, Yz);
        }
      } else if (vLatAbs > 5.8 && S.lastImpact > 5.5 && (this.leftImpacted || this.rightImpacted)) {
        const tripSign = vLateral > 0 ? 1 : -1;
        const tripMag = Math.min(13500, (vLatAbs - 5.2) * 1850 * cgH * Math.min(1.5, S.lastImpact * 0.1));
        this.applyAntiRollForce(0, 1, tripSign * tripMag, Yx, Yy, Yz);
        this.applyAntiRollForce(2, 3, tripSign * tripMag, Yx, Yy, Yz);
      }
    }

    // ---- Dynamic Longitudinal & Lateral Weight Transfer (ΔFz_long, ΔFz_lat)
    const dFzLongWheel = (this.totalMass * this.longAccelFilt * cgH) / (2 * wheelbase); // + shifts to rear, - shifts to front
    const dFzLatTotal = (this.totalMass * this.latAccelFilt * cgH) / trackWidth;        // + shifts to right (outside in left turn)

    // ---- ESC (Electronic Stability Control): Realistic Wheel-Brake-Only Oversteer Stabilization (no fake understeer cheat)
    this.escActive = false;
    this.tcsActive = false;
    let escBrakeFL = 0, escBrakeFR = 0;
    let escOversteer = 0;
    const hbActiveGlobal = this.handbrakeFilt > 0.05 && Math.abs(vForward) > 2.0;
    if (this.escEnabled && !hbActiveGlobal && this.autopilotSpeed === 0 && !this.lateralSledActive && vForward > 3.5 && groundedCount >= 2 && S.lastImpact < 3.5) {
      const peakGripMu = this.tireMu * Math.min(H.frontLateralGrip, H.rearLateralGrip);
      const physMaxYaw = (peakGripMu * (1 - this.wetness * 0.30) * 9.81) / Math.max(5.5, vForward);
      const targetYaw = Math.max(-physMaxYaw, Math.min(physMaxYaw, (vForward * Math.tan(this.steerAngle)) / wheelbase));
      const yawErr = this.yawRate - targetYaw;
      const oversteerSpin = Math.abs(this.yawRate) > Math.abs(targetYaw) + 0.28 && Math.sign(this.yawRate) === Math.sign(targetYaw);
      const oppositeSpin = Math.sign(this.yawRate) !== Math.sign(targetYaw) && Math.abs(this.yawRate) > 0.30;
      const tailSlide = absBeta > 0.16;
      if (tailSlide || oversteerSpin || oppositeSpin) {
        this.escActive = true;
        escOversteer = Math.min(1.0, Math.max(Math.max(0, Math.abs(yawErr) - 0.24) * 1.25, Math.max(0, absBeta - 0.15) * 2.8));
        const escForce = escOversteer * this.maxBrakeForce * 0.50;
        if (this.yawRate > 0 || bodyBeta < -0.15) escBrakeFR = escForce;
        else escBrakeFL = escForce;
      }
    }

    // ---- PASS 2: Vehicle Fundamentals Tire Model (Tire grip curves, Combined slip & friction circle, Tire force, Wheel spin & inertia)
    let totalLongForce = 0;
    let totalLatForce = 0;
    let bbFx = 0;
    let bbFy = 0;
    let bbFz = 0;
    let bbTauYaw = 0;
    const tire = DEFAULT_TIRE_SETTINGS;
    const hydroLoss = this.wetness > 0.25 ? Math.min(0.24, Math.max(0, (Math.abs(vForward) - 26.0) * 0.0085) * this.wetness) : 0;
    const wetGrip = Math.max(0.46, (1 - this.wetness * 0.36) * (1 - hydroLoss));
    const aeroCoeff = this.telemetry.midRearEngine ? 0.55 : 0.22;
    const aeroDownWheel = (groundedCount >= 2 && Yy > 0.78 && vForward > 10 && S.lastImpact < 3.5)
      ? Math.min(480, aeroCoeff * vForward * vForward * 0.08)
      : 0;
    const drivelineInertiaBase = Math.min(24, 0.20 * gRatio * gRatio * 3.15 * 3.15 * 0.5);

    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      if (!W.contact || W.detached) continue;

      const Fs = wFs[w];
      const effRadius = Math.max(0.18, wEffR[w]);
      const gnx = wGnx[w], gny = wGny[w], gnz = wGnz[w], gmu = wGmu[w];
      const avx = wAvx[w], avy = wAvy[w], avz = wAvz[w];

      // Dynamic longitudinal + lateral weight transfer (Fs already includes Anti-Roll Bar load from PASS 1)
      const latRollShare = W.front ? 0.54 : 0.46;
      const dFzLong = W.front ? -dFzLongWheel : dFzLongWheel;
      const dFzLat = (W.left ? -1 : 1) * dFzLatTotal * latRollShare;
      const rawFzEff = Fs + dFzLong * H.weightTransferFactor + dFzLat * (H.weightTransferFactor * 0.72);
      const FzEff = Math.max(Fs * 0.35, Math.min(Fs * 1.65, rawFzEff));
      W.load = FzEff;
      const aeroWheelShare = W.front ? 0.82 : 1.18;
      const FzTire = Math.min(nomWheelLoad * 2.6, FzEff + aeroDownWheel * aeroWheelShare);

      // Realistic tire load sensitivity (diminishing grip returns under heavy load)
      const loadRatio = FzTire / Math.max(500, nomWheelLoad);
      const loadSensitivity = Math.max(0.76, Math.min(1.08, 1 / (1 + 0.13 * (loadRatio - 1))));

      // Wheel heading projected onto ground plane
      const cs = Math.cos(W.steer), sn = Math.sin(W.steer);
      let fwx = Zx * cs + Xx * sn, fwy = Zy * cs + Xy * sn, fwz = Zz * cs + Xz * sn;
      const dn = fwx * gnx + fwy * gny + fwz * gnz;
      fwx -= dn * gnx; fwy -= dn * gny; fwz -= dn * gnz;
      const fl = Math.sqrt(fwx * fwx + fwy * fwy + fwz * fwz) || 1;
      fwx /= fl; fwy /= fl; fwz /= fl;
      const lx = gny * fwz - gnz * fwy, ly = gnz * fwx - gnx * fwz, lz = gnx * fwy - gny * fwx;
      const vLong = avx * fwx + avy * fwy + avz * fwz;
      const vLat = avx * lx + avy * ly + avz * lz;

      // Base grip, static+dynamic camber, damage/flat multipliers, plus off-road loose-surface boost
      const staticCamberRad = W.front ? this.customFrontCamberRad : this.customRearCamberRad;
      const staticCamberLat = staticCamberRad <= 0
        ? (Math.abs(staticCamberRad) <= 0.078
            ? 1 + Math.min(0.06, Math.abs(staticCamberRad) * 0.82)
            : 1 - Math.min(0.16, (Math.abs(staticCamberRad) - 0.078) * 1.85))
        : 1 - Math.min(0.12, staticCamberRad * 2.1);
      const camberBite = (1 + Math.min(0.05, Math.abs(W.camberDyn) * 0.40)) * staticCamberLat;
      const camberPenalty = 1 - Math.min(0.32, Math.abs(W.bentCamber) * 0.75);
      const flatPenalty = 1 - W.tyreFlat * 0.44;
      const axleGripBias = W.front ? H.frontLateralGrip : H.rearLateralGrip;

      const effGmu = this.looseSurfaceGripBonus > 0 && gmu < 0.99
        ? Math.min(1.08, gmu + (1.0 - gmu) * this.looseSurfaceGripBonus + 0.08 * this.looseSurfaceGripBonus)
        : gmu;
      const effWetGrip = this.looseSurfaceGripBonus > 0
        ? Math.min(1.0, wetGrip + (1 - wetGrip) * this.looseSurfaceGripBonus * 0.80)
        : wetGrip;
      const muEffBase = this.tireMu * effGmu * effWetGrip * camberBite * camberPenalty * flatPenalty;
      const rearHbScale = !W.front && this.handbrakeFilt > 0.005
        ? (1 - this.handbrakeFilt * (1 - H.handbrakeRearGripMultiplier))
        : 1.0;
      // Kinetic rear drift grip release when TCS/ESC assists are OFF so power-slides hold effortlessly
      let rearDriftScale = 1.0;
      if (!W.front && !this.tcsEnabled) {
        const slideFrac = inverseLerp(7, 22, Math.max(W.slipAngleDeg, slideAngleDeg));
        const throttleSlide = drive > 0.18 ? Math.max(slideFrac, W.isSpinning ? 1.0 : Math.abs(inp.steer) > 0.45 && vSteer > 6 ? 0.65 : 0) : slideFrac * 0.5;
        const driftFloor = Math.max(0.52, H.driftRearGripMultiplier * 0.84);
        rearDriftScale = lerp(1.0, driftFloor, throttleSlide);
      }
      // Snow/ice longitudinal bite: tread digs into snow far better than it
      // corners on it, so longitudinal mu sits above the lateral mu the map
      // reports (packed .68->.73, fresh .48->.59, powder .34->.49, ice
      // .13->.22). Lateral grip is untouched, so the car still slides and
      // drifts on snow exactly as before; it can just also accelerate.
      // Bounded to snow/ice fx surfaces: other maps are unchanged.
      const snowLongFactor = (W.surfaceFx === SURFACE_FX_SNOW || W.surfaceFx === SURFACE_FX_ICE) && gmu > 0.01 && gmu < 0.9
        ? (gmu + 0.16 * Math.min(1, (0.85 - gmu) / 0.55) * (gmu < 0.2 ? 0.55 : 1)) / gmu
        : 1;
      const longScale = muEffBase * loadSensitivity * H.longitudinalPeakFactor * snowLongFactor;
      const latScale = muEffBase * loadSensitivity * axleGripBias * Math.min(rearHbScale, rearDriftScale);
      const FmaxLongLoad = FzTire * longScale;
      const FmaxLatLoad = FzTire * latScale;

      // Wheel inertia I = 0.5 * m_wheel * r^2 (Wheel spin and inertia chapter)
      const wheelInertia = 0.5 * DEFAULT_WHEEL_MASS * effRadius * effRadius;
      const drivelineInertia = W.driven ? drivelineInertiaBase : 0;

      // Drive torque & brake torque on this wheel
      const axDmg = this.axleDmg[w];
      let df = 0;
      if (W.driven) {
        const halfShaftFactor = axDmg > 0.78 ? 0 : Math.max(0.15, 1 - axDmg * 0.88);
        df = driveForce * 0.5 * halfShaftFactor;
        if (this.tcsEnabled && !hbActiveGlobal && Math.abs(drive) > 0.08) {
          const excessSlip = Math.max(0, Math.abs(W.slip) - 0.07) * 1.65 + Math.max(0, absBeta - 0.07) * 1.15;
          const latMargin = Math.max(0.18, 1 - excessSlip);
          const tractionCap = FmaxLongLoad * tire.longitudinalPeakGrip * 0.92 * latMargin;
          if (Math.abs(df) > tractionCap) {
            this.tcsActive = true;
            df = Math.sign(df) * tractionCap;
          }
          if (Math.abs(W.slipRatio) > tire.longitudinalPeakSlip * 0.85) {
            this.tcsActive = true;
            df *= Math.max(0.08, 1 - (Math.abs(W.slipRatio) - tire.longitudinalPeakSlip * 0.85) * 4.0);
          }
        }
        if (escOversteer > 0.02 && Math.abs(drive) > 0.08) {
          df *= Math.max(0.45, 1 - escOversteer * 0.55);
        }
      }
      const driveTorque = df * effRadius;

      const brakeBias = W.front ? 0.62 : 0.38;
      if (w === 0) {
        this.absActive = this.absEnabled && brakeIn > 0.35 && Math.abs(vForward) > 3.5 && !autoHold && inp.handbrake === 0;
        if (this.absActive) this.absPhase += h * 88;
      }
      const escBrk = w === 0 ? escBrakeFL : w === 1 ? escBrakeFR : 0;
      let footBrakeTorque = (brakeIn * this.maxBrakeForce * brakeBias + escBrk) * effRadius;
      const handbrakeTorque = !W.front && this.handbrakeFilt > 0.005
        ? this.handbrakeFilt * Math.max(FmaxLongLoad * 1.55, this.maxBrakeForce * 0.85) * effRadius
        : 0;
      W.isAntiLocked = this.absEnabled && brakeIn > 0.1 && !autoHold && handbrakeTorque <= footBrakeTorque;
      if (W.isAntiLocked && this.absActive) {
        // ABS holds the wheel near its peak longitudinal grip without locking up
        const absCapTorque = tire.longitudinalPeakGrip * FmaxLongLoad * effRadius * (0.94 + 0.06 * Math.sin(this.absPhase));
        if (footBrakeTorque > absCapTorque) footBrakeTorque = absCapTorque;
      }
      const brakeTorque = autoHold ? this.maxBrakeForce * effRadius : Math.max(footBrakeTorque, handbrakeTorque);
      const isBraking = brakeTorque > 0 || autoHold;

      // ---- 1. updateGrip (Tire grip curves, Slip ratio, Slip angle, Parked car jitter, Combined slip)
      const slipSpeed = W.omega * effRadius - vLong;
      const absFwd = Math.abs(vLong);
      const rawSlipRatio = absFwd > 0 ? clamp(slipSpeed / absFwd, -1, 1) : Math.sign(slipSpeed);
      const slipAngleRad = Math.atan2(Math.abs(vLat), absFwd);
      W.slipAngleDeg = slipAngleRad * RAD_TO_DEG;
      W.slip = Math.atan2(vLat, Math.max(absFwd, 0.5));

      const isHolding = (isBraking && absFwd < HOLD_SPEED) || autoHold;
      const isLocked = isBraking && W.omega === 0 && !W.isAntiLocked;

      // updateSpinning (Wheel spin and inertia: When a wheel breaks loose)
      const peakTorque = tire.longitudinalPeakGrip * FmaxLongLoad * effRadius;
      const absDriveTorque = Math.abs(driveTorque);
      const overloadMult = !this.tcsEnabled
        ? (Math.abs(inp.steer) > 0.35 || slideAngleDeg > 8 ? 0.68 : 0.86)
        : SPIN_OVERLOAD;
      const isOverloaded = W.driven && !this.tcsEnabled && absDriveTorque > overloadMult * peakTorque;
      const isLoose = W.hasOwnSpin && W.driven
        && (absDriveTorque > peakTorque * (!this.tcsEnabled ? 0.72 : 1.0)
          || Math.abs(slipSpeed) > Math.max(tire.longitudinalPeakSlip * absFwd, MIN_SPIN_SPEED));
      W.isSpinning = !isHolding && !isLocked && (isOverloaded || isLoose);
      W.isRolling = !isHolding && !isLocked && !W.isSpinning;

      const isAntiLockActive = W.isAntiLocked && this.absActive;
      const gripSlip = W.isRolling
        ? (isAntiLockActive ? tire.longitudinalPeakSlip : Math.min(Math.abs(rawSlipRatio), tire.longitudinalPeakSlip))
        : Math.abs(rawSlipRatio);
      let longitudinalTarget = tire.longitudinal.evaluate(gripSlip);
      let lateralTarget = tire.lateral.evaluate(slipAngleRad / (0.5 * Math.PI));

      if (!isHolding && (isLocked || W.isSpinning)) {
        const longitudinalSlip = W.isSpinning && absFwd > 0 ? Math.abs(slipSpeed) / absFwd : Math.abs(rawSlipRatio);
        const rollingLateral = lateralTarget;
        combineSlip(tire, slipAngleRad, longitudinalSlip, longitudinalTarget, lateralTarget, this.vfCombinedOut);
        longitudinalTarget = this.vfCombinedOut.longitudinal;
        lateralTarget = this.vfCombinedOut.lateral;
        if (W.isSpinning && !isLocked && this.tcsEnabled) {
          lateralTarget = lerp(lateralTarget, rollingLateral, this.vfDriftIntent * 0.35);
        }
      }

      longitudinalTarget *= Math.sign(rawSlipRatio);
      lateralTarget *= -Math.sign(vLat);
      if (isHolding) longitudinalTarget = -Math.sign(vLong);

      // Relaxation: force follows target over the distance the tire slips (Tire force: Relaxation)
      if (autoHold && absFwd < 0.06 && Math.abs(vLat) < 0.06) {
        // Dead-still parked guard: prevent soft-body micro-vibration from exciting grip sign flips
        W.longitudinalGrip *= 0.8;
        W.lateralGrip *= 0.8;
      } else {
        W.longitudinalGrip = lerp(W.longitudinalGrip, longitudinalTarget, (Math.abs(slipSpeed) * h) / tire.longitudinalRelaxationLength);
        W.lateralGrip = lerp(W.lateralGrip, lateralTarget, (Math.abs(vLat) * h) / tire.lateralRelaxationLength);
      }

      // ---- 2. limitByWheelTorque (Tire force: The torque limit)
      // For a rolling wheel, I*|omega - v/r|/dt equals driveTorque directly — using driveTorque avoids
      // amplifying soft-body node elastic micro-velocities by 1/h (~400x) into random chassis jitter!
      if (!isHolding) {
        const effInertia = W.isSpinning ? wheelInertia + drivelineInertia : wheelInertia;
        const spinTorque = W.isSpinning
          ? Math.min(peakTorque * 1.5, (effInertia * Math.abs(W.omega - vLong / effRadius)) / h)
          : absDriveTorque;
        const wheelTorque = Math.max(spinTorque, brakeTorque);
        const maxGrip = FmaxLongLoad > 1 ? wheelTorque / effRadius / FmaxLongLoad : 0;
        W.longitudinalGrip = clamp(W.longitudinalGrip, -maxGrip, maxGrip);
      }

      // ---- 3. applyFrictionCircle & SlipSearch read-back (Combined slip and friction circle, Parked car jitter)
      if (W.isRolling && W.isAntiLocked) {
        const normLong = W.longitudinalGrip / tire.longitudinalPeakGrip;
        const normLat = W.lateralGrip / tire.lateralPeakGrip;
        const combined = Math.sqrt(normLong * normLong + normLat * normLat);
        if (combined > 1) {
          W.longitudinalGrip /= combined;
          W.lateralGrip /= combined;
        }
      }
      if (W.isRolling) {
        W.slipRatio = tire.longitudinalSlipSearch.slipAtGrip(Math.abs(W.longitudinalGrip)) * Math.sign(W.longitudinalGrip);
      } else {
        W.slipRatio = rawSlipRatio;
      }

      // ---- 4. Tire forces + rolling resistance (Tire force)
      const rollingResistance = -tire.rollingResistance * FzTire * clamp(vLong / ROLLING_RESISTANCE_SPEED, -1, 1);
      let Fx = W.longitudinalGrip * FmaxLongLoad + rollingResistance;
      let Fy = W.lateralGrip * FmaxLatLoad;

      // Authentic loose-surface rolling drag (deep snow drags tires more than asphalt)
      if (gmu < 0.78 && absFwd > 0.35) {
        // Snow/ice get a bounded, sink-like drag instead of the legacy
        // formula, whose looseFactor grows without bound as mu drops: it
        // reached crr 0.112 in powder and 0.155 on ice, i.e. more drag on
        // all four wheels than the rear axle could ever pull against
        // (traction ~0.135*W in powder, ~0.052*W on ice) — the car simply
        // could not accelerate. Snow drag now tracks depth (packed ~0.014,
        // fresh ~0.032, powder ~0.045) and firm ice barely drags (0.004),
        // while other generic surfaces keep the legacy drag.
        const crrLoose = W.surfaceFx === SURFACE_FX_ICE
          ? 0.004
          : W.surfaceFx === SURFACE_FX_SNOW
            ? (0.005 + 0.09 * Math.max(0, 0.78 - gmu)) * (1 - this.looseSurfaceGripBonus * 0.35)
            : (0.022 + 0.045 * ((0.78 - gmu) / 0.22)) * (1 - this.looseSurfaceGripBonus * 0.35);
        Fx -= Math.sign(vLong) * FzTire * crrLoose;
      }

      // Substep velocity-flip guard for soft-body nodes at standstill / holding
      const latCancel = massShare * Math.abs(vLat) * invH * 0.5;
      const longCancel = massShare * absFwd * invH * 0.5;
      if (Math.abs(Fy) > latCancel) Fy = Math.sign(Fy) * latCancel;
      if ((isHolding || Math.abs(drive) < 0.05) && Fx * vLong < 0 && Math.abs(Fx) > longCancel) {
        Fx = Math.sign(Fx) * longCancel;
      }
      if (this.lateralSledActive) {
        Fx = 0;
        Fy *= 0.03;
      }

      // ---- 5. Wheel spin update (Wheel spin and inertia: simulate)
      const totalInertia = wheelInertia + drivelineInertia;
      if (autoHold) {
        W.omega = 0;
        W.hasOwnSpin = false;
        W.shownAngularVelocity = 0;
      } else if (this.lateralSledActive) {
        W.omega = moveTowards(W.omega, 0, (AIRBORNE_DRAG_TORQUE / wheelInertia) * h);
        W.hasOwnSpin = true;
        W.shownAngularVelocity = W.omega;
      } else {
        if (!W.isSpinning) {
          // Rolls with the ground; only this step's drive torque turns it faster.
          W.omega = vLong / effRadius + (driveTorque / wheelInertia) * h;
        } else {
          // Own spin, from where it was last seen turning.
          let spin = W.hasOwnSpin ? W.omega : W.shownAngularVelocity;
          spin += ((driveTorque - W.longitudinalGrip * FmaxLongLoad * effRadius) / totalInertia) * h;
          const spinBrake = this.tcsEnabled && W.driven ? Math.max(0, Math.abs(driveTorque) * 0.75) : 0;
          W.omega = moveTowards(spin, vLong / effRadius, (spinBrake / totalInertia) * h);
        }
        W.hasOwnSpin = W.isSpinning;

        // Brake last: can stop the wheel to 0 exactly (locking it) but never spin it backwards.
        const brkInertia = W.hasOwnSpin ? totalInertia : wheelInertia;
        W.omega = moveTowards(W.omega, 0, (brakeTorque / brkInertia) * h);

        // Redline cap on driven wheels
        const maxSpin = Math.max(Math.abs(vLong / effRadius) + 32, gearRedlineOmega * 1.04);
        W.omega = clamp(W.omega, -maxSpin, maxSpin);
        if (!Number.isFinite(W.omega)) W.omega = 0;

        // On screen a rolling wheel turns with the slip it shows, not one step's drive torque.
        W.shownAngularVelocity = W.isRolling
          ? (vLong + W.slipRatio * absFwd) / effRadius
          : W.omega;
      }

      // Combined normalized slip intensity for tire smoke, wet spray, skidmarks & tire screech audio
      const normLatSlip = slipAngleRad / Math.max(0.08, tire.lateralPeakAngleRad * 2.2);
      const normLongSlip = Math.abs(W.slipRatio) / Math.max(0.12, tire.longitudinalPeakSlip * 2.2);
      W.combinedSlip = Math.min(1.6, Math.sqrt(normLatSlip * normLatSlip + normLongSlip * normLongSlip));

      totalLongForce += Fx * cs - Fy * sn;
      totalLatForce += Fy * cs + Fx * sn;

      // Apply local suspension share to floor longerons and accumulate exact rigid-chassis wrench
      // at real axle hardpoints (r_wheel × F_wheel) so front cornering & rear slip generate full yaw torque.
      const wn = W.nodes, ww = W.weights;
      const floorSum = (ww[0] + ww[2]) || 1;
      const wf0 = ww[0] / floorSum;
      const wf2 = ww[2] / floorSum;
      const impactTireScale = S.lastImpact > 4.0 ? Math.max(0.25, 1 - (S.lastImpact - 4.0) * 0.08) : 1.0;
      const Fhx = (fwx * Fx + lx * Fy) * impactTireScale;
      const Fhy = (fwy * Fx + ly * Fy) * impactTireScale;
      const Fhz = (fwz * Fx + lz * Fy) * impactTireScale;
      const normalForce = Fs * uprightPart(Yy, Yx * gnx + Yy * gny + Yz * gnz, gny);
      const Fvx = gnx * normalForce, Fvy = gny * normalForce, Fvz = gnz * normalForce;

      const bbShare = H.chassisBackboneForceShare;
      const locShare = 1 - bbShare;
      const i0 = wn[0], i1 = wn[1], i2 = wn[2], i3 = wn[3];
      fx[i0] += Fhx * wf0 * locShare + Fvx * wf0 * 0.85;
      fy[i0] += Fhy * wf0 * locShare + Fvy * wf0 * 0.85;
      fz[i0] += Fhz * wf0 * locShare + Fvz * wf0 * 0.85;
      fx[i2] += Fhx * wf2 * locShare + Fvx * wf2 * 0.85;
      fy[i2] += Fhy * wf2 * locShare + Fvy * wf2 * 0.85;
      fz[i2] += Fhz * wf2 * locShare + Fvz * wf2 * 0.85;

      const fLocX = Fhx * Xx + Fhy * Xy + Fhz * Xz;
      const fLocZ = Fhx * Zx + Fhy * Zy + Fhz * Zz;
      const rxArm = W.hardLocal[0] - this.bodyCgX;
      const rzArm = W.hardLocal[2] - this.vehicleCgZ;
      bbFx += Fhx * bbShare;
      bbFy += Fhy * bbShare;
      bbFz += Fhz * bbShare;
      const cleanDriving = S.lastImpact < 2.2 && Yy > 0.78 && groundedCount >= 3;
      const highSpdYawScale = vSteer > 22.0 ? Math.max(0.0, 1 - (vSteer - 22.0) / 18.0) : 1.0;
      const bbYawShare = cleanDriving ? (bbShare + (this.yawInertiaComp - 1.0) * highSpdYawScale) : bbShare * 0.55;
      bbTauYaw += bbYawShare * (rzArm * fLocX - rxArm * fLocZ);

      const midSum = (ww[1] + ww[3]) || 1;
      const wm1 = (ww[1] / midSum) * 0.15;
      const wm3 = (ww[3] / midSum) * 0.15;
      fx[i1] += Fvx * wm1; fy[i1] += Fvy * wm1; fz[i1] += Fvz * wm1;
      fx[i3] += Fvx * wm3; fy[i3] += Fvy * wm3; fz[i3] += Fvz * wm3;
    }

    if (groundedCount > 0) {
      const invBodyMass = 1 / this.bodyMassSum;
      const alphaYawBB = Math.max(-14, Math.min(14, bbTauYaw / this.bodyYawInertia));
      const list = this.bodyNodeList;
      for (let k = 0; k < list.length; k++) {
        const i = list[k];
        const m = S.mass[i];
        const mShare = m * invBodyMass;
        const dx = R[i * 3] - this.bodyCgX;
        const dz = R[i * 3 + 2] - this.bodyCgZ;
        const rotLat = alphaYawBB * m * dz;
        const rotLong = -alphaYawBB * m * dx;
        fx[i] += bbFx * mShare + Xx * rotLat + Zx * rotLong;
        fy[i] += bbFy * mShare + Xy * rotLat + Zy * rotLong;
        fz[i] += bbFz * mShare + Xz * rotLat + Zz * rotLong;
      }
    }

    // ---- Anti-Dive & Anti-Squat Pitch/Roll Suspension Couple (realistic dive/squat & crisp drift body roll)
    if (groundedCount >= 2 && Yy > 0.72 && !this.lateralSledActive) {
      const pitchCouple = Math.max(-440, Math.min(1650, (totalLongForce * cgH) / wheelbase));
      const rollCouple = Math.max(-1650, Math.min(1650, totalLatForce * 0.16));
      if (Math.abs(pitchCouple) > 25 || Math.abs(rollCouple) > 25) {
        for (let w = 0; w < 4; w++) {
          const W = this.wheels[w];
          if (!W.contact || W.detached) continue;
          const fPitch = W.front
            ? (pitchCouple < 0 ? pitchCouple * 0.45 : pitchCouple * 0.85)
            : (pitchCouple < 0 ? -pitchCouple * 0.28 : -pitchCouple * 0.75);
          const fRoll = W.left ? rollCouple : -rollCouple;
          const fVert = fPitch + fRoll;
          const wn = W.nodes, ww = W.weights;
          for (let k = 0; k < 4; k++) {
            const i = wn[k], q = ww[k];
            fx[i] += Yx * fVert * q;
            fy[i] += Yy * fVert * q;
            fz[i] += Yz * fVert * q;
          }
        }
      }
    }

    // ---- Continuous Driving Yaw-Rate Damping (zero-GC, highway cruise stability without blocking spins/360s)
    if (groundedCount >= 2 && Yy > 0.72 && !this.lateralSledActive && S.lastImpact < 3.5 && this.autopilotSpeed === 0) {
      const straightCruise = Math.abs(inp.steer) < 0.06 && absBeta < 0.06 && !hbActiveGlobal && Math.abs(this.yawRate) < 0.25;
      const baseDampRate = straightCruise ? H.yawDamping : 0.025;
      const highSpdAeroDamp =
        vSteer > 34.0 && !hbActiveGlobal && absBeta < 0.30
          ? Math.min(1.0, (vSteer - 34.0) / 30.0) * 520
          : 0;
      let tauYaw = -(baseDampRate * 260 + highSpdAeroDamp) * this.yawRate;

      if (Math.abs(this.yawRate) > 3.5) {
        tauYaw -= H.overRotationDamping * 120 * (this.yawRate - Math.sign(this.yawRate) * 3.5);
      }

      const list = this.bodyNodeList;
      if (Math.abs(tauYaw) > 1.0) {
        const torqueScale = tauYaw / this.bodyYawInertia;
        for (let k = 0; k < list.length; k++) {
          const i = list[k];
          const m = S.mass[i];
          const dx = R[i * 3] - this.bodyCgX;
          const dz = R[i * 3 + 2] - this.bodyCgZ;
          const rotLat = torqueScale * m * dz;
          const rotLong = -torqueScale * m * dx;
          fx[i] += Xx * rotLat + Zx * rotLong;
          fy[i] += Xy * rotLat + Zy * rotLong;
          fz[i] += Xz * rotLat + Zz * rotLong;
        }
      }

      const maxYawAllowed = vSteer < 5.0 ? H.maxYawRate * 1.25 : H.maxYawRate;
      if (Math.abs(this.yawRate) > maxYawAllowed) {
        const excessW = this.yawRate - Math.sign(this.yawRate) * maxYawAllowed;
        const clampStep = excessW * Math.min(0.45, h * 36);
        for (let k = 0; k < list.length; k++) {
          const i = list[k];
          const dx = R[i * 3] - this.bodyCgX;
          const dz = R[i * 3 + 2] - this.bodyCgZ;
          vx[i] -= (Xx * dz - Zx * dx) * clampStep;
          vy[i] -= (Xy * dz - Zy * dx) * clampStep;
          vz[i] -= (Xz * dz - Zz * dx) * clampStep;
        }
        this.yawRate -= clampStep;
      }
    }

    // Horizontal aerodynamic drag + high-speed downforce stability (including custom body kit & spoiler aero)
    const drag = 0.42 / this.totalMass;
    const vHoriz = Math.sqrt(bvx * bvx + bvz * bvz);
    const customAeroDown = this.customAeroDownforceCoef > 0 ? this.customAeroDownforceCoef * vHoriz * vHoriz * 1.65 : 0;
    if (vHoriz > 1 || aeroDownWheel > 50 || customAeroDown > 20) {
      const list = this.bodyNodeList;
      const invBodyMass = 1 / this.bodyMassSum;
      const aeroDownTotal = (aeroDownWheel > 50 ? aeroDownWheel * 1.4 : 0) + customAeroDown;
      for (let k = 0; k < list.length; k++) {
        const i = list[k];
        if (vHoriz > 1) {
          const m = S.mass[i] * drag * vHoriz;
          fx[i] -= m * vx[i];
          fz[i] -= m * vz[i];
        }
        if (aeroDownTotal > 0) {
          fy[i] -= S.mass[i] * invBodyMass * aeroDownTotal;
        }
      }
    }

    // Zero-allocation anti-jelly sheet-metal & bumper settling damper (preserves rigid omega x r rotation!)
    {
      const hoodDetached = this.parts[0].state === 'detached';
      const bfDetached = this.parts[2].state === 'detached';
      const brDetached = this.parts[3].state === 'detached';
      const activeImpact = S.lastImpact > 1.8;
      const grp = S.group;
      const refCx = this.refRestCentroid[0], refCz = this.refRestCentroid[2];
      for (let i = 0; i < S.nodeCount; i++) {
        const g = grp[i];
        let kDamp = 0;
        if (g === DeformGroup.Hood && !hoodDetached) {
          kDamp = activeImpact ? 11.0 : 34.0;
        } else if (g === DeformGroup.BumperF && !bfDetached) {
          kDamp = activeImpact ? 12.5 : 24.0;
        } else if (g === DeformGroup.BumperR && !brDetached) {
          kDamp = activeImpact ? 12.5 : 24.0;
        }
        if (kDamp > 0) {
          const rxN = R[i * 3] - refCx;
          const rzN = R[i * 3 + 2] - refCz;
          const vLocX = vBodyLat + this.yawRate * rzN;
          const vLocY = vBodyUp + this.pitchRate * rzN + this.rollRate * rxN;
          const vLocZ = vForward - this.yawRate * rxN;
          const tvx = Xx * vLocX + Yx * vLocY + Zx * vLocZ;
          const tvy = Xy * vLocX + Yy * vLocY + Zy * vLocZ;
          const tvz = Xz * vLocX + Yz * vLocY + Zz * vLocZ;
          const rvx = vx[i] - tvx;
          const rvy = vy[i] - tvy;
          const rvz = vz[i] - tvz;
          if (!activeImpact && g === DeformGroup.Hood && rvx * rvx + rvy * rvy + rvz * rvz < 0.04) {
            // Crisp micro-vibration deadband once impact ends so hood rests still relative to turning chassis
            vx[i] = tvx + rvx * 0.55;
            vy[i] = tvy + rvy * 0.55;
            vz[i] = tvz + rvz * 0.55;
          } else {
            const m = S.mass[i] * kDamp;
            fx[i] -= m * rvx;
            fy[i] -= m * rvy;
            fz[i] -= m * rvz;
          }
        }
      }
    }

    // Post-crash stability fixes (tail-up settling & post-wreck yaw-rate settling)
    if (S.peakImpact > 2.0 && !this.lateralSledActive) {
      const R = this.restLocal;
      const list = this.bodyNodeList;
      if (this.frontImpacted && Zy < -0.10 && vHoriz < 7.5) {
        const pitchSeverity = Math.min(1, (-Zy - 0.10) * 3.5);
        for (let k = 0; k < list.length; k++) {
          const i = list[k];
          const lz = R[i * 3 + 2];
          if (lz < 0) {
            const m = S.mass[i];
            fy[i] -= m * (6.5 + 14.0 * pitchSeverity);
            if (vy[i] > 0) fy[i] -= m * vy[i] * 14.0;
          }
        }
      }
      const heavyImpactNow = S.lastImpact > 4.5;
      const calmStabilize = (this.engineBroken || vHoriz < 4.5) && Math.abs(inp.steer) < 0.12 && !hbActiveGlobal && absBeta < 0.18;
      if (heavyImpactNow || calmStabilize) {
        const rFL = this.refNodes[0], rFR = this.refNodes[1], rRL = this.refNodes[2], rRR = this.refNodes[3];
        const fvx = (vx[rFL] + vx[rFR]) * 0.5, fvz = (vz[rFL] + vz[rFR]) * 0.5;
        const rvx = (vx[rRL] + vx[rRR]) * 0.5, rvz = (vz[rRL] + vz[rRR]) * 0.5;
        const vLatFront = fvx * Xx + fvz * Xz;
        const vLatRear = rvx * Xx + rvz * Xz;
        const wb = Math.max(1.8, this.profile.frontAxleZ - this.profile.rearAxleZ);
        const yawRate = (vLatFront - vLatRear) / wb;
        if ((heavyImpactNow && Math.abs(yawRate) > 1.6) || (calmStabilize && Math.abs(yawRate) > 0.25)) {
          const dampK = Math.min(6.5, 2.8 + Math.abs(yawRate) * 1.4);
          for (let k = 0; k < list.length; k++) {
            const i = list[k];
            const lz = R[i * 3 + 2];
            const fLat = -S.mass[i] * yawRate * lz * dampK;
            fx[i] += Xx * fLat;
            fz[i] += Xz * fLat;
          }
        }
      }
    }

    // Anti-wiggle panel seat stabilization & momentum-conserving reaction (preserves rigid omega x r velocity!)
    {
      const ox = F[0], oy = F[1], oz = F[2];
      const R = this.restLocal;
      const refCx = this.refRestCentroid[0], refCz = this.refRestCentroid[2];
      if (!this.frontImpacted && S.lastImpact > 4.5) {
        const frontZoneZ = this.profile.frontAxleZ + 0.15;
        for (let i = 0; i < S.nodeCount; i++) {
          if (!S.cObstacle[i]) continue;
          const g = S.group[i];
          if (g === DeformGroup.Hood || g === DeformGroup.BumperF || (g === NODE_BODY && R[i * 3 + 2] > frontZoneZ)) {
            this.frontImpacted = true;
            break;
          }
        }
      }

      for (let pIdx = 0; pIdx < this.parts.length; pIdx++) {
        const part = this.parts[pIdx];
        if (part.state !== 'attached') continue;
        const grp = part.group;
        const isRear = grp === DeformGroup.Trunk || grp === DeformGroup.BumperR;
        const isHood = grp === DeformGroup.Hood;
        if (isHood) {
          // Never fight or slow down the hood while a frontal crash is in progress (prevents hood lag!)
          if (this.frontImpacted && S.lastImpact > 1.2) continue;
        } else if (!isRear) {
          if (S.lastImpact >= 3.5) continue;
          const z = grp === DeformGroup.BumperF ? Zone.Bumper : Zone.Fender;
          if (S.zoneDamage[z] > 0.008) continue;
        }
        const pairedSide = grp === DeformGroup.DoorL ? DeformGroup.SideL : grp === DeformGroup.DoorR ? DeformGroup.SideR : -1;
        let directHit = false;
        for (let i = 0; i < S.nodeCount; i++) {
          if ((S.group[i] === grp || S.group[i] === pairedSide) && S.cObstacle[i]) { directHit = true; break; }
        }
        if (directHit) continue;

        const kSeat = isRear ? 18000 : isHood ? 14000 : 16000;
        const cSeat = isRear ? 210 : isHood ? 160 : 185;
        const hasCrashed = S.peakImpact > 4.8 || (isHood && this.frontImpacted);
        const postCrashDamp = isHood ? 18 : 32;
        const maxSeatF = hasCrashed ? 280 : 520;
        let sumFx = 0, sumFy = 0, sumFz = 0;
        for (let i = 0; i < S.nodeCount; i++) {
          if (S.group[i] !== grp) continue;
          const lx = R[i * 3], ly = R[i * 3 + 1], lz = R[i * 3 + 2];
          const rxN = lx - refCx;
          const rzN = lz - refCz;
          const vLocX = vBodyLat + this.yawRate * rzN;
          const vLocY = vBodyUp + this.pitchRate * rzN + this.rollRate * rxN;
          const vLocZ = vForward - this.yawRate * rxN;
          const tvx = Xx * vLocX + Yx * vLocY + Zx * vLocZ;
          const tvy = Xy * vLocX + Yy * vLocY + Zy * vLocZ;
          const tvz = Xz * vLocX + Yz * vLocY + Zz * vLocZ;
          let dfx: number, dfy: number, dfz: number;
          if (hasCrashed) {
            dfx = -(vx[i] - tvx) * postCrashDamp;
            dfy = -(vy[i] - tvy) * postCrashDamp;
            dfz = -(vz[i] - tvz) * postCrashDamp;
          } else {
            const tx = ox + Xx * lx + Yx * ly + Zx * lz;
            const ty = oy + Xy * lx + Yy * ly + Zy * lz;
            const tz = oz + Xz * lx + Yz * ly + Zz * lz;
            dfx = (tx - px[i]) * kSeat - (vx[i] - tvx) * cSeat;
            dfy = (ty - py[i]) * kSeat - (vy[i] - tvy) * cSeat;
            dfz = (tz - pz[i]) * kSeat - (vz[i] - tvz) * cSeat;
          }
          if (dfx > maxSeatF) dfx = maxSeatF; else if (dfx < -maxSeatF) dfx = -maxSeatF;
          if (dfy > maxSeatF) dfy = maxSeatF; else if (dfy < -maxSeatF) dfy = -maxSeatF;
          if (dfz > maxSeatF) dfz = maxSeatF; else if (dfz < -maxSeatF) dfz = -maxSeatF;
          fx[i] += dfx; fy[i] += dfy; fz[i] += dfz;
          sumFx += dfx; sumFy += dfy; sumFz += dfz;
        }
        const invRef = 0.25;
        for (let r = 0; r < 4; r++) {
          const ri = this.refNodes[r];
          fx[ri] -= sumFx * invRef;
          fy[ri] -= sumFy * invRef;
          fz[ri] -= sumFz * invRef;
        }
      }
    }

    // Hood frontal crash response: V-fold buckle ONLY during significant (>48 km/h) active impact + aerodynamic wind lift when unlatched!
    if (this.frontImpacted) {
      const hoodPart = this.parts[0];
      const hoodUnlatched = hoodPart.state === 'unlatched';
      const hoodDetached = hoodPart.state === 'detached';
      if (!hoodDetached) {
        const ox = F[0], oy = F[1], oz = F[2];
        const R = this.restLocal;
        const aeroWind = vForward > 3.0 ? Math.min(340, vForward * vForward * 0.42) : 0;
        for (let c = 0; c < this.hoodColumns.length; c++) {
          const col = this.hoodColumns[c];
          let len = 0;
          for (let r = 0; r + 1 < col.length; r++) {
            const a = col[r], b = col[r + 1];
            const dx = px[b] - px[a], dy = py[b] - py[a], dz = pz[b] - pz[a];
            len += Math.sqrt(dx * dx + dy * dy + dz * dz);
          }
          const chord = Math.sqrt((px[col[4]] - px[col[0]]) ** 2 + (py[col[4]] - py[col[0]]) ** 2 + (pz[col[4]] - pz[col[0]]) ** 2);
          const kappa = 1 - chord / this.hoodColumnRest[c];
          // Apply V-fold upward buckle ONLY during an active frontal impact (never continuously after the crash!)
          if (S.lastImpact > 3.5 && kappa > 0.065 && len > 0) {
            const f = Math.min(1, (kappa - 0.065) * 5.2) * 2600;
            fx[col[1]] += Yx * f * 0.6; fy[col[1]] += Yy * f * 0.6; fz[col[1]] += Yz * f * 0.6;
            fx[col[2]] += Yx * f; fy[col[2]] += Yy * f; fz[col[2]] += Yz * f;
            fx[col[3]] += Yx * f * 0.6; fy[col[3]] += Yy * f * 0.6; fz[col[3]] += Yz * f * 0.6;
            fx[col[0]] -= Yx * f * 1.1; fy[col[0]] -= Yy * f * 1.1; fz[col[0]] -= Yz * f * 1.1;
            fx[col[4]] -= Yx * f * 1.1; fy[col[4]] -= Yy * f * 1.1; fz[col[4]] -= Yz * f * 1.1;
          }
          if (hoodUnlatched) {
            const hingeZ = R[col[0] * 3 + 2];
            for (let r = 1; r < col.length; r++) {
              const ni = col[r];
              const distFromHinge = Math.max(0.05, R[ni * 3 + 2] - hingeZ);
              const restLocalY = R[ni * 3 + 1];
              const curLocalY = (px[ni] - ox) * Yx + (py[ni] - oy) * Yy + (pz[ni] - oz) * Yz;
              const relVy = (vx[ni] - bvx) * Yx + (vy[ni] - bvy) * Yy + (vz[ni] - bvz) * Yz;
              // Aerodynamic wind lift pushes unlatched hood open as car moves forward, heavily damped when stationary
              let fY = aeroWind * (r / (col.length - 1)) - relVy * 54;
              if (curLocalY < restLocalY - 0.01) {
                const pen = (restLocalY - 0.01) - curLocalY;
                fY += pen * 4200 - Math.min(0, relVy) * 160;
              }
              const maxOpenY = restLocalY + 0.85 * distFromHinge;
              if (curLocalY > maxOpenY) {
                const over = curLocalY - maxOpenY;
                fY -= over * 3400 + Math.max(0, relVy) * 140;
              }
              const clampedF = Math.max(-440, Math.min(520, fY));
              fx[ni] += Yx * clampedF;
              fy[ni] += Yy * clampedF;
              fz[ni] += Yz * clampedF;
            }
          }
        }
      }
    }

    // Unlatched Door outward swing stops (prevents unlatched doors from folding inward through cabin sill, caps outward swing to ~58°)
    for (let dSide = 0; dSide < 2; dSide++) {
      const doorPart = this.parts[dSide === 0 ? 4 : 5];
      if (doorPart.state !== 'unlatched') continue;
      const sideSign = dSide === 0 ? 1 : -1;
      const dNodes = dSide === 0 ? this.doorLNodes : this.doorRNodes;
      const ox = F[0], oy = F[1], oz = F[2];
      const R = this.restLocal;
      const hingeZ = R[dNodes.low[0] * 3 + 2];
      for (let c = 1; c < dNodes.low.length; c++) {
        for (let row = 0; row < 2; row++) {
          const ni = row === 0 ? dNodes.low[c] : dNodes.high[c];
          const arm = Math.max(0.1, hingeZ - R[ni * 3 + 2]);
          const restOut = sideSign * R[ni * 3];
          const curOut = sideSign * ((px[ni] - ox) * Xx + (py[ni] - oy) * Xy + (pz[ni] - oz) * Xz);
          const relOutV = sideSign * ((vx[ni] - bvx) * Xx + (vy[ni] - bvy) * Xy + (vz[ni] - bvz) * Xz);
          let fOut = -relOutV * 10;
          if (curOut < restOut - 0.03) {
            fOut += ((restOut - 0.03) - curOut) * 3800 - Math.min(0, relOutV) * 120;
          }
          const maxOut = restOut + 0.85 * arm;
          if (curOut > maxOut && S.cObstacle[ni] === 0 && this.doorAngle[dSide] <= 1.05 && this.doorHyperExt[dSide] <= 0.08) {
            fOut -= (curOut - maxOut) * 3200 + Math.max(0, relOutV) * 110;
          }
          const cf = sideSign * Math.max(-420, Math.min(420, fOut));
          fx[ni] += Xx * cf;
          fy[ni] += Xy * cf;
          fz[ni] += Xz * cf;
        }
      }
    }
    // Note: Hood-vs-Engine non-penetration is enforced cleanly via position-only projection in postStep()
    // so light hood nodes never inject explosive two-way impulses into the engine cradle or shake the chassis.
  }

  private applyAntiRollForce(a: number, b: number, f: number, Yx: number, Yy: number, Yz: number): void {
    const A = this.wheels[a], B = this.wheels[b];
    const fx = this.solver.fx, fy = this.solver.fy, fz = this.solver.fz;
    const sumA = (A.weights[0] + A.weights[2]) || 1;
    const qa0 = (A.weights[0] / sumA) * f, qa2 = (A.weights[2] / sumA) * f;
    const ia0 = A.nodes[0], ia2 = A.nodes[2];
    fx[ia0] += Yx * qa0; fy[ia0] += Yy * qa0; fz[ia0] += Yz * qa0;
    fx[ia2] += Yx * qa2; fy[ia2] += Yy * qa2; fz[ia2] += Yz * qa2;

    const sumB = (B.weights[0] + B.weights[2]) || 1;
    const qb0 = (B.weights[0] / sumB) * f, qb2 = (B.weights[2] / sumB) * f;
    const ib0 = B.nodes[0], ib2 = B.nodes[2];
    fx[ib0] -= Yx * qb0; fy[ib0] -= Yy * qb0; fz[ib0] -= Yz * qb0;
    fx[ib2] -= Yx * qb2; fy[ib2] -= Yy * qb2; fz[ib2] -= Yz * qb2;
  }

  /** One fixed physics step (strictly zero heap allocations). */
  step(dt: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 1 / 50) : (1 / 60);
    this.prevSpeed = this.speed;
    this.solver.step(safeDt);
    this.stabilizeIsolatedPanels(safeDt);
    const accelG = Math.abs((this.speed - this.prevSpeed) / safeDt) / 9.81;
    this.gFiltered += (accelG - this.gFiltered) * 0.25;
    if (accelG > this.peakG) this.peakG = accelG;
    if (this.shiftTimer > 0) {
      this.shiftTimer = Math.max(0, this.shiftTimer - safeDt);
      if (this.shiftTimer === 0) this.shiftKickTimer = 0.09;
    } else if (this.shiftKickTimer > 0) {
      this.shiftKickTimer = Math.max(0, this.shiftKickTimer - safeDt);
    }

    const redlineRpm = this.baseRedlineRpm;
    const rpmScale = this.drivetrainRpmScale;
    const kmh = Math.abs(this.speed) * 3.6;
    const gIdx = Math.max(0, Math.min(6, this.autoGear - 1));
    const chassisWheelRpm = (kmh / 3.6) / Math.max(0.25, this.profile.wheelRadius) * (60 / (2 * Math.PI));
    const wRL = this.wheels[2], wRR = this.wheels[3];
    const omRL = !wRL.detached ? Math.abs(wRL.omega) : -1;
    const omRR = !wRR.detached ? Math.abs(wRR.omega) : -1;
    let drivenOmegaAvg = chassisWheelRpm * (2 * Math.PI / 60);
    if (omRL >= 0 && omRR >= 0) {
      drivenOmegaAvg = 0.35 * (0.5 * (omRL + omRR)) + 0.65 * Math.max(omRL, omRR);
    } else if (omRL >= 0) {
      drivenOmegaAvg = omRL;
    } else if (omRR >= 0) {
      drivenOmegaAvg = omRR;
    }
    const drivenWheelRpm = drivenOmegaAvg * (60 / (2 * Math.PI));
    const chassisRpm = 850 + chassisWheelRpm * GEAR_RATIOS[gIdx] * rpmScale;
    const drivenRpm = 850 + drivenWheelRpm * GEAR_RATIOS[gIdx] * rpmScale;
    const inDriftOrSpin = !this.tcsEnabled && (Math.abs(this.bodyBetaFilt) > 0.20 || drivenWheelRpm > chassisWheelRpm * 1.22 + 55);
    const autoForwardActive =
      (this.transmissionMode === 'auto' && this.gear === 1) ||
      (this.transmissionMode === 'semi' && this.manualGear > 0);
    if (autoForwardActive && this.shiftTimer <= 0 && !this.engineStalled) {
      const upshiftRpm = inDriftOrSpin
        ? (this.autoGear === 1 ? redlineRpm * 0.56 : redlineRpm * 0.84)
        : (this.input.throttle > 0.65 ? redlineRpm - 320 : redlineRpm * 0.74);
      const downshiftRpm = this.input.throttle > 0.75 ? redlineRpm * 0.56 : redlineRpm * 0.34;
      const needDriftKickdown =
        inDriftOrSpin && this.input.throttle > 0.72 && this.autoGear > 2 && chassisRpm < redlineRpm * 0.45 && drivenRpm < redlineRpm * 0.68;
      if (this.autoGear < 7 && chassisRpm > upshiftRpm) {
        this.autoGear++;
        this.shiftCount++;
        this.shiftTimer = 0.09;
      } else if (this.autoGear > 1 && (chassisRpm < downshiftRpm || kmh < 8 || needDriftKickdown)) {
        this.autoGear--;
        this.shiftCount++;
        this.shiftTimer = 0.11;
        this.engineRpm = Math.min(redlineRpm - 200, this.engineRpm + 1150);
      }
    }
    const activeGearIdx = this.transmissionMode === 'manual'
      ? Math.max(0, Math.min(6, Math.max(1, this.manualGear) - 1))
      : Math.max(0, Math.min(6, this.autoGear - 1));
    const newRatio = GEAR_RATIOS[activeGearIdx];
    const effectiveRedline = redlineRpm * Math.max(0.45, 1 - this.engineDmg * 0.42);
    const inNeutral = this.transmissionMode !== 'auto' && this.manualGear === 0;
    let targetRpm = this.engineStalled
      ? 0
      : this.shiftTimer > 0
        ? Math.max(1200, this.engineRpm * 0.92)
        : inNeutral
          ? 850 + this.input.throttle * (effectiveRedline - 950)
          : 850 + drivenWheelRpm * newRatio * rpmScale + this.input.throttle * (kmh < 8 ? 2600 : 900) * Math.max(0.2, 1 - this.engineDmg * 0.75);
    if (!this.engineStalled && !inNeutral && this.shiftTimer <= 0 && targetRpm >= effectiveRedline - 90 && this.input.throttle > 0.45) {
      this.revLimiterPhase += safeDt * 15.0;
      targetRpm = effectiveRedline - ((this.revLimiterPhase % 1) < 0.35 ? 190 : 0);
    } else {
      this.revLimiterPhase = 0;
    }
    // Light-flywheel response: revs chase the target ~1.5x faster both ways.
    const rpmLerp = targetRpm > this.engineRpm ? 0.62 : 0.36;
    this.engineRpm += (Math.min(effectiveRedline, targetRpm) - this.engineRpm) * rpmLerp;

    // ---- Roll-Over Roof / Pillar / Side-Panel Crush, Low-Bounce Asphalt Sliding & Clean Settling (zero-GC) ----
    const upY = this.frame[7];
    if (upY < 0.58) {
      const S = this.solver;
      const py = S.py;
      const vx = S.vx, vy = S.vy, vz = S.vz;
      // Lazily build roof/pillar node list once (zero per-frame heap allocations)
      if (!this.roofNodes) {
        const R = this.restLocal;
        const roofThresh = this.profile.floorY + 0.58;
        let cnt = 0;
        for (let i = 0; i < S.nodeCount; i++) {
          const g = S.group[i];
          if ((g === NODE_BODY || g === DeformGroup.SideL || g === DeformGroup.SideR) && R[i * 3 + 1] > roofThresh) cnt++;
        }
        const arr = new Int32Array(cnt);
        let k = 0;
        for (let i = 0; i < S.nodeCount; i++) {
          const g = S.group[i];
          if ((g === NODE_BODY || g === DeformGroup.SideL || g === DeformGroup.SideR) && R[i * 3 + 1] > roofThresh) arr[k++] = i;
        }
        this.roofNodes = arr;
      }

      // Grounded roof/pillar/side scraping friction & low bounce (restitution ~ 0.08)
      const slideDamp = Math.max(0, 1 - (upY < 0 ? 1.85 : 1.35) * safeDt);
      const rNodes = this.roofNodes;
      let roofHitCount = 0;
      for (let k = 0; k < rNodes.length; k++) {
        const ni = rNodes[k];
        if (S.nodeDetached[ni] !== 0) continue;
        if (S.cHit[ni]) {
          roofHitCount++;
          // Damp upward rebound bounce on inverted/sideways contact so car slides & scrapes convincingly
          if (vy[ni] > 0.28) vy[ni] *= 0.26;
          // Tangential asphalt/dirt sliding friction on roof & pillars
          vx[ni] *= slideDamp;
          vz[ni] *= slideDamp;
        }
      }

      // Cabin roll-cage survival resistance: prevent total roof collapse below 0.66 m when sliding upside-down
      if (upY < -0.25 && roofHitCount > 0) {
        const floorY = this.frame[1];
        const minGap = 0.66;
        for (let k = 0; k < rNodes.length; k++) {
          const ni = rNodes[k];
          if (S.group[ni] !== NODE_BODY || S.nodeDetached[ni] !== 0) continue;
          const gap = floorY - py[ni];
          if (gap < minGap && gap > 0.05) {
            // Gently resist complete flattening of the inner survival cell
            const push = (minGap - gap) * 0.14;
            for (let r = 0; r < 4; r++) py[this.refNodes[r]] += push * 0.25;
          }
        }
      }

      // Clean upside-down / on-side settle damping: eliminates roof-skid jitter & infinite spinning once slow
      if (upY < 0.45 && !this.lateralSledActive && this.autopilotSpeed === 0) {
        let v2Avg = 0;
        for (let k = 0; k < 4; k++) {
          const r = this.refNodes[k];
          v2Avg += vx[r] * vx[r] + vy[r] * vy[r] + vz[r] * vz[r];
        }
        if (v2Avg * 0.25 < 0.72) {
          const settleDamp = v2Avg * 0.25 < 0.16 ? 0.78 : 0.88;
          for (let i = 0; i < S.nodeCount; i++) {
            if (S.nodeDetached[i] !== 0) continue;
            vx[i] *= settleDamp;
            vz[i] *= settleDamp;
            if (Math.abs(vy[i]) < 0.22) vy[i] *= settleDamp;
            if (Math.abs(vx[i]) < 0.04) vx[i] = 0;
            if (Math.abs(vz[i]) < 0.04) vz[i] = 0;
          }
        }
      }
    }

    // Eliminate post-crash low-speed idle slides on flat ground when no drive is applied (or engine is stalled)
    const noDriveInput = this.engineStalled || (this.input.throttle < 0.02 && this.input.brake < 0.02);
    if (noDriveInput && !this.lateralSledActive && this.autopilotSpeed === 0 && Math.abs(this.speed) < 0.55) {
      const S = this.solver;
      const vx = S.vx, vy = S.vy, vz = S.vz;
      let v2Avg = 0;
      for (let k = 0; k < 4; k++) {
        const r = this.refNodes[k];
        v2Avg += vx[r] * vx[r] + vz[r] * vz[r];
      }
      if (v2Avg * 0.25 < 0.36 && this.frame[7] > 0.90) {
        for (let i = 0; i < S.nodeCount; i++) {
          vx[i] *= 0.86;
          vz[i] *= 0.86;
          if (Math.abs(vy[i]) < 0.15) vy[i] *= 0.86;
        }
      }
    }

    this.updateParts();
    this.stepDetachedParts(safeDt);
    this.updateMechanicalDamage(safeDt);
  }

  /** Updates engine pushback/stall, thermal overheat/blowout, fuel & coolant levels, axle damage, and fluid leak flags (60 Hz, zero GC). */
  private updateMechanicalDamage(dt: number): void {
    const S = this.solver;
    const frontDmg = Math.min(1, (S.zoneDamageRatio(Zone.Crumple) + S.zoneDamageRatio(Zone.Longeron)) * 0.75);
    const rearDmg = S.zoneDamageRatio(Zone.Trunk);
    const engSubDmg = S.zoneDamageRatio(Zone.EngineSubframe);
    const hoodDmg = S.zoneDamageRatio(Zone.Hood);
    const cabinDmg = S.zoneDamageRatio(Zone.Cabin) * 2;
    const isMidRear = this.telemetry.midRearEngine;

    const computedEngDmg = isMidRear
      ? Math.min(1, rearDmg * 0.75 + engSubDmg * 0.65 + cabinDmg * 0.22)
      : Math.min(1, frontDmg * 0.72 + engSubDmg * 0.70 + hoodDmg * 0.22);
    if (computedEngDmg > this.engineDmg) this.engineDmg = computedEngDmg;
    if (this.engineDmg >= 0.80) {
      this.engineBroken = true;
      this.engineStalled = true;
    }

    // Zone-based fluid leak triggers & dynamic severity scaling (0 = sealed, 0..1 = slow drip -> gushing stream)
    const bumperDmg = S.zoneDamageRatio(Zone.Bumper);
    const fenderDmg = S.zoneDamageRatio(Zone.Fender);
    // 1. Radiator / Front Grille & Bumper Nodes -> Coolant Leak & Radiator Damage
    const radTrigger = Math.max(frontDmg * 0.92, bumperDmg * 0.78);
    if (radTrigger > 0.16) {
      const sev = Math.min(1, (radTrigger - 0.16) / 0.64);
      if (sev > this.coolantSeverity) this.coolantSeverity = sev;
      this.coolantLeak = true;
      this.radiatorDamaged = true;
    }

    // 1b. Independent Left & Right Headlight breakage on frontal corner impacts
    if ((!this.headlightBrokenL || !this.headlightBrokenR) && S.lastImpact > 6.5) {
      const R = this.restLocal;
      const hlZMin = this.profile.frontAxleZ + 0.12;
      for (let i = 0; i < S.nodeCount; i++) {
        if (!S.cObstacle[i]) continue;
        const rz = R[i * 3 + 2];
        if (rz < hlZMin) continue;
        const rx = R[i * 3];
        if (rx > 0.18) this.headlightBrokenL = true;
        else if (rx < -0.18) this.headlightBrokenR = true;
        else if (S.lastImpact > 14.0) {
          this.headlightBrokenL = true;
          this.headlightBrokenR = true;
        }
      }
    }
    if (frontDmg > 0.42) {
      this.headlightBrokenL = true;
      this.headlightBrokenR = true;
    }

    // Fuel consumption (normal driving + accelerated drain if fuel tank is leaking)
    const rpmNorm = Math.max(0, Math.min(1, (this.engineRpm - 850) / 6650));
    if (!this.engineStalled) {
      const burnRate = 0.00018 + this.input.throttle * 0.0014 + rpmNorm * 0.0006;
      this.fuelLevel = Math.max(0, this.fuelLevel - burnRate * dt);
    }
    if (this.fuelLeak && this.fuelLevel > 0) {
      this.fuelLevel = Math.max(0, this.fuelLevel - (0.012 + this.fuelSeverity * 0.032) * dt);
    }
    if (this.fuelLevel <= 0.0001) {
      this.fuelLevel = 0;
      this.engineStalled = true;
    }

    // Coolant depletion when radiator is leaking
    if (this.coolantLeak && this.coolantLevel > 0) {
      this.coolantLevel = Math.max(0, this.coolantLevel - (0.020 + this.coolantSeverity * 0.055) * dt);
    }

    // Engine thermal model: healthy radiator keeps temp ~88–94°C; damaged radiator or empty coolant overheats & blows engine at 128°C!
    const radEfficiency = Math.max(0, 1 - Math.max(radTrigger, this.coolantSeverity) * 1.15) * Math.min(1, this.coolantLevel * 1.35);
    const heatGen = this.engineStalled
      ? 0
      : (0.85 + this.input.throttle * 3.8 + rpmNorm * 2.9 + this.engineDmg * 1.4);
    const speedAirflow = Math.min(1.8, Math.abs(this.speed) / 22);
    const coolRate = this.engineStalled
      ? (this.engineTemp - 65) * 0.045
      : (this.engineTemp - 86) * (0.04 + radEfficiency * (0.28 + speedAirflow * 0.14));
    const heatDelta = (heatGen * (1.0 - radEfficiency * 0.72) - coolRate) * dt;
    this.engineTemp = Math.max(65, Math.min(136, this.engineTemp + heatDelta));

    // Overheating emits extra steam and seizes/breaks the engine at >= 128°C
    if (this.engineTemp >= 112 && !this.engineBroken) {
      const heatSev = Math.min(1, (this.engineTemp - 110) / 18);
      if (heatSev * 0.45 > this.coolantSeverity && this.coolantLevel > 0.02) {
        this.coolantSeverity = heatSev * 0.45;
      }
      if (this.engineTemp >= 128) {
        this.engineBroken = true;
        this.engineStalled = true;
        this.engineDmg = Math.max(this.engineDmg, 0.92);
      }
    }
    // 2. Engine Block / Front Subframe / Oil Pan Nodes -> Engine Oil Leak (frontal OR undercarriage impact)
    const panImpact = Math.max(
      S.cHit[this.oilPanNodeA] ? Math.abs(S.cvn[this.oilPanNodeA]) : 0,
      S.cHit[this.oilPanNodeB] ? Math.abs(S.cvn[this.oilPanNodeB]) : 0,
    );
    const underCarriageSev = panImpact > 5.5 ? Math.min(1, (panImpact - 5.5) / 14.0) : 0;
    const oilTrigger = Math.max(this.engineDmg, engSubDmg * 1.15, underCarriageSev);
    if (oilTrigger > 0.20) {
      const sev = Math.min(1, (oilTrigger - 0.20) / 0.65);
      if (sev > this.oilSeverity) this.oilSeverity = sev;
      this.oilLeak = true;
    }
    // 3. Rear Subframe / Fuel Tank Nodes -> Fuel Leak (severe rear or side-rear impact)
    const rearTankImpact = S.cObstacle[this.fuelTankNode] ? Math.min(1, Math.abs(S.cvn[this.fuelTankNode]) / 16.0) : 0;
    const fuelTrigger = Math.max(rearDmg * 1.05, (this.rearImpacted ? fenderDmg * 0.72 : 0), rearTankImpact);
    if (fuelTrigger > 0.24) {
      const sev = Math.min(1, (fuelTrigger - 0.24) / 0.60);
      if (sev > this.fuelSeverity) this.fuelSeverity = sev;
      this.fuelLeak = true;
    }

    // Per-wheel axle / half-shaft damage (from suspension beam breakage & bent camber/toe)
    const flags = S.flags;
    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      if (W.detached) {
        this.axleDmg[w] = 1.0;
        continue;
      }
      let brokenSusp = 0;
      for (let k = 0; k < W.suspBeams.length; k++) {
        if (flags[W.suspBeams[k]] & BEAM_BROKEN) brokenSusp++;
      }
      const bendDmg = Math.min(1, (Math.abs(W.bentCamber) * 2.1 + Math.abs(W.bentToe) * 2.4));
      const zoneExtra = W.front ? frontDmg * 0.45 : rearDmg * 0.45;
      const d = Math.min(1, Math.max(bendDmg, brokenSusp / Math.max(1, W.suspBeams.length)) * 0.85 + zoneExtra);
      if (d > this.axleDmg[w]) this.axleDmg[w] = d;
    }
    this.frontAxleDmg = Math.max(this.axleDmg[0], this.axleDmg[1]);
    this.rearAxleDmg = Math.max(this.axleDmg[2], this.axleDmg[3]);

    // Steering rack damage, permanent tie-rod pull bias, and steering lock on severe front/wheel crash
    const fl = this.wheels[0], fr = this.wheels[1];
    const toeAsym = (fl.bentToe + fr.bentToe) * 0.55;
    const targetBias = Math.max(-0.34, Math.min(0.34, toeAsym + (this.axleDmg[0] - this.axleDmg[1]) * 0.22));
    if (Math.abs(targetBias) > Math.abs(this.steeringBias)) {
      this.steeringBias = targetBias;
    }
    const steerDmgNow = Math.min(1, this.frontAxleDmg * 0.72 + frontDmg * 0.55);
    if (steerDmgNow > this.steeringDmg) this.steeringDmg = steerDmgNow;
    if (!this.steeringLocked && (this.steeringDmg >= 0.70 || frontDmg >= 0.66 || fl.detached || fr.detached)) {
      this.steeringLocked = true;
      // Lock the steering rack at the current bent/impacted wheel angle (with minimum noticeable jam offset)
      const jamBase = Math.abs(this.steerAngle) > 0.12 ? this.steerAngle : (this.steeringBias >= 0 ? 0.24 : -0.24);
      this.steeringLockAngle = Math.max(-0.48, Math.min(0.48, jamBase));
    }
  }

  private stabilizeIsolatedPanels(dt: number): void {
    const S = this.solver;
    const px = S.px, py = S.py, pz = S.pz;
    const vx = S.vx, vy = S.vy, vz = S.vz;
    this.updateFrame(px, py, pz);
    const F = this.frame;
    const ox = F[0], oy = F[1], oz = F[2];
    const Xx = F[3], Xy = F[4], Xz = F[5], Yx = F[6], Yy = F[7], Yz = F[8], Zx = F[9], Zy = F[10], Zz = F[11];
    const R = this.restLocal;

    let bvx = 0, bvy = 0, bvz = 0;
    for (let k = 0; k < 4; k++) {
      const r = this.refNodes[k];
      bvx += vx[r]; bvy += vy[r]; bvz += vz[r];
    }
    bvx *= 0.25; bvy *= 0.25; bvz *= 0.25;
    const vForward = bvx * Zx + bvy * Zy + bvz * Zz;
    const vBodyLat = bvx * Xx + bvy * Xy + bvz * Xz;
    const vBodyUp = bvx * Yx + bvy * Yy + bvz * Yz;
    const r0 = this.refNodes[0], r1 = this.refNodes[1], r2 = this.refNodes[2], r3 = this.refNodes[3];
    const refWb = Math.max(0.8, 0.5 * (R[r0 * 3 + 2] + R[r1 * 3 + 2]) - 0.5 * (R[r2 * 3 + 2] + R[r3 * 3 + 2]));
    const refTrack = Math.max(0.6, 0.5 * (R[r0 * 3] + R[r2 * 3]) - 0.5 * (R[r1 * 3] + R[r3 * 3]));
    const yawR = (0.5 * ((vx[r0] + vx[r1]) * Xx + (vy[r0] + vy[r1]) * Xy + (vz[r0] + vz[r1]) * Xz) -
      0.5 * ((vx[r2] + vx[r3]) * Xx + (vy[r2] + vy[r3]) * Xy + (vz[r2] + vz[r3]) * Xz)) / refWb;
    const pitchR = (0.5 * ((vx[r0] + vx[r1]) * Yx + (vy[r0] + vy[r1]) * Yy + (vz[r0] + vz[r1]) * Yz) -
      0.5 * ((vx[r2] + vx[r3]) * Yx + (vy[r2] + vy[r3]) * Yy + (vz[r2] + vz[r3]) * Yz)) / refWb;
    const rollR = (0.5 * ((vx[r0] + vx[r2]) * Yx + (vy[r0] + vy[r2]) * Yy + (vz[r0] + vz[r2]) * Yz) -
      0.5 * ((vx[r1] + vx[r3]) * Yx + (vy[r1] + vy[r3]) * Yy + (vz[r1] + vz[r3]) * Yz)) / refTrack;
    const refCx = this.refRestCentroid[0], refCz = this.refRestCentroid[2];

    const frontZoneZ = this.profile.frontAxleZ - 0.15;
    const rearZoneZ = this.profile.rearAxleZ + 0.15;
    this.frontContactNow = false;
    for (let i = 0; i < S.nodeCount; i++) {
      if (!S.cObstacle[i]) continue;
      const g = S.group[i];
      const isFrontNode = g === DeformGroup.Hood || g === DeformGroup.BumperF || (g === NODE_BODY && R[i * 3 + 2] > frontZoneZ);
      if (isFrontNode) this.frontContactNow = true;
      if (!this.frontImpacted && isFrontNode) {
        this.frontImpacted = true;
      }
      if (!this.rearImpacted && (g === DeformGroup.Trunk || g === DeformGroup.BumperR || (g === NODE_BODY && R[i * 3 + 2] < rearZoneZ))) {
        this.rearImpacted = true;
      }
      if (!this.leftImpacted && (g === DeformGroup.DoorL || g === DeformGroup.SideL || (g === NODE_SUSPENSION && R[i * 3] > 0))) {
        this.leftImpacted = true;
      }
      if (!this.rightImpacted && (g === DeformGroup.DoorR || g === DeformGroup.SideR || (g === NODE_SUSPENSION && R[i * 3] < 0))) {
        this.rightImpacted = true;
      }
    }

    for (let pIdx = 0; pIdx < this.parts.length; pIdx++) {
      const part = this.parts[pIdx];
      if (part.state !== 'attached') continue;
      const grp = part.group;
      const isRear = grp === DeformGroup.Trunk || grp === DeformGroup.BumperR;
      const isHood = grp === DeformGroup.Hood;
      if (!isRear && !isHood) continue;
      if (isRear && this.rearImpacted) continue;
      if (isHood && this.frontImpacted) continue;

      let directHit = false;
      for (let i = 0; i < S.nodeCount; i++) {
        if (S.group[i] === grp && S.cObstacle[i]) {
          directHit = true;
          break;
        }
      }
      if (directHit) continue;
      for (let i = 0; i < S.nodeCount; i++) {
        if (S.group[i] !== grp) continue;
        const lx = R[i * 3], ly = R[i * 3 + 1], lz = R[i * 3 + 2];
        const tx = ox + Xx * lx + Yx * ly + Zx * lz;
        const ty = oy + Xy * lx + Yy * ly + Zy * lz;
        const tz = oz + Xz * lx + Yz * ly + Zz * lz;
        px[i] += (tx - px[i]) * 0.92;
        py[i] += (ty - py[i]) * 0.92;
        pz[i] += (tz - pz[i]) * 0.92;
        const rxN = lx - refCx, rzN = lz - refCz;
        const vLocX = vBodyLat + yawR * rzN;
        const vLocY = vBodyUp + pitchR * rzN + rollR * rxN;
        const vLocZ = vForward - yawR * rxN;
        const tvx = Xx * vLocX + Yx * vLocY + Zx * vLocZ;
        const tvy = Xy * vLocX + Yy * vLocY + Zy * vLocZ;
        const tvz = Xz * vLocX + Yz * vLocY + Zz * vLocZ;
        vx[i] += (tvx - vx[i]) * 0.65;
        vy[i] += (tvy - vy[i]) * 0.65;
        vz[i] += (tvz - vz[i]) * 0.65;
      }
      if (isHood && S.zoneDamage[Zone.Hood] > 0) {
        S.zoneDamage[Zone.Hood] = 0;
        for (let b = 0; b < S.beamCount; b++) {
          if (S.zone[b] === Zone.Hood) S.rest[b] = S.rest0[b];
        }
      }
      if (grp === DeformGroup.Trunk && S.zoneDamage[Zone.Trunk] > 0) {
        S.zoneDamage[Zone.Trunk] = 0;
        for (let b = 0; b < S.beamCount; b++) {
          if (S.zone[b] === Zone.Trunk) S.rest[b] = S.rest0[b];
        }
      }
    }

    // Zero-jelly rigid stamped-steel door solver (closed = locked to body frame, unlatched = single rigid
    // hinge angle clamped to 0°..58° by check-strap unless forced open past 1.95 rad by an obstacle, preserving permanent inward dents).
    const MAX_DOOR_RAD = 1.012; // 58 degrees
    for (let dSide = 0; dSide < 2; dSide++) {
      const doorPart = this.parts[dSide === 0 ? 4 : 5];
      if (doorPart.state === 'detached') continue;
      const sideSign = dSide === 0 ? 1 : -1;
      const sideImpacted = dSide === 0 ? this.leftImpacted : this.rightImpacted;
      const dNodes = dSide === 0 ? this.doorLNodes : this.doorRNodes;
      const nCols = dNodes.low.length;
      const dentBase = dSide * 8;
      const hLow = dNodes.low[0];
      const hHigh = dNodes.high[0];
      const hx = 0.5 * (R[hLow * 3] + R[hHigh * 3]);
      const hz = 0.5 * (R[hLow * 3 + 2] + R[hHigh * 3 + 2]);

      if (doorPart.state === 'attached') {
        this.doorAngle[dSide] = 0;
        this.doorAngVel[dSide] = 0;
        // Closed door: lock rigidly to rest body frame (preserving any direct side-impact inward dent)
        for (let c = 0; c < nCols; c++) {
          for (let row = 0; row < 2; row++) {
            const ni = row === 0 ? dNodes.low[c] : dNodes.high[c];
            const dentSlot = dentBase + c * 2 + row;
            const rx = R[ni * 3], ry = R[ni * 3 + 1], rz = R[ni * 3 + 2];
            if (sideImpacted && S.cObstacle[ni]) {
              const dxw = px[ni] - ox, dyw = py[ni] - oy, dzw = pz[ni] - oz;
              const lx = dxw * Xx + dyw * Xy + dzw * Xz;
              const inward = sideSign * (lx - rx); // negative = dented inward toward cabin
              if (inward < this.doorDent[dentSlot]) {
                this.doorDent[dentSlot] = Math.max(-0.32, inward);
              }
            }
            const targetLx = rx + sideSign * this.doorDent[dentSlot];
            const tx = ox + Xx * targetLx + Yx * ry + Zx * rz;
            const ty = oy + Xy * targetLx + Yy * ry + Zy * rz;
            const tz = oz + Xz * targetLx + Yz * ry + Zz * rz;
            const blend = S.cObstacle[ni] ? 0.55 : 0.96;
            px[ni] += (tx - px[ni]) * blend;
            py[ni] += (ty - py[ni]) * blend;
            pz[ni] += (tz - pz[ni]) * blend;
            const rxN = targetLx - refCx, rzN = rz - refCz;
            const vLocX = vBodyLat + yawR * rzN;
            const vLocY = vBodyUp + pitchR * rzN + rollR * rxN;
            const vLocZ = vForward - yawR * rxN;
            const tvx = Xx * vLocX + Yx * vLocY + Zx * vLocZ;
            const tvy = Xy * vLocX + Yy * vLocY + Zy * vLocZ;
            const tvz = Xz * vLocX + Yz * vLocY + Zz * vLocZ;
            vx[ni] += (tvx - vx[ni]) * 0.85;
            vy[ni] += (tvy - vy[ni]) * 0.85;
            vz[ni] += (tvz - vz[ni]) * 0.85;
          }
        }
        continue;
      }

      // Unlatched door: compute ONE rigid hinge angle from rear latch nodes (no per-node twisting/jelly!)
      let anyDoorObstacle = false;
      for (let c = 1; c < nCols && !anyDoorObstacle; c++) {
        for (let row = 0; row < 2; row++) {
          const ni = row === 0 ? dNodes.low[c] : dNodes.high[c];
          if (S.cObstacle[ni] !== 0) {
            anyDoorObstacle = true;
            break;
          }
        }
      }
      let sumOut = 0, sumBack = 0;
      const startCol = Math.max(1, nCols - 2);
      for (let c = startCol; c < nCols; c++) {
        for (let row = 0; row < 2; row++) {
          const ni = row === 0 ? dNodes.low[c] : dNodes.high[c];
          const dxw = px[ni] - ox, dyw = py[ni] - oy, dzw = pz[ni] - oz;
          const lx = dxw * Xx + dyw * Xy + dzw * Xz;
          const lz = dxw * Zx + dyw * Zy + dzw * Zz;
          sumOut += sideSign * (lx - hx);
          sumBack += hz - lz;
        }
      }
      const curAngle = this.doorAngle[dSide];
      const rawTheta = Math.abs(sumOut) < 1e-4 && Math.abs(sumBack) < 1e-4 ? curAngle : Math.atan2(sumOut, sumBack);
      const obstacleForcingFwd = anyDoorObstacle && (rawTheta > 1.04 || (vForward < -1.2 && curAngle > 0.35));
      const strapBroken = curAngle > MAX_DOOR_RAD + 0.04 || this.doorHyperExt[dSide] > 0.08;
      const maxDoorAllow = obstacleForcingFwd || strapBroken ? 1.95 : MAX_DOOR_RAD;
      let measuredTheta = rawTheta < 0 ? (rawTheta < -1.2 && curAngle > 1.1 ? maxDoorAllow : 0) : rawTheta;
      if (measuredTheta > maxDoorAllow) measuredTheta = maxDoorAllow;

      // Damped heavy-steel hinge dynamics with check-strap stop at 58° unless bent forward by an obstacle
      let angVel = this.doorAngVel[dSide] * 0.88 + (measuredTheta - curAngle) * 0.35;
      if (anyDoorObstacle && vForward < -1.2 && curAngle > 0.35) {
        angVel += Math.min(0.18, (-vForward) * 0.028);
      }
      let nextAngle = curAngle + angVel;
      if (nextAngle <= 0) { nextAngle = 0; if (angVel < 0) angVel = 0; }
      else if (nextAngle >= maxDoorAllow) { nextAngle = maxDoorAllow; if (angVel > 0) angVel = 0; }
      if (nextAngle > MAX_DOOR_RAD) {
        this.doorHyperExt[dSide] = Math.max(this.doorHyperExt[dSide], nextAngle - MAX_DOOR_RAD);
      }
      this.doorAngle[dSide] = nextAngle;
      this.doorAngVel[dSide] = angVel;

      const sinT = Math.sin(nextAngle);
      const cosT = Math.cos(nextAngle);
      for (let c = 0; c < nCols; c++) {
        for (let row = 0; row < 2; row++) {
          const ni = row === 0 ? dNodes.low[c] : dNodes.high[c];
          const dentSlot = dentBase + c * 2 + row;
          const restDz = hz - R[ni * 3 + 2]; // positive rearward lever arm from hinge
          const restDx = sideSign * (R[ni * 3] - hx); // local thickness/contour offset from hinge plane
          const restY = R[ni * 3 + 1];
          const dent = this.doorDent[dentSlot]; // <= 0 permanent inward crease
          const effOut = restDx + dent;

          // Rigid rotation of (effOut, -restDz) around the vertical A-pillar hinge axis
          const rotOut = effOut * cosT + restDz * sinT;
          const rotBack = restDz * cosT - effOut * sinT;
          const targetLx = hx + sideSign * rotOut;
          const targetLz = hz - rotBack;

          const tx = ox + Xx * targetLx + Yx * restY + Zx * targetLz;
          const ty = oy + Xy * targetLx + Yy * restY + Zy * targetLz;
          const tz = oz + Xz * targetLx + Yz * restY + Zz * targetLz;

          // Strong rigid-steel projection (0.97) completely eliminates jelly wobble while letting caught doors bend forward
          const blend = S.cObstacle[ni] ? (obstacleForcingFwd ? 0.35 : 0.65) : (obstacleForcingFwd ? 0.94 : 0.97);
          px[ni] += (tx - px[ni]) * blend;
          py[ni] += (ty - py[ni]) * blend;
          pz[ni] += (tz - pz[ni]) * blend;
          const rxN = targetLx - refCx, rzN = targetLz - refCz;
          const vLocX = vBodyLat + yawR * rzN;
          const vLocY = vBodyUp + pitchR * rzN + rollR * rxN;
          const vLocZ = vForward - yawR * rxN;
          const tvx = Xx * vLocX + Yx * vLocY + Zx * vLocZ;
          const tvy = Xy * vLocX + Yy * vLocY + Zy * vLocZ;
          const tvz = Xz * vLocX + Yz * vLocY + Zz * vLocZ;
          vx[ni] += (tvx - vx[ni]) * 0.80;
          vy[ni] += (tvy - vy[ni]) * 0.88;
          vz[ni] += (tvz - vz[ni]) * 0.80;
        }
      }
    }

    this.settleSheetMetalPanels(dt);

    // Solid, mass-weighted two-way Hood-vs-Engine collision in postStep() (zero Euler force explosions, zero chassis shake):
    // When crumpled or pressed, the hood collides solidly against both the top valve covers and front face of the engine block,
    // draping/tenting realistically over the engine while transferring a realistic mass-weighted nudge (6%) into the engine nodes.
    if (this.frontImpacted && !this.telemetry.midRearEngine && this.engineNodes.length > 0 && this.parts[0].state !== 'detached') {
      const engCount = this.engineNodes.length;
      let eMinX = 1e9, eMaxX = -1e9, eTopY = -1e9, eMinZ = 1e9, eMaxZ = -1e9;
      for (let e = 0; e < engCount; e++) {
        const ei = this.engineNodes[e];
        const dx = px[ei] - ox, dy = py[ei] - oy, dz = pz[ei] - oz;
        const lx = dx * Xx + dy * Xy + dz * Xz;
        const ly = dx * Yx + dy * Yy + dz * Yz;
        const lz = dx * Zx + dy * Zy + dz * Zz;
        if (lx < eMinX) eMinX = lx;
        if (lx > eMaxX) eMaxX = lx;
        if (ly > eTopY) eTopY = ly;
        if (lz < eMinZ) eMinZ = lz;
        if (lz > eMaxZ) eMaxZ = lz;
      }
      eMinX -= 0.19; eMaxX += 0.19;
      eMinZ -= 0.14; eMaxZ += 0.16;
      const engClearY = eTopY + 0.075;
      const hoodDeformed = S.zoneDamage[Zone.Hood] > 0.015;
      let engPushY = 0;
      let engPushZ = 0;
      for (let c = 0; c < this.hoodColumns.length; c++) {
        const col = this.hoodColumns[c];
        for (let rIdx = 0; rIdx < col.length; rIdx++) {
          const ni = col[rIdx];
          if (S.nodeDetached[ni] !== 0) continue;
          const dx = px[ni] - ox, dy = py[ni] - oy, dz = pz[ni] - oz;
          const lx = dx * Xx + dy * Xy + dz * Xz;
          if (lx < eMinX || lx > eMaxX) continue;
          const lz = dx * Zx + dy * Zy + dz * Zz;
          if (lz < eMinZ || lz > eMaxZ) continue;
          const ly = dx * Yx + dy * Yy + dz * Yz;
          // While hood is undamaged, respect factory sloped contour; once crumpled, drape solidly over the engine block
          const nodeMinY = hoodDeformed ? engClearY : Math.min(engClearY, R[ni * 3 + 1] - 0.005);
          if (ly < nodeMinY) {
            const penY = nodeMinY - ly;
            const penFront = eMaxZ - lz;
            if (penFront < penY * 0.70 && penFront < 0.14) {
              // Hood leading edge slammed rearward into the front face of the engine block
              const pZ = Math.min(0.14, penFront);
              px[ni] += Zx * pZ * 0.94;
              py[ni] += Zy * pZ * 0.94;
              pz[ni] += Zz * pZ * 0.94;
              engPushZ -= pZ * 0.06;
              const relVz = (vx[ni] - bvx) * Zx + (vy[ni] - bvy) * Zy + (vz[ni] - bvz) * Zz;
              if (relVz < 0) {
                vx[ni] -= Zx * relVz;
                vy[ni] -= Zy * relVz;
                vz[ni] -= Zz * relVz;
              }
            } else {
              // Hood surface pushed onto top of engine block -> tent/drape cleanly over valve covers & intake
              const pY = Math.min(0.18, penY);
              px[ni] += Yx * pY * 0.94;
              py[ni] += Yy * pY * 0.94;
              pz[ni] += Yz * pY * 0.94;
              engPushY -= pY * 0.06;
              const relVy = (vx[ni] - bvx) * Yx + (vy[ni] - bvy) * Yy + (vz[ni] - bvz) * Yz;
              if (relVy < 0) {
                vx[ni] -= Yx * relVy;
                vy[ni] -= Yy * relVy;
                vz[ni] -= Yz * relVy;
              }
            }
          }
        }
      }
      // Subtle mass-weighted two-way position nudge on engine block nodes (capped for stability)
      if (engPushY !== 0 || engPushZ !== 0) {
        const invEng = 1 / engCount;
        const dY = Math.max(-0.012, Math.min(0.012, engPushY * invEng));
        const dZ = Math.max(-0.012, Math.min(0.012, engPushZ * invEng));
        for (let e = 0; e < engCount; e++) {
          const ei = this.engineNodes[e];
          if (S.invMass[ei] === 0) continue;
          px[ei] += Yx * dY + Zx * dZ;
          py[ei] += Yy * dY + Zy * dZ;
          pz[ei] += Yz * dY + Zz * dZ;
        }
      }
    }
  }

  /**
   * Stamped sheet-metal settle pass (hood, trunk lid, hanging bumpers) — zero heap allocations.
   * Works on each panel node's motion RELATIVE TO THE BODY FRAME (so it never fights yaw/roll of the car):
   *  - near-critical damping of relative motion once the impact is over, plus a micro-oscillation clamp
   *    (relative speed < 0.04 m/s → keep only 20 %), so a bent panel settles dead-still instead of wobbling;
   *  - cowl hinge row held rigidly to the body while the hinges are intact;
   *  - hood front latch edge held flat to the fenders while latched (no floating / jiggling);
   *  - unlatched trunk lid limited between its closed seat and a ~42° check-strap stop;
   *  - unclipped (hanging) bumpers drag on the ground with sliding friction until they tear off.
   * Permanent plastic shape lives in the beam rest lengths, so the crumple / V-fold shape is preserved.
   */
  private settleSheetMetalPanels(dt: number): void {
    if (!(dt > 0)) return;
    const S = this.solver;
    const R = this.restLocal;

    // One-time lazy build of node lists (construction-time allocation only)
    if (!this.panelNodes) {
      let count = 0;
      let tMaxZ = -1e9;
      let hMinZ = 1e9;
      for (let i = 0; i < S.nodeCount; i++) {
        const g = S.group[i];
        if (g === DeformGroup.Hood || g === DeformGroup.Trunk || g === DeformGroup.BumperF || g === DeformGroup.BumperR) count++;
        if (g === DeformGroup.Trunk && R[i * 3 + 2] > tMaxZ) tMaxZ = R[i * 3 + 2];
        if (g === DeformGroup.Hood && R[i * 3 + 2] < hMinZ) hMinZ = R[i * 3 + 2];
      }
      const ids = new Int32Array(count);
      const role = new Uint8Array(count);
      let k = 0;
      for (let i = 0; i < S.nodeCount; i++) {
        const g = S.group[i];
        if (g === DeformGroup.Hood) {
          let r = 0;
          for (let c = 0; c < this.hoodColumns.length; c++) {
            const col = this.hoodColumns[c];
            if (col[0] === i) r = 1;
            else if (col[col.length - 1] === i) r = 2;
          }
          ids[k] = i; role[k++] = r;
        } else if (g === DeformGroup.Trunk) {
          ids[k] = i; role[k++] = R[i * 3 + 2] > tMaxZ - 0.05 ? 4 : 3;
        } else if (g === DeformGroup.BumperF || g === DeformGroup.BumperR) {
          ids[k] = i; role[k++] = 5;
        }
      }
      this.panelNodes = ids;
      this.panelRole = role;
      this.panelPrevLocal = new Float32Array(count * 3);
      this.hoodHingeZ = hMinZ < 1e8 ? hMinZ : 0;
      this.trunkHingeZ = tMaxZ;
      this.panelPrevValid = false;
    }

    const ids = this.panelNodes;
    const role = this.panelRole!;
    const prev = this.panelPrevLocal!;
    const px = S.px, py = S.py, pz = S.pz;
    const vx = S.vx, vy = S.vy, vz = S.vz;
    const F = this.frame;
    const ox = F[0], oy = F[1], oz = F[2];
    const Xx = F[3], Xy = F[4], Xz = F[5], Yx = F[6], Yy = F[7], Yz = F[8], Zx = F[9], Zy = F[10], Zz = F[11];
    const invDt = 1 / dt;
    const hoodState = this.parts[0].state;
    const trunkState = this.parts[1].state;
    const bfState = this.parts[2].state;
    const brState = this.parts[3].state;
    const activeImpact = S.lastImpact > 1.2;
    const valid = this.panelPrevValid;
    const world = S.world;
    const gs = this.ground;
    const groundFric = Math.max(0, 1 - 9.0 * dt);

    for (let k = 0; k < ids.length; k++) {
      const ni = ids[k];
      const rl = role[k];
      const o3 = k * 3;
      const dxw = px[ni] - ox, dyw = py[ni] - oy, dzw = pz[ni] - oz;
      const lx = dxw * Xx + dyw * Xy + dzw * Xz;
      const ly = dxw * Yx + dyw * Yy + dzw * Yz;
      const lz = dxw * Zx + dyw * Zy + dzw * Zz;
      if (!Number.isFinite(lx) || !Number.isFinite(ly) || !Number.isFinite(lz)) continue;

      const isHood = rl <= 2;
      const isTrunk = rl === 3 || rl === 4;
      const state = isHood ? hoodState : isTrunk ? trunkState : (S.group[ni] === DeformGroup.BumperF ? bfState : brState);
      const impacted = isHood || S.group[ni] === DeformGroup.BumperF ? this.frontImpacted : this.rearImpacted;

      if (state === 'detached' || S.nodeDetached[ni] !== 0 || !valid || !impacted) {
        prev[o3] = lx; prev[o3 + 1] = ly; prev[o3 + 2] = lz;
        continue;
      }

      // Hanging bumper: ground sliding friction (drags behind, loads the remaining clips until they tear)
      if (rl === 5) {
        if (state === 'unlatched' && world) {
          world.groundAt(px[ni], pz[ni], gs, py[ni]);
          if (py[ni] - (gs.h + S.radius[ni]) < 0.02) {
            vx[ni] *= groundFric;
            vz[ni] *= groundFric;
          }
        }
        prev[o3] = lx; prev[o3 + 1] = ly; prev[o3 + 2] = lz;
        continue;
      }

      const dlx = lx - prev[o3], dly = ly - prev[o3 + 1], dlz = lz - prev[o3 + 2];
      const dl2 = dlx * dlx + dly * dly + dlz * dlz;
      // Teleport / replay restore guard: never convert a huge jump into velocity
      if (dl2 > 0.16) {
        prev[o3] = lx; prev[o3 + 1] = ly; prev[o3 + 2] = lz;
        continue;
      }
      const relSpeed = Math.sqrt(dl2) * invDt;
      const inContact = S.cObstacle[ni] !== 0;
      let keep: number;
      if (inContact || activeImpact) keep = 1;          // let active crash & V-fold deform instantaneously with zero lag
      else if (relSpeed < 0.04) keep = 0.25;            // micro-oscillation clamp (no jelly buzz when settled)
      else keep = state === 'attached' ? 0.68 : 0.80;   // smooth post-crash settle without syrupy lag

      // (a) damping correction: removes (1 - keep) of the relative motion -> moves position AND velocity
      const k1 = keep - 1;
      let ex = dlx * k1, ey = dly * k1, ez = dlz * k1;
      let nlx = lx + ex, nly = ly + ey, nlz = lz + ez;

      // (b) positional constraints (hinge / latch / check-strap): position only, never injects velocity
      const rx = R[ni * 3], ry = R[ni * 3 + 1], rz = R[ni * 3 + 2];
      let cx = 0, cy = 0, cz = 0;
      if (!inContact) {
        if (rl === 1 || rl === 4) {
          // Rigid cowl / deck hinge: held to the body while the hinge beams are intact
          cx = (rx - nlx) * 0.6;
          cy = (ry - nly) * 0.6;
          cz = (rz - nlz) * 0.6;
        } else if (rl === 2 && state === 'attached') {
          // Latched hood front edge stays flat on the fenders/slam panel (may only be pushed down / back)
          if (nly > ry + 0.012) cy = (ry + 0.012) - nly;
        } else if (isHood && state === 'unlatched') {
          // Unlatched hood hinge stop (~62° max opening) prevents clipping wildly through windshield or roof
          const arm = Math.max(0.05, rz - this.hoodHingeZ);
          const minY = ry - 0.015;
          const maxY = ry + 0.88 * arm;
          if (nly < minY) cy = minY - nly;
          else if (nly > maxY) cy = maxY - nly;
        } else if (isTrunk && state === 'unlatched') {
          const arm = Math.max(0.05, this.trunkHingeZ - rz);
          const minY = ry - 0.02;
          const maxY = ry + 0.9 * arm; // ~42° check-strap stop
          if (nly < minY) cy = minY - nly;
          else if (nly > maxY) cy = maxY - nly;
        }
      }

      // Bound the total per-frame correction (5 cm) for stability
      const t2 = (ex + cx) * (ex + cx) + (ey + cy) * (ey + cy) + (ez + cz) * (ez + cz);
      if (t2 > 0.0025) {
        const s = 0.05 / Math.sqrt(t2);
        ex *= s; ey *= s; ez *= s;
        cx *= s; cy *= s; cz *= s;
      }
      const tx = ex + cx, ty = ey + cy, tz = ez + cz;
      const wpx = Xx * tx + Yx * ty + Zx * tz;
      const wpy = Xy * tx + Yy * ty + Zy * tz;
      const wpz = Xz * tx + Yz * ty + Zz * tz;
      const wvx = (Xx * ex + Yx * ey + Zx * ez) * invDt;
      const wvy = (Xy * ex + Yy * ey + Zy * ez) * invDt;
      const wvz = (Xz * ex + Yz * ey + Zz * ez) * invDt;
      if (
        Number.isFinite(wpx) && Number.isFinite(wpy) && Number.isFinite(wpz) &&
        Number.isFinite(wvx) && Number.isFinite(wvy) && Number.isFinite(wvz)
      ) {
        px[ni] += wpx; py[ni] += wpy; pz[ni] += wpz;
        vx[ni] += wvx; vy[ni] += wvy; vz[ni] += wvz;
        nlx = lx + tx; nly = ly + ty; nlz = lz + tz;
      } else {
        nlx = lx; nly = ly; nlz = lz;
      }
      prev[o3] = nlx; prev[o3 + 1] = nly; prev[o3 + 2] = nlz;
    }
    this.panelPrevValid = true;
  }

  private spawnWindowBurst(localX: number, localY: number, localZ: number, outNx: number, outNy: number, outNz: number, count: number): void {
    const F = this.frame;
    const S = this.solver;
    const wx = F[0] + F[3] * localX + F[6] * localY + F[9] * localZ;
    const wy = F[1] + F[4] * localX + F[7] * localY + F[10] * localZ;
    const wz = F[2] + F[5] * localX + F[8] * localY + F[11] * localZ;
    const wnx = F[3] * outNx + F[6] * outNy + F[9] * outNz;
    const wny = F[4] * outNx + F[7] * outNy + F[10] * outNz;
    const wnz = F[5] * outNx + F[8] * outNy + F[11] * outNz;
    let bvx = 0, bvy = 0, bvz = 0;
    for (let k = 0; k < 4; k++) {
      const r = this.refNodes[k];
      bvx += S.vx[r]; bvy += S.vy[r]; bvz += S.vz[r];
    }
    this.glass.spawnBurst(wx, wy, wz, bvx * 0.25, bvy * 0.25, bvz * 0.25, wnx, wny, wnz, count);
  }

  /**
   * Detachable-part feedback: HUD toast via telemetry + pooled spark burst at
   * the tear point. Called only on state transitions (never per frame), so
   * the single string write is not a hot-loop allocation.
   */
  private emitPartEvent(message: string, x: number, y: number, z: number, intensity: number): void {
    this.telemetry.partEvent = message;
    this.telemetry.partEventRing[this.telemetry.partEventSeq % 4] = message;
    this.telemetry.partEventSeq++;
    this.fluids.emitImpactBurst(x, y, z, intensity);
  }

  /** Centroid of a part's solver nodes, written into pre-allocated scratch. */
  private readonly partCentroid = new Float32Array(3);
  private computePartCentroid(group: DeformGroup): Float32Array {
    const S = this.solver;
    let cx = 0, cy = 0, cz = 0, n = 0;
    for (let i = 0; i < S.nodeCount; i++) {
      if (S.group[i] !== group) continue;
      cx += S.px[i]; cy += S.py[i]; cz += S.pz[i]; n++;
    }
    const inv = n > 0 ? 1 / n : 0;
    this.partCentroid[0] = cx * inv; this.partCentroid[1] = cy * inv; this.partCentroid[2] = cz * inv;
    return this.partCentroid;
  }

  private updateParts(): void {
    const S = this.solver;
    const flags = S.flags;
    const rest = S.rest;
    const rest0 = S.rest0;
    const F = this.frame;

    // 1. Evaluate wheel spindle / wishbone bending & detachment (`Zone.Suspension`)
    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      if (W.detached) continue;
      const sb = W.suspBeams;
      let brokenSusp = 0;
      for (let k = 0; k < sb.length; k++) {
        if (flags[sb[k]] & BEAM_BROKEN) brokenSusp++;
      }
      // Pre-compute bend so a violent corner hit can tear the wheel off in
      // the same frame the spindle folds (full bend update runs below).
      if (sb.length >= 6) {
        const st = (idx: number) => { const bb = sb[idx]; const r0 = rest0[bb] || 1; return (rest[bb] - r0) / r0; };
        W.bentCamber = Math.max(-0.42, Math.min(0.42, (((st(2) + st(3)) - (st(0) + st(1))) * 0.5) * 4.5));
        W.bentToe = Math.max(-0.32, Math.min(0.32, (((st(0) + st(4)) - (st(1) + st(5))) * 0.5) * 3.8 * (W.left ? 1 : -1)));
      }
      if (brokenSusp >= 4 || (S.peakImpact > 22.0 && (brokenSusp >= 3 || Math.abs(W.bentCamber) > 0.18 || Math.abs(W.bentToe) > 0.22))) {
        for (let k = 0; k < sb.length; k++) flags[sb[k]] |= BEAM_BROKEN;
        W.detached = true;
        const hn = W.hubNode;
        const outSign = W.left ? 1 : -1;
        W.detX = S.px[hn];
        W.detY = Math.max(S.py[hn], W.radius);
        W.detZ = S.pz[hn];
        W.detVx = S.vx[hn] + F[3] * outSign * 3.2;
        W.detVy = Math.max(1.8, S.vy[hn] + 2.2);
        W.detVz = S.vz[hn];
        W.detYaw = Math.atan2(F[9], F[11]) + W.steer;
        W.detSleeping = false; W.detSleepTimer = 0;
        this.emitPartEvent(`${W.front ? 'F' : 'R'}${W.left ? 'L' : 'R'} Wheel Detached`, W.detX, W.detY, W.detZ, 1.1);
        continue;
      }
      if (sb.length >= 6) {
        const strain = (idx: number) => {
          const b = sb[idx];
          const r0 = rest0[b] || 1;
          return (rest[b] - r0) / r0;
        };
        const lowerStrain = (strain(0) + strain(1)) * 0.5;
        const upperStrain = (strain(2) + strain(3)) * 0.5;
        const frontStrain = (strain(0) + strain(4)) * 0.5;
        const rearStrain = (strain(1) + strain(5)) * 0.5;
        W.bentCamber = Math.max(-0.42, Math.min(0.42, (upperStrain - lowerStrain) * 4.5));
        W.bentToe = Math.max(-0.32, Math.min(0.32, (frontStrain - rearStrain) * 3.8 * (W.left ? 1 : -1)));
        if (!W.bentNotified && (Math.abs(W.bentCamber) > 0.10 || Math.abs(W.bentToe) > 0.10)) {
          W.bentNotified = true;
          this.emitPartEvent(`${W.front ? 'F' : 'R'}${W.left ? 'L' : 'R'} Wheel Bent`, S.px[W.hubNode], S.py[W.hubNode], S.pz[W.hubNode], 0.55);
        }
        // Wheel-hub impact or bent suspension strain punctures / blows out the tire
        const suspStrain = Math.abs(lowerStrain) + Math.abs(upperStrain);
        if ((S.cObstacle[W.hubNode] && S.lastImpact > 8.5) || suspStrain > 0.065 || this.axleDmg[w] > 0.22) {
          const leakRate = 0.32 + Math.min(1.8, suspStrain * 4.5 + this.axleDmg[w] * 0.9);
          if (leakRate > W.tyreLeaking) W.tyreLeaking = leakRate;
          if (S.cObstacle[W.hubNode] && S.lastImpact > 18.0) {
            W.tyreFlat = Math.min(1, W.tyreFlat + 0.55);
          }
        }
      }
    }

    // 2. Cascading Hinged & Detachable Body Panels
    for (let pIdx = 0; pIdx < this.parts.length; pIdx++) {
      const p = this.parts[pIdx];
      if (p.state === 'detached') continue;

      // Hood: stage 1 pops the front latches (flaps on cowl hinges); stage 2
      // tears the hinges off when their plastic strain passes breakThreshold
      // on a violent frontal hit, and the hood becomes free debris.
      if (p.group === DeformGroup.Hood) {
        if (p.state === 'unlatched' && this.frontImpacted) {
          let hingeStrain = 0;
          for (let k = 0; k < p.hingeBeams.length; k++) {
            const b = p.hingeBeams[k];
            const r0 = rest0[b] || 1;
            const st = Math.abs(rest[b] - r0) / r0;
            if (st > hingeStrain) hingeStrain = st;
          }
          if (hingeStrain > p.breakThreshold || (this.frontContactNow && S.peakImpact > 28.0 && S.zoneDamageRatio(Zone.Hood) > 0.45)) {
            for (let k = 0; k < p.beams.length; k++) flags[p.beams[k]] |= BEAM_BROKEN;
            p.state = 'detached';
            const c = this.computePartCentroid(p.group);
            this.emitPartEvent('Hood Detached', c[0], c[1], c[2], 1.2);
            this.detachPartToPool(pIdx);
            continue;
          }
        }
        if (!this.frontImpacted && p.state === 'attached') {
          continue;
        }
        let latchBroken = 0;
        for (let k = 0; k < p.latchBeams.length; k++) if (flags[p.latchBeams[k]] & BEAM_BROKEN) latchBroken++;
        const latchImpulseHit = p.state === 'attached' && this.frontContactNow && S.lastImpact > HOOD_LATCH_BREAK_IMPULSE;
        if (latchBroken >= 2 || latchImpulseHit) {
          const wasAttached = p.state === 'attached';
          for (let k = 0; k < p.latchBeams.length; k++) flags[p.latchBeams[k]] |= BEAM_BROKEN;
          p.state = 'unlatched';
          if (wasAttached) {
            const c = this.computePartCentroid(p.group);
            this.emitPartEvent('Hood Latch Broken', c[0], c[1], c[2], 0.7);
            const Yx = F[6], Yy = F[7], Yz = F[8];
            for (let c = 0; c < this.hoodColumns.length; c++) {
              const col = this.hoodColumns[c];
              for (let r = 1; r < col.length; r++) {
                const ni = col[r];
                const dv = 1.9 * (r / (col.length - 1));
                S.vx[ni] += Yx * dv;
                S.vy[ni] += Yy * dv;
                S.vz[ni] += Yz * dv;
              }
            }
          }
        }
        continue;
      }

      // Doors: Stage 1 = latch pops on frontal/side crash -> A-pillar hinge swing ('unlatched');
      // Stage 2 = detaches ONLY if the already-open door gets bent forward past its hinge stop (>= 1.50 rad)
      if (p.group === DeformGroup.DoorL || p.group === DeformGroup.DoorR) {
        const isLeft = p.group === DeformGroup.DoorL;
        const dSide = isLeft ? 0 : 1;
        if (p.state === 'unlatched') {
          let hingeStrain = 0;
          for (let k = 0; k < p.hingeBeams.length; k++) {
            const b = p.hingeBeams[k];
            const r0 = rest0[b] || 1;
            const st = Math.abs(rest[b] - r0) / r0;
            if (st > hingeStrain) hingeStrain = st;
          }
          const sideHitNow = isLeft ? this.leftImpacted : this.rightImpacted;
          if (this.doorAngle[dSide] >= 1.50 || hingeStrain > p.breakThreshold ||
              (sideHitNow && S.lastImpact > 27.0 && hingeStrain > p.breakThreshold * 0.55) || (S.peakImpact > 30.0 && hingeStrain > p.breakThreshold)) {
            for (let k = 0; k < p.beams.length; k++) flags[p.beams[k]] |= BEAM_BROKEN;
            p.state = 'detached';
            const c = this.computePartCentroid(p.group);
            this.emitPartEvent(`${isLeft ? 'Left' : 'Right'} Door Detached`, c[0], c[1], c[2], 1.1);
            this.detachPartToPool(pIdx);
            continue;
          }
        }
        const sideHit = isLeft ? this.leftImpacted : this.rightImpacted;
        if (!sideHit && !this.frontImpacted && p.state === 'attached') {
          p.state = 'attached';
          continue;
        }
        let directDoorHit = false;
        for (let i = 0; i < S.nodeCount; i++) {
          if (S.group[i] === p.group && S.cObstacle[i] !== 0) {
            directDoorHit = true;
            break;
          }
        }
        let latchBroken = 0;
        for (let k = 0; k < p.latchBeams.length; k++) {
          const b = p.latchBeams[k];
          if (flags[b] & BEAM_BROKEN) {
            latchBroken++;
          } else {
            const r0 = rest0[b] || 1;
            if (Math.abs(rest[b] - r0) / r0 > p.latchBreakStrain) {
              flags[b] |= BEAM_BROKEN;
              latchBroken++;
            }
          }
        }
        const doorPopOpen =
          latchBroken >= 2 ||
          (p.state === 'attached' && ((directDoorHit && S.lastImpact > 16.5) || (this.frontImpacted && S.lastImpact > 24.0)));
        if (doorPopOpen) {
          const wasAttached = p.state === 'attached';
          for (let k = 0; k < p.latchBeams.length; k++) flags[p.latchBeams[k]] |= BEAM_BROKEN;
          p.state = 'unlatched';
          if (wasAttached) {
            const c = this.computePartCentroid(p.group);
            this.emitPartEvent(`${isLeft ? 'Left' : 'Right'} Door Latch Broken`, c[0], c[1], c[2], 0.65);
            this.doorAngVel[dSide] = Math.max(this.doorAngVel[dSide], this.frontImpacted && !directDoorHit ? 0.14 : 0.18);
          }
        }
        continue;
      }

      // Trunk isolation & detachment (only on severe direct rear crush)
      if (p.group === DeformGroup.Trunk) {
        if (!this.rearImpacted) {
          p.state = 'attached';
          continue;
        }
        let directTrunkHit = false;
        for (let i = 0; i < S.nodeCount; i++) {
          if (S.group[i] === DeformGroup.Trunk && S.cObstacle[i] !== 0) {
            directTrunkHit = true;
            break;
          }
        }
        let hingeBroken = 0;
        for (let k = 0; k < p.hingeBeams.length; k++) {
          const b = p.hingeBeams[k];
          if (flags[b] & BEAM_BROKEN) {
            hingeBroken++;
          } else if (directTrunkHit) {
            const r0 = rest0[b] || 1;
            if (Math.abs(rest[b] - r0) / r0 > p.breakThreshold) {
              flags[b] |= BEAM_BROKEN;
              hingeBroken++;
            }
          }
        }
        let latchBroken = 0;
        for (let k = 0; k < p.latchBeams.length; k++) {
          const b = p.latchBeams[k];
          if (flags[b] & BEAM_BROKEN) {
            latchBroken++;
          } else {
            const r0 = rest0[b] || 1;
            if (Math.abs(rest[b] - r0) / r0 > p.latchBreakStrain) {
              flags[b] |= BEAM_BROKEN;
              latchBroken++;
            }
          }
        }
        const trunkDmg = S.zoneDamageRatio(Zone.Trunk);
        if (
          directTrunkHit &&
          ((p.hingeBeams.length > 0 && hingeBroken >= p.hingeBeams.length && trunkDmg > 0.35) || (S.peakImpact > 30.0 && trunkDmg > 0.30))
        ) {
          for (let k = 0; k < p.beams.length; k++) flags[p.beams[k]] |= BEAM_BROKEN;
          p.state = 'detached';
          const c = this.computePartCentroid(p.group);
          this.emitPartEvent('Trunk Detached', c[0], c[1], c[2], 1.1);
          this.detachPartToPool(pIdx);
        } else if (latchBroken >= 3 || (p.state === 'attached' && directTrunkHit && S.lastImpact > 19.5)) {
          const wasAttached = p.state === 'attached';
          for (let k = 0; k < p.latchBeams.length; k++) flags[p.latchBeams[k]] |= BEAM_BROKEN;
          p.state = 'unlatched';
          if (wasAttached) {
            const c = this.computePartCentroid(p.group);
            this.emitPartEvent('Trunk Latch Broken', c[0], c[1], c[2], 0.65);
          }
        }
        continue;
      }

      // Bumpers: crumple plastically with the nose/tail first; hang from one corner before extreme tear-off
      if (p.group === DeformGroup.BumperR && !this.rearImpacted) {
        p.state = 'attached';
        continue;
      }
      if (p.group === DeformGroup.BumperF && !this.frontImpacted) {
        p.state = 'attached';
        continue;
      }
      if (p.group === DeformGroup.BumperF || p.group === DeformGroup.BumperR) {
        let directHit = false;
        for (let i = 0; i < S.nodeCount; i++) {
          if (S.group[i] === p.group && S.cObstacle[i]) { directHit = true; break; }
        }
        for (let k = 0; k < p.beams.length; k++) {
          const b = p.beams[k];
          if (flags[b] & BEAM_BROKEN) continue;
          const r0 = rest0[b] || 1;
          const pDef = Math.abs(rest[b] - r0) / r0;
          const shearLimit = this.isLatchBeam[b] ? p.latchBreakStrain : p.breakThreshold;
          if (pDef > shearLimit) flags[b] |= BEAM_BROKEN;
        }
        let intact = 0, leftIntact = 0, rightIntact = 0;
        for (let k = 0; k < p.beams.length; k++) if (!(flags[p.beams[k]] & BEAM_BROKEN)) intact++;
        if (p.leftBeams) {
          for (let k = 0; k < p.leftBeams.length; k++) if (!(flags[p.leftBeams[k]] & BEAM_BROKEN)) leftIntact++;
        }
        if (p.rightBeams) {
          for (let k = 0; k < p.rightBeams.length; k++) if (!(flags[p.rightBeams[k]] & BEAM_BROKEN)) rightIntact++;
        }
        const anyCornerBroken = leftIntact === 0 || rightIntact === 0;
        const bumperZoneDmg = S.zoneDamageRatio(Zone.Bumper);
        if (
          intact === 0 ||
          (leftIntact === 0 && rightIntact === 0 && intact <= 2) ||
          (directHit && S.peakImpact > 26.0 && bumperZoneDmg > 0.20)
        ) {
          for (let k = 0; k < p.beams.length; k++) flags[p.beams[k]] |= BEAM_BROKEN;
          p.state = 'detached';
          const c = this.computePartCentroid(p.group);
          this.emitPartEvent(p.group === DeformGroup.BumperF ? 'Front Bumper Detached' : 'Rear Bumper Detached', c[0], c[1], c[2], 1.15);
          this.detachPartToPool(pIdx);
        } else if (anyCornerBroken || intact <= Math.floor(p.beams.length * 0.68)) {
          p.state = 'unlatched';
        }
      }
    }

    // 3. Instanced 3D Window Shattering (`GlassShatterSystem`)
    const P = this.profile;
    const beltMidY = P.beltY(0) + 0.18;
    // Windshield (0)
    if (!this.glassShattered[0] && (S.zoneDamageRatio(Zone.Cabin) > 0.10 || (this.frontImpacted && S.peakImpact > 18.5 && S.zoneDamageRatio(Zone.Longeron) > 0.16))) {
      this.glassShattered[0] = 1;
      this.spawnWindowBurst(0, beltMidY + 0.06, P.cowlZ - 0.22, 0, 0.72, 0.68, 36);
    }
    // Left side window (1)
    if (!this.glassShattered[1] && (this.parts[4].state !== 'attached' || (this.leftImpacted && S.lastImpact > 15.0))) {
      this.glassShattered[1] = 1;
      this.spawnWindowBurst(P.width * 0.44, beltMidY, (P.cowlZ + P.rearAxleZ) * 0.5, 0.92, 0.38, 0, 28);
    }
    // Right side window (2)
    if (!this.glassShattered[2] && (this.parts[5].state !== 'attached' || (this.rightImpacted && S.lastImpact > 15.0))) {
      this.glassShattered[2] = 1;
      this.spawnWindowBurst(-P.width * 0.44, beltMidY, (P.cowlZ + P.rearAxleZ) * 0.5, -0.92, 0.38, 0, 28);
    }
    // Rear window (3)
    if (!this.glassShattered[3] && (this.parts[1].state !== 'attached' || (this.rearImpacted && S.peakImpact > 17.5))) {
      this.glassShattered[3] = 1;
      this.spawnWindowBurst(0, beltMidY + 0.04, P.deckZ + 0.18, 0, 0.74, -0.66, 28);
    }
  }

  /**
   * Claims a pre-allocated slot from `detachedPool` (zero GC), freezes the part's deformed
   * soft-body vertex offsets around its centroid, disables frustum culling so world-separated
   * debris never vanishes, and transfers vehicle linear + angular momentum (v + ω × r).
   */
  private detachPartToPool(partIdx: number): void {
    const p = this.parts[partIdx];
    if (!p) return;
    const pool = this.detachedPool;
    // Prevent duplicate slot for same part
    for (let i = 0; i < pool.length; i++) {
      if (pool[i].active && pool[i].partIdx === partIdx) return;
    }
    let slot: DetachedPartSlot | null = null;
    for (let i = 0; i < pool.length; i++) {
      if (!pool[i].active) { slot = pool[i]; break; }
    }
    if (!slot) {
      // Recycle oldest sleeping slot if pool is full
      for (let i = 0; i < pool.length; i++) {
        if (pool[i].sleeping) { slot = pool[i]; break; }
      }
      if (!slot) return;
    }

    const S = this.solver;
    const grp = p.group;
    let count = 0;
    let cx = 0, cy = 0, cz = 0;
    let vx = 0, vy = 0, vz = 0;
    const maxN = slot.nodeIds.length;
    for (let i = 0; i < S.nodeCount && count < maxN; i++) {
      if (S.group[i] !== grp) continue;
      slot.nodeIds[count] = i;
      S.nodeDetached[i] = 1;
      cx += S.px[i]; cy += S.py[i]; cz += S.pz[i];
      vx += S.vx[i]; vy += S.vy[i]; vz += S.vz[i];
      count++;
    }
    if (count === 0) return;

    // Disable frustum culling on detached part meshes (their vertices move in car-local space far outside rest bounds)
    for (let i = 0; i < this.src.parts.length; i++) {
      if (this.src.parts[i].group === grp) {
        this.src.parts[i].mesh.frustumCulled = false;
      }
    }
    if (this.aeroKit) {
      for (let i = 0; i < this.aeroKit.parts.length; i++) {
        if (this.aeroKit.parts[i].group === grp) {
          this.aeroKit.parts[i].mesh.frustumCulled = false;
        }
      }
    }

    const invC = 1 / count;
    cx *= invC; cy *= invC; cz *= invC;
    vx *= invC; vy *= invC; vz *= invC;

    // Freeze current deformed offsets relative to centroid & compute true angular momentum L = sum(r_i × dv_i)
    let maxAbsY = 0.12;
    let maxR2XZ = 0.09;
    let lxMom = 0, lyMom = 0, lzMom = 0;
    let inertiaSum = 0;
    const off = slot.localOff;
    for (let k = 0; k < count; k++) {
      const ni = slot.nodeIds[k];
      const ox = S.px[ni] - cx;
      const oy = S.py[ni] - cy;
      const oz = S.pz[ni] - cz;
      off[k * 3] = ox;
      off[k * 3 + 1] = oy;
      off[k * 3 + 2] = oz;
      const ay = Math.abs(oy);
      if (ay > maxAbsY) maxAbsY = ay;
      const r2xz = ox * ox + oz * oz;
      if (r2xz > maxR2XZ) maxR2XZ = r2xz;
      const dvx = S.vx[ni] - vx;
      const dvy = S.vy[ni] - vy;
      const dvz = S.vz[ni] - vz;
      lxMom += oy * dvz - oz * dvy;
      lyMom += oz * dvx - ox * dvz;
      lzMom += ox * dvy - oy * dvx;
      inertiaSum += r2xz + oy * oy;
    }

    // Transfer vehicle velocity + outward separation impulse + physical angular velocity ω = L / I
    const F = this.frame;
    const relX = cx - F[0];
    const relZ = cz - F[2];
    const sepX = grp === DeformGroup.DoorL ? F[3] * 2.1 : grp === DeformGroup.DoorR ? -F[3] * 2.1 : relX * 0.58;
    const sepZ = grp === DeformGroup.BumperF ? F[11] * 1.3 : grp === DeformGroup.BumperR ? -F[11] * 1.3 : relZ * 0.42;
    const sepY = grp === DeformGroup.Hood ? 2.6 : 1.3;

    const invI = 1 / Math.max(0.12, inertiaSum);
    const physWx = Math.max(-7, Math.min(7, lxMom * invI));
    const physWy = Math.max(-7, Math.min(7, lyMom * invI));
    const physWz = Math.max(-7, Math.min(7, lzMom * invI));

    slot.active = true;
    slot.sleeping = false;
    slot.partIdx = partIdx;
    slot.group = grp;
    slot.nodeCount = count;
    slot.cx = cx; slot.cy = cy; slot.cz = cz;
    slot.vx = vx + sepX;
    slot.vy = Math.max(0.75, vy + sepY);
    slot.vz = vz + sepZ;
    slot.rx = 0; slot.ry = 0; slot.rz = 0;
    const impactSpin = Math.min(4.8, 1.1 + S.lastImpact * 0.12);
    slot.wx = physWx * 0.65 + (grp === DeformGroup.Hood || grp === DeformGroup.Trunk ? 0.85 : 0.45) * impactSpin;
    slot.wy = physWy * 0.65 + (grp === DeformGroup.DoorL ? 0.65 : -0.65) * impactSpin;
    slot.wz = physWz * 0.65 + (relX >= 0 ? -0.45 : 0.45) * impactSpin;
    slot.halfY = Math.min(0.32, Math.max(0.08, maxAbsY * 0.75));
    slot.halfXZ = Math.min(1.10, Math.max(0.24, Math.sqrt(maxR2XZ) * 0.68));
    slot.sleepTimer = 0;
  }

  /**
   * Lightweight zero-GC rigid-body debris simulation for all detached panels:
   * gravity, aerodynamic tumble drag, ground + barrier + pole collisions (restitution ~0.16),
   * sliding friction, automatic sleep when settled, and wake-on-contact when struck by the car.
   */
  private stepDetachedParts(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const pool = this.detachedPool;
    const S = this.solver;
    const px = S.px, py = S.py, pz = S.pz;
    const qx = S.qx, qy = S.qy, qz = S.qz;
    const vx = S.vx, vy = S.vy, vz = S.vz;
    const airDrag = Math.max(0, 1 - 0.35 * dt);
    const rotDrag = Math.max(0, 1 - 1.4 * dt);
    const F = this.frame;
    const carX = F[0], carY = F[1], carZ = F[2];
    const ref0 = this.refNodes[0];
    const carVx = vx[ref0], carVz = vz[ref0];
    const carSpd = Math.hypot(carVx, carVz);

    for (let sIdx = 0; sIdx < pool.length; sIdx++) {
      const slot = pool[sIdx];
      if (!slot.active) continue;

      if (slot.sleeping) {
        // Wake settled debris if the live vehicle drives directly into it!
        if (carSpd > 1.2) {
          const dx = slot.cx - carX;
          const dz = slot.cz - carZ;
          const wakeR = 2.2 + slot.halfXZ;
          if (dx * dx + dz * dz < wakeR * wakeR && Math.abs(slot.cy - carY) < 1.35) {
            const d = Math.hypot(dx, dz) || 1;
            slot.sleeping = false;
            slot.sleepTimer = 0;
            slot.vx = carVx * 0.55 + (dx / d) * Math.min(6.0, carSpd * 0.45);
            slot.vy = Math.min(2.8, 0.75 + carSpd * 0.12);
            slot.vz = carVz * 0.55 + (dz / d) * Math.min(6.0, carSpd * 0.45);
            slot.wy = ((dx * carVz - dz * carVx) / d) * 0.35;
            for (let k = 0; k < slot.nodeCount; k++) {
              S.nodeDetached[slot.nodeIds[k]] = 1;
            }
          } else {
            continue;
          }
        } else {
          continue;
        }
      }

      if (!Number.isFinite(slot.cx) || !Number.isFinite(slot.cy) || !Number.isFinite(slot.cz)) {
        slot.cx = carX; slot.cy = Math.max(0.4, carY); slot.cz = carZ;
        slot.vx = 0; slot.vy = 0; slot.vz = 0;
        slot.wx = 0; slot.wy = 0; slot.wz = 0;
      }

      slot.vy -= 9.81 * dt;
      slot.vx *= airDrag;
      slot.vz *= airDrag;
      slot.wx *= rotDrag;
      slot.wy *= rotDrag;
      slot.wz *= rotDrag;

      slot.cx += slot.vx * dt;
      slot.cy += slot.vy * dt;
      slot.cz += slot.vz * dt;
      slot.rx += slot.wx * dt;
      slot.ry += slot.wy * dt;
      slot.rz += slot.wz * dt;

      // Ground plane + terrain height bounce (restitution 0.15) & sliding friction, using the TRUE lowest
      // point of the rotated, frozen crumpled shape (debris rests on its real bent edges, never sinks / floats)
      if (S.world) S.world.groundAt(slot.cx, slot.cz, this.ground, slot.cy); else this.ground.h = 0;
      let minOffY = -slot.halfY;
      {
        const sxG = Math.sin(slot.rx), cxG = Math.cos(slot.rx), szG = Math.sin(slot.rz), czG = Math.cos(slot.rz);
        const r10 = cxG * szG, r11 = cxG * czG, r12 = -sxG;
        const offG = slot.localOff;
        let lo = 1e9;
        for (let k = 0; k < slot.nodeCount; k++) {
          const yOff = r10 * offG[k * 3] + r11 * offG[k * 3 + 1] + r12 * offG[k * 3 + 2];
          if (yOff < lo) lo = yOff;
        }
        if (lo < 1e8 && Number.isFinite(lo)) minOffY = lo;
      }
      const minY = this.ground.h + 0.02 - minOffY;
      let onGround = false;
      if (slot.cy <= minY) {
        slot.cy = minY;
        onGround = true;
        if (slot.vy < -0.6) {
          slot.vy = -slot.vy * 0.15;
          // Edge-first ground strike converts some linear energy into tumble
          slot.wx += (slot.vz * 0.08);
          slot.wz -= (slot.vx * 0.08);
        } else {
          slot.vy = 0;
        }
        const slideFric = Math.max(0, 1 - 5.2 * dt);
        slot.vx *= slideFric;
        slot.vz *= slideFric;
        slot.wx *= slideFric;
        slot.wy *= slideFric;
        slot.wz *= slideFric;
      }

      // World obstacle collisions (barriers, walls, poles) using pre-allocated broadphase query buffer
      if (S.world) {
        const rad = slot.halfXZ;
        const bFound = S.world.queryBoxes
          ? S.world.queryBoxes(slot.cx - rad, slot.cz - rad, slot.cx + rad, slot.cz + rad, this.debrisQueryIds, 12)
          : 0;
        const B = S.world.boxes;
        for (let bi = 0; bi < bFound; bi++) {
          const bIdx = this.debrisQueryIds[bi];
          if (S.world.isPressBox && S.world.isPressBox(bIdx)) continue;
          const o = bIdx * BOX_STRIDE;
          const dy = slot.cy - B[o + 1];
          const hy = B[o + 4] + slot.halfY;
          if (Math.abs(dy) > hy) continue;
          const rx = slot.cx - B[o], rz = slot.cz - B[o + 2];
          const bc = B[o + 6], bs = B[o + 7];
          const lx = rx * bc - rz * bs, lz = rx * bs + rz * bc;
          const ex = B[o + 3] + rad, ez = B[o + 5] + rad;
          const dxPen = ex - Math.abs(lx), dzPen = ez - Math.abs(lz);
          const dyPen = hy - Math.abs(dy);
          if (dxPen > 0 && dzPen > 0 && dyPen > 0) {
            if (dyPen < dxPen && dyPen < dzPen && dy >= 0) {
              slot.cy = B[o + 1] + hy;
              onGround = true;
              if (slot.vy < 0) slot.vy = -slot.vy * 0.15;
              slot.vx *= 0.85;
              slot.vz *= 0.85;
            } else {
              let nx = 0, nz = 0, pen = 0;
              if (dxPen < dzPen) {
                pen = dxPen;
                const sgn = lx >= 0 ? 1 : -1;
                nx = sgn * bc; nz = -sgn * bs;
              } else {
                pen = dzPen;
                const sgn = lz >= 0 ? 1 : -1;
                nx = sgn * bs; nz = sgn * bc;
              }
              slot.cx += nx * pen;
              slot.cz += nz * pen;
              const vn = slot.vx * nx + slot.vz * nz;
              if (vn < 0) {
                slot.vx -= 1.15 * vn * nx;
                slot.vz -= 1.15 * vn * nz;
                slot.vx *= 0.78;
                slot.vz *= 0.78;
                slot.wy += (nx * slot.vz - nz * slot.vx) * 0.25;
              }
            }
          }
        }

        const cFound = S.world.queryCyls
          ? S.world.queryCyls(slot.cx - rad, slot.cz - rad, slot.cx + rad, slot.cz + rad, this.debrisQueryIds, 8)
          : 0;
        const C = S.world.cyls;
        for (let ci = 0; ci < cFound; ci++) {
          const cIdx = this.debrisQueryIds[ci];
          const o = cIdx * CYL_STRIDE;
          if (slot.cy + slot.halfY < C[o + 3] || slot.cy - slot.halfY > C[o + 4]) continue;
          const dx = slot.cx - C[o], dz = slot.cz - C[o + 1];
          const rr = C[o + 2] + rad;
          const d2 = dx * dx + dz * dz;
          if (d2 < rr * rr) {
            const d = Math.sqrt(d2) || 1e-4;
            const nx = dx / d, nz = dz / d;
            slot.cx = C[o] + nx * rr;
            slot.cz = C[o + 1] + nz * rr;
            const vn = slot.vx * nx + slot.vz * nz;
            if (vn < 0) {
              slot.vx -= 1.15 * vn * nx;
              slot.vz -= 1.15 * vn * nz;
              slot.vx *= 0.80;
              slot.vz *= 0.80;
            }
          }
        }
      }

      // Compute Euler rotation matrix (YXZ) without allocations
      const cxR = Math.cos(slot.rx), sxR = Math.sin(slot.rx);
      const cyR = Math.cos(slot.ry), syR = Math.sin(slot.ry);
      const czR = Math.cos(slot.rz), szR = Math.sin(slot.rz);
      const m00 = cyR * czR + syR * sxR * szR;
      const m01 = czR * syR * sxR - cyR * szR;
      const m02 = cxR * syR;
      const m10 = cxR * szR;
      const m11 = cxR * czR;
      const m12 = -sxR;
      const m20 = cyR * sxR * szR - czR * syR;
      const m21 = syR * szR + cyR * czR * sxR;
      const m22 = cyR * cxR;

      const off = slot.localOff;
      const nIds = slot.nodeIds;
      for (let k = 0; k < slot.nodeCount; k++) {
        const ni = nIds[k];
        const ox = off[k * 3], oy = off[k * 3 + 1], oz = off[k * 3 + 2];
        const wxPos = slot.cx + m00 * ox + m01 * oy + m02 * oz;
        const wyPos = Math.max(this.ground.h + 0.02, slot.cy + m10 * ox + m11 * oy + m12 * oz);
        const wzPos = slot.cz + m20 * ox + m21 * oy + m22 * oz;
        px[ni] = wxPos;
        py[ni] = wyPos;
        pz[ni] = wzPos;
        qx[ni] = wxPos;
        qy[ni] = wyPos;
        qz[ni] = wzPos;
        vx[ni] = slot.vx;
        vy[ni] = slot.vy;
        vz[ni] = slot.vz;
      }

      // Auto-sleep once settled below 0.15 m/s on the ground to save CPU
      const spd2 = slot.vx * slot.vx + slot.vy * slot.vy + slot.vz * slot.vz;
      const rot2 = slot.wx * slot.wx + slot.wy * slot.wy + slot.wz * slot.wz;
      if (onGround && spd2 < 0.0225 && rot2 < 0.04) {
        slot.sleepTimer += dt;
        if (slot.sleepTimer > 0.35) {
          slot.vx = 0; slot.vy = 0; slot.vz = 0;
          slot.wx = 0; slot.wy = 0; slot.wz = 0;
          slot.sleeping = true;
          for (let k = 0; k < slot.nodeCount; k++) {
            const ni = nIds[k];
            S.nodeDetached[ni] = 2;
            S.sx[ni] = px[ni];
            S.sy[ni] = py[ni];
            S.sz[ni] = pz[ni];
            vx[ni] = 0; vy[ni] = 0; vz[ni] = 0;
          }
        }
      } else {
        slot.sleepTimer = 0;
      }
    }
  }

  // ================================================================ rendering

  /** Interpolate physics state, update root transform, skin meshes and place wheels. */
  render(alpha: number, frameDt: number): void {
    const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    const safeDt = Number.isFinite(frameDt) && frameDt >= 0 ? Math.min(frameDt, 0.1) : 0;
    const S = this.solver;
    const n = S.nodeCount;
    const W = this.renderWorld, L = this.renderLocal;
    for (let i = 0; i < n; i++) {
      const wx = S.sx[i] + (S.px[i] - S.sx[i]) * safeAlpha;
      const wy = S.sy[i] + (S.py[i] - S.sy[i]) * safeAlpha;
      const wz = S.sz[i] + (S.pz[i] - S.sz[i]) * safeAlpha;
      W[i * 3] = Number.isFinite(wx) ? wx : 0;
      W[i * 3 + 1] = Number.isFinite(wy) ? wy : 0.5;
      W[i * 3 + 2] = Number.isFinite(wz) ? wz : 0;
    }
    this.frameFromRender(W);
    const F = this.frame;
    const ox = F[0], oy = F[1], oz = F[2];
    for (let i = 0; i < n; i++) {
      const dx = W[i * 3] - ox, dy = W[i * 3 + 1] - oy, dz = W[i * 3 + 2] - oz;
      L[i * 3] = dx * F[3] + dy * F[4] + dz * F[5];
      L[i * 3 + 1] = dx * F[6] + dy * F[7] + dz * F[8];
      L[i * 3 + 2] = dx * F[9] + dy * F[10] + dz * F[11];
    }
    this.rootMatrix.set(
      F[3], F[6], F[9], ox,
      F[4], F[7], F[10], oy,
      F[5], F[8], F[11], oz,
      0, 0, 0, 1,
    );
    this.root.matrix.copy(this.rootMatrix);
    this.root.matrixWorldNeedsUpdate = true;

    this.deformer.update(L, this.solver.nodeDetached);
    this.glass.update(safeDt, S.world);

    // Realistic engine block torque rock, idle/high-RPM vibration & crash deformation around enginePivot
    const engD = this.engineDmg;
    const effThrottleNow = this.replayBrakeOverride >= 0 ? 0 : this.input.throttle;
    const targetTorqueRoll = this.engineStalled
      ? 0
      : -effThrottleNow * 0.055 * (this.gear === -1 ? -1 : 1) * (0.4 + 0.6 * Math.min(1, this.engineRpm / 7500));
    this.engineTorqueRoll += (targetTorqueRoll - this.engineTorqueRoll) * Math.min(1, safeDt * 14);
    const rpmNormVib = Math.max(0, Math.min(1, (this.engineRpm - 800) / 6800));
    this.engineVibPhase += safeDt * (38 + rpmNormVib * 85);
    const vibRoll = this.engineStalled
      ? 0
      : Math.sin(this.engineVibPhase) * (0.0045 + rpmNormVib * 0.0035 + engD * 0.012);
    const tiltDir = this.telemetry.midRearEngine ? 1 : -1;
    const asym = this.axleDmg[0] - this.axleDmg[1];
    this.engineMount.position.set(this.enginePivot[0], this.enginePivot[1], this.enginePivot[2]);
    this.engineMount.rotation.set(
      tiltDir * engD * 0.16,
      asym * 0.12,
      asym * 0.18 + this.engineTorqueRoll + vibRoll,
    );
    if (engD > 0.01) {
      this.engineMount.scale.set(1 + engD * 0.06, 1 + engD * 0.08, Math.max(0.70, 1 - engD * 0.28));
    } else {
      this.engineMount.scale.set(1, 1, 1);
    }

    // Emit 3D fluid streams, falling droplets, easeOut puddles/trails & steam/vapor from exact deformed ruptured nodes (zero GC)
    const r3 = this.radiatorNode * 3;
    const oa3 = this.oilPanNodeA * 3;
    const ob3 = this.oilPanNodeB * 3;
    const f3 = this.fuelTankNode * 3;
    const fe = this.fluidEmit;
    fe.radX = W[r3];
    fe.radY = W[r3 + 1];
    fe.radZ = W[r3 + 2];
    fe.oilX = 0.5 * (W[oa3] + W[ob3]);
    fe.oilY = 0.5 * (W[oa3 + 1] + W[ob3 + 1]);
    fe.oilZ = 0.5 * (W[oa3 + 2] + W[ob3 + 2]);
    fe.fuelX = W[f3];
    fe.fuelY = W[f3 + 1];
    fe.fuelZ = W[f3 + 2];
    const ref0 = this.refNodes[0];
    fe.carVx = S.vx[ref0];
    fe.carVy = S.vy[ref0];
    fe.carVz = S.vz[ref0];
    // Trigger high-G metallic sparks & collision dust burst at active obstacle OR heavy ground/roof slam contact points
    if (this.impactFxCooldown > 0) this.impactFxCooldown -= safeDt;
    if (this.scrapeFxCooldown > 0) this.scrapeFxCooldown -= safeDt;
    if (S.lastImpact > 5.8 && this.impactFxCooldown <= 0 && this.replayBrakeOverride < 0) {
      let sx = ox, sy = oy, sz = oz;
      let hitCount = 0;
      for (let i = 0; i < S.nodeCount; i++) {
        if (S.nodeDetached[i] !== 0) continue;
        if (!S.cObstacle[i] && !S.cHit[i]) continue;
        if (hitCount === 0) { sx = 0; sy = 0; sz = 0; }
        sx += W[i * 3];
        sy += W[i * 3 + 1];
        sz += W[i * 3 + 2];
        hitCount++;
      }
      if (hitCount > 0) {
        const inv = 1 / hitCount;
        sx *= inv; sy *= inv; sz *= inv;
      }
      this.fluids.emitImpactBurst(sx, sy, sz, Math.min(1.5, S.lastImpact / 16));
      this.impactFxCooldown = 0.14;
    } else if (this.scrapeFxCooldown <= 0 && this.replayBrakeOverride < 0) {
      // Tangential metal scrape sparks during high-speed guardrail grinds, roof slides & bottoming scrapes
      const carSpdSq = fe.carVx * fe.carVx + fe.carVy * fe.carVy + fe.carVz * fe.carVz;
      if (carSpdSq > 44) { // > ~24 km/h
        let scx = 0, scy = 0, scz = 0, scCount = 0;
        for (let i = 0; i < S.nodeCount; i++) {
          if (S.nodeDetached[i] !== 0 || S.group[i] === 2) continue; // skip detached debris & wheel spindle hubs
          if (!S.cObstacle[i] && !(S.cHit[i] && F[7] < 0.72)) continue; // barrier grind or tilted/inverted body-on-asphalt slide
          scx += W[i * 3];
          scy += W[i * 3 + 1];
          scz += W[i * 3 + 2];
          scCount++;
        }
        if (scCount > 0) {
          const inv = 1 / scCount;
          const spd = Math.sqrt(carSpdSq);
          this.fluids.emitScrapeSparks(
            scx * inv,
            scy * inv,
            scz * inv,
            -fe.carVx * 0.45,
            Math.abs(fe.carVy) * 0.2,
            -fe.carVz * 0.45,
            Math.min(1.25, (spd - 6.0) / 18.0),
          );
          this.scrapeFxCooldown = 0.045;
        }
      }
    }

    // Zero-GC tire drift smoke / wet spray & skidmarks when tires genuinely exceed physical slip threshold
    this.tireSmokeTimer -= safeDt;
    const allowSmokeBurst = this.tireSmokeTimer <= 0;
    let emittedSmoke = false;
    const speedAbsNow = Math.abs(this.speed);
    const allowSlipFX = this.replayBrakeOverride < 0;
    const assistCalm = this.tcsEnabled && this.escEnabled && this.input.handbrake === 0;
    // When TCS + ESC are active (and handbrake is off), normal mild cornering stays clean;
    // drifts above ~12.5° slip or wheelspin emit dense smoke clouds and twin rubber skidmarks.
    const slipThresh = assistCalm ? 0.85 : 0.55;
    const minSlideSpeed = assistCalm ? 3.5 : 2.0;
    for (let w = 0; w < 4; w++) {
      const Wh = this.wheels[w];
      if (!allowSlipFX) {
        Wh.hasPrevSkid = false;
        continue;
      }
      // Loose-surface kick-up is tinted by the surface kind reported by the
      // map (GroundSample.fx): snow = white, ice = pale blue, dirt/sand =
      // brown. Generic maps keep the legacy low-mu dust. Asphalt/rock: none.
      const fxKind = Wh.surfaceFx;
      const isLooseSurface = Wh.contact && !Wh.detached && this.wetness < 0.35 &&
        (fxKind === SURFACE_FX_SNOW || fxKind === SURFACE_FX_ICE || fxKind === SURFACE_FX_DIRT ||
          (fxKind === SURFACE_FX_GENERIC && Wh.surfaceMu <= 0.78));
      const isBurnoutSpin = Wh.driven && Math.abs(Wh.slipRatio) > 0.30 && Math.abs(Wh.omega) > 6.5 && (this.input.throttle > 0.20 || this.input.handbrake > 0);
      const isHardSlide = Wh.combinedSlip > slipThresh && speedAbsNow > minSlideSpeed && (!assistCalm || Math.abs(Wh.slip) > 0.22 || Math.abs(Wh.slipRatio) > 0.35);
      const isUndersteerPush = Wh.front && Math.abs(Wh.slip) > 0.19 && speedAbsNow > 6.5;
      const isSliding = Wh.contact && !Wh.detached && (isHardSlide || isUndersteerPush || isBurnoutSpin);

      // Pooled loose-surface kick-up clouds (zero per-frame allocations).
      // Ice throws far less material than snow/dirt, hence the lower gain.
      if (isLooseSurface && allowSmokeBurst && (speedAbsNow > 4.5 || isSliding)) {
        const dustK = Math.min(1.0, (speedAbsNow - 3.5) / 22.0 + (isSliding ? 0.38 : 0)) *
          (fxKind === SURFACE_FX_ICE ? 0.45 : 1.0);
        this.fluids.emitSurfaceDustFX(
          Wh.contactX, Wh.contactY, Wh.contactZ, dustK,
          fxKind === SURFACE_FX_SNOW ? SURFACE_SPRAY_COLORS.snow
            : fxKind === SURFACE_FX_ICE ? SURFACE_SPRAY_COLORS.ice
            : SURFACE_SPRAY_COLORS.dirt,
        );
        emittedSmoke = true;
      }

      if (!isSliding) {
        Wh.hasPrevSkid = false;
        continue;
      }
      const cx = Wh.contactX, cy = Wh.contactY, cz = Wh.contactZ;
      const spinBoost = Wh.driven ? Math.min(1.0, Math.abs(Wh.slipRatio) * 0.95) : 0;
      const intensity = Math.min(1.0, Math.max((Wh.combinedSlip - (slipThresh - 0.10)) * 1.15, Math.abs(Wh.slipRatio) * 0.72, spinBoost));
      if (!Wh.hasPrevSkid) {
        Wh.prevSkidX = cx;
        Wh.prevSkidZ = cz;
        Wh.hasPrevSkid = true;
        if (allowSmokeBurst && isBurnoutSpin) {
          this.fluids.emitTireSlipFX(cx, cy, cz, F[9], F[11], 0, intensity, this.wetness, fxKind !== SURFACE_FX_ICE, fxKind !== SURFACE_FX_SNOW && fxKind !== SURFACE_FX_ICE);
          emittedSmoke = true;
        }
      } else {
        const dx = cx - Wh.prevSkidX;
        const dz = cz - Wh.prevSkidZ;
        const dist = Math.hypot(dx, dz);
        if (dist >= 0.22 || (allowSmokeBurst && isBurnoutSpin)) {
          const midX = (cx + Wh.prevSkidX) * 0.5;
          const midZ = (cz + Wh.prevSkidZ) * 0.5;
          const dirX = dist > 0.01 ? dx / dist : F[9];
          const dirZ = dist > 0.01 ? dz / dist : F[11];
          this.fluids.emitTireSlipFX(
            dist >= 0.22 ? midX : cx,
            cy,
            dist >= 0.22 ? midZ : cz,
            dirX,
            dirZ,
            dist >= 0.22 ? dist : 0,
            intensity,
            this.wetness,
            allowSmokeBurst && fxKind !== SURFACE_FX_ICE,
            fxKind !== SURFACE_FX_SNOW && fxKind !== SURFACE_FX_ICE,
          );
          if (allowSmokeBurst) emittedSmoke = true;
          if (dist >= 0.22) {
            Wh.prevSkidX = cx;
            Wh.prevSkidZ = cz;
          }
        }
      }
    }
    if (emittedSmoke) this.tireSmokeTimer = 0.032;

    fe.coolantSeverity = this.coolantSeverity;
    fe.oilSeverity = this.oilSeverity;
    fe.fuelSeverity = this.fuelSeverity;
    fe.engineDamage = engD;
    this.fluids.update(safeDt, S.world, fe);

    const chassisYaw = Math.atan2(F[9], F[11]);
    for (let w = 0; w < 4; w++) {
      const Wh = this.wheels[w];
      if (this.replayBrakeOverride < 0) {
        Wh.spin += Wh.shownAngularVelocity * safeDt;
        if (Wh.spin > 1e4 || Wh.spin < -1e4 || !Number.isFinite(Wh.spin)) Wh.spin = 0;
      }
      Wh.spinner.rotation.x = Wh.spin;

      if (Wh.detached) {
        this.wDispY[w] = -0.14;
        // Transform world-space detached wheel coordinates into `this.root` local space (zero scene-graph churn!)
        const dx = Wh.detX - ox, dy = Wh.detY - oy, dz = Wh.detZ - oz;
        Wh.knuckle.position.set(
          dx * F[3] + dy * F[4] + dz * F[5],
          dx * F[6] + dy * F[7] + dz * F[8],
          dx * F[9] + dy * F[10] + dz * F[11],
        );
        Wh.knuckle.rotation.set(0, Wh.detYaw - chassisYaw, Wh.left ? -0.45 : 0.45);
        continue;
      }

      const wi0 = Wh.nodes[0], wi2 = Wh.nodes[2];
      const wFloorSum = (Wh.weights[0] + Wh.weights[2]) || 1;
      const wf0 = Wh.weights[0] / wFloorSum;
      const wf2 = Wh.weights[2] / wFloorSum;
      const fxLocal = L[wi0 * 3] * wf0 + L[wi2 * 3] * wf2;
      const fyLocal = L[wi0 * 3 + 1] * wf0 + L[wi2 * 3 + 1] * wf2;
      const fzLocal = L[wi0 * 3 + 2] * wf0 + L[wi2 * 3 + 2] * wf2;
      const R = this.restLocal;
      const rxF = R[wi0 * 3] * wf0 + R[wi2 * 3] * wf2;
      const ryF = R[wi0 * 3 + 1] * wf0 + R[wi2 * 3 + 1] * wf2;
      const rzF = R[wi0 * 3 + 2] * wf0 + R[wi2 * 3 + 2] * wf2;
      const rb = this.handling.rigidFrameBlend;
      const lb = 1 - rb;

      const s = Wh.sPrev + (Wh.s - Wh.sPrev) * safeAlpha;
      const flatDrop = Wh.tyreFlat * Wh.radius * 0.14;
      this.wDispY[w] = this.suspTop - s - flatDrop;
      Wh.knuckle.position.set(
        Wh.hardLocal[0] * rb + (fxLocal + Wh.hardLocal[0] - rxF) * lb,
        (Wh.hardLocal[1] * rb + (fyLocal + Wh.hardLocal[1] - ryF) * lb) - s - flatDrop,
        Wh.hardLocal[2] * rb + (fzLocal + Wh.hardLocal[2] - rzF) * lb,
      );
      // Visual deflated tire squash (flatter vertically, slightly wider sidewall bulge)
      if (Wh.tyreFlat > 0.005) {
        Wh.knuckle.scale.set(1 + Wh.tyreFlat * 0.07, 1 - Wh.tyreFlat * 0.15, 1 + Wh.tyreFlat * 0.05);
      } else {
        Wh.knuckle.scale.set(1, 1, 1);
      }
      // Visible bent-axle wheel wobble + rhythmic rim-thump wobble on flat tires
      const axleWobble = this.axleDmg[w] > 0.15 ? Math.sin(Wh.spin) * this.axleDmg[w] * 0.14 : 0;
      const flatWobble = Wh.tyreFlat > 0.12 ? Math.sin(Wh.spin * 2) * Wh.tyreFlat * 0.055 : 0;
      const wobble = axleWobble + flatWobble;
      const staticCamberZ = -(Wh.front ? this.customFrontCamberRad : this.customRearCamberRad) * (Wh.left ? 1 : -1);
      // Display-only steering smoothing at 200 deg/s (Steering by turn radius / Wheel spin and inertia)
      Wh.visualSteerAngle = this.replayBrakeOverride >= 0
        ? Wh.steer
        : moveTowards(Wh.visualSteerAngle, Wh.steer, VISUAL_STEER_SPEED * DEG_TO_RAD * safeDt);
      Wh.knuckle.rotation.set(0, Wh.visualSteerAngle + wobble * 0.65, (Wh.left ? -Wh.bentCamber : Wh.bentCamber) + Wh.camberDyn + staticCamberZ + wobble);
    }
    if (this.animatedParts.length > 0) {
      if (this.replayBrakeOverride < 0) {
        this.driveshaftSpin += 0.5 * (this.wheels[2].omega + this.wheels[3].omega) * 3.15 * safeDt;
        if (this.driveshaftSpin > 1e4 || this.driveshaftSpin < -1e4 || !Number.isFinite(this.driveshaftSpin)) this.driveshaftSpin = 0;
      }
      const effThrPedal = this.replayBrakeOverride >= 0 ? 0 : this.input.throttle;
      const effBrkPedal = this.replayBrakeOverride >= 0 ? this.replayBrakeOverride : this.input.brake;
      const rpmFrac = Math.max(0, Math.min(1, this.engineRpm / 8000));
      const spdFrac = Math.max(0, Math.min(1, (Math.abs(this.speed) * 3.6) / 300));
      const tempFrac = Math.max(0, Math.min(1, (this.engineTemp - 50) / 80));
      const fuelFrac = Math.max(0, Math.min(1, this.fuelLevel));
      for (let i = 0; i < this.animatedParts.length; i++) {
        const p = this.animatedParts[i];
        switch (p.kind) {
          case 'steeringWheel':
            this.animAxis.set(p.axis[0], p.axis[1], p.axis[2]);
            p.group.setRotationFromAxisAngle(this.animAxis, this.steerAngle * 6.8);
            break;
          case 'signalStalk':
            this.animAxis.set(p.axis[0], p.axis[1], p.axis[2]);
            p.group.setRotationFromAxisAngle(this.animAxis, Math.max(-0.18, Math.min(0.18, -this.steerAngle * 0.22)));
            break;
          case 'gasPedal':
            p.group.rotation.x = effThrPedal * 0.22;
            break;
          case 'brakePedal':
            p.group.rotation.x = -effBrkPedal * 0.24;
            break;
          case 'needleTacho':
            this.animAxis.set(p.axis[0], p.axis[1], p.axis[2]);
            p.group.setRotationFromAxisAngle(this.animAxis, 2.15 - rpmFrac * 4.30);
            break;
          case 'needleSpeedo':
            this.animAxis.set(p.axis[0], p.axis[1], p.axis[2]);
            p.group.setRotationFromAxisAngle(this.animAxis, 2.15 - spdFrac * 4.30);
            break;
          case 'needleTemp':
            this.animAxis.set(p.axis[0], p.axis[1], p.axis[2]);
            p.group.setRotationFromAxisAngle(this.animAxis, 0.85 - tempFrac * 1.70);
            break;
          case 'needleFuel':
            this.animAxis.set(p.axis[0], p.axis[1], p.axis[2]);
            p.group.setRotationFromAxisAngle(this.animAxis, 0.85 - fuelFrac * 1.70);
            break;
          case 'strut': {
            const wIdx = p.wheelIndex ?? 0;
            const dy = this.wDispY[wIdx];
            const span = Math.max(0.08, p.span);
            p.group.scale.set(1, Math.max(0.45, Math.min(1.45, (span - dy) / span)), 1);
            if (wIdx < 2) p.group.rotation.y = this.wheels[wIdx].steer * 0.65;
            break;
          }
          case 'controlArm': {
            const wIdx = p.wheelIndex ?? 0;
            const sgn = p.sideSign ?? 1;
            p.group.rotation.z = sgn * Math.atan2(this.wDispY[wIdx], Math.max(0.08, p.span));
            break;
          }
          case 'tieRod': {
            const wIdx = p.wheelIndex ?? 0;
            const sgn = p.sideSign ?? 1;
            const Wh = this.wheels[wIdx];
            p.group.position.set(p.pivot[0] + Wh.steer * p.axis[2], p.pivot[1], p.pivot[2]);
            p.group.rotation.z = sgn * Math.atan2(this.wDispY[wIdx], Math.max(0.08, p.span));
            break;
          }
          case 'frontHub': {
            const wIdx = p.wheelIndex ?? 0;
            const Wh = this.wheels[wIdx];
            p.group.visible = !Wh.detached;
            p.group.position.set(p.pivot[0], p.pivot[1] + this.wDispY[wIdx], p.pivot[2]);
            p.group.rotation.set(0, Wh.steer, (Wh.left ? -Wh.bentCamber : Wh.bentCamber) + Wh.camberDyn);
            break;
          }
          case 'swayBar': {
            const dyL = this.wDispY[0], dyR = this.wDispY[1];
            p.group.position.set(p.pivot[0], p.pivot[1] + 0.5 * (dyL + dyR) * 0.35, p.pivot[2]);
            p.group.rotation.z = Math.atan2(dyL - dyR, Math.max(0.4, p.span)) * 0.85;
            break;
          }
          case 'driveshaft':
            p.group.rotation.z = this.driveshaftSpin;
            break;
          case 'halfShaft': {
            const wIdx = p.wheelIndex ?? 2;
            const Wh = this.wheels[wIdx];
            const sgn = p.sideSign ?? 1;
            p.group.visible = !Wh.detached;
            p.group.rotation.z = sgn * Math.atan2(this.wDispY[wIdx], Math.max(0.10, p.span));
            if (p.innerGroup) p.innerGroup.rotation.x = Wh.spin;
            break;
          }
          case 'exhaust': {
            const vibY = this.engineStalled ? 0 : Math.sin(this.engineVibPhase * 1.3) * (0.0022 + rpmNormVib * 0.0025);
            p.group.position.set(p.pivot[0], p.pivot[1] + vibY, p.pivot[2]);
            p.group.rotation.z = this.engineTorqueRoll * 0.28 + vibRoll * 1.35;
            break;
          }
        }
      }
    }
    if (this.spoilerGroup) {
      const speedKmh = Math.abs(this.speed) * 3.6;
      const effBrk = this.replayBrakeOverride >= 0 ? this.replayBrakeOverride : Math.max(this.input.brake, this.input.handbrake);
      const airbrake = speedKmh > 35 && effBrk > 0.25;
      const rawDeploy = airbrake ? 1.0 : Math.max(0, Math.min(1, (speedKmh - 45) / 70));
      if (rawDeploy > 0.05) {
        this.spoilerHoldTimer = 1.6;
      } else if (this.spoilerHoldTimer > 0) {
        this.spoilerHoldTimer = Math.max(0, this.spoilerHoldTimer - safeDt);
      }
      const targetDeploy = rawDeploy > 0.05 ? rawDeploy : this.spoilerHoldTimer > 0 ? this.spoilerDeploy : 0;
      const targetPitch = airbrake ? 0.56 : targetDeploy * 0.15;
      const isRising = targetDeploy > this.spoilerDeploy;
      const deployRate = Math.min(1, safeDt * (airbrake ? 8.0 : isRising ? 4.2 : 2.2));
      const pitchRate = Math.min(1, safeDt * (airbrake ? 9.5 : 3.8));
      this.spoilerDeploy += (targetDeploy - this.spoilerDeploy) * deployRate;
      this.spoilerPitch += (targetPitch - this.spoilerPitch) * pitchRate;
      this.spoilerGroup.position.set(
        this.spoilerPivot[0],
        this.spoilerPivot[1] + this.spoilerDeploy * 0.22,
        this.spoilerPivot[2] - this.spoilerDeploy * 0.08,
      );
      this.spoilerGroup.rotation.x = this.spoilerPitch;
    }
    // Headlights run independently on 12V battery power (not coupled to engine failure) and break independently on corner impacts
    const hlOn = this.headlightsOn;
    const nf = this.nightFactor;
    const hlLActive = hlOn && !this.headlightBrokenL;
    const hlRActive = hlOn && !this.headlightBrokenR;
    const hlBeamIntensity = 38.0 + nf * 28.0;
    const hlBeamDist = 58 + nf * 20;
    this.headlightL.intensity = hlLActive ? hlBeamIntensity : 0;
    this.headlightR.intensity = hlRActive ? hlBeamIntensity : 0;
    // Zero-intensity lights still cost a per-fragment evaluation in every
    // lit material; removing them from the light list in daytime is
    // image-identical (one program variant swap when toggled).
    this.headlightL.visible = hlLActive;
    this.headlightR.visible = hlRActive;
    this.headlightL.distance = hlBeamDist;
    this.headlightR.distance = hlBeamDist;
    const anyHeadlightActive = hlLActive || hlRActive;
    const anyDrlIntact = !this.headlightBrokenL || !this.headlightBrokenR;
    if (this.src.drlMaterials) {
      const drlBase = 2.4 + nf * 0.8;
      const drlEmissive = !anyDrlIntact ? 0 : (this.headlightBrokenL || this.headlightBrokenR) ? drlBase * 0.62 : drlBase;
      for (let i = 0; i < this.src.drlMaterials.length; i++) {
        this.src.drlMaterials[i].emissiveIntensity = drlEmissive;
      }
    }
    if (this.src.headlightMaterials) {
      const hlFull = 3.2 + nf * 1.4;
      const hlEmissive = hlLActive && hlRActive ? hlFull : anyHeadlightActive ? hlFull * 0.56 : 0.06;
      for (let i = 0; i < this.src.headlightMaterials.length; i++) {
        this.src.headlightMaterials[i].emissiveIntensity = hlEmissive;
      }
    }

    const effBrakeIn = this.replayBrakeOverride >= 0 ? this.replayBrakeOverride : this.input.brake;
    const brakeLit = effBrakeIn > 0.05 || (this.replayBrakeOverride < 0 && this.input.handbrake > 0);
    const speedKmhNow = Math.abs(this.speed) * 3.6;
    const absFlash = this.replayBrakeOverride < 0 && this.absActive && speedKmhNow > 25 && Math.sin(this.absPhase * 0.55) > 0;
    // Crisp L-shaped LED taillight tubes: dark ruby when lights OFF, blazing pure crimson when lights ON, intense flare on brake
    const runningOn = hlOn || this.wetness > 0.15;
    const nightTailBoost = 1 + nf * 0.25;
    const tailEmissive = (absFlash ? 5.0 : brakeLit ? 4.2 : runningOn ? 2.4 : 0.15) * (runningOn || brakeLit || absFlash ? nightTailBoost : 1);
    const tailHex = absFlash ? 0xff1808 : brakeLit ? 0xff0604 : runningOn ? 0xff0006 : 0x4a0406;
    const tailBaseCol = runningOn || brakeLit || absFlash ? 0xff0008 : 0x3b0406;
    this.src.materials.taillight.color.setHex(tailBaseCol);
    this.src.materials.taillight.emissive.setHex(tailHex);
    this.src.materials.taillight.emissiveIntensity = tailEmissive;
    if (this.src.taillightMaterials) {
      for (let i = 0; i < this.src.taillightMaterials.length; i++) {
        const tm = this.src.taillightMaterials[i];
        tm.color?.setHex(tailBaseCol);
        tm.emissive?.setHex(tailHex);
        tm.emissiveIntensity = tailEmissive;
      }
    }
    if (this.src.reverseMaterials) {
      const revLit = this.telemetry.gear === 'R' ? 2.6 + nf * 1.2 : 0;
      for (let i = 0; i < this.src.reverseMaterials.length; i++) {
        this.src.reverseMaterials[i].emissiveIntensity = revLit;
      }
    }
    // Vivid crimson road-reflection pool & optical LED bloom when lights are ON or braking
    // Clamped to 0.4–0.8 so the red pool stays local to the lens (no bodywork/ground bleed)
    const tailLightBase = absFlash ? 0.8 : brakeLit ? 0.65 : runningOn ? 0.4 : 0;
    this.rearBounceLight.intensity = tailLightBase > 0 ? Math.min(0.8, tailLightBase * (1 + this.wetness * 0.15 + nf * 0.1)) : 0;
    this.rearBounceLight.visible = tailLightBase > 0;
    const showTailHalo = runningOn || brakeLit || absFlash;
    this.tailHaloL.visible = showTailHalo;
    this.tailHaloR.visible = showTailHalo;
    if (showTailHalo) {
      this.tailHaloMat.opacity = absFlash ? 0.78 : brakeLit ? 0.7 : 0.45;
      const haloScaleX = absFlash ? 0.54 : brakeLit ? 0.5 : 0.42;
      const haloScaleY = absFlash ? 0.26 : brakeLit ? 0.24 : 0.2;
      this.tailHaloL.scale.set(haloScaleX, haloScaleY, 1);
      this.tailHaloR.scale.set(haloScaleX, haloScaleY, 1);
    }
  }

  private frameFromRender(W: Float32Array): void {
    const [a, b, c, d] = this.refNodes;
    const sx = this.solver.qx, sy = this.solver.qy, sz = this.solver.qz;
    const keep = this.keep;
    for (let k = 0; k < 4; k++) {
      const r = this.refNodes[k];
      keep[k * 3] = sx[r]; keep[k * 3 + 1] = sy[r]; keep[k * 3 + 2] = sz[r];
      sx[r] = W[r * 3]; sy[r] = W[r * 3 + 1]; sz[r] = W[r * 3 + 2];
    }
    this.updateFrame(sx, sy, sz);
    for (let k = 0; k < 4; k++) {
      const r = this.refNodes[k];
      sx[r] = keep[k * 3]; sy[r] = keep[k * 3 + 1]; sz[r] = keep[k * 3 + 2];
    }
    void a; void b; void c; void d;
  }
  private readonly keep = new Float64Array(12);

  /** World-space body frame: origin, left (X), up (Y), forward (Z). */
  getFrame(): Float64Array { return this.frame; }

  updateTelemetry(): VehicleTelemetry {
    const S = this.solver;
    const T = this.telemetry;
    T.speedKmh = Math.abs(this.speed) * 3.6;
    T.transmissionMode = this.transmissionMode;
    if (this.transmissionMode === 'auto') {
      T.gear = Math.abs(this.speed) < 0.3 && this.input.throttle === 0 && this.input.brake === 0
        ? 'N'
        : this.gear === -1
          ? 'R'
          : `D${this.autoGear}`;
    } else if (this.transmissionMode === 'semi') {
      T.gear = this.manualGear === 0 ? 'N' : this.manualGear === -1 ? 'R' : `D${this.autoGear}`;
    } else {
      T.gear = this.manualGear === 0 ? 'N' : this.manualGear === -1 ? 'R' : String(this.manualGear);
    }
    T.rpm = Math.round(this.engineRpm);
    T.throttle = this.input.throttle; T.brake = this.input.brake; T.steer = this.input.steer;
    T.absActive = this.absActive;
    let maxSlip = 0;
    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      if (W.contact && !W.detached) {
        const s = Math.max(Math.abs(W.slip), W.combinedSlip * 0.42);
        if (s > maxSlip) maxSlip = s;
      }
    }
    T.maxTireSlip = maxSlip;
    T.shiftCount = this.shiftCount;
    T.gForce = this.gFiltered;
    T.peakGForce = this.peakG;
    T.impactKmh = S.lastImpact * 3.6;
    T.peakImpactKmh = S.peakImpact * 3.6;
    T.absorbedKJ = S.plasticWork / 1000;
    const travel = Math.max(0.05, this.sMax - this.sMin);
    for (let w = 0; w < 4; w++) {
      T.suspCompression[w] = this.wheels[w].detached
        ? 0
        : Math.max(0, Math.min(1, (this.sMax - this.wheels[w].s) / travel));
    }
    // Recount every frame: beams can also break while settling after a
    // Repair/Respawn (no impact flag), and the HUD must never show a
    // stale count in either direction.
    {
      let broken = 0;
      for (let j = 0; j < S.beamCount; j++) if (S.flags[j] & BEAM_BROKEN) broken++;
      this.maxBroken = Math.max(this.maxBroken, broken);
      T.brokenBeams = broken;
    }
    // Damage diagram coherence: beam-zone plastic work alone can stay near
    // zero while a panel is visibly torn (side/trunk meshes skin to nodes
    // whose beams belong to other zones, and the hood/trunk snap-back
    // clears their zone damage). Floor every zone with the actual peak
    // visual displacement of its deform group so the diagram can never
    // show all-green over a visibly broken car. ~2 cm of panel movement
    // is still green; ~37 cm saturates.
    const nowMs = performance.now();
    if (nowMs - this.groupVisualDispAt > 200) {
      this.groupVisualDispAt = nowMs;
      this.deformer.groupMaxDisp(this.groupVisualDisp);
    }
    const vis = (g: DeformGroup): number =>
      Math.max(0, Math.min(1, (this.groupVisualDisp[g] - 0.02) / 0.35));
    const visSide = Math.max(vis(DeformGroup.SideL), vis(DeformGroup.SideR));
    const visDoor = Math.max(vis(DeformGroup.DoorL), vis(DeformGroup.DoorR));
    T.damage.front = Math.max(
      Math.min(1, (S.zoneDamageRatio(Zone.Crumple) + S.zoneDamageRatio(Zone.Longeron)) * 0.75),
      vis(DeformGroup.BumperF) * 0.9,
      vis(DeformGroup.Hood) * 0.5,
    );
    T.damage.cabin = Math.max(S.zoneDamageRatio(Zone.Cabin) * 2, vis(DeformGroup.Body) * 0.4);
    T.damage.rear = Math.max(
      S.zoneDamageRatio(Zone.Trunk),
      vis(DeformGroup.Trunk),
      vis(DeformGroup.BumperR) * 0.9,
      visSide * 0.7,
    );
    T.damage.hood = Math.max(S.zoneDamageRatio(Zone.Hood), vis(DeformGroup.Hood));
    T.damage.bumpers = Math.max(
      S.zoneDamageRatio(Zone.Bumper),
      vis(DeformGroup.BumperF),
      vis(DeformGroup.BumperR),
    );
    T.damage.fenders = Math.max(
      S.zoneDamageRatio(Zone.Fender),
      visSide,
      visDoor,
      vis(DeformGroup.Body) * 0.6,
    );
    T.damage.engine = this.engineDmg;
    T.headlightsOn = this.headlightsOn;
    T.mech.engineHealth = Math.max(0, 1 - this.engineDmg);
    T.mech.engineStalled = this.engineStalled;
    T.mech.engineBroken = this.engineBroken;
    T.mech.engineTemp = Math.round(this.engineTemp);
    T.mech.overheating = this.engineTemp >= 112;
    T.mech.radiatorDamaged = this.radiatorDamaged;
    T.mech.fuelLevel = this.fuelLevel;
    T.mech.coolantLevel = this.coolantLevel;
    T.mech.frontAxleDamage = this.frontAxleDmg;
    T.mech.rearAxleDamage = this.rearAxleDmg;
    T.mech.axleDamage[0] = this.axleDmg[0];
    T.mech.axleDamage[1] = this.axleDmg[1];
    T.mech.axleDamage[2] = this.axleDmg[2];
    T.mech.axleDamage[3] = this.axleDmg[3];
    T.mech.flatTires[0] = this.wheels[0].tyreFlat > 0.35;
    T.mech.flatTires[1] = this.wheels[1].tyreFlat > 0.35;
    T.mech.flatTires[2] = this.wheels[2].tyreFlat > 0.35;
    T.mech.flatTires[3] = this.wheels[3].tyreFlat > 0.35;
    T.mech.headlightBrokenL = this.headlightBrokenL;
    T.mech.headlightBrokenR = this.headlightBrokenR;
    T.mech.steeringDamage = this.steeringDmg;
    T.mech.steeringLocked = this.steeringLocked;
    T.mech.steeringBiasDeg = Math.round((this.steeringLocked ? this.steeringLockAngle : this.steeringBias) * (180 / Math.PI));
    T.mech.oilLeak = this.oilLeak;
    T.mech.coolantLeak = this.coolantLeak;
    T.mech.fuelLeak = this.fuelLeak;
    T.mech.coolantSeverity = this.coolantSeverity;
    T.mech.oilSeverity = this.oilSeverity;
    T.mech.fuelSeverity = this.fuelSeverity;
    for (let i = 0; i < this.parts.length; i++) T.parts[i].state = this.parts[i].state;
    T.skinnedVerts = this.deformer.lastSkinnedVerts;
    return T;
  }

  /** Zero-GC helper writing world contact-patch positions & grounded flags for all 4 wheels. */
  getWheelContactPositions(outPos: Float32Array, outGrounded: Uint8Array): void {
    const F = this.frame;
    const S = this.solver;
    const ox = F[0], oy = F[1], oz = F[2];
    const Xx = F[3], Xy = F[4], Xz = F[5];
    const Yx = F[6], Yy = F[7], Yz = F[8];
    const Zx = F[9], Zy = F[10], Zz = F[11];
    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      if (W.detached || !W.contact) {
        outGrounded[w] = 0;
        continue;
      }
      outGrounded[w] = 1;
      const hub = W.hubNode;
      if (hub >= 0 && hub < S.nodeCount) {
        outPos[w * 3] = S.px[hub];
        outPos[w * 3 + 1] = S.py[hub] - W.radius * 0.85;
        outPos[w * 3 + 2] = S.pz[hub];
      } else {
        const lx = W.hardLocal[0], ly = W.hardLocal[1] - W.s - W.radius, lz = W.hardLocal[2];
        outPos[w * 3] = ox + Xx * lx + Yx * ly + Zx * lz;
        outPos[w * 3 + 1] = oy + Xy * lx + Yy * ly + Zy * lz;
        outPos[w * 3 + 2] = oz + Xz * lx + Yz * ly + Zz * lz;
      }
    }
  }

  /** Zero-GC replay wheel state capture (stride 11 per wheel). */
  writeReplayWheels(out: Float32Array, offset: number): void {
    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      const o = offset + w * REPLAY_WHEEL_STRIDE;
      out[o] = W.s;
      out[o + 1] = W.spin;
      out[o + 2] = W.steer;
      out[o + 3] = W.detached ? 1 : 0;
      out[o + 4] = W.detX;
      out[o + 5] = W.detY;
      out[o + 6] = W.detZ;
      out[o + 7] = W.detYaw;
      out[o + 8] = W.tyreFlat;
      out[o + 9] = W.bentCamber;
      out[o + 10] = this.axleDmg[w];
    }
  }

  /** Restores wheel states from a replay snapshot (zero GC). */
  applyReplayWheels(buf: Float32Array, offset: number): void {
    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      const o = offset + w * REPLAY_WHEEL_STRIDE;
      W.s = buf[o]; W.sPrev = buf[o];
      W.spin = buf[o + 1];
      W.steer = buf[o + 2];
      W.detached = buf[o + 3] > 0.5;
      W.detX = buf[o + 4]; W.detY = buf[o + 5]; W.detZ = buf[o + 6]; W.detYaw = buf[o + 7];
      W.tyreFlat = Number.isFinite(buf[o + 8]) ? buf[o + 8] : 0;
      W.bentCamber = Number.isFinite(buf[o + 9]) ? buf[o + 9] : 0;
      this.axleDmg[w] = Number.isFinite(buf[o + 10]) ? buf[o + 10] : 0;
    }
  }

  /** Interpolates wheel states smoothly between two replay frames for silky slow-motion playback (zero GC). */
  applyReplayWheelsLerp(buf: Float32Array, off0: number, off1: number, t: number): void {
    const omt = 1 - t;
    for (let w = 0; w < 4; w++) {
      const W = this.wheels[w];
      const o0 = off0 + w * REPLAY_WHEEL_STRIDE;
      const o1 = off1 + w * REPLAY_WHEEL_STRIDE;
      const s = buf[o0] * omt + buf[o1] * t;
      W.s = s; W.sPrev = s;
      const sp0 = buf[o0 + 1], sp1 = buf[o1 + 1];
      W.spin = Math.abs(sp1 - sp0) > 500 ? (t < 0.5 ? sp0 : sp1) : (sp0 * omt + sp1 * t);
      W.steer = buf[o0 + 2] * omt + buf[o1 + 2] * t;
      W.detached = (t < 0.5 ? buf[o0 + 3] : buf[o1 + 3]) > 0.5;
      W.detX = buf[o0 + 4] * omt + buf[o1 + 4] * t;
      W.detY = buf[o0 + 5] * omt + buf[o1 + 5] * t;
      W.detZ = buf[o0 + 6] * omt + buf[o1 + 6] * t;
      W.detYaw = buf[o0 + 7] * omt + buf[o1 + 7] * t;
      const tf0 = Number.isFinite(buf[o0 + 8]) ? buf[o0 + 8] : 0;
      const tf1 = Number.isFinite(buf[o1 + 8]) ? buf[o1 + 8] : 0;
      W.tyreFlat = tf0 * omt + tf1 * t;
      const bc0 = Number.isFinite(buf[o0 + 9]) ? buf[o0 + 9] : 0;
      const bc1 = Number.isFinite(buf[o1 + 9]) ? buf[o1 + 9] : 0;
      W.bentCamber = bc0 * omt + bc1 * t;
      const ad0 = Number.isFinite(buf[o0 + 10]) ? buf[o0 + 10] : 0;
      const ad1 = Number.isFinite(buf[o1 + 10]) ? buf[o1 + 10] : 0;
      this.axleDmg[w] = ad0 * omt + ad1 * t;
    }
  }

  /** Zero-GC capture of up to 8 detachable body panel states (0=attached, 1=unlatched, 2=detached). */
  writeReplayParts(out: Uint8Array, offset: number): void {
    const maxP = Math.min(8, this.parts.length);
    for (let i = 0; i < maxP; i++) {
      const st = this.parts[i].state;
      out[offset + i] = st === 'detached' ? 2 : st === 'unlatched' ? 1 : 0;
    }
    for (let i = maxP; i < 8; i++) out[offset + i] = 0;
  }

  /** Restores detachable panel states & frustum-culling flags during/after Replay (zero GC). */
  applyReplayParts(buf: Uint8Array, offset: number): void {
    const maxP = Math.min(8, this.parts.length);
    for (let i = 0; i < maxP; i++) {
      const code = buf[offset + i];
      const p = this.parts[i];
      p.state = code === 2 ? 'detached' : code === 1 ? 'unlatched' : 'attached';
      if (code === 0) {
        const dIdx = p.group === DeformGroup.DoorL ? 0 : p.group === DeformGroup.DoorR ? 1 : -1;
        if (dIdx >= 0) this.doorHyperExt[dIdx] = 0;
      }
      const culled = code !== 2;
      for (let k = 0; k < this.src.parts.length; k++) {
        if (this.src.parts[k].group === p.group) {
          this.src.parts[k].mesh.frustumCulled = culled;
        }
      }
    }
  }

  /** Applies interpolated speed/RPM/brake to live telemetry & brake lights during replay playback. */
  setReplayMotion(speed: number, rpm: number, brake = -1): void {
    this.speed = Number.isFinite(speed) ? speed : 0;
    this.engineRpm = Number.isFinite(rpm) ? rpm : 850;
    this.replayBrakeOverride = Number.isFinite(brake) ? brake : -1;
  }

  /** Classifies mechanical category for color-coded translucent X-Ray shading (prevents all-black silhouettes). */
  private getMechanicalCategory(name: string, obj?: Object3D): string | null {
    const tag = obj?.userData?.mechCategory as string | undefined;
    if (tag) return tag;
    if (/swaybar|antiroll|stabiliz/i.test(name)) return 'sway';
    if (/strut|coil|damper|shock|spring/i.test(name)) return 'strut';
    if (/driveshaft|halfshaft|cv_shaft|axle|diff|trans|gearbox/i.test(name)) return 'drive';
    if (/wishbone|controlarm|lowerarm|upperarm|tierod|hub|susp/i.test(name)) return 'arm';
    if (/exhaust|muffler|tailpipe/i.test(name)) return 'exhaust';
    if (/engine|motor|header|turbo|radiator|intercooler|oilcooler|intake/i.test(name)) return 'engine';
    if (/subframe|chassis|underbody|floor|frame|cage|firewall|fueltank/i.test(name)) return 'chassis';
    if (obj?.userData?.isMechanical) return 'chassis';
    return null;
  }

  /** Adjusts exterior body transparency (0.12..1.0) for X-Ray mode with color-coded translucent mechanics. */
  setBodyOpacity(opacity: number): void {
    const clamped = Math.max(0.12, Math.min(1.0, opacity));
    const isXRay = clamped < 0.99;
    const seen = new Set<Material>();

    const XRAY_PALETTE: Record<string, { color: number; emissive: number; emInt: number; op: number }> = {
      strut:   { color: 0xff5522, emissive: 0xff3b0a, emInt: 0.48, op: 0.78 },
      arm:     { color: 0x38e8ff, emissive: 0x14b8d4, emInt: 0.42, op: 0.74 },
      sway:    { color: 0x2979ff, emissive: 0x1e64ff, emInt: 0.50, op: 0.82 },
      drive:   { color: 0xffcf33, emissive: 0xf5a623, emInt: 0.46, op: 0.80 },
      engine:  { color: 0xff7a33, emissive: 0xd9480f, emInt: 0.42, op: 0.76 },
      exhaust: { color: 0xe69f66, emissive: 0xb86b32, emInt: 0.36, op: 0.70 },
      chassis: { color: 0x7aa8d6, emissive: 0x3b6ea5, emInt: 0.30, op: 0.56 },
    };

    const saveBase = (sm: MeshStandardMaterial): void => {
      if (sm.userData.__baseTransparent !== undefined) return;
      sm.userData.__baseTransparent = sm.transparent;
      sm.userData.__baseOpacity = sm.opacity;
      sm.userData.__baseDepthWrite = sm.depthWrite;
      if (sm.color) sm.userData.__baseColor = sm.color.getHex();
      if (sm.emissive) sm.userData.__baseEmissive = sm.emissive.getHex();
      if (typeof sm.emissiveIntensity === 'number') sm.userData.__baseEmissiveInt = sm.emissiveIntensity;
    };

    const restoreBase = (sm: MeshStandardMaterial): void => {
      if (sm.userData.__baseTransparent === undefined) return;
      const baseTrans = Boolean(sm.userData.__baseTransparent);
      const baseOp = typeof sm.userData.__baseOpacity === 'number' ? sm.userData.__baseOpacity : 1;
      const baseDepthWrite = sm.userData.__baseDepthWrite !== false;
      if (sm.transparent !== baseTrans || sm.depthWrite !== baseDepthWrite) {
        sm.transparent = baseTrans;
        sm.depthWrite = baseDepthWrite;
        sm.needsUpdate = true;
      }
      sm.opacity = baseOp;
      if (sm.color && typeof sm.userData.__baseColor === 'number') sm.color.setHex(sm.userData.__baseColor);
      if (sm.emissive && typeof sm.userData.__baseEmissive === 'number') sm.emissive.setHex(sm.userData.__baseEmissive);
      if (typeof sm.userData.__baseEmissiveInt === 'number') sm.emissiveIntensity = sm.userData.__baseEmissiveInt;
      // Clear the saved base state: the next X-Ray entry must snapshot the
      // then-current paint/opacity, not restore this stale one again.
      delete sm.userData.__baseTransparent;
      delete sm.userData.__baseOpacity;
      delete sm.userData.__baseDepthWrite;
      delete sm.userData.__baseColor;
      delete sm.userData.__baseEmissive;
      delete sm.userData.__baseEmissiveInt;
    };

    const applyGhost = (m: Material | null | undefined, targetOpacity: number): void => {
      if (!m || seen.has(m)) return;
      seen.add(m);
      const sm = m as MeshStandardMaterial;
      saveBase(sm);
      if (!isXRay) {
        restoreBase(sm);
        return;
      }
      if (!sm.transparent || sm.depthWrite) {
        sm.transparent = true;
        sm.depthWrite = false;
        sm.needsUpdate = true;
      }
      const baseOp = typeof sm.userData.__baseOpacity === 'number' ? sm.userData.__baseOpacity : 1;
      sm.opacity = Math.min(baseOp, targetOpacity);
    };

    const applyMechXRay = (m: Material | null | undefined, cat: string): void => {
      if (!m || seen.has(m)) return;
      seen.add(m);
      const sm = m as MeshStandardMaterial;
      saveBase(sm);
      if (!isXRay) {
        restoreBase(sm);
        return;
      }
      const pal = XRAY_PALETTE[cat] ?? XRAY_PALETTE.chassis;
      if (!sm.transparent || sm.depthWrite) {
        sm.transparent = true;
        sm.depthWrite = false;
        sm.needsUpdate = true;
      }
      sm.opacity = pal.op;
      if (sm.color) sm.color.setHex(pal.color);
      if (sm.emissive) {
        sm.emissive.setHex(pal.emissive);
        sm.emissiveIntensity = pal.emInt;
      }
    };

    // 1. Animated mechanical assemblies (struts, wishbones, tie rods, sway bar, driveshaft, half-shafts, exhaust)
    for (let i = 0; i < this.animatedParts.length; i++) {
      const ap = this.animatedParts[i];
      const cat =
        ap.kind === 'strut' ? 'strut'
          : ap.kind === 'swayBar' ? 'sway'
            : ap.kind === 'driveshaft' || ap.kind === 'halfShaft' ? 'drive'
              : ap.kind === 'controlArm' || ap.kind === 'tieRod' || ap.kind === 'frontHub' ? 'arm'
                : ap.kind === 'exhaust' ? 'exhaust'
                  : null;
      ap.group.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (cat) applyMechXRay(m, cat);
          else applyGhost(m, Math.min(0.22, clamped + 0.06));
        }
      });
    }

    // 2. Deformable body panels: color-code translucent mechanics, ghost exterior shell
    for (const part of this.src.parts) {
      const cat = this.getMechanicalCategory(part.name, part.mesh);
      const mats = Array.isArray(part.mesh.material) ? part.mesh.material : [part.mesh.material];
      for (const m of mats) {
        if (cat) applyMechXRay(m, cat);
        else applyGhost(m, clamped);
      }
    }

    // 3. Rigid interior/chassis meshes: color-code mechanical subframe/drivetrain, ghost seats/dashboard
    if (this.src.rigidMeshes) {
      const interiorOp = isXRay ? Math.min(0.20, clamped + 0.06) : 1.0;
      for (let i = 0; i < this.src.rigidMeshes.length; i++) {
        const rm = this.src.rigidMeshes[i];
        const cat = this.getMechanicalCategory(rm.name, rm);
        const mats = Array.isArray(rm.material) ? rm.material : [rm.material];
        for (const m of mats) {
          if (cat) applyMechXRay(m, cat);
          else applyGhost(m, interiorOp);
        }
      }
    }

    // 4. Aero body kit & active spoiler: ghost with exterior body
    if (this.aeroKit) {
      for (let i = 0; i < this.aeroKit.parts.length; i++) {
        const mesh = this.aeroKit.parts[i].mesh;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) applyGhost(m, clamped);
      }
    }
    if (this.spoilerGroup) {
      this.spoilerGroup.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) applyGhost(m, clamped);
      });
    }

    // 5. Outer wheel shells: softly ghost in X-Ray (0.30) while highlighting brake discs/calipers
    const wheelOp = isXRay ? 0.30 : 1.0;
    for (let w = 0; w < this.wheels.length; w++) {
      this.wheels[w].spinner.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh) return;
        const isBrake = /disc|rotor|caliper|brake/i.test(mesh.name);
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
          if (isBrake) applyMechXRay(m, 'strut');
          else applyGhost(m, wheelOp);
        }
      });
    }
  }

  /** Convenience toggle for real-time X-Ray chassis, engine & suspension view. */
  setXRayMode(enabled: boolean): void {
    this.setBodyOpacity(enabled ? 0.14 : 1.0);
  }

  dispose(): void {
    this.liveryRenderer?.dispose();
    this.liveryRenderer = null;
    this.customWheelSet?.dispose();
    this.customWheelSet = null;
    if (this.aeroKit) {
      for (let i = 0; i < this.aeroKit.parts.length; i++) {
        this.deformer.unbind(this.aeroKit.parts[i].mesh);
      }
      this.aeroKit.dispose();
      this.aeroKit = null;
    }
    this.tailHaloMat.dispose();
    this.root.removeFromParent();
    this.glass.dispose();
    this.fluids.group.removeFromParent();
    this.fluids.dispose();
    this.src.dispose();
    if (this.wheelGeo) {
      this.wheelGeo.tire.dispose(); this.wheelGeo.rim.dispose(); this.wheelGeo.disc.dispose(); this.wheelGeo.caliper.dispose();
    }
    this.root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) {
        const sm = mat as MeshStandardMaterial;
        const texList = [
          sm.map, sm.normalMap, sm.roughnessMap, sm.metalnessMap,
          sm.emissiveMap, sm.aoMap, sm.alphaMap, sm.bumpMap, sm.lightMap,
        ];
        for (let ti = 0; ti < texList.length; ti++) {
          const tx = texList[ti];
          if (!tx || isSharedProceduralTexture(tx)) continue;
          const img = tx.image as unknown;
          if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) {
            try { img.close(); } catch { /* ignore */ }
          }
          tx.dispose();
        }
        sm.dispose();
      }
    });
    this.deformer.pool.release();
    this.solver.pool.release();
  }
}

function dist(a: SolverBuildNode, b: SolverBuildNode): number {
  return Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2);
}

/** Softer zone wins when a beam connects two zones. */
const ZONE_SOFTNESS: Record<number, number> = {
  [Zone.Cabin]: 0, [Zone.EngineSubframe]: 0, [Zone.Longeron]: 1, [Zone.Suspension]: 1,
  [Zone.Crumple]: 2, [Zone.Fender]: 3, [Zone.Bumper]: 4, [Zone.Hood]: 5, [Zone.Trunk]: 5,
  [Zone.Hinge]: 6, [Zone.Latch]: 7,
};
function weakestZone(a: Zone, b: Zone): Zone {
  return ZONE_SOFTNESS[a] >= ZONE_SOFTNESS[b] ? a : b;
}

// ================================================================ sources

/** Default sculpted Mercedes-inspired sports sedan source. */
export function createProceduralVehicleSource(
  name = 'FlexWeb GT-S 450 (Sculpted)',
  paintColor = 0x8a9299,
): VehicleVisualSource {
  const profile = createSedanProfile();
  const materials = createCarMaterials(paintColor);
  const parts = buildProceduralCar(profile, materials);
  const { animatedParts, chassisMeshes } = buildProceduralSuspensionAndChassis(profile, false, materials);
  return {
    name,
    profile,
    parts,
    rigidMeshes: chassisMeshes,
    animatedParts,
    wheels: null,
    materials,
    paintMaterials: [materials.paint],
    dispose() {
      for (const m of Object.values(materials) as Material[]) m.dispose();
    },
  };
}

/**
 * GLB Auto-Fitter
 * ---------------
 * Normalises an arbitrary GLTF/GLB car scene into car-local space (+Z forward,
 * +Y up, +X left, ground at Y = 0), auto-detects low-slung supercar proportions
 * (~4.55 m x 1.95 m x 1.20 m for McLaren P1) vs sports sedan (~4.65 m),
 * separates rotating wheel/disc meshes and steering calipers from MeshDeformer,
 * binds body panels (Hood/Frunk, Trunk/Engine cover, Front Bumper/Splitter,
 * Rear Bumper/Diffuser, Left/Right Doors, Fenders & Body) to DeformGroups,
 * and consolidates draw calls per (DeformGroup, Material) for 60 FPS tablet performance.
 */
export function fitGLBToVehicleSource(root: Object3D, name: string, paintColor?: number, overridePaint?: number): VehicleVisualSource {
  root.updateMatrixWorld(true);
  const rawMeshes: { mesh: Mesh; geo: BufferGeometry; path: string; pivot: Vector3; axisY: Vector3; axisZ: Vector3 }[] = [];
  root.traverse((obj) => {
    const m = obj as Mesh;
    if (!m.isMesh || !m.geometry) return;
    // Build full ancestor path for accurate semantic classification
    const names: string[] = [];
    let cur: Object3D | null = obj;
    while (cur) {
      if (cur.name) names.push(cur.name);
      cur = cur.parent;
    }
    const path = names.reverse().join('/');
    // Pick the semantic GLTF node (stepping up to multi-primitive parent when mesh is a child primitive)
    const baseName = m.name.replace(/_\d+$/, '');
    let semNode: Object3D = m;
    if (m.parent && m.parent !== root) {
      if (m.parent.name === baseName || (!/^ARm4_/i.test(m.name) && /^ARm4_/i.test(m.parent.name))) {
        semNode = m.parent;
      }
    }
    const pivot = new Vector3().setFromMatrixPosition(semNode.matrixWorld);
    const axisY = new Vector3().setFromMatrixColumn(semNode.matrixWorld, 1).normalize();
    const axisZ = new Vector3().setFromMatrixColumn(semNode.matrixWorld, 2).normalize();

    const g = m.geometry.clone();
    ensurePlainAttributes(g);
    g.applyMatrix4(m.matrixWorld);
    // Fix inside-out triangle winding caused by negative-scale mirror transforms (e.g. BMW FR wheel)
    if (m.matrixWorld.determinant() < 0) {
      const idx = g.getIndex();
      if (idx) {
        const arr = idx.array as Uint16Array | Uint32Array;
        for (let i = 0; i + 2 < arr.length; i += 3) {
          const tmp = arr[i + 1];
          arr[i + 1] = arr[i + 2];
          arr[i + 2] = tmp;
        }
        idx.needsUpdate = true;
      } else {
        const pos = g.getAttribute('position') as BufferAttribute;
        for (let i = 0; i + 2 < pos.count; i += 3) {
          const x1 = pos.getX(i + 1), y1 = pos.getY(i + 1), z1 = pos.getZ(i + 1);
          pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
          pos.setXYZ(i + 2, x1, y1, z1);
        }
        pos.needsUpdate = true;
      }
      g.computeVertexNormals();
    }
    rawMeshes.push({ mesh: m, geo: g, path, pivot, axisY, axisZ });
  });
  if (rawMeshes.length === 0) return createProceduralVehicleSource(name, paintColor ?? 0x8a9299);

  // Drop stray outlier meshes before measuring the car: some Sketchfab exports
  // park a tiny part metres away from the body (measured on the BMW M4
  // Competition 2024 zip: one fender-lettering badge at x≈5.08 m, inflating
  // the X bounds to 6.14 m vs a 4.84 m car — the fitter then rotated the car
  // 90° and shrank it). A mesh whose bbox centre sits far beyond the bulk of
  // the model (> 1.35× the 95th-percentile centre distance from the median
  // centre) is authoring debris, not car. Verified against the M4
  // Competition / Chiron / M4 F82 models: only the stray badge is dropped,
  // every real panel (max legit distance ≈ p95×1.07) is kept.
  if (rawMeshes.length >= 20) {
    const centers = rawMeshes.map((r) => {
      r.geo.computeBoundingBox();
      const c = new Vector3();
      r.geo.boundingBox?.getCenter(c);
      return c;
    });
    const medianOf = (vals: number[]): number => {
      const s = [...vals].sort((a, b) => a - b);
      return s[Math.floor(s.length / 2)];
    };
    const med = new Vector3(
      medianOf(centers.map((c) => c.x)),
      medianOf(centers.map((c) => c.y)),
      medianOf(centers.map((c) => c.z)),
    );
    const dists = centers.map((c) => c.distanceTo(med));
    const sortedDists = [...dists].sort((a, b) => a - b);
    const p95 = sortedDists[Math.min(sortedDists.length - 1, Math.floor(sortedDists.length * 0.95))];
    const limit = p95 * 1.35;
    if (limit > 0) {
      const kept = rawMeshes.filter((_, i) => dists[i] <= limit);
      if (kept.length >= 20 && kept.length < rawMeshes.length) {
        rawMeshes.length = 0;
        rawMeshes.push(...kept);
      }
    }
  }

  // Compute exact vertex bounding box & guard against zero / NaN dimensions
  const totalBox = new Box3();
  for (const r of rawMeshes) {
    const pos = r.geo.getAttribute('position');
    if (!pos || pos.count === 0) continue;
    r.geo.computeBoundingBox();
    if (r.geo.boundingBox && !r.geo.boundingBox.isEmpty()) {
      totalBox.union(r.geo.boundingBox);
    }
  }
  const size = new Vector3();
  const center = new Vector3();
  totalBox.getSize(size);
  totalBox.getCenter(center);
  if (
    totalBox.isEmpty() ||
    !Number.isFinite(size.x) || !Number.isFinite(size.y) || !Number.isFinite(size.z) ||
    !Number.isFinite(center.x) || !Number.isFinite(center.y) || !Number.isFinite(center.z) ||
    Math.max(size.x, size.y, size.z) < 1e-4
  ) {
    throw new Error(`Invalid or empty bounding box in GLB model "${name}"`);
  }

  // Orient longest horizontal axis along Z
  const rotY = size.x > size.z * 1.12 ? Math.PI / 2 : 0;
  const rawLen = Math.max(size.x, size.z, 0.01);
  const rawH = Math.max(size.y, 0.01);
  const rawAspect = rawH / rawLen;
  const isSupercar = /mclaren|p1|supercar|ferrari|porsche|bugatti|chiron/i.test(name) || rawAspect < 0.275;

  const targetLen = isSupercar ? 4.55 : 4.65;
  const scaleZ = targetLen / rawLen;
  // For supercars with wide mirror bounds, scale X and Y to match ~1.95m width and ~1.20m height cleanly
  const rawWidth = Math.max(rotY !== 0 ? size.z : size.x, 0.01);
  const scaleX = isSupercar && rawWidth * scaleZ > 2.02 ? 1.95 / rawWidth : scaleZ;
  const scaleY = isSupercar ? Math.min(scaleZ, 1.20 / Math.max(rawH, 0.5)) : scaleZ;

  const normMat = new Matrix4()
    .makeScale(scaleX, scaleY, scaleZ)
    .multiply(new Matrix4().makeRotationY(rotY))
    .multiply(new Matrix4().makeTranslation(-center.x, -totalBox.min.y, -center.z));
  const normRot = new Matrix4().makeRotationY(rotY);

  for (const r of rawMeshes) {
    r.geo.applyMatrix4(normMat);
    r.geo.computeBoundingBox();
    r.pivot.applyMatrix4(normMat);
    r.axisY.applyMatrix4(normRot).normalize();
    r.axisZ.applyMatrix4(normRot).normalize();
  }

  // Check whether the nose is at -Z (front hood lower than rear deck/cabin)
  let maxYFront = 0, maxYRear = 0;
  for (const r of rawMeshes) {
    if (/wheel|tyre|tire|rim|disc|susp/i.test(r.path)) continue;
    const pos = r.geo.getAttribute('position') as BufferAttribute;
    for (let i = 0; i < pos.count; i += 4) {
      const y = pos.getY(i), z = pos.getZ(i);
      if (z > 1.2 && z < 2.1 && y > maxYFront) maxYFront = y;
      if (z < -1.2 && z > -2.1 && y > maxYRear) maxYRear = y;
    }
  }
  if (maxYFront > maxYRear + 0.14) {
    const flip = new Matrix4().makeRotationY(Math.PI);
    for (const r of rawMeshes) {
      r.geo.applyMatrix4(flip);
      r.geo.computeBoundingBox();
      r.pivot.applyMatrix4(flip);
      r.axisY.applyMatrix4(flip).normalize();
      r.axisZ.applyMatrix4(flip).normalize();
    }
  }

  // Helper: split a combined multi-wheel mesh (e.g. Dodge Demon tire/rim/brakedisk spanning all 4 corners)
  // into up to 4 independent quadrant BufferGeometries (FL, FR, RL, RR) so every wheel spins, steers & suspends.
  const splitByWheelQuadrant = (geo: BufferGeometry): BufferGeometry[] => {
    const pos = geo.getAttribute('position') as BufferAttribute;
    if (!pos || pos.count < 3) return [];
    const norm = geo.getAttribute('normal') as BufferAttribute | undefined;
    const uv = geo.getAttribute('uv') as BufferAttribute | undefined;
    const index = geo.getIndex();
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
    const qPos: number[][] = [[], [], [], []];
    const qNorm: number[][] = [[], [], [], []];
    const qUv: number[][] = [[], [], [], []];

    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
      const cz = (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3;
      const q = (cz >= 0 ? 0 : 2) + (cx >= 0 ? 0 : 1);
      const qp = qPos[q];
      qp.push(
        pos.getX(i0), pos.getY(i0), pos.getZ(i0),
        pos.getX(i1), pos.getY(i1), pos.getZ(i1),
        pos.getX(i2), pos.getY(i2), pos.getZ(i2),
      );
      if (norm) {
        qNorm[q].push(
          norm.getX(i0), norm.getY(i0), norm.getZ(i0),
          norm.getX(i1), norm.getY(i1), norm.getZ(i1),
          norm.getX(i2), norm.getY(i2), norm.getZ(i2),
        );
      }
      if (uv) {
        qUv[q].push(
          uv.getX(i0), uv.getY(i0),
          uv.getX(i1), uv.getY(i1),
          uv.getX(i2), uv.getY(i2),
        );
      }
    }

    const out: BufferGeometry[] = [];
    for (let q = 0; q < 4; q++) {
      if (qPos[q].length < 9) continue;
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(qPos[q]), 3));
      if (qNorm[q].length === qPos[q].length) {
        g.setAttribute('normal', new BufferAttribute(new Float32Array(qNorm[q]), 3));
      } else {
        g.computeVertexNormals();
      }
      if (qUv[q].length === (qPos[q].length / 3) * 2) {
        g.setAttribute('uv', new BufferAttribute(new Float32Array(qUv[q]), 2));
      }
      g.computeBoundingBox();
      out.push(g);
    }
    return out;
  };

  // Separate wheel/disc/hub/suspension meshes from deformable body meshes (matching both node path AND material name)
  const excludeWheelRe = /steering|steer_?wheel|volant|flywheel|spare_?wheel|wheel_?arch|wheel_?well|fender/i;
  const spinRe = /(?:^|\/)(WHEEL_[LR][FR]|WHEEL_[FR][LR]|RIM_[LR][FR]|RIM_[FR][LR]|Tyre_[LR][FR]|Tire_[FR][LR]|DISC_[LR][FR]|Brake_Disk_[LR][FR])(?:\/|$)|(?:^|\/|[_-\s])(wheel|tire|tyre|rim|rim_second|alloy|disc|disk|brakedisk|brake_?disk|rotor|hubcap|spoke|tread|pneu|roue|jante|llanta|felge|pirelli|michelin|bridgestone|goodyear|dunlop|hankook|yokohama|toyo|bbs)s?(?:_|\b)/i;
  const caliperRe = /(?:^|\/)(SUSP_[LR][FR]|g_Susp_Hub_[LR][FR])(?:\/|$)|caliper|brake_?cal|brembo|pinza|etrier/i;
  const wishboneRe = /g_Susp_ALever/i;

  const wheelSpinEntries: { geo: BufferGeometry; mat: Material | Material[]; c: Vector3; box: Box3 }[] = [];
  const wheelCaliperEntries: { geo: BufferGeometry; mat: Material | Material[]; c: Vector3; box: Box3 }[] = [];
  const bodyEntries: { geo: BufferGeometry; mat: Material | Material[]; path: string; box: Box3; pivot: Vector3; axisY: Vector3; axisZ: Vector3 }[] = [];

  for (const r of rawMeshes) {
    if (wishboneRe.test(r.path)) continue; // internal suspension wishbones hidden inside wheel wells
    if (!r.geo.boundingBox || r.geo.getAttribute('position').count === 0) continue;
    const b = r.geo.boundingBox;
    const c = new Vector3(); b.getCenter(c);
    const s = new Vector3(); b.getSize(s);
    const matNames = Array.isArray(r.mesh.material)
      ? r.mesh.material.map((m) => m?.name || '').join(' ')
      : (r.mesh.material?.name || '');
    const fullTag = `${r.path} ${matNames}`;
    const isMultiCorner = s.x > 0.95 || s.z > 1.25;
    const isExcludedWheel = excludeWheelRe.test(fullTag);

    // Wheel hardware nested under a SUSP_* group (some exports nest it:
    // SUSP_LF/WHEEL_LF/tyre|rim|spokes) must spin with the wheel, not be
    // parked as a brake caliper just because the ancestor path matches.
    const isSpinHardware = spinRe.test(fullTag) || /(?:^|[_/\s-])(bolts?|center_?cap|hub_?cap)(?:_|\b)/i.test(fullTag);
    if (!isExcludedWheel && caliperRe.test(fullTag) && !isSpinHardware) {
      if (isMultiCorner) {
        for (const sub of splitByWheelQuadrant(r.geo)) {
          const sc = new Vector3(); sub.boundingBox!.getCenter(sc);
          wheelCaliperEntries.push({ geo: sub, mat: r.mesh.material, c: sc, box: sub.boundingBox! });
        }
      } else {
        wheelCaliperEntries.push({ geo: r.geo, mat: r.mesh.material, c, box: b });
      }
    } else if (
      !isExcludedWheel && (
        isSpinHardware ||
        (s.y > 0.25 && s.y < 0.92 && s.z > 0.25 && s.z < 0.92 && Math.abs(s.y - s.z) < 0.16 && s.x < s.y * 0.85 && b.min.y < 0.20 && Math.abs(c.x) > 0.45 && Math.abs(c.z) > 0.65)
      )
    ) {
      if (isMultiCorner) {
        for (const sub of splitByWheelQuadrant(r.geo)) {
          const sc = new Vector3(); sub.boundingBox!.getCenter(sc);
          wheelSpinEntries.push({ geo: sub, mat: r.mesh.material, c: sc, box: sub.boundingBox! });
        }
      } else {
        wheelSpinEntries.push({ geo: r.geo, mat: r.mesh.material, c, box: b });
      }
    } else {
      bodyEntries.push({ geo: r.geo, mat: r.mesh.material, path: r.path, box: b, pivot: r.pivot, axisY: r.axisY, axisZ: r.axisZ });
    }
  }

  // Fallback geometric 4-corner wheel detector for unnamed combined meshes (e.g. Sketchfab / Blender Object_XX)
  {
    const quadPresent = [false, false, false, false];
    for (const w of wheelSpinEntries) quadPresent[(w.c.z >= 0 ? 0 : 2) + (w.c.x >= 0 ? 0 : 1)] = true;
    if (!quadPresent.every(Boolean)) {
      const remainingBody: typeof bodyEntries = [];
      for (const b of bodyEntries) {
        const bs = new Vector3(); b.box.getSize(bs);
        const isCombinedWheelCandidate =
          !excludeWheelRe.test(b.path) &&
          (bs.x > 1.05 || bs.z > 1.35) &&
          bs.y > 0.28 && bs.y < 0.94 &&
          b.box.min.y < 0.22 && b.box.max.y < 0.98;
        if (isCombinedWheelCandidate) {
          const subs = splitByWheelQuadrant(b.geo);
          const allWheelShaped = subs.length === 4 && subs.every((sub) => {
            const sb = sub.boundingBox!;
            const ss = new Vector3(); sb.getSize(ss);
            const sc = new Vector3(); sb.getCenter(sc);
            return (
              ss.y > 0.28 && ss.y < 0.94 &&
              ss.z > 0.28 && ss.z < 0.94 &&
              Math.abs(ss.y - ss.z) < 0.16 &&
              ss.x < ss.y * 0.88 &&
              Math.abs(sc.x) > 0.42 &&
              Math.abs(sc.z) > 0.62
            );
          });
          if (allWheelShaped) {
            for (const sub of subs) {
              const sc = new Vector3(); sub.boundingBox!.getCenter(sc);
              wheelSpinEntries.push({ geo: sub, mat: b.mat, c: sc, box: sub.boundingBox! });
            }
            continue;
          }
        }
        remainingBody.push(b);
      }
      bodyEntries.length = 0;
      for (const b of remainingBody) bodyEntries.push(b);
    }
  }

  // Ensure wheels rest cleanly on y = 0
  let wheelMinY = Infinity;
  for (const w of wheelSpinEntries) if (w.box.min.y < wheelMinY) wheelMinY = w.box.min.y;
  if (Number.isFinite(wheelMinY) && Math.abs(wheelMinY) > 1e-4) {
    const shiftY = new Matrix4().makeTranslation(0, -wheelMinY, 0);
    for (const w of wheelSpinEntries) { w.geo.applyMatrix4(shiftY); w.geo.computeBoundingBox(); w.box.getCenter(w.c); }
    for (const w of wheelCaliperEntries) { w.geo.applyMatrix4(shiftY); w.geo.computeBoundingBox(); w.box.getCenter(w.c); }
    for (const b of bodyEntries) { b.geo.applyMatrix4(shiftY); b.geo.computeBoundingBox(); b.pivot.applyMatrix4(shiftY); }
  }

  // Recompute overall bounds
  const box = new Box3();
  for (const b of bodyEntries) box.union(b.box);
  for (const w of wheelSpinEntries) box.union(w.box);
  box.getSize(size);

  const profile = isSupercar ? createSupercarProfile() : createSedanProfile();
  const baseLen = isSupercar ? 4.55 : 4.65;
  const baseW = isSupercar ? 1.95 : 1.88;
  const baseH = isSupercar ? 1.20 : 1.38;
  profile.length = Math.max(3.6, Math.min(5.4, size.z || baseLen));
  profile.width = Math.max(1.55, Math.min(2.2, size.x || baseW));
  profile.height = Math.max(1.12, Math.min(1.85, size.y || baseH));
  const zS = profile.length / baseLen, xS = profile.width / baseW, yS = profile.height / baseH;
  profile.frontAxleZ *= zS; profile.rearAxleZ *= zS;
  profile.cowlZ *= zS; profile.hoodFrontZ *= zS;
  profile.roofFrontZ *= zS; profile.roofRearZ *= zS;
  profile.deckZ *= zS; profile.trunkEndZ *= zS;
  profile.trackHalf *= xS;
  for (let i = 0; i < CarProfile.samples(); i++) {
    profile.top[i] *= yS;
    profile.belt[i] *= yS;
    profile.halfW[i] *= xS;
    profile.roofHalfW[i] *= xS;
  }

  // Auto-measure BOTH front hood and rear trunk / engine-deck dimensions directly from the imported vertex envelope
  {
    const N = CarProfile.samples();
    const sliceMaxY = new Float32Array(N);
    const sliceMaxX = new Float32Array(N);
    const sliceCnt = new Uint32Array(N);
    const halfL = profile.halfL;
    const invLen = (N - 1) / Math.max(0.1, profile.length);
    for (const b of bodyEntries) {
      if (/wing|spoiler|antenna/i.test(b.path)) continue;
      const pos = b.geo.getAttribute('position') as BufferAttribute;
      const stride = pos.count > 20000 ? 4 : 1;
      for (let i = 0; i < pos.count; i += stride) {
        const x = Math.abs(pos.getX(i));
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const si = Math.max(0, Math.min(N - 1, Math.round((z + halfL) * invLen)));
        sliceCnt[si]++;
        if (y > sliceMaxY[si]) sliceMaxY[si] = y;
        if (y > 0.32 * profile.height && x > sliceMaxX[si]) sliceMaxX[si] = x;
      }
    }
    // Find cabin roof peak height around center of car
    let roofPeakY = profile.height;
    for (let i = 0; i < N; i++) {
      const z = profile.zAt(i);
      if (z >= -0.6 && z <= 0.4 && sliceCnt[i] > 4 && sliceMaxY[i] > roofPeakY * 0.8) {
        if (sliceMaxY[i] > roofPeakY) roofPeakY = sliceMaxY[i];
      }
    }

    // 1) Rear trunk / engine-deck measurement: scan rearward from z = 0
    const deckDropY = roofPeakY - Math.max(0.11, 0.12 * profile.height);
    let measuredDeckZ = profile.deckZ;
    for (let i = Math.floor(N * 0.5); i >= 2; i--) {
      if (sliceCnt[i] < 4) continue;
      if (sliceMaxY[i] <= deckDropY) {
        measuredDeckZ = profile.zAt(i);
        break;
      }
    }
    measuredDeckZ = Math.max(-halfL + 0.55, Math.min(Math.min(profile.roofRearZ - 0.10, -1.05), measuredDeckZ));

    let measuredTrunkEndZ = profile.trunkEndZ;
    for (let i = 0; i < Math.floor(N * 0.45); i++) {
      if (sliceCnt[i] >= 4 && sliceMaxY[i] >= 0.42 * profile.height) {
        measuredTrunkEndZ = profile.zAt(i) + 0.04;
        break;
      }
    }
    measuredTrunkEndZ = Math.max(-halfL + 0.06, Math.min(measuredDeckZ - 0.30, measuredTrunkEndZ));
    profile.deckZ = measuredDeckZ;
    profile.trunkEndZ = measuredTrunkEndZ;

    // 2) Front hood measurement: scan forward from z = 0 to detect windshield-to-hood cowl transition
    const cowlDropY = roofPeakY - Math.max(0.14, 0.16 * profile.height);
    let measuredCowlZ = profile.cowlZ;
    for (let i = Math.floor(N * 0.5); i < N - 2; i++) {
      if (sliceCnt[i] < 4) continue;
      if (sliceMaxY[i] <= cowlDropY) {
        measuredCowlZ = profile.zAt(i);
        break;
      }
    }
    measuredCowlZ = Math.max(Math.max(profile.roofFrontZ + 0.10, 0.55), Math.min(halfL - 0.72, measuredCowlZ));

    let measuredHoodFrontZ = profile.hoodFrontZ;
    for (let i = N - 1; i > Math.floor(N * 0.55); i--) {
      if (sliceCnt[i] >= 4 && sliceMaxY[i] >= 0.36 * profile.height) {
        measuredHoodFrontZ = profile.zAt(i) - 0.04;
        break;
      }
    }
    measuredHoodFrontZ = Math.min(halfL - 0.06, Math.max(measuredCowlZ + 0.52, measuredHoodFrontZ));
    profile.cowlZ = measuredCowlZ;
    profile.hoodFrontZ = measuredHoodFrontZ;

    // Fit rear third & front hood top/belt/halfW profile tables to the smoothed measured GLB silhouette
    for (let i = 1; i < N - 1; i++) {
      const z = profile.zAt(i);
      const isRearZone = z <= measuredDeckZ + 0.12;
      const isFrontZone = z >= measuredCowlZ - 0.08;
      if (!isRearZone && !isFrontZone) continue;
      if (sliceCnt[i] < 4) continue;
      const smY = (
        (sliceCnt[i - 1] > 0 ? sliceMaxY[i - 1] : sliceMaxY[i]) +
        sliceMaxY[i] * 2 +
        (sliceCnt[i + 1] > 0 ? sliceMaxY[i + 1] : sliceMaxY[i])
      ) * 0.25;
      const smX = (
        (sliceCnt[i - 1] > 0 ? sliceMaxX[i - 1] : sliceMaxX[i]) +
        sliceMaxX[i] * 2 +
        (sliceCnt[i + 1] > 0 ? sliceMaxX[i + 1] : sliceMaxX[i])
      ) * 0.25;
      if (smY > 0.35 * profile.height && smY <= profile.height * 1.05) {
        profile.top[i] = smY;
        profile.belt[i] = Math.min(smY - 0.03, Math.max(0.45 * profile.height, smY * 0.88));
      }
      if (smX > 0.45 && smX <= profile.width * 0.56) {
        profile.halfW[i] = smX;
      }
    }
  }

  // Build 4 wheel assemblies (FL, FR, RL, RR) centred on their tire/rim bounding box hub
  let wheels: CustomWheelAssembly[] | null = null;
  if (wheelSpinEntries.length >= 4) {
    const spinBuckets: typeof wheelSpinEntries[] = [[], [], [], []]; // FL, FR, RL, RR
    const calBuckets: typeof wheelCaliperEntries[] = [[], [], [], []];
    for (const w of wheelSpinEntries) {
      const idx = (w.c.z >= 0 ? 0 : 2) + (w.c.x >= 0 ? 0 : 1);
      spinBuckets[idx].push(w);
    }
    for (const c of wheelCaliperEntries) {
      const idx = (c.c.z >= 0 ? 0 : 2) + (c.c.x >= 0 ? 0 : 1);
      calBuckets[idx].push(c);
    }
    if (spinBuckets.every((bk) => bk.length > 0)) {
      // Compute each wheel's hub center & radius so any unnamed brake caliper / hub mesh sitting strictly
      // inside a wheel cylinder (e.g. BMW red calipers or Dodge 4-corner calipers) is mounted onto the wheel knuckle
      // instead of staying floating in the fender when the car jumps!
      const wheelCenters = spinBuckets.map((bk) => {
        const wb = new Box3();
        for (const e of bk) wb.union(e.box);
        const wc = new Vector3(); wb.getCenter(wc);
        const ws = new Vector3(); wb.getSize(ws);
        return { c: wc, r: Math.max(0.28, Math.min(0.44, Math.max(ws.y, ws.z) * 0.5)) };
      });
      const skipCaliperRe = /paint|cars\b|glass|window|light|mirror|door|hood|capot|trunk|bumper|spoiler|wing|interior|seat|dash|lowerarm|upperarm|tierod|halfshaft|strut|spring|shock|swaybar|hub_F|driveshaft|steeringbox|subframe|diff|exhaust|engine|header|transmission|transfercase/i;
      const keptBody: typeof bodyEntries = [];
      for (const b of bodyEntries) {
        const matNames = Array.isArray(b.mat) ? b.mat.map((m) => m?.name || '').join(' ') : (b.mat?.name || '');
        const tag = `${b.path} ${matNames}`;
        const bs = new Vector3(); b.box.getSize(bs);
        const bc = new Vector3(); b.box.getCenter(bc);

        if (!skipCaliperRe.test(tag)) {
          // Case A: single compact caliper/hub mesh sitting inside one of the 4 wheel cylinders
          if (bs.x < 0.46 && bs.y < 0.48 && bs.z < 0.48) {
            let matchedQ = -1;
            for (let q = 0; q < 4; q++) {
              const wh = wheelCenters[q];
              const dyz = Math.hypot(bc.y - wh.c.y, bc.z - wh.c.z);
              if (dyz < wh.r * 0.90 && Math.abs(bc.x - wh.c.x) < 0.36) {
                matchedQ = q;
                break;
              }
            }
            if (matchedQ >= 0) {
              calBuckets[matchedQ].push({ geo: b.geo, mat: b.mat, c: bc, box: b.box });
              continue;
            }
          }
          // Case B: combined 4-corner caliper mesh whose low vertical span sits strictly within wheel height
          if ((bs.x > 0.95 || bs.z > 1.25) && bs.y < 0.48 && b.box.min.y >= 0.08 && b.box.max.y <= 0.72) {
            const subs = splitByWheelQuadrant(b.geo);
            const allInsideHubs = subs.length >= 2 && subs.every((sub) => {
              const sb = sub.boundingBox!;
              const ss = new Vector3(); sb.getSize(ss);
              const sc = new Vector3(); sb.getCenter(sc);
              if (ss.x > 0.46 || ss.y > 0.48 || ss.z > 0.48) return false;
              const q = (sc.z >= 0 ? 0 : 2) + (sc.x >= 0 ? 0 : 1);
              const wh = wheelCenters[q];
              return Math.hypot(sc.y - wh.c.y, sc.z - wh.c.z) < wh.r * 0.92 && Math.abs(sc.x - wh.c.x) < 0.38;
            });
            if (allInsideHubs) {
              for (const sub of subs) {
                const sc = new Vector3(); sub.boundingBox!.getCenter(sc);
                const q = (sc.z >= 0 ? 0 : 2) + (sc.x >= 0 ? 0 : 1);
                calBuckets[q].push({ geo: sub, mat: b.mat, c: sc, box: sub.boundingBox! });
              }
              continue;
            }
          }
        } else if ((bs.x > 0.95 || bs.z > 1.25) && bs.y < 0.36 && b.box.min.y >= 0.12 && b.box.max.y <= 0.65) {
          // Case C: 4-corner wheel center caps / lug rings tagged with GLASS (e.g. Dodge Challenger Object_44)
          const subs = splitByWheelQuadrant(b.geo);
          const allInsideHubs = subs.length === 4 && subs.every((sub) => {
            const sb = sub.boundingBox!;
            const ss = new Vector3(); sb.getSize(ss);
            const sc = new Vector3(); sb.getCenter(sc);
            if (ss.x > 0.40 || ss.y > 0.40 || ss.z > 0.40) return false;
            const q = (sc.z >= 0 ? 0 : 2) + (sc.x >= 0 ? 0 : 1);
            const wh = wheelCenters[q];
            return Math.hypot(sc.y - wh.c.y, sc.z - wh.c.z) < wh.r * 0.85 && Math.abs(sc.x - wh.c.x) < 0.35;
          });
          if (allInsideHubs) {
            for (const sub of subs) {
              const sc = new Vector3(); sub.boundingBox!.getCenter(sc);
              const q = (sc.z >= 0 ? 0 : 2) + (sc.x >= 0 ? 0 : 1);
              spinBuckets[q].push({ geo: sub, mat: b.mat, c: sc, box: sub.boundingBox! });
            }
            continue;
          }
        }
        keptBody.push(b);
      }
      bodyEntries.length = 0;
      for (const b of keptBody) bodyEntries.push(b);

      wheels = spinBuckets.map((bk, idx) => {
        const wb = new Box3();
        for (const e of bk) wb.union(e.box);
        const wc = new Vector3(); wb.getCenter(wc);
        const ws = new Vector3(); wb.getSize(ws);
        const radius = Math.max(0.24, Math.min(0.46, Math.max(ws.y, ws.z) * 0.5));
        const spinner = new Group();
        let normalizedTireMat: MeshStandardMaterial | null = null;
        for (const e of bk) {
          const cg = e.geo.clone();
          cg.translate(-wc.x, -wc.y, -wc.z);
          if (!cg.getAttribute('normal')) cg.computeVertexNormals();
          // Detect baked negative-scale inverted wheel geometry (e.g. BMW FR tire) and flip winding + normals outward
          {
            const pAttr = cg.getAttribute('position') as BufferAttribute;
            const nAttr = cg.getAttribute('normal') as BufferAttribute;
            let dotSum = 0, cnt = 0;
            const step = Math.max(1, Math.floor(pAttr.count / 250));
            for (let k = 0; k < pAttr.count; k += step) {
              dotSum += pAttr.getX(k) * nAttr.getX(k) + pAttr.getY(k) * nAttr.getY(k) + pAttr.getZ(k) * nAttr.getZ(k);
              cnt++;
            }
            if (cnt > 0 && dotSum / cnt < -0.015) {
              const idx = cg.getIndex();
              if (idx) {
                const arr = idx.array as Uint16Array | Uint32Array;
                for (let k = 0; k + 2 < arr.length; k += 3) {
                  const tmp = arr[k + 1]; arr[k + 1] = arr[k + 2]; arr[k + 2] = tmp;
                }
                idx.needsUpdate = true;
              } else {
                const uvAttr = cg.getAttribute('uv') as BufferAttribute | undefined;
                for (let k = 0; k + 2 < pAttr.count; k += 3) {
                  const px1 = pAttr.getX(k + 1), py1 = pAttr.getY(k + 1), pz1 = pAttr.getZ(k + 1);
                  pAttr.setXYZ(k + 1, pAttr.getX(k + 2), pAttr.getY(k + 2), pAttr.getZ(k + 2));
                  pAttr.setXYZ(k + 2, px1, py1, pz1);
                  const nx1 = nAttr.getX(k + 1), ny1 = nAttr.getY(k + 1), nz1 = nAttr.getZ(k + 1);
                  nAttr.setXYZ(k + 1, nAttr.getX(k + 2), nAttr.getY(k + 2), nAttr.getZ(k + 2));
                  nAttr.setXYZ(k + 2, nx1, ny1, nz1);
                  if (uvAttr) {
                    const u1 = uvAttr.getX(k + 1), v1 = uvAttr.getY(k + 1);
                    uvAttr.setXY(k + 1, uvAttr.getX(k + 2), uvAttr.getY(k + 2));
                    uvAttr.setXY(k + 2, u1, v1);
                  }
                }
                pAttr.needsUpdate = true;
                if (uvAttr) uvAttr.needsUpdate = true;
              }
              for (let k = 0; k < nAttr.count; k++) {
                nAttr.setXYZ(k, -nAttr.getX(k), -nAttr.getY(k), -nAttr.getZ(k));
              }
              nAttr.needsUpdate = true;
            }
          }
          cg.computeBoundingSphere();
          let useMat = e.mat;
          if (!Array.isArray(e.mat) && /^(Car_plastic_dark|Material_2125659471)$/i.test(e.mat.name || '')) {
            if (!normalizedTireMat) {
              normalizedTireMat = new MeshStandardMaterial({
                name: 'TireRubberNormalized',
                color: 0x131518,
                metalness: 0.04,
                roughness: 0.78,
                envMapIntensity: 0.45,
                side: DoubleSide,
              });
            }
            useMat = normalizedTireMat;
          }
          const m = new Mesh(cg, useMat);
          m.visible = true;
          m.castShadow = true;
          m.frustumCulled = true;
          spinner.add(m);
        }
        let caliper: Object3D | undefined;
        if (calBuckets[idx].length > 0) {
          caliper = new Group();
          for (const e of calBuckets[idx]) {
            const cg = e.geo.clone();
            cg.translate(-wc.x, -wc.y, -wc.z);
            if (!cg.getAttribute('normal')) cg.computeVertexNormals();
            cg.computeBoundingSphere();
            const m = new Mesh(cg, e.mat);
            m.visible = true;
            m.frustumCulled = true;
            caliper.add(m);
          }
        }
        return { spinner, caliper, hubX: wc.x, hubY: wc.y, hubZ: wc.z, radius };
      });
      profile.frontAxleZ = (wheels[0].hubZ + wheels[1].hubZ) * 0.5;
      profile.rearAxleZ = (wheels[2].hubZ + wheels[3].hubZ) * 0.5;
      profile.trackHalf = (Math.abs(wheels[0].hubX) + Math.abs(wheels[1].hubX) + Math.abs(wheels[2].hubX) + Math.abs(wheels[3].hubX)) * 0.25;
      profile.wheelRadius = (wheels[0].radius + wheels[2].radius) * 0.5;
    }
  }
  if (!wheels) {
    for (const w of wheelSpinEntries) bodyEntries.push({ geo: w.geo, mat: w.mat, path: 'body_part', box: w.box, pivot: w.c.clone(), axisY: new Vector3(0, 1, 0), axisZ: new Vector3(0, 0, 1) });
    for (const c of wheelCaliperEntries) bodyEntries.push({ geo: c.geo, mat: c.mat, path: 'body_part', box: c.box, pivot: c.c.clone(), axisY: new Vector3(0, 1, 0), axisZ: new Vector3(0, 0, 1) });
  }

  // Ensure every GLB material is visible, properly lit (envMapIntensity), and opaque unless glass/alpha-blended
  const isDodgeDemon = /vanguard|dominator|dodge|demon|challenger/i.test(name);
  const defaultPaint = paintColor ?? (isSupercar ? 0xff8000 : 0x8a9299); // Papaya Orange
  const materials = createCarMaterials(defaultPaint);
  const paintMaterials: MeshStandardMaterial[] = [materials.paint];
  const taillightMaterials: MeshStandardMaterial[] = [];
  const reverseMaterials: MeshStandardMaterial[] = [];
  const headlightMaterials: MeshStandardMaterial[] = [];
  const drlMaterials: MeshStandardMaterial[] = [];
  const seenMats = new Set<Material>();
  const replacedMats = new Map<Material, Material>();
  const rearTaillightClones = new Map<Material, MeshStandardMaterial>();
  // BMW M4 Competition 2024: the wide rear trunk panel ships with the
  // generic black material (M4_2024_trunk_..._Black, ~1.22 m wide) while the
  // rest of the body uses M4_2024_paint, so the hatch looked matte black on
  // a silver car. That one panel is repainted with the body paint; genuine
  // black trim (diffuser, light frames, trunk interior) is left alone.
  let m4TrunkPaintMat: MeshPhysicalMaterial | null = null;
  const rearReverseClones = new Map<Material, MeshStandardMaterial>();
  const frontHeadlightClones = new Map<Material, MeshStandardMaterial>();
  const frontDrlClones = new Map<Material, MeshStandardMaterial>();
  const smokedTailLensMat = new MeshPhysicalMaterial({
    name: 'SmokedTaillightGlass',
    color: 0x3a0406,
    emissive: 0x000000,
    emissiveIntensity: 0,
    metalness: 0.08,
    roughness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    reflectivity: 1.0,
    transparent: true,
    opacity: 0.16,
    envMapIntensity: 2.0,
    depthWrite: false,
    side: DoubleSide,
  });
  const smokedHeadLensMat = new MeshPhysicalMaterial({
    name: 'SmokedHeadlightGlass',
    color: 0x121820,
    emissive: 0x000000,
    emissiveIntensity: 0,
    metalness: 0.12,
    roughness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    reflectivity: 1.0,
    transparent: true,
    opacity: 0.22,
    envMapIntensity: 2.1,
    depthWrite: false,
    side: DoubleSide,
  });
  const darkLightHousingMat = new MeshStandardMaterial({
    name: 'DarkLightHousing',
    color: 0x090a0d,
    emissive: 0x000000,
    emissiveIntensity: 0,
    metalness: 0.25,
    roughness: 0.38,
    envMapIntensity: 0.7,
  });
  const unlitReflectorMat = new MeshPhysicalMaterial({
    name: 'UnlitLightReflector',
    color: 0x22252b,
    emissive: 0x000000,
    emissiveIntensity: 0,
    metalness: 0.72,
    roughness: 0.16,
    clearcoat: 0.65,
    clearcoatRoughness: 0.08,
    envMapIntensity: 1.4,
  });
  const dodgeGlassMat = isDodgeDemon
    ? new MeshPhysicalMaterial({
        name: 'DodgeTintedGlass',
        color: 0x16202a,
        metalness: 0.14,
        roughness: 0.05,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03,
        reflectivity: 1.0,
        transparent: true,
        opacity: 0.32,
        envMapIntensity: 1.85,
        depthWrite: false,
        side: DoubleSide,
      })
    : null;

  for (const e of bodyEntries) {
    const list = Array.isArray(e.mat) ? e.mat : [e.mat];

    for (let mi = 0; mi < list.length; mi++) {
      const m = list[mi];
      if (!m) continue;
      if (/M4_2024_trunk\/[^/]*_Black_\d+$/i.test(e.path)) {
        if (!m4TrunkPaintMat) {
          m4TrunkPaintMat = new MeshPhysicalMaterial({
            name: 'M4_2024_paint',
            color: overridePaint ?? defaultPaint,
            metalness: 0.25,
            roughness: 0.36,
            clearcoat: 1.0,
            clearcoatRoughness: 0.05,
            ior: 1.5,
            specularIntensity: 1.0,
            side: DoubleSide,
          });
          paintMaterials.push(m4TrunkPaintMat);
        }
        list[mi] = m4TrunkPaintMat;
        continue;
      }
      const existing = replacedMats.get(m);
      if (existing) {
        list[mi] = existing;
        continue;
      }
      const sm = m as MeshStandardMaterial;
      // On Vanguard Dominator / Dodge Challenger, ONLY replace the 3 exact greenhouse window panes
      const isDodgeGreenhousePane =
        isDodgeDemon &&
        dodgeGlassMat !== null &&
        sm.name === 'material' &&
        e.box.min.y > 0.65 * yS &&
        e.box.max.y > 0.86 * yS &&
        e.box.min.z > -0.74 * profile.halfL &&
        e.box.max.z < 0.50 * profile.halfL;

      if (isDodgeGreenhousePane) {
        list[mi] = dodgeGlassMat!;
        continue;
      }

      // Multi-layer LED Light Signature classification (Bavaria K4 GT / BMW M4 F82 + all GLBs):
      // Strictly separate smoked outer covers, dark internal housings, L-shaped LED taillight tubes,
      // clear reverse strip, hexagonal Angel-Eye DRLs, and distinct inner projector lenses!
      const matName = sm.name || '';
      const pathStr = e.path || '';
      const matAndPath = `${matName} ${pathStr}`;
      const isRearZone = e.box.max.z < -profile.halfL * 0.30;
      const isFrontZone = e.box.min.z > profile.halfL * 0.30;

      // 1. Outer smoked taillight cover glass (zero global emissive — keeps housing dark!)
      const isRearSmokedCover =
        isRearZone &&
        (/taillightglass|trunklight.*tinted|ARm4_glass_head_tinted/i.test(matAndPath) ||
          (/glass/i.test(matName) && /taillight|trunklight/i.test(pathStr)));
      if (isRearSmokedCover) {
        list[mi] = smokedTailLensMat;
        continue;
      }

      // 2. Outer clear/smoked headlight cover glass (zero global emissive!)
      const isFrontSmokedCover =
        isFrontZone &&
        (/headlightglass|ARm4_headlight.*ARm4_glass|ARm4_glass_head/i.test(matAndPath) ||
          (/^ARm4_glass$|^ARm4_Light_D$/i.test(matName) && /headlight/i.test(pathStr)));
      if (isFrontSmokedCover) {
        list[mi] = smokedHeadLensMat;
        continue;
      }

      // 3. Dark internal light housings (NEVER apply emissive to common_black inside lights!)
      const isLightDarkHousing =
        (isRearZone || isFrontZone) &&
        /common_black/i.test(matName) &&
        /headlight|taillight|trunklight/i.test(pathStr);
      if (isLightDarkHousing) {
        list[mi] = darkLightHousingMat;
        continue;
      }

      // 4. Reverse light strip (unlit clear/silver unless gear === 'R')
      const isRearReverseMesh =
        isRearZone &&
        (/ARm4_rev|reverse_?light|reverselight/i.test(matAndPath));
      if (isRearReverseMesh && sm.isMeshStandardMaterial) {
        let revMat = rearReverseClones.get(m);
        if (!revMat) {
          revMat = sm.clone();
          revMat.name = `${matName || 'Reverse'}_RearRevLED`;
          revMat.visible = true;
          revMat.color?.setHex(0xd8e0ea);
          revMat.emissive?.setHex(0xffffff);
          revMat.emissiveIntensity = 0;
          revMat.toneMapped = false;
          revMat.roughness = 0.10;
          revMat.metalness = 0.35;
          revMat.needsUpdate = true;
          rearReverseClones.set(m, revMat);
          reverseMaterials.push(revMat);
        }
        list[mi] = revMat;
        continue;
      }

      // 5. Unlit turn-signal / reflector inserts inside headlight or taillight housings
      const isUnlitLightInsert =
        (isRearZone || isFrontZone) &&
        (/ARm4_headsignal|ARm4_tailsignal|^hedlight_o$/i.test(matName) ||
          (/signal/i.test(matName) && /headlight|taillight|trunklight/i.test(pathStr)));
      if (isUnlitLightInsert) {
        list[mi] = unlitReflectorMat;
        continue;
      }

      // 6. Sharp L-shaped LED taillight tubes (ONLY the actual LED tube sub-mesh glows crimson!)
      const isRearTaillightTube =
        isRearZone &&
        !/brakepedal|brakedisc|caliper|reflector_bumper|common_black|signal|rev/i.test(matName) &&
        !/_Black$/i.test(matName) &&
        (/ARm4_taillight_alt|ARm4_chmsl|taillight|tail_?light|rear_?light|red_?light|brake_?light|redglass/i.test(matName) ||
          // BMW M4 Competition 2024: the actual LED tubes use the generic
          // black M4_2024_LS8 material and are only identifiable by node
          // name (..._taillight_2025_0 / ..._LS5_0 / ..._RS3_0). Without
          // this they stayed black under the smoked cover: pale taillights.
          /(?:taillight_2025|_LS5|_RS3)_\d+$/i.test(pathStr) ||
          (isDodgeDemon && /^GLSS$/i.test(matName) && e.box.max.z < -profile.halfL * 0.55));
      if (isRearTaillightTube && sm.isMeshStandardMaterial) {
        let tlMat = rearTaillightClones.get(m);
        if (!tlMat) {
          tlMat = sm.clone();
          tlMat.name = `${matName || 'Taillight'}_RearLED`;
          tlMat.visible = true;
          tlMat.map = null;
          tlMat.emissiveMap = null;
          tlMat.metalness = 0.0;
          tlMat.color?.setHex(0xff0008);
          tlMat.emissive?.setHex(0xff0006);
          tlMat.emissiveIntensity = 2.4;
          tlMat.toneMapped = false;
          tlMat.roughness = 0.06;
          tlMat.needsUpdate = true;
          rearTaillightClones.set(m, tlMat);
          taillightMaterials.push(tlMat);
        }
        list[mi] = tlMat;
        continue;
      }

      // 7. Front Angular/Hexagonal Twin Angel-Eye DRL Rings (`ARm4_runninglight`, `drl`, `daytime`)
      const isFrontDrlMesh =
        isFrontZone &&
        /ARm4_runninglight|runninglight|drl|daytime|angel|corona/i.test(matName);
      if (isFrontDrlMesh && sm.isMeshStandardMaterial) {
        let drlMat = frontDrlClones.get(m);
        if (!drlMat) {
          drlMat = sm.clone();
          drlMat.name = `${matName || 'DRL'}_FrontDRL`;
          drlMat.visible = true;
          drlMat.color?.setHex(0xffffff);
          drlMat.emissive?.setHex(0xe8f4ff);
          drlMat.emissiveIntensity = 2.4;
          drlMat.toneMapped = false;
          drlMat.roughness = 0.06;
          drlMat.needsUpdate = true;
          frontDrlClones.set(m, drlMat);
          drlMaterials.push(drlMat);
        }
        list[mi] = drlMat;
        continue;
      }

      // 8. Front Inner Projector Lenses (`ARm4_lowbeam`, `ARm4_highbeam`, generic headlight emitters)
      const isFrontProjectorMesh =
        isFrontZone &&
        !/tail|rear|brake|rev|turn|signal|glass|common_black|hedlight_o/i.test(matName) &&
        (/ARm4_lowbeam|ARm4_highbeam|lowbeam|highbeam|xenon|led_?front|headlight|^lightglass$/i.test(matName) ||
          (/lamp|light/i.test(matName) && !/Light_D/i.test(matName) && e.box.min.z > profile.halfL * 0.45));
      if (isFrontProjectorMesh && sm.isMeshStandardMaterial) {
        let hlMat = frontHeadlightClones.get(m);
        if (!hlMat) {
          hlMat = sm.clone();
          hlMat.name = `${matName || 'Projector'}_FrontBeam`;
          hlMat.visible = true;
          hlMat.color?.setHex(0x1b2330);
          hlMat.emissive?.setHex(0xe8f4ff);
          hlMat.emissiveIntensity = 0.06;
          hlMat.toneMapped = false;
          hlMat.roughness = 0.06;
          hlMat.metalness = 0.45;
          hlMat.needsUpdate = true;
          frontHeadlightClones.set(m, hlMat);
          headlightMaterials.push(hlMat);
        }
        list[mi] = hlMat;
        continue;
      }

      if (seenMats.has(m)) continue;
      seenMats.add(m);
      m.visible = true;

      const isGlassOrAlpha = /glass|glss|window|alpha|grid|detail|decal|light/i.test(sm.name) || Boolean(sm.alphaMap);
      if (!isGlassOrAlpha && sm.opacity < 0.99 && !sm.transparent) {
        sm.opacity = 1.0;
      }
      if (!isGlassOrAlpha && sm.transparent && sm.opacity <= 0.05) {
        sm.transparent = false;
        sm.opacity = 1.0;
      }
      if (sm.isMeshStandardMaterial && (sm.envMapIntensity === undefined || sm.envMapIntensity < 1.15)) {
        sm.envMapIntensity = 1.25;
      }
      if (isGlassOrAlpha && sm.isMeshStandardMaterial) {
        sm.roughness = Math.min(sm.roughness ?? 0.08, 0.06);
        sm.envMapIntensity = 1.9;
      }
      if (/^(Car_?paint|Car_?Paint_?\.?\d*|CARS|carpaint_second|ARm4_main|[A-Za-z0-9_]+_paint)$/i.test(sm.name)) {
        const phys = new MeshPhysicalMaterial({
          name: sm.name,
          color: sm.color.clone(),
          map: sm.map,
          normalMap: sm.normalMap,
          normalScale: sm.normalScale ? sm.normalScale.clone() : undefined,
          roughnessMap: sm.roughnessMap,
          metalnessMap: sm.metalnessMap,
          aoMap: sm.aoMap,
          metalness: 0.25,
          roughness: 0.36,
          clearcoat: 1.0,
          clearcoatRoughness: 0.05,
          ior: 1.5,
          specularIntensity: 1.0,
          side: sm.side,
          transparent: false,
          opacity: 1.0,
        });
        // Apply user-picked color override to any car, or defaultPaint for untextured McLaren Carpaint
        if (overridePaint !== undefined) phys.color.setHex(overridePaint);
        else if (/^Carpaint$/i.test(sm.name)) phys.color.setHex(defaultPaint);
        replacedMats.set(m, phys);
        list[mi] = phys;
        paintMaterials.push(phys);
      } else if (/carbon|splitter|diffuser|spoiler|wing|lip|aero|skirt/i.test(`${sm.name} ${e.path}`) && !isGlassOrAlpha) {
        const carbonPack = getCarbonFiberTextures(false);
        const carbonMat = new MeshPhysicalMaterial({
          name: sm.name,
          color: 0xffffff,
          map: carbonPack.map,
          normalMap: carbonPack.normalMap,
          normalScale: new Vector2(0.55, 0.55),
          roughnessMap: carbonPack.roughnessMap,
          metalness: 0.25,
          roughness: 0.30,
          clearcoat: 0.94,
          clearcoatRoughness: 0.06,
          reflectivity: 0.9,
          envMapIntensity: 1.7,
          side: sm.side,
        });
        replacedMats.set(m, carbonMat);
        list[mi] = carbonMat;
      } else if (/disc|disk|rotor/i.test(`${sm.name} ${e.path}`) && !isGlassOrAlpha) {
        const discPack = getBrakeDiscTextures(false);
        sm.map = sm.map ?? discPack.map;
        sm.normalMap = sm.normalMap ?? discPack.normalMap;
        sm.normalScale = new Vector2(0.5, 0.5);
        sm.roughnessMap = sm.roughnessMap ?? discPack.roughnessMap;
        sm.metalness = 0.92;
        sm.roughness = 0.42;
        sm.envMapIntensity = 1.25;
      }
      list[mi].needsUpdate = true;
    }
    if (Array.isArray(e.mat)) e.mat = list;
    else if (list.length === 1) e.mat = list[0];
  }

  // Auto-detect dedicated factory panel sub-meshes (doors, hood, trunk, bumpers) by geometry envelope
  // so models with unnamed Blender meshes (e.g. Circle053_Car_Paint_0, Object_101) follow exact factory seams!
  const hasHollowCenter = (geo: BufferGeometry, centerHalfX: number): boolean => {
    const pos = geo.getAttribute('position');
    if (!pos || pos.count === 0) return false;
    const step = Math.max(1, Math.floor(pos.count / 250));
    for (let i = 0; i < pos.count; i += step) {
      if (Math.abs(pos.getX(i)) < centerHalfX) return false;
    }
    return true;
  };

  const halfW = profile.width * 0.5;
  const factoryGroupByIdx = new Map<number, DeformGroup | 'DOOR_LR'>();
  let factoryDoorMinZ = Infinity, factoryDoorMaxZ = -Infinity;
  let factoryDoorMinY = Infinity, factoryDoorMaxY = -Infinity;
  let detectedFactoryDoors = false;
  let detectedFactoryHood = false;
  let detectedFactoryTrunk = false;
  let detectedFactoryFrontBumper = false;
  let detectedFactoryRearBumper = false;

  for (let idx = 0; idx < bodyEntries.length; idx++) {
    const e = bodyEntries[idx];
    const b = e.box;
    const xSpan = b.max.x - b.min.x;
    const ySpan = b.max.y - b.min.y;
    const zSpan = b.max.z - b.min.z;
    const maxAbsX = Math.max(Math.abs(b.min.x), Math.abs(b.max.x));
    const isOneSideDoor = (b.min.x > halfW * 0.35 || b.max.x < -halfW * 0.35);
    const isMirroredLR = b.min.x < -halfW * 0.72 && b.max.x > halfW * 0.72 && hasHollowCenter(e.geo, halfW * 0.42);
    const isSkirtOrTrim = /skirt|sill|rocker|trim|molding|strip|badge|decal|fender|mudflap/i.test(e.path);

    // 1. Dedicated factory door panel mesh (tall side door only; excludes flat lower skirts/rockers)
    if (
      !isSkirtOrTrim &&
      b.min.z > -profile.halfL * 0.42 &&
      b.max.z < profile.halfL * 0.48 &&
      zSpan > profile.halfL * 0.28 &&
      ySpan > 0.34 * yS &&
      b.max.y > 0.54 * yS &&
      b.min.y > 0.12 * yS &&
      b.max.y < 0.80 * yS &&
      maxAbsX > halfW * 0.72 &&
      (isOneSideDoor || isMirroredLR)
    ) {
      factoryGroupByIdx.set(idx, isMirroredLR ? 'DOOR_LR' : (b.min.x > 0 ? DeformGroup.DoorL : DeformGroup.DoorR));
      detectedFactoryDoors = true;
      if (b.min.z < factoryDoorMinZ) factoryDoorMinZ = b.min.z;
      if (b.max.z > factoryDoorMaxZ) factoryDoorMaxZ = b.max.z;
      if (b.min.y < factoryDoorMinY) factoryDoorMinY = b.min.y;
      if (b.max.y > factoryDoorMaxY) factoryDoorMaxY = b.max.y;
      continue;
    }

    // 2. Dedicated factory front bumper
    if (
      b.min.z > profile.halfL * 0.62 &&
      b.max.z > profile.halfL * 0.88 &&
      b.max.y < 0.60 * yS &&
      xSpan > profile.width * 0.55
    ) {
      factoryGroupByIdx.set(idx, DeformGroup.BumperF);
      detectedFactoryFrontBumper = true;
      continue;
    }

    // 3. Dedicated factory rear bumper
    if (
      b.max.z < -profile.halfL * 0.58 &&
      b.min.z < -profile.halfL * 0.88 &&
      b.max.y < 0.62 * yS &&
      xSpan > profile.width * 0.55
    ) {
      factoryGroupByIdx.set(idx, DeformGroup.BumperR);
      detectedFactoryRearBumper = true;
      continue;
    }

    // 4. Dedicated factory hood
    if (
      b.min.z > profile.halfL * 0.22 &&
      b.max.z > profile.halfL * 0.78 &&
      b.min.y > 0.42 * yS &&
      b.max.y < 0.78 * yS &&
      zSpan > profile.halfL * 0.42 &&
      xSpan > profile.width * 0.45
    ) {
      factoryGroupByIdx.set(idx, DeformGroup.Hood);
      detectedFactoryHood = true;
      continue;
    }

    // 5. Dedicated factory trunk lid
    if (
      b.max.z < -profile.halfL * 0.62 &&
      b.min.z < -profile.halfL * 0.86 &&
      b.min.y > 0.54 * yS &&
      b.max.y < 0.84 * yS &&
      xSpan > profile.width * 0.35
    ) {
      factoryGroupByIdx.set(idx, DeformGroup.Trunk);
      detectedFactoryTrunk = true;
    }
  }

  // Group door-mounted side mirrors & exterior door handles with their respective door so they swing open together
  if (detectedFactoryDoors) {
    for (let idx = 0; idx < bodyEntries.length; idx++) {
      if (factoryGroupByIdx.has(idx)) continue;
      const e = bodyEntries[idx];
      if (/skirt|sill|rocker|fender|mudflap|trim/i.test(e.path)) continue;
      const b = e.box;
      const zSpan = b.max.z - b.min.z;
      const maxAbsX = Math.max(Math.abs(b.min.x), Math.abs(b.max.x));
      if (
        zSpan < profile.halfL * 0.38 &&
        b.min.z >= factoryDoorMinZ - 0.10 &&
        b.max.z <= factoryDoorMaxZ + 0.10 &&
        b.min.y > 0.35 * yS &&
        b.min.y >= factoryDoorMinY - 0.04 &&
        b.max.y <= factoryDoorMaxY + 0.22 &&
        maxAbsX > halfW * 0.78 &&
        hasHollowCenter(e.geo, halfW * 0.65)
      ) {
        const isLR = b.min.x < 0 && b.max.x > 0;
        factoryGroupByIdx.set(idx, isLR ? 'DOOR_LR' : (b.min.x > 0 ? DeformGroup.DoorL : DeformGroup.DoorR));
      }
    }
  }

  // Exact Dodge Challenger SRT Demon factory panel & trim grouping (keeps Air-Grabber scoop on Hood,
  // carbon wing on Trunk, and side mirrors on Doors so nothing floats mid-air during crashes)
  if (isDodgeDemon) {
    for (let idx = 0; idx < bodyEntries.length; idx++) {
      const p = bodyEntries[idx].path;
      if (/(?:^|\/)(Object_52|Object_29|Object_30)(?:[/_.]|$)/i.test(p)) {
        factoryGroupByIdx.set(idx, DeformGroup.Hood);
        detectedFactoryHood = true;
      } else if (/(?:^|\/)(Object_53|Object_22|Object_34)(?:[/_.]|$)/i.test(p)) {
        factoryGroupByIdx.set(idx, DeformGroup.Trunk);
        detectedFactoryTrunk = true;
      } else if (/(?:^|\/)(Object_51|Object_12|Object_13|Object_15)(?:[/_.]|$)/i.test(p)) {
        factoryGroupByIdx.set(idx, 'DOOR_LR');
      } else if (/(?:^|\/)Object_38(?:[/_.]|$)/i.test(p)) {
        factoryGroupByIdx.set(idx, DeformGroup.BumperF);
        detectedFactoryFrontBumper = true;
      } else if (/(?:^|\/)Object_16(?:[/_.]|$)/i.test(p)) {
        factoryGroupByIdx.set(idx, DeformGroup.BumperR);
        detectedFactoryRearBumper = true;
      }
    }
  }

  const hasExplicitFrontBumper = detectedFactoryFrontBumper || bodyEntries.some((e) => /(?:^|\/)(FRONT_BUMPER|g_Bumper_F|ARm4_bumper_F)(?:[/_.]|$)|(bumper|splitter).*(front|f\b)/i.test(e.path));
  const hasExplicitRearBumper = detectedFactoryRearBumper || bodyEntries.some((e) => /(?:^|\/)(REAR_BUMPER|g_Diffuser|ARm4_bumper_R)(?:[/_.]|$)|(bumper|diffuser|valance).*(rear|back|r\b)/i.test(e.path));
  const hasExplicitHood = detectedFactoryHood || bodyEntries.some((e) => /(?:^|\/)(HOOD|GEO_HOOD|bonnet|capot|frunk|ARm4_hood)(?:[/_.]|$)/i.test(e.path));
  const hasExplicitTrunk = detectedFactoryTrunk || bodyEntries.some((e) => /(?:^|\/)(MOTORHOOD|trunk|boot|tailgate|decklid|ARm4_trunk)(?:[/_.]|$)/i.test(e.path));

  const classifyPath = (p: string): DeformGroup | null => {
    // BMW M4 (F82) exact factory panel seams / shutlines (ARm4_*)
    if (/(?:^|\/)ARm4_hood(?:[/_.]|$)/i.test(p)) return DeformGroup.Hood;
    if (/(?:^|\/)(ARm4_trunk|ARm4_lip_carbon|ARm4_trunklight|ARm4_R_logo_M|ARm4_m4_badge)(?:[/_.]|$)/i.test(p)) return DeformGroup.Trunk;
    if (/(?:^|\/)(ARm4_bumper_F|ARm4_grille_carbon|ARm4_splitter_street|ARm4_canards_carbon|ARm4_F_logo_M)(?:[/_.]|$)/i.test(p)) return DeformGroup.BumperF;
    if (/(?:^|\/)(ARm4_bumper_R|ARm4_bumper_Support|ARm4_rear_diffuser|ARm4_mudflaps_R)(?:[/_.]|$)/i.test(p)) return DeformGroup.BumperR;
    if (/(?:^|\/)(ARm4_door_L|ARm4_doorpanel_L|ARm4_doorglass_L|ARm4_mirror_L)(?:[/_.]|$)/i.test(p)) return DeformGroup.DoorL;
    if (/(?:^|\/)(ARm4_door_R|ARm4_doorpanel_R|ARm4_doorglass_R|ARm4_mirror_R)(?:[/_.]|$)/i.test(p)) return DeformGroup.DoorR;
    if (/(?:^|\/)(ARm4_fender_L|ARm4_dender_trim_L|ARm4_fender_trim_L|ARm4_mudflaps_F_L)(?:[/_.]|$)/i.test(p)) return DeformGroup.SideL;
    if (/(?:^|\/)(ARm4_fender_R|ARm4_fender_trim_R|ARm4_mudflaps_F_R)(?:[/_.]|$)/i.test(p)) return DeformGroup.SideR;
    if (/(?:^|\/)(ARm4_roof|ARm4_ariel|ARm4_body|ARm4_interior|ARm4_gts_pad|ARm4_windshield|ARm4_backlight|ARm4_sideglass|ARm4_taillight|ARm4_headlight|ARm4_underbody|ARm4_exhaust|ARm4_subframe_R|ARm4_subframe_F|ARm4_diff|ARm4_diff_F|ARm4_driveshaft|ARm4_halfshaft|ARm4_lowerarm|ARm4_upperarm|ARm4_spring_R|ARm4_shock_R|ARm4_hub_F|ARm4_tierod_F|ARm4_transfercase|ARm4_steeringbox|ARm4_transmission|ARm4_heatshield|ARm4_enginebay)(?:[/_.]|$)/i.test(p)) return DeformGroup.Body;

    if (/(?:^|\/)(HOOD|GEO_HOOD|bonnet|capot|frunk)(?:\/|$)/i.test(p)) return DeformGroup.Hood;
    if (/(?:^|\/)(MOTORHOOD|trunk|boot|tailgate|decklid)(?:\/|$)/i.test(p)) return DeformGroup.Trunk;
    if (/(?:^|\/)(FRONT_BUMPER|g_Bumper_F)(?:\/|$)|(bumper|grille|splitter|lip).*(front|f\b)|(front|f\b).*(bumper|grille|splitter)/i.test(p)) return DeformGroup.BumperF;
    if (/(?:^|\/)(REAR_BUMPER|g_Diffuser)(?:\/|$)|(bumper|diffuser|valance).*(rear|back|r\b)|(rear|back|r\b).*(bumper|diffuser)/i.test(p)) return DeformGroup.BumperR;
    // Detachable left/right doors & door-mounted assemblies
    if (/DOOR_L1\/GEO_DOOR_RR/i.test(p)) return DeformGroup.DoorR;
    if (/DOOR_R1\/polymsh5/i.test(p)) return DeformGroup.DoorL;
    if (/(?:^|\/)(DOOR_L1|DOOR_L|GEO_DOOR_L|door_left|porte_g)(?:\/|$)/i.test(p)) return DeformGroup.DoorL;
    if (/(?:^|\/)(DOOR_R1|DOOR_R|GEO_DOOR_R1|door_right|porte_d)(?:\/|$)/i.test(p)) return DeformGroup.DoorR;
    if (/(?:^|\/)(GEO_frontFender_L|fender_l|quarter_l|side_l|sill_l)(?:\/|$)/i.test(p)) return DeformGroup.SideL;
    if (/(?:^|\/)(GEO_frontFender_R|fender_r|quarter_r|side_r|sill_r)(?:\/|$)/i.test(p)) return DeformGroup.SideR;
    return null;
  };
  const classifyPoint = (x: number, y: number, z: number): DeformGroup => {
    // Only slice unified body geometry when the GLB lacks dedicated factory meshes for that panel
    if (!hasExplicitFrontBumper) {
      const frontBumperMaxY = Math.abs(x) < 0.38 ? 0.66 * yS : 0.54 * yS;
      if (z > profile.halfL - 0.40 && y < frontBumperMaxY) return DeformGroup.BumperF;
    }
    if (!hasExplicitRearBumper) {
      if (z < -profile.halfL + 0.34 && y < 0.54 * yS && Math.abs(x) < profile.planHalfW(z) * 0.94) return DeformGroup.BumperR;
    }
    if (!hasExplicitHood && z > profile.cowlZ + 0.04 && z < profile.hoodFrontZ + 0.05 && y > profile.beltY(z) - 0.04 && Math.abs(x) < profile.planHalfW(z) * 0.82) return DeformGroup.Hood;
    if (!hasExplicitTrunk && z < profile.deckZ - 0.04 && z > profile.trunkEndZ - 0.06 && y > profile.beltY(z) - 0.05 && Math.abs(x) < profile.planHalfW(z) * 0.82) return DeformGroup.Trunk;
    const hw = profile.planHalfW(z);
    const belt = profile.beltY(z);
    if (y < belt + 0.04 && Math.abs(x) > hw * 0.62) {
      return x > 0 ? DeformGroup.SideL : DeformGroup.SideR;
    }
    return DeformGroup.Body;
  };

  // Group sub-geometries by (DeformGroup, Material) without destructive vertex welding so UVs, indices & shading stay 100% intact
  const rawParts: CarPart[] = [];
  const rawRigidParts: CarPart[] = [];
  const rawSpoilerParts: CarPart[] = [];
  const spoilerBox = new Box3();

  // Extract articulated mechanical, suspension, drivetrain & BMW M4 cockpit assemblies for live real-time animation
  const splitLeftRightByX = (geo: BufferGeometry): { left: BufferGeometry | null; right: BufferGeometry | null } => {
    const pos = geo.getAttribute('position') as BufferAttribute;
    if (!pos || pos.count < 3) return { left: null, right: null };
    const norm = geo.getAttribute('normal') as BufferAttribute | undefined;
    const uv = geo.getAttribute('uv') as BufferAttribute | undefined;
    const index = geo.getIndex();
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
    const lPos: number[] = [], rPos: number[] = [];
    const lNorm: number[] = [], rNorm: number[] = [];
    const lUv: number[] = [], rUv: number[] = [];
    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
      const pDst = cx >= 0 ? lPos : rPos;
      pDst.push(
        pos.getX(i0), pos.getY(i0), pos.getZ(i0),
        pos.getX(i1), pos.getY(i1), pos.getZ(i1),
        pos.getX(i2), pos.getY(i2), pos.getZ(i2),
      );
      if (norm) {
        const nDst = cx >= 0 ? lNorm : rNorm;
        nDst.push(
          norm.getX(i0), norm.getY(i0), norm.getZ(i0),
          norm.getX(i1), norm.getY(i1), norm.getZ(i1),
          norm.getX(i2), norm.getY(i2), norm.getZ(i2),
        );
      }
      if (uv) {
        const uDst = cx >= 0 ? lUv : rUv;
        uDst.push(uv.getX(i0), uv.getY(i0), uv.getX(i1), uv.getY(i1), uv.getX(i2), uv.getY(i2));
      }
    }
    const build = (pArr: number[], nArr: number[], uArr: number[]): BufferGeometry | null => {
      if (pArr.length < 9) return null;
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pArr), 3));
      if (nArr.length === pArr.length) g.setAttribute('normal', new BufferAttribute(new Float32Array(nArr), 3));
      else g.computeVertexNormals();
      if (uArr.length === (pArr.length / 3) * 2) g.setAttribute('uv', new BufferAttribute(new Float32Array(uArr), 2));
      g.computeBoundingBox();
      return g;
    };
    return { left: build(lPos, lNorm, lUv), right: build(rPos, rNorm, rUv) };
  };

  const buildAnimatedGroup = (
    entries: { geo: BufferGeometry; mat: Material | Material[] }[],
    pivot: [number, number, number],
    partName: string,
    wrapInner = false,
  ): { group: Group; innerGroup?: Group } => {
    const group = new Group();
    group.name = partName;
    group.position.set(pivot[0], pivot[1], pivot[2]);
    const innerGroup = wrapInner ? new Group() : undefined;
    if (innerGroup) {
      innerGroup.name = `${partName}_spin`;
      group.add(innerGroup);
    }
    const targetParent = innerGroup ?? group;
    for (let i = 0; i < entries.length; i++) {
      const g = entries[i].geo.clone();
      g.translate(-pivot[0], -pivot[1], -pivot[2]);
      if (!g.getAttribute('normal')) g.computeVertexNormals();
      g.computeBoundingBox();
      g.computeBoundingSphere();
      if (g.boundingSphere) g.boundingSphere.radius += 0.6;
      const mesh = new Mesh(g, entries[i].mat);
      mesh.name = `${partName}_${i}`;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;
      targetParent.add(mesh);
    }
    return { group, innerGroup };
  };

  const animatedParts: AnimatedMechanicalPart[] = [];
  const consumedAnimatedIdx = new Set<number>();
  type EntryType = (typeof bodyEntries)[number];
  const steerBucket: EntryType[] = [];
  const stalkBucket: EntryType[] = [];
  const gasBucket: EntryType[] = [];
  const brakeBucket: EntryType[] = [];
  const exhaustBucket: EntryType[] = [];
  const needleBuckets: { kind: 'needleTacho' | 'needleSpeedo' | 'needleTemp' | 'needleFuel'; entries: EntryType[] }[] = [
    { kind: 'needleTacho', entries: [] },
    { kind: 'needleSpeedo', entries: [] },
    { kind: 'needleTemp', entries: [] },
    { kind: 'needleFuel', entries: [] },
  ];
  const rawPreEngineEntries: { geo: BufferGeometry; mat: Material | Material[]; path: string }[] = [];
  const preEngineBox = new Box3();

  for (let idx = 0; idx < bodyEntries.length; idx++) {
    const e = bodyEntries[idx];
    const p = e.path;
    if (/(?:^|\/)(ARm4_steer_carbon|ARm4_steer_stick_msport)(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      steerBucket.push(e);
      continue;
    }
    if (/(?:^|\/)ARm4_signalstalk(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      stalkBucket.push(e);
      continue;
    }
    if (/(?:^|\/)ARm4_gaspedal(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      gasBucket.push(e);
      continue;
    }
    if (/(?:^|\/)ARm4_brakepedal(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      brakeBucket.push(e);
      continue;
    }
    if (/(?:^|\/)ARm4_needle_tacho(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      needleBuckets[0].entries.push(e);
      continue;
    }
    if (/(?:^|\/)ARm4_needle_speedo(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      needleBuckets[1].entries.push(e);
      continue;
    }
    if (/(?:^|\/)ARm4_needle_temp(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      needleBuckets[2].entries.push(e);
      continue;
    }
    if (/(?:^|\/)ARm4_needle_fuel(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      needleBuckets[3].entries.push(e);
      continue;
    }
    if (/(?:^|\/)(ARm4_exhaust_L|ARm4_exhaust|exhaust|muffler|tailpipe)(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      exhaustBucket.push(e);
      continue;
    }
    if (/(?:^|\/)(ARm4_engine_i6|ARm4_engine|ARm4_header_i6|ARm4_header_i6_turbo)(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      preEngineBox.union(e.box);
      rawPreEngineEntries.push({ geo: e.geo, mat: e.mat, path: p });
      continue;
    }
    if (/(?:^|\/)ARm4_swaybar_F(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      const b = e.box;
      const c = new Vector3(); b.getCenter(c);
      const pivot: [number, number, number] = [c.x, c.y, c.z];
      const { group } = buildAnimatedGroup([{ geo: e.geo, mat: e.mat }], pivot, 'anim_swaybar_F');
      animatedParts.push({ kind: 'swayBar', group, pivot, axis: [0, 0, 1], span: Math.max(0.6, b.max.x - b.min.x) });
      continue;
    }
    if (/(?:^|\/)ARm4_driveshaft(?:[/_.]|$)/i.test(p)) {
      consumedAnimatedIdx.add(idx);
      const c = new Vector3(); e.box.getCenter(c);
      const useNodePivot = e.pivot.lengthSq() > 1e-4;
      const pivot: [number, number, number] = useNodePivot ? [e.pivot.x, e.pivot.y, e.pivot.z] : [c.x, c.y, c.z];
      const { group } = buildAnimatedGroup([{ geo: e.geo, mat: e.mat }], pivot, 'anim_driveshaft');
      animatedParts.push({ kind: 'driveshaft', group, pivot, axis: [0, 0, 1], span: Math.max(0.5, e.box.max.z - e.box.min.z) });
      continue;
    }
    // Split symmetric L/R suspension & steering linkage meshes at X = 0
    const isStrutF = /(?:^|\/)ARm4_strut_F(?:[/_.]|$)/i.test(p);
    const isSpringShockR = /(?:^|\/)(ARm4_spring_R|ARm4_shock_R)(?:[/_.]|$)/i.test(p);
    const isArmF = /(?:^|\/)(ARm4_lowerarm_F_a|ARm4_lowerarm_F_b)(?:[/_.]|$)/i.test(p);
    const isArmR = /(?:^|\/)(ARm4_lowerarm_R|ARm4_upperarm_R)(?:[/_.]|$)/i.test(p);
    const isTieRodF = /(?:^|\/)ARm4_tierod_F(?:[/_.]|$)/i.test(p);
    const isHubF = /(?:^|\/)ARm4_hub_F(?:[/_.]|$)/i.test(p);
    const isHalfF = /(?:^|\/)ARm4_halfshaft_F(?:[/_.]|$)/i.test(p);
    const isHalfR = /(?:^|\/)ARm4_halfshaft_R(?:[/_.]|$)/i.test(p);
    if (isStrutF || isSpringShockR || isArmF || isArmR || isTieRodF || isHubF || isHalfF || isHalfR) {
      consumedAnimatedIdx.add(idx);
      const { left, right } = splitLeftRightByX(e.geo);
      const isRear = isSpringShockR || isArmR || isHalfR;
      const sides: { geo: BufferGeometry | null; isLeft: boolean }[] = [
        { geo: left, isLeft: true },
        { geo: right, isLeft: false },
      ];
      for (const sd of sides) {
        if (!sd.geo || !sd.geo.boundingBox) continue;
        const b = sd.geo.boundingBox;
        const c = new Vector3(); b.getCenter(c);
        const sideSign: 1 | -1 = sd.isLeft ? 1 : -1;
        const wheelIndex = (isRear ? 2 : 0) + (sd.isLeft ? 0 : 1);
        const sideTag = sd.isLeft ? 'L' : 'R';
        if (isStrutF || isSpringShockR) {
          const pivot: [number, number, number] = [c.x, b.max.y, c.z];
          const span = Math.max(0.12, b.max.y - b.min.y);
          const { group } = buildAnimatedGroup([{ geo: sd.geo, mat: e.mat }], pivot, `anim_strut_${p.slice(-10)}_${sideTag}`);
          animatedParts.push({ kind: 'strut', group, wheelIndex, sideSign, pivot, axis: [0, 1, 0], span });
        } else if (isArmF || isArmR) {
          const px = sd.isLeft ? b.min.x : b.max.x;
          const pivot: [number, number, number] = [px, c.y, c.z];
          const span = Math.max(0.14, b.max.x - b.min.x);
          const { group } = buildAnimatedGroup([{ geo: sd.geo, mat: e.mat }], pivot, `anim_arm_${idx}_${sideTag}`);
          animatedParts.push({ kind: 'controlArm', group, wheelIndex, sideSign, pivot, axis: [0, 0, 1], span });
        } else if (isTieRodF) {
          const px = sd.isLeft ? b.min.x : b.max.x;
          const pivot: [number, number, number] = [px, c.y, c.z];
          const span = Math.max(0.14, b.max.x - b.min.x);
          const rackStroke = c.z >= profile.frontAxleZ ? 0.06 : -0.06;
          const { group } = buildAnimatedGroup([{ geo: sd.geo, mat: e.mat }], pivot, `anim_tierod_${sideTag}`);
          animatedParts.push({ kind: 'tieRod', group, wheelIndex, sideSign, pivot, axis: [0, 0, rackStroke], span });
        } else if (isHubF) {
          const pivot: [number, number, number] = [c.x, c.y, c.z];
          const { group } = buildAnimatedGroup([{ geo: sd.geo, mat: e.mat }], pivot, `anim_hub_F_${sideTag}`);
          animatedParts.push({ kind: 'frontHub', group, wheelIndex, sideSign, pivot, axis: [0, 1, 0], span: Math.max(0.12, b.max.y - b.min.y) });
        } else if (isHalfF || isHalfR) {
          const px = sd.isLeft ? b.min.x : b.max.x;
          const pivot: [number, number, number] = [px, c.y, c.z];
          const span = Math.max(0.16, b.max.x - b.min.x);
          const { group, innerGroup } = buildAnimatedGroup([{ geo: sd.geo, mat: e.mat }], pivot, `anim_halfshaft_${isRear ? 'R' : 'F'}_${sideTag}`, true);
          animatedParts.push({ kind: 'halfShaft', group, innerGroup, wheelIndex, sideSign, pivot, axis: [1, 0, 0], span });
        }
      }
    }
  }

  if (steerBucket.length > 0) {
    const refEntry = steerBucket.find((s) => /ARm4_steer_carbon/i.test(s.path)) ?? steerBucket[0];
    const pivot: [number, number, number] = [refEntry.pivot.x, refEntry.pivot.y, refEntry.pivot.z];
    const { group } = buildAnimatedGroup(steerBucket, pivot, 'anim_steeringWheel');
    animatedParts.push({
      kind: 'steeringWheel',
      group,
      pivot,
      axis: [refEntry.axisY.x, refEntry.axisY.y, refEntry.axisY.z],
      span: 0.35,
    });
  }
  if (stalkBucket.length > 0) {
    const ref = stalkBucket[0];
    const pivot: [number, number, number] = [ref.pivot.x, ref.pivot.y, ref.pivot.z];
    const { group } = buildAnimatedGroup(stalkBucket, pivot, 'anim_signalStalk');
    animatedParts.push({ kind: 'signalStalk', group, pivot, axis: [ref.axisY.x, ref.axisY.y, ref.axisY.z], span: 0.14 });
  }
  if (gasBucket.length > 0) {
    const ref = gasBucket[0];
    const pivot: [number, number, number] = [ref.pivot.x, ref.pivot.y, ref.pivot.z];
    const { group } = buildAnimatedGroup(gasBucket, pivot, 'anim_gasPedal');
    animatedParts.push({ kind: 'gasPedal', group, pivot, axis: [1, 0, 0], span: 0.18 });
  }
  if (brakeBucket.length > 0) {
    const ref = brakeBucket[0];
    const pivot: [number, number, number] = [ref.pivot.x, ref.pivot.y, ref.pivot.z];
    const { group } = buildAnimatedGroup(brakeBucket, pivot, 'anim_brakePedal');
    animatedParts.push({ kind: 'brakePedal', group, pivot, axis: [1, 0, 0], span: 0.18 });
  }
  for (const nb of needleBuckets) {
    if (nb.entries.length === 0) continue;
    const ref = nb.entries[0];
    const pivot: [number, number, number] = [ref.pivot.x, ref.pivot.y, ref.pivot.z];
    const { group } = buildAnimatedGroup(nb.entries, pivot, `anim_${nb.kind}`);
    animatedParts.push({ kind: nb.kind, group, pivot, axis: [ref.axisZ.x, ref.axisZ.y, ref.axisZ.z], span: 0.04 });
  }
  if (exhaustBucket.length > 0) {
    const exBox = new Box3();
    for (const ex of exhaustBucket) exBox.union(ex.box);
    const ec = new Vector3(); exBox.getCenter(ec);
    const pivot: [number, number, number] = [ec.x, ec.y, ec.z];
    const { group } = buildAnimatedGroup(exhaustBucket, pivot, 'anim_exhaust');
    animatedParts.push({ kind: 'exhaust', group, pivot, axis: [0, 0, 1], span: Math.max(1.0, exBox.max.z - exBox.min.z) });
  }

  // Only keep small non-structural cabin fixtures (steering wheel, seats, displays, belts, pedals) rigid.
  // Structural carbon monocoque/cage, full-length interior tubs (ARm4_interior), chassis mechanicals, rear diffuser, and door panels MUST deform with the soft-body lattice!
  const isRigidInteriorEntry = (e: { mat: Material | Material[]; path: string; box: Box3 }): boolean => {
    if (/(?:^|\/)(REAR_BUMPER|FRONT_BUMPER|g_Diffuser|g_Bumper_F|DOOR_L|DOOR_R|g_Body|WING_0|ARm4_door|ARm4_engine|ARm4_hood|ARm4_trunk|ARm4_bumper|ARm4_fender|ARm4_body|ARm4_roof|ARm4_interior)(?:[/_.]|$)/i.test(e.path)) return false;
    if (/(?:^|\/)(STEERING_WHEEL|STEER_HR|GEO_Seats|seat|CINTURE_|LED_|DRS_Tag|IPAS_Tag|pedal|console|ARm4_seats|ARm4_buckedseat|ARm4_steer|ARm4_signalstalk|ARm4_brakepedal|ARm4_gaspedal|ARm4_needle|ARm4_sunvisor)(?:[/_.]|$)/i.test(e.path)) return true;
    const m = Array.isArray(e.mat) ? e.mat[0] : e.mat;
    const matName = m?.name || '';
    if (/^(INT_DISPLAY|IN_Cinture|INT_Skin|INT_Velvet|INT_Carpet|INT_Cuciture|seat|leather|carpet|alcantara)/i.test(matName)) return true;
    return false;
  };

  const isActiveSpoilerEntry = (p: string): boolean => {
    // McLaren P1 active aero wing blade & hydraulic pistons (leave fixed g_Wing_Guide on Body)
    return /(?:^|\/)(WINGAXLE_piston|WINGAXLE|g_Wing|g_Wing_Turn)(?:\/|$)/i.test(p) && !/g_Wing_Guide/i.test(p);
  };

  const isFrontHeadlightEntry = (e: { mat: Material | Material[]; path: string; box: Box3 }, c: Vector3): boolean => {
    if (/(?:^|\/)(ARm4_bumper_F|ARm4_F_logo_M|ARm4_grille|ARm4_hood)(?:[/_.]|$)/i.test(e.path)) return false;
    if (/(?:^|\/)(FRONT_LIGHT|REAR_LIGHT)(?:\/|$)/i.test(e.path)) return true;
    if (c.z < profile.halfL - 0.72) return false;
    const m = Array.isArray(e.mat) ? e.mat[0] : e.mat;
    const matName = m?.name || '';
    if (/headlight|lamp|light|drl|lens|glass/i.test(e.path) || /headlight|lamp|light|drl|lens|glass/i.test(matName)) {
      if (e.box.min.y >= 0.45 * yS) return true;
    }
    if (e.box.min.y >= 0.55 * yS && e.box.max.y <= 0.76 * yS && e.box.max.z < profile.halfL - 0.08 && !/Car_?paint|logo/i.test(matName)) {
      return true;
    }
    return false;
  };

  for (let idx = 0; idx < bodyEntries.length; idx++) {
    if (consumedAnimatedIdx.has(idx)) continue;
    const e = bodyEntries[idx];
    if (isActiveSpoilerEntry(e.path)) {
      spoilerBox.union(e.box);
      rawSpoilerParts.push(makePart(e.geo, e.mat, e.path || `spoiler_${idx}`, DeformGroup.Body));
      continue;
    }
    if (isRigidInteriorEntry(e)) {
      rawRigidParts.push(makePart(e.geo, e.mat, e.path || `rigid_${idx}`, DeformGroup.Body));
      continue;
    }
    const byName = classifyPath(e.path);
    const byFactory = factoryGroupByIdx.get(idx);
    const s = new Vector3(); e.box.getSize(s);
    const c = new Vector3(); e.box.getCenter(c);
    if (/(?:^|\/)(ARm4_skirt|side_?skirt|rocker)(?:[/_.]|$)/i.test(e.path)) {
      const split = splitGeometryByRegion(e.geo, (x) => (x >= 0 ? DeformGroup.SideL : DeformGroup.SideR));
      for (const [grp, geo] of split) rawParts.push(makePart(geo, e.mat, `${e.path || 'skirt'}_${grp}`, grp));
    } else if (isFrontHeadlightEntry(e, c)) {
      rawParts.push(makePart(e.geo, e.mat, e.path || `headlight_${idx}`, DeformGroup.Body));
    } else if (byName !== null) {
      rawParts.push(makePart(e.geo, e.mat, e.path || `part_${idx}`, byName));
    } else if (byFactory === 'DOOR_LR') {
      const split = splitGeometryByRegion(e.geo, (x) => (x >= 0 ? DeformGroup.DoorL : DeformGroup.DoorR));
      for (const [grp, geo] of split) rawParts.push(makePart(geo, e.mat, `${e.path || 'door'}_${grp}`, grp));
    } else if (byFactory !== undefined) {
      rawParts.push(makePart(e.geo, e.mat, e.path || `factory_${idx}`, byFactory));
    } else if (isDodgeDemon) {
      // Dodge Challenger SRT Demon has a single seamless painted unibody mesh (Object_0 + Object_49)
      // plus mounted grilles/lights; keep it intact in DeformGroup.Body (which skins to Body + SideL/SideR nodes)
      // so impacts crumple continuously like stamped steel with zero artificial cut-line tears.
      rawParts.push(makePart(e.geo, e.mat, e.path || `dodge_body_${idx}`, DeformGroup.Body));
    } else if ((s.z > profile.length * 0.35 || s.x > profile.width * 0.65) && !/COCKPIT|WIPER|Windows|g_Wing_Guide/i.test(e.path)) {
      const split = splitGeometryByRegion(e.geo, classifyPoint);
      for (const [grp, geo] of split) rawParts.push(makePart(geo, e.mat, `${e.path || 'body'}_${grp}`, grp));
    } else {
      const grp = /COCKPIT|WIPER|Windows|g_Wing_Guide/i.test(e.path)
        ? DeformGroup.Body
        : classifyPoint(c.x, c.y, c.z);
      rawParts.push(makePart(e.geo, e.mat, e.path || `part_${idx}`, grp));
    }
  }

  const regularRawParts: CarPart[] = [];
  const stockDiffuserRawParts: CarPart[] = [];
  const mechanicalRawParts: CarPart[] = [];
  const isMechPartName = (n: string): boolean =>
    /(?:^|\/|_)(engine|enginebay|motor|header|turbo|radiator|intercooler|oilcooler|subframe|chassis|underbody|floor|diff|differential|trans|transmission|gearbox|fueltank|firewall|frame|cage|rollcage|strut|shock|spring|lowerarm|upperarm|controlarm|tierod|swaybar|driveshaft|halfshaft|axle|exhaust|muffler|tailpipe|intake|battery|brake|caliper|disc|rotor|hub|susp)/i.test(n);

  for (let i = 0; i < rawParts.length; i++) {
    const rp = rawParts[i];
    if (/(?:^|\/)(ARm4_rear_diffuser|g_Diffuser|diffuser)(?:[/_.]|$)/i.test(rp.name)) {
      stockDiffuserRawParts.push(rp);
    } else if (isMechPartName(rp.name)) {
      mechanicalRawParts.push(rp);
    } else {
      regularRawParts.push(rp);
    }
  }
  const consolidatedDiffuser = consolidatePartsByGroupAndMaterial(stockDiffuserRawParts, 1).filter(
    (p) => p.mesh.geometry.getAttribute('position')?.count > 0,
  );
  for (let i = 0; i < consolidatedDiffuser.length; i++) {
    consolidatedDiffuser[i].mesh.userData.isStockDiffuser = true;
  }
  const consolidatedMechanical = consolidatePartsByGroupAndMaterial(mechanicalRawParts, 1).filter(
    (p) => p.mesh.geometry.getAttribute('position')?.count > 0,
  );
  for (let i = 0; i < consolidatedMechanical.length; i++) {
    consolidatedMechanical[i].mesh.userData.isMechanical = true;
  }
  const parts = [
    ...consolidatePartsByGroupAndMaterial(regularRawParts, 1).filter(
      (p) => p.mesh.geometry.getAttribute('position')?.count > 0,
    ),
    ...consolidatedDiffuser,
    ...consolidatedMechanical,
  ];
  const rigidMeshes = consolidatePartsByGroupAndMaterial(rawRigidParts, 1)
    .filter((p) => p.mesh.geometry.getAttribute('position')?.count > 0)
    .map((p) => p.mesh);

  let spoilerMeshes: Mesh[] | undefined;
  let spoilerPivot: [number, number, number] | undefined;
  if (rawSpoilerParts.length > 0 && !spoilerBox.isEmpty()) {
    const sc = new Vector3();
    spoilerBox.getCenter(sc);
    spoilerPivot = [sc.x, spoilerBox.min.y + (spoilerBox.max.y - spoilerBox.min.y) * 0.35, spoilerBox.max.z - (spoilerBox.max.z - spoilerBox.min.z) * 0.35];
    spoilerMeshes = consolidatePartsByGroupAndMaterial(rawSpoilerParts, 1)
      .filter((p) => p.mesh.geometry.getAttribute('position')?.count > 0)
      .map((p) => {
        p.mesh.geometry.translate(-spoilerPivot![0], -spoilerPivot![1], -spoilerPivot![2]);
        if (!p.mesh.geometry.getAttribute('normal')) p.mesh.geometry.computeVertexNormals();
        p.mesh.geometry.computeBoundingBox();
        p.mesh.geometry.computeBoundingSphere();
        p.mesh.visible = true;
        p.mesh.frustumCulled = true;
        return p.mesh;
      });
  }

  // Bind pre-modeled 3D engine (e.g., BMW M4 F82 S55 block + headers) or procedural detailed 3D engine
  // directly into deformable `parts` (DeformGroup.Body, which skins to NODE_ENGINE + subframe/crumple nodes)
  // so the engine block, intake, turbos, and headers visibly crush, twist, and bend during crashes!
  const isMidRearEngine = /solarix|x1|mclaren|p1|ferrari|bugatti|chiron|mid.?engine/i.test(name);
  const hasPreModeledEngine = rawPreEngineEntries.length > 0 || bodyEntries.some((e) =>
    /(?:^|\/)(?:ARm4_)?(engine_i6|enginebay|header_i6|engine_block|motor)(?:[/_.]|$)/i.test(e.path),
  );
  const engineMeshes: Mesh[] = [];
  let enginePivot: [number, number, number] | undefined;
  if (rawPreEngineEntries.length > 0 && !preEngineBox.isEmpty()) {
    const ec = new Vector3();
    preEngineBox.getCenter(ec);
    enginePivot = [ec.x, ec.y, ec.z];
    for (let i = 0; i < rawPreEngineEntries.length; i++) {
      const re = rawPreEngineEntries[i];
      const ep = makePart(re.geo.clone(), re.mat, re.path || `s55_engine_${i}`, DeformGroup.Body);
      ep.mesh.userData.isMechanical = true;
      parts.push(ep);
    }
  } else if (!hasPreModeledEngine) {
    const engineAssembly = buildDetailedEngineAssembly(profile, isMidRearEngine ? 'rear' : 'front', materials);
    for (const em of engineAssembly.rigid) {
      const g = em.geometry;
      if (!g.getAttribute('normal')) g.computeVertexNormals();
      g.computeBoundingBox();
      g.computeBoundingSphere();
      em.visible = true;
      em.frustumCulled = true;
      em.userData.isMechanical = true;
      parts.push({ name: em.name || 'engine_block', group: DeformGroup.Body, mesh: em });
    }
    for (const dp of engineAssembly.deformable) {
      dp.mesh.userData.isMechanical = true;
      parts.push(dp);
    }
  }

  // Generate animated coilover suspension, wishbones, tie rods, sway bar, half-shafts & chassis subframe
  // for any GLB car that lacks modeled suspension internals (e.g., McLaren P1), so X-Ray shows full mechanics!
  const hasModeledSuspension = animatedParts.some((ap) => ap.kind === 'strut' || ap.kind === 'controlArm');
  if (!hasModeledSuspension) {
    const procSusp = buildProceduralSuspensionAndChassis(profile, isMidRearEngine, materials);
    for (const ap of procSusp.animatedParts) animatedParts.push(ap);
    for (const cm of procSusp.chassisMeshes) rigidMeshes.push(cm);
  }

  // Isolate materials per mechanical category (strut, arm, sway, drive, engine, exhaust, chassis)
  // so each system gets its own bright color-coded translucent X-Ray tint without leaking to body paint!
  const mechMatClones = new Map<string, Material>();
  const isolateMechanicalMaterial = (mesh: Mesh, category: string): void => {
    mesh.userData.isMechanical = true;
    mesh.userData.mechCategory = category;
    const cloneOne = (m: Material): Material => {
      const key = `${category}_${m.uuid}`;
      let c = mechMatClones.get(key);
      if (!c) {
        c = m.clone();
        mechMatClones.set(key, c);
      }
      return c;
    };
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(cloneOne);
    } else if (mesh.material) {
      mesh.material = cloneOne(mesh.material);
    }
  };
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i].mesh.userData.isMechanical) continue;
    const n = parts[i].name;
    const cat = /engine|motor|header|turbo|radiator|intercooler|oilcooler|intake/i.test(n)
      ? 'engine'
      : /exhaust|muffler|tailpipe/i.test(n)
        ? 'exhaust'
        : /driveshaft|halfshaft|axle|diff|trans|gearbox/i.test(n)
          ? 'drive'
          : 'chassis';
    isolateMechanicalMaterial(parts[i].mesh, cat);
  }
  for (let i = 0; i < animatedParts.length; i++) {
    const kind = animatedParts[i].kind;
    const cat =
      kind === 'strut' ? 'strut'
        : kind === 'swayBar' ? 'sway'
          : kind === 'driveshaft' || kind === 'halfShaft' ? 'drive'
            : kind === 'controlArm' || kind === 'tieRod' || kind === 'frontHub' ? 'arm'
              : kind === 'exhaust' ? 'exhaust'
                : null;
    if (cat) {
      animatedParts[i].group.traverse((o) => {
        if ((o as Mesh).isMesh) isolateMechanicalMaterial(o as Mesh, cat);
      });
    }
  }

  // Add detailed 3D cabin interior for Dodge Challenger SRT Demon (visible through its semi-transparent tinted windows!)
  if (isDodgeDemon) {
    for (const im of buildDodgeCabinInterior(profile)) {
      rigidMeshes.push(im);
    }
  }

  if (parts.length === 0 && rigidMeshes.length === 0 && engineMeshes.length === 0 && animatedParts.length === 0) {
    throw new Error(`No renderable meshes produced from GLB model "${name}"`);
  }

  // Ensure valid normals, bounding spheres, visibility, and frustumCulled = true on every mesh
  // Expand deformable part bounding spheres slightly (+2.2m) so hinged/crumpled/detached panels never cull prematurely.
  for (const p of parts) {
    const g = p.mesh.geometry;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    if (g.boundingSphere) g.boundingSphere.radius += 2.2;
    p.mesh.visible = true;
    p.mesh.frustumCulled = true;
  }
  for (const rm of rigidMeshes) {
    const g = rm.geometry;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    rm.visible = true;
    rm.frustumCulled = true;
  }

  return {
    name,
    profile,
    parts,
    rigidMeshes,
    engineMeshes,
    enginePivot,
    animatedParts: animatedParts.length > 0 ? animatedParts : undefined,
    spoilerMeshes,
    spoilerPivot,
    wheels,
    suppressProceduralWheels: true,
    materials,
    paintMaterials,
    taillightMaterials,
    reverseMaterials,
    headlightMaterials,
    drlMaterials,
    dispose() {
      for (const m of Object.values(materials) as Material[]) m.dispose();
      smokedTailLensMat.dispose();
      smokedHeadLensMat.dispose();
      darkLightHousingMat.dispose();
      unlitReflectorMat.dispose();
      dodgeGlassMat?.dispose();
      for (const m of taillightMaterials) m.dispose();
      for (const m of reverseMaterials) m.dispose();
      for (const m of headlightMaterials) m.dispose();
      for (const m of drlMaterials) m.dispose();
    },
  };
}

/** Merges parts that share the same DeformGroup and single Material into one indexed Mesh. */
function consolidatePartsByGroupAndMaterial(parts: CarPart[], threshold = 42): CarPart[] {
  if (parts.length <= threshold) return parts;
  const buckets = new Map<string, { group: DeformGroup; mat: Material; geos: BufferGeometry[]; name: string }>();
  const passthrough: CarPart[] = [];
  let matIdCounter = 1;
  const matIds = new Map<Material, number>();

  for (const p of parts) {
    if (Array.isArray(p.mesh.material)) {
      passthrough.push(p);
      continue;
    }
    const mat = p.mesh.material;
    let mid = matIds.get(mat);
    if (!mid) { mid = matIdCounter++; matIds.set(mat, mid); }
    const key = `${p.group}_${mid}`;
    let b = buckets.get(key);
    if (!b) {
      b = { group: p.group, mat, geos: [], name: `group${p.group}_${mat.name || mid}` };
      buckets.set(key, b);
    }
    b.geos.push(p.mesh.geometry);
  }

  const out: CarPart[] = [...passthrough];
  for (const b of buckets.values()) {
    if (b.geos.length === 1) {
      out.push(makePart(b.geos[0], b.mat, b.name, b.group));
      continue;
    }
    const merged = mergePreservingIndex(b.geos);
    out.push(makePart(merged, b.mat, b.name, b.group));
  }
  return out;
}

/** Concatenates indexed or non-indexed geometries while keeping shared vertex indices compact. */
function mergePreservingIndex(geos: BufferGeometry[]): BufferGeometry {
  let totalVerts = 0;
  let totalIdx = 0;
  let hasUV = false;
  for (const g of geos) {
    const vCount = g.getAttribute('position').count;
    totalVerts += vCount;
    const idx = g.getIndex();
    totalIdx += idx ? idx.count : vCount;
    if (g.getAttribute('uv')) hasUV = true;
  }
  const pos = new Float32Array(totalVerts * 3);
  const nrm = new Float32Array(totalVerts * 3);
  const uv = hasUV ? new Float32Array(totalVerts * 2) : null;
  const indices = totalVerts < 65535 ? new Uint16Array(totalIdx) : new Uint32Array(totalIdx);

  let vOffset = 0;
  let iOffset = 0;
  for (const g of geos) {
    const p = g.getAttribute('position') as BufferAttribute;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const n = g.getAttribute('normal') as BufferAttribute;
    const u = g.getAttribute('uv') as BufferAttribute | undefined;
    const pCount = p.count;
    if (!(p as unknown as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute && p.array instanceof Float32Array && p.array.length === pCount * 3) {
      pos.set(p.array, vOffset * 3);
    } else {
      for (let k = 0; k < pCount; k++) {
        const o = (vOffset + k) * 3;
        pos[o] = p.getX(k); pos[o + 1] = p.getY(k); pos[o + 2] = p.getZ(k);
      }
    }
    if (!(n as unknown as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute && n.array instanceof Float32Array && n.array.length === pCount * 3) {
      nrm.set(n.array, vOffset * 3);
    } else {
      for (let k = 0; k < pCount; k++) {
        const o = (vOffset + k) * 3;
        nrm[o] = n.getX(k); nrm[o + 1] = n.getY(k); nrm[o + 2] = n.getZ(k);
      }
    }
    if (uv && u) {
      if (!(u as unknown as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute && u.array instanceof Float32Array && u.array.length === pCount * 2) {
        uv.set(u.array, vOffset * 2);
      } else {
        for (let k = 0; k < pCount; k++) {
          const o = (vOffset + k) * 2;
          uv[o] = u.getX(k); uv[o + 1] = u.getY(k);
        }
      }
    }
    const idx = g.getIndex();
    if (idx) {
      const arr = idx.array;
      for (let k = 0; k < idx.count; k++) indices[iOffset + k] = arr[k] + vOffset;
      iOffset += idx.count;
    } else {
      for (let k = 0; k < p.count; k++) indices[iOffset + k] = vOffset + k;
      iOffset += p.count;
    }
    vOffset += p.count;
  }
  const out = new BufferGeometry();
  out.setAttribute('position', new BufferAttribute(pos, 3));
  out.setAttribute('normal', new BufferAttribute(nrm, 3));
  if (uv) out.setAttribute('uv', new BufferAttribute(uv, 2));
  out.setIndex(new BufferAttribute(indices, 1));
  return out;
}

function makePart(geo: BufferGeometry, mat: Material | Material[], name: string, group: DeformGroup): CarPart {
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  geo.computeBoundingSphere();
  if (geo.boundingSphere) geo.boundingSphere.radius += 2.2;
  geo.userData.__flexBoundsPadded = true;
  const mesh = new Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = true;
  return { name, group, mesh };
}

function splitGeometryByRegion(
  geo: BufferGeometry,
  classify: (x: number, y: number, z: number) => DeformGroup,
): [DeformGroup, BufferGeometry][] {
  const src = geo.index ? geo.toNonIndexed() : geo;
  const pos = src.getAttribute('position') as BufferAttribute;
  const nrm = src.getAttribute('normal') as BufferAttribute | undefined;
  const uv = src.getAttribute('uv') as BufferAttribute | undefined;
  const triCount = Math.floor(pos.count / 3);
  const buckets = new Map<DeformGroup, { p: number[]; n: number[]; u: number[] }>();
  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3, i1 = t * 3 + 1, i2 = t * 3 + 2;
    const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
    const cy = (pos.getY(i0) + pos.getY(i1) + pos.getY(i2)) / 3;
    const cz = (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3;
    const g = classify(cx, cy, cz);
    let b = buckets.get(g);
    if (!b) { b = { p: [], n: [], u: [] }; buckets.set(g, b); }
    for (const i of [i0, i1, i2]) {
      b.p.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      if (nrm) b.n.push(nrm.getX(i), nrm.getY(i), nrm.getZ(i));
      if (uv) b.u.push(uv.getX(i), uv.getY(i));
    }
  }
  const out: [DeformGroup, BufferGeometry][] = [];
  for (const [g, b] of buckets.entries()) {
    const sub = new BufferGeometry();
    sub.setAttribute('position', new BufferAttribute(new Float32Array(b.p), 3));
    if (b.n.length === b.p.length) sub.setAttribute('normal', new BufferAttribute(new Float32Array(b.n), 3));
    else sub.computeVertexNormals();
    if (b.u.length > 0) sub.setAttribute('uv', new BufferAttribute(new Float32Array(b.u), 2));
    out.push([g, sub]);
  }
  return out;
}

/**
 * Builds a clean, low-draw-call 3D cabin interior for the Dodge Challenger SRT Demon
 * (dashboard, instrument hood, steering wheel & column, center console & shifter,
 * two front sport bucket seats with headrests, and rear bench), strictly sized inside
 * the cabin envelope so zero geometry ever clips outside the bodywork.
 */
function buildDodgeCabinInterior(P: CarProfile): Mesh[] {
  const dashMat = new MeshStandardMaterial({ color: 0x16191f, roughness: 0.78, metalness: 0.08, envMapIntensity: 0.5 });
  const seatMat = new MeshStandardMaterial({ color: 0x20242c, roughness: 0.72, metalness: 0.06, envMapIntensity: 0.55 });
  const trimMat = new MeshStandardMaterial({ color: 0x991b24, roughness: 0.45, metalness: 0.35, envMapIntensity: 0.85 });

  const floorY = P.floorY + 0.08;
  const beltY = P.beltY(0);
  const cabinW = Math.min(1.32, P.width * 0.68);
  const dashZ = P.cowlZ - 0.14;
  const frontSeatZ = P.cowlZ - 0.86;
  const rearSeatZ = Math.max(P.deckZ + 0.24, frontSeatZ - 0.78);

  const raw: CarPart[] = [];
  const addBox = (
    w: number, h: number, d: number,
    x: number, y: number, z: number,
    mat: Material,
    rx = 0,
  ) => {
    const g = new BoxGeometry(w, h, d);
    if (rx !== 0) g.rotateX(rx);
    g.translate(x, y, z);
    raw.push(makePart(g, mat, 'dodge_int', DeformGroup.Body));
  };

  // 1. Cabin floor tub + dashboard + instrument cluster hood
  addBox(cabinW, 0.05, Math.max(1.2, dashZ - rearSeatZ + 0.35), 0, floorY, (dashZ + rearSeatZ) * 0.5, dashMat);
  addBox(cabinW, 0.28, 0.34, 0, beltY - 0.12, dashZ, dashMat);
  addBox(0.42, 0.12, 0.24, 0.34, beltY + 0.03, dashZ - 0.02, dashMat);
  addBox(0.28, 0.15, 0.04, 0, beltY - 0.08, dashZ - 0.17, trimMat);

  // 2. Center console + transmission tunnel + shifter
  addBox(0.24, 0.24, Math.max(0.8, dashZ - rearSeatZ - 0.1), 0, floorY + 0.14, (dashZ + rearSeatZ) * 0.5, dashMat);
  const shifterGeo = new CylinderGeometry(0.018, 0.022, 0.16, 8);
  shifterGeo.translate(0, floorY + 0.32, dashZ - 0.42);
  raw.push(makePart(shifterGeo, trimMat, 'dodge_shifter', DeformGroup.Body));

  // 3. Steering column + steering wheel rim (driver side +X)
  const colGeo = new CylinderGeometry(0.035, 0.042, 0.28, 10);
  colGeo.rotateX(Math.PI / 2 - 0.32);
  colGeo.translate(0.34, beltY - 0.04, dashZ - 0.22);
  raw.push(makePart(colGeo, dashMat, 'dodge_steer_col', DeformGroup.Body));

  const wheelGeo = new TorusGeometry(0.155, 0.02, 8, 20);
  wheelGeo.rotateX(0.32);
  wheelGeo.translate(0.34, beltY - 0.01, dashZ - 0.34);
  raw.push(makePart(wheelGeo, dashMat, 'dodge_steer_wheel', DeformGroup.Body));
  addBox(0.26, 0.032, 0.025, 0.34, beltY - 0.01, dashZ - 0.34, trimMat, 0.32);

  // 4. Two front sport bucket seats (driver +X, passenger -X)
  for (const sx of [0.34, -0.34]) {
    addBox(0.46, 0.11, 0.46, sx, floorY + 0.15, frontSeatZ + 0.06, seatMat);
    addBox(0.44, 0.54, 0.11, sx, floorY + 0.44, frontSeatZ - 0.16, seatMat, -0.22);
    addBox(0.06, 0.48, 0.14, sx + 0.21, floorY + 0.42, frontSeatZ - 0.12, trimMat, -0.22);
    addBox(0.06, 0.48, 0.14, sx - 0.21, floorY + 0.42, frontSeatZ - 0.12, trimMat, -0.22);
    addBox(0.22, 0.18, 0.09, sx, floorY + 0.77, frontSeatZ - 0.23, seatMat, -0.14);
  }

  // 5. Rear bench seat
  addBox(cabinW - 0.12, 0.12, 0.42, 0, floorY + 0.16, rearSeatZ + 0.08, seatMat);
  addBox(cabinW - 0.14, 0.48, 0.12, 0, floorY + 0.42, rearSeatZ - 0.12, seatMat, -0.20);

  return consolidatePartsByGroupAndMaterial(raw, 1).map((p) => {
    p.mesh.castShadow = false;
    p.mesh.receiveShadow = true;
    return p.mesh;
  });
}



