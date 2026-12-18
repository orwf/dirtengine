import * as THREE from 'three';
import { MATERIAL_PROPS, MATERIALS } from '../sim/materials';
import { hash2, type TerrainCore } from '../sim/terrainCore';

const MAX_TERRAIN_CUBES = 128000;
const CHUNK_COLUMNS = 32;
const _tempColor = new THREE.Color();

const MATERIAL_LINEAR_RGB: Record<number, readonly [number, number, number]> = {};
for (const [idStr, props] of Object.entries(MATERIAL_PROPS)) {
  _tempColor.setHex(props.color);
  MATERIAL_LINEAR_RGB[Number(idStr)] = [_tempColor.r, _tempColor.g, _tempColor.b];
}

function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 1274126177) ^ Math.imul(z, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

export function createVoxelSoilTexture(maxAnisotropy = 4): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx = (y * size + x) * 4;
      const edgeDist = Math.min(x, y, size - 1 - x, size - 1 - y);
      // Crisp beveled rim shading so 10cm micro-cubes separate sharply under sun & shade
      const bevel = edgeDist < 5 ? 0.82 + (edgeDist / 5) * 0.18 : edgeDist < 9 ? 1.03 : 1.0;

      const coarse = hash2((x >> 3) & 15, (y >> 3) & 15);
      const medium = hash2((x >> 1) & 63, (y >> 1) & 63);
      const fine = hash2(x, y);
      const v = Math.min(255, Math.floor((198 + coarse * 26 + medium * 18 + fine * 11) * bevel));

      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = maxAnisotropy;
  texture.needsUpdate = true;
  return texture;
}

export class TerrainMeshView {
  public readonly core: TerrainCore;
  public readonly mesh: THREE.InstancedMesh;
  public readonly chunkMeshes: THREE.Object3D[];
  public readonly surroundMesh: THREE.Mesh;
  public readonly cubeTexture: THREE.CanvasTexture;

