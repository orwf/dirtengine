import * as THREE from 'three';
import type { InputState } from './vehicleSystem';
import type { TerrainCore } from '../sim/terrainCore';
import { MATERIAL_PROPS } from '../sim/materials';
import {
  solveWingStress,
  stressColor,
  type StructuralPart,
  type DetachedAircraftPart,
} from '../sim/aircraftPhysics';
import { applyAircraftImpactCrater } from '../sim/aircraftPhysics';

const GRAVITY = 9.81;
const AIR_DENSITY = 1.225;
const MAX_STEP = 1 / 60;

interface DebrisVisual {
  body: THREE.Mesh;
  state: DetachedAircraftPart;
}

function makeMaterial(color: number, metalness = 0.18): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.48, metalness });
}

function makeWing(side: -1 | 1): THREE.Mesh {
  const geometry = new THREE.BoxGeometry(5.2, 0.13, 1.55, 26, 1, 6);
  const positions = geometry.attributes.position as THREE.BufferAttribute;
  const base = new Float32Array(positions.array as ArrayLike<number>);
  const colors = new Float32Array(positions.count * 3);
  for (let i = 0; i < positions.count; i += 1) {
    colors[i * 3] = 0.20;
    colors[i * 3 + 1] = 0.80;
    colors[i * 3 + 2] = 0.40;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.userData.basePositions = base;
  const mesh = new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.42, metalness: 0.2 }),
  );
  mesh.position.set(side * 2.6, 0, 0);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.side = side;
  return mesh;
}

