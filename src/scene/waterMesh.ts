import * as THREE from 'three';
import type { WaterCore } from '../sim/waterCore';

const RAIN_DROPS = 260;

export class WaterMeshView {
  public readonly core: WaterCore;
  public readonly mesh: THREE.Mesh;
  private readonly rainLines: THREE.LineSegments;
  private readonly rainPositions: Float32Array;
  private readonly vertexGridX: Int16Array;
  private readonly vertexGridZ: Int16Array;

  constructor(scene: THREE.Scene, core: WaterCore) {
    this.core = core;
    const span = (core.size - 1) * core.terrain.cellSize;
    const segs = Math.min(
      180,
      core.size > 192
        ? Math.floor((core.size - 1) / 4)
        : core.size > 128
          ? Math.floor((core.size - 1) / 2)
          : core.size - 1,
    );
    const geometry = new THREE.PlaneGeometry(span, span, segs, segs);
    geometry.rotateX(-Math.PI / 2);

    const position = geometry.attributes.position;
    this.vertexGridX = new Int16Array(position.count);
    this.vertexGridZ = new Int16Array(position.count);
    for (let i = 0; i < position.count; i += 1) {
      this.vertexGridX[i] = core.terrain.worldToGridX(position.getX(i));
      this.vertexGridZ[i] = core.terrain.worldToGridZ(position.getZ(i));
    }

    const material = new THREE.MeshStandardMaterial({
      color: 0x2b82be,
      transparent: true,
      opacity: 0.72,
      roughness: 0.14,
      metalness: 0.18,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.renderOrder = 2;
    this.mesh.visible = false;
    scene.add(this.mesh);

    // Rain streak visual system
    this.rainPositions = new Float32Array(RAIN_DROPS * 6);
    for (let i = 0; i < RAIN_DROPS; i += 1) {
      const rx = (Math.random() - 0.5) * span;
      const ry = 2 + Math.random() * 18;
      const rz = (Math.random() - 0.5) * span;
      const base = i * 6;
      this.rainPositions[base] = rx;
      this.rainPositions[base + 1] = ry;
      this.rainPositions[base + 2] = rz;
      this.rainPositions[base + 3] = rx - 0.08;
      this.rainPositions[base + 4] = ry + 0.65;
      this.rainPositions[base + 5] = rz;
    }

    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: 0xd6ebff,
      transparent: true,
      opacity: 0.42,
    });
    this.rainLines = new THREE.LineSegments(rainGeo, rainMat);
    this.rainLines.visible = false;
    this.rainLines.frustumCulled = false;
    scene.add(this.rainLines);

    this.updateMesh();
  }

  public updateRainVisual(dt: number): void {
    this.rainLines.visible = this.core.rainEnabled;
    if (!this.core.rainEnabled) return;

    const span = (this.core.size - 1) * this.core.terrain.cellSize;
    const fall = dt * 22;
    for (let i = 0; i < RAIN_DROPS; i += 1) {
      const base = i * 6;
      this.rainPositions[base + 1] -= fall;
      this.rainPositions[base + 4] -= fall;
      if (this.rainPositions[base + 1] < 0.8) {
        const rx = (Math.random() - 0.5) * span;
        const ry = 14 + Math.random() * 7;
        const rz = (Math.random() - 0.5) * span;
        this.rainPositions[base] = rx;
        this.rainPositions[base + 1] = ry;
        this.rainPositions[base + 2] = rz;
        this.rainPositions[base + 3] = rx - 0.08;
        this.rainPositions[base + 4] = ry + 0.65;
        this.rainPositions[base + 5] = rz;
      }
    }
    (this.rainLines.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  public updateMesh(): void {
    if (!this.core.dirty) return;
    if (!this.core.hasSurfaceWater) {
      this.mesh.visible = false;
      this.core.dirty = false;
      return;
    }

    const position = this.mesh.geometry.attributes.position;
    let hasWater = false;
    let anyVertexChanged = false;
    const size = this.core.size;
    const cols = this.core.terrain.columns;
    const depths = this.core.depth;
    const gridX = this.vertexGridX;
    const gridZ = this.vertexGridZ;

    for (let i = 0; i < position.count; i += 1) {
      const x = gridX[i];
      const z = gridZ[i];
      const centerIdx = z * size + x;
      let maxDepth = depths[centerIdx];
      let waterSurf = cols[centerIdx].height + maxDepth;
      let minLocalH = cols[centerIdx].height;

      for (let dz = -1; dz <= 1; dz += 1) {
        const nz = z + dz;
        if (nz < 0 || nz >= size) continue;
        const rowOff = nz * size;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx < 0 || nx >= size) continue;
          const nIdx = rowOff + nx;
          const nh = cols[nIdx].height;
          if (nh < minLocalH) minLocalH = nh;
          const d = depths[nIdx];
          if (d > maxDepth) {
            maxDepth = d;
            waterSurf = nh + d;
          }
        }
      }

      const nextY = maxDepth > 0.004 ? waterSurf + 0.018 : minLocalH - 0.32;
      if (maxDepth > 0.004) hasWater = true;
      if (Math.abs(position.getY(i) - nextY) > 0.002) {
        position.setY(i, nextY);
        anyVertexChanged = true;
      }
    }

    this.mesh.visible = hasWater;
    if (hasWater && anyVertexChanged) {
      position.needsUpdate = true;
      this.mesh.geometry.computeVertexNormals();
    }
    this.core.dirty = false;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.rainLines.geometry.dispose();
    (this.rainLines.material as THREE.Material).dispose();
  }
}
