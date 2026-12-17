import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';

export class WaterSystem {
  constructor(scene, terrain) {
    this.scene = scene;
    this.terrain = terrain;
    this.size = terrain.size;
    this.depth = new Float32Array(this.size * this.size);
    this.dirty = true;
    this.rainEnabled = false;
    this._createMesh();
  }

  _createMesh() {
    const worldSize = this.size * this.terrain.cellSize;
    const geometry = new THREE.PlaneGeometry(worldSize, worldSize, this.size - 1, this.size - 1);
    geometry.rotateX(-Math.PI / 2);
    const material = new THREE.MeshPhongMaterial({
      color: 0x3a86ca,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.renderOrder = 2;
    this.scene.add(this.mesh);
  }

  _index(x, z) {
    return z * this.size + x;
  }

  _worldToGrid(worldX, worldZ) {
    return {
      x: Math.max(0, Math.min(this.size - 1,
        Math.floor(worldX / this.terrain.cellSize + this.size / 2))),
      z: Math.max(0, Math.min(this.size - 1,
        Math.floor(worldZ / this.terrain.cellSize + this.size / 2))),
    };
  }

  addRain(amount = 0.001) {
    for (let i = 0; i < this.depth.length; i += 1) {
      this.depth[i] += amount;
    }
    this.dirty = true;
  }

  addWaterAt(worldX, worldZ, amount) {
    const { x, z } = this._worldToGrid(worldX, worldZ);
    this.depth[this._index(x, z)] += amount;
    this.dirty = true;
  }

  update(dt) {
    const next = new Float32Array(this.depth);
    const transfer = new Float32Array(this.depth.length);
    const rain = this.rainEnabled ? 0.0025 * dt : 0;

    for (let z = 0; z < this.size; z += 1) {
      for (let x = 0; x < this.size; x += 1) {
        const index = this._index(x, z);
        const worldX = (x - this.size / 2 + 0.5) * this.terrain.cellSize;
        const worldZ = (z - this.size / 2 + 0.5) * this.terrain.cellSize;
        const ground = this.terrain.getSurfaceHeight(worldX, worldZ);
        let current = next[index] + rain;
        current = Math.max(0, current - dt * 0.00035);
        next[index] = current;

        if (current < 0.008) continue;
        let target = null;
        let targetHeight = ground + current;
        const neighbors = [
          [1, 0], [-1, 0], [0, 1], [0, -1],
          [1, 1], [-1, 1], [1, -1], [-1, -1],
        ];
        for (const [dx, dz] of neighbors) {
          const nx = x + dx;
          const nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= this.size || nz >= this.size) continue;
          const nWorldX = nx - this.size / 2 + 0.5;
          const nWorldZ = nz - this.size / 2 + 0.5;
          const candidateHeight = this.terrain.getSurfaceHeight(nWorldX, nWorldZ) +
            next[this._index(nx, nz)];
          if (candidateHeight < targetHeight) {
            targetHeight = candidateHeight;
            target = this._index(nx, nz);
          }
        }
        if (target === null) continue;
        const flow = Math.min(current * 0.18 * dt, (ground + current - targetHeight) * 0.2);
        if (flow <= 0.00001) continue;
        transfer[index] -= flow;
        transfer[target] += flow;
      }
    }

    for (let i = 0; i < next.length; i += 1) {
      next[i] = Math.max(0, next[i] + transfer[i]);
      const x = i % this.size;
      const z = Math.floor(i / this.size);
      const worldX = (x - this.size / 2 + 0.5) * this.terrain.cellSize;
      const worldZ = (z - this.size / 2 + 0.5) * this.terrain.cellSize;
      const moisture = Math.min(1, next[i] * 1.8 + this.terrain.getSurfaceInfo(worldX, worldZ).moisture * 0.995);
      this.terrain.setMoistureAt(worldX, worldZ, moisture);
    }
    this.depth = next;
    this.dirty = true;
  }

  updateMesh() {
    if (!this.dirty) return;
    const position = this.mesh.geometry.attributes.position;
    for (let i = 0; i < position.count; i += 1) {
      const worldX = position.getX(i);
      const worldZ = -position.getZ(i);
      const { x, z } = this._worldToGrid(worldX, worldZ);
      const depth = this.depth[this._index(x, z)];
      const surface = this.terrain.getSurfaceHeight(worldX, worldZ);
      position.setY(i, surface + depth + 0.025);
    }
    position.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
    this.dirty = false;
  }

  serialize() {
    return Array.from(this.depth);
  }

  deserialize(data) {
    if (!Array.isArray(data) || data.length !== this.depth.length) return false;
    this.depth = Float32Array.from(data);
    this.dirty = true;
    this.updateMesh();
    return true;
  }

  clear() {
    this.depth.fill(0);
    this.dirty = true;
  }
}
