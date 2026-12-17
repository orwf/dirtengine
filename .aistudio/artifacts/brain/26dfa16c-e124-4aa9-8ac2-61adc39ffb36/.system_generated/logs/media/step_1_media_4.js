import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';
import { TerrainGrid } from './terrain.js';
import { WaterSystem } from './water.js';
import { VehicleSystem } from './vehicles.js';
import { WorldSave } from './worldSave.js';

const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x86b3d8);
scene.fog = new THREE.Fog(0x86b3d8, 38, 92);

function createSky() {
  const geometry = new THREE.SphereGeometry(110, 32, 18);
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      topColor: { value: new THREE.Color(0x4f89c1) },
      horizonColor: { value: new THREE.Color(0xb9d7e8) },
      bottomColor: { value: new THREE.Color(0xe6caa2) },
    },
    vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 horizonColor;
      uniform vec3 bottomColor;
      varying vec3 vWorldPosition;
      void main() {
        float h = normalize(vWorldPosition).y;
        float upper = smoothstep(0.0, 0.75, h);
        float lower = smoothstep(-0.35, 0.0, h);
        vec3 color = mix(horizonColor, topColor, upper);
        color = mix(bottomColor, color, lower);
        gl_FragColor = vec4(color, 1.0);
      }
    `,
  });
  scene.add(new THREE.Mesh(geometry, material));
}

createSky();

const camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.1, 180);
camera.position.set(12, 10, 16);

scene.add(new THREE.HemisphereLight(0xe3efff, 0x5d4a33, 1.8));
const sun = new THREE.DirectionalLight(0xfff1d2, 2.4);
sun.position.set(-18, 28, 12);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -32;
sun.shadow.camera.right = 32;
sun.shadow.camera.top = 32;
sun.shadow.camera.bottom = -32;
sun.shadow.camera.nefar = 1;
sun.shadow.camera.far = 72;
scene.add(sun);

const terrain = new TerrainGrid(scene, { size: 96, cellSize: 0.5 });
terrain.generate();
const water = new WaterSystem(scene, terrain);
const vehicles = new VehicleSystem(scene, terrain);
const worldSave = new WorldSave();

terrain.onChange = () => vehicles.rebuildTerrainCollider(terrain);

const status = document.getElementById('status');
const hud = {
  vehicle: document.getElementById('vehicle'),
  heap: document.getElementById('heap'),
  balance: document.getElementById('balance'),
  rain: document.getElementById('rain'),
  grip: document.getElementById('grip'),
  stability: document.getElementById('stability'),
};

const input = {
  KeyW: false,
  KeyA: false,
  KeyS: false,
  KeyD: false,
  KeyE: false,
  KeyQ: false,
  KeyC: false,
  KeyZ: false,
  Space: false,
  justPressed: new Set(),
};

const mouseButtons = { left: false, right: false };
const raycaster = new THREE.Raycaster();
const rayDirection = new THREE.Vector3();
const rayHit = new THREE.Vector3();

window.addEventListener('keydown', (event) => {
  if (event.code in input) input[event.code] = true;
  if (!event.repeat) input.justPressed.add(event.code);
  if (event.code === 'Digit1') vehicles.setSelected(0);
  if (event.code === 'Digit2') vehicles.setSelected(1);
  if (event.code === 'Digit3') vehicles.setSelected(2);
  if (event.code === 'KeyH') {
    water.rainEnabled = !water.rainEnabled;
    status.textContent = water.rainEnabled ? 'Rain enabled' : 'Rain disabled';
  }
  if (event.code === 'KeyP') {
    worldSave.save(terrain, water, vehicles);
    status.textContent = 'World saved';
  }
  if (event.code === 'KeyL') {
    const loaded = worldSave.load(terrain, water, vehicles);
    status.textContent = loaded ? 'World loaded' : 'No valid save found';
  }
  if (event.code === 'KeyK') {
    worldSave.clear();
    terrain.generate();
    water.clear();
    status.textContent = 'World reset';
  }
});

window.addEventListener('keyup', (event) => {
  if (event.code in input) input[event.code] = false;
});

canvas.addEventListener('click', () => {
  if (document.pointerLockElement !== canvas) canvas.requestPointerLock();
});

canvas.addEventListener('mousedown', (event) => {
  if (event.button === 0) mouseButtons.left = true;
  if (event.button === 2) mouseButtons.right = true;
});

window.addEventListener('mouseup', (event) => {
  if (event.button === 0) mouseButtons.left = false;
  if (event.button === 2) mouseButtons.right = false;
});

canvas.addEventListener('contextmenu', (event) => event.preventDefault());

let cameraYaw = 0;
let cameraPitch = 0.28;
document.addEventListener('mousemove', (event) => {
  if (document.pointerLockElement !== canvas) return;
  cameraYaw -= event.movementX * 0.002;
  cameraPitch = THREE.MathUtils.clamp(cameraPitch - event.movementY * 0.0015, -0.05, 0.9);
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.setSize(window.innerWidth, window.innerHeight);
});

window.addEventListener('beforeunload', () => {
  worldSave.save(terrain, water, vehicles);
});

const clock = new THREE.Clock();
let slumpAccumulator = 0;
let waterAccumulator = 0;
let colliderAccumulator = 0;
let saveAccumulator = 0;
let hudAccumulator = 0;

function updateCamera(dt) {
  const vehicle = vehicles.getSelectedVehicle();
  const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(vehicle.visual.quaternion);
  const target = new THREE.Vector3(
    vehicle.body.position.x,
    vehicle.body.position.y + 1,
    vehicle.body.position.z,
  );
  const yawOffset = new THREE.Vector3(
    Math.sin(cameraYaw),
    0,
    Math.cos(cameraYaw),
  );
  const desired = target.clone()
    .add(forward.multiplyScalar(-11))
    .add(yawOffset.multiplyScalar(2.5))
    .add(new THREE.Vector3(0, 5.5 + cameraPitch * 4, 0));
  camera.position.lerp(desired, 1 - Math.exp(-dt * 4));
  camera.lookAt(target);
}

function updateHud() {
  const selected = vehicles.getSelectedVehicle();
  const payload = selected.payload;
  const balance = terrain.getMassBalance([payload]);
  const surface = terrain.getSurfaceInfo(selected.body.position.x, selected.body.position.z);
  hud.vehicle.textContent = selected.name;
  hud.heap.textContent = payload.volume.toFixed(2);
  hud.balance.textContent = `${balance.total.toFixed(2)} / ${balance.initial.toFixed(2)}`;
  hud.rain.textContent = water.rainEnabled ? 'ON' : 'OFF';
  hud.grip.textContent = terrain.getGripAt(selected.body.position.x, selected.body.position.z).toFixed(2);
  hud.stability.textContent = `${Math.round(payload.stability * 100)}%`;
  document.getElementById('material').textContent =
    ['-', 'topsoil', 'sand', 'clay', 'gravel', 'rock'][surface.material];
  document.getElementById('moisture').textContent = `${Math.round(surface.moisture * 100)}%`;
}

function applyMouseTerrainEdit(dt) {
  if (!mouseButtons.left && !mouseButtons.right) return;
  camera.getWorldDirection(rayDirection);
  raycaster.set(camera.position, rayDirection);
  const intersections = raycaster.intersectObject(terrain.mesh, false);
  if (intersections.length === 0) return;
  rayHit.copy(intersections[0].point);
  const editAmount = dt * 0.42;
  if (mouseButtons.left) {
    terrain.cutArea(rayHit.x, rayHit.z, 1.35, editAmount);
  } else {
    terrain.depositArea(rayHit.x, rayHit.z, 1.35, editAmount);
  }
}

function animate() {
  const dt = Math.min(clock.getDelta(), 0.05);
  vehicles.update(dt, input);
  applyMouseTerrainEdit(dt);
  updateCamera(dt);

  slumpAccumulator += dt;
  if (slumpAccumulator > 0.42) {
    terrain.slump();
    slumpAccumulator = 0;
  }

  waterAccumulator += dt;
  if (waterAccumulator > 0.06) {
    water.update(waterAccumulator);
    waterAccumulator = 0;
  }

  colliderAccumulator += dt;
  if (colliderAccumulator > 0.55) {
    vehicles.rebuildTerrainCollider(terrain);
    colliderAccumulator = 0;
  }

  saveAccumulator += dt;
  if (saveAccumulator > 20) {
    worldSave.save(terrain, water, vehicles);
    saveAccumulator = 0;
  }

  terrain.updateMesh();
  water.updateMesh();
  renderer.render(scene, camera);

  hudAccumulator += dt;
  if (hudAccumulator > 0.25) {
    updateHud();
    hudAccumulator = 0;
  }

  input.justPressed.clear();
  requestAnimationFrame(animate);
}

const loaded = worldSave.load(terrain, water, vehicles);
if (loaded) status.textContent = 'Saved world loaded';
else status.textContent = 'World ready';

updateHud();
animate();
