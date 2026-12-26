import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { MATERIALS, MATERIAL_PROPS, type MaterialId } from '../sim/materials';
import { TerrainCore, clamp } from '../sim/terrainCore';
import { WaterCore } from '../sim/waterCore';
import { FixedSimulationClock, FIXED_SIMULATION_STEP_SECONDS } from '../sim/fixedClock';
import { WorldSave } from '../sim/worldSave';
import { HapticManager } from '../sim/haptics';
import { SoundEngine } from '../sim/audio';
import { DestructibleWorld } from '../sim/destructibles';
import { ContractManager, type ContractStatus } from '../sim/contracts';
import { TerrainMeshView } from './terrainMesh';
import { WaterMeshView } from './waterMesh';
import { SoilParticleSystem } from './particles';
import { DynamicVoxelSystem } from './voxelCubes';
import { SiteWorldMeshView } from './destructibleMesh';
import { VehicleSystem, type InputState, type VehicleTelemetry } from './vehicleSystem';
import { AircraftSystem } from './aircraftSystem';

export type GameState = 'title' | 'playing' | 'paused';
export type MouseEditMode = 'none' | 'dig' | 'pour';

export interface HudSnapshot {
  telemetry: VehicleTelemetry;
  selectedIndex: number;
  rainEnabled: boolean;
  muted: boolean;
  massTotal: number;
  massInitial: number;
  pointerLocked: boolean;
  brushMaterial: MaterialId;
  mouseEditMode: MouseEditMode;
  statusMessage: string | null;
  contracts: ContractStatus[];
  canDeployBridge: boolean;
  bridgeDeployed: boolean;
  lastSavedAt: number | null;
}

function detectSoftwareGl(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

const _camForward = new THREE.Vector3();
const _camTarget = new THREE.Vector3();
const _camDesired = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _rayHit = new THREE.Vector3();
const _ndc = new THREE.Vector2();
const COARSE_SIMULATION_INTERVAL = FIXED_SIMULATION_STEP_SECONDS * 5;
const MOVEMENT_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'KeyQ', 'KeyC', 'KeyZ', 'KeyB',
  'ShiftLeft', 'ShiftRight', 'Space',
]);

export class DirtworksEngine {
  public readonly isSoftwareGl: boolean;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly terrain: TerrainCore;
  public readonly water: WaterCore;
  public readonly destructibles: DestructibleWorld;
  public readonly contracts: ContractManager;
  public readonly terrainView: TerrainMeshView;
  public readonly waterView: WaterMeshView;
  public readonly siteView: SiteWorldMeshView;
  public readonly particles: SoilParticleSystem;
  public readonly dynamicCubes: DynamicVoxelSystem;
  public readonly haptics: HapticManager;
  public readonly sound: SoundEngine;
  public readonly vehicles: VehicleSystem;
  public readonly aircraft: AircraftSystem;
  public readonly worldSave: WorldSave;
  private aircraftCameraActive = false;

  private readonly container: HTMLElement;
  private readonly onHudUpdate: (snapshot: HudSnapshot) => void;
  private readonly onGameStateChange: (state: GameState) => void;
  private readonly onContextLostChange: (lost: boolean) => void;

  private gameState: GameState = 'title';
  private brushMaterial: MaterialId = MATERIALS.TOPSOIL;
  private mouseEditMode: MouseEditMode = 'none';
  private statusMessage: string | null = null;
  private statusTimer = 0;
  private lastSavedAt: number | null = null;
  private cachedContracts: ContractStatus[] = [];

  private cameraYaw = 0.42;
  private cameraPitch = 0.36;
  private cameraDistance = 14.5;
  private titleOrbitAngle = 0.4;
  private isOrbitDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private readonly input: InputState = {
    KeyW: false,
    KeyA: false,
    KeyS: false,
    KeyD: false,
    KeyE: false,
    KeyQ: false,
    KeyC: false,
    KeyZ: false,
    KeyB: false,
    ShiftLeft: false,
    ShiftRight: false,
    Space: false,
    justPressed: new Set(),
  };

  private readonly mouseButtons = { left: false, right: false };
  private pointerClientX = 0;
  private pointerClientY = 0;
  private readonly raycaster = new THREE.Raycaster();

  private frameId = 0;
  private disposed = false;
  private lastTimeMs = 0;
  private readonly simulationClock = new FixedSimulationClock();
  private slumpAcc = 0;
  private waterAcc = 0;
  private saveAcc = 0;
  private hudAcc = 0;
  private contractAcc = 0;
  private frameCount = 0;
  private _scheduledViaRaf = false;
  
