import * as THREE from 'three';
import { MATERIAL_PROPS, MATERIALS, type MaterialId } from '../sim/materials';
import { clamp, type TerrainCore } from '../sim/terrainCore';
import type { ToolKind } from './vehicleSystem';

const MAX_DYNAMIC_CUBES = 1800;

const GRID_X = 40;
const GRID_Y = 36;
const GRID_Z = 32;
const GRID_TOTAL = GRID_X * GRID_Y * GRID_Z;

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

const MATERIAL_LINEAR_RGB: Record<number, readonly [number, number, number]> = {};
for (const [idStr, props] of Object.entries(MATERIAL_PROPS)) {
  _color.setHex(props.color);
  MATERIAL_LINEAR_RGB[Number(idStr)] = [_color.r, _color.g, _color.b];
}
const _qWorld = new THREE.Quaternion();
const _qWorldInv = new THREE.Quaternion();
const _localGrav = new THREE.Vector3();
const _worldPos = new THREE.Vector3();
const _localPos = new THREE.Vector3();
const _worldVel = new THREE.Vector3();
const _invToolMat = new THREE.Matrix4();
const _fwdVec = new THREE.Vector3();
const _rightVec = new THREE.Vector3();

interface DynamicCube {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  avx: number;
  avy: number;
  avz: number;
  material: MaterialId;
  volume: number;
  scale: number;
  age: number;
  settleTimer: number;
  ignoreVehicleIdx: number;
  ignoreTimer: number;
}

export interface VehicleCubeReceiver {
  config: {
    tool: ToolKind;
    toolWidth: number;
    length: number;
  };
  toolMesh: THREE.Group;
  toolTilt: number;
  lastToolWorldPos?: THREE.Vector3;
  visual: THREE.Group;
  carriedTray: CarriedCubeTray;
  speed: number;
}

/**
 * Live 3D tumbling and relocating terrain cubes in world space.
 * Nothing is glued or teleported: cut cubes tumble ahead of blades or drop
 * out of tilted buckets into dump beds or onto new (x, y, z) terrain coordinates.
 */
export class DynamicVoxelSystem {
  public readonly mesh: THREE.InstancedMesh;
  public readonly cellSize: number;
  public readonly cubeVolume: number;
  private readonly pool: DynamicCube[] = [];
  private readonly _vehInvToolMats: THREE.Matrix4[] = [];
  private readonly _vehBladePos: THREE.Vector3[] = [];
  private readonly _vehFwd: THREE.Vector3[] = [];
  private readonly _vehRight: THREE.Vector3[] = [];
  private readonly _preferDirScratch = { x: 0, z: 0 };
  private cursor = 0;
  private activeCount = 0;

