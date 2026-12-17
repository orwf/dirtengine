import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';

export const MATERIALS = {
  TOPSOIL: 1,
  SAND: 2,
  CLAY: 3,
  GRAVEL: 4,
  ROCK: 5,
};

export const MATERIAL_PROPS = {
  [MATERIALS.TOPSOIL]: { name: 'topsoil', color: 0x8b6847, angle: 0.64, grip: 0.72, dig: 0.55, density: 1350 },
  [MATERIALS.SAND]: { name: 'sand', color: 0xd5bd87, angle: 0.56, grip: 0.62, dig: 0.42, density: 1600 },
  [MATERIALS.CLAY]: { name: 'clay', color: 0xa06e4f, angle: 0.92, grip: 0.70, dig: 1.35, density: 1900 },
  [MATERIALS.GRAVEL]: { name: 'gravel', color: 0x88837c, angle: 0.72, grip: 0.78, dig: 0.72, density: 1800 },
  [MATERIALS.ROCK]: { name: 'rock', color: 0x67686d, angle: 1.18, grip: 0.92, dig: 2.40, density: 2600 },
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function hash2(x, z) {
  let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function smoothNoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return THREE.MathUtils.lerp(
    THREE.MathUtils.lerp(a, b, ux),
    THREE.MathUtils.lerp(c, d, ux),
    uz,
  );
}

function fbm(x, z) {
  let value = 0;
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  for (let octave = 0; octave < 4; octave += 1) {
    value += smoothNoise(x * frequency, z * frequency) * amplitude;
    sum += amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }
  return value / sum;
}

export class TerrainGrid {
  constructor(scene, options = {}) {
    this.scene = scene;
    this.size = options.size ?? 48;
    this.cellSize = options.cellSize ?? 1;
    this.columns = new Array(this.size * this.size);
    this.dirty = true;
    this.onChange = null;
    this.toolHeap = { volume: 0, material: MATERIALS.TOPSOIL, capacity: 8 };
    this.initialVolume = 0;
    this._batchEdit = false;
    this.mesh = null;
    this._createMesh();
  }

  _createMesh() {
    const worldSize = this.size * this.cellSize;
    const geometry = new THREE.PlaneGeometry(worldSize, worldSize, this.size - 1, this.size - 1);
    geometry.rotateX(-Math.PI / 2);
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: this._createGroundTexture(),
      bumpMap: this._createGroundTexture(),
      bumpScale: 0.09,
      roughness: 0.92,
      metalness: 0.03,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.scene.add(this.mesh);
  }

  _createGroundTexture() {
    const width = 128;
    const height = 128;
    const data = new Uint8Array(width * height * 4);
    for (let z = 0; z < height; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = (z * width + x) * 4;
        const coarse = hash2(x >> 3, z >> 3);
        const fine = hash2(x, z);
        const value = Math.floor(154 + coarse * 42 + fine * 18);
        data[index] = value;
        data[index + 1] = value;
        data[index + 2] = value;
        data[index + 3] = 255;
      }
    }
    const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(18, 18);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  }

  _index(x, z) {
    return z * this.size + x;
  }

  _worldToGrid(worldX, worldZ) {
    return {
      x: clamp(Math.floor(worldX / this.cellSize + this.size / 2), 0, this.size - 1),
      z: clamp(Math.floor(worldZ / this.cellSize + this.size / 2), 0, this.size - 1),
    };
  }

  _gridToWorld(x, z) {
    return {
      x: (x - this.size / 2 + 0.5) * this.cellSize,
      z: (z - this.size / 2 + 0.5) * this.cellSize,
    };
  }

  _createColumn(material, height, compaction = 0, moisture = 0) {
    const volume = height * this.cellSize * this.cellSize;
    const compactedHeight = volume / (this.cellSize * this.cellSize) *
      (1 - compaction * 0.18);
    return {
      material,
      height: compactedHeight,
      volume,
      compaction,
      moisture,
      layers: [{ material, thickness: height }],
    };
  }

  _heightFromVolume(column) {
    return column.volume / (this.cellSize * this.cellSize) *
      (1 - column.compaction * 0.18);
  }

  generate() {
    for (let z = 0; z < this.size; z += 1) {
      for (let x = 0; x < this.size; x += 1) {
        const nx = x / this.size;
        const nz = z / this.size;
        const ridge = fbm(nx * 5.2, nz * 5.2);
        const detail = smoothNoise(nx * 18, nz * 18);
        const height = 2.2 + ridge * 2.8 + detail * 0.35;
        let material = MATERIALS.TOPSOIL;
        if (height > 4.5) material = MATERIALS.ROCK;
        else if (height > 4.0) material = MATERIALS.GRAVEL;
        else if (height < 2.7) material = MATERIALS.SAND;
        else if (detail > 0.69) material = MATERIALS.CLAY;
        const moisture = 0.12 + smoothNoise(nx * 9 + 20, nz * 9 + 20) * 0.18;
        const compaction = 0.08 + smoothNoise(nx * 13 + 7, nz * 13 + 7) * 0.14;
        this.columns[this._index(x, z)] = this._createColumn(material, height, compaction, moisture);
      }
    }
    this.initialVolume = this.getGridVolume();
    this.toolHeap.volume = 0;
    this.dirty = true;
    this.updateMesh();
    if (!this._batchEdit) this._notifyChange();
  }

  getColumnAt(worldX, worldZ) {
    const { x, z } = this._worldToGrid(worldX, worldZ);
    return this.columns[this._index(x, z)];
  }

  getSurfaceHeight(worldX, worldZ) {
    const column = this.getColumnAt(worldX, worldZ);
    return column ? column.height : 0;
  }

  getSurfaceInfo(worldX, worldZ) {
    const column = this.getColumnAt(worldX, worldZ);
    if (!column) return { height: 0, material: MATERIALS.ROCK, compaction: 1, moisture: 0 };
    return {
      height: column.height,
      material: column.material,
      compaction: column.compaction,
      moisture: column.moisture,
    };
  }

  getGripAt(worldX, worldZ) {
    const info = this.getSurfaceInfo(worldX, worldZ);
    const props = MATERIAL_PROPS[info.material];
    let grip = props.grip * (1 - info.compaction * 0.12);
    if (info.moisture > 0.35) {
      const wetPenalty = info.material === MATERIALS.CLAY ? 0.62 : 0.38;
      grip *= 1 - (info.moisture - 0.35) * wetPenalty;
    }
    return clamp(grip, 0.16, 1);
  }

  setMoistureAt(worldX, worldZ, moisture) {
    const column = this.getColumnAt(worldX, worldZ);
    if (!column) return;
    column.moisture = clamp(moisture, 0, 1);
  }

  addMoistureAt(worldX, worldZ, amount) {
    const column = this.getColumnAt(worldX, worldZ);
    if (!column) return;
    column.moisture = clamp(column.moisture + amount, 0, 1);
  }

  scoopAt(worldX, worldZ, amount, payload = this.toolHeap) {
    const column = this.getColumnAt(worldX, worldZ);
    if (!column || column.volume <= 0) return 0;
    const resistance = MATERIAL_PROPS[column.material].dig;
    const removed = Math.min(amount / resistance, column.volume);
    column.volume -= removed;
    column.height = Math.max(0, this._heightFromVolume(column));
    column.layers = [{ material: column.material, thickness: column.height }];
    const heapRoom = Math.max(0, payload.capacity - payload.volume);
    const toHeap = Math.min(removed, heapRoom);
    const spill = removed - toHeap;
    payload.volume += toHeap;
    payload.material = column.material;
    if (spill > 0) this._spillVolumeAt(worldX, worldZ, spill, column.material);
    this.dirty = true;
    if (!this._batchEdit) this._notifyChange();
    return removed;
  }

  cutArea(worldX, worldZ, radius, amount, payload = this.toolHeap) {
    this._batchEdit = true;
    const center = this._worldToGrid(worldX, worldZ);
    const radiusInCells = Math.max(1, Math.ceil(radius / this.cellSize));
    let removed = 0;
    try {
      for (let dz = -radiusInCells; dz <= radiusInCells; dz += 1) {
        for (let dx = -radiusInCells; dx <= radiusInCells; dx += 1) {
          const distance = Math.hypot(dx, dz) * this.cellSize;
          if (distance > radius) continue;
          const x = center.x + dx;
          const z = center.z + dz;
          if (x < 0 || z < 0 || x >= this.size || z >= this.size) continue;
          const falloff = 1 - distance / (radius + this.cellSize);
          removed += this.scoopAt(
            x - this.size / 2 + 0.5,
            z - this.size / 2 + 0.5,
            amount * falloff,
            payload,
          );
        }
      }
    } finally {
      this._batchEdit = false;
      if (removed > 0) this._notifyChange();
    }
    return removed;
  }

  _spillVolumeAt(worldX, worldZ, amount, material) {
    const { x, z } = this._worldToGrid(worldX, worldZ);
    let target = null;
    let lowest = Infinity;
    const neighbors = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [-1, 1], [1, -1], [-1, -1],
    ];
    for (const [dx, dz] of neighbors) {
      const nx = x + dx;
      const nz = z + dz;
      if (nx < 0 || nz < 0 || nx >= this.size || nz >= this.size) continue;
      const candidate = this.columns[this._index(nx, nz)];
      if (candidate.height < lowest) {
        lowest = candidate.height;
        target = candidate;
      }
    }
    if (!target) target = this.columns[this._index(x, z)];
    target.volume += amount;
    target.height = this._heightFromVolume(target);
    target.material = material;
    target.layers = [{ material, thickness: target.height }];
  }

  depositAt(worldX, worldZ, amount, payload = this.toolHeap) {
    if (payload.volume <= 0) return 0;
    const column = this.getColumnAt(worldX, worldZ);
    if (!column) return 0;
    const deposited = Math.min(amount, payload.volume);
    column.volume += deposited;
    column.height = this._heightFromVolume(column);
    column.material = payload.material;
    column.layers = [{ material: column.material, thickness: column.height }];
    payload.volume -= deposited;
    this.dirty = true;
    if (!this._batchEdit) this._notifyChange();
    return deposited;
  }

  depositArea(worldX, worldZ, radius, amount, payload = this.toolHeap) {
    if (payload.volume <= 0) return 0;
    const center = this._worldToGrid(worldX, worldZ);
    const radiusInCells = Math.max(1, Math.ceil(radius / this.cellSize));
    let deposited = 0;
    this._batchEdit = true;
    try {
      for (let dz = -radiusInCells; dz <= radiusInCells; dz += 1) {
        for (let dx = -radiusInCells; dx <= radiusInCells; dx += 1) {
          const distance = Math.hypot(dx, dz) * this.cellSize;
          if (distance > radius) continue;
          const x = center.x + dx;
          const z = center.z + dz;
          if (x < 0 || z < 0 || x >= this.size || z >= this.size) continue;
          const falloff = 1 - distance / (radius + this.cellSize);
          deposited += this.depositAt(
            x - this.size / 2 + 0.5,
            z - this.size / 2 + 0.5,
            amount * falloff,
            payload,
          );
          if (payload.volume <= 0) break;
        }
        if (payload.volume <= 0) break;
      }
    } finally {
      this._batchEdit = false;
      if (deposited > 0) this._notifyChange();
    }
    return deposited;
  }

  compactAt(worldX, worldZ, load) {
    const column = this.getColumnAt(worldX, worldZ);
    if (!column) return;
    const softFactor = column.material === MATERIALS.ROCK ? 0.08 : 0.24;
    const wetFactor = 1 + column.moisture * 0.55;
    column.compaction = clamp(column.compaction + load * softFactor * wetFactor, 0, 1);
    const compactedHeight = column.volume / (this.cellSize * this.cellSize) *
      (1 - column.compaction * 0.18);
    column.height = Math.max(0, compactedHeight);
    this.dirty = true;
  }

  getGridVolume() {
    let volume = 0;
    for (const column of this.columns) {
      if (column) volume += column.volume;
    }
    return volume;
  }

  getMassBalance(extraPayloads = []) {
    const payloadVolume = extraPayloads.reduce((sum, payload) => sum + payload.volume, 0);
    return {
      grid: this.getGridVolume(),
      heap: this.toolHeap.volume,
      total: this.getGridVolume() + this.toolHeap.volume + payloadVolume,
      initial: this.initialVolume,
    };
  }

  _stableSlope(column) {
    const props = MATERIAL_PROPS[column.material];
    let slope = props.angle;
    if (column.material === MATERIALS.SAND || column.material === MATERIALS.TOPSOIL) {
      slope *= 1 - column.moisture * 0.22;
    } else if (column.material === MATERIALS.CLAY) {
      slope *= 1 + column.moisture * 0.12;
    }
    return slope;
  }

  slump() {
    let changed = false;
    for (let z = 1; z < this.size - 1; z += 1) {
      for (let x = 1; x < this.size - 1; x += 1) {
        const source = this.columns[this._index(x, z)];
        let target = null;
        let targetDx = 0;
        let targetDz = 0;
        let lowest = source.height;
        const neighbors = [
          [1, 0], [-1, 0], [0, 1], [0, -1],
          [1, 1], [-1, 1], [1, -1], [-1, -1],
        ];
        for (const [dx, dz] of neighbors) {
          const candidate = this.columns[this._index(x + dx, z + dz)];
          if (candidate.height < lowest) {
            lowest = candidate.height;
            target = candidate;
            targetDx = dx;
            targetDz = dz;
          }
        }
        if (!target) continue;
        const horizontal = Math.hypot(targetDx, targetDz) * this.cellSize;
        const slope = (source.height - target.height) / horizontal;
        if (slope <= this._stableSlope(source)) continue;
        const transfer = Math.min(source.volume * 0.08, (slope - this._stableSlope(source)) * 0.025);
        if (transfer <= 0.0001) continue;
        source.volume -= transfer;
        source.height = Math.max(0, this._heightFromVolume(source));
        target.volume += transfer;
        target.height = this._heightFromVolume(target);
        target.material = source.material;
        target.layers = [{ material: source.material, thickness: target.height }];
        changed = true;
      }
    }
    if (changed) {
      this.dirty = true;
      if (!this._batchEdit) this._notifyChange();
    }
  }

  updateMesh() {
    if (!this.dirty) return;
    const geometry = this.mesh.geometry;
    const position = geometry.attributes.position;
    const color = geometry.attributes.color;
    const colorArray = color ? color.array : new Float32Array(position.count * 3);
    const temp = new THREE.Color();
    for (let i = 0; i < position.count; i += 1) {
      const worldX = position.getX(i);
      const worldZ = -position.getZ(i);
      const column = this.getColumnAt(worldX, worldZ);
      position.setY(i, column ? column.height : 0);
      temp.setHex(MATERIAL_PROPS[column ? column.material : MATERIALS.ROCK].color);
      const variation = 0.88 + hash2(
        Math.floor(worldX / this.cellSize + this.size / 2),
        Math.floor(worldZ / this.cellSize + this.size / 2),
      ) * 0.18;
      temp.multiplyScalar(variation);
      colorArray[i * 3] = temp.r;
      colorArray[i * 3 + 1] = temp.g;
      colorArray[i * 3 + 2] = temp.b;
    }
    if (!color) {
      geometry.setAttribute('color', new THREE.BufferAttribute(colorArray, 3));
    } else {
      color.needsUpdate = true;
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    this.dirty = false;
  }

  _notifyChange() {
    if (this.onChange) this.onChange(this);
  }

  serialize() {
    return {
      size: this.size,
      cellSize: this.cellSize,
      heap: { ...this.toolHeap },
      columns: this.columns.map((column) => ({
        material: column.material,
        height: column.height,
        volume: column.volume,
        compaction: column.compaction,
        moisture: column.moisture,
        layers: column.layers.map((layer) => ({ ...layer })),
      })),
    };
  }

  deserialize(data) {
    if (!data || data.size !== this.size || data.cellSize !== this.cellSize) return false;
    this.columns = data.columns.map((column) => ({
      material: column.material,
      height: column.height,
      volume: column.volume,
      compaction: column.compaction,
      moisture: column.moisture,
      layers: column.layers.map((layer) => ({ ...layer })),
    }));
    this.toolHeap = {
      volume: data.heap.volume,
      material: data.heap.material,
      capacity: data.heap.capacity ?? 8,
    };
    this.initialVolume = this.getGridVolume();
    this.dirty = true;
    this.updateMesh();
    this._notifyChange();
    return true;
  }
}