  constructor(
    container: HTMLElement,
    callbacks: {
      onHudUpdate: (snapshot: HudSnapshot) => void;
      onGameStateChange: (state: GameState) => void;
      onContextLostChange: (lost: boolean) => void;
    },
  ) {
    this.container = container;
    this.onHudUpdate = callbacks.onHudUpdate;
    this.onGameStateChange = callbacks.onGameStateChange;
    this.onContextLostChange = callbacks.onContextLostChange;

    this.isSoftwareGl = detectSoftwareGl();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 0.6 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.dataset.testid = 'quarry-canvas';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xd8cab6);
    this.scene.fog = new THREE.FogExp2(0xd8cab6, 0.0046);

    if (!this.isSoftwareGl) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
    }

    this._createSkyDome();

    const aspect = (container.clientWidth || window.innerWidth) / (container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(56, aspect, 0.15, this.isSoftwareGl ? 105 : 380);
    this.camera.position.set(28, 18, 30);

    const hemi = new THREE.HemisphereLight(0xe5effa, 0x6b5338, this.isSoftwareGl ? 1.85 : 1.6);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff0d4, 2.4);
    sun.position.set(-34, 48, 26);
    sun.castShadow = !this.isSoftwareGl;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -48;
    sun.shadow.camera.right = 48;
    sun.shadow.camera.top = 48;
    sun.shadow.camera.bottom = -48;
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 115;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun);

    this.terrain = new TerrainCore({ size: 256, cellSize: 0.12 });
    this.terrain.generate();

    this.water = new WaterCore(this.terrain);
    this.water.seedRiver();

    this.destructibles = new DestructibleWorld();
    this.destructibles.generateQuarryStructures(this.terrain);
    this.contracts = new ContractManager();

    this.terrainView = new TerrainMeshView(
      this.scene,
      this.terrain,
      this.isSoftwareGl ? 1 : Math.min(8, this.renderer.capabilities.getMaxAnisotropy()),
    );
    this.waterView = new WaterMeshView(this.scene, this.water);
    this.siteView = new SiteWorldMeshView(
      this.scene,
      this.terrain,
      this.destructibles,
      this.terrainView.cubeTexture,
    );
    this.particles = new SoilParticleSystem(this.scene);
    this.dynamicCubes = new DynamicVoxelSystem(
      this.scene,
      this.terrain.cellSize,
      this.terrainView.cubeTexture,
    );
    this.haptics = new HapticManager();
    this.sound = new SoundEngine();
    this.vehicles = new VehicleSystem(
      this.scene,
      this.terrain,
      this.water,
      this.particles,
      this.haptics,
      this.sound,
      this.dynamicCubes,
      this.terrainView.cubeTexture,
    );
    this.aircraft = new AircraftSystem(this.scene, this.terrain);
    this.vehicles.setWorldContext({
      destructibles: this.destructibles,
      staticAnchors: this.siteView.staticAnchors,
      bridge: this.contracts.bridge,
    });
    this.worldSave = new WorldSave();

    this.terrain.onChange = () => this.vehicles.markColliderDirty();
    // NEW — check terrainCore.ts first. If onWaterWake receives world metres:
this.terrain.onWaterWake = (x0, z0, x1, z1) => {
  const a = this.terrain.worldToGrid(x0, z0);
  const b = this.terrain.worldToGrid(x1, z1);
  this.water.wakeRect(a.x, a.z, b.x, b.z);
};

    this.cachedContracts = this.contracts.evaluate(this.terrain, this.destructibles);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this._bindEvents();
    this._emitHud();
    void this._restoreSavedWorldAsync();

    (window as unknown as { render_game_to_text?: () => string }).render_game_to_text = () => {
      const sel = this.vehicles.getSelectedVehicle();
      return JSON.stringify({
        frame: this.frameCount,
        state: this.gameState,
        aircraft: { active: this.aircraftCameraActive, speed: Number(this.aircraft.airspeed.toFixed(1)), crashed: this.aircraft.crashed, debris: this.aircraft.debris.length },
        selected: sel.name,
        pos: [
          Number(sel.body.position.x.toFixed(2)),
          Number(sel.body.position.y.toFixed(2)),
          Number(sel.body.position.z.toFixed(2)),
        ],
        vel: [
          Number(sel.body.velocity.x.toFixed(2)),
          Number(sel.body.velocity.y.toFixed(2)),
          Number(sel.body.velocity.z.toFixed(2)),
        ],
        contacts: sel.raycastVehicle.wheelInfos.map((w) => w.isInContact),
        keyW: this.input.KeyW,
        droppedSimulationTime: Number(this.simulationClock.droppedSeconds.toFixed(3)),
        slipRatio: Number(sel.slipRatio.toFixed(2)),
        awd: sel.awd,
        diffLock: sel.diffLock,
        lowGear: sel.lowGear,
       // NEW
contracts: this.cachedContracts.map((c) => ({ id: c.id, p: Number(c.progress.toFixed(2)), done: c.completed })),
massKg: {
  terrain: Number(this.terrain.getTotalMassKg().toFixed(1)),
  voxels: Number(this.dynamicCubes.getTotalMassKg().toFixed(1)),
  total: Number(this._getMassTotalKg().toFixed(1)),
  initial: Number(this.terrain.getInitialMassKg().toFixed(1)),
},
});
    };

    this.lastTimeMs = performance.now();
    this._scheduleNextFrame();
  }

  private async _restoreSavedWorldAsync(): Promise<void> {
    const res = await this.worldSave.loadAsync({
      terrain: this.terrain,
      water: this.water,
      vehicles: this.vehicles,
      destructibles: this.destructibles,
      bridge: this.contracts.bridge,
    });
    if (this.disposed || !res.loaded) return;
    this.lastSavedAt = res.savedAt;
    this.terrainView.updateMesh();
    this.waterView.updateMesh();
    this.siteView.updateBlocks(this.destructibles);
    this.siteView.updateBridge(this.contracts.bridge);
    this.vehicles.rebuildTerrainCollider(true);
    this.vehicles.syncBridgeCollider();
    this.cachedContracts = this.contracts.evaluate(this.terrain, this.destructibles);
    this.showStatus('Saved quarry restored');
  }

  private _createSkyDome(): void {
    const geometry = new THREE.SphereGeometry(250, 28, 16);
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x5288bd) },
        horizonColor: { value: new THREE.Color(0xd8cab6) },
        bottomColor: { value: new THREE.Color(0xb8a082) },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        uniform vec3 bottomColor;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          vec3 col = mix(horizonColor, topColor, smoothstep(0.0, 0.72, h));
          col = mix(bottomColor, col, smoothstep(-0.3, 0.0, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.scene.add(new THREE.Mesh(geometry, material));
  }

  private _bindEvents(): void {
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('resize', this._onResize);
    window.addEventListener('blur', this._clearHeldInputs);
    document.addEventListener('visibilitychange', this._onVisibilityChange);
    document.addEventListener('pointerlockchange', this._onPointerLockChange);
    document.addEventListener('mousemove', this._onMouseMove);
    window.addEventListener('mouseup', this._onMouseUp);
    window.addEventListener('pagehide', this._onPageHide);

    const dom = this.renderer.domElement;
    dom.addEventListener('mousedown', this._onCanvasMouseDown);
    dom.addEventListener('wheel', this._onWheel, { passive: true });
    dom.addEventListener('contextmenu', this._onContextMenu);
    dom.addEventListener('webglcontextlost', this._onContextLost);
    dom.addEventListener('webglcontextrestored', this._onContextRestored);
  }

  private _unbindEvents(): void {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('blur', this._clearHeldInputs);
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    document.removeEventListener('pointerlockchange', this._onPointerLockChange);
    document.removeEventListener('mousemove', this._onMouseMove);
    window.removeEventListener('mouseup', this._onMouseUp);
    window.removeEventListener('pagehide', this._onPageHide);

    const dom = this.renderer.domElement;
    dom.removeEventListener('mousedown', this._onCanvasMouseDown);
   // NEW
dom.removeEventListener('wheel', this._onWheel, { passive: true } as EventListenerOptions);
    dom.removeEventListener('contextmenu', this._onContextMenu);
    dom.removeEventListener('webglcontextlost', this._onContextLost);
    dom.removeEventListener('webglcontextrestored', this._onContextRestored);
  }

  private _clearHeldInputs = (): void => {
    this.input.KeyW = false;
    this.input.KeyA = false;
    this.input.KeyS = false;
    this.input.KeyD = false;
    this.input.KeyE = false;
    this.input.KeyQ = false;
    this.input.KeyC = false;
    this.input.KeyZ = false;
    this.input.KeyB = false;
    this.input.ShiftLeft = false;
    this.input.ShiftRight = false;
    this.input.Space = false;
    this.mouseButtons.left = false;
    this.mouseButtons.right = false;
    this.isOrbitDragging = false;
  };

  private _onVisibilityChange = (): void => {
    if (document.hidden) this._clearHeldInputs();
  };

  private _onPointerLockChange = (): void => {
    this._emitHud();
  };

  private _onContextLost = (e: Event): void => {
    e.preventDefault();
    this.onContextLostChange(true);
  };

  private _onContextRestored = (): void => {
    this.onContextLostChange(false);
  };

  private _onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private _onPageHide = (): void => {
    void this.worldSave.saveAsync({
      terrain: this.terrain,
      water: this.water,
      vehicles: this.vehicles,
      destructibles: this.destructibles,
      bridge: this.contracts.bridge,
    });
  };

  private _onKeyDown = (e: KeyboardEvent): void => {
    if (this.gameState === 'title') {
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        this.startGame();
      }
      return;
    }

    if (e.code === 'Escape') {
      e.preventDefault();
      if (this.gameState === 'playing') {
        this.setGameState('paused');
      } else if (this.gameState === 'paused') {
        this.setGameState('playing');
      }
      return;
    }

    if (this.gameState !== 'playing') return;

    this.sound.ensureStarted();

    if (MOVEMENT_KEYS.has(e.code)) {
  if (e.code === 'Space') e.preventDefault();
  (this.input as unknown as Record<string, boolean>)[e.code] = true;
}
    if (!e.repeat) {
      this.input.justPressed.add(e.code);
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        this.toggleLowGear();
      }
    }

    if (e.code === 'Digit1') this.selectVehicle(0);
    if (e.code === 'Digit2') this.selectVehicle(1);
    if (e.code === 'Digit3') this.selectVehicle(2);
    if (e.code === 'Digit4') {
      this.aircraftCameraActive = !this.aircraftCameraActive;
      this.showStatus(this.aircraftCameraActive ? 'Aircraft test mode — 4 to return to vehicle' : 'Vehicle mode');
    }
    if (e.code === 'KeyF') this.toggleAwd();
    if (e.code === 'KeyG') this.toggleDiffLock();
    if (e.code === 'KeyV') this.toggleWinch();
    if (e.code === 'KeyX') this.deployBridge();
    if (e.code === 'KeyH') this.toggleRain();
    if (e.code === 'KeyM') this.toggleMute();
    if (e.code === 'KeyP') void this.saveWorld();
    if (e.code === 'KeyL') void this.loadWorld();
   // NEW
