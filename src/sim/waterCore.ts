import { clamp, type TerrainCore } from './terrainCore';
import { riverCenterAtX, riverSurfaceAtX } from './riverProfile';
import { MATERIAL_PROPS } from './materials';
import type { MaterialId } from './materials';

const WATER_NEIGHBORS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, 1.414],
  [-1, 1, 1.414],
  [1, -1, 1.414],
  [-1, -1, 1.414],
];

const BLOCK_SIZE = 16;

/**
 * Estimate surface water absorbed by one soil cell in a simulation step.
 * Moisture is a normalized saturation proxy. Infiltration depends on the
 * material's hydraulic conductivity and remaining pore capacity.
 */
export function computeInfiltrationDepth(
  material: MaterialId,
  moisture: number,
  availableWaterDepth: number,
  dt: number,
): number {
  if (
    !Number.isFinite(dt) || dt <= 0 ||
    !Number.isFinite(availableWaterDepth) || availableWaterDepth <= 0
  ) return 0;

  const props = MATERIAL_PROPS[material];
  const saturation = clamp(moisture, 0, 1);
  const poreStorageDepth = Math.max(0.01, props.porosity * 0.45);
  const remainingPoreCapacity = poreStorageDepth * (1 - saturation);
  const saturationDeficit = Math.pow(1 - saturation, 1.5);
  const hydraulicCapacity = props.infiltrationRate * dt * saturationDeficit;
  return Math.min(availableWaterDepth, remainingPoreCapacity, hydraulicCapacity);
}

export class WaterCore {
  public readonly terrain: TerrainCore;
  public readonly size: number;
  public depth: Float32Array;
  public dirty = true;
  public rainEnabled = false;
  public hasSurfaceWater = false;
  public riverSeeded = false;

  private _next: Float32Array;
  private _transfer: Float32Array;
  private readonly _blocksPerSide: number;
  private _activeBlocks: Uint8Array;
  private _nextActiveBlocks: Uint8Array;
  private _drySweepStripe = 0;

  constructor(terrain: TerrainCore) {
    this.terrain = terrain;
    this.size = terrain.size;
    const len = this.size * this.size;
    this.depth = new Float32Array(len);
    this._next = new Float32Array(len);
    this._transfer = new Float32Array(len);
    this._blocksPerSide = Math.max(1, Math.ceil(this.size / BLOCK_SIZE));
    const numBlocks = this._blocksPerSide * this._blocksPerSide;
    this._activeBlocks = new Uint8Array(numBlocks);
    this._nextActiveBlocks = new Uint8Array(numBlocks);
  }

  public index(x: number, z: number): number {
    return z * this.size + x;
  }

  public wakeRect(minX: number, minZ: number, maxX: number, maxZ: number): void {
    const bx0 = clamp(Math.floor((minX - 2) / BLOCK_SIZE), 0, this._blocksPerSide - 1);
    const bz0 = clamp(Math.floor((minZ - 2) / BLOCK_SIZE), 0, this._blocksPerSide - 1);
    const bx1 = clamp(Math.floor((maxX + 2) / BLOCK_SIZE), 0, this._blocksPerSide - 1);
    const bz1 = clamp(Math.floor((maxZ + 2) / BLOCK_SIZE), 0, this._blocksPerSide - 1);
    for (let bz = bz0; bz <= bz1; bz += 1) {
      const row = bz * this._blocksPerSide;
      for (let bx = bx0; bx <= bx1; bx += 1) {
        this._activeBlocks[row + bx] = 1;
      }
    }
  }

  public wakeAll(): void {
    this._activeBlocks.fill(1);
  }

  public addRain(amount = 0.002): void {
    for (let i = 0; i < this.depth.length; i += 1) {
      this.depth[i] += amount;
    }
    this.hasSurfaceWater = amount > 0 || this.hasSurfaceWater;
    this.wakeAll();
    this.dirty = true;
  }

