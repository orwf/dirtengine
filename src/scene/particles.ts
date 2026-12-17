import * as THREE from 'three';
import { MATERIAL_PROPS, type MaterialId } from '../sim/materials';
import type { TerrainCore } from '../sim/terrainCore';

const MAX_CLODS = 260;
const MAX_DUST = 140;

// Pre-allocated scratch math helpers (zero GC in render loop)
const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();

function createSoftDustTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
  grad.addColorStop(0.42, 'rgba(255, 255, 255, 0.36)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class SoilParticleSystem {
  public readonly mesh: THREE.InstancedMesh;
  public readonly dustPoints: THREE.Points;
  private readonly dustTexture: THREE.CanvasTexture;

  // Solid soil crumbs / sparks / water drops
  private readonly px = new Float32Array(MAX_CLODS);
  private readonly py = new Float32Array(MAX_CLODS);
  private readonly pz = new Float32Array(MAX_CLODS);
  private readonly vx = new Float32Array(MAX_CLODS);
  private readonly vy = new Float32Array(MAX_CLODS);
  private readonly vz = new Float32Array(MAX_CLODS);
  private readonly rx = new Float32Array(MAX_CLODS);
  private readonly ry = new Float32Array(MAX_CLODS);
  private readonly spin = new Float32Array(MAX_CLODS);
  private readonly baseSize = new Float32Array(MAX_CLODS);
  private readonly life = new Float32Array(MAX_CLODS);
  private readonly maxLife = new Float32Array(MAX_CLODS);
  private readonly kind = new Uint8Array(MAX_CLODS); // 0=clod crumb, 2=spark, 3=water
  private readonly cr = new Float32Array(MAX_CLODS);
  private readonly cg = new Float32Array(MAX_CLODS);
  private readonly cb = new Float32Array(MAX_CLODS);
  private cursor = 0;

  // Soft translucent billowing dust sprites (never opaque spheres)
  private readonly dustPos = new Float32Array(MAX_DUST * 3);
  private readonly dustColor = new Float32Array(MAX_DUST * 3);
  private readonly renderDustPos = new Float32Array(MAX_DUST * 3);
  private readonly renderDustColor = new Float32Array(MAX_DUST * 3);
  private readonly dustVel = new Float32Array(MAX_DUST * 3);
  private readonly dustLife = new Float32Array(MAX_DUST);
  private readonly dustMaxLife = new Float32Array(MAX_DUST);
  private dustCursor = 0;

  constructor(scene: THREE.Scene) {
    // Small angular rock/soil chip geometry (flattened at draw time so crumbs never read as spheres)
    const geometry = new THREE.DodecahedronGeometry(0.024, 0);
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.96,
      metalness: 0.02,
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, MAX_CLODS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;

    for (let i = 0; i < MAX_CLODS; i += 1) {
      this.mesh.setColorAt(i, _color.setHex(0x6d4f34));
    }
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
    scene.add(this.mesh);

    // Translucent soft dust haze via Points
    this.dustTexture = createSoftDustTexture();
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(this.renderDustPos, 3));
    dustGeo.setAttribute('color', new THREE.BufferAttribute(this.renderDustColor, 3));
    dustGeo.setDrawRange(0, 0);

    const dustMat = new THREE.PointsMaterial({
      size: 0.95,
      map: this.dustTexture,
      vertexColors: true,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.dustPoints = new THREE.Points(dustGeo, dustMat);
    this.dustPoints.frustumCulled = false;
    scene.add(this.dustPoints);
  }

  private _allocClod(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    size: number,
    maxLife: number,
    colorHex: number,
    particleKind: number,
  ): void {
    const idx = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_CLODS;

    this.px[idx] = x;
    this.py[idx] = y;
    this.pz[idx] = z;
    this.vx[idx] = vx;
    this.vy[idx] = vy;
    this.vz[idx] = vz;
    this.rx[idx] = Math.random() * Math.PI * 2;
    this.ry[idx] = Math.random() * Math.PI * 2;
    this.spin[idx] = (Math.random() - 0.5) * 12;
    this.baseSize[idx] = size;
    this.life[idx] = maxLife;
    this.maxLife[idx] = maxLife;
    this.kind[idx] = particleKind;

    _color.setHex(colorHex);
    const shade = particleKind === 2 ? 1 : 0.72 + Math.random() * 0.28;
    _color.multiplyScalar(shade);
    this.cr[idx] = _color.r;
    this.cg[idx] = _color.g;
    this.cb[idx] = _color.b;
  }

  private _allocDust(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxLife: number,
    colorHex: number,
  ): void {
    const idx = this.dustCursor;
    this.dustCursor = (this.dustCursor + 1) % MAX_DUST;
    const i3 = idx * 3;
    this.dustPos[i3] = x;
    this.dustPos[i3 + 1] = y;
    this.dustPos[i3 + 2] = z;
    this.dustVel[i3] = vx;
    this.dustVel[i3 + 1] = vy;
    this.dustVel[i3 + 2] = vz;
    this.dustLife[idx] = maxLife;
    this.dustMaxLife[idx] = maxLife;

    _color.setHex(colorHex).lerp(new THREE.Color(0x9b8569), 0.45);
    this.dustColor[i3] = _color.r;
    this.dustColor[i3 + 1] = _color.g;
    this.dustColor[i3 + 2] = _color.b;
  }

  public spawnDigBurst(
    x: number,
    y: number,
    z: number,
    material: MaterialId,
    intensity: number,
    forwardDir: { x: number; z: number },
    isRockStrike: boolean,
  ): void {
    const props = MATERIAL_PROPS[material];
    const clodCount = Math.min(6, Math.max(2, Math.round(2 + intensity * 4)));
    for (let i = 0; i < clodCount; i += 1) {
      const spreadX = (Math.random() - 0.5) * 1.8;
      const spreadZ = (Math.random() - 0.5) * 1.8;
      this._allocClod(
        x + (Math.random() - 0.5) * 1.15,
        y + 0.04 + Math.random() * 0.12,
        z + (Math.random() - 0.5) * 1.15,
        spreadX + forwardDir.x * (0.45 + Math.random() * 0.8),
        0.95 + Math.random() * (1.4 + intensity * 1.1),
        spreadZ + forwardDir.z * (0.45 + Math.random() * 0.8),
        0.65 + Math.random() * 0.75,
        0.38 + Math.random() * 0.32,
        props.color,
        0,
      );
    }

    // Soft translucent dust puff
    if (Math.random() < 0.6) {
      this._allocDust(
        x + (Math.random() - 0.5) * 1.1,
        y + 0.25,
        z + (Math.random() - 0.5) * 1.1,
        (Math.random() - 0.5) * 0.55,
        0.45 + Math.random() * 0.55,
        (Math.random() - 0.5) * 0.55,
        0.65 + Math.random() * 0.4,
        props.color,
      );
    }

    // Rock sparks when cutting teeth scrape bedrock
    if (isRockStrike) {
      for (let s = 0; s < 4; s += 1) {
        this._allocClod(
          x + (Math.random() - 0.5) * 0.6,
          y + 0.05,
          z + (Math.random() - 0.5) * 0.6,
          (Math.random() - 0.5) * 4.5,
          1.9 + Math.random() * 2.4,
          (Math.random() - 0.5) * 4.5,
          0.6,
          0.2 + Math.random() * 0.14,
          0xffb84d,
          2,
        );
      }
    }
  }

  public spawnDumpBurst(
    x: number,
    y: number,
    z: number,
    material: MaterialId,
    amount: number,
  ): void {
    const props = MATERIAL_PROPS[material];
    const count = Math.min(7, Math.max(2, Math.round(amount * 10)));
    for (let i = 0; i < count; i += 1) {
      this._allocClod(
        x + (Math.random() - 0.5) * 0.85,
        y + Math.random() * 0.16,
        z + (Math.random() - 0.5) * 0.85,
        (Math.random() - 0.5) * 1.0,
        -0.6 + Math.random() * 0.5,
        (Math.random() - 0.5) * 1.0,
        0.7 + Math.random() * 0.8,
        0.4 + Math.random() * 0.3,
        props.color,
        0,
      );
    }
    this._allocDust(
      x + (Math.random() - 0.5) * 0.6,
      y + 0.2,
      z + (Math.random() - 0.5) * 0.6,
      (Math.random() - 0.5) * 0.4,
      0.35 + Math.random() * 0.4,
      (Math.random() - 0.5) * 0.4,
      0.7,
      props.color,
    );
  }

  public spawnPourStream(
    x: number,
    y: number,
    z: number,
    vx: number,
    vz: number,
    material: MaterialId,
    amount: number,
  ): void {
    const props = MATERIAL_PROPS[material];
    const count = Math.min(4, Math.max(1, Math.round(amount * 26)));
    for (let i = 0; i < count; i += 1) {
      this._allocClod(
        x + (Math.random() - 0.5) * 0.55,
        y - 0.04 + Math.random() * 0.08,
        z + (Math.random() - 0.5) * 0.55,
        vx * 0.3 + (Math.random() - 0.5) * 0.45,
        -0.8 - Math.random() * 0.9,
        vz * 0.3 + (Math.random() - 0.5) * 0.45,
        0.55 + Math.random() * 0.65,
        0.35 + Math.random() * 0.24,
        props.color,
        0,
      );
    }
    if (Math.random() < 0.35) {
      this._allocDust(
        x + (Math.random() - 0.5) * 0.5,
        y - 0.15,
        z + (Math.random() - 0.5) * 0.5,
        (Math.random() - 0.5) * 0.35,
        0.2 + Math.random() * 0.3,
        (Math.random() - 0.5) * 0.35,
        0.55,
        props.color,
      );
    }
  }

  public spawnWheelSpray(
    x: number,
    y: number,
    z: number,
    material: MaterialId,
    moisture: number,
    waterDepth: number,
  ): void {
    const isWater = waterDepth > 0.015;
    const colorHex = isWater ? 0x90c6f0 : MATERIAL_PROPS[material].color;
    this._allocClod(
      x + (Math.random() - 0.5) * 0.32,
      y + 0.04,
      z + (Math.random() - 0.5) * 0.32,
      (Math.random() - 0.5) * 1.1,
      0.85 + Math.random() * 1.1,
      (Math.random() - 0.5) * 1.1,
      isWater ? 0.5 : 0.45 + moisture * 0.25,
      0.35 + Math.random() * 0.22,
      colorHex,
      isWater ? 3 : 0,
    );
  }

  public update(dt: number, terrain: TerrainCore): void {
    let writeCount = 0;
    for (let i = 0; i < MAX_CLODS; i += 1) {
      const rem = this.life[i];
      if (rem <= 0) continue;

      const nextLife = rem - dt;
      this.life[i] = nextLife;
      if (nextLife <= 0) continue;

      const pKind = this.kind[i];
      this.vy[i] -= 11.5 * dt;

      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;
      this.rx[i] += this.spin[i] * dt;
      this.ry[i] += this.spin[i] * 0.7 * dt;

      const groundY = terrain.getSurfaceHeightBilinear(this.px[i], this.pz[i]);
      if (this.py[i] < groundY + 0.025) {
        this.py[i] = groundY + 0.025;
        this.vy[i] = Math.abs(this.vy[i]) * 0.18;
        this.vx[i] *= 0.4;
        this.vz[i] *= 0.4;
        this.spin[i] *= 0.35;
      }

      const t = nextLife / this.maxLife[i];
      const s = this.baseSize[i] * Math.min(1, t * 2.2);

      _pos.set(this.px[i], this.py[i], this.pz[i]);
      _euler.set(this.rx[i], this.ry[i], 0);
      _quat.setFromEuler(_euler);
      if (pKind === 0) {
        // Flattened angular earth chip so crumbs never look like balls
        _scale.set(s * 1.25, s * 0.45, s * 0.9);
      } else {
        _scale.set(s, s, s);
      }
      _mat4.compose(_pos, _quat, _scale);

      this.mesh.setMatrixAt(writeCount, _mat4);
      _color.setRGB(this.cr[i], this.cg[i], this.cb[i]);
      this.mesh.setColorAt(writeCount, _color);
      writeCount += 1;
    }

    this.mesh.count = writeCount;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }

    // Update soft dust points (compact live entries into front of buffer for Points drawRange)
    let dustActive = 0;
    const posAttr = this.dustPoints.geometry.attributes.position as THREE.BufferAttribute;
    const colAttr = this.dustPoints.geometry.attributes.color as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    const colArr = colAttr.array as Float32Array;

    for (let i = 0; i < MAX_DUST; i += 1) {
      const rem = this.dustLife[i];
      if (rem <= 0) continue;
      const next = rem - dt;
      this.dustLife[i] = next;
      if (next <= 0) continue;

      const i3 = i * 3;
      this.dustVel[i3 + 1] += 0.15 * dt;
      this.dustVel[i3] *= Math.exp(-dt * 2.2);
      this.dustVel[i3 + 2] *= Math.exp(-dt * 2.2);

      this.dustPos[i3] += this.dustVel[i3] * dt;
      this.dustPos[i3 + 1] += this.dustVel[i3 + 1] * dt;
      this.dustPos[i3 + 2] += this.dustVel[i3 + 2] * dt;

      const d3 = dustActive * 3;
      posArr[d3] = this.dustPos[i3];
      posArr[d3 + 1] = this.dustPos[i3 + 1];
      posArr[d3 + 2] = this.dustPos[i3 + 2];
      colArr[d3] = this.dustColor[i3];
      colArr[d3 + 1] = this.dustColor[i3 + 1];
      colArr[d3 + 2] = this.dustColor[i3 + 2];
      dustActive += 1;
    }

    this.dustPoints.geometry.setDrawRange(0, dustActive);
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.dustPoints.geometry.dispose();
    (this.dustPoints.material as THREE.Material).dispose();
    this.dustTexture.dispose();
  }
}