if (e.code === 'KeyK') void this.resetWorld();
if (e.code === 'KeyO') {
  if (document.pointerLockElement === this.renderer.domElement) {
    document.exitPointerLock?.();
  } else {
    this.renderer.domElement.requestPointerLock?.();
  }
}
  };

  private _onKeyUp = (e: KeyboardEvent): void => {
   if (MOVEMENT_KEYS.has(e.code)) {
  (this.input as unknown as Record<string, boolean>)[e.code] = false;
}
  };

  private _onCanvasMouseDown = (e: MouseEvent): void => {
    if (this.gameState !== 'playing') return;
    this.sound.ensureStarted();
    this.pointerClientX = e.clientX;
    this.pointerClientY = e.clientY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    if (e.button === 0) {
      this.mouseButtons.left = true;
      if (this.mouseEditMode === 'none' && !e.shiftKey) {
        this.isOrbitDragging = true;
      }
    } else if (e.button === 2) {
      this.mouseButtons.right = true;
    }
  };

  private _onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.mouseButtons.left = false;
      this.isOrbitDragging = false;
    }
    if (e.button === 2) {
      this.mouseButtons.right = false;
    }
  };

  private _onMouseMove = (e: MouseEvent): void => {
    this.pointerClientX = e.clientX;
    this.pointerClientY = e.clientY;

    if (this.gameState !== 'playing') return;

    if (document.pointerLockElement === this.renderer.domElement) {
      this.cameraYaw -= e.movementX * 0.0024;
      this.cameraPitch = clamp(this.cameraPitch - e.movementY * 0.0018, 0.05, 0.95);
    } else if (this.isOrbitDragging) {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.cameraYaw -= dx * 0.0045;
      this.cameraPitch = clamp(this.cameraPitch + dy * 0.0032, 0.05, 0.95);
    }
  };

  private _onWheel = (e: WheelEvent): void => {
    if (this.gameState !== 'playing') return;
    this.cameraDistance = clamp(this.cameraDistance + e.deltaY * 0.008, 7.5, 48);
  };

  private _onResize = (): void => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.isSoftwareGl ? 0.6 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
  };

  public showStatus(msg: string): void {
    this.statusMessage = msg;
    this.statusTimer = 2.6;
    this._emitHud();
  }

  public startGame(): void {
    this.sound.ensureStarted();
    this.setGameState('playing');
  }

  public setGameState(state: GameState): void {
    this.gameState = state;
    document.body.dataset.state = state;
    this._clearHeldInputs();
    if (state !== 'playing') {
      if (document.pointerLockElement) {
        document.exitPointerLock?.();
      }
      this.sound.suspend();
    } else {
      this.sound.resume();
    }
    this.onGameStateChange(state);
    this._emitHud();
  }

  public selectVehicle(index: number): void {
    this.vehicles.setSelected(index);
    this.showStatus(`Operating ${this.vehicles.getSelectedVehicle().name}`);
    this._emitHud();
  }

  public toggleAwd(): void {
    const v = this.vehicles.getSelectedVehicle();
    if (v.config.isTracked) {
      this.showStatus('Tracked drivetrain locked on');
      return;
    }
    const on = this.vehicles.toggleAwd();
    this.showStatus(on ? `${v.name}: AWD Engaged` : `${v.name}: RWD (2WD)`);
    this._emitHud();
  }

  public toggleDiffLock(): void {
    const v = this.vehicles.getSelectedVehicle();
    if (v.config.isTracked) {
      this.showStatus('Tracks locked');
      return;
    }
    const on = this.vehicles.toggleDiffLock();
    this.showStatus(on ? `${v.name}: Diff-Lock Engaged` : `${v.name}: Open Diff`);
    this._emitHud();
  }

  public toggleLowGear(): void {
    const v = this.vehicles.getSelectedVehicle();
    const on = this.vehicles.toggleLowGear();
    this.showStatus(on ? `${v.name}: Low Gear (High Torque)` : `${v.name}: Auto Drive`);
    this._emitHud();
  }

  public toggleWinch(): void {
    const res = this.vehicles.toggleWinch();
    if (res.connected) {
      this.showStatus(`Winch hooked to ${res.label} — hold [B] to reel`);
    } else if (this.vehicles.getSelectedVehicle().winchAnchorId === null) {
      this.showStatus('Winch detached (or no anchor within 18m)');
    }
    this._emitHud();
  }

  public deployBridge(): void {
    const v = this.vehicles.getSelectedVehicle();
    if (this.contracts.bridge.deployed) {
      this.showStatus('River bridge already deployed');
      return;
    }
    if (!this.contracts.canDeployBridge(v.body.position.x, v.body.position.z, this.destructibles)) {
      this.showStatus('Clear the concrete ford barrier & pull near river ford (-9, -6) first');
      return;
    }
    this.contracts.deployBridge(this.terrain);
    this.siteView.updateBridge(this.contracts.bridge);
    this.vehicles.syncBridgeCollider();
    this.cachedContracts = this.contracts.evaluate(this.terrain, this.destructibles);
    this.sound.playDumpThud(0.8);
    this.showStatus('Steel river bridge slab deployed');
    this._emitHud();
  }

  public toggleRain(): void {
    this.water.rainEnabled = !this.water.rainEnabled;
    this.showStatus(this.water.rainEnabled ? 'Rain active — pooling into channels' : 'Rain stopped');
  }

  public toggleMute(): void {
    this.sound.ensureStarted();
    this.sound.setMuted(!this.sound.isMuted());
    this._emitHud();
  }

  public setMouseEditMode(mode: MouseEditMode): void {
    this.mouseEditMode = mode;
    this._emitHud();
  }

  public setBrushMaterial(material: MaterialId): void {
    this.brushMaterial = material;
    this._emitHud();
  }

  public async saveWorld(): Promise<void> {
    const savedAt = await this.worldSave.saveAsync({
      terrain: this.terrain,
      water: this.water,
      vehicles: this.vehicles,
      destructibles: this.destructibles,
      bridge: this.contracts.bridge,
    });
    if (!this.disposed) {
      this.lastSavedAt = savedAt;
      this.showStatus('Quarry saved');
    }
  }

  public async loadWorld(): Promise<void> {
    const res = await this.worldSave.loadAsync({
      terrain: this.terrain,
      water: this.water,
      vehicles: this.vehicles,
      destructibles: this.destructibles,
      bridge: this.contracts.bridge,
    });
    if (this.disposed) return;
    if (res.loaded) {
      this.lastSavedAt = res.savedAt;
      this.terrainView.updateMesh();
      this.waterView.updateMesh();
      this.siteView.updateBlocks(this.destructibles);
      this.siteView.updateBridge(this.contracts.bridge);
      this.vehicles.rebuildTerrainCollider(true);
      this.vehicles.syncBridgeCollider();
      this.cachedContracts = this.contracts.evaluate(this.terrain, this.destructibles);
      this.showStatus('Saved quarry loaded');
    } else {
      this.showStatus('No saved quarry found');
    }
  }

  public async resetWorld(): Promise<void> {
    await this.worldSave.clearAsync();
    if (this.disposed) return;
    this.lastSavedAt = null;
    this.dynamicCubes.clear();
    this.terrain.generate();
    this.water.clear();
    this.water.seedRiver();
    this.destructibles.generateQuarryStructures(this.terrain);
    this.contracts.reset();
    this.siteView.rebuildAnchorHeights(this.terrain);
    this.siteView.updateBlocks(this.destructibles);
    this.siteView.updateBridge(this.contracts.bridge);
    this.vehicles.resetVehicles();
    this.vehicles.syncBridgeCollider();
    this.terrainView.updateMesh();
    this.waterView.updateMesh();
    this.cachedContracts = this.contracts.evaluate(this.terrain, this.destructibles);
    this.showStatus('Quarry terrain reset');
  }

  private _applyMouseTerrainEdit(dt: number): void {
    const pointerLocked = document.pointerLockElement === this.renderer.domElement;
    const activeDig =
      (this.mouseEditMode === 'dig' && this.mouseButtons.left) ||
      (pointerLocked && this.mouseButtons.left);
    const activePour =
      (this.mouseEditMode === 'pour' && this.mouseButtons.left) ||
      this.mouseButtons.right;

    if (!activeDig && !activePour) return;

    if (pointerLocked) {
      this.camera.getWorldDirection(_rayDir);
      this.raycaster.set(this.camera.position, _rayDir);
    } else {
      const rect = this.renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      _ndc.x = ((this.pointerClientX - rect.left) / rect.width) * 2 - 1;
      _ndc.y = -((this.pointerClientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(_ndc, this.camera);
    }

    const hits = this.raycaster.intersectObjects(this.terrainView.chunkMeshes, false);
    if (hits.length === 0) return;

    _rayHit.copy(hits[0].point);
    const amount = dt * 0.52 * this.terrain.cellArea;

    if (activeDig) {
      const res = this.terrain.cutArea(_rayHit.x, _rayHit.z, 1.35, amount);
      if (res.removed > 0) {
        this.particles.spawnDigBurst(
          _rayHit.x,
          _rayHit.y,
          _rayHit.z,
          res.material,
          0.45,
          { x: 0, z: 0 },
          false,
        );
      }
    } else if (activePour) {
      if (this.terrain.toolHeap.volume > 0.01) {
        this.terrain.depositArea(_rayHit.x, _rayHit.z, 1.35, amount, this.terrain.toolHeap);
        this.particles.spawnDumpBurst(_rayHit.x, _rayHit.y + 0.3, _rayHit.z, this.terrain.toolHeap.material, amount);
      } else {
        this.terrain.depositArea(_rayHit.x, _rayHit.z, 1.35, amount, null, this.brushMaterial);
        this.particles.spawnDumpBurst(_rayHit.x, _rayHit.y + 0.3, _rayHit.z, this.brushMaterial, amount);
      }
    }
  }

  private _updateCamera(dt: number): void {
    if (this.gameState === 'title') {
      this.titleOrbitAngle += dt * 0.12;
      const r = 35.0;
      const cx = Math.cos(this.titleOrbitAngle) * r;
      const cz = Math.sin(this.titleOrbitAngle) * r;
      this.camera.position.set(cx, 19.5, cz);
      this.camera.lookAt(0, 2.2, -4.0);
      return;
    }

    if (this.aircraftCameraActive) {
      _camForward.copy(this.aircraft.forward);
      _camForward.y = 0;
      if (_camForward.lengthSq() > 1e-6) _camForward.normalize();
      const aircraftYaw = Math.atan2(_camForward.x, _camForward.z) + this.cameraYaw;
      const aircraftHoriz = Math.cos(this.cameraPitch) * this.cameraDistance;
      const aircraftHeight = 1.4 + Math.sin(this.cameraPitch) * this.cameraDistance;
      this.aircraft.getCameraTarget(_camTarget);
      _camDesired.set(
        _camTarget.x - Math.sin(aircraftYaw) * aircraftHoriz,
        _camTarget.y + aircraftHeight,
        _camTarget.z - Math.cos(aircraftYaw) * aircraftHoriz,
      );
      const aircraftGround = this.terrain.getSurfaceHeightBilinear(_camDesired.x, _camDesired.z) + 1.4;
      if (_camDesired.y < aircraftGround) _camDesired.y = aircraftGround;
      const aircraftAlpha = 1 - Math.exp(-dt * 4.5);
      this.camera.position.lerp(_camDesired, aircraftAlpha);
      this.camera.lookAt(_camTarget);
      return;
    }

    const v = this.vehicles.getSelectedVehicle();
    _camForward.set(0, 0, -1).applyQuaternion(v.visual.quaternion);
    _camForward.y = 0;
    if (_camForward.lengthSq() > 1e-6) _camForward.normalize();

    const baseYaw = Math.atan2(_camForward.x, _camForward.z) + this.cameraYaw;
    const horizDist = Math.cos(this.cameraPitch) * this.cameraDistance;
    const vertHeight = 1.6 + Math.sin(this.cameraPitch) * this.cameraDistance;

    _camTarget.set(v.body.position.x, v.body.position.y + 1.05, v.body.position.z);
    _camDesired.set(
      _camTarget.x - Math.sin(baseYaw) * horizDist,
      _camTarget.y + vertHeight,
      _camTarget.z - Math.cos(baseYaw) * horizDist,
    );

    const minGround = this.terrain.getSurfaceHeightBilinear(_camDesired.x, _camDesired.z) + 1.4;
    if (_camDesired.y < minGround) _camDesired.y = minGround;

    const alpha = 1 - Math.exp(-dt * 6.5);
    this.camera.position.lerp(_camDesired, alpha);
    this.camera.lookAt(_camTarget);

    const trauma = this.vehicles.lastShakeTrauma;
    if (trauma > 0.01) {
      const mag = trauma * trauma * 0.14;
      this.camera.position.x += (Math.random() - 0.5) * mag;
      this.camera.position.y += (Math.random() - 0.5) * mag;
    }
  }

  private _emitHud(): void {
    const tel = this.vehicles.getSelectedTelemetry();
    const selV = this.vehicles.getSelectedVehicle();
    const balance = this.terrain.getMassBalance(this.vehicles.vehicles.map((v) => v.payload));
    const canDeployBridge = this.contracts.canDeployBridge(
      selV.body.position.x,
      selV.body.position.z,
      this.destructibles,
    );

    this.onHudUpdate({
      telemetry: tel,
      selectedIndex: this.vehicles.selectedIndex,
      rainEnabled: this.water.rainEnabled,
      muted: this.sound.isMuted(),
massTotal: this._getMassTotalKg(),
massInitial: this.terrain.getInitialMassKg(),
      pointerLocked: document.pointerLockElement === this.renderer.domElement,
      brushMaterial: this.brushMaterial,
      mouseEditMode: this.mouseEditMode,
      statusMessage: this.statusMessage,
      contracts: this.cachedContracts,
      canDeployBridge,
      bridgeDeployed: this.contracts.bridge.deployed,
      lastSavedAt: this.lastSavedAt,
    });
  }
private _getMassTotalKg(): number {
  const payloadKg = this.vehicles.vehicles.reduce(
    (sum, v) => sum + v.carriedTray.getTotalMassKg(),
    0,
  );
  const heap = this.terrain.toolHeap;
  const heapKg = heap.volume * (MATERIAL_PROPS[heap.material]?.density ?? 0);
  return (
    this.terrain.getTotalMassKg() +
    this.destructibles.getTotalMassKg() +
    this.dynamicCubes.getTotalMassKg() +
    payloadKg +
    heapKg
  );
}
  private _tick = (): void => {
    if (this.disposed) return;
    this.frameCount += 1;

    const nowMs = performance.now();
    const rawDt = (nowMs - this.lastTimeMs) / 1000;
    this.lastTimeMs = nowMs;
    const frameDt = clamp(rawDt, 0, 0.05);

    const simActive = this.gameState === 'playing';

    if (simActive) {
      const steps = this.simulationClock.advance(rawDt);
      for (let step = 0; step < steps; step += 1) {
        if (this.aircraftCameraActive) this.aircraft.update(FIXED_SIMULATION_STEP_SECONDS, this.input);
        else this.vehicles.update(FIXED_SIMULATION_STEP_SECONDS, this.input, true);
        if (step === 0) this.input.justPressed.clear();

        if (this.dynamicCubes.update(FIXED_SIMULATION_STEP_SECONDS, this.terrain, this.vehicles.vehicles)) {
          this.vehicles.markColliderDirty();
        }
        this._applyMouseTerrainEdit(FIXED_SIMULATION_STEP_SECONDS);
        this.particles.update(FIXED_SIMULATION_STEP_SECONDS, this.terrain);

        this.slumpAcc += FIXED_SIMULATION_STEP_SECONDS;
        if (this.slumpAcc >= COARSE_SIMULATION_INTERVAL) {
          this.terrain.slump();
          this.slumpAcc -= COARSE_SIMULATION_INTERVAL;
        }

        this.waterAcc += FIXED_SIMULATION_STEP_SECONDS;
        if (this.waterAcc >= COARSE_SIMULATION_INTERVAL) {
          this.water.update(COARSE_SIMULATION_INTERVAL);
          this.waterAcc -= COARSE_SIMULATION_INTERVAL;
        }

        this.waterView.updateRainVisual(FIXED_SIMULATION_STEP_SECONDS);

        this.contractAcc += FIXED_SIMULATION_STEP_SECONDS;
        if (this.contractAcc >= 0.45) {
          this.cachedContracts = this.contracts.evaluate(this.terrain, this.destructibles);
          this.contractAcc -= 0.45;
        }

       this.saveAcc += FIXED_SIMULATION_STEP_SECONDS;
if (this.saveAcc >= 20) {
  this.saveAcc = 0;
  const run = () => void this.saveWorld();
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(run, { timeout: 1500 });
  } else {
    setTimeout(run, 0);
  }
}
      }
    } else {
  this.simulationClock.reset();
  if (this.gameState !== 'paused') {
    if (!this.aircraftCameraActive) this.vehicles.update(FIXED_SIMULATION_STEP_SECONDS, this.input, false);
  }
  this.input.justPressed.clear();
}

    if (this.statusTimer > 0) {
      this.statusTimer -= frameDt;
      if (this.statusTimer <= 0) {
        this.statusMessage = null;
        this._emitHud();
      }
    }

    this._updateCamera(frameDt);
    this.terrainView.updateMesh();
    this.waterView.updateMesh();
    this.siteView.updateBlocks(this.destructibles);
    this.siteView.updateBridge(this.contracts.bridge);
    const winchLine = this.vehicles.getSelectedWinchLine();
    this.siteView.updateWinchLine(winchLine.active, winchLine.hookPos, winchLine.anchorPos);

    if (this.gameState !== 'paused') {
      this.renderer.render(this.scene, this.camera);
    }

    this.hudAcc += frameDt;
    const hudInterval = this.isSoftwareGl ? 0.14 : 0.1;
    if (this.hudAcc >= hudInterval) {
      this._emitHud();
      this.hudAcc = 0;
    }

    this._scheduleNextFrame();
  };

  private _scheduleNextFrame(): void {
    if (this.disposed) return;
    if (this.isSoftwareGl) {
      if (this.gameState === 'paused') {
        this.frameId = window.setTimeout(this._tick, 120);
      } else {
        this._afterDraw(this._tick);
      }
    } else {
  this._scheduledViaRaf = true;
  this.frameId = requestAnimationFrame(this._tick);
}
  }

  private _afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 90);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
if (!sync) {
  this.frameId = window.setTimeout(cb, 65);
  return;
}
gl.flush();
    let polls = 0;
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      polls += 1;
      const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (state === gl.UNSIGNALED && polls < 80) {
        this.frameId = window.setTimeout(poll, 25);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 65);
      }
    };
    this.frameId = window.setTimeout(poll, 20);
  }

  public dispose(): void {
   this.disposed = true;
if (this._scheduledViaRaf) cancelAnimationFrame(this.frameId);
else clearTimeout(this.frameId);
    this._unbindEvents();
    this.sound.dispose();
    this.terrainView.dispose();
    this.waterView.dispose();
    this.siteView.dispose();
    this.particles.dispose();
    this.dynamicCubes.dispose();
this.vehicles.dispose();
this.scene.traverse((obj) => {
  if (obj instanceof THREE.Mesh) {
    obj.geometry?.dispose();
    const m = obj.material;
    if (Array.isArray(m)) m.forEach((x) => x.dispose());
    else m?.dispose();
  }
});
this.scene.environment?.dispose?.();
this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
    delete (window as unknown as { render_game_to_text?: () => string }).render_game_to_text;
  }
}
