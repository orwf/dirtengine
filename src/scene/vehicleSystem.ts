import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { MATERIAL_PROPS, MATERIALS, type MaterialId } from '../sim/materials';
import {
  computeWheelSoilRollingDragN,
  solveToolSoilInteraction,
  type SoilContactResult,
  type ToolPhysicsSample,
} from '../sim/soilPhysics';
import { clamp, type SurfaceInfo, type TerrainCore, type ToolPayload } from '../sim/terrainCore';
import type { WaterCore } from '../sim/waterCore';
import type { VehicleSaveData, VehicleSerializable } from '../sim/worldSave';
import type { SoilParticleSystem } from './particles';
import type { HapticManager } from '../sim/haptics';
import type { SoundEngine } from '../sim/audio';
import {
  solveOffroadDrivetrain,
  solveWinchPullForce,
  type WheelGroundSample,
  type WinchAnchor,
} from '../sim/vehicleDrivetrain';
import type { DestructibleWorld } from '../sim/destructibles';
import type { BridgeSlabState } from '../sim/contracts';
import { CarriedCubeTray, type DynamicVoxelSystem } from './voxelCubes';

export type ToolKind = 'blade' | 'bucket' | 'bed' | 'roller';
export type ToolAction = 'idle' | 'slice' | 'dig' | 'compact' | 'displace' | 'grade' | 'pour' | 'roll';

export interface InputState {
  KeyW: boolean;
  KeyA: boolean;
  KeyS: boolean;
  KeyD: boolean;
  KeyE: boolean;
  KeyQ: boolean;
  KeyC: boolean;
  KeyZ: boolean;
  KeyB: boolean;
  ShiftLeft: boolean;
  ShiftRight: boolean;
  Space: boolean;
  justPressed: Set<string>;
}

export interface VehicleTelemetry {
  name: string;
  tool: ToolKind;
  speed: number;
  payloadVolume: number;
  payloadCapacity: number;
  payloadMassKg: number;
  payloadMaterial: MaterialId;
  carriedCubes: number;
  stability: number;
  toolLift: number;
  toolTilt: number;
  resistanceKN: number;
  normalizedLoad: number;
  isDigging: boolean;
  isRockStrike: boolean;
  groundMaterial: MaterialId;
  groundMoisture: number;
  groundCompaction: number;
  grip: number;
  displacedRate: number;
  toolAction: ToolAction;
  awd: boolean;
  diffLock: boolean;
  lowGear: boolean;
  isTracked: boolean;
  winchConnected: boolean;
  winchAnchorLabel: string | null;
  winchDistanceM: number;
  winchTensionKN: number;
  boggedFactor: number;
  slipRatio: number;
  inWater: boolean;
}

interface VehicleConfig {
  name: string;
  position: [number, number, number];
  color: number;
  accentColor: number;
  length: number;
  width: number;
  height: number;
  mass: number;
  maxForce: number;
  maxBreakoutForceN: number;
  maxSpeedMs: number;
  maxSteer: number;
  steerRate: number;
  brakeForce: number;
  parkBrakeForce: number;
  tool: ToolKind;
  toolWidth: number;
  capacity: number;
  defaultAwd: boolean;
  defaultDiffLock: boolean;
  isTracked: boolean;
}

export interface VehicleInstance {
  name: string;
  config: VehicleConfig;
  body: CANNON.Body;
  raycastVehicle: CANNON.RaycastVehicle;
  visual: THREE.Group;
  wheelVisuals: THREE.Group[];
  drumMesh?: THREE.Mesh;
  contactShadow: THREE.Mesh;
  toolPivot: THREE.Group;
  toolMesh: THREE.Group;
  hydraulicRam?: THREE.Mesh;
  carriedTray: CarriedCubeTray;
  cuttingSamplesLocal: THREE.Vector3[];
  dumpPointLocal: THREE.Vector3;
  toolLift: number;
  toolTilt: number;
  currentSteer: number;
  autoDumpCooldown: number;
  cutCredit: number;
  speed: number;
  lastVelocity: CANNON.Vec3;
  lastToolWorldPos: THREE.Vector3;
  displacedRate: number;
  toolAction: ToolAction;
  awd: boolean;
  diffLock: boolean;
  lowGear: boolean;
  winchAnchorId: string | null;
  winchAnchorLabel: string | null;
  winchRestLength: number;
  winchDistance: number;
  winchTensionKN: number;
  boggedFactor: number;
  slipRatio: number;
  inWater: boolean;
  wheelSinkage: [number, number, number, number];
  payload: ToolPayload;
  lastContact: SoilContactResult;
}

const WHEEL_SIGNS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
];