  constructor(scene: THREE.Scene, cellSize: number, sharedTexture: THREE.Texture) {
    this.cellSize = cellSize;
    this.cubeVolume = cellSize * cellSize * cellSize;

    const geo = new THREE.BoxGeometry(cellSize * 0.92, cellSize * 0.92, cellSize * 0.92);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: sharedTexture,
      bumpMap: sharedTexture,
      bumpScale: 0.035,
      roughness: 0.88,
      metalness: 0.04,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_DYNAMIC_CUBES);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, _color.setHex(0xffffff));
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    scene.add(this.mesh);

    for (let i = 0; i < MAX_DYNAMIC_CUBES; i += 1) {
      this.pool.push({
        active: false,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        avx: 0,
        avy: 0,
        avz: 0,
        material: MATERIALS.TOPSOIL,
        volume: 0,
        scale: 1,
        age: 0,
        settleTimer: 0,
        ignoreVehicleIdx: -1,
        ignoreTimer: 0,
      });
    }
  }

  public spawnCube(params: {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    material: MaterialId;
    volume: number;
    terrain?: TerrainCore;
    ignoreVehicleIdx?: number;
  }): void {
    if (params.volume <= 1e-6) return;

    let slot: DynamicCube | null = null;
    for (let i = 0; i < MAX_DYNAMIC_CUBES; i += 1) {
      const idx = (this.cursor + i) % MAX_DYNAMIC_CUBES;
      if (!this.pool[idx].active) {
        slot = this.pool[idx];
        this.cursor = (idx + 1) % MAX_DYNAMIC_CUBES;
        break;
      }
    }

    // Pool full: settle oldest cube immediately onto terrain so zero mass is ever lost
    if (!slot) {
      let oldestIdx = 0;
      let maxAge = -1;
      for (let i = 0; i < MAX_DYNAMIC_CUBES; i += 1) {
        if (this.pool[i].age > maxAge) {
          maxAge = this.pool[i].age;
          oldestIdx = i;
        }
      }
      slot = this.pool[oldestIdx];
      if (params.terrain && slot.active) {
        params.terrain.placeCubeAt(slot.x, slot.z, slot.volume, slot.material);
      }
    } else {
      this.activeCount += 1;
    }

    slot.active = true;
    slot.x = params.x;
    slot.y = params.y;
    slot.z = params.z;
    slot.vx = params.vx;
    slot.vy = params.vy;
    slot.vz = params.vz;
    slot.rx = (Math.random() - 0.5) * 0.45;
    slot.ry = (Math.random() - 0.5) * 0.45;
    slot.rz = (Math.random() - 0.5) * 0.45;
    slot.avx = (Math.random() - 0.5) * 1.8;
    slot.avy = (Math.random() - 0.5) * 1.2;
    slot.avz = (Math.random() - 0.5) * 1.8;
    slot.material = params.material;
    slot.volume = params.volume;
    slot.scale = clamp(Math.cbrt(params.volume / this.cubeVolume), 0.65, 1.08);
    slot.age = 0;
    slot.settleTimer = 0;
    slot.ignoreVehicleIdx = params.ignoreVehicleIdx ?? -1;
    slot.ignoreTimer = 0.55;
  }

  public update(dt: number, terrain: TerrainCore, vehicles: ReadonlyArray<VehicleCubeReceiver>): boolean {
    if (this.activeCount === 0) {
      if (this.mesh.count !== 0) {
        this.mesh.count = 0;
      }
      return false;
    }

    let terrainChanged = false;
    let renderCount = 0;
    let liveCount = 0;
    const bound = terrain.halfSpan - this.cellSize * 0.25;
    const cs = this.cellSize;
    const colArr = this.mesh.instanceColor!.array as Float32Array;
    const defaultRgb = MATERIAL_LINEAR_RGB[MATERIALS.TOPSOIL];

    for (let i = 0; i < MAX_DYNAMIC_CUBES; i += 1) {
      const c = this.pool[i];
      if (!c.active) continue;

      c.age += dt;
      if (c.ignoreTimer > 0) c.ignoreTimer = Math.max(0, c.ignoreTimer - dt);

      c.vy -= 9.82 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.z += c.vz * dt;
      c.rx += c.avx * dt;
      c.ry += c.avy * dt;
      c.rz += c.avz * dt;

      if (Math.abs(c.x) > bound) {
        c.x = clamp(c.x, -bound, bound);
        c.vx *= -0.3;
      }
      if (Math.abs(c.z) > bound) {
        c.z = clamp(c.z, -bound, bound);
        c.vz *= -0.3;
      }

      // Check capture inside a Dump Truck bed or a forward-moving Loader bucket
      let capturedByVehicle = false;
      if (c.vy <= 1.4) {
        for (let vIdx = 0; vIdx < vehicles.length; vIdx += 1) {
          if (vIdx === c.ignoreVehicleIdx && c.ignoreTimer > 0) continue;
          const v = vehicles[vIdx];
          if (v.config.tool === 'blade' || !v.carriedTray.hasRoom()) continue;

          if (v.config.tool === 'bed') {
            if (v.toolTilt > 0.28) continue;
            v.toolMesh.updateMatrixWorld();
            _invToolMat.copy(v.toolMesh.matrixWorld).invert();
            _localPos.set(c.x, c.y, c.z).applyMatrix4(_invToolMat);

            const halfW = v.config.toolWidth * 0.44;
            const minZ = -v.config.length * 0.50;
            const maxZ = v.config.length * 0.14;
            if (
              Math.abs(_localPos.x) <= halfW &&
              _localPos.y >= 0.12 &&
              _localPos.y <= 1.48 &&
              _localPos.z >= minZ &&
              _localPos.z <= maxZ
            ) {
              v.carriedTray.addCube(c.material, c.volume, _localPos.x, _localPos.y, _localPos.z);
              c.active = false;
              capturedByVehicle = true;
              terrainChanged = true;
              break;
            }
          } else if (v.config.tool === 'bucket' && v.toolTilt < 0.48 && v.speed > 0.15) {
            v.toolMesh.updateMatrixWorld();
            _invToolMat.copy(v.toolMesh.matrixWorld).invert();
            _localPos.set(c.x, c.y, c.z).applyMatrix4(_invToolMat);

            const halfW = v.config.toolWidth * 0.46;
            if (
              Math.abs(_localPos.x) <= halfW &&
              _localPos.y >= -0.24 &&
              _localPos.y <= 0.65 &&
              _localPos.z >= -1.70 &&
              _localPos.z <= -0.18
            ) {
              v.carriedTray.addCube(
                c.material,
                c.volume,
                _localPos.x,
                Math.max(-0.10, _localPos.y),
                Math.max(-1.42, _localPos.z),
                0,
                0.08,
                0.75,
              );
              c.active = false;
              capturedByVehicle = true;
              terrainChanged = true;
              break;
            }
          }
        }
      }
      if (capturedByVehicle) continue;

      // Live Dozer blade & Loader bucket exterior contact: push/displace loose cubes around steel walls
      let compactedIntoGround = false;
      for (let vIdx = 0; vIdx < vehicles.length; vIdx += 1) {
        const v = vehicles[vIdx];
        if (v.config.tool === 'bed') continue;

        if (v.config.tool === 'blade') {
          if (v.speed < 0.12) continue;
          v.toolMesh.updateMatrixWorld();
          _worldPos.set(0, -0.15, -0.22).applyMatrix4(v.toolMesh.matrixWorld);
          _fwdVec.set(0, 0, -1).applyQuaternion(v.visual.quaternion);
          _fwdVec.y = 0;
          if (_fwdVec.lengthSq() > 1e-6) _fwdVec.normalize();
          _rightVec.set(1, 0, 0).applyQuaternion(v.visual.quaternion);
          _rightVec.y = 0;
          if (_rightVec.lengthSq() > 1e-6) _rightVec.normalize();

          const dx = c.x - _worldPos.x;
          const dz = c.z - _worldPos.z;
          const fwd = dx * _fwdVec.x + dz * _fwdVec.z;
          const lat = dx * _rightVec.x + dz * _rightVec.z;
          const halfW = v.config.toolWidth * 0.54;

          if (Math.abs(lat) <= halfW && fwd >= -0.28 && fwd <= 0.68 && c.y <= _worldPos.y + 0.88) {
            const riseAboveLip = Math.max(0, c.y - (_worldPos.y + 0.22));
            const pushSpd = Math.max(0.28, Math.min(2.4, v.speed * 0.96 + 0.14)) * (1 - Math.min(0.42, riseAboveLip * 0.55));
            const edgeRatio = Math.abs(lat) / halfW;
            const spillBias = Math.min(0.85, riseAboveLip * 1.12);
            const wingOut =
              (lat >= 0 ? 1 : -1) * (0.14 + edgeRatio * 0.34 + spillBias);
            c.vx = _fwdVec.x * pushSpd + _rightVec.x * wingOut;
            c.vz = _fwdVec.z * pushSpd + _rightVec.z * wingOut;
            c.vy = riseAboveLip > 0.16 ? Math.min(c.vy, -0.05) : Math.max(Math.min(c.vy, 0.09), 0.01);
            c.avx = _rightVec.x * pushSpd * 1.2;
            c.avz = _rightVec.z * pushSpd * 1.2;
            c.settleTimer = 0;
          }
        } else if (v.config.tool === 'bucket') {
          if (vIdx === c.ignoreVehicleIdx && c.ignoreTimer > 0) continue;
          v.toolMesh.updateMatrixWorld();
          _invToolMat.copy(v.toolMesh.matrixWorld).invert();
          _localPos.set(c.x, c.y, c.z).applyMatrix4(_invToolMat);

          const halfW = v.config.toolWidth * 0.52;
          // If cube is underneath a descending bucket belly, crush/compact it directly into terrain
          if (
            Math.abs(_localPos.x) <= halfW &&
            _localPos.z >= -1.65 &&
            _localPos.z <= 0.15 &&
            _localPos.y >= -0.52 &&
            _localPos.y <= -0.14 &&
            v.toolTilt < 0.65
          ) {
            terrain.placeCubeAt(c.x, c.z, c.volume, c.material);
            const col = terrain.getColumnAt(c.x, c.z);
            if (col && col.material !== MATERIALS.ROCK) {
              col.compaction = clamp(col.compaction + 0.08, 0, 0.94);
              col.height = terrain.heightFromColumn(col);
            }
            c.active = false;
            compactedIntoGround = true;
            terrainChanged = true;
            break;
          }

          // Exterior bucket shell / cheeks push loose dirt aside when bulldozing or tilted down
          if (
            v.speed > 0.12 &&
            Math.abs(_localPos.x) <= halfW + 0.18 &&
            _localPos.z >= -1.85 &&
            _localPos.z <= 0.18 &&
            _localPos.y >= -0.36 &&
            _localPos.y <= 0.72 &&
            (v.toolTilt >= 0.45 || Math.abs(_localPos.x) > v.config.toolWidth * 0.45 || _localPos.z < -1.55)
          ) {
            _fwdVec.set(0, 0, -1).applyQuaternion(v.visual.quaternion);
            _fwdVec.y = 0;
            if (_fwdVec.lengthSq() > 1e-6) _fwdVec.normalize();
            _rightVec.set(1, 0, 0).applyQuaternion(v.visual.quaternion);
            _rightVec.y = 0;
            if (_rightVec.lengthSq() > 1e-6) _rightVec.normalize();

            const pushSpd = Math.max(0.24, Math.min(2.1, v.speed * 0.92 + 0.12));
            const latSign = _localPos.x >= 0 ? 1 : -1;
            const edgePush = latSign * (0.22 + (Math.abs(_localPos.x) / halfW) * 0.45);
            c.vx = _fwdVec.x * pushSpd + _rightVec.x * edgePush;
            c.vz = _fwdVec.z * pushSpd + _rightVec.z * edgePush;
            c.vy = Math.max(Math.min(c.vy, 0.08), 0.01);
            c.settleTimer = 0;
          }
        }
      }
      if (compactedIntoGround) continue;

      // Terrain floor collision & repose sliding
      const groundY = terrain.getSurfaceHeight(c.x, c.z);
      const halfCube = cs * 0.46 * c.scale;

      if (c.y - halfCube <= groundY) {
        c.y = groundY + halfCube;
        if (c.vy < 0) c.vy = -c.vy * 0.08;

        // Roll downhill if resting on a steep voxel cliff
        const colCenter = terrain.worldToGrid(c.x, c.z);
        let steepDx = 0;
        let steepDz = 0;
        let maxDrop = 0;
        const dirs = [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const;
        for (let d = 0; d < 4; d += 1) {
          const nx = colCenter.x + dirs[d][0];
          const nz = colCenter.z + dirs[d][1];
          if (nx < 0 || nz < 0 || nx >= terrain.size || nz >= terrain.size) continue;
          const nh = terrain.columns[terrain.index(nx, nz)].height;
          const drop = groundY - nh;
          if (drop > maxDrop) {
            maxDrop = drop;
            steepDx = dirs[d][0];
            steepDz = dirs[d][1];
          }
        }

        const repose = MATERIAL_PROPS[c.material]?.angle ?? 0.58;
        const rollScatter = Math.max(0.55, 1.3 - repose * 0.55);
        if (maxDrop > cs * repose * 1.05 && c.age < 2.2) {
          c.vx += steepDx * 2.6 * rollScatter * dt;
          c.vz += steepDz * 2.6 * rollScatter * dt;
          c.settleTimer = Math.max(0, c.settleTimer - dt * 0.5);
        } else {
          const dampRate = c.material === MATERIALS.CLAY ? 10.5 : c.material === MATERIALS.SAND ? 6.8 : 8.5;
          const damp = Math.exp(-dt * dampRate);
          c.vx *= damp;
          c.vz *= damp;
          c.avx *= damp;
          c.avy *= damp;
          c.avz *= damp;
        }

        const horizSpd = Math.hypot(c.vx, c.vz);
        if (horizSpd < 0.42 && Math.abs(c.vy) < 0.35) {
          c.settleTimer += dt;
        } else {
          c.settleTimer = 0;
        }

        if (c.settleTimer >= 0.12 || c.age >= 2.8) {
          terrain.placeCubeAt(c.x, c.z, c.volume, c.material);
          c.active = false;
          terrainChanged = true;
          continue;
        }
      }

      if (c.age >= 4.2) {
        terrain.placeCubeAt(c.x, c.z, c.volume, c.material);
        c.active = false;
        terrainChanged = true;
        continue;
      }

      liveCount += 1;
      _dummy.position.set(c.x, c.y, c.z);
      _dummy.rotation.set(c.rx, c.ry, c.rz);
      _dummy.scale.setScalar(c.scale);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(renderCount, _dummy.matrix);
      const rgb = MATERIAL_LINEAR_RGB[c.material] ?? defaultRgb;
      const cOff = renderCount * 3;
      colArr[cOff] = rgb[0];
      colArr[cOff + 1] = rgb[1];
      colArr[cOff + 2] = rgb[2];
      renderCount += 1;
    }

    this.activeCount = liveCount;
    this.mesh.count = renderCount;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    return terrainChanged;
  }

  public getTotalVolume(): number {
    if (this.activeCount === 0) return 0;
    let total = 0;
    for (let i = 0; i < MAX_DYNAMIC_CUBES; i += 1) {
      if (this.pool[i].active) total += this.pool[i].volume;
    }
    return total;
  }

  public getTotalMassKg(): number {
    let total = 0;
    for (let i = 0; i < MAX_DYNAMIC_CUBES; i += 1) {
      const cube = this.pool[i];
      if (cube.active) total += cube.volume * (MATERIAL_PROPS[cube.material]?.density ?? 0);
    }
    return total;
  }

  public clear(): void {
    for (let i = 0; i < MAX_DYNAMIC_CUBES; i += 1) {
      this.pool[i].active = false;
    }
    this.activeCount = 0;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

export interface CarriedCube {
  lx: number;
  ly: number;
  lz: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  material: MaterialId;
  volume: number;
  scale: number;
}

/**
 * Physical cubes resting, stacking, and sliding under true gravity inside
 * the Loader bucket or Dump Truck bed. Never glued—tilting slides cubes
 * over the open lip or tailgate into DynamicVoxelSystem!
 */
export class CarriedCubeTray {
  public readonly toolKind: ToolKind;
  public readonly toolWidth: number;
  public readonly vehicleLength: number;
  public readonly maxSlots: number;
  public readonly cubeSize: number;
  public readonly cubeVolume: number;
  public readonly cubes: CarriedCube[] = [];
  public mesh: THREE.InstancedMesh;

  private readonly minX: number;
  private readonly maxX: number;
  private readonly floorY: number;
  private readonly minZ: number;
  private readonly maxZ: number;
  private readonly sideWallTopY: number;
  private readonly backWallTopY: number;
  private readonly cubeGeometry: THREE.BoxGeometry;
  private readonly cubeMaterial: THREE.MeshStandardMaterial;
  private readonly gridHead: Int32Array;
  private readonly mouthProfileY = new Float32Array(8);
  private gpuCapacity: number;
  private gridNext: Int32Array;
  private prevX: Float32Array;
  private prevY: Float32Array;
  private prevZ: Float32Array;
  private supported: Uint8Array;
  private overhanging: Uint8Array;
  private frontSlopeTopY = 0;
  private lastGravX = Number.NaN;
  private lastGravY = Number.NaN;
  private lastGravZ = Number.NaN;
  private dirtyVisual = true;
  private lastUpdateCount = -1;
  private settledFrames = 0;
  private maxMotionSq = Number.POSITIVE_INFINITY;
  private readonly usedMask = new Uint8Array(GRID_TOTAL);
  private readonly usedBuckets = new Int32Array(GRID_TOTAL);
  private usedBucketCount = 0;

  constructor(
    toolKind: ToolKind,
    toolWidth: number,
    vehicleLength: number,
    cellSize: number,
    sharedTexture: THREE.Texture,
  ) {
    this.toolKind = toolKind;
    this.toolWidth = toolWidth;
    this.vehicleLength = vehicleLength;
    const canCarry = toolKind === 'bed' || toolKind === 'bucket';
    this.maxSlots = canCarry ? Number.POSITIVE_INFINITY : 0;
    this.gpuCapacity = canCarry ? 3600 : 1;

    // 12cm micro-cube scale (~33 cubes span the enlarged 4.0m loader bucket)
    this.cubeSize = toolKind === 'bed' ? cellSize * 0.94 : cellSize * 0.90;
    this.cubeVolume = cellSize * cellSize * cellSize;
    this.gridHead = new Int32Array(GRID_TOTAL);
    this.gridHead.fill(-1);
    this.gridNext = new Int32Array(this.gpuCapacity);
    this.prevX = new Float32Array(this.gpuCapacity);
    this.prevY = new Float32Array(this.gpuCapacity);
    this.prevZ = new Float32Array(this.gpuCapacity);
    this.supported = new Uint8Array(this.gpuCapacity);
    this.overhanging = new Uint8Array(this.gpuCapacity);

    if (toolKind === 'bucket') {
      // Matches visual bucket mesh cavity (floor=-0.16, cheeks up to y=0.62, backplate up to y=0.72)
      this.minX = -toolWidth * 0.455;
      this.maxX = toolWidth * 0.455;
      this.floorY = -0.16 + this.cubeSize * 0.5;
      this.minZ = -1.44;
      this.maxZ = -0.14;
      this.sideWallTopY = 0.60;
      this.backWallTopY = 0.70;
    } else {
      // Matches visual dump bed cavity (floor=0.30, side walls y=1.12, front shield y=1.30)
      this.minX = -toolWidth * 0.41;
      this.maxX = toolWidth * 0.41;
      this.floorY = 0.30 + this.cubeSize * 0.5;
      this.minZ = -vehicleLength * 0.46;
      this.maxZ = vehicleLength * 0.08;
      this.sideWallTopY = 1.12;
      this.backWallTopY = 1.28;
    }
    this.frontSlopeTopY = this.floorY;
    this.mouthProfileY.fill(this.floorY);

    this.cubeGeometry = new THREE.BoxGeometry(this.cubeSize, this.cubeSize, this.cubeSize);
    this.cubeMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: sharedTexture,
      bumpMap: sharedTexture,
      bumpScale: 0.03,
      roughness: 0.88,
      metalness: 0.04,
    });

    this.mesh = this._createInstancedMesh(this.gpuCapacity);
    this.mesh.visible = canCarry;
  }

  private _clearUsedBuckets(): void {
    for (let i = 0; i < this.usedBucketCount; i += 1) {
      const bucket = this.usedBuckets[i];
      this.gridHead[bucket] = -1;
      this.usedMask[bucket] = 0;
    }
    this.usedBucketCount = 0;
  }

  private _createInstancedMesh(capacity: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.cubeGeometry, this.cubeMaterial, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, _color.setHex(0xffffff));
    if (mesh.instanceColor) {
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.count = 0;
    return mesh;
  }

  private _ensureCapacity(needed: number): void {
    if (needed <= this.gpuCapacity) return;
    let nextCap = this.gpuCapacity;
    while (nextCap < needed) nextCap *= 2;
    this.gpuCapacity = nextCap;
    this.gridNext = new Int32Array(nextCap);
    this.prevX = new Float32Array(nextCap);
    this.prevY = new Float32Array(nextCap);
    this.prevZ = new Float32Array(nextCap);
    this.supported = new Uint8Array(nextCap);
    this.overhanging = new Uint8Array(nextCap);

    const parent = this.mesh.parent;
    const wasVisible = this.mesh.visible;
    if (parent) parent.remove(this.mesh);
    this.mesh.dispose();
    this.mesh = this._createInstancedMesh(nextCap);
    this.mesh.visible = wasVisible;
    if (parent) parent.add(this.mesh);
  }

  public hasRoom(): boolean {
    return this.maxSlots > 0;
  }

  public getEntrySpawnY(): number {
    return Math.max(this.floorY + 0.04, this.frontSlopeTopY - this.cubeSize * 0.4);
  }

  public getMouthEntryY(lx: number): number {
    const t = clamp((lx - this.minX) / Math.max(0.1, this.maxX - this.minX), 0, 0.999);
    const bin = Math.floor(t * this.mouthProfileY.length);
    return this.mouthProfileY[bin];
  }

  public addCube(
    material: MaterialId,
    volume: number,
    lx?: number,
    ly?: number,
    lz?: number,
    vx = 0,
    vy = 0,
    vz = 0,
  ): boolean {
    if (!this.hasRoom() || volume <= 1e-6) return false;
    const idx = this.cubes.length;
    this._ensureCapacity(idx + 1);
    const cols = this.toolKind === 'bed' ? 22 : 28;
    const rows = this.toolKind === 'bed' ? 18 : 8;
    const col = idx % cols;
    const row = Math.floor(idx / cols) % rows;
    const layer = Math.floor(idx / (cols * rows));
    const spanX = this.maxX - this.minX;
    const defaultX = this.minX + ((col + 0.5) / cols) * spanX + (Math.random() - 0.5) * 0.015;
    const defaultZ =
      this.toolKind === 'bucket'
        ? clamp(this.minZ + 0.06 + (row / Math.max(1, rows - 1)) * (this.maxZ - this.minZ - 0.12), this.minZ + 0.04, this.maxZ - 0.02)
        : clamp(this.minZ + 0.08 + (row / Math.max(1, rows - 1)) * (this.maxZ - this.minZ - 0.16), this.minZ + 0.02, this.maxZ - 0.05);
    const defaultY = this.floorY + layer * this.cubeSize * 0.96;

    this.dirtyVisual = true;
    this.settledFrames = 0;
    this.cubes.push({
      lx: lx !== undefined ? clamp(lx, this.minX, this.maxX) : defaultX,
      ly: ly !== undefined ? Math.max(this.floorY, ly) : defaultY,
      lz: lz !== undefined ? clamp(lz, this.minZ, this.maxZ) : defaultZ,
      vx,
      vy,
      vz,
      rx: (Math.random() - 0.5) * 0.12,
      ry: (Math.random() - 0.5) * 0.12,
      rz: (Math.random() - 0.5) * 0.12,
      material,
      volume,
      scale: clamp(Math.cbrt(volume / this.cubeVolume), 0.72, 1.04),
    });
    return true;
  }

  public clear(): void {
    this.cubes.length = 0;
    this.dirtyVisual = true;
    this.settledFrames = 0;
    this.lastUpdateCount = -1;
    this.maxMotionSq = Number.POSITIVE_INFINITY;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public getTotalVolume(): number {
    let sum = 0;
    for (let i = 0; i < this.cubes.length; i += 1) {
      sum += this.cubes[i].volume;
    }
    return sum;
  }

  public getDominantMaterial(fallback: MaterialId): MaterialId {
    if (this.cubes.length === 0) return fallback;
    return this.cubes[this.cubes.length - 1].material;
  }

  public getTotalMassKg(): number {
    let total = 0;
    for (const cube of this.cubes) {
      total += cube.volume * (MATERIAL_PROPS[cube.material]?.density ?? 0);
    }
    return total;
  }

  public ejectBurst(
    count: number,
    toolMatrixWorld: THREE.Matrix4,
    toolVel: THREE.Vector3,
    dynamicCubes: DynamicVoxelSystem,
    ownerVehicleIndex: number,
    terrain: TerrainCore,
  ): number {
    let ejected = 0;
    while (this.cubes.length > 0 && ejected < count) {
      // Eject front-most for bucket (-lz), rear-most for bed (+lz)
      let bestIdx = 0;
      for (let i = 1; i < this.cubes.length; i += 1) {
        if (this.toolKind === 'bucket') {
          if (this.cubes[i].lz < this.cubes[bestIdx].lz) bestIdx = i;
        } else if (this.cubes[i].lz > this.cubes[bestIdx].lz) {
          bestIdx = i;
        }
      }
      const c = this.cubes.splice(bestIdx, 1)[0];
      toolMatrixWorld.decompose(_worldPos, _qWorld, _fwdVec);
      const exitZ = this.toolKind === 'bucket' ? this.minZ - 0.24 : this.maxZ + 0.26;
      _worldPos.set(c.lx, c.ly, exitZ).applyMatrix4(toolMatrixWorld);
      _worldVel
        .set(c.vx * 0.35 + (Math.random() - 0.5) * 0.75, -0.45, this.toolKind === 'bucket' ? -1.55 : 1.75)
        .applyQuaternion(_qWorld)
        .add(toolVel);

      dynamicCubes.spawnCube({
        x: _worldPos.x,
        y: _worldPos.y,
        z: _worldPos.z,
        vx: _worldVel.x,
        vy: _worldVel.y,
        vz: _worldVel.z,
        material: c.material,
        volume: c.volume,
        terrain,
        ignoreVehicleIdx: ownerVehicleIndex,
      });
      ejected += 1;
    }
    return ejected;
  }

  public update(
    dt: number,
    toolMesh: THREE.Group,
    toolVel: THREE.Vector3,
    dynamicCubes: DynamicVoxelSystem,
    ownerVehicleIndex: number,
    terrain: TerrainCore,
  ): number {
    const nInitial = this.cubes.length;
    if (this.maxSlots === 0 || nInitial === 0) {
      this.frontSlopeTopY = this.floorY;
      this.mouthProfileY.fill(this.floorY);
      if (this.mesh.count !== 0) this.mesh.count = 0;
      return 0;
    }
    this._ensureCapacity(nInitial);

    toolMesh.getWorldQuaternion(_qWorld);
    _qWorldInv.copy(_qWorld).invert();
    // Exact gravity vector transformed into the bucket/bed local cavity space
    _localGrav.set(0, -9.82, 0).applyQuaternion(_qWorldInv);

    const gravChanged =
      Math.abs(_localGrav.x - this.lastGravX) > 0.015 ||
      Math.abs(_localGrav.y - this.lastGravY) > 0.015 ||
      Math.abs(_localGrav.z - this.lastGravZ) > 0.015;
    if (
      !this.dirtyVisual &&
      !gravChanged &&
      nInitial === this.lastUpdateCount &&
      this.settledFrames >= 4 &&
      this.maxMotionSq < 2e-5
    ) {
      return 0;
    }
    this.lastGravX = _localGrav.x;
    this.lastGravY = _localGrav.y;
    this.lastGravZ = _localGrav.z;
    this.lastUpdateCount = nInitial;
    this.dirtyVisual = false;

    const safeDt = Math.max(dt, 0.004);
    const invDt = 1 / safeDt;
    const minDist = this.cubeSize * 0.94;
    const spanX = this.maxX - this.minX;
    const spanZ = this.maxZ - this.minZ;
    const stepX = Math.max(minDist * 1.06, spanX / (GRID_X - 2));
    const stepY = Math.max(minDist * 1.06, 4.2 / (GRID_Y - 2));
    const stepZ = Math.max(minDist * 1.06, spanZ / (GRID_Z - 2));
    const invStepX = 1 / stepX;
    const invStepY = 1 / stepY;
    const invStepZ = 1 / stepZ;

    const bucketLipClosed = this.toolKind === 'bucket' && _localGrav.z > -0.75;
    const bedGateClosed = this.toolKind === 'bed' && _localGrav.z < 2.1;

    // 1. Integrate gravity & damp rotation so cubes settle flat instead of endlessly spinning
    const airDamp = Math.exp(-safeDt * 4.2);
    const rotSettle = Math.exp(-safeDt * 6.5);
    for (let i = 0; i < nInitial; i += 1) {
      const c = this.cubes[i];
      this.prevX[i] = c.lx;
      this.prevY[i] = c.ly;
      this.prevZ[i] = c.lz;
      this.supported[i] = 0;
      this.overhanging[i] = 0;

      c.vx = clamp((c.vx + _localGrav.x * safeDt) * airDamp, -5.0, 5.0);
      c.vy = clamp((c.vy + _localGrav.y * safeDt) * airDamp, -5.0, 5.0);
      c.vz = clamp((c.vz + _localGrav.z * safeDt) * airDamp, -5.0, 5.0);

      c.lx += c.vx * safeDt;
      c.ly += c.vy * safeDt;
      c.lz += c.vz * safeDt;

      // Gently settle cube rotation instead of spinning infinitely
      c.rx *= rotSettle;
      c.ry *= rotSettle;
      c.rz *= rotSettle;
    }

    // 2. Multi-pass PBD minimum-axis cuboid solver with real finite-height cavity walls
    const iterations = 2;
    for (let iter = 0; iter < iterations; iter += 1) {
      this._clearUsedBuckets();
      for (let i = 0; i < nInitial; i += 1) {
        const c = this.cubes[i];
        const cx = Math.max(0, Math.min(GRID_X - 1, Math.floor((c.lx - this.minX) * invStepX)));
        const cy = Math.max(0, Math.min(GRID_Y - 1, Math.floor((c.ly - this.floorY) * invStepY)));
        const cz = Math.max(0, Math.min(GRID_Z - 1, Math.floor((c.lz - this.minZ) * invStepZ)));
        const bucket = (cy * GRID_Z + cz) * GRID_X + cx;
        if (this.usedMask[bucket] === 0) {
          this.usedMask[bucket] = 1;
          this.usedBuckets[this.usedBucketCount] = bucket;
          this.usedBucketCount += 1;
        }
        this.gridNext[i] = this.gridHead[bucket];
        this.gridHead[bucket] = i;
      }

      for (let i = 0; i < nInitial; i += 1) {
        const a = this.cubes[i];
        const cx = Math.max(0, Math.min(GRID_X - 1, Math.floor((a.lx - this.minX) * invStepX)));
        const cy = Math.max(0, Math.min(GRID_Y - 1, Math.floor((a.ly - this.floorY) * invStepY)));
        const cz = Math.max(0, Math.min(GRID_Z - 1, Math.floor((a.lz - this.minZ) * invStepZ)));

        const ny0 = Math.max(0, cy - 1);
        const ny1 = Math.min(GRID_Y - 1, cy + 1);
        const nz0 = Math.max(0, cz - 1);
        const nz1 = Math.min(GRID_Z - 1, cz + 1);
        const nx0 = Math.max(0, cx - 1);
        const nx1 = Math.min(GRID_X - 1, cx + 1);

        for (let ny = ny0; ny <= ny1; ny += 1) {
          for (let nz = nz0; nz <= nz1; nz += 1) {
            const rowOff = (ny * GRID_Z + nz) * GRID_X;
            for (let nx = nx0; nx <= nx1; nx += 1) {
              let j = this.gridHead[rowOff + nx];
              while (j !== -1) {
                if (j > i) {
                  const b = this.cubes[j];
                  const dx = b.lx - a.lx;
                  const dy = b.ly - a.ly;
                  const dz = b.lz - a.lz;
                  const sep = minDist;

                  if (Math.abs(dx) < sep && Math.abs(dy) < sep && Math.abs(dz) < sep) {
                    const penX = sep - Math.abs(dx);
                    const penY = sep - Math.abs(dy);
                    const penZ = sep - Math.abs(dz);

                    if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4 && Math.abs(dz) < 1e-4) {
                      const shift = (i & 1) === 0 ? 0.008 : -0.008;
                      a.lx -= shift;
                      b.lx += shift;
                      b.ly += sep * 0.72;
                      this.supported[j] = 1;
                    } else if (penY <= penX && penY <= penZ) {
                      if (dy >= 0) {
                        const aNearFloor = a.ly <= this.floorY + 0.015 ? 0.12 : 0.34;
                        a.ly -= penY * aNearFloor;
                        b.ly += penY * (1 - aNearFloor);
                        this.supported[j] = 1;
                      } else {
                        const bNearFloor = b.ly <= this.floorY + 0.015 ? 0.12 : 0.34;
                        b.ly -= penY * bNearFloor;
                        a.ly += penY * (1 - bNearFloor);
                        this.supported[i] = 1;
                      }
                    } else if (penX <= penZ) {
                      const push = (dx >= 0 ? penX : -penX) * 0.5;
                      a.lx -= push;
                      b.lx += push;
                    } else {
                      const push = (dz >= 0 ? penZ : -penZ) * 0.5;
                      a.lz -= push;
                      b.lz += push;
                    }
                  }
                }
                j = this.gridNext[j];
              }
            }
          }
        }
      }

      // Enforce physical finite-height cavity plates (open above walls for real overflow!)
      for (let i = 0; i < nInitial; i += 1) {
        const c = this.cubes[i];
        const overFloorX = c.lx >= this.minX - 0.05 && c.lx <= this.maxX + 0.05;
        const overFloorZ = c.lz >= this.minZ - 0.04 && c.lz <= this.maxZ + 0.09;

        if (c.ly <= this.floorY && overFloorX && overFloorZ) {
          c.ly = this.floorY;
          this.supported[i] = 1;
        }

        if (this.toolKind === 'bucket') {
          // Side cheeks only confine up to sideWallTopY; higher mounds spill over the sides
          if (c.ly <= this.sideWallTopY && c.lz >= this.minZ - 0.04 && c.lz <= this.maxZ + 0.09) {
            if (c.lx < this.minX) c.lx = this.minX;
            else if (c.lx > this.maxX) c.lx = this.maxX;
          }
          // Backplate slopes slightly back and ends at backWallTopY; excess overflows behind
          if (c.ly <= this.backWallTopY && overFloorX) {
            const backSlope =
              this.maxZ +
              clamp((c.ly - this.floorY) / Math.max(0.1, this.backWallTopY - this.floorY), 0, 1) *
                0.08;
            if (c.lz > backSlope) c.lz = backSlope;
          }
          // Front cutting edge lip only blocks the bottom ~14cm when curled up
          if (bucketLipClosed && c.ly <= this.floorY + 0.14 && overFloorX) {
            if (c.lz < this.minZ + 0.04) c.lz = this.minZ + 0.04;
          }
        } else {
          if (c.ly <= this.sideWallTopY && c.lz >= this.minZ - 0.04 && c.lz <= this.maxZ + 0.05) {
            if (c.lx < this.minX) c.lx = this.minX;
            else if (c.lx > this.maxX) c.lx = this.maxX;
          }
          if (c.ly <= this.backWallTopY && overFloorX) {
            if (c.lz < this.minZ) c.lz = this.minZ;
          }
          if (bedGateClosed && c.ly <= this.floorY + 0.36 && overFloorX) {
            if (c.lz > this.maxZ - 0.05) c.lz = this.maxZ - 0.05;
          }
        }
      }
    }

    // 2.5 Re-index final PBD positions to compute angle-of-repose slumping & front mouth height
    this._clearUsedBuckets();
    this.mouthProfileY.fill(this.floorY);
    for (let i = 0; i < nInitial; i += 1) {
      const c = this.cubes[i];
      const cx = Math.max(0, Math.min(GRID_X - 1, Math.floor((c.lx - this.minX) * invStepX)));
      const cy = Math.max(0, Math.min(GRID_Y - 1, Math.floor((c.ly - this.floorY) * invStepY)));
      const cz = Math.max(0, Math.min(GRID_Z - 1, Math.floor((c.lz - this.minZ) * invStepZ)));
      const bucket = (cy * GRID_Z + cz) * GRID_X + cx;
      if (this.usedMask[bucket] === 0) {
        this.usedMask[bucket] = 1;
        this.usedBuckets[this.usedBucketCount] = bucket;
        this.usedBucketCount += 1;
      }
      this.gridNext[i] = this.gridHead[bucket];
      this.gridHead[bucket] = i;

      if (c.lz < this.minZ + 0.42) {
        const t = clamp((c.lx - this.minX) / Math.max(0.1, spanX), 0, 0.999);
        const bin = Math.floor(t * this.mouthProfileY.length);
        const topY = c.ly + this.cubeSize * 0.82;
        if (topY > this.mouthProfileY[bin]) this.mouthProfileY[bin] = topY;
      }
    }

    // 3. Velocity recovery, angle-of-repose slumping, static friction, and 3-way physical overflow
    let pouredCount = 0;
    const vertGrav = Math.max(0.25, -_localGrav.y);
    const tiltRatio = Math.hypot(_localGrav.x, _localGrav.z) / vertGrav;
    const staticDamp = Math.exp(-safeDt * 18);

    for (let i = this.cubes.length - 1; i >= 0; i -= 1) {
      const c = this.cubes[i];
      // Damped PBD velocity recovery: prevents spawn overlaps from exploding cubes upward/outward
      const pbdVx = clamp((c.lx - this.prevX[i]) * invDt, -1.8, 1.8);
      const pbdVy = clamp((c.ly - this.prevY[i]) * invDt, -2.4, 0.48);
      const pbdVz = clamp((c.lz - this.prevZ[i]) * invDt, -1.8, 1.8);
      let nvx = clamp(c.vx * 0.35 + pbdVx * 0.65, -2.0, 2.0);
      let nvy = clamp(c.vy * 0.25 + pbdVy * 0.75, -2.8, 0.48);
      let nvz = clamp(c.vz * 0.35 + pbdVz * 0.65, -2.0, 2.0);

      const repose = MATERIAL_PROPS[c.material]?.angle ?? 0.58;
      const cx = Math.max(0, Math.min(GRID_X - 1, Math.floor((c.lx - this.minX) * invStepX)));
      const cy = Math.max(0, Math.min(GRID_Y - 1, Math.floor((c.ly - this.floorY) * invStepY)));
      const cz = Math.max(0, Math.min(GRID_Z - 1, Math.floor((c.lz - this.minZ) * invStepZ)));

      // Elevated cubes above unsupported drops avalanche down to natural angle of repose
      if (cy >= 1) {
        let slumpX = 0;
        let slumpZ = 0;
        const canPassLeft = c.ly > this.sideWallTopY || c.lx > this.minX + stepX * 0.9;
        const canPassRight = c.ly > this.sideWallTopY || c.lx < this.maxX - stepX * 0.9;
        const canPassFront =
          this.toolKind === 'bucket'
            ? !bucketLipClosed || c.ly > this.floorY + 0.16 || c.lz > this.minZ + stepZ * 0.9
            : c.ly > this.backWallTopY || c.lz > this.minZ + stepZ * 0.9;
        const canPassBack =
          this.toolKind === 'bucket'
            ? c.ly > this.backWallTopY || c.lz < this.maxZ - stepZ * 0.9
            : !bedGateClosed || c.ly > this.floorY + 0.36 || c.lz < this.maxZ - stepZ * 0.9;

        const belowY = cy - 1;
        if (
          canPassLeft &&
          (cx === 0 || this.gridHead[(belowY * GRID_Z + cz) * GRID_X + (cx - 1)] === -1)
        ) {
          slumpX -= 1;
        }
        if (
          canPassRight &&
          (cx === GRID_X - 1 || this.gridHead[(belowY * GRID_Z + cz) * GRID_X + (cx + 1)] === -1)
        ) {
          slumpX += 1;
        }
        if (
          canPassFront &&
          (cz === 0 || this.gridHead[(belowY * GRID_Z + (cz - 1)) * GRID_X + cx] === -1)
        ) {
          slumpZ -= 1;
        }
        if (
          canPassBack &&
          (cz === GRID_Z - 1 || this.gridHead[(belowY * GRID_Z + (cz + 1)) * GRID_X + cx] === -1)
        ) {
          slumpZ += 1;
        }

        if (slumpX !== 0 || slumpZ !== 0) {
          this.overhanging[i] = 1;
          const slumpAccel = Math.max(1.2, (1.12 - repose * 0.65) * 3.6);
          nvx += slumpX * slumpAccel * safeDt;
          nvz += slumpZ * slumpAccel * safeDt;
        }
      }

      if (_localGrav.y < -1.0 && this.supported[i] === 1) {
        if (nvy < 0) nvy = 0;
        else if (nvy < 0.14) nvy = 0;

        if (this.overhanging[i] === 0 && tiltRatio < repose * 0.92) {
          nvx *= staticDamp;
          nvz *= staticDamp;
          if (Math.hypot(nvx, nvz) < 0.08) {
            nvx = 0;
            nvz = 0;
          }
        } else {
          nvx *= 0.92;
          nvz *= 0.93;
        }
      }

      c.vx = nvx;
      c.vy = nvy;
      c.vz = nvz;

      const overflowOut =
        this.toolKind === 'bucket'
          ? c.lz < this.minZ - 0.05 ||
            c.lz > this.maxZ + 0.14 ||
            c.lx < this.minX - 0.06 ||
            c.lx > this.maxX + 0.06 ||
            c.ly < this.floorY - 0.18
          : c.lz > this.maxZ + 0.05 ||
            c.lz < this.minZ - 0.08 ||
            c.lx < this.minX - 0.06 ||
            c.lx > this.maxX + 0.06 ||
            c.ly < this.floorY - 0.18;

      if (overflowOut) {
        this.cubes.splice(i, 1);
        _worldPos.set(c.lx, c.ly, c.lz).applyMatrix4(toolMesh.matrixWorld);
        _worldVel
          .set(clamp(c.vx * 0.55, -0.95, 0.95), clamp(c.vy * 0.45, -1.6, 0.25), clamp(c.vz * 0.55, -0.95, 0.95))
          .applyQuaternion(_qWorld)
          .addScaledVector(toolVel, 0.35);
        dynamicCubes.spawnCube({
          x: _worldPos.x,
          y: _worldPos.y,
          z: _worldPos.z,
          vx: _worldVel.x,
          vy: _worldVel.y,
          vz: _worldVel.z,
          material: c.material,
          volume: c.volume,
          terrain,
          ignoreVehicleIdx: ownerVehicleIndex,
        });
        pouredCount += 1;
        continue;
      }
    }

    let maxFrontY = this.floorY;
    const trayColArr = this.mesh.instanceColor!.array as Float32Array;
    const defaultTrayRgb = MATERIAL_LINEAR_RGB[MATERIALS.TOPSOIL];
    for (let i = 0; i < this.cubes.length; i += 1) {
      const c = this.cubes[i];
      if (c.ly > maxFrontY) maxFrontY = c.ly;
      _dummy.position.set(c.lx, c.ly, c.lz);
      _dummy.rotation.set(c.rx, c.ry, c.rz);
      _dummy.scale.setScalar(c.scale);
      _dummy.updateMatrix();
      this.mesh.setMatrixAt(i, _dummy.matrix);
      const rgb = MATERIAL_LINEAR_RGB[c.material] ?? defaultTrayRgb;
      const cOff = i * 3;
      trayColArr[cOff] = rgb[0];
      trayColArr[cOff + 1] = rgb[1];
      trayColArr[cOff + 2] = rgb[2];
    }
    this.frontSlopeTopY = maxFrontY;

    let maxMotionSq = 0;
    for (let i = 0; i < this.cubes.length; i += 1) {
      const dx = this.cubes[i].lx - this.prevX[i];
      const dy = this.cubes[i].ly - this.prevY[i];
      const dz = this.cubes[i].lz - this.prevZ[i];
      maxMotionSq = Math.max(maxMotionSq, dx * dx + dy * dy + dz * dz);
    }
    this.maxMotionSq = maxMotionSq;
    this.settledFrames = maxMotionSq < 2e-5 ? this.settledFrames + 1 : 0;

    this.mesh.count = this.cubes.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    return pouredCount;
  }

  public dispose(): void {
    this.mesh.dispose();
    this.cubeGeometry.dispose();
    this.cubeMaterial.dispose();
  }
}