  public addWaterAt(worldX: number, worldZ: number, amount: number): void {
    const x = this.terrain.worldToGridX(worldX);
    const z = this.terrain.worldToGridZ(worldZ);
    this.depth[z * this.size + x] += amount;
    if (amount > 0) {
      this.hasSurfaceWater = true;
      this.wakeRect(x - 4, z - 4, x + 4, z + 4);
    }
    this.dirty = true;
  }

  public getWaterDepthAt(worldX: number, worldZ: number): number {
    const x = this.terrain.worldToGridX(worldX);
    const z = this.terrain.worldToGridZ(worldZ);
    return this.depth[z * this.size + x];
  }

  public getTotalWaterVolume(): number {
    if (!this.hasSurfaceWater) return 0;
    let sum = 0;
    for (let i = 0; i < this.depth.length; i += 1) {
      sum += this.depth[i] * this.terrain.cellArea;
    }
    return sum;
  }

  public seedRiver(): void {
    const size = this.size;
    const cs = this.terrain.cellSize;
    const halfGrid = (size - 1) * 0.5;
    const halfCells = Math.ceil(3.6 / cs);
    const cols = this.terrain.columns;
    let seededAny = false;
    this._activeBlocks.fill(0);

    for (let x = 0; x < size; x += 1) {
      const wx = (x - halfGrid) * cs;
      const riverCenter = riverCenterAtX(wx);
      const targetSurface = riverSurfaceAtX(wx);
      const zCenter = Math.round(riverCenter / cs + halfGrid);
      const z0 = Math.max(0, zCenter - halfCells);
      const z1 = Math.min(size - 1, zCenter + halfCells);

      let seededColumn = false;
      for (let z = z0; z <= z1; z += 1) {
        const wz = (z - halfGrid) * cs;
        if (Math.abs(wz - riverCenter) > 3.5) continue;
        const idx = z * size + x;
        const col = cols[idx];
        if (col.height < targetSurface - 0.02) {
          this.depth[idx] = targetSurface - col.height;
          col.moisture = Math.max(col.moisture, 0.88);
          seededAny = true;
          seededColumn = true;
        }
      }
      if (seededColumn) {
        this.wakeRect(x, z0, x, z1);
      }
    }

    this.riverSeeded = seededAny;
    if (seededAny) this.hasSurfaceWater = true;
    this.dirty = true;
  }