  constructor(scene: THREE.Scene, core: TerrainCore, maxAnisotropy = 4) {
    this.core = core;
    const cs = core.cellSize;
    const geometry = new THREE.BoxGeometry(cs, cs, cs);

    this.cubeTexture = createVoxelSoilTexture(maxAnisotropy);

    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: this.cubeTexture,
      bumpMap: this.cubeTexture,
      bumpScale: 0.04,
      roughness: 0.88,
      metalness: 0.04,
    });

    this.mesh = new THREE.InstancedMesh(geometry, material, MAX_TERRAIN_CUBES);
    this.chunkMeshes = [this.mesh];
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, _tempColor.setHex(0xffffff));
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    scene.add(this.mesh);

    const span = (core.size - 1) * core.cellSize;
    this.surroundMesh = this._createSurroundingTerrain(span);
    scene.add(this.surroundMesh);

    this.updateMesh();
  }

  private _getSurroundingHeight(wx: number, wz: number, activeSpan: number): number {
    const innerHalf = activeSpan / 2 - 0.1;
    const maxAxis = Math.max(Math.abs(wx), Math.abs(wz));
    if (maxAxis <= innerHalf) {
      return 0.02;
    }
    const edgeDist = maxAxis - innerHalf;
    const edgeHeight = this.core.getSurfaceHeightBilinear(
      Math.max(-activeSpan * 0.49, Math.min(activeSpan * 0.49, wx)),
      Math.max(-activeSpan * 0.49, Math.min(activeSpan * 0.49, wz)),
    );
    const gentleRoll = Math.sin(wx * 0.08) * Math.cos(wz * 0.08) * 0.65;
    const blend = Math.min(1, edgeDist / 16);
    // Keep outer apron cleanly seated at/below the quarry rim so the voxel pit reads solidly grounded
    return Math.max(0.15, edgeHeight - 0.35 - blend * 0.8 + blend * gentleRoll);
  }

  private _createSurroundingTerrain(activeSpan: number): THREE.Mesh {
    const outerRadius = 150;
    const innerHalf = activeSpan / 2 - 0.1;
    const segs = 96;
    const geo = new THREE.PlaneGeometry(outerRadius * 2, outerRadius * 2, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);

    for (let i = 0; i < pos.count; i += 1) {
      const wx = pos.getX(i);
      const wz = pos.getZ(i);
      const maxAxis = Math.max(Math.abs(wx), Math.abs(wz));
      const y = this._getSurroundingHeight(wx, wz, activeSpan);
      pos.setY(i, y);

      if (maxAxis <= innerHalf) {
        _tempColor.setHex(0x4b4744);
      } else {
        _tempColor.setHex(0x635444);
        const tint = 0.88 + hash2(Math.round(wx), Math.round(wz)) * 0.18;
        _tempColor.multiplyScalar(tint);
      }
      colors[i * 3] = _tempColor.r;
      colors[i * 3 + 1] = _tempColor.g;
      colors[i * 3 + 2] = _tempColor.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.02,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    return mesh;
  }

  public updateMesh(): void {
  if (!this.core.dirty) return;

  const size = this.core.size;
  const cs = this.core.cellSize;
  const halfCs = cs * 0.5;
  const halfGrid = (size - 1) * 0.5;
  const cols = this.core.columns;
  const matArr = this.mesh.instanceMatrix.array as Float32Array;
  const colArr = this.mesh.instanceColor!.array as Float32Array;
  const rockRgb = MATERIAL_LINEAR_RGB[MATERIALS.ROCK];

  // Real budget: never exceed what the InstancedMesh was allocated for.
  const capacity = Math.min(
    MAX_TERRAIN_CUBES,
    Math.floor(matArr.length / 16),
  );

  // Adaptive stack cap: on a dense grid (e.g. 720²), shrinking the per-column
  // stack lets more columns be visible before the global cap is hit.
  // On a 256² grid this stays at 42 (the original behaviour).
  const columnCount = size * size;
  const stackCap = Math.max(
    1,
    Math.min(42, Math.floor(capacity / Math.max(1, columnCount))),
  );

  let count = 0;
  let truncated = false;

  outer: for (let gz = 0; gz < size; gz += 1) {
    const wz = (gz - halfGrid) * cs;
    const rowOff = gz * size;

    for (let gx = 0; gx < size; gx += 1) {
      if (count >= capacity) {
        truncated = true;
        break outer;
      }

      const col = cols[rowOff + gx];
      const h = col.height;
      if (h <= 0.02) continue;

      const wx = (gx - halfGrid) * cs;

      let minNeighborH = h;
      if (gx > 0) minNeighborH = Math.min(minNeighborH, cols[rowOff + gx - 1].height);
      if (gx < size - 1) minNeighborH = Math.min(minNeighborH, cols[rowOff + gx + 1].height);
      if (gz > 0) minNeighborH = Math.min(minNeighborH, cols[rowOff - size + gx].height);
      if (gz < size - 1) minNeighborH = Math.min(minNeighborH, cols[rowOff + size + gx].height);
      if (gx === 0 || gx === size - 1 || gz === 0 || gz === size - 1) {
        minNeighborH = Math.min(minNeighborH, Math.max(0, h - cs * 2));
      }

      const moistureDarken = 1 - col.moisture * 0.36;
      const compactionShade = 1 - col.compaction * 0.16;

      if (h < cs * 0.96) {
        const sy = Math.max(0.18, h / cs);
        const mOff = count * 16;
        matArr[mOff] = 1;
        matArr[mOff + 1] = 0;
        matArr[mOff + 2] = 0;
        matArr[mOff + 3] = 0;
        matArr[mOff + 4] = 0;
        matArr[mOff + 5] = sy;
        matArr[mOff + 6] = 0;
        matArr[mOff + 7] = 0;
        matArr[mOff + 8] = 0;
        matArr[mOff + 9] = 0;
        matArr[mOff + 10] = 1;
        matArr[mOff + 11] = 0;
        matArr[mOff + 12] = wx;
        matArr[mOff + 13] = h * 0.5;
        matArr[mOff + 14] = wz;
        matArr[mOff + 15] = 1;

        const rgb = MATERIAL_LINEAR_RGB[col.material] ?? rockRgb;
        const mult = (0.9 + hash3(gx, 0, gz) * 0.16) * moistureDarken * compactionShade;
        const cOff = count * 3;
        colArr[cOff] = rgb[0] * mult;
        colArr[cOff + 1] = rgb[1] * mult;
        colArr[cOff + 2] = rgb[2] * mult;
        count += 1;
        continue;
      }

      const bottomVisibleY = Math.max(0, minNeighborH - cs * 0.12);
      const topCenterY = h - halfCs;
      let step = 0;

      while (count < capacity && step < stackCap) {
        const cy = topCenterY - step * cs;
        if (step > 0 && cy + halfCs <= bottomVisibleY) break;
        if (cy < -halfCs * 0.5) break;

        const mOff = count * 16;
        matArr[mOff] = 1;
        matArr[mOff + 1] = 0;
        matArr[mOff + 2] = 0;
        matArr[mOff + 3] = 0;
        matArr[mOff + 4] = 0;
        matArr[mOff + 5] = 1;
        matArr[mOff + 6] = 0;
        matArr[mOff + 7] = 0;
        matArr[mOff + 8] = 0;
        matArr[mOff + 9] = 0;
        matArr[mOff + 10] = 1;
        matArr[mOff + 11] = 0;
        matArr[mOff + 12] = wx;
        matArr[mOff + 13] = cy;
        matArr[mOff + 14] = wz;
        matArr[mOff + 15] = 1;

        const matId = step === 0 ? col.material : this.core.getMaterialAtHeight(col, cy);
        const rgb = MATERIAL_LINEAR_RGB[matId] ?? rockRgb;
        const layerLevel = Math.max(0, Math.round(cy / cs));
        const grain = 0.89 + hash3(gx, layerLevel, gz) * 0.17;
        const shade =
          step === 0 ? moistureDarken * compactionShade : 0.88 * (1 - col.moisture * 0.16);
        const mult = grain * shade;
        const cOff = count * 3;
        colArr[cOff] = rgb[0] * mult;
        colArr[cOff + 1] = rgb[1] * mult;
        colArr[cOff + 2] = rgb[2] * mult;

        count += 1;
        step += 1;
      }

      if (count >= capacity) {
        truncated = true;
        break outer;
      }
    }
  }

  this.mesh.count = count;
  this.mesh.instanceMatrix.needsUpdate = true;
  if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  this.core.dirty = false;

  if (truncated) {
    // One-time warning per session so it's visible in the console.
    if (!(this as unknown as { _warnedTruncation?: boolean })._warnedTruncation) {
      (this as unknown as { _warnedTruncation?: boolean })._warnedTruncation = true;
      console.warn(
        `[terrainMesh] updateMesh truncated at ${count}/${capacity} cubes ` +
        `(grid ${size}x${size}, stackCap ${stackCap}). ` +
        `Raise MAX_TERRAIN_CUBES or reduce TerrainCore size.`,
      );
    }
  }
}
  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.surroundMesh.geometry.dispose();
    (this.surroundMesh.material as THREE.Material).dispose();
    this.cubeTexture.dispose();
  }
}