function makeDebrisMesh(id: string): THREE.Mesh {
  let geometry: THREE.BufferGeometry;
  if (id.includes('wing')) geometry = new THREE.BoxGeometry(5.0, 0.12, 1.5);
  else if (id.includes('tail')) geometry = new THREE.BoxGeometry(1.9, 0.12, 1.0);
  else if (id === 'nose') geometry = new THREE.ConeGeometry(0.58, 1.8, 8);
  else if (id === 'fuselage') geometry = new THREE.CapsuleGeometry(0.52, 4.6, 4, 8);
  else geometry = new THREE.BoxGeometry(0.5, 0.16, 0.7);
  const mesh = new THREE.Mesh(geometry, makeMaterial(0xb9c4cb, 0.35));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export class AircraftSystem {
  public readonly root: THREE.Group;
  public readonly parts: StructuralPart[] = [];
  public readonly debris: DebrisVisual[] = [];
  public readonly position = new THREE.Vector3();
  public readonly velocity = new THREE.Vector3(0, 0, -35);
  public readonly angularVelocity = new THREE.Vector3();
  public readonly forward = new THREE.Vector3(0, 0, -1);
  public throttle = 0.72;
  public airspeed = 25;
  public crashed = false;
  public lastImpactEnergyJ = 0;
  public lastCraterVolumeM3 = 0;
  public readonly massKg = 1180;

  private readonly scene: THREE.Scene;
  private readonly terrain: TerrainCore;
  private readonly aircraft = new THREE.Group();
  private readonly wingMeshes = new Map<string, THREE.Mesh>();
  private readonly partMeshes = new Map<string, THREE.Mesh>();
  private readonly propeller: THREE.Group;
  private readonly propellerBlade: THREE.Mesh;
  private pitch = 0;
  private roll = 0;
  private yaw = 0;
  private crashHandled = false;
  private readonly scratchForward = new THREE.Vector3();
  private readonly scratchLift = new THREE.Vector3();
  private readonly scratchForce = new THREE.Vector3();

  constructor(scene: THREE.Scene, terrain: TerrainCore) {
    this.scene = scene;
    this.terrain = terrain;
    this.root = new THREE.Group();
    this.root.name = 'Aircraft crash test scene';
    this.aircraft.name = 'Single engine structural test aircraft';

    const spawnX = -10;
    const spawnZ = -8;
    const ground = terrain.getSurfaceHeightBilinear(spawnX, spawnZ);
    this.position.set(spawnX, ground + 16, spawnZ);
    this.aircraft.position.copy(this.position);

    const fuselageMat = makeMaterial(0xe5e8e9, 0.28);
    const fuselage = new THREE.Mesh(new THREE.CapsuleGeometry(0.52, 4.9, 5, 10), fuselageMat);
    fuselage.rotation.x = Math.PI / 2;
    fuselage.castShadow = true;
    fuselage.receiveShadow = true;
    this.aircraft.add(fuselage);
    this.partMeshes.set('fuselage', fuselage);
    this.parts.push({ id: 'fuselage', maxLoadFactor: 5.2, stress: 0, fatigue: 0, attached: true, massKg: 420 });

    const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.48, 16, 10), new THREE.MeshPhysicalMaterial({
      color: 0x72a8bd, roughness: 0.12, metalness: 0.08, transmission: 0.12, transparent: true, opacity: 0.82,
    }));
    canopy.scale.set(0.88, 0.68, 1.2);
    canopy.position.set(0, 0.42, -0.2);
    this.aircraft.add(canopy);

    for (const side of [-1, 1] as const) {
      const id = side < 0 ? 'left-wing' : 'right-wing';
      const wing = makeWing(side);
      this.aircraft.add(wing);
      this.wingMeshes.set(id, wing);
      this.partMeshes.set(id, wing);
      this.parts.push({ id, maxLoadFactor: 3.8, stress: 0, fatigue: 0, attached: true, massKg: 82 });

      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.3, 8), makeMaterial(0x77828a, 0.55));
      strut.position.set(side * 1.7, -0.53, 0.05);
      strut.rotation.z = side * -0.38;
      this.aircraft.add(strut);
    }

    const tail = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.12, 0.82), makeMaterial(0xd7dadd, 0.25));
    tail.position.set(0, 0.12, 2.55);
    tail.castShadow = true;
    this.aircraft.add(tail);
    this.partMeshes.set('horizontal-tail', tail);
    this.parts.push({ id: 'horizontal-tail', maxLoadFactor: 4.2, stress: 0, fatigue: 0, attached: true, massKg: 24 });

    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.0, 0.86), makeMaterial(0xcbd2d6, 0.25));
    fin.position.set(0, 0.58, 2.5);
    fin.castShadow = true;
    this.aircraft.add(fin);
    this.partMeshes.set('vertical-tail', fin);
    this.parts.push({ id: 'vertical-tail', maxLoadFactor: 4.2, stress: 0, fatigue: 0, attached: true, massKg: 12 });

    const engineCowling = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.5, 0.8, 18), makeMaterial(0xb7c0c5, 0.38));
    engineCowling.rotation.x = Math.PI / 2;
    engineCowling.position.z = -2.7;
    this.aircraft.add(engineCowling);
    this.partMeshes.set('nose', engineCowling);
    this.parts.push({ id: 'nose', maxLoadFactor: 5, stress: 0, fatigue: 0, attached: true, massKg: 32 });

    this.propeller = new THREE.Group();
    this.propeller.position.z = -3.15;
    this.propellerBlade = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.0, 0.08), makeMaterial(0x30383d, 0.35));
    this.propeller.add(this.propellerBlade);
    this.aircraft.add(this.propeller);

    const gearMat = makeMaterial(0x30383d, 0.65);
    for (const x of [-0.9, 0.9]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.12, 12), gearMat);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(x, -0.78, -0.1);
      this.aircraft.add(wheel);
    }
    const noseWheel = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.1, 12), gearMat);
    noseWheel.rotation.z = Math.PI / 2;
    noseWheel.position.set(0, -0.72, -2.4);
    this.aircraft.add(noseWheel);

    this.root.add(this.aircraft);
    this.scene.add(this.root);
  }

  public update(dt: number, input: InputState): boolean {
    const step = Math.min(MAX_STEP, Math.max(0, dt));
    if (step <= 0) return false;

    this.throttle = THREE.MathUtils.clamp(
      this.throttle + ((input.KeyC ? 0.55 : 0) - (input.KeyZ ? 0.55 : 0)) * step,
      0, 1,
    );
    if (!this.crashed) {
      const elevator = (input.KeyW ? 1 : 0) - (input.KeyS ? 1 : 0);
      const aileron = (input.KeyA ? 1 : 0) - (input.KeyD ? 1 : 0);
      const rudder = (input.KeyQ ? 1 : 0) - (input.KeyE ? 1 : 0);
      const speed = this.velocity.length();
      this.airspeed = speed;

      const controlAuthority = THREE.MathUtils.clamp(speed / 18, 0, 1.2);
      this.angularVelocity.x += (elevator * 0.72 * controlAuthority - this.angularVelocity.x * 1.8) * step;
      this.angularVelocity.z += (aileron * 1.15 * controlAuthority - this.angularVelocity.z * 1.45) * step;
      this.angularVelocity.y += (rudder * 0.42 * controlAuthority - this.angularVelocity.y * 1.6) * step;
      this.pitch += this.angularVelocity.x * step;
      this.roll += this.angularVelocity.z * step;
      this.yaw += this.angularVelocity.y * step;
      this.roll = THREE.MathUtils.clamp(this.roll, -Math.PI * 0.48, Math.PI * 0.48);

      this.aircraft.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');
      this.aircraft.getWorldDirection(this.scratchForward);
      this.forward.copy(this.scratchForward).normalize();

      const dynamicPressure = 0.5 * AIR_DENSITY * speed * speed;
      const liftCoefficient = THREE.MathUtils.clamp(0.95 + this.pitch * 1.8, -0.65, 1.65);
      const liftN = dynamicPressure * 16.2 * liftCoefficient;
      this.scratchLift.set(0, 1, 0).applyQuaternion(this.aircraft.quaternion).normalize();
      this.scratchForce.copy(this.scratchLift).multiplyScalar(liftN);
      this.scratchForce.y -= this.massKg * GRAVITY;
      this.scratchForce.addScaledVector(this.forward, 2700 * this.throttle);
      if (speed > 0.1) {
        const dragN = dynamicPressure * 16.2 * (0.032 + liftCoefficient * liftCoefficient * 0.045);
        this.scratchForce.addScaledVector(this.velocity, -dragN / speed);
      }
      this.velocity.addScaledVector(this.scratchForce, step / this.massKg);
      this.velocity.multiplyScalar(Math.max(0, 1 - 0.018 * step));
      this.position.addScaledVector(this.velocity, step);

      this._updateWingStress(liftN, speed, step);
      this.propeller.rotation.z += (18 + this.throttle * 90) * step;
      this.aircraft.position.copy(this.position);
      this.aircraft.updateMatrixWorld(true);

      const ground = this.terrain.getSurfaceHeightBilinear(this.position.x, this.position.z);
      if (this.position.y <= ground + 0.78) return this._handleImpact(ground);
    } else {
      // Keep the surviving airframe as a physical wreck; it must settle onto the crater floor,
      // not continue falling through the terrain after the first impact.
      this.velocity.y -= GRAVITY * step;
      this.position.addScaledVector(this.velocity, step);
      this.pitch += this.angularVelocity.x * step;
      this.yaw += this.angularVelocity.y * step;
      this.roll += this.angularVelocity.z * step;
      this.angularVelocity.multiplyScalar(Math.max(0, 1 - 1.8 * step));
      const ground = this.terrain.getSurfaceHeightBilinear(this.position.x, this.position.z);
      if (this.position.y <= ground + 0.5) {
        this.position.y = ground + 0.5;
        this.velocity.y = Math.max(0, this.velocity.y);
        this.velocity.x *= Math.max(0, 1 - 2.4 * step);
        this.velocity.z *= Math.max(0, 1 - 2.4 * step);
        this.angularVelocity.multiplyScalar(0.82);
      }
      this.aircraft.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');
      this.aircraft.position.copy(this.position);
    }
    this._stepDebris(step);
    return false;
  }

  private _updateWingStress(liftN: number, speed: number, dt: number): void {
    for (const id of ['left-wing', 'right-wing']) {
      const part = this.parts.find((candidate) => candidate.id === id);
      const mesh = this.wingMeshes.get(id);
      if (!part || !mesh || !part.attached) continue;
      const share = liftN * 0.5;
      const moment = share * 2.6;
      const state = solveWingStress(part, {
        liftN: share,
        aerodynamicDragN: 0.5 * AIR_DENSITY * speed * speed * 0.65,
        bendingMomentNm: moment,
        torsionMomentNm: moment * (0.07 + Math.abs(this.roll) * 0.025),
        structuralLimitNm: 45000,
        spanM: 2.6,
        stiffnessNm2: 8.8e5,
        loadBearingMassKg: this.massKg * 0.5,
        bendDirection: 1,
        dt,
      });
      const geometry = mesh.geometry;
      const position = geometry.attributes.position as THREE.BufferAttribute;
      const base = geometry.userData.basePositions as Float32Array;
      const colors = geometry.attributes.color as THREE.BufferAttribute;
      for (let i = 0; i < position.count; i += 1) {
        const x = base[i * 3];
        const spanFactor = THREE.MathUtils.clamp((2.6 + (id === 'left-wing' ? -1 : 1) * x) / 5.2, 0, 1);
        const deflection = state.deflectionM * spanFactor * spanFactor;
        position.setY(i, base[i * 3 + 1] + deflection);
        const localStress = THREE.MathUtils.clamp(state.stress * (0.35 + spanFactor * 0.65), 0, 1);
        const color = stressColor(localStress).colorHex;
        const c = new THREE.Color(color);
        colors.setXYZ(i, c.r, c.g, c.b);
      }
      position.needsUpdate = true;
      colors.needsUpdate = true;
      geometry.computeVertexNormals();
      if (state.shouldFail) this._detachPart(id, mesh);
    }
  }

  private _detachPart(id: string, mesh: THREE.Mesh): void {
    if (mesh.parent !== this.aircraft) return;
    this.aircraft.updateMatrixWorld(true);
    const worldPosition = new THREE.Vector3();
    const worldQuaternion = new THREE.Quaternion();
    mesh.getWorldPosition(worldPosition);
    mesh.getWorldQuaternion(worldQuaternion);
    this.scene.attach(mesh);
    mesh.position.copy(worldPosition);
    mesh.quaternion.copy(worldQuaternion);
    const part = this.parts.find((candidate) => candidate.id === id);
    if (part) part.attached = false;
    const side = id === 'left-wing' ? -1 : 1;
    const offset = worldPosition.clone().sub(this.position);
    const state: DetachedAircraftPart = {
      id: id as DetachedAircraftPart['id'],
      massKg: part?.massKg ?? 82,
      position: { x: worldPosition.x, y: worldPosition.y, z: worldPosition.z },
      velocity: {
        x: this.velocity.x + this.angularVelocity.y * offset.z - this.angularVelocity.z * offset.y,
        y: this.velocity.y + this.angularVelocity.z * offset.x - this.angularVelocity.x * offset.z + 0.5,
        z: this.velocity.z + this.angularVelocity.x * offset.y - this.angularVelocity.y * offset.x,
      },
      angularVelocity: { x: this.angularVelocity.x, y: this.angularVelocity.y, z: this.angularVelocity.z + side * 1.5 },
      radiusM: 1.7,
      integrity: 0.82,
      age: 0,
      grounded: false,
    };
    this.debris.push({ body: mesh, state });
  }

  private _handleImpact(ground: number): boolean {
    if (this.crashHandled) return false;
    this.crashHandled = true;
    this.crashed = true;
    this.position.y = ground + 0.15;
    this.lastImpactEnergyJ = 0.5 * this.massKg * this.velocity.lengthSq();
    const horizontalSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const impact = applyAircraftImpactCrater(this.terrain, {
      speedMs: Math.max(Math.abs(this.velocity.y), horizontalSpeed * 0.35),
      massKg: this.massKg,
      contactAreaM2: 4.2,
      soilStrength: MATERIAL_PROPS[this.terrain.getSurfaceInfo(this.position.x, this.position.z).material].dig *
        (1 + this.terrain.getSurfaceInfo(this.position.x, this.position.z).compaction) *
        (1 - this.terrain.getSurfaceInfo(this.position.x, this.position.z).moisture * 0.25),
      position: { x: this.position.x, z: this.position.z },
      direction: { x: this.velocity.x, z: this.velocity.z },
    });
    this.lastCraterVolumeM3 = impact.displacedVolumeM3;

    // Break major sections in stages; the airframe remains visible as a wreck rather than vanishing.
    const detachOrder = ['left-wing', 'right-wing', 'horizontal-tail', 'vertical-tail', 'nose', 'fuselage'];
    const impactSpeed = this.velocity.length();
    for (const id of detachOrder) {
      const part = this.parts.find((candidate) => candidate.id === id);
      const mesh = this.partMeshes.get(id);
      if (!part || !mesh || !part.attached) continue;
      const threshold = id.includes('wing') ? 13 : id.includes('tail') ? 17 : id === 'fuselage' ? 35 : 23;
      if (impactSpeed >= threshold || (part.stress > 0.78 && impactSpeed > 7)) this._detachPart(id, mesh);
    }
    this.velocity.multiplyScalar(0.18);
    this.angularVelocity.set(0.8, 1.2, 1.5);
    this._stepDebris(0.016);
    return true;
  }

  private _stepDebris(dt: number): void {
    for (let i = this.debris.length - 1; i >= 0; i -= 1) {
      const item = this.debris[i];
      const state = item.state;
      if (state.grounded) continue;
      state.age += dt;
      state.velocity.y -= GRAVITY * dt;
      state.position.x += state.velocity.x * dt;
      state.position.y += state.velocity.y * dt;
      state.position.z += state.velocity.z * dt;
      state.angularVelocity.x *= 0.995;
      state.angularVelocity.y *= 0.995;
      state.angularVelocity.z *= 0.995;
      item.body.position.set(state.position.x, state.position.y, state.position.z);
      item.body.rotation.x += state.angularVelocity.x * dt;
      item.body.rotation.y += state.angularVelocity.y * dt;
      item.body.rotation.z += state.angularVelocity.z * dt;
      const ground = this.terrain.getSurfaceHeightBilinear(state.position.x, state.position.z);
      if (state.position.y - state.radiusM <= ground) {
        state.position.y = ground + state.radiusM;
        if (Math.abs(state.velocity.y) > 2.2 && state.integrity > 0.18) {
          state.velocity.y = -state.velocity.y * 0.16;
          state.velocity.x *= 0.68;
          state.velocity.z *= 0.68;
          state.integrity *= 0.68;
          if (state.integrity < 0.3 && state.id !== 'debris') this._spawnSecondaryFragments(item);
        } else {
          state.velocity.x = 0;
          state.velocity.y = 0;
          state.velocity.z = 0;
          state.grounded = true;
        }
        item.body.position.y = state.position.y;
      }
      if (state.age > 38) {
        this.scene.remove(item.body);
        item.body.geometry.dispose();
        const material = item.body.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material.dispose();
        this.debris.splice(i, 1);
      }
    }
  }

  private _spawnSecondaryFragments(parent: DebrisVisual): void {
    if (parent.state.id === 'debris') return;
    const origin = parent.state.position;
    for (let i = 0; i < 3; i += 1) {
      const mesh = makeDebrisMesh('debris');
      mesh.scale.set(0.38, 0.4, 0.42);
      mesh.position.set(origin.x, origin.y, origin.z);
      this.scene.add(mesh);
      const angle = (i / 3) * Math.PI * 2;
      this.debris.push({
        body: mesh,
        state: {
          id: 'debris',
          massKg: Math.max(0.6, parent.state.massKg / 9),
          position: { x: origin.x, y: origin.y, z: origin.z },
          velocity: {
            x: parent.state.velocity.x + Math.cos(angle) * 3.2,
            y: Math.max(1, parent.state.velocity.y + 2.2),
            z: parent.state.velocity.z + Math.sin(angle) * 3.2,
          },
          angularVelocity: { x: 2 + i, y: 1.5, z: 2.5 - i * 0.3 },
          radiusM: 0.28,
          integrity: 0.25,
          age: 0,
          grounded: false,
        },
      });
    }
  }

  public getCameraTarget(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.position.x, this.position.y + 0.5, this.position.z);
  }

  public dispose(): void {
    this.scene.remove(this.root);
    this.root.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material.dispose();
      }
    });
    for (const item of this.debris) {
      this.scene.remove(item.body);
      item.body.geometry.dispose();
      const material = item.body.material;
      if (Array.isArray(material)) material.forEach((m) => m.dispose());
      else material.dispose();
    }
    this.debris.length = 0;
  }
}