  public update(dt: number): void {
    if (!this.rainEnabled && !this.hasSurfaceWater && !this.riverSeeded) {
      return;
    }

    const size = this.size;
    const cs = this.terrain.cellSize;
    const halfGrid = (size - 1) * 0.5;
    const cols = this.terrain.columns;
    const flowTimeScale = clamp(dt * 8, 0.05, 0.9);
    const rain = this.rainEnabled ? 0.012 * dt : 0;

    if (this.rainEnabled) {
      this._activeBlocks.fill(1);
    }

    let anyActiveBlock = false;
    for (let b = 0; b < this._activeBlocks.length; b += 1) {
      if (this._activeBlocks[b] !== 0) {
        anyActiveBlock = true;
        break;
      }
    }

    // Even when river blocks have settled into steady equilibrium, keep gentle dry-soil evaporation
    // running over a 1/16 rotating stripe so performance stays <0.5ms per tick.
    if (!anyActiveBlock) {
      const dryDecay = 1 - dt * 0.006 * 16;
      const stripe = this._drySweepStripe;
      this._drySweepStripe = (this._drySweepStripe + 1) & 15;
      for (let i = stripe; i < cols.length; i += 16) {
        if (this.depth[i] <= 0.003 && cols[i].moisture > 0.04) {
          const nextM = cols[i].moisture * dryDecay;
          cols[i].moisture = nextM < 0.04 ? 0.04 : nextM;
        }
      }
      return;
    }

    const next = this._next;
    const transfer = this._transfer;
    const bps = this._blocksPerSide;
    this._nextActiveBlocks.fill(0);

    // Sync active blocks + 1-block halo into scratch arrays without touching sleeping blocks
    for (let bz = 0; bz < bps; bz += 1) {
      const zStart = bz * BLOCK_SIZE;
      const zEnd = Math.min(size, zStart + BLOCK_SIZE);
      const bRow = bz * bps;
      for (let bx = 0; bx < bps; bx += 1) {
        if (this._activeBlocks[bRow + bx] === 0) {
          // Also check if an adjacent block is active so edge transfers have clean next/transfer slots
          const adjActive =
            (bx > 0 && this._activeBlocks[bRow + bx - 1] !== 0) ||
            (bx + 1 < bps && this._activeBlocks[bRow + bx + 1] !== 0) ||
            (bz > 0 && this._activeBlocks[bRow - bps + bx] !== 0) ||
            (bz + 1 < bps && this._activeBlocks[bRow + bps + bx] !== 0);
          if (!adjActive) continue;
        }
        const xStart = bx * BLOCK_SIZE;
        const xEnd = Math.min(size, xStart + BLOCK_SIZE);
        for (let z = zStart; z < zEnd; z += 1) {
          const off = z * size;
          for (let x = xStart; x < xEnd; x += 1) {
            const idx = off + x;
            next[idx] = this.depth[idx];
            transfer[idx] = 0;
          }
        }
      }
    }

    // Gentle continuous West-to-East river inflow & outflow replenishment
    if (this.riverSeeded) {
      const halfCells = Math.ceil(3.4 / cs);
      for (let x = 0; x <= 2 && x < size; x += 1) {
        const wx = (x - halfGrid) * cs;
        const riverCenter = riverCenterAtX(wx);
        const targetSurface = riverSurfaceAtX(wx);
        const zCenter = Math.round(riverCenter / cs + halfGrid);
        const z0 = Math.max(0, zCenter - halfCells);
        const z1 = Math.min(size - 1, zCenter + halfCells);
        for (let z = z0; z <= z1; z += 1) {
          const idx = z * size + x;
          const col = cols[idx];
          if (col.height < targetSurface - 0.03) {
            const targetDepth = targetSurface - col.height;
            if (Math.abs(targetDepth - this.depth[idx]) > 0.025) {
              next[idx] = this.depth[idx] + (targetDepth - this.depth[idx]) * clamp(dt * 2.5, 0.08, 0.65);
              this._activeBlocks[Math.floor(z / BLOCK_SIZE) * bps + Math.floor(x / BLOCK_SIZE)] = 1;
            }
          }
        }
      }
    }

    let anyMeshChange = false;
    for (let bz = 0; bz < bps; bz += 1) {
      const zStart = bz * BLOCK_SIZE;
      const zEnd = Math.min(size, zStart + BLOCK_SIZE);
      const bRow = bz * bps;
      for (let bx = 0; bx < bps; bx += 1) {
        if (this._activeBlocks[bRow + bx] === 0) continue;
        const xStart = bx * BLOCK_SIZE;
        const xEnd = Math.min(size, xStart + BLOCK_SIZE);
        let blockMaxFlow = 0;

        for (let z = zStart; z < zEnd; z += 1) {
          const rowOff = z * size;
          for (let x = xStart; x < xEnd; x += 1) {
            const idx = rowOff + x;
            const col = cols[idx];
            const ground = col.height;

            let current = next[idx] + rain;
            if (current > 0) {
              const soak = computeInfiltrationDepth(col.material, col.moisture, current, dt);
              current = Math.max(0, current - soak);
              next[idx] = current;
              if (soak > 0) {
                const poreStorageDepth = Math.max(0.01, MATERIAL_PROPS[col.material].porosity * 0.45);
                col.moisture = clamp(col.moisture + soak / poreStorageDepth, 0, 1);
              }
            }

            if (current < 0.004) continue;

            const selfSurface = ground + current;
            let targetIdx = -1;
            let lowestSurface = selfSurface;
            let targetDist = 1;

            for (let n = 0; n < WATER_NEIGHBORS.length; n += 1) {
              const [dx, dz, dist] = WATER_NEIGHBORS[n];
              const nx = x + dx;
              const nz = z + dz;
              if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
              const nIdx = nz * size + nx;
              const candidateSurface = cols[nIdx].height + next[nIdx];
              if (candidateSurface < lowestSurface) {
                lowestSurface = candidateSurface;
                targetIdx = nIdx;
                targetDist = dist;
              }
            }

            if (targetIdx === -1) continue;
            const headDiff = selfSurface - lowestSurface;
            const flow = Math.min(current * 0.45, (headDiff * 0.35 * flowTimeScale) / targetDist);
            if (flow <= 1e-6) continue;

            transfer[idx] -= flow;
            transfer[targetIdx] += flow;
            if (flow > blockMaxFlow) blockMaxFlow = flow;
          }
        }

        if (blockMaxFlow > 0.0015 || this.rainEnabled) {
          this._nextActiveBlocks[bRow + bx] = 1;
          // Wake neighbors when significant flow happens near edges
          if (bx > 0) this._nextActiveBlocks[bRow + bx - 1] = 1;
          if (bx + 1 < bps) this._nextActiveBlocks[bRow + bx + 1] = 1;
          if (bz > 0) this._nextActiveBlocks[bRow - bps + bx] = 1;
          if (bz + 1 < bps) this._nextActiveBlocks[bRow + bps + bx] = 1;
        }
      }
    }

    let anyWater = this.riverSeeded;
    const dryDecay = 1 - dt * 0.006;
    for (let bz = 0; bz < bps; bz += 1) {
      const zStart = bz * BLOCK_SIZE;
      const zEnd = Math.min(size, zStart + BLOCK_SIZE);
      const bRow = bz * bps;
      for (let bx = 0; bx < bps; bx += 1) {
        const wasActive = this._activeBlocks[bRow + bx] !== 0;
        const adjActive =
          wasActive ||
          (bx > 0 && this._activeBlocks[bRow + bx - 1] !== 0) ||
          (bx + 1 < bps && this._activeBlocks[bRow + bx + 1] !== 0) ||
          (bz > 0 && this._activeBlocks[bRow - bps + bx] !== 0) ||
          (bz + 1 < bps && this._activeBlocks[bRow + bps + bx] !== 0);
        if (!adjActive) continue;

        const xStart = bx * BLOCK_SIZE;
        const xEnd = Math.min(size, xStart + BLOCK_SIZE);
        for (let z = zStart; z < zEnd; z += 1) {
          const off = z * size;
          for (let x = xStart; x < xEnd; x += 1) {
            const idx = off + x;
            const prevD = this.depth[idx];
            const d = Math.max(0, next[idx] + transfer[idx]);
            this.depth[idx] = d;
            if (Math.abs(d - prevD) > 0.0012) anyMeshChange = true;
            const col = cols[idx];
            if (d > 0.003) {
              anyWater = true;
              const wetTarget = d * 5.0 > 1 ? 1 : d * 5.0;
              if (wetTarget > col.moisture) col.moisture = wetTarget;
            } else if (col.moisture > 0.04) {
              const nextM = col.moisture * dryDecay;
              col.moisture = nextM < 0.04 ? 0.04 : nextM;
            }
          }
        }
      }
    }

    // Swap active block bitmaps
    const tmp = this._activeBlocks;
    this._activeBlocks = this._nextActiveBlocks;
    this._nextActiveBlocks = tmp;

    this.hasSurfaceWater = anyWater;
    if (anyMeshChange || this.rainEnabled) {
      this.dirty = true;
    }
  }

  public serialize(): number[] {
    return Array.from(this.depth);
  }

  public deserialize(data: number[]): boolean {
    if (!Array.isArray(data) || data.length !== this.depth.length) return false;
    this.depth.set(data);
    let any = false;
    for (let i = 0; i < this.depth.length; i += 1) {
      if (this.depth[i] > 0.003) {
        any = true;
        break;
      }
    }
    this.hasSurfaceWater = any;
    this.wakeAll();
    this.dirty = true;
    return true;
  }

  public clear(): void {
    this.depth.fill(0);
    this._activeBlocks.fill(0);
    this._nextActiveBlocks.fill(0);
    this.hasSurfaceWater = false;
    this.riverSeeded = false;
    this.dirty = true;
  }
}