const _qThree = new THREE.Quaternion();
const _qToolWorld = new THREE.Quaternion();
const _vWorld = new THREE.Vector3();
const _vForward = new THREE.Vector3();
const _vRight = new THREE.Vector3();
const _vToolCenter = new THREE.Vector3();
const _vToolVel = new THREE.Vector3();
const _vToolFwdAxis = new THREE.Vector3();
const _vToolSideAxis = new THREE.Vector3();
const _vRel = new THREE.Vector3();
const _cForce = new CANNON.Vec3();
const _cRel = new CANNON.Vec3();

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, 'rgba(15, 12, 8, 0.55)');
  grad.addColorStop(0.65, 'rgba(15, 12, 8, 0.22)');
  grad.addColorStop(1, 'rgba(15, 12, 8, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class VehicleSystem implements VehicleSerializable {
  public readonly scene: THREE.Scene;
  public readonly terrain: TerrainCore;
  public readonly water: WaterCore;
  public readonly world: CANNON.World;
  public readonly vehicles: VehicleInstance[] = [];
  public selectedIndex = 0;
  public terrainColliderBody: CANNON.Body | null = null;
  public lastShakeTrauma = 0;

  private readonly particles: SoilParticleSystem;
  private readonly haptics: HapticManager;
  private readonly sound: SoundEngine;
  private readonly dynamicCubes: DynamicVoxelSystem;
  private readonly sharedSoilTexture: THREE.Texture;
  private readonly shadowTex: THREE.CanvasTexture;
  private readonly _samplesBuffer: ToolPhysicsSample[] = [];
  private readonly _centerSurfaceScratch: SurfaceInfo = { height: 0, material: MATERIALS.TOPSOIL, compaction: 0, moisture: 0 };
  private readonly _wheelSurfaceScratch: SurfaceInfo = { height: 0, material: MATERIALS.TOPSOIL, compaction: 0, moisture: 0 };
  private readonly _winchHookScratch = new THREE.Vector3();
  private destructibles: DestructibleWorld | null = null;
  private readonly anchorsById = new Map<string, WinchAnchor>();
  private bridgeState: BridgeSlabState | null = null;
  private bridgeColliderBody: CANNON.Body | null = null;
  private colliderDirty = false;
  private colliderTimer = 0;

  constructor(
    scene: THREE.Scene,
    terrain: TerrainCore,
    water: WaterCore,
    particles: SoilParticleSystem,
    haptics: HapticManager,
    sound: SoundEngine,
    dynamicCubes: DynamicVoxelSystem,
    sharedSoilTexture: THREE.Texture,
  ) {
    this.scene = scene;
    this.terrain = terrain;
    this.water = water;
    this.particles = particles;
    this.haptics = haptics;
    this.sound = sound;
    this.dynamicCubes = dynamicCubes;
    this.sharedSoilTexture = sharedSoilTexture;
    this.shadowTex = createContactShadowTexture();

    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.82, 0),
    });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = false;
    this.world.defaultContactMaterial.friction = 0.12;
    this.world.defaultContactMaterial.restitution = 0.02;

    this._createVehicles();
    this.rebuildTerrainCollider(true);
    this._settleVehiclesOnGround();
  }

  private _settleVehiclesOnGround(): void {
    for (let s = 0; s < 30; s += 1) {
      for (let i = 0; i < this.vehicles.length; i += 1) {
        const v = this.vehicles[i];
        for (let w = 0; w < 4; w += 1) {
          v.raycastVehicle.applyEngineForce(0, w);
          v.raycastVehicle.setBrake(v.config.parkBrakeForce, w);
        }
      }
      this.world.step(1 / 60);
    }
    for (let i = 0; i < this.vehicles.length; i += 1) {
      const v = this.vehicles[i];
      v.body.velocity.setZero();
      v.body.angularVelocity.setZero();
      this._updateVisual(v, 0.016);
    }
  }

  private _createVehicles(): void {
    const h0 = this.terrain.getSurfaceHeightBilinear(0, -1.2);
    const h1 = this.terrain.getSurfaceHeightBilinear(6.2, -0.8);
    const h2 = this.terrain.getSurfaceHeightBilinear(-6.8, 2.4);

    this.vehicles.push(
      this._createVehicle({
        name: 'Dozer',
        position: [0, h0 + 1.75, -1.2],
        color: 0xd99b1e,
        accentColor: 0x2a2c2e,
        length: 4.6,
        width: 2.9,
        height: 1.48,
        mass: 14500,
        maxForce: 38000,
        maxBreakoutForceN: 115000,
        maxSpeedMs: 4.5,
        maxSteer: 0.34,
        steerRate: 3.2,
        brakeForce: 42000,
        parkBrakeForce: 18000,
        tool: 'blade',
        toolWidth: 3.7,
        capacity: 0,
        defaultAwd: false,
        defaultDiffLock: true,
        isTracked: true,
      }),
    );

    this.vehicles.push(
      this._createVehicle({
        name: 'Loader',
        position: [6.2, h1 + 1.85, -0.8],
        color: 0xe0a524,
        accentColor: 0x32363a,
        length: 5.5,
        width: 3.15,
        height: 1.68,
        mass: 14200,
        maxForce: 32000,
        maxBreakoutForceN: 102000,
        maxSpeedMs: 6.8,
        maxSteer: 0.46,
        steerRate: 2.8,
        brakeForce: 40000,
        parkBrakeForce: 16000,
        tool: 'bucket',
        toolWidth: 4.0,
        capacity: Number.POSITIVE_INFINITY,
        defaultAwd: true,
        defaultDiffLock: false,
        isTracked: false,
      }),
    );

    this.vehicles.push(
      this._createVehicle({
        name: 'Dump Truck',
        position: [-6.8, h2 + 1.95, 2.4],
        color: 0xc25b2d,
        accentColor: 0x2c3034,
        length: 6.7,
        width: 3.25,
        height: 1.75,
        mass: 19000,
        maxForce: 38000,
        maxBreakoutForceN: 76000,
        maxSpeedMs: 9.0,
        maxSteer: 0.38,
        steerRate: 2.1,
        brakeForce: 48000,
        parkBrakeForce: 22000,
        tool: 'bed',
        toolWidth: 3.2,
        capacity: Number.POSITIVE_INFINITY,
        defaultAwd: false,
        defaultDiffLock: false,
        isTracked: false,
      }),
    );
  }

  private _createVehicle(config: VehicleConfig): VehicleInstance {
    const chassisBody = new CANNON.Body({
      mass: config.mass,
      shape: new CANNON.Box(
        new CANNON.Vec3(config.width * 0.48, config.height * 0.42, config.length * 0.48),
      ),
    });
    chassisBody.position.set(config.position[0], config.position[1], config.position[2]);
    chassisBody.angularDamping = config.tool === 'blade' ? 0.84 : 0.76;
    chassisBody.linearDamping = config.tool === 'blade' ? 0.032 : 0.025;

    const raycastVehicle = new CANNON.RaycastVehicle({
      chassisBody,
      indexRightAxis: 0,
      indexUpAxis: 1,
      indexForwardAxis: 2,
    });

    const wheelRadius = config.tool === 'bed' ? 0.92 : config.tool === 'bucket' ? 0.88 : 0.78;
    const wheelOffX = config.width * 0.47;
    const wheelOffZ = config.length * 0.37;
    const suspRest =
      config.tool === 'blade'
        ? wheelRadius * 0.92
        : config.tool === 'bed'
          ? wheelRadius * 1.04
          : wheelRadius * 0.96;
    const suspStiffness = config.tool === 'blade' ? 24 : config.tool === 'bed' ? 20 : 21;
    const dampRelax = config.tool === 'blade' ? 3.9 : config.tool === 'bed' ? 3.1 : 3.4;
    const dampComp = config.tool === 'blade' ? 5.8 : config.tool === 'bed' ? 4.6 : 5.0;

    for (let i = 0; i < WHEEL_SIGNS.length; i += 1) {
      const [sx, sz] = WHEEL_SIGNS[i];
      raycastVehicle.addWheel({
        radius: wheelRadius,
        directionLocal: new CANNON.Vec3(0, -1, 0),
        suspensionStiffness: suspStiffness,
        suspensionRestLength: suspRest,
        maxSuspensionTravel: suspRest,
        frictionSlip: config.tool === 'bed' ? 7.5 : config.tool === 'blade' ? 10.5 : 8.5,
        dampingRelaxation: dampRelax,
        dampingCompression: dampComp,
        maxSuspensionForce: config.tool === 'bed' ? 760000 : 650000,
        rollInfluence: config.tool === 'blade' ? 0.006 : 0.012,
        axleLocal: new CANNON.Vec3(1, 0, 0),
        chassisConnectionPointLocal: new CANNON.Vec3(sx * wheelOffX, -0.06, sz * wheelOffZ),
        isFrontWheel: sz < 0,
      });
    }
    raycastVehicle.addToWorld(this.world);

    // Composite 6-10 part procedural vehicle assembly with distinct industrial PBR materials
    const visual = new THREE.Group();
    const paintMat = new THREE.MeshStandardMaterial({
      color: config.color,
      roughness: 0.36,
      metalness: 0.24,
    });
    const darkSteelMat = new THREE.MeshStandardMaterial({
      color: config.accentColor,
      roughness: 0.56,
      metalness: 0.54,
    });
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xd0d6dd,
      roughness: 0.16,
      metalness: 0.92,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x1d2f38,
      roughness: 0.08,
      metalness: 0.28,
      transparent: true,
      opacity: 0.74,
    });
    const lightMat = new THREE.MeshStandardMaterial({
      color: 0xffe4a0,
      emissive: 0xffc14d,
      emissiveIntensity: 0.65,
      roughness: 0.2,
    });

    // 1. Lower structural frame / chassis rails
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(config.width * 0.84, config.height * 0.34, config.length * 0.94),
      darkSteelMat,
    );
    frame.position.set(0, -config.height * 0.22, 0);
    frame.castShadow = true;
    frame.receiveShadow = true;
    visual.add(frame);

    // 2. Engine hood / upper hull
    const hoodLength = config.tool === 'bed' ? config.length * 0.3 : config.length * 0.56;
    const hoodZ = config.tool === 'bed' ? -config.length * 0.31 : config.length * 0.08;
    const hood = new THREE.Mesh(
      new THREE.BoxGeometry(config.width * 0.78, config.height * 0.54, hoodLength),
      paintMat,
    );
    hood.position.set(0, config.height * 0.16, hoodZ);
    hood.castShadow = true;
    hood.receiveShadow = true;
    visual.add(hood);

    // 3. Radiator grille & front bumper
    const grille = new THREE.Mesh(
      new THREE.BoxGeometry(config.width * 0.62, config.height * 0.36, 0.12),
      darkSteelMat,
    );
    grille.position.set(0, config.height * 0.14, hoodZ - hoodLength * 0.5 - 0.02);
    visual.add(grille);

    // 4. Operator cab frame & tinted windows
    const cabZ =
      config.tool === 'bed'
        ? -config.length * 0.1
        : config.tool === 'blade'
          ? config.length * 0.12
          : -config.length * 0.04;
    const cabRoof = new THREE.Mesh(
      new THREE.BoxGeometry(config.width * 0.66, 0.12, config.length * 0.28),
      paintMat,
    );
    cabRoof.position.set(0, config.height * 0.98, cabZ);
    cabRoof.castShadow = true;
    visual.add(cabRoof);

    const cabGlass = new THREE.Mesh(
      new THREE.BoxGeometry(config.width * 0.58, config.height * 0.54, config.length * 0.24),
      glassMat,
    );
    cabGlass.position.set(0, config.height * 0.68, cabZ);
    visual.add(cabGlass);

    // 5. Exhaust stack & headlights
    const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.095, 0.92, 10), chromeMat);
    exhaust.position.set(config.width * 0.28, config.height * 0.72, hoodZ - hoodLength * 0.15);
    exhaust.castShadow = true;
    visual.add(exhaust);

    for (const side of [-1, 1]) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.16, 0.10), lightMat);
      lamp.position.set(side * config.width * 0.3, config.height * 0.22, -config.length * 0.47);
      visual.add(lamp);
    }

    // 6. Dozer track side pods (or wheel fenders)
    if (config.tool === 'blade') {
      for (const side of [-1, 1]) {
        const trackPod = new THREE.Mesh(
          new THREE.BoxGeometry(config.width * 0.20, config.height * 0.46, config.length * 0.88),
          darkSteelMat,
        );
        trackPod.position.set(side * (config.width * 0.48), -config.height * 0.28, 0.05);
        trackPod.castShadow = true;
        visual.add(trackPod);
      }
    }

    // 7. Composite wheels / track sprockets
    const wheelVisuals: THREE.Group[] = [];
    const tireWidth = config.width * 0.19;
    const tireGeo = new THREE.CylinderGeometry(wheelRadius, wheelRadius, tireWidth, 18);
    tireGeo.rotateZ(Math.PI / 2);
    const hubGeo = new THREE.CylinderGeometry(wheelRadius * 0.52, wheelRadius * 0.52, tireWidth * 1.07, 12);
    hubGeo.rotateZ(Math.PI / 2);
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x1e2022, roughness: 0.92, metalness: 0.05 });

    for (let i = 0; i < WHEEL_SIGNS.length; i += 1) {
      const wGroup = new THREE.Group();
      const tire = new THREE.Mesh(tireGeo, tireMat);
      tire.castShadow = true;
      const hub = new THREE.Mesh(hubGeo, paintMat);
      wGroup.add(tire, hub);
      if (config.tool === 'blade') {
        wGroup.scale.set(0.86, 0.86, 0.86);
      }
      this.scene.add(wGroup);
      wheelVisuals.push(wGroup);
    }

    // 8. Soft contact shadow disc
    const shadowGeo = new THREE.PlaneGeometry(config.width * 1.45, config.length * 1.25);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.65,
    });
    const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.scene.add(contactShadow);

    // 9. Articulated Tool Pivot & Multi-Part Tool Mesh
    const toolPivot = new THREE.Group();
    if (config.tool === 'blade') {
      toolPivot.position.set(0, -config.height * 0.22, -config.length * 0.16);
    } else if (config.tool === 'bucket') {
      toolPivot.position.set(0, config.height * 0.14, -config.length * 0.12);
    } else if (config.tool === 'roller') {
      toolPivot.position.set(0, -config.height * 0.18, -config.length * 0.12);
    } else {
      toolPivot.position.set(0, config.height * 0.20, config.length * 0.34);
    }
    visual.add(toolPivot);

    const { toolMesh, cuttingSamplesLocal, dumpPointLocal, hydraulicRam, drumMesh } = this._buildToolRig(
      config,
      toolPivot,
      paintMat,
      darkSteelMat,
      chromeMat,
    );

    const carriedTray = new CarriedCubeTray(
      config.tool,
      config.toolWidth,
      config.length,
      this.terrain.cellSize,
      this.sharedSoilTexture,
    );
    toolMesh.add(carriedTray.mesh);

    this.scene.add(visual);

    const inst: VehicleInstance = {
      name: config.name,
      config,
      body: chassisBody,
      raycastVehicle,
      visual,
      wheelVisuals,
      drumMesh,
      contactShadow,
      toolPivot,
      toolMesh,
      hydraulicRam,
      carriedTray,
      cuttingSamplesLocal,
      dumpPointLocal,
      toolLift: config.tool === 'bed' ? 0 : config.tool === 'roller' ? 0.22 : 0.32,
      toolTilt: config.tool === 'bucket' ? 0.22 : 0,
      currentSteer: 0,
      autoDumpCooldown: 0,
      cutCredit: 0,
      speed: 0,
      lastVelocity: new CANNON.Vec3(),
      lastToolWorldPos: new THREE.Vector3(config.position[0], config.position[1], config.position[2]),
      displacedRate: 0,
      toolAction: 'idle',
      awd: config.defaultAwd,
      diffLock: config.defaultDiffLock,
      lowGear: false,
      winchAnchorId: null,
      winchAnchorLabel: null,
      winchRestLength: 0,
      winchDistance: 0,
      winchTensionKN: 0,
      boggedFactor: 0,
      slipRatio: 0,
      inWater: false,
      wheelSinkage: [0, 0, 0, 0],
      payload: {
        volume: 0,
        material: MATERIALS.TOPSOIL,
        capacity: config.capacity,
        cogX: 0,
        cogZ: 0,
        stability: 1,
      },
      lastContact: {
        inContact: false,
        maxPenetration: 0,
        avgPenetration: 0,
        totalNormalForceN: 0,
        totalDragForceN: 0,
        totalResistanceN: 0,
        normalizedLoad: 0,
        hydraulicRateScale: 1,
        isRockStrike: false,
        dominantMaterial: MATERIALS.TOPSOIL,
        cutCapacityFactor: 0,
        forceVector: { x: 0, y: 0, z: 0 },
        contactPoint: { x: 0, y: 0, z: 0 },
      },
    };

    this._applyToolPose(inst);
    this._updateVisual(inst);
    return inst;
  }

  private _buildToolRig(
    config: VehicleConfig,
    toolPivot: THREE.Group,
    paintMat: THREE.Material,
    steelMat: THREE.Material,
    chromeMat: THREE.Material,
  ): {
    toolMesh: THREE.Group;
    cuttingSamplesLocal: THREE.Vector3[];
    dumpPointLocal: THREE.Vector3;
    hydraulicRam?: THREE.Mesh;
    drumMesh?: THREE.Mesh;
  } {
    const toolMesh = new THREE.Group();
    const cuttingSamplesLocal: THREE.Vector3[] = [];
    const halfW = config.toolWidth * 0.46;

    const wearSteelMat = new THREE.MeshStandardMaterial({
      color: 0x9097a0,
      roughness: 0.28,
      metalness: 0.78,
    });

    if (config.tool === 'roller') {
      // Twin-arm vibratory compactor yoke holding a wide heavy steel drum
      for (const side of [-1, 1]) {
        const yoke = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.28, config.length * 0.48), paintMat);
        yoke.position.set(side * (config.toolWidth * 0.52), 0.0, -config.length * 0.30);
        yoke.castShadow = true;
        toolPivot.add(yoke);
      }

      const drumSteelMat = new THREE.MeshStandardMaterial({
        color: 0xcbd2da,
        roughness: 0.24,
        metalness: 0.85,
      });
      const drumGeo = new THREE.CylinderGeometry(0.68, 0.68, config.toolWidth, 24);
      drumGeo.rotateZ(Math.PI / 2);
      const drumMesh = new THREE.Mesh(drumGeo, drumSteelMat);
      drumMesh.castShadow = true;
      drumMesh.receiveShadow = true;
      for (const side of [-1, 1]) {
        const cap = new THREE.Mesh(
          new THREE.CylinderGeometry(0.56, 0.56, 0.08, 18),
          paintMat,
        );
        cap.rotation.z = Math.PI / 2;
        cap.position.x = side * (config.toolWidth * 0.5 + 0.02);
        drumMesh.add(cap);
      }
      toolMesh.add(drumMesh);

      // Steel vibratory scraper bar behind the drum
      const scraper = new THREE.Mesh(new THREE.BoxGeometry(config.toolWidth + 0.12, 0.14, 0.18), steelMat);
      scraper.position.set(0, -0.34, 0.56);
      scraper.castShadow = true;
      toolMesh.add(scraper);

      const hydraulicRam = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 1.1, 8), chromeMat);
      hydraulicRam.rotation.x = Math.PI / 3;
      hydraulicRam.position.set(0, 0.36, -config.length * 0.28);
      toolPivot.add(hydraulicRam);

      toolMesh.position.set(0, -0.22, -config.length * 0.58);
      toolPivot.add(toolMesh);

      for (const f of [-0.92, -0.62, -0.31, 0, 0.31, 0.62, 0.92]) {
        cuttingSamplesLocal.push(new THREE.Vector3(f * halfW, -0.68, 0));
      }
      return {
        toolMesh,
        cuttingSamplesLocal,
        dumpPointLocal: new THREE.Vector3(0, -0.58, 0),
        hydraulicRam,
        drumMesh,
      };
    }

    if (config.tool === 'blade') {
      // C-frame push beams
      for (const side of [-1, 1]) {
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.24, config.length * 0.54), steelMat);
        arm.position.set(side * config.width * 0.44, -0.14, -config.length * 0.28);
        arm.castShadow = true;
        toolPivot.add(arm);
      }

      // Curved moldboard blade via ExtrudeGeometry facing forward (-Z)
      const shape = new THREE.Shape();
      shape.moveTo(0, 0);
      shape.quadraticCurveTo(0.38, 0.56, 0.08, 1.15);
      shape.lineTo(-0.18, 1.15);
      shape.quadraticCurveTo(0.12, 0.56, -0.16, 0);
      shape.closePath();

      const bladeGeo = new THREE.ExtrudeGeometry(shape, {
        depth: config.toolWidth,
        bevelEnabled: true,
        bevelSize: 0.025,
        bevelThickness: 0.025,
        bevelSegments: 2,
      });
      bladeGeo.rotateY(-Math.PI / 2);
      bladeGeo.translate(config.toolWidth / 2, -0.48, -0.08);

      const moldboard = new THREE.Mesh(bladeGeo, paintMat);
      moldboard.castShadow = true;
      toolMesh.add(moldboard);

      // Hardened wear-steel cutting lip
      const lip = new THREE.Mesh(new THREE.BoxGeometry(config.toolWidth + 0.18, 0.15, 0.24), wearSteelMat);
      lip.position.set(0, -0.50, -0.16);
      lip.castShadow = true;
      toolMesh.add(lip);

      // Hydraulic ram strut
      const hydraulicRam = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 1.22, 8), chromeMat);
      hydraulicRam.rotation.x = Math.PI / 3;
      hydraulicRam.position.set(0, 0.34, -config.length * 0.35);
      toolPivot.add(hydraulicRam);

      toolMesh.position.set(0, -0.12, -config.length * 0.57);
      toolPivot.add(toolMesh);

      for (const f of [-0.93, -0.62, -0.31, 0, 0.31, 0.62, 0.93]) {
        cuttingSamplesLocal.push(new THREE.Vector3(f * halfW, -0.56, -0.26));
      }
      return {
        toolMesh,
        cuttingSamplesLocal,
        dumpPointLocal: new THREE.Vector3(0, -0.26, -0.32),
        hydraulicRam,
      };
    }

    if (config.tool === 'bucket') {
      // Twin heavy-duty loader boom arms terminating cleanly behind the bucket rear wall
      for (const side of [-1, 1]) {
        const boom = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.30, config.length * 0.54), paintMat);
        boom.position.set(side * config.width * 0.4, 0.0, -config.length * 0.28);
        boom.castShadow = true;
        toolPivot.add(boom);
      }

      const hydraulicRam = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1.25, 8), chromeMat);
      hydraulicRam.rotation.x = Math.PI / 2.6;
      hydraulicRam.position.set(0, 0.30, -config.length * 0.28);
      toolPivot.add(hydraulicRam);

      // Oversized deep high-capacity loader bucket mounted cleanly ahead of the boom tips (back at z=0..+0.10, front lip at z=-1.62)
      const bShape = new THREE.Shape();
      bShape.moveTo(-1.62, -0.36);
      bShape.lineTo(0.02, -0.36);
      bShape.lineTo(0.14, 0.68);
      bShape.lineTo(-0.08, 0.72);
      bShape.lineTo(-0.14, -0.16);
      bShape.lineTo(-1.46, -0.16);
      bShape.closePath();

      const bucketGeo = new THREE.ExtrudeGeometry(bShape, {
        depth: config.toolWidth,
        bevelEnabled: true,
        bevelSize: 0.025,
        bevelThickness: 0.025,
        bevelSegments: 2,
      });
      bucketGeo.rotateY(-Math.PI / 2);
      bucketGeo.translate(config.toolWidth / 2, 0, 0);

      const shell = new THREE.Mesh(bucketGeo, steelMat);
      shell.castShadow = true;
      toolMesh.add(shell);

      // Side cheek gussets so heaped soil visibly sits inside a solid heavy bucket
      for (const side of [-1, 1]) {
        const cheek = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.92, 1.44), steelMat);
        cheek.position.set(side * (config.toolWidth * 0.49), 0.16, -0.78);
        cheek.castShadow = true;
        toolMesh.add(cheek);
      }

      // 7 Hardened steel digging teeth along the 4.0m front lip
      for (let t = -3; t <= 3; t += 1) {
        const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.34, 4), wearSteelMat);
        tooth.rotation.x = -Math.PI / 2;
        tooth.position.set(t * (config.toolWidth * 0.145), -0.31, -1.72);
        tooth.castShadow = true;
        toolMesh.add(tooth);
      }

      toolMesh.position.set(0, -0.26, -config.length * 0.56);
      toolPivot.add(toolMesh);

      for (const f of [-0.93, -0.62, -0.31, 0, 0.31, 0.62, 0.93]) {
        cuttingSamplesLocal.push(new THREE.Vector3(f * halfW, -0.36, -1.82));
      }
      return {
        toolMesh,
        cuttingSamplesLocal,
        dumpPointLocal: new THREE.Vector3(0, -0.20, -1.65),
        hydraulicRam,
      };
    }

    // Scaled-up Dump truck bed
    const bedFloor = new THREE.Mesh(
      new THREE.BoxGeometry(config.toolWidth, 0.24, config.length * 0.62),
      steelMat,
    );
    bedFloor.position.set(0, 0.18, -config.length * 0.22);
    bedFloor.castShadow = true;
    toolMesh.add(bedFloor);

    for (const side of [-1, 1]) {
      const wall = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.92, config.length * 0.62),
        paintMat,
      );
      wall.position.set(side * (config.toolWidth * 0.47), 0.66, -config.length * 0.22);
      wall.castShadow = true;
      toolMesh.add(wall);
    }

    const frontShield = new THREE.Mesh(
      new THREE.BoxGeometry(config.toolWidth, 1.12, 0.18),
      paintMat,
    );
    frontShield.position.set(0, 0.74, -config.length * 0.52);
    frontShield.castShadow = true;
    toolMesh.add(frontShield);

    toolPivot.add(toolMesh);
    return {
      toolMesh,
      cuttingSamplesLocal,
      dumpPointLocal: new THREE.Vector3(0, 0.18, 0.20),
    };
  }

  public rebuildTerrainCollider(force = false): void {
    if (!force && !this.colliderDirty) return;
    if (this.terrainColliderBody) {
      this.world.removeBody(this.terrainColliderBody);
    }
    const size = this.terrain.size;
    const stride = size > 192 ? 2 : 1;
    const gridN = Math.floor((size - 1) / stride) + 1;
    const elemSize = this.terrain.cellSize * stride;
    const matrix: number[][] = Array.from({ length: gridN }, () => new Array<number>(gridN));
    for (let ix = 0; ix < gridN; ix += 1) {
      const gx = Math.min(size - 1, ix * stride);
      for (let iy = 0; iy < gridN; iy += 1) {
        const gz = Math.max(0, size - 1 - iy * stride);
        matrix[ix][iy] = this.terrain.columns[this.terrain.index(gx, gz)].height;
      }
    }
    const shape = new CANNON.Heightfield(matrix, { elementSize: elemSize });
    const body = new CANNON.Body({ mass: 0 });
    body.addShape(shape);
    const half = this.terrain.halfSpan;
    body.position.set(-half, 0, half);
    body.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(body);
    this.terrainColliderBody = body;
    this.colliderDirty = false;
  }

  public markColliderDirty(_worldX?: number, _worldZ?: number, _radius?: number): void {
    // The current Cannon terrain collider is rebuilt as one sampled heightfield.
    this.colliderDirty = true;
  }

  public setWorldContext(params: {
    destructibles: DestructibleWorld;
    staticAnchors: ReadonlyArray<WinchAnchor>;
    bridge: BridgeSlabState;
  }): void {
    this.destructibles = params.destructibles;
    this.anchorsById.clear();
    for (const anchor of params.staticAnchors) this.anchorsById.set(anchor.id, anchor);
    this.bridgeState = params.bridge;
    this.syncBridgeCollider();
  }

  public syncBridgeCollider(): void {
    const bridge = this.bridgeState;
    if (!bridge?.deployed) {
      if (this.bridgeColliderBody) {
        this.world.removeBody(this.bridgeColliderBody);
        this.bridgeColliderBody = null;
      }
      return;
    }
    if (!this.bridgeColliderBody) {
      const body = new CANNON.Body({ mass: 0, type: CANNON.Body.STATIC });
      body.addShape(new CANNON.Box(new CANNON.Vec3(bridge.width * 0.5, 0.14, bridge.length * 0.5)));
      this.world.addBody(body);
      this.bridgeColliderBody = body;
    }
    this.bridgeColliderBody.position.set(bridge.x, bridge.y, bridge.z);
    this.bridgeColliderBody.quaternion.set(0, 0, 0, 1);
    this.bridgeColliderBody.updateAABB();
    this.bridgeColliderBody.aabbNeedsUpdate = true;
  }

  public toggleAwd(): boolean {
    const vehicle = this.getSelectedVehicle();
    if (vehicle.config.isTracked) return vehicle.awd;
    vehicle.awd = !vehicle.awd;
    return vehicle.awd;
  }

  public toggleDiffLock(): boolean {
    const vehicle = this.getSelectedVehicle();
    if (vehicle.config.isTracked) return vehicle.diffLock;
    vehicle.diffLock = !vehicle.diffLock;
    return vehicle.diffLock;
  }

  public toggleLowGear(): boolean {
    const vehicle = this.getSelectedVehicle();
    vehicle.lowGear = !vehicle.lowGear;
    return vehicle.lowGear;
  }

  public toggleWinch(): { connected: boolean; label: string } {
    const vehicle = this.getSelectedVehicle();
    if (vehicle.winchAnchorId) {
      vehicle.winchAnchorId = null;
      vehicle.winchAnchorLabel = null;
      vehicle.winchTensionKN = 0;
      vehicle.winchDistance = 0;
      return { connected: false, label: '' };
    }
    const hook = this._getWinchHookWorld(vehicle);
    let nearest: WinchAnchor | null = null;
    let nearestDistance = 18;
    for (const anchor of this.anchorsById.values()) {
      const distance = Math.hypot(anchor.x - hook.x, anchor.y - hook.y, anchor.z - hook.z);
      if (distance < nearestDistance) {
        nearest = anchor;
        nearestDistance = distance;
      }
    }
    if (!nearest) return { connected: false, label: '' };
    vehicle.winchAnchorId = nearest.id;
    vehicle.winchAnchorLabel = nearest.label;
    vehicle.winchRestLength = Math.max(1.5, nearestDistance);
    vehicle.winchDistance = nearestDistance;
    vehicle.winchTensionKN = 0;
    return { connected: true, label: nearest.label };
  }

  private _resolveAnchorPosition(anchorId: string): WinchAnchor | null {
    return this.anchorsById.get(anchorId) ?? null;
  }

  private _getWinchHookWorld(vehicle: VehicleInstance): THREE.Vector3 {
    vehicle.visual.updateMatrixWorld(true);
    return vehicle.visual.localToWorld(this._winchHookScratch.set(0, 0.12, -vehicle.config.length * 0.53));
  }

  public getSelectedWinchLine(): {
    active: boolean;
    hookPos?: { x: number; y: number; z: number };
    anchorPos?: { x: number; y: number; z: number };
  } {
    const vehicle = this.getSelectedVehicle();
    if (!vehicle.winchAnchorId) return { active: false };
    const anchor = this._resolveAnchorPosition(vehicle.winchAnchorId);
    if (!anchor) return { active: false };
    const hook = this._getWinchHookWorld(vehicle);
    return {
      active: true,
      hookPos: { x: hook.x, y: hook.y, z: hook.z },
      anchorPos: { x: anchor.x, y: anchor.y, z: anchor.z },
    };
  }

  public setSelected(index: number): void {
    this.selectedIndex = clamp(index, 0, this.vehicles.length - 1);
  }

  public getSelectedVehicle(): VehicleInstance {
    return this.vehicles[this.selectedIndex];
  }

  public resetVehicles(): void {
    const spawns: ReadonlyArray<[number, number]> = [
      [0, -1.2],
      [6.2, -0.8],
      [-6.8, 2.4],
    ];
    for (let i = 0; i < this.vehicles.length; i += 1) {
      const v = this.vehicles[i];
      const [sx, sz] = spawns[i];
      const h = this.terrain.getSurfaceHeightBilinear(sx, sz);
      v.body.position.set(sx, h + 1.85, sz);
      v.body.velocity.setZero();
      v.body.angularVelocity.setZero();
      v.body.quaternion.set(0, 0, 0, 1);
      v.carriedTray.clear();
      v.cutCredit = 0;
      v.payload.volume = 0;
      v.payload.cogX = 0;
      v.payload.cogZ = 0;
      v.payload.stability = 1;
      v.toolLift = v.config.tool === 'bed' ? 0 : 0.32;
      v.toolTilt = v.config.tool === 'bucket' ? 0.22 : 0;
      v.currentSteer = 0;
      v.toolAction = 'idle';
      this._applyToolPose(v);
      this._updateVisual(v);
      v.carriedTray.update(0.016, v.toolMesh, _vToolVel.set(0, 0, 0), this.dynamicCubes, i, this.terrain);
    }
    this.selectedIndex = 0;
    this.rebuildTerrainCollider(true);
  }

  public serialize(): VehicleSaveData {
    return {
      selectedIndex: this.selectedIndex,
      payloads: this.vehicles.map((v) => ({ ...v.payload })),
      transforms: this.vehicles.map((v) => ({
        pos: [v.body.position.x, v.body.position.y, v.body.position.z],
        quat: [v.body.quaternion.x, v.body.quaternion.y, v.body.quaternion.z, v.body.quaternion.w],
        toolLift: v.toolLift,
        toolTilt: v.toolTilt,
      })),
    };
  }

  public deserialize(data: VehicleSaveData): boolean {
    if (!data || !Array.isArray(data.payloads) || data.payloads.length !== this.vehicles.length) {
      return false;
    }
    for (let i = 0; i < this.vehicles.length; i += 1) {
      const v = this.vehicles[i];
      v.payload = { ...v.payload, ...data.payloads[i], capacity: v.config.capacity };
      v.carriedTray.clear();
      v.cutCredit = 0;
      if (v.payload.volume > 0.01 && v.carriedTray.maxSlots > 0) {
        const count = Math.min(
          v.carriedTray.maxSlots,
          Math.max(1, Math.round(v.payload.volume / this.terrain.cubeVolume)),
        );
        const perCube = v.payload.volume / count;
        for (let k = 0; k < count; k += 1) {
          v.carriedTray.addCube(v.payload.material, perCube);
        }
      }
      const tf = data.transforms?.[i];
      if (tf) {
        v.body.position.set(tf.pos[0], tf.pos[1], tf.pos[2]);
        v.body.quaternion.set(tf.quat[0], tf.quat[1], tf.quat[2], tf.quat[3]);
        v.body.velocity.setZero();
        v.body.angularVelocity.setZero();
        v.toolLift = tf.toolLift ?? v.toolLift;
        v.toolTilt = tf.toolTilt ?? v.toolTilt;
      }
      this._applyToolPose(v);
      this._updateVisual(v);
      v.carriedTray.update(0.016, v.toolMesh, _vToolVel.set(0, 0, 0), this.dynamicCubes, i, this.terrain);
    }
    this.selectedIndex = clamp(data.selectedIndex ?? 0, 0, this.vehicles.length - 1);
    return true;
  }

  private _applyToolPose(vehicle: VehicleInstance): void {
    if (vehicle.config.tool === 'blade') {
      // Lift range: 0 = deep cut (-0.42 rad), 1 = raised carry (+0.34 rad)
      vehicle.toolPivot.rotation.x = -0.44 + vehicle.toolLift * 0.78;
      vehicle.toolMesh.rotation.x = (vehicle.toolTilt - 0.5) * 0.35;
    } else if (vehicle.config.tool === 'bucket') {
      // Boom height + bucket curl (0 = curl back/up to hold, 1 = tip forward/down to pour)
      vehicle.toolPivot.rotation.x = -0.50 + vehicle.toolLift * 1.04;
      vehicle.toolMesh.rotation.x = 0.56 - vehicle.toolTilt * 1.55;
    } else {
      // Dump bed tip backward (+Z)
      vehicle.toolPivot.rotation.x = 0.78 * vehicle.toolTilt;
    }
    vehicle.visual.updateMatrixWorld(true);
  }

  private _getToolOrientation(vehicle: VehicleInstance): { forwardY: number; sideY: number } {
    vehicle.toolMesh.getWorldQuaternion(_qToolWorld);
    _vToolFwdAxis.set(0, 0, -1).applyQuaternion(_qToolWorld);
    _vToolSideAxis.set(1, 0, 0).applyQuaternion(_qToolWorld);
    return {
      forwardY: _vToolFwdAxis.y,
      sideY: _vToolSideAxis.y,
    };
  }

  private _getMaxStableVolume(vehicle: VehicleInstance, forwardY: number, sideY: number): number {
    if (vehicle.config.tool === 'blade' || vehicle.payload.capacity <= 0) return 0;
    const refCap = Number.isFinite(vehicle.payload.capacity) ? vehicle.payload.capacity : 4.5;
    const angle = MATERIAL_PROPS[vehicle.payload.material]?.angle ?? 0.58;
    const rollFactor = clamp(1 - Math.abs(sideY) * 0.65, 0.4, 1);

    if (vehicle.config.tool === 'bucket') {
      // Curled up (+forwardY) holds full reference load; flat (0) holds ~62%; tilted down (-forwardY) drains by repose angle
      const pitchHold = clamp((forwardY + angle * 0.52) / (angle * 0.52 + 0.18), 0, 1);
      return refCap * pitchHold * rollFactor;
    }

    // Dump bed: rear tips downward when forwardY rises above ~0.12
    const bedPitchHold = clamp(1 - (forwardY - 0.12) / (angle * 0.72), 0, 1);
    return refCap * bedPitchHold * rollFactor;
  }

  private _updatePayloadDynamics(vehicle: VehicleInstance, vehicleIndex: number, dt: number): void {
    const payload = vehicle.payload;
    const pouredCount = vehicle.carriedTray.update(
      dt,
      vehicle.toolMesh,
      _vToolVel,
      this.dynamicCubes,
      vehicleIndex,
      this.terrain,
    );

    payload.volume = vehicle.carriedTray.getTotalVolume();
    payload.material = vehicle.carriedTray.getDominantMaterial(payload.material);

    if (pouredCount > 0) {
      _vToolCenter.copy(vehicle.dumpPointLocal).applyMatrix4(vehicle.toolMesh.matrixWorld);
      this.particles.spawnPourStream(
        _vToolCenter.x,
        _vToolCenter.y,
        _vToolCenter.z,
        _vToolVel.x,
        _vToolVel.z,
        payload.material,
        pouredCount * this.terrain.cubeVolume,
      );
      if (vehicle.autoDumpCooldown <= 0) {
        this.sound.playDumpThud(Math.min(0.5, pouredCount * 0.14));
        vehicle.autoDumpCooldown = 0.24;
      }
    }

    if (payload.volume <= 1e-4) {
      payload.volume = 0;
      payload.cogX *= Math.exp(-dt * 5);
      payload.cogZ *= Math.exp(-dt * 5);
      payload.stability = 1;
      return;
    }

    const { forwardY, sideY } = this._getToolOrientation(vehicle);

    // Inertia slosh telemetry in bucket/bed from vehicle acceleration
    const dvx = (vehicle.body.velocity.x - vehicle.lastVelocity.x) / Math.max(dt, 0.005);
    const dvz = (vehicle.body.velocity.z - vehicle.lastVelocity.z) / Math.max(dt, 0.005);
    _qThree.copy(vehicle.visual.quaternion).invert();
    _vRel.set(dvx, 0, dvz).applyQuaternion(_qThree);

    payload.cogX = THREE.MathUtils.lerp(payload.cogX, clamp(-_vRel.x * 0.025 + sideY * 0.35, -0.6, 0.6), 0.16);
    const tiltBias =
      vehicle.config.tool === 'bucket'
        ? -forwardY * 0.65
        : vehicle.config.tool === 'bed'
          ? forwardY * 0.75
          : 0;
    payload.cogZ = THREE.MathUtils.lerp(payload.cogZ, tiltBias - _vRel.z * 0.018, 0.14);

    const maxStableVol = this._getMaxStableVolume(vehicle, forwardY, sideY);
    const excessVol = Math.max(0, payload.volume - maxStableVol);
    const cogMag = Math.hypot(payload.cogX, payload.cogZ);
    const sloshThreshold = vehicle.config.tool === 'bucket' ? 0.58 : 0.74;
    const sloshExcess = Math.max(0, cogMag - sloshThreshold);

    const stableRefCap = Number.isFinite(payload.capacity) ? payload.capacity : 4.5;
    payload.stability = clamp(
      maxStableVol > 0 ? 1 - excessVol / Math.max(0.25, stableRefCap) - sloshExcess : 0,
      0,
      1,
    );

    // Apply physical payload weight with a bounded lever arm & capped physics mass
    // so bucket loads squat front axles while dump bed loads squat rear haul axles realistically.
    const density = MATERIAL_PROPS[payload.material]?.density ?? 1500;
    const payloadMass = payload.volume * density;
    const effectivePhysicsMass = Math.min(payloadMass, vehicle.config.mass * 1.15);
    _cForce.set(0, -effectivePhysicsMass * 9.82 * 0.65, 0);
    if (vehicle.config.tool === 'bed') {
      _vRel.set(0, 0, vehicle.config.length * 0.20).applyQuaternion(vehicle.visual.quaternion);
    } else {
      _vToolCenter.copy(vehicle.dumpPointLocal).applyMatrix4(vehicle.toolMesh.matrixWorld);
      _vRel.set(
        _vToolCenter.x - vehicle.body.position.x,
        0,
        _vToolCenter.z - vehicle.body.position.z,
      );
      const armLen = _vRel.length();
      if (armLen > 1.35) _vRel.multiplyScalar(1.35 / armLen);
    }
    _cRel.set(_vRel.x, 0, _vRel.z);
    vehicle.body.applyForce(_cForce, _cRel);
  }

  private _solveSoilAndTool(
    vehicle: VehicleInstance,
    vehicleIndex: number,
    input: InputState,
    isSelected: boolean,
    dt: number,
  ): boolean {
    const contactPrev = vehicle.lastContact;
    const hydScale = contactPrev.hydraulicRateScale;
    let hydraulicMoving = false;

    if (isSelected) {
      vehicle.autoDumpCooldown = Math.max(0, vehicle.autoDumpCooldown - dt);
      if (input.KeyE) {
        vehicle.toolLift = clamp(vehicle.toolLift + dt * 0.92 * hydScale, 0, 1);
        hydraulicMoving = true;
      }
      if (input.KeyQ) {
        // Resist lowering harder if already pressing firmly into solid rock/packed soil
        const downScale = contactPrev.isRockStrike ? 0.18 : hydScale;
        vehicle.toolLift = clamp(vehicle.toolLift - dt * 0.92 * downScale, 0, 1);
        hydraulicMoving = true;
      }
      if (input.KeyC) {
        vehicle.toolTilt = clamp(vehicle.toolTilt + dt * 2.25 * hydScale, 0, 1);
        hydraulicMoving = true;
      }
      if (input.KeyZ) {
        vehicle.toolTilt = clamp(vehicle.toolTilt - dt * 2.25 * hydScale, 0, 1);
        hydraulicMoving = true;
      }
    }

    this._applyToolPose(vehicle);

    // Compute forward direction of vehicle in world XZ
    _vForward.set(0, 0, -1).applyQuaternion(vehicle.visual.quaternion);
    _vForward.y = 0;
    if (_vForward.lengthSq() > 1e-6) _vForward.normalize();

    // Sample world positions & velocity across the cutting edge
    _vToolCenter.copy(vehicle.dumpPointLocal).applyMatrix4(vehicle.toolMesh.matrixWorld);
    _vToolVel.copy(_vToolCenter).sub(vehicle.lastToolWorldPos).divideScalar(Math.max(dt, 0.005));
    vehicle.lastToolWorldPos.copy(_vToolCenter);

    const samples = this._samplesBuffer;
    const sampleCount = vehicle.cuttingSamplesLocal.length;
    samples.length = sampleCount;
    for (let i = 0; i < sampleCount; i += 1) {
      _vWorld.copy(vehicle.cuttingSamplesLocal[i]).applyMatrix4(vehicle.toolMesh.matrixWorld);
      const groundY = this.terrain.getSurfaceHeightBilinear(_vWorld.x, _vWorld.z);
      const surface = this.terrain.getSurfaceInfo(_vWorld.x, _vWorld.z);
      let s = samples[i];
      if (!s) {
        s = { worldX: 0, worldY: 0, worldZ: 0, groundY: 0, surface };
        samples[i] = s;
      }
      s.worldX = _vWorld.x;
      s.worldY = _vWorld.y;
      s.worldZ = _vWorld.z;
      s.groundY = groundY;
      s.surface = surface;
    }

    const totalMass =
      vehicle.config.mass +
      vehicle.payload.volume * (MATERIAL_PROPS[vehicle.payload.material]?.density ?? 1500);

    const { forwardY } = this._getToolOrientation(vehicle);
    let toolAction: ToolAction =
      vehicle.carriedTray.cubes.length > 0 &&
      ((vehicle.config.tool === 'bucket' && vehicle.toolTilt > 0.56) ||
        (vehicle.config.tool === 'bed' && vehicle.toolTilt > 0.34))
        ? 'pour'
        : 'idle';

    const contact = solveToolSoilInteraction({
      samples,
      toolType: vehicle.config.tool,
      toolVelocity: { x: _vToolVel.x, y: _vToolVel.y, z: _vToolVel.z },
      forwardDir: { x: _vForward.x, z: _vForward.z },
      toolForwardY: forwardY,
      payloadFillRatio:
        vehicle.payload.capacity <= 0
          ? 0
          : Number.isFinite(vehicle.payload.capacity)
            ? clamp(vehicle.payload.volume / vehicle.payload.capacity, 0, 1)
            : clamp(vehicle.payload.volume / 4.5, 0, 1.25),
      vehicleMassKg: totalMass,
      maxBreakoutForceN: vehicle.config.maxBreakoutForceN,
    });
    vehicle.lastContact = contact;

    vehicle.displacedRate *= Math.exp(-dt * 1.8);

    // Apply physical soil reaction forces with bounded lever arms so heavy digging pushes back & lifts nose realistically without flipping
    if (contact.inContact) {
      // 1) Horizontal cutting drag resistance applied near axle height (resists motion without pitching vehicle over)
      _cForce.set(contact.forceVector.x, 0, contact.forceVector.z);
      _cRel.set(0, -0.18, 0);
      vehicle.body.applyForce(_cForce, _cRel);

      // 2) Upward soil bearing force with clamped horizontal lever arm (subtle realistic pitch, never catapults)
      _vRel.set(
        clamp(contact.contactPoint.x - vehicle.body.position.x, -1.15, 1.15),
        0,
        clamp(contact.contactPoint.z - vehicle.body.position.z, -1.15, 1.15),
      );
      _cForce.set(0, contact.forceVector.y, 0);
      _cRel.set(_vRel.x, 0, _vRel.z);
      vehicle.body.applyForce(_cForce, _cRel);

      const toolSpeed = Math.hypot(_vToolVel.x, _vToolVel.z);
      const forwardPush = _vToolVel.x * _vForward.x + _vToolVel.z * _vForward.z;
      const isScoopingCurl = isSelected && input.KeyZ && vehicle.config.tool === 'bucket';
      const isBlade = vehicle.config.tool === 'blade';

      _vRight.set(1, 0, 0).applyQuaternion(vehicle.visual.quaternion);
      _vRight.y = 0;
      if (_vRight.lengthSq() > 1e-6) _vRight.normalize();

      let edgeX = 0;
      let edgeZ = 0;
      let edgeFloorY = 0;
      for (let i = 0; i < samples.length; i += 1) {
        edgeX += samples[i].worldX;
        edgeZ += samples[i].worldZ;
        edgeFloorY += samples[i].worldY;
      }
      edgeX /= samples.length;
      edgeZ /= samples.length;
      edgeFloorY /= samples.length;

      // Roller Compactor mode: vibratory steel drum strongly compacts & grades haul roads
      if (vehicle.config.tool === 'roller') {
        const isRolling = toolSpeed > 0.08 || contact.avgPenetration > 0.01;
        if (isRolling) {
          const compactRes = this.terrain.compactAndGradeSwath({
            edgeX,
            edgeZ,
            edgeFloorY: edgeFloorY + 0.05,
            halfWidth: vehicle.config.toolWidth * 0.52,
            forwardMin: -0.75,
            forwardMax: 0.75,
            forwardDir: { x: _vForward.x, z: _vForward.z },
            rightDir: { x: _vRight.x, z: _vRight.z },
            compactDelta: clamp(dt * (1.25 + toolSpeed * 0.25), 0.03, 0.22),
            gradeStrength: 0.45,
          });
          if (compactRes.compactedCells > 0 || compactRes.gradedVolume > 0) {
            this.colliderDirty = true;
            toolAction = 'roll';
            if (isSelected && toolSpeed > 0.2) {
              this.lastShakeTrauma = Math.max(this.lastShakeTrauma, 0.12);
            }
          }
        }
        vehicle.toolAction = toolAction;
        return hydraulicMoving;
      }

      // Curl-and-position modes:
      // 1) Pressing bucket belly down or rolling curled heel across ground compacts soil
      // 2) Pulling blade/bucket backward along surface back-grades ruts into a smooth pad
      const isCompactingPress =
        (vehicle.config.tool === 'bucket' &&
          forwardY >= -0.05 &&
          (_vToolVel.y < -0.08 || (forwardY > 0.22 && Math.abs(forwardPush) > 0.05))) ||
        (isBlade && _vToolVel.y < -0.10);
      const isBackGrading =
        !isCompactingPress && forwardPush < -0.08 && forwardY >= -0.32 && forwardY <= 0.30;

      if (isCompactingPress) {
        const compactRes = this.terrain.compactAndGradeSwath({
          edgeX,
          edgeZ,
          edgeFloorY: edgeFloorY + 0.08,
          halfWidth: vehicle.config.toolWidth * 0.48,
          forwardMin: isBlade ? -0.30 : -1.25,
          forwardMax: isBlade ? 0.25 : 0.15,
          forwardDir: { x: _vForward.x, z: _vForward.z },
          rightDir: { x: _vRight.x, z: _vRight.z },
          compactDelta: clamp(dt * (0.45 + Math.max(0, -_vToolVel.y) * 0.9), 0.01, 0.14),
          gradeStrength: 0,
        });
        if (compactRes.compactedCells > 0) {
          this.colliderDirty = true;
          if (toolAction === 'idle') toolAction = 'compact';
        }
      } else if (isBackGrading) {
        const gradeRes = this.terrain.compactAndGradeSwath({
          edgeX,
          edgeZ,
          edgeFloorY: edgeFloorY + 0.06,
          halfWidth: vehicle.config.toolWidth * 0.50,
          forwardMin: isBlade ? -0.35 : -0.95,
          forwardMax: 0.30,
          forwardDir: { x: _vForward.x, z: _vForward.z },
          rightDir: { x: _vRight.x, z: _vRight.z },
          compactDelta: dt * 0.22,
          gradeStrength: 0.38,
        });
        if (gradeRes.compactedCells > 0 || gradeRes.gradedVolume > 0) {
          this.colliderDirty = true;
          if (toolAction === 'idle') toolAction = 'grade';
        }
      }

      // Cube-based tilted slicing, deep digging, and displacement along blade / bucket teeth
      const isDeepDig =
        isScoopingCurl ||
        (vehicle.config.tool === 'bucket' &&
          forwardY < -0.18 &&
          (forwardPush > 0.05 || _vToolVel.y < -0.08));
      const activeDigging =
        isSelected &&
        contact.avgPenetration > 0.008 &&
        (forwardPush > 0.06 ||
          toolSpeed > 0.16 ||
          isScoopingCurl ||
          (vehicle.config.tool === 'bucket' && forwardY < -0.22 && _vToolVel.y < -0.10));

      if (activeDigging) {
        const rateBase = isBlade ? 6.2 : 9.0;
        const speedMul = clamp(Math.max(0, forwardPush) * 0.9 + (isScoopingCurl ? 1.25 : 0.42), 0.35, 2.6);
        const depthMul = clamp(contact.avgPenetration * 5.8, 0.45, 2.1);
        const maxCredit =
          vehicle.config.tool === 'bucket'
            ? this.terrain.cubeVolume * 1000
            : this.terrain.cubeVolume * 450;
        vehicle.cutCredit = Math.min(
          maxCredit,
          vehicle.cutCredit + dt * rateBase * speedMul * depthMul * contact.cutCapacityFactor,
        );

        const curlSweepOffset = isScoopingCurl ? 0.35 : 0;
        const floorSlopeFwd =
          vehicle.config.tool === 'bucket' ? clamp(forwardY * 0.72, -0.48, 0.22) : 0;
        const floorDrop = isScoopingCurl ? 0.10 : isDeepDig ? 0.07 : 0.04;
        const res = this.terrain.extractCubesInBox({
          edgeX: edgeX + _vForward.x * curlSweepOffset,
          edgeZ: edgeZ + _vForward.z * curlSweepOffset,
          edgeFloorY: edgeFloorY - floorDrop,
          floorSlopeFwd,
          loosenCompaction: isDeepDig && !isScoopingCurl,
          halfWidth: vehicle.config.toolWidth * 0.52,
          forwardMin: isBlade ? -0.35 : -0.65,
          forwardMax: isBlade ? 0.35 : 0.85,
          forwardDir: { x: _vForward.x, z: _vForward.z },
          rightDir: { x: _vRight.x, z: _vRight.z },
          maxVolumeBudget: vehicle.cutCredit,
          maxCubes: isBlade ? 200 : 260,
        });

        vehicle.cutCredit = Math.max(0, vehicle.cutCredit - res.budgetSpent);

        if (res.cubes.length > 0 || contact.isRockStrike) {
          const aheadCenterH = isBlade
            ? Math.max(
                0,
                this.terrain.getSurfaceHeightBilinear(
                  edgeX + _vForward.x * 0.72,
                  edgeZ + _vForward.z * 0.72,
                ) - edgeFloorY,
              )
            : 0;
          const bermFull = isBlade ? clamp(aheadCenterH / 0.72, 0, 1) : 0;
          let pushedVol = 0;
          let scoopedCount = 0;
          let displacedCount = 0;
          let lastMat = vehicle.payload.material;

          for (let cIdx = 0; cIdx < res.cubes.length; cIdx += 1) {
            const cube = res.cubes[cIdx];
            lastMat = cube.material;
            const relLat = (cube.worldX - edgeX) * _vRight.x + (cube.worldZ - edgeZ) * _vRight.z;

            // Loader bucket catches sliced cubes when mouth isn't pitched steeply nose-down
            if (
              vehicle.config.tool === 'bucket' &&
              forwardY >= -0.10 &&
              (!isDeepDig || isScoopingCurl || forwardPush > 0.06) &&
              vehicle.carriedTray.hasRoom()
            ) {
              const mouthY = vehicle.carriedTray.getMouthEntryY(relLat);
              const depthSlot = (cIdx % 7) * 0.08;
              const layer = Math.floor(cIdx / 7) % 4;
              const spawnZ = -1.38 + depthSlot + (Math.random() - 0.5) * 0.03;
              const spawnY =
                Math.min(0.24, mouthY) +
                layer * (this.terrain.cellSize * 0.88) +
                Math.random() * 0.015;
              const inflowSpeed =
                0.85 + Math.min(1.1, Math.max(0, forwardPush) * 0.52 + (isScoopingCurl ? 0.35 : 0));
              vehicle.carriedTray.addCube(
                cube.material,
                cube.volume,
                relLat * 0.88 + (Math.random() - 0.5) * 0.03,
                spawnY,
                spawnZ,
                -relLat * 0.03 + (Math.random() - 0.5) * 0.08,
                0.05 + Math.min(0.22, Math.max(0, forwardPush) * 0.10 + (isScoopingCurl ? 0.12 : 0)),
                inflowSpeed,
              );
              scoopedCount += 1;
            } else {
              const latSign = relLat >= 0 ? 1 : -1;
              const isOverflowBucket = vehicle.config.tool === 'bucket';
              const wingBias = isOverflowBucket
                ? latSign * (0.14 + Math.abs(relLat) * 0.18)
                : latSign * (0.24 + bermFull * 0.95 + Math.abs(relLat) * 0.24);
              const pushSpd = isOverflowBucket
                ? Math.max(0.22, Math.min(1.4, Math.max(0, forwardPush) * 0.55 + 0.16))
                : Math.max(0.28, Math.min(2.2, Math.max(0, forwardPush) * 0.96 + 0.16)) *
                  (1 - bermFull * 0.32);
              const spawnFwd = isOverflowBucket ? 0.22 : 0.48 + Math.random() * 0.26;
              const latShift = isOverflowBucket ? 0 : latSign * bermFull * 0.42;
              const spawnWorldY = isOverflowBucket
                ? cube.worldY + 0.03
                : Math.min(cube.worldY + 0.02, edgeFloorY + 0.64);
              this.dynamicCubes.spawnCube({
                x: cube.worldX + _vForward.x * spawnFwd + _vRight.x * latShift,
                y: spawnWorldY,
                z: cube.worldZ + _vForward.z * spawnFwd + _vRight.z * latShift,
                vx: _vForward.x * pushSpd + _vRight.x * wingBias,
                vy: 0.02 + Math.random() * 0.06,
                vz: _vForward.z * pushSpd + _vRight.z * wingBias,
                material: cube.material,
                volume: cube.volume,
                terrain: this.terrain,
                ignoreVehicleIdx: vehicleIndex,
              });
              pushedVol += cube.volume;
              displacedCount += 1;
            }
          }

          if (scoopedCount > 0) {
            toolAction = isScoopingCurl ? 'dig' : 'slice';
          } else if (displacedCount > 0) {
            toolAction = isDeepDig ? 'dig' : 'displace';
          }

          vehicle.payload.volume = vehicle.carriedTray.getTotalVolume();
          vehicle.payload.material = vehicle.carriedTray.getDominantMaterial(lastMat);

          if (res.cubes.length > 0) {
            this.colliderDirty = true;
            vehicle.displacedRate = Math.max(vehicle.displacedRate, pushedVol / Math.max(dt, 0.01));
          }
          if (isSelected) {
            this.particles.spawnDigBurst(
              contact.contactPoint.x,
              contact.contactPoint.y,
              contact.contactPoint.z,
              lastMat,
              clamp(contact.normalizedLoad, 0.15, 1),
              { x: _vForward.x, z: _vForward.z },
              contact.isRockStrike,
            );
            this.haptics.trigger({
              intensity: clamp(contact.normalizedLoad, 0.1, 1),
              isRockStrike: contact.isRockStrike,
              isDumping: false,
            });
            this.lastShakeTrauma = Math.max(
              this.lastShakeTrauma,
              contact.isRockStrike ? 0.42 : clamp(contact.normalizedLoad * 0.22, 0, 0.28),
            );
          }
        }
      } else if (isSelected && contact.isRockStrike && _vToolVel.y < -0.15) {
        this.particles.spawnDigBurst(
          contact.contactPoint.x,
          contact.contactPoint.y,
          contact.contactPoint.z,
          MATERIALS.ROCK,
          0.7,
          { x: _vForward.x, z: _vForward.z },
          true,
        );
        this.haptics.trigger({ intensity: 0.75, isRockStrike: true, isDumping: false });
        this.lastShakeTrauma = Math.max(this.lastShakeTrauma, 0.35);
      }
    }

    // Quick-drop key [R] ejects cubes out the lip/tailgate as real falling physics cubes
    if (isSelected && input.justPressed.has('KeyR') && vehicle.carriedTray.cubes.length > 0) {
      const mat = vehicle.payload.material;
      const ejected = vehicle.carriedTray.ejectBurst(
        180,
        vehicle.toolMesh.matrixWorld,
        _vToolVel,
        this.dynamicCubes,
        vehicleIndex,
        this.terrain,
      );
      if (ejected > 0) {
        toolAction = 'pour';
        vehicle.payload.volume = vehicle.carriedTray.getTotalVolume();
        _vToolCenter.copy(vehicle.dumpPointLocal).applyMatrix4(vehicle.toolMesh.matrixWorld);
        this.particles.spawnDumpBurst(
          _vToolCenter.x,
          _vToolCenter.y,
          _vToolCenter.z,
          mat,
          ejected * this.terrain.cubeVolume,
        );
        this.sound.playDumpThud(ejected * this.terrain.cubeVolume);
        this.haptics.trigger({ intensity: 0.35, isRockStrike: false, isDumping: true });
      }
    }

    vehicle.toolAction = toolAction;
    return hydraulicMoving;
  }

  private _updateVisual(vehicle: VehicleInstance, dt = 0.016): void {
    const { body, visual, wheelVisuals, raycastVehicle, contactShadow } = vehicle;
    visual.position.set(body.position.x, body.position.y, body.position.z);
    visual.quaternion.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);

    for (let i = 0; i < wheelVisuals.length; i += 1) {
      const wasInContact = raycastVehicle.wheelInfos[i].isInContact;
      raycastVehicle.updateWheelTransform(i);
      raycastVehicle.wheelInfos[i].isInContact = wasInContact;
      const transform = raycastVehicle.wheelInfos[i].worldTransform;
      const sinkY = vehicle.wheelSinkage[i] ?? 0;
      wheelVisuals[i].position.set(
        transform.position.x,
        transform.position.y - sinkY,
        transform.position.z,
      );
      wheelVisuals[i].quaternion.set(
        transform.quaternion.x,
        transform.quaternion.y,
        transform.quaternion.z,
        transform.quaternion.w,
      );
    }

    if (vehicle.drumMesh) {
      vehicle.drumMesh.rotation.x -= vehicle.speed * dt * 1.45;
    }

    const groundY = this.terrain.getSurfaceHeightBilinear(body.position.x, body.position.z);
    contactShadow.position.set(body.position.x, groundY + 0.025, body.position.z);
    const eulerY = Math.atan2(
      2 * (body.quaternion.y * body.quaternion.w + body.quaternion.x * body.quaternion.z),
      1 - 2 * (body.quaternion.y * body.quaternion.y + body.quaternion.z * body.quaternion.z),
    );
    contactShadow.rotation.y = eulerY;
  }

  private _checkDestructibleFracture(vehicle: VehicleInstance, isSelected: boolean): void {
    if (!this.destructibles) return;
    _vForward.set(0, 0, -1).applyQuaternion(vehicle.visual.quaternion);
    _vForward.y = 0;
    if (_vForward.lengthSq() > 1e-6) _vForward.normalize();

    const probeDist = vehicle.config.length * 0.56 + (vehicle.config.tool === 'bucket' ? 0.85 : 0.35);
    const px = vehicle.body.position.x + _vForward.x * probeDist;
    const pz = vehicle.body.position.z + _vForward.z * probeDist;
    const py = vehicle.body.position.y - 0.15;

    // Combine vehicle momentum with heavy steel implement thrust
    const toolPower = vehicle.config.tool === 'blade' ? 1.55 : vehicle.config.tool === 'bucket' ? 1.35 : 1.1;
    const speedMag = Math.max(0.35, vehicle.speed);
    const impulseNs = vehicle.body.mass * speedMag * toolPower * 0.42;

    if (vehicle.speed > 0.32) {
      const ev = this.destructibles.applyImpactSphere({
        x: px,
        y: py,
        z: pz,
        radius: vehicle.config.toolWidth * 0.46,
        impulseNs,
      });
      const allShattered = [...ev.brokenBlocks, ...ev.collapsedBlocks];
      if (allShattered.length > 0) {

        for (let bIdx = 0; bIdx < allShattered.length; bIdx += 1) {
          const blk = allShattered[bIdx];
          this.dynamicCubes.spawnCube({
            x: blk.x,
            y: blk.y,
            z: blk.z,
            vx: _vForward.x * Math.min(3.2, vehicle.speed * 0.85) + (Math.random() - 0.5) * 1.4,
            vy: 0.7 + Math.random() * 1.35,
            vz: _vForward.z * Math.min(3.2, vehicle.speed * 0.85) + (Math.random() - 0.5) * 1.4,
            material: blk.soilEquivalent,
            volume: blk.size * blk.size * blk.size,
            terrain: this.terrain,
          });
        }
        if (isSelected) {
          this.particles.spawnDigBurst(px, py, pz, MATERIALS.GRAVEL, 0.9, { x: _vForward.x, z: _vForward.z }, true);
          this.sound.playRockImpact(0.95);
          this.lastShakeTrauma = Math.max(this.lastShakeTrauma, 0.48);
        }
        // Slight momentum damping upon smashing concrete/boulders
        vehicle.body.velocity.x *= 0.78;
        vehicle.body.velocity.z *= 0.78;
        return;
      }
    }

    // Solid resistance against unbroken blocks at low crawl speed
    const contact = this.destructibles.findBlockingContact(
      px,
      py,
      pz,
      vehicle.config.toolWidth * 0.4,
      vehicle.config.height * 0.6,
    );
    if (contact.hit) {
      vehicle.body.applyForce(
        _cForce.set(contact.pushX * 140000, 0, contact.pushZ * 140000),
        _cRel.set(0, 0, 0),
      );
    }
  }

  public update(dt: number, input: InputState, simActive: boolean): void {
    this.lastShakeTrauma = Math.max(0, this.lastShakeTrauma - dt * 1.4);
    this.syncBridgeCollider();

    let selectedHydraulicMoving = false;
    let selectedThrottle = 0;

    for (let i = 0; i < this.vehicles.length; i += 1) {
      const vehicle = this.vehicles[i];
      const isSelected = simActive && i === this.selectedIndex;

      _vForward.set(0, 0, -1).applyQuaternion(vehicle.visual.quaternion);
      _vForward.y = 0;
      if (_vForward.lengthSq() > 1e-6) _vForward.normalize();

      const vel = vehicle.body.velocity;
      const horizSpeed = Math.hypot(vel.x, vel.z);
      const signedFwdSpeed = vel.x * _vForward.x + vel.z * _vForward.z;
      vehicle.speed = horizSpeed;

      const speedCap = vehicle.lowGear ? vehicle.config.maxSpeedMs * 0.46 : vehicle.config.maxSpeedMs;
      let engineForce = 0;
      let targetSteer = 0;
      let brake = 0;
      let steerInput = 0;

      if (isSelected) {
        const wantFwd = input.KeyW && !input.KeyS;
        const wantRev = input.KeyS && !input.KeyW;

        if (wantFwd) {
          if (signedFwdSpeed < -0.65) {
            brake = vehicle.config.brakeForce * 0.85;
          } else {
            const speedRatio = clamp(Math.max(0, signedFwdSpeed) / speedCap, 0, 1.15);
            const governor = clamp(1 - Math.max(0, speedRatio - 0.65) / 0.35, 0, 1);
            const breakawaySurge = 1 + clamp(1 - Math.max(0, signedFwdSpeed) / 2.2, 0, 1) * 0.18;
            engineForce = vehicle.config.maxForce * governor * breakawaySurge;
          }
          selectedThrottle = 1;
        } else if (wantRev) {
          if (signedFwdSpeed > 0.65) {
            brake = vehicle.config.brakeForce * 0.85;
          } else {
            const revCap = speedCap * 0.72;
            const speedRatio = clamp(Math.max(0, -signedFwdSpeed) / revCap, 0, 1.15);
            const governor = clamp(1 - Math.max(0, speedRatio - 0.62) / 0.38, 0, 1);
            const breakawaySurge = 1 + clamp(1 - Math.max(0, -signedFwdSpeed) / 2.0, 0, 1) * 0.16;
            engineForce = -vehicle.config.maxForce * 0.90 * governor * breakawaySurge;
          }
          selectedThrottle = 0.85;
        } else if (!input.Space) {
          const coastBrake =
            vehicle.config.tool === 'blade'
              ? 6200
              : vehicle.config.tool === 'bucket'
                ? 3600
                : vehicle.config.tool === 'roller'
                  ? 4400
                  : 2400;
          brake = horizSpeed < 0.25 ? vehicle.config.parkBrakeForce * 0.65 : coastBrake;
        }

        if (input.KeyA && !input.KeyD) steerInput = 1;
        else if (input.KeyD && !input.KeyA) steerInput = -1;

        const speedSteerScale = clamp(1 - (horizSpeed / vehicle.config.maxSpeedMs) * 0.28, 0.68, 1);
        targetSteer = steerInput * vehicle.config.maxSteer * speedSteerScale;

        if (input.Space) brake = vehicle.config.brakeForce;
      } else {
        brake = vehicle.config.parkBrakeForce;
      }

      const steerDelta = targetSteer - vehicle.currentSteer;
      const maxSteerStep = vehicle.config.steerRate * dt;
      if (Math.abs(steerDelta) <= maxSteerStep) {
        vehicle.currentSteer = targetSteer;
      } else {
        vehicle.currentSteer += Math.sign(steerDelta) * maxSteerStep;
      }

      // Tracked differential yaw torque for the Dozer
      if (isSelected && vehicle.config.isTracked && steerInput !== 0) {
        const dirSign = signedFwdSpeed < -0.4 ? -1 : 1;
        const trackTorque =
          steerInput * dirSign * 92000 * (1 - clamp(horizSpeed / vehicle.config.maxSpeedMs, 0, 0.45));
        vehicle.body.applyTorque(_cForce.set(0, trackTorque, 0));
      }

      const centerGrip = this.terrain.getGripAt(vehicle.body.position.x, vehicle.body.position.z);
      this.terrain.writeSurfaceInfo(vehicle.body.position.x, vehicle.body.position.z, this._centerSurfaceScratch);
      const centerInfo = this._centerSurfaceScratch;
      const digDragTraction = vehicle.lastContact.inContact
        ? clamp(1 - vehicle.lastContact.normalizedLoad * 0.16, 0.58, 1)
        : 1;

      const wheelSamples: WheelGroundSample[] = [];
      const wheelLoadN = (vehicle.body.mass * 9.82) / 4;
      let totalWheelRollingDrag = 0;
      let anyInWater = false;

      for (let w = 0; w < 4; w += 1) {
        const wInfo = vehicle.raycastVehicle.wheelInfos[w];
        const wPos = wInfo.worldTransform.position;
        if (wInfo.isInContact) {
          this.terrain.writeSurfaceInfo(wPos.x, wPos.z, this._wheelSurfaceScratch);
        }
        const wInfoSurf = wInfo.isInContact ? this._wheelSurfaceScratch : centerInfo;
        const wGrip = wInfo.isInContact ? this.terrain.getGripAt(wPos.x, wPos.z) : centerGrip;
        const wWater = wInfo.isInContact ? this.water.getWaterDepthAt(wPos.x, wPos.z) : 0;
        if (wWater > 0.08) anyInWater = true;

        wheelSamples.push({
          isInContact: wInfo.isInContact,
          isDriven: w >= 2 || vehicle.awd || vehicle.config.isTracked,
          grip: wGrip,
          material: wInfoSurf.material,
          moisture: wInfoSurf.moisture,
          compaction: wInfoSurf.compaction,
          waterDepth: wWater,
        });

        if (wInfo.isInContact) {
          totalWheelRollingDrag += computeWheelSoilRollingDragN({
            material: wInfoSurf.material,
            moisture: wInfoSurf.moisture,
            compaction: wInfoSurf.compaction,
            waterDepth: wWater,
            wheelLoadN,
            speedMs: horizSpeed,
            isTracked: vehicle.config.isTracked,
          });
        }
      }
      vehicle.inWater = anyInWater;

      const drivetrainOut = solveOffroadDrivetrain({
        drivetrain: {
          awd: vehicle.awd,
          diffLock: vehicle.diffLock,
          lowGear: vehicle.lowGear,
          isTracked: vehicle.config.isTracked,
        },
        wheels: wheelSamples as unknown as readonly [
          WheelGroundSample,
          WheelGroundSample,
          WheelGroundSample,
          WheelGroundSample,
        ],
        requestedEngineForceN: engineForce,
        baseMaxSpeedMs: vehicle.config.maxSpeedMs,
        digDragTraction,
        vehicleMassKg: vehicle.body.mass,
      });

      vehicle.boggedFactor = drivetrainOut.boggedFactor;
      vehicle.slipRatio = drivetrainOut.slipRatio;
      vehicle.wheelSinkage = drivetrainOut.sinkageOffsetM;

      const brakeImpulse = brake * (1 / 60);
      const effectiveSteer = vehicle.currentSteer * drivetrainOut.steerPenaltyScale;

      for (let w = 0; w < 4; w += 1) {
        const wInfo = vehicle.raycastVehicle.wheelInfos[w];
        wInfo.frictionSlip = drivetrainOut.wheelFrictions[w];
        vehicle.raycastVehicle.applyEngineForce(drivetrainOut.wheelForces[w], w);
        vehicle.raycastVehicle.setBrake(brakeImpulse, w);

        if (vehicle.config.tool === 'bucket' || vehicle.config.tool === 'roller') {
          vehicle.raycastVehicle.setSteeringValue(w < 2 ? effectiveSteer : -effectiveSteer * 0.38, w);
        } else if (w < 2) {
          vehicle.raycastVehicle.setSteeringValue(effectiveSteer, w);
        }
      }

      if (totalWheelRollingDrag > 25 && horizSpeed > 0.08) {
        _cForce.set(
          (-vel.x / horizSpeed) * totalWheelRollingDrag,
          0,
          (-vel.z / horizSpeed) * totalWheelRollingDrag,
        );
        vehicle.body.applyForce(_cForce, _cRel.set(0, -0.22, 0));
      }

      if (simActive && Math.abs(engineForce) > 100 && wheelSamples.some((w) => w.isInContact)) {
        // Direct tractive torque assist applied at CoM delivers crisp low-end torque without wheelie pitch-up
        const avgDriveFrac = clamp(1 - drivetrainOut.slipRatio * 0.65, 0.32, 1.0);
        const lowBoost = vehicle.lowGear ? 1.45 : 1.0;
        const governedThrottle = clamp(engineForce / vehicle.config.maxForce, -1.4, 1.4);
        const driveAssistN = governedThrottle * vehicle.body.mass * 0.85 * avgDriveFrac * lowBoost;
        vehicle.body.applyForce(
          _cForce.set(_vForward.x * driveAssistN, 0, _vForward.z * driveAssistN),
          _cRel.set(0, 0, 0),
        );
      }

      // Downstream river hydrodynamic current
      if (simActive && Math.abs(drivetrainOut.riverCurrentForce.x) > 10) {
        vehicle.body.applyForce(
          _cForce.set(drivetrainOut.riverCurrentForce.x, 0, drivetrainOut.riverCurrentForce.z),
          _cRel.set(0, -0.2, 0),
        );
      }

      // Active Tow Winch spring-damper recovery
      if (simActive && vehicle.winchAnchorId) {
        const anchor = this._resolveAnchorPosition(vehicle.winchAnchorId);
        if (anchor) {
          const hook = this._getWinchHookWorld(vehicle);
          const reelingIn = isSelected && input.KeyB;
          if (reelingIn) {
            vehicle.winchRestLength = Math.max(1.5, vehicle.winchRestLength - dt * 3.6);
          }
          const pull = solveWinchPullForce({
            hookPos: { x: hook.x, y: hook.y, z: hook.z },
            anchorPos: { x: anchor.x, y: anchor.y, z: anchor.z },
            vehicleVel: { x: vel.x, y: vel.y, z: vel.z },
            restLength: vehicle.winchRestLength,
            reelingIn,
            maxPullForceN: vehicle.config.mass * 12.5,
          });
          vehicle.winchDistance = pull.distance;
          vehicle.winchTensionKN = pull.tensionKN;
          if (pull.tensionKN > 0.01) {
            vehicle.body.applyForce(
              _cForce.set(pull.tensionForce.x, pull.tensionForce.y, pull.tensionForce.z),
              _cRel.set(hook.x - vehicle.body.position.x, 0, hook.z - vehicle.body.position.z),
            );
          }
        }
      } else {
        vehicle.winchTensionKN = 0;
      }

      const hyd = this._solveSoilAndTool(vehicle, i, input, isSelected, dt);
      if (isSelected) selectedHydraulicMoving = hyd;

      if (simActive) {
        this._checkDestructibleFracture(vehicle, isSelected);
      }

      this._updatePayloadDynamics(vehicle, i, dt);

      const density = MATERIAL_PROPS[vehicle.payload.material]?.density ?? 1500;
      const payloadMass = vehicle.payload.volume * density;
      const nextMass = vehicle.config.mass + Math.min(payloadMass, vehicle.config.mass * 1.15);
      if (Math.abs(nextMass - vehicle.body.mass) > 2) {
        vehicle.body.mass = nextMass;
        vehicle.body.updateMassProperties();
      }

      // Wheel/track rutting & compaction + tire kickup spray
      _vRight.set(1, 0, 0).applyQuaternion(vehicle.visual.quaternion);
      const loadFactor = clamp((vehicle.body.mass * 9.82) / 4 / 11000, 0.35, 1.45);
      const lowGearSlipEase = vehicle.lowGear ? 0.52 : 1.0;
      const slipFactor = clamp(
        (Math.abs(engineForce) / vehicle.config.maxForce) * (1 - centerGrip * 0.6) * lowGearSlipEase,
        0,
        1,
      );

      for (let w = 0; w < 4; w += 1) {
        const wInfo = vehicle.raycastVehicle.wheelInfos[w];
        if (!wInfo.isInContact) continue;
        const wPos = wInfo.worldTransform.position;
        const sink = this.terrain.applyWheelRut(wPos.x, wPos.z, loadFactor, slipFactor, dt, {
          x: _vRight.x,
          z: _vRight.z,
        });
        if (sink > 0.0005) this.markColliderDirty(wPos.x, wPos.z, 1.0);

        const wWater = this.water.getWaterDepthAt(wPos.x, wPos.z);
        if (
          isSelected &&
          (vehicle.speed > 2.0 || (slipFactor > 0.32 && vehicle.speed > 0.4)) &&
          Math.random() < 0.28
        ) {
          this.terrain.writeSurfaceInfo(wPos.x, wPos.z, this._wheelSurfaceScratch);
          this.particles.spawnWheelSpray(
            wPos.x,
            wPos.y - wInfo.radius * 0.6,
            wPos.z,
            this._wheelSurfaceScratch.material,
            this._wheelSurfaceScratch.moisture,
            wWater,
          );
        }
      }

      vehicle.lastVelocity.copy(vehicle.body.velocity);
    }

    if (simActive) {
      this.world.step(1 / 60, dt, 3);
    }

    const bound = this.terrain.halfSpan - 1.5;
    for (let i = 0; i < this.vehicles.length; i += 1) {
      const v = this.vehicles[i];
      if (Math.abs(v.body.position.x) > bound) {
        v.body.position.x = clamp(v.body.position.x, -bound, bound);
        v.body.velocity.x *= -0.25;
      }
      if (Math.abs(v.body.position.z) > bound) {
        v.body.position.z = clamp(v.body.position.z, -bound, bound);
        v.body.velocity.z *= -0.25;
      }

      _qThree.set(v.body.quaternion.x, v.body.quaternion.y, v.body.quaternion.z, v.body.quaternion.w);
      _vToolFwdAxis.set(0, 1, 0).applyQuaternion(_qThree);
      _vRel.set(v.body.angularVelocity.x, v.body.angularVelocity.y, v.body.angularVelocity.z);
      _qToolWorld.copy(_qThree).invert();
      _vRel.applyQuaternion(_qToolWorld);
      _vRel.x = clamp(_vRel.x, -1.35, 1.35);
      _vRel.z = clamp(_vRel.z, -1.35, 1.35);

      if (_vToolFwdAxis.y < 0.97) {
        _vToolSideAxis.set(-_vToolFwdAxis.z, 0, _vToolFwdAxis.x);
        const tiltSin = _vToolSideAxis.length();
        if (tiltSin > 1e-4) {
          _vToolSideAxis.multiplyScalar(1 / tiltSin);
          const angle = Math.acos(clamp(_vToolFwdAxis.y, -1, 1));
          const maxTilt = 0.64;
          if (angle > maxTilt) {
            _qToolWorld.setFromAxisAngle(_vToolSideAxis, angle - maxTilt);
            _qThree.premultiply(_qToolWorld).normalize();
            v.body.quaternion.set(_qThree.x, _qThree.y, _qThree.z, _qThree.w);
            _vRel.x *= 0.25;
            _vRel.z *= 0.25;
          } else {
            const restoreStep = Math.min(angle - 0.18, dt * 2.8 * (angle / maxTilt));
            if (restoreStep > 0) {
              _qToolWorld.setFromAxisAngle(_vToolSideAxis, restoreStep);
              _qThree.premultiply(_qToolWorld).normalize();
              v.body.quaternion.set(_qThree.x, _qThree.y, _qThree.z, _qThree.w);
            }
          }
        }
      }
      _vRel.applyQuaternion(_qThree);
      v.body.angularVelocity.set(_vRel.x, _vRel.y, _vRel.z);

      this._updateVisual(v, dt);
    }

    this.colliderTimer += dt;
    if (this.colliderDirty && this.colliderTimer >= 0.08) {
      this.rebuildTerrainCollider(false);
      this.colliderTimer = 0;
    }

    const sel = this.getSelectedVehicle();
    this.sound.update({
      active: simActive,
      speed: sel.speed,
      throttle: selectedThrottle,
      hydraulicMoving: selectedHydraulicMoving,
      digLoad: sel.lastContact.normalizedLoad,
      isDigging: sel.lastContact.inContact && (sel.speed > 0.25 || selectedHydraulicMoving),
      material: sel.lastContact.dominantMaterial,
      isRockStrike: sel.lastContact.isRockStrike && sel.speed > 0.25,
    });
  }

  public getSelectedTelemetry(): VehicleTelemetry {
    const v = this.getSelectedVehicle();
    const density = MATERIAL_PROPS[v.payload.material]?.density ?? 1500;
    const surface = this.terrain.getSurfaceInfo(v.body.position.x, v.body.position.z);
    return {
      name: v.name,
      tool: v.config.tool,
      speed: v.speed,
      payloadVolume: v.payload.volume,
      payloadCapacity: v.payload.capacity,
      payloadMassKg: Math.round(v.payload.volume * density),
      payloadMaterial: v.payload.material,
      carriedCubes: v.carriedTray.cubes.length,
      stability: v.payload.stability,
      toolLift: v.toolLift,
      toolTilt: v.toolTilt,
      resistanceKN: v.lastContact.totalResistanceN / 1000,
      normalizedLoad: v.lastContact.normalizedLoad,
      isDigging: v.lastContact.inContact,
      isRockStrike: v.lastContact.isRockStrike,
      groundMaterial: surface.material,
      groundMoisture: surface.moisture,
      groundCompaction: surface.compaction,
      grip: this.terrain.getGripAt(v.body.position.x, v.body.position.z),
      displacedRate: v.displacedRate,
      toolAction: v.toolAction,
      awd: v.awd,
      diffLock: v.diffLock,
      lowGear: v.lowGear,
      isTracked: v.config.isTracked,
      winchConnected: Boolean(v.winchAnchorId),
      winchAnchorLabel: v.winchAnchorLabel,
      winchDistanceM: v.winchDistance,
      winchTensionKN: v.winchTensionKN,
      boggedFactor: v.boggedFactor,
      slipRatio: v.slipRatio,
      inWater: v.inWater,
    };
  }

  public dispose(): void {
    this.shadowTex.dispose();
    for (let i = 0; i < this.vehicles.length; i += 1) {
      this.vehicles[i].carriedTray.dispose();
    }
  }
}
