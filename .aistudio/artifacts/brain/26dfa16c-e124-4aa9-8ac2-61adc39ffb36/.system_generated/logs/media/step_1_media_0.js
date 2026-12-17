import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';
import * as CANNON from 'https://cdn.jsdelivr.net/npm/cannon-es@0.20.0/dist/cannon-es.js';
import { MATERIAL_PROPS } from './terrain.js';

const wheelPositions = [
  [-1.1, 0, -1.45],
  [1.1, 0, -1.45],
  [-1.1, 0, 1.45],
  [1.1, 0, 1.45],
];

function cannonToThreeQuaternion(quaternion) {
  return new THREE.Quaternion(quaternion.x, quaternion.y, quaternion.z, quaternion.w);
}

export class VehicleSystem {
  constructor(scene, terrain) {
    this.scene = scene;
    this.terrain = terrain;
    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(0, -9.82, 0),
    });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    this.world.allowSleep = true;
    this.world.defaultContactMaterial.friction = 0.5;
    this.world.defaultContactMaterial.restitution = 0.08;
    this.vehicles = [];
    this.selectedIndex = 0;
    this.terrainColliderBody = null;
    this._createVehicles();
    this.rebuildTerrainCollider(terrain);
  }

  _createVehicles() {
    this.vehicles.push(this._createVehicle({
      name: 'Dozer',
      position: [0, 7, 0],
      color: 0xd4a62a,
      length: 3.5,
      width: 2.2,
      height: 1.15,
      mass: 9000,
      maxForce: 38000,
      tool: 'blade',
    }));
    this.vehicles.push(this._createVehicle({
      name: 'Loader',
      position: [8, 7, 5],
      color: 0xd59d20,
      length: 4.2,
      width: 2.35,
      height: 1.25,
      mass: 7000,
      maxForce: 30000,
      tool: 'bucket',
    }));
    this.vehicles.push(this._createVehicle({
      name: 'Dump Truck',
      position: [-8, 7, -5],
      color: 0xb85c2f,
      length: 5.2,
      width: 2.45,
      height: 1.35,
      mass: 11000,
      maxForce: 42000,
      tool: 'bed',
    }));
  }

  _createVehicle(config) {
    const chassisBody = new CANNON.Body({
      mass: config.mass,
      shape: new CANNON.Box(new CANNON.Vec3(config.width / 2, config.height / 2, config.length / 2)),
    });
    chassisBody.position.set(config.position[0], config.position[1], config.position[2]);
    chassisBody.angularDamping = 0.35;
    chassisBody.linearDamping = 0.08;
    chassisBody.allowSleep = true;
    this.world.addBody(chassisBody);

    const raycastVehicle = new CANNON.RaycastVehicle({
      chassisBody,
      indexRightAxis: 0,
      indexUpAxis: 1,
      indexForwardAxis: 2,
    });
    const wheelRadius = config.tool === 'bed' ? 0.68 : 0.62;
    for (let i = 0; i < wheelPositions.length; i += 1) {
      const [x, , z] = wheelPositions[i];
      raycastVehicle.addWheel({
        radius: wheelRadius,
        directionLocal: new CANNON.Vec3(0, -1, 0),
        suspensionStiffness: 32,
        suspensionRestLength: 0.42,
        frictionSlip: config.tool === 'bed' ? 4.2 : 5.2,
        dampingRelaxation: 2.3,
        dampingCompression: 4.4,
        maxSuspensionForce: 160000,
        rollInfluence: 0.03,
        axleLocal: new CANNON.Vec3(1, 0, 0),
        chassisConnectionPointLocal: new CANNON.Vec3(x, -0.1, z * (config.length / 3.5)),
        isFrontWheel: z < 0,
      });
    }
    raycastVehicle.addToWorld(this.world);

    const visual = new THREE.Group();
    const chassisGeometry = new THREE.BoxGeometry(config.width, config.height, config.length);
    const chassisMaterial = new THREE.MeshStandardMaterial({
      color: config.color,
      roughness: 0.72,
      metalness: 0.12,
    });
    const chassisMesh = new THREE.Mesh(chassisGeometry, chassisMaterial);
    chassisMesh.castShadow = true;
    chassisMesh.receiveShadow = true;
    visual.add(chassisMesh);

    const cab = new THREE.Mesh(
      new THREE.BoxGeometry(config.width * 0.62, config.height * 0.72, config.length * 0.28),
      new THREE.MeshStandardMaterial({ color: 0x2f4247, roughness: 0.35, metalness: 0.25 }),
    );
    cab.position.set(0, config.height * 0.78, -config.length * 0.14);
    cab.castShadow = true;
    visual.add(cab);

    const wheelGeometry = new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.42, 18);
    wheelGeometry.rotateZ(Math.PI / 2);
    const wheelMaterial = new THREE.MeshStandardMaterial({ color: 0x202020, roughness: 0.92 });
    const wheelVisuals = [];
    for (let i = 0; i < wheelPositions.length; i += 1) {
      const wheelMesh = new THREE.Mesh(wheelGeometry, wheelMaterial);
      wheelMesh.castShadow = true;
      this.scene.add(wheelMesh);
      wheelVisuals.push(wheelMesh);
    }

    const toolPivot = new THREE.Group();
    visual.add(toolPivot);
    const toolMesh = this._createTool(config.tool, config);
    toolPivot.add(toolMesh);
    const pileMesh = this._createPileMesh();
    toolPivot.add(pileMesh);

    this.scene.add(visual);
    return {
      name: config.name,
      config,
      body: chassisBody,
      raycastVehicle,
      visual,
      wheelVisuals,
      toolPivot,
      toolMesh,
      pileMesh,
      toolLift: 0,
      toolTilt: 0,
      autoDumpCooldown: 0,
      maxForce: config.maxForce,
      speed: 0,
      lastVelocity: new CANNON.Vec3(),
      payload: {
        volume: 0,
        material: 1,
        capacity: config.tool === 'bucket' ? 5.4 : config.tool === 'bed' ? 9 : 3.8,
        cogX: 0,
        cogZ: 0,
        stability: 1,
      },
    };
  }

  _createTool(tool, config) {
    const material = new THREE.MeshStandardMaterial({
      color: 0x9c6d1d,
      roughness: 0.7,
      metalness: 0.25,
    });
    if (tool === 'blade') {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(config.width * 1.25, 0.32, 0.38), material);
      blade.position.set(0, -0.3, -config.length * 0.65);
      blade.castShadow = true;
      return blade;
    }
    if (tool === 'bucket') {
      const bucket = new THREE.Mesh(new THREE.BoxGeometry(config.width * 1.1, 0.55, 1.1), material);
      bucket.position.set(0, -0.45, -config.length * 0.62);
      bucket.castShadow = true;
      return bucket;
    }
    const bed = new THREE.Mesh(
      new THREE.BoxGeometry(config.width * 0.94, 0.55, config.length * 0.55),
      new THREE.MeshStandardMaterial({ color: 0x7f4a28, roughness: 0.72, metalness: 0.18 }),
    );
    bed.position.set(0, 0.48, config.length * 0.15);
    bed.castShadow = true;
    return bed;
  }

  _createPileMesh() {
    const geometry = new THREE.BoxGeometry(0.2, 0.2, 0.2);
    const material = new THREE.MeshStandardMaterial({ color: 0x8b6847, roughness: 1 });
    const mesh = new THREE.InstancedMesh(geometry, material, 40);
    mesh.count = 0;
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    return mesh;
  }

  rebuildTerrainCollider(terrain) {
    if (this.terrainColliderBody) {
      this.world.removeBody(this.terrainColliderBody);
    }
    const matrix = Array.from({ length: terrain.size }, () => new Array(terrain.size));
    for (let x = 0; x < terrain.size; x += 1) {
      for (let z = 0; z < terrain.size; z += 1) {
        const worldX = (x - terrain.size / 2 + 0.5) * terrain.cellSize;
        const worldZ = (z - terrain.size / 2 + 0.5) * terrain.cellSize;
        matrix[x][terrain.size - 1 - z] = terrain.getSurfaceHeight(worldX, worldZ);
      }
    }
    const shape = new CANNON.Heightfield(matrix, { elementSize: terrain.cellSize });
    const body = new CANNON.Body({ mass: 0 });
    body.addShape(shape);
    const half = ((terrain.size - 1) * terrain.cellSize) / 2;
    body.position.set(-half, 0, half);
    body.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(body);
    this.terrainColliderBody = body;
  }

  setSelected(index) {
    this.selectedIndex = Math.max(0, Math.min(this.vehicles.length - 1, index));
  }

  serialize() {
    return {
      selectedIndex: this.selectedIndex,
      payloads: this.vehicles.map((vehicle) => ({ ...vehicle.payload })),
    };
  }

  deserialize(data) {
    if (!data || !Array.isArray(data.payloads) || data.payloads.length !== this.vehicles.length) {
      return false;
    }
    for (let i = 0; i < this.vehicles.length; i += 1) {
      this.vehicles[i].payload = {
        ...this.vehicles[i].payload,
        ...data.payloads[i],
      };
    }
    this.selectedIndex = Math.max(0, Math.min(this.vehicles.length - 1, data.selectedIndex ?? 0));
    return true;
  }

  getSelectedVehicle() {
    return this.vehicles[this.selectedIndex];
  }

  _updatePayloadDynamics(vehicle, dt) {
    const payload = vehicle.payload;
    if (payload.volume <= 0) {
      payload.cogX *= Math.exp(-dt * 5);
      payload.cogZ *= Math.exp(-dt * 5);
      payload.stability = 1;
      return;
    }

    const acceleration = vehicle.body.velocity.clone().vsub(vehicle.lastVelocity).scale(1 / dt);
    const lateral = new THREE.Vector3(acceleration.x, 0, acceleration.z)
      .applyQuaternion(vehicle.visual.quaternion.clone().invert());
    payload.cogX = THREE.MathUtils.lerp(payload.cogX, -lateral.x * 0.022, 0.16);
    const tiltTarget = (vehicle.toolTilt - 0.5) * 0.72;
    payload.cogZ = THREE.MathUtils.lerp(payload.cogZ, tiltTarget - lateral.z * 0.018, 0.12);

    const cogMagnitude = Math.hypot(payload.cogX, payload.cogZ);
    const spillThreshold = vehicle.config.tool === 'bucket' ? 0.58 : 0.76;
    payload.stability = THREE.MathUtils.clamp(1 - cogMagnitude / spillThreshold, 0, 1);
    if (cogMagnitude > spillThreshold) {
      const excess = cogMagnitude - spillThreshold;
      const spillAmount = Math.min(
        payload.volume,
        payload.volume * dt * (0.35 + excess * 1.8),
      );
      const toolPosition = vehicle.toolMesh.getWorldPosition(new THREE.Vector3());
      this.terrain.depositArea(
        toolPosition.x,
        toolPosition.z,
        1.15,
        spillAmount,
        payload,
      );
    }

    const density = MATERIAL_PROPS[payload.material]?.density ?? 1500;
    const payloadMass = payload.volume * density;
    const forceScale = payloadMass * 9.82 * 0.04;
    vehicle.body.torque.x += payload.cogZ * forceScale;
    vehicle.body.torque.z -= payload.cogX * forceScale;
  }

  _applyToolInput(vehicle, input, dt) {
    vehicle.autoDumpCooldown = Math.max(0, vehicle.autoDumpCooldown - dt);
    if (input.KeyE) vehicle.toolLift = Math.min(1, vehicle.toolLift + dt * 0.8);
    if (input.KeyQ) vehicle.toolLift = Math.max(0, vehicle.toolLift - dt * 0.8);
    if (input.KeyC) vehicle.toolTilt = Math.min(1, vehicle.toolTilt + dt * 0.9);
    if (input.KeyZ) vehicle.toolTilt = Math.max(0, vehicle.toolTilt - dt * 0.9);

    if (vehicle.config.tool === 'blade') {
      vehicle.toolPivot.rotation.x = -0.18 + vehicle.toolLift * 0.58;
    } else if (vehicle.config.tool === 'bucket') {
      vehicle.toolPivot.rotation.x = -0.42 + vehicle.toolLift * 0.65;
      vehicle.toolMesh.rotation.z = -0.14 + vehicle.toolTilt * 0.7;
    } else {
      vehicle.toolPivot.rotation.x = -0.32 * vehicle.toolTilt;
    }

    const toolPosition = vehicle.toolMesh.getWorldPosition(new THREE.Vector3());
    const groundHeight = this.terrain.getSurfaceHeight(toolPosition.x, toolPosition.z);
    const toolDepth = THREE.MathUtils.clamp(groundHeight - toolPosition.y + 0.18, 0, 1);
    const toolIsLow = vehicle.toolLift < 0.35;
    const toolIsMoving = vehicle.speed > 0.28;
    if (toolIsLow && toolIsMoving && toolDepth > 0.08) {
      const cutAmount = dt * (vehicle.config.tool === 'bucket' ? 0.52 : 0.34) *
        Math.min(1.8, vehicle.speed) * toolDepth;
      this.terrain.cutArea(toolPosition.x, toolPosition.z, 1.15, cutAmount, vehicle.payload);
    }

    if (input.justPressed && input.justPressed.has('KeyF')) {
      const amount = vehicle.config.tool === 'bucket' ? 0.28 : 0.18;
      this.terrain.cutArea(toolPosition.x, toolPosition.z, 1.15, amount, vehicle.payload);
    }
    if (input.justPressed && input.justPressed.has('KeyR')) {
      this._depositAt(vehicle, 0.32);
    }

    const shouldAutoDump =
      (vehicle.config.tool === 'blade' && vehicle.toolLift > 0.86) ||
      (vehicle.config.tool === 'bucket' &&
        vehicle.toolLift > 0.84 && vehicle.toolTilt > 0.72) ||
      (vehicle.config.tool === 'bed' && vehicle.toolTilt > 0.78);
    if (shouldAutoDump && vehicle.autoDumpCooldown <= 0) {
      this._depositAt(vehicle, vehicle.config.tool === 'bed' ? 0.42 : 0.24);
      vehicle.autoDumpCooldown = 0.45;
    }
  }

  _depositAt(vehicle, amount) {
    const toolPosition = vehicle.toolMesh.getWorldPosition(new THREE.Vector3());
    this.terrain.depositArea(toolPosition.x, toolPosition.z, 1.15, amount, vehicle.payload);
  }

  _updatePile(vehicle) {
    const volume = vehicle.payload.volume;
    const count = Math.min(40, Math.ceil(volume * 3));
    vehicle.pileMesh.count = count;
    vehicle.pileMesh.visible = count > 0;
    if (count === 0) return;
    const color = {
      1: 0x8b6847,
      2: 0xd5bd87,
      3: 0xa06e4f,
      4: 0x88837c,
      5: 0x67686d,
    }[vehicle.payload.material] ?? 0x8b6847;
    vehicle.pileMesh.material.color.setHex(color);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < count; i += 1) {
      position.set(
        ((i * 5) % 5) * 0.22 - 0.44 + vehicle.payload.cogX * 0.5,
        0.14 + Math.floor(i / 5) * 0.18,
        ((i * 3) % 7) * 0.18 - 0.54 + vehicle.payload.cogZ * 0.5,
      );
      matrix.compose(position, quaternion, scale);
      vehicle.pileMesh.setMatrixAt(i, matrix);
    }
    vehicle.pileMesh.instanceMatrix.needsUpdate = true;
  }

  _updateVisual(vehicle) {
    const { body, visual, wheelVisuals, raycastVehicle } = vehicle;
    visual.position.set(body.position.x, body.position.y, body.position.z);
    visual.quaternion.copy(cannonToThreeQuaternion(body.quaternion));
    for (let i = 0; i < wheelVisuals.length; i += 1) {
      raycastVehicle.updateWheelTransform(i);
      const transform = raycastVehicle.wheelInfos[i].worldTransform;
      wheelVisuals[i].position.set(transform.position.x, transform.position.y, transform.position.z);
      wheelVisuals[i].quaternion.copy(cannonToThreeQuaternion(transform.quaternion));
    }
  }

  update(dt, input) {
    const selected = this.getSelectedVehicle();
    for (let i = 0; i < this.vehicles.length; i += 1) {
      const vehicle = this.vehicles[i];
      const isSelected = i === this.selectedIndex;
      let engineForce = 0;
      let steering = 0;
      let brake = 0;
      if (isSelected) {
        if (input.KeyW) engineForce = -vehicle.maxForce;
        if (input.KeyS) engineForce = vehicle.maxForce;
        if (input.KeyA) steering = 0.38;
        if (input.KeyD) steering = -0.38;
        if (input.Space) brake = 40;
      }
      const grip = this.terrain.getGripAt(vehicle.body.position.x, vehicle.body.position.z);
      const info = this.terrain.getSurfaceInfo(vehicle.body.position.x, vehicle.body.position.z);
      const mudPenalty = info.moisture > 0.45 && info.material === 3 ? 0.62 : 1;
      engineForce *= grip * mudPenalty;
      for (let wheel = 0; wheel < 4; wheel += 1) {
        vehicle.raycastVehicle.wheelInfos[wheel].frictionSlip = 1.25 + grip * 4.15;
        vehicle.raycastVehicle.applyEngineForce(engineForce, wheel);
        vehicle.raycastVehicle.setBrake(brake, wheel);
        if (wheel < 2) vehicle.raycastVehicle.setSteeringValue(steering, wheel);
      }
      vehicle.speed = vehicle.body.velocity.length();
      if (isSelected) {
        this._applyToolInput(vehicle, input, dt);
        this._updatePayloadDynamics(vehicle, dt);
        this._updatePile(vehicle);
      }
      this._updateVisual(vehicle);
      const density = MATERIAL_PROPS[vehicle.payload.material]?.density ?? 1500;
      const payloadMass = vehicle.payload.volume * density;
      const baseMass = vehicle.config.mass;
      vehicle.body.mass = baseMass + payloadMass;
      vehicle.body.updateMassProperties();
      const load = Math.min(1, vehicle.body.mass * 9.82 / 4 / 9000);
      for (let wheel = 0; wheel < 4; wheel += 1) {
        const wheelInfo = vehicle.raycastVehicle.wheelInfos[wheel];
        if (!wheelInfo.isInContact) continue;
        const wheelPosition = wheelInfo.worldTransform.position;
        this.terrain.compactAt(wheelPosition.x, wheelPosition.z, load * dt * 0.04);
      }
      vehicle.lastVelocity.copy(vehicle.body.velocity);
    }

    this.world.step(1 / 60, dt, 3);
    for (const vehicle of this.vehicles) this._updateVisual(vehicle);
    this._updatePile(selected);
  }
}
