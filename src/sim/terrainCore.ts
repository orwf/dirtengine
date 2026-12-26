import { MATERIAL_PROPS, MATERIALS, type MaterialId } from './materials';
import { riverCenterAtX, riverSurfaceAtX } from './riverProfile';

export interface SoilLayer {
  material: MaterialId;
  volume: number;
}

export interface TerrainColumn {
  material: MaterialId;
  height: number;
  volume: number;
  compaction: number;
  moisture: number;
  layers: SoilLayer[];
}

export interface ToolPayload {
  volume: number;
  material: MaterialId;
  capacity: number;
  cogX: number;
  cogZ: number;
  stability: number;
}

export interface SurfaceInfo {
  height: number;
  material: MaterialId;
  compaction: number;
  moisture: number;
}

export interface ExtractedCube {
  worldX: number;
  worldY: number;
  worldZ: number;
  material: MaterialId;
  volume: number;
}

export interface TerrainSerialized {
  size: number;
  cellSize: number;
  heap: { volume: number; material: MaterialId; capacity: number };
  columns: TerrainColumn[];
}

export const clamp = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
};

export function hash2(x: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothNoise(x: number, z: number): number {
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
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uz);
}

export function fbm(x: number, z: number): number {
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

const NEIGHBORS_8: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];

const NEIGHBOR_DISTS_8 = new Float64Array([1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2]);

export class TerrainCore {
  public totalVolume = 0;
private readonly _materialVolume = new Float64Array(8);
private _initialMaterialVolume = new Float64Array(8);
  public readonly size: number;
  public readonly cellSize: number;
  public readonly cellArea: number;
  public readonly cubeVolume: number;
  public readonly halfSpan: number;
  public columns: TerrainColumn[];
  public dirty = true;
  public onChange: ((terrain: TerrainCore) => void) | null = null;
  public onWaterWake: ((x0: number, z0: number, x1: number, z1: number) => void) | null = null;
  public toolHeap: { volume: number; material: MaterialId; capacity: number };
  private _externalInitialMassKg = 0;
  public initialVolume = 0;
  private _totalGridVolume = 0;
  private _batchEdit = false;
  private readonly _slumpActive: Uint8Array;
  private _slumpAnyActive = true;
  private readonly _slumpCandIdx = new Int32Array(8);
  private readonly _slumpCandX = new Int32Array(8);
  private readonly _slumpCandZ = new Int32Array(8);
  private readonly _slumpCandExcess = new Float64Array(8);

  constructor(options: { size?: number; cellSize?: number } = {}) {
    this.size = options.size ?? 256;
    this.cellSize = options.cellSize ?? 0.12;
    this.cellArea = this.cellSize * this.cellSize;
    this.cubeVolume = this.cellArea * this.cellSize;
    this.halfSpan = ((this.size - 1) * this.cellSize) / 2;
    this.columns = new Array<TerrainColumn>(this.size * this.size);
    this._slumpActive = new Uint8Array(this.size * this.size);
    this.toolHeap = { volume: 0, material: MATERIALS.TOPSOIL, capacity: 8 };
  }

  public wakeSlumpAt(gx: number, gz: number, radius = 1): void {
    const x0 = Math.max(1, gx - radius);
    const x1 = Math.min(this.size - 2, gx + radius);
    const z0 = Math.max(1, gz - radius);
    const z1 = Math.min(this.size - 2, gz + radius);
    for (let z = z0; z <= z1; z += 1) {
      const row = z * this.size;
      for (let x = x0; x <= x1; x += 1) {
        this._slumpActive[row + x] = 1;
      }
    }
    this._slumpAnyActive = true;
  }

  public wakeAllSlump(): void {
    this._slumpActive.fill(1);
    this._slumpAnyActive = true;
  }

  /** Run many terrain mutations as one authoritative edit and one renderer notification. */
  public batchEdit<T>(operation: () => T): T {
    const wasBatch = this._batchEdit;
    this._batchEdit = true;
    try {
      return operation();
    } finally {
      this._batchEdit = wasBatch;
      if (!wasBatch && this.dirty) this._notifyChange();
    }
  }

  public index(x: number, z: number): number {
    return z * this.size + x;
  }

  public worldToGrid(worldX: number, worldZ: number): { x: number; z: number } {
    return {
      x: clamp(Math.round(worldX / this.cellSize + (this.size - 1) / 2), 0, this.size - 1),
      z: clamp(Math.round(worldZ / this.cellSize + (this.size - 1) / 2), 0, this.size - 1),
    };
  }

  public worldToGridX(worldX: number): number {
    return clamp(Math.round(worldX / this.cellSize + (this.size - 1) * 0.5), 0, this.size - 1);
  }

  public worldToGridZ(worldZ: number): number {
    return clamp(Math.round(worldZ / this.cellSize + (this.size - 1) * 0.5), 0, this.size - 1);
  }

  public gridToWorld(x: number, z: number): { x: number; z: number } {
    return {
      x: (x - (this.size - 1) / 2) * this.cellSize,
      z: (z - (this.size - 1) / 2) * this.cellSize,
    };
  }

  public getRiverCenterZ(worldX: number): number {
    return riverCenterAtX(worldX);
  }

  public getRiverSurfaceHeight(worldX: number): number {
    return riverSurfaceAtX(worldX);
  }

  public heightFromColumn(column: TerrainColumn): number {
    return Math.max(0, (column.volume / this.cellArea) * (1 - column.compaction * 0.16));
  }

  private _syncColumnFromLayers(column: TerrainColumn): void {
    const prevVol = column.volume;
    let totalVol = 0;
    for (let i = column.layers.length - 1; i >= 0; i -= 1) {
      if (column.layers[i].volume <= 1e-7) {
        column.layers.splice(i, 1);
      } else {
        totalVol += column.layers[i].volume;
      }
    }
    column.volume = totalVol;
    this._totalGridVolume += totalVol - prevVol;
    if (column.layers.length > 0) {
      column.material = column.layers[column.layers.length - 1].material;
    } else {
      column.material = MATERIALS.ROCK;
    }
    column.height = this.heightFromColumn(column);
  }

  private _createStratifiedColumn(
    totalHeight: number,
    topMaterial: MaterialId,
    compaction: number,
    moisture: number,
    subClayThickness: number,
    gravelThickness: number,
  ): TerrainColumn {
    const totalVolume = totalHeight * this.cellArea;
    const layers: SoilLayer[] = [];

    // Always establish bedrock at bottom (~0.9m minimum or fraction of column)
    const rockHeight = Math.min(totalHeight * 0.42, 1.25);
    const remainingAfterRock = Math.max(0, totalHeight - rockHeight);
    const gravelH = Math.min(remainingAfterRock * 0.45, gravelThickness);
    const rem2 = Math.max(0, remainingAfterRock - gravelH);
    const clayH = Math.min(rem2 * 0.65, subClayThickness);
    const topH = Math.max(0, rem2 - clayH);

    if (rockHeight > 0.01) layers.push({ material: MATERIALS.ROCK, volume: rockHeight * this.cellArea });
    if (gravelH > 0.01) layers.push({ material: MATERIALS.GRAVEL, volume: gravelH * this.cellArea });
    if (clayH > 0.01) layers.push({ material: MATERIALS.CLAY, volume: clayH * this.cellArea });
    if (topH > 0.01) layers.push({ material: topMaterial, volume: topH * this.cellArea });

    if (layers.length === 0 && totalVolume > 0) {
      layers.push({ material: topMaterial, volume: totalVolume });
    }

    const col: TerrainColumn = {
      material: topMaterial,
      height: 0,
      volume: 0,
      compaction: clamp(compaction, 0, 1),
      moisture: clamp(moisture, 0, 1),
      layers,
    };
    this._syncColumnFromLayers(col);
    return col;
  }

  public generate(): void {
    this._totalGridVolume = 0;
    for (let z = 0; z < this.size; z += 1) {
      for (let x = 0; x < this.size; x += 1) {
        const world = this.gridToWorld(x, z);
        const nx = x / this.size;
        const nz = z / this.size;

        const distFromCenter = Math.hypot(world.x, world.z);
        // Wide flat staging yard near center (0..8.5m), rising voxel quarry banks around it
        const flatMask = smoothstep(5.5, 9.8, distFromCenter);

        const ridge = fbm(nx * 4.5 + 1.3, nz * 4.5 + 2.1);
        const detail = smoothNoise(nx * 20, nz * 20);

        // Earthmoving features scaled across 256x256 (30.6m x 30.6m) quarry:
        // 1) Stepped dig bank directly in front of Dozer/Loader at z around -5.5..-13.5
        const digBankDist = Math.hypot((world.x - 0.8) * 0.72, world.z + 10.0);
        const digBank = Math.max(0, 1 - digBankDist / 5.8) * 2.65;

        // A persistent channel cuts through the west ford, matching the seeded river and bridge crossing.
        const riverDistance = Math.abs(world.z - this.getRiverCenterZ(world.x));
        const riverCut = 2.0 * (1 - smoothstep(1.8, 4.0, riverDistance));

        // 2) Drainage basin on the west/southwest side for water pooling & trenching
        const basinDist = Math.hypot(world.x + 8.6, world.z - 5.6);
        const basinCut = Math.max(0, 1 - basinDist / 5.2) * 1.25;

        // 3) Rocky quarry ridge along the outer perimeter
        const perimeterBoost = smoothstep(10.6, 16.0, distFromCenter) * 2.45;

        const rawHeight =
          2.1 +
          flatMask * (ridge * 2.35 + detail * 0.36 - 0.5) +
          digBank -
          riverCut -
          basinCut +
          perimeterBoost;

        const clampedH = clamp(rawHeight, 1.0, 7.2);
        // Quantize terrain elevation into crisp 0.12m voxel steps
        const quantizedH = Math.max(8, Math.round(clampedH / this.cellSize)) * this.cellSize;

        let topMaterial: MaterialId = MATERIALS.TOPSOIL;
        if (quantizedH > 5.45 || (perimeterBoost > 1.85 && detail > 0.52)) {
          topMaterial = MATERIALS.ROCK;
        } else if (quantizedH > 4.35) {
          topMaterial = MATERIALS.GRAVEL;
        } else if (quantizedH < 2.15 || basinCut > 0.35) {
          topMaterial = MATERIALS.SAND;
        } else if (digBank > 0.9 && detail > 0.44) {
          topMaterial = MATERIALS.CLAY;
        }

        const moisture = clamp(
          0.12 + smoothNoise(nx * 9 + 20, nz * 9 + 20) * 0.16 + basinCut * 0.25,
          0.05,
          0.85,
        );
        const compaction = clamp(
          (1 - flatMask) * 0.32 + 0.08 + smoothNoise(nx * 13 + 7, nz * 13 + 7) * 0.12,
          0.05,
          0.65,
        );

        const height = quantizedH / (1 - compaction * 0.16);
        const subClay = topMaterial === MATERIALS.SAND ? 0.35 : 0.85;
        const subGravel = quantizedH > 3.4 ? 0.95 : 0.45;
        this.columns[this.index(x, z)] = this._createStratifiedColumn(
          height,
          topMaterial,
          compaction,
          moisture,
          subClay,
          subGravel,
        );
      }
    }
    this._rebuildMaterialVolumeTotals();
    this._initialMaterialVolume.set(this._materialVolume);
    this._externalInitialMassKg = 0;
    this.initialVolume = this.getGridVolume();
    this.toolHeap.volume = 0;
    this._slumpActive.fill(0);
    this._slumpAnyActive = false;
    this.dirty = true;
    if (!this._batchEdit) this._notifyChange();
  }

  public getColumnAt(worldX: number, worldZ: number): TerrainColumn {
    const x = this.worldToGridX(worldX);
    const z = this.worldToGridZ(worldZ);
    return this.columns[z * this.size + x];
  }

  public getSurfaceHeight(worldX: number, worldZ: number): number {
    const x = this.worldToGridX(worldX);
    const z = this.worldToGridZ(worldZ);
    const column = this.columns[z * this.size + x];
    return column ? column.height : 0;
  }

  public getSurfaceHeightBilinear(worldX: number, worldZ: number): number {
    if (!Number.isFinite(worldX) || !Number.isFinite(worldZ)) return 0;
    const gx = clamp(worldX / this.cellSize + (this.size - 1) / 2, 0, this.size - 1.0001);
    const gz = clamp(worldZ / this.cellSize + (this.size - 1) / 2, 0, this.size - 1.0001);
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    const x1 = Math.min(this.size - 1, x0 + 1);
    const z1 = Math.min(this.size - 1, z0 + 1);
    const tx = gx - x0;
    const tz = gz - z0;

    const size = this.size;
    const cols = this.columns;
    const h00 = cols[z0 * size + x0].height;
    const h10 = cols[z0 * size + x1].height;
    const h01 = cols[z1 * size + x0].height;
    const h11 = cols[z1 * size + x1].height;

    return lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), tz);
  }

  public writeSurfaceInfo(worldX: number, worldZ: number, out: SurfaceInfo): void {
    const column = this.getColumnAt(worldX, worldZ);
    if (!column) {
      out.height = 0;
      out.material = MATERIALS.ROCK;
      out.compaction = 1;
      out.moisture = 0;
      return;
    }
    out.height = column.height;
    out.material = column.material;
    out.compaction = column.compaction;
    out.moisture = column.moisture;
  }

  public getSurfaceInfo(worldX: number, worldZ: number): SurfaceInfo {
    const column = this.getColumnAt(worldX, worldZ);
    if (!column) return { height: 0, material: MATERIALS.ROCK, compaction: 1, moisture: 0 };
    return {
      height: column.height,
      material: column.material,
      compaction: column.compaction,
      moisture: column.moisture,
    };
  }

  public getGripAt(worldX: number, worldZ: number): number {
    const info = this.getSurfaceInfo(worldX, worldZ);
    const props = MATERIAL_PROPS[info.material];
    let grip = props.grip * (1 - info.compaction * 0.08);
    if (info.moisture > 0.32) {
      const wetPenalty = info.material === MATERIALS.CLAY ? 0.65 : 0.4;
      grip *= 1 - (info.moisture - 0.32) * wetPenalty;
    }
    return clamp(grip, 0.18, 1);
  }

  public setMoistureAt(worldX: number, worldZ: number, moisture: number): void {
    const column = this.getColumnAt(worldX, worldZ);
    if (!column) return;
    column.moisture = clamp(moisture, 0, 1);
  }

  public addMoistureAt(worldX: number, worldZ: number, amount: number): void {
    const column = this.getColumnAt(worldX, worldZ);
    if (!column) return;
    column.moisture = clamp(column.moisture + amount, 0, 1);
  }

  private _removeFromLayers(column: TerrainColumn, requestedVolume: number): {
    removed: number;
    dominantMaterial: MaterialId;
  } {
    let remaining = Math.min(requestedVolume, column.volume);
    let removed = 0;
    let dominantMaterial = column.material;
    let maxCutFromLayer = 0;

    while (remaining > 1e-7 && column.layers.length > 0) {
      const top = column.layers[column.layers.length - 1];
      const take = Math.min(remaining, top.volume);
      if (take > maxCutFromLayer) {
        maxCutFromLayer = take;
        dominantMaterial = top.material;
      }
      top.volume -= take;
this._materialVolume[top.material] = Math.max(0, this._materialVolume[top.material] - take);
      removed += take;
      remaining -= take;
      if (top.volume <= 1e-7) {
        column.layers.pop();
      }
    }

    this._syncColumnFromLayers(column);
    return { removed, dominantMaterial };
  }

  private _addToLayers(column: TerrainColumn, volume: number, material: MaterialId): void {
    if (volume <= 1e-6) return;
    this._materialVolume[material] += volume;
    const prevVol = column.volume;
    const top = column.layers[column.layers.length - 1];
    if (top && top.material === material) {
      top.volume += volume;
    } else {
      column.layers.push({ material, volume });
    }
    // Newly deposited soil loosens column surface compaction proportionally
    const totalVol = prevVol + volume;
    if (totalVol > 0) {
      column.compaction = clamp((column.compaction * prevVol) / totalVol, 0, 1);
    }
    this._syncColumnFromLayers(column);
  }

  public scoopAt(
    worldX: number,
    worldZ: number,
    amount: number,
    payload: { volume: number; material: MaterialId; capacity: number } = this.toolHeap,
    spillForwardDir?: { x: number; z: number },
  ): { removed: number; material: MaterialId } {
    const column = this.getColumnAt(worldX, worldZ);
    if (!column || column.volume <= 0.0001 || amount <= 0) {
      return { removed: 0, material: column?.material ?? MATERIALS.TOPSOIL };
    }
    // Keep at least a thin 0.15m bedrock floor so vehicles never fall out of world
    const minBedrockVol = 0.15 * this.cellArea;
    const available = Math.max(0, column.volume - minBedrockVol);
    if (available <= 1e-6) return { removed: 0, material: column.material };

    const props = MATERIAL_PROPS[column.material];
    const compactionResist = 1 + column.compaction * 1.1;
    const effectiveResist = props.dig * compactionResist;
    const desired = Math.min(amount / effectiveResist, available);

    const { removed, dominantMaterial } = this._removeFromLayers(column, desired);
    if (removed <= 0) return { removed: 0, material: dominantMaterial };

    const heapRoom = Math.max(0, payload.capacity - payload.volume);
    const toHeap = Math.min(removed, heapRoom);
    const spill = removed - toHeap;
    if (toHeap > 0) {
      payload.volume += toHeap;
      payload.material = dominantMaterial;
    }
    if (spill > 1e-7) {
      this._spillVolumeAt(worldX, worldZ, spill, dominantMaterial, spillForwardDir);
    }

    const { x, z } = this.worldToGrid(worldX, worldZ);
    this.wakeSlumpAt(x, z, 2);
    this.dirty = true;
    if (!this._batchEdit) {
      this._wakeWaterAround(worldX, worldZ, this.cellSize * 2.0);
      this._notifyChange();
    }
    return { removed, material: dominantMaterial };
  }

  public cutArea(
    worldX: number,
    worldZ: number,
    radius: number,
    amount: number,
    payload: { volume: number; material: MaterialId; capacity: number } = this.toolHeap,
    spillForwardDir?: { x: number; z: number },
  ): { removed: number; material: MaterialId } {
    this._batchEdit = true;
    const center = this.worldToGrid(worldX, worldZ);
    const radiusInCells = Math.max(1, Math.ceil(radius / this.cellSize));
    let removed = 0;
    let lastMaterial: MaterialId = MATERIALS.TOPSOIL;

    try {
      for (let dz = -radiusInCells; dz <= radiusInCells; dz += 1) {
        for (let dx = -radiusInCells; dx <= radiusInCells; dx += 1) {
          const distance = Math.hypot(dx, dz) * this.cellSize;
          if (distance > radius) continue;
          const gx = center.x + dx;
          const gz = center.z + dz;
          if (gx < 0 || gz < 0 || gx >= this.size || gz >= this.size) continue;
          const falloff = 1 - distance / (radius + this.cellSize);
          const world = this.gridToWorld(gx, gz);
          const res = this.scoopAt(world.x, world.z, amount * falloff, payload, spillForwardDir);
          if (res.removed > 0) {
            removed += res.removed;
            lastMaterial = res.material;
          }
        }
      }
    } finally {
      this._batchEdit = false;
      if (removed > 0) {
        this._wakeWaterAround(worldX, worldZ, radius + this.cellSize);
        this._notifyChange();
      }
    }
    return { removed, material: lastMaterial };
  }

  /**
   * Simulates real earthmoving shear: cuts soil from the active swath, pushes a fraction
   * forward into a live terrain bow-wave / wingtip windrow ahead of the blade or bucket,
   * and captures the rest into the tool's continuous heap without ever destroying mass.
   */
  public pushAndCutSoil(params: {
    worldX: number;
    worldZ: number;
    radius: number;
    amount: number;
    forwardDir: { x: number; z: number };
    rightDir: { x: number; z: number };
    pushFraction: number;
    payload: { volume: number; material: MaterialId; capacity: number };
  }): { cut: number; pushed: number; captured: number; material: MaterialId } {
    const {
      worldX,
      worldZ,
      radius,
      amount,
      forwardDir,
      rightDir,
      pushFraction,
      payload,
    } = params;

    this._batchEdit = true;
    const center = this.worldToGrid(worldX, worldZ);
    const radiusInCells = Math.max(1, Math.ceil(radius / this.cellSize));
    let totalCut = 0;
    let totalPushed = 0;
    let totalCaptured = 0;
    let lastMaterial: MaterialId = payload.material;
    const minBedrockVol = 0.15 * this.cellArea;

    try {
      for (let dz = -radiusInCells; dz <= radiusInCells; dz += 1) {
        for (let dx = -radiusInCells; dx <= radiusInCells; dx += 1) {
          const distance = Math.hypot(dx, dz) * this.cellSize;
          if (distance > radius) continue;
          const gx = center.x + dx;
          const gz = center.z + dz;
          if (gx < 0 || gz < 0 || gx >= this.size || gz >= this.size) continue;

          const col = this.columns[this.index(gx, gz)];
          const available = Math.max(0, col.volume - minBedrockVol);
          if (available <= 1e-6) continue;

          const falloff = 1 - distance / (radius + this.cellSize);
          const props = MATERIAL_PROPS[col.material];
          const resist = props.dig * (1 + col.compaction * 1.1);
          const desired = Math.min((amount * falloff) / resist, available);
          if (desired <= 1e-6) continue;

          const { removed, dominantMaterial } = this._removeFromLayers(col, desired);
          if (removed <= 0) continue;

          totalCut += removed;
          lastMaterial = dominantMaterial;

          const room = Math.max(0, payload.capacity - payload.volume);
          const wantCapture = removed * clamp(1 - pushFraction, 0, 1);
          const captured = Math.min(wantCapture, room);
          const pushed = removed - captured;

          if (captured > 0) {
            payload.volume += captured;
            payload.material = dominantMaterial;
            totalCaptured += captured;
          }

          if (pushed > 1e-7) {
            // Deposit pushed earth into a coherent bow-wave 1.0-1.6m ahead and slightly out to wingtips
            const wPos = this.gridToWorld(gx, gz);
            const lateralSign =
              (wPos.x - worldX) * rightDir.x + (wPos.z - worldZ) * rightDir.z >= 0 ? 1 : -1;
            const wingBias = room <= 0.15 ? 0.9 * lateralSign : 0.35 * lateralSign;
            const ahead1 = this.cellSize * 2.2;
            const ahead2 = this.cellSize * 3.0;

            const t1X = wPos.x + forwardDir.x * ahead1 + rightDir.x * wingBias * this.cellSize;
            const t1Z = wPos.z + forwardDir.z * ahead1 + rightDir.z * wingBias * this.cellSize;
            const t2X = wPos.x + forwardDir.x * ahead2 + rightDir.x * wingBias * 1.45 * this.cellSize;
            const t2Z = wPos.z + forwardDir.z * ahead2 + rightDir.z * wingBias * 1.45 * this.cellSize;

            const targetCol1 = this.getColumnAt(t1X, t1Z);
            const targetCol2 = this.getColumnAt(t2X, t2Z);
            if (targetCol1 && targetCol1 !== col && targetCol2 && targetCol2 !== col) {
              this._addToLayers(targetCol1, pushed * 0.65, dominantMaterial);
              this._addToLayers(targetCol2, pushed * 0.35, dominantMaterial);
            } else if (targetCol1 && targetCol1 !== col) {
              this._addToLayers(targetCol1, pushed, dominantMaterial);
            } else {
              this._spillVolumeAt(wPos.x, wPos.z, pushed, dominantMaterial, forwardDir);
            }
            totalPushed += pushed;
          }
        }
      }
    } finally {
      this._batchEdit = false;
      if (totalCut > 0) {
        this.dirty = true;
        this._wakeWaterAround(worldX, worldZ, radius + this.cellSize * 3.5);
        this._notifyChange();
      }
    }

    return {
      cut: totalCut,
      pushed: totalPushed,
      captured: totalCaptured,
      material: lastMaterial,
    };
  }

  /**
   * Live dynamic earthmoving swath: shears every terrain column in the blade/bucket
   * contact band down toward `edgeFloorY`, displacing `1 - captureFraction` forward
   * as a live bow-wave berm + side windrows on the terrain (so dirt never glues to a blade).
   */
  public shearAndDisplaceSwath(params: {
    edgeX: number;
    edgeZ: number;
    edgeFloorY: number;
    halfWidth: number;
    forwardDir: { x: number; z: number };
    rightDir: { x: number; z: number };
    maxVolumeBudget: number;
    captureFraction: number;
    payload: { volume: number; material: MaterialId; capacity: number };
  }): { cut: number; pushed: number; captured: number; material: MaterialId } {
    const {
      edgeX,
      edgeZ,
      edgeFloorY,
      halfWidth,
      forwardDir,
      rightDir,
      maxVolumeBudget,
      captureFraction,
      payload,
    } = params;

    if (maxVolumeBudget <= 1e-6) {
      return { cut: 0, pushed: 0, captured: 0, material: payload.material };
    }

    this._batchEdit = true;
    const reachCells = Math.ceil((halfWidth + 0.8) / this.cellSize);
    const center = this.worldToGrid(edgeX, edgeZ);
    const minBedrockVol = 0.15 * this.cellArea;

    let totalCut = 0;
    let totalPushed = 0;
    let totalCaptured = 0;
    let lastMaterial: MaterialId = payload.material;
    let remainingBudget = maxVolumeBudget;

    try {
      for (let dz = -reachCells; dz <= reachCells; dz += 1) {
        for (let dx = -reachCells; dx <= reachCells; dx += 1) {
          if (remainingBudget <= 1e-6) break;
          const gx = center.x + dx;
          const gz = center.z + dz;
          if (gx < 1 || gz < 1 || gx >= this.size - 1 || gz >= this.size - 1) continue;

          const wPos = this.gridToWorld(gx, gz);
          const relX = wPos.x - edgeX;
          const relZ = wPos.z - edgeZ;
          const lat = relX * rightDir.x + relZ * rightDir.z;
          const fwd = relX * forwardDir.x + relZ * forwardDir.z;

          if (Math.abs(lat) > halfWidth + 0.18 || fwd < -0.35 || fwd > 0.58) continue;

          const col = this.columns[this.index(gx, gz)];
          const excessH = col.height - edgeFloorY;
          if (excessH <= 0.004) continue;

          const available = Math.max(0, col.volume - minBedrockVol);
          if (available <= 1e-6) continue;

          const props = MATERIAL_PROPS[col.material];
          const resist = props.dig * (1 + col.compaction * 0.95);
          // Shear up to the blade floor elevation, throttled by soil resistance and budget
          const rawShearVol = excessH * this.cellArea;
          const desired = Math.min(rawShearVol / Math.sqrt(resist), remainingBudget / resist, available);
          if (desired <= 1e-6) continue;

          const { removed, dominantMaterial } = this._removeFromLayers(col, desired);
          if (removed <= 0) continue;

          totalCut += removed;
          remainingBudget = Math.max(0, remainingBudget - removed * resist);
          lastMaterial = dominantMaterial;

          const room = Math.max(0, payload.capacity - payload.volume);
          const wantCapture = removed * clamp(captureFraction, 0, 1);
          const captured = Math.min(wantCapture, room);
          const pushed = removed - captured;

          if (captured > 0) {
            payload.volume += captured;
            payload.material = dominantMaterial;
            totalCaptured += captured;
          }

          if (pushed > 1e-7) {
            const latSign = lat >= 0 ? 1 : -1;
            const wingRatio = clamp(Math.abs(lat) / Math.max(0.2, halfWidth), 0, 1);
            // Push dirt directly against the blade/bucket face so wave rolls locally instead of teleporting ahead
            const step1 = Math.max(0.42, this.cellSize * 1.15);
            const step2 = Math.max(0.45, this.cellSize * 1.25);
            const d1Fwd = step1 + (1 - wingRatio) * 0.12;
            const d1Lat = lat + latSign * wingRatio * 0.22;
            const t1X = edgeX + forwardDir.x * d1Fwd + rightDir.x * d1Lat;
            const t1Z = edgeZ + forwardDir.z * d1Fwd + rightDir.z * d1Lat;

            const d2Fwd = d1Fwd + step2;
            const d2Lat = lat + latSign * (0.2 + wingRatio * 0.42);
            const t2X = edgeX + forwardDir.x * d2Fwd + rightDir.x * d2Lat;
            const t2Z = edgeZ + forwardDir.z * d2Fwd + rightDir.z * d2Lat;

            const c1 = this.getColumnAt(t1X, t1Z);
            const c2 = this.getColumnAt(t2X, t2Z);
            if (c1 && c1 !== col && c2 && c2 !== col) {
              // Build at the face first; overflow progressively outward when face berm rises
              const spillOuter = c1.height > col.height + 0.24 ? 0.55 : 0.3;
              this._addToLayers(c1, pushed * (1 - spillOuter), dominantMaterial);
              this._addToLayers(c2, pushed * spillOuter, dominantMaterial);
            } else if (c1 && c1 !== col) {
              this._addToLayers(c1, pushed, dominantMaterial);
            } else {
              this._spillVolumeAt(wPos.x, wPos.z, pushed, dominantMaterial, forwardDir);
            }
            totalPushed += pushed;
          }
        }
      }
    } finally {
      this._batchEdit = false;
      if (totalCut > 0) {
        this.dirty = true;
        this._notifyChange();
      }
    }

    return {
      cut: totalCut,
      pushed: totalPushed,
      captured: totalCaptured,
      material: lastMaterial,
    };
  }

  /**
   * Gravity-driven continuous pouring under a tilted bucket lip or dump bed tailgate:
   * flows into lowest cells within the drop radius so poured soil settles naturally.
   */
  public pourSoilStream(
    worldX: number,
    worldZ: number,
    radius: number,
    amount: number,
    payload: { volume: number; material: MaterialId },
  ): number {
    if (amount <= 1e-6 || payload.volume <= 1e-6) return 0;
    const toPour = Math.min(amount, payload.volume);
    const center = this.worldToGrid(worldX, worldZ);
    const rCells = Math.max(1, Math.ceil(radius / this.cellSize));
    const candidates: Array<{ col: TerrainColumn; weight: number }> = [];
    let maxH = -Infinity;

    for (let dz = -rCells; dz <= rCells; dz += 1) {
      for (let dx = -rCells; dx <= rCells; dx += 1) {
        const dist = Math.hypot(dx, dz) * this.cellSize;
        if (dist > radius) continue;
        const gx = center.x + dx;
        const gz = center.z + dz;
        if (gx < 0 || gz < 0 || gx >= this.size || gz >= this.size) continue;
        const col = this.columns[this.index(gx, gz)];
        if (col.height > maxH) maxH = col.height;
        const radial = 1 - dist / (radius + this.cellSize);
        candidates.push({ col, weight: radial });
      }
    }

    if (candidates.length === 0) return 0;

    let totalWeight = 0;
    for (let i = 0; i < candidates.length; i += 1) {
      // Bias slightly toward lower pockets while preserving conical center pile
      const lowBias = 1 + clamp((maxH - candidates[i].col.height) * 1.4, 0, 1.5);
      candidates[i].weight *= lowBias;
      totalWeight += candidates[i].weight;
    }
    if (totalWeight <= 0) return 0;

    this._batchEdit = true;
    try {
      for (let i = 0; i < candidates.length; i += 1) {
        const share = toPour * (candidates[i].weight / totalWeight);
        this._addToLayers(candidates[i].col, share, payload.material);
      }
      payload.volume = Math.max(0, payload.volume - toPour);
      this.dirty = true;
    } finally {
      this._batchEdit = false;
      this._notifyChange();
    }
    return toPour;
  }

  /**
   * Zero-allocation lookup of which stratum MaterialId occupies height `y` in `column`.
   */
  public getMaterialAtHeight(column: TerrainColumn, y: number): MaterialId {
    if (!column || column.layers.length === 0) return MATERIALS.ROCK;
    const compScale = (1 - column.compaction * 0.16) / this.cellArea;
    let cursorY = 0;
    for (let i = 0; i < column.layers.length; i += 1) {
      const layer = column.layers[i];
      cursorY += layer.volume * compScale;
      if (y <= cursorY) return layer.material;
    }
    return column.layers[column.layers.length - 1].material;
  }

  /**
   * Slices & extracts discrete voxel cubes out of terrain columns overlapping an oriented
   * 3D cutting-edge swath above `edgeFloorY + fwd * floorSlopeFwd`, returning exact
   * (x, y, z, material, volume) cubes to relocate in 3D space.
   */
  public extractCubesInBox(params: {
    edgeX: number;
    edgeZ: number;
    edgeFloorY: number;
    floorSlopeFwd?: number;
    loosenCompaction?: boolean;
    halfWidth: number;
    forwardMin: number;
    forwardMax: number;
    forwardDir: { x: number; z: number };
    rightDir: { x: number; z: number };
    maxVolumeBudget: number;
    maxCubes?: number;
  }): { cubes: ExtractedCube[]; budgetSpent: number } {
    const {
      edgeX,
      edgeZ,
      edgeFloorY,
      floorSlopeFwd = 0,
      loosenCompaction = false,
      halfWidth,
      forwardMin,
      forwardMax,
      forwardDir,
      rightDir,
      maxVolumeBudget,
      maxCubes = 320,
    } = params;

    const cubes: ExtractedCube[] = [];
    if (maxVolumeBudget <= 1e-6) {
      return { cubes, budgetSpent: 0 };
    }

    this._batchEdit = true;
    const reachCells = Math.ceil((halfWidth + Math.max(Math.abs(forwardMin), Math.abs(forwardMax)) + 0.35) / this.cellSize);
    const center = this.worldToGrid(edgeX, edgeZ);
    const minBedrockVol = Math.max(0.20 * this.cellArea, this.cubeVolume * 2.0);
    const minCutHeight = this.cellSize * 0.28;

    let remainingBudget = maxVolumeBudget;
    let budgetSpent = 0;

    try {
      const steps = reachCells * 2 + 1;
      for (let sz = 0; sz < steps; sz += 1) {
        if (cubes.length >= maxCubes || remainingBudget <= 1e-6) break;
        const dz = sz === 0 ? 0 : sz % 2 === 1 ? (sz + 1) >> 1 : -(sz >> 1);
        const gz = center.z + dz;
        if (gz < 1 || gz >= this.size - 1) continue;

        for (let sx = 0; sx < steps; sx += 1) {
          if (cubes.length >= maxCubes || remainingBudget <= 1e-6) break;
          const dx = sx === 0 ? 0 : sx % 2 === 1 ? (sx + 1) >> 1 : -(sx >> 1);
          const gx = center.x + dx;
          if (gx < 1 || gx >= this.size - 1) continue;

          const wPos = this.gridToWorld(gx, gz);
          const relX = wPos.x - edgeX;
          const relZ = wPos.z - edgeZ;
          const lat = relX * rightDir.x + relZ * rightDir.z;
          const fwd = relX * forwardDir.x + relZ * forwardDir.z;

          if (Math.abs(lat) > halfWidth + this.cellSize * 0.35 || fwd < forwardMin || fwd > forwardMax) {
            continue;
          }

          const col = this.columns[this.index(gx, gz)];
          const localCutY = edgeFloorY + fwd * floorSlopeFwd;
          const excessH = col.height - localCutY;
          if (excessH < minCutHeight) continue;

          const available = Math.max(0, col.volume - minBedrockVol);
          if (available <= 1e-6) continue;

          const props = MATERIAL_PROPS[col.material];
          const resist = props.dig * (1 + col.compaction * 0.9);
          const compInv = 1 / Math.max(0.5, 1 - col.compaction * 0.16);
          const excessVol = excessH * this.cellArea * compInv;

          // Clay breaks into slightly larger cohesive clods while sand/topsoil shears freely
          const chunkMul = col.material === MATERIALS.CLAY ? 1.16 : col.material === MATERIALS.ROCK ? 0.85 : 1.0;
          const desired = Math.min(excessVol, this.cubeVolume * chunkMul, available);
          if (desired < this.cubeVolume * 0.22) continue;

          const cost = desired * resist;
          if (cost > remainingBudget) {
            // Allow shaving a partial cube only if remaining budget is still sizable (>= 40% of a cube)
            const affordable = remainingBudget / resist;
            if (affordable < this.cubeVolume * 0.42) continue;
            const prevH = col.height;
            col.compaction = Math.max(0.02, col.compaction * (loosenCompaction ? 0.48 : 0.72));
            const { removed, dominantMaterial } = this._removeFromLayers(col, Math.min(affordable, available));
            if (removed <= 1e-6) continue;
            remainingBudget = Math.max(0, remainingBudget - removed * resist);
            budgetSpent += removed * resist;
            this.wakeSlumpAt(gx, gz, 2);
            cubes.push({
              worldX: wPos.x,
              worldY: Math.max(localCutY + this.cellSize * 0.35, prevH - this.cellSize * 0.42),
              worldZ: wPos.z,
              material: dominantMaterial,
              volume: removed,
            });
            continue;
          }

          const prevH = col.height;
          col.compaction = Math.max(0.02, col.compaction * (loosenCompaction ? 0.48 : 0.72));
          const { removed, dominantMaterial } = this._removeFromLayers(col, desired);
          if (removed <= 1e-6) continue;
          remainingBudget = Math.max(0, remainingBudget - removed * resist);
          budgetSpent += removed * resist;
          this.wakeSlumpAt(gx, gz, 2);
          cubes.push({
            worldX: wPos.x,
            worldY: Math.max(localCutY + this.cellSize * 0.35, prevH - this.cellSize * 0.45),
            worldZ: wPos.z,
            material: dominantMaterial,
            volume: removed,
          });
        }
      }
    } finally {
      this._batchEdit = false;
      if (cubes.length > 0) {
        this.dirty = true;
        this._notifyChange();
      }
    }

    return { cubes, budgetSpent };
  }

  /**
   * Compacts soil under a bucket belly / heel press and optionally smooths/grades high
   * micro-peaks into adjacent low ruts (back-dragging), strictly conserving exact mass.
   */
  public compactAndGradeSwath(params: {
    edgeX: number;
    edgeZ: number;
    edgeFloorY: number;
    halfWidth: number;
    forwardMin: number;
    forwardMax: number;
    forwardDir: { x: number; z: number };
    rightDir: { x: number; z: number };
    compactDelta: number;
    gradeStrength: number;
  }): { compactedCells: number; gradedVolume: number } {
    const {
      edgeX,
      edgeZ,
      edgeFloorY,
      halfWidth,
      forwardMin,
      forwardMax,
      forwardDir,
      rightDir,
      compactDelta,
      gradeStrength,
    } = params;

    let compactedCells = 0;
    let gradedVolume = 0;
    const reachCells = Math.ceil((halfWidth + Math.max(Math.abs(forwardMin), Math.abs(forwardMax)) + 0.35) / this.cellSize);
    const center = this.worldToGrid(edgeX, edgeZ);
    const minKeepVol = 0.20 * this.cellArea;

    this._batchEdit = true;
    try {
      for (let dz = -reachCells; dz <= reachCells; dz += 1) {
        const gz = center.z + dz;
        if (gz < 1 || gz >= this.size - 1) continue;
        for (let dx = -reachCells; dx <= reachCells; dx += 1) {
          const gx = center.x + dx;
          if (gx < 1 || gx >= this.size - 1) continue;

          const wPos = this.gridToWorld(gx, gz);
          const relX = wPos.x - edgeX;
          const relZ = wPos.z - edgeZ;
          const lat = relX * rightDir.x + relZ * rightDir.z;
          const fwd = relX * forwardDir.x + relZ * forwardDir.z;
          if (Math.abs(lat) > halfWidth + this.cellSize * 0.25 || fwd < forwardMin || fwd > forwardMax) {
            continue;
          }

          const col = this.columns[this.index(gx, gz)];
          if (col.height < edgeFloorY - 0.32) continue;

          let modified = false;
          if (compactDelta > 0 && col.material !== MATERIALS.ROCK && col.compaction < 0.94) {
            const softness =
              col.material === MATERIALS.GRAVEL
                ? 0.45
                : col.material === MATERIALS.CLAY
                  ? 0.72 + col.moisture * 0.3
                  : 1.0 + col.moisture * 0.4;
            const prevComp = col.compaction;
            col.compaction = clamp(col.compaction + compactDelta * softness, 0, 0.94);
            if (col.compaction > prevComp + 1e-4) {
              col.height = this.heightFromColumn(col);
              compactedCells += 1;
              modified = true;
            }
          }

          // Back-grading: shave small excess above edgeFloorY and push into lowest neighbor
          if (gradeStrength > 0 && col.height > edgeFloorY + 0.02 && col.volume > minKeepVol) {
            let lowestCol: TerrainColumn | null = null;
            let lowestH = col.height - 0.02;
            let lx = gx;
            let lz = gz;
            for (let n = 0; n < NEIGHBORS_8.length; n += 1) {
              const nx = gx + NEIGHBORS_8[n][0];
              const nz = gz + NEIGHBORS_8[n][1];
              if (nx < 0 || nz < 0 || nx >= this.size || nz >= this.size) continue;
              const cand = this.columns[this.index(nx, nz)];
              if (cand.height < lowestH) {
                lowestH = cand.height;
                lowestCol = cand;
                lx = nx;
                lz = nz;
              }
            }
            if (lowestCol) {
              const resist = Math.max(0.4, MATERIAL_PROPS[col.material].dig);
              const shaveVol = Math.min(
                (col.volume - minKeepVol) * 0.35,
                ((col.height - edgeFloorY) * this.cellArea * gradeStrength) / resist,
                this.cubeVolume * 1.4,
              );
              if (shaveVol > 1e-5) {
                const { removed, dominantMaterial } = this._removeFromLayers(col, shaveVol);
                if (removed > 0) {
                  this._addToLayers(lowestCol, removed, dominantMaterial);
                  this.wakeSlumpAt(lx, lz, 1);
                  gradedVolume += removed;
                  modified = true;
                }
              }
            }
          }

          if (modified) {
            this.wakeSlumpAt(gx, gz, 1);
          }
        }
      }
    } finally {
      this._batchEdit = false;
      if (compactedCells > 0 || gradedVolume > 0) {
        this.dirty = true;
        this._notifyChange();
      }
    }

    return { compactedCells, gradedVolume };
  }

  /**
   * Relocates a settled voxel cube back onto the terrain grid at (worldX, worldZ),
   * conserving exact volume and material layer.
   */
  public placeCubeAt(worldX: number, worldZ: number, volume: number, material: MaterialId): boolean {
    if (volume <= 1e-7) return false;
    const { x, z } = this.worldToGrid(worldX, worldZ);
    const col = this.columns[this.index(x, z)];
    if (!col) return false;

    // Prevent narrow vertical spires when multiple cubes settle onto the same spot:
    // if this column is already steeper than its repose slope above a neighbor, roll most mass downslope.
    let lowestCol: TerrainColumn | null = null;
    let lowestH = col.height;
    let lx = x;
    let lz = z;
    for (let n = 0; n < NEIGHBORS_8.length; n += 1) {
      const nx = x + NEIGHBORS_8[n][0];
      const nz = z + NEIGHBORS_8[n][1];
      if (nx < 0 || nz < 0 || nx >= this.size || nz >= this.size) continue;
      const cand = this.columns[this.index(nx, nz)];
      if (cand.height < lowestH) {
        lowestH = cand.height;
        lowestCol = cand;
        lx = nx;
        lz = nz;
      }
    }

    const maxStep = this.cellSize * this.stableSlope(col) * 1.15;
    if (lowestCol && col.height - lowestH > maxStep) {
      this._addToLayers(col, volume * 0.25, material);
      this._addToLayers(lowestCol, volume * 0.75, material);
      this.wakeSlumpAt(lx, lz, 2);
    } else {
      this._addToLayers(col, volume, material);
    }
    this.wakeSlumpAt(x, z, 2);
    this._wakeWaterAround(worldX, worldZ, this.cellSize * 2.5);
    this.dirty = true;
    if (!this._batchEdit) this._notifyChange();
    return true;
  }

  private _spillVolumeAt(
    worldX: number,
    worldZ: number,
    amount: number,
    material: MaterialId,
    forwardDir?: { x: number; z: number },
  ): void {
    const { x, z } = this.worldToGrid(worldX, worldZ);
    let target: TerrainColumn | null = null;
    let bestScore = Infinity;

    for (const [dx, dz] of NEIGHBORS_8) {
      const nx = x + dx;
      const nz = z + dz;
      if (nx < 0 || nz < 0 || nx >= this.size || nz >= this.size) continue;
      const candidate = this.columns[this.index(nx, nz)];
      let score = candidate.height;
      // Bias spilled berm ahead of a dozer blade
      if (forwardDir) {
        const len = Math.hypot(dx, dz) || 1;
        const align = (dx / len) * forwardDir.x + (dz / len) * forwardDir.z;
        score -= align * 0.45;
      }
      if (score < bestScore) {
        bestScore = score;
        target = candidate;
      }
    }
    if (!target) target = this.columns[this.index(x, z)];
    this._addToLayers(target, amount, material);
  }

  public depositAt(
    worldX: number,
    worldZ: number,
    amount: number,
    payload?: { volume: number; material: MaterialId } | null,
    overrideMaterial?: MaterialId,
  ): number {
    const source = payload === undefined ? this.toolHeap : payload;
    if (source) {
      if (source.volume <= 0) return 0;
      const column = this.getColumnAt(worldX, worldZ);
      if (!column) return 0;
      const deposited = Math.min(amount, source.volume);
      this._addToLayers(column, deposited, overrideMaterial ?? source.material);
      source.volume -= deposited;
      this.dirty = true;
      if (!this._batchEdit) this._notifyChange();
      return deposited;
    }

    // Free pour mode (e.g. brush adding fresh mass, updates initialVolume to preserve audit)
    const column = this.getColumnAt(worldX, worldZ);
    if (!column) return 0;
    this._addToLayers(column, amount, overrideMaterial ?? MATERIALS.TOPSOIL);
    this.initialVolume += amount;
    this.dirty = true;
    if (!this._batchEdit) this._notifyChange();
    return amount;
  }

  public depositArea(
    worldX: number,
    worldZ: number,
    radius: number,
    amount: number,
    payload: { volume: number; material: MaterialId } | null = this.toolHeap,
    overrideMaterial?: MaterialId,
  ): number {
    if (payload && payload.volume <= 0) return 0;
    const center = this.worldToGrid(worldX, worldZ);
    const radiusInCells = Math.max(1, Math.ceil(radius / this.cellSize));
    let deposited = 0;
    this._batchEdit = true;
    try {
      for (let dz = -radiusInCells; dz <= radiusInCells; dz += 1) {
        for (let dx = -radiusInCells; dx <= radiusInCells; dx += 1) {
          const distance = Math.hypot(dx, dz) * this.cellSize;
          if (distance > radius) continue;
          const gx = center.x + dx;
          const gz = center.z + dz;
          if (gx < 0 || gz < 0 || gx >= this.size || gz >= this.size) continue;
          const falloff = 1 - distance / (radius + this.cellSize);
          const world = this.gridToWorld(gx, gz);
          deposited += this.depositAt(world.x, world.z, amount * falloff, payload, overrideMaterial);
          if (payload && payload.volume <= 0) break;
        }
        if (payload && payload.volume <= 0) break;
      }
    } finally {
      this._batchEdit = false;
      if (deposited > 0) this._notifyChange();
    }
    return deposited;
  }

  /**
   * Wheel/track rutting & soil compaction:
   * Compresses column vertically while conserving volume, and when load/slip is high
   * on soft uncompacted ground, displaces a small fraction laterally to form real ruts & side berms.
   */
  public applyWheelRut(
    worldX: number,
    worldZ: number,
    loadFactor: number,
    slipFactor: number,
    dt: number,
    lateralDir?: { x: number; z: number },
  ): number {
    const { x, z } = this.worldToGrid(worldX, worldZ);
    const column = this.columns[this.index(x, z)];
    if (!column) return 0;

    const softness =
      column.material === MATERIALS.ROCK
        ? 0.02
        : column.material === MATERIALS.GRAVEL
          ? 0.12
          : column.material === MATERIALS.CLAY
            ? 0.24 + column.moisture * 0.22
            : 0.36;
    const looseBonus = 1 + Math.max(0, 0.35 - column.compaction) * 1.15;
    const wetFactor = 1 + column.moisture * 0.85;
    const prevHeight = column.height;

    const compactionDelta = loadFactor * dt * 0.11 * softness * wetFactor;
    column.compaction = clamp(column.compaction + compactionDelta, 0, 1);

    // Lateral rut displacement on soft/wet ground under heavy load or wheel slip
    const rutStrength = clamp((loadFactor * 0.45 + slipFactor * 0.85) * softness * wetFactor * looseBonus, 0, 1);
    const minKeepVol = 0.25 * this.cellArea;
    if (rutStrength > 0.05 && column.volume > minKeepVol) {
      const displaceVol = Math.min(
        (column.volume - minKeepVol) * 0.25,
        rutStrength * dt * 0.022 * this.cellArea,
      );
      if (displaceVol > 1e-6) {
        const { removed, dominantMaterial } = this._removeFromLayers(column, displaceVol);
        if (removed > 0) {
          // Displace outward to side neighbors to raise subtle rut shoulders
          const sideA = lateralDir
            ? this.worldToGrid(
                worldX + lateralDir.x * this.cellSize,
                worldZ + lateralDir.z * this.cellSize,
              )
            : { x: clamp(x + 1, 0, this.size - 1), z };
          const sideB = lateralDir
            ? this.worldToGrid(
                worldX - lateralDir.x * this.cellSize,
                worldZ - lateralDir.z * this.cellSize,
              )
            : { x: clamp(x - 1, 0, this.size - 1), z };
          this._addToLayers(this.columns[this.index(sideA.x, sideA.z)], removed * 0.5, dominantMaterial);
          this._addToLayers(this.columns[this.index(sideB.x, sideB.z)], removed * 0.5, dominantMaterial);
        }
      }
    }

    column.height = this.heightFromColumn(column);
    const sink = Math.max(0, prevHeight - column.height);
    if (sink > 1e-5) {
      this.wakeSlumpAt(x, z, 2);
      this._wakeWaterAround(worldX, worldZ, this.cellSize * 2.0);
      this.dirty = true;
    }
    return sink;
  }

  public getTotalMassKg(): number {
    let kg = 0;
    for (const material of Object.values(MATERIALS)) {
      kg += this._materialVolume[material] * MATERIAL_PROPS[material].density;
    }
    return kg;
  }

  public getInitialMassKg(): number {
    let kg = this._externalInitialMassKg;
    for (const material of Object.values(MATERIALS)) {
      kg += this._initialMaterialVolume[material] * MATERIAL_PROPS[material].density;
    }
    return kg;
  }

  /** Adds non-terrain solids (e.g. destructible site structures) to the original mass baseline. */
  public registerExternalDebrisVolume(volume: number, material: MaterialId): void {
    if (!Number.isFinite(volume) || volume <= 0) return;
    this._externalInitialMassKg += volume * MATERIAL_PROPS[material].density;
  }

  private _rebuildMaterialVolumeTotals(): void {
    this._materialVolume.fill(0);
    for (const column of this.columns) {
      for (const layer of column.layers) {
        this._materialVolume[layer.material] += Math.max(0, layer.volume);
      }
    }
  }

  /** Rebuilds current mass totals after a save snapshot has replaced column layers. */
  public rebuildMassLedgerAfterRestore(): void {
    this._rebuildMaterialVolumeTotals();
  }
  public getGridVolume(): number {
    return this._totalGridVolume;
  }

  public recalculateGridVolume(): number {
    let total = 0;
    for (let i = 0; i < this.columns.length; i += 1) {
      total += this.columns[i].volume;
    }
    this._totalGridVolume = total;
    return total;
  }

  public syncColumnAfterRestore(column: TerrainColumn): void {
    this._syncColumnFromLayers(column);
  }

  public markAllDirty(): void {
    this.wakeAllSlump();
    this.dirty = true;
    if (!this._batchEdit) this._notifyChange();
  }

  public getMassBalance(extraPayloads: ReadonlyArray<{ volume: number }> = []): {
    grid: number;
    heap: number;
    total: number;
    initial: number;
  } {
    const grid = this.getGridVolume();
    const payloadVolume = extraPayloads.reduce((sum, p) => sum + p.volume, 0);
    return {
      grid,
      heap: this.toolHeap.volume,
      total: grid + this.toolHeap.volume + payloadVolume,
      initial: this.initialVolume,
    };
  }

  public stableSlope(column: TerrainColumn): number {
    const props = MATERIAL_PROPS[column.material];
    let slope = props.angle;
    if (column.material === MATERIALS.SAND || column.material === MATERIALS.TOPSOIL) {
      // Damp sand holds slightly steeper briefly, saturated sand slumps shallow
      slope *= column.moisture < 0.25 ? 1 + column.moisture * 0.15 : 1 - (column.moisture - 0.25) * 0.48;
    } else if (column.material === MATERIALS.CLAY) {
      slope *= column.moisture > 0.50 ? 1 - (column.moisture - 0.50) * 0.55 : 1 + column.moisture * 0.14;
    }
    // Freshly dumped / loose soil settles flatter until wheel-compacted
    const loosePenalty = column.compaction < 0.14 ? 0.88 + column.compaction * 0.85 : 1;
    slope *= (1 + column.compaction * 0.24) * loosePenalty;
    return Math.max(0.20, slope);
  }

  public slump(): boolean {
    if (!this._slumpAnyActive) return false;

    let changed = false;
    let stillActive = false;
    const size = this.size;
    const cs = this.cellSize;
    const cellArea = this.cellArea;
    const minSlumpVol = 0.16 * cellArea;
    const cols = this.columns;
    const active = this._slumpActive;
    const candIdx = this._slumpCandIdx;
    const candX = this._slumpCandX;
    const candZ = this._slumpCandZ;
    const candExcess = this._slumpCandExcess;

    for (let z = 1; z < size - 1; z += 1) {
      const rowOff = z * size;
      for (let x = 1; x < size - 1; x += 1) {
        const idx = rowOff + x;
        if (active[idx] === 0) continue;

        const source = cols[idx];
        if (source.volume <= minSlumpVol) {
          active[idx] = 0;
          continue;
        }

        const maxSlope = this.stableSlope(source);
        let maxExcess = 0;
        let totalExcess = 0;
        let candCount = 0;

        for (let n = 0; n < 8; n += 1) {
          const nx = x + NEIGHBORS_8[n][0];
          const nz = z + NEIGHBORS_8[n][1];
          const nIdx = nz * size + nx;
          const candidate = cols[nIdx];
          if (candidate.height >= source.height) continue;
          const slope = (source.height - candidate.height) / (NEIGHBOR_DISTS_8[n] * cs);
          if (slope > maxSlope) {
            const excess = slope - maxSlope;
            totalExcess += excess;
            if (excess > maxExcess) maxExcess = excess;
            candIdx[candCount] = nIdx;
            candX[candCount] = nx;
            candZ[candCount] = nz;
            candExcess[candCount] = excess;
            candCount += 1;
          }
        }

        if (candCount === 0 || totalExcess <= 0) {
          active[idx] = 0;
          continue;
        }

        const transfer = Math.min(source.volume * 0.18, maxExcess * cs * 0.32 * cellArea);
        if (transfer <= 1e-5) {
          active[idx] = 0;
          continue;
        }

        const { removed, dominantMaterial } = this._removeFromLayers(source, transfer);
        if (removed > 0) {
          this.wakeSlumpAt(x, z, 1);
          for (let i = 0; i < candCount; i += 1) {
            const share = removed * (candExcess[i] / totalExcess);
            this._addToLayers(cols[candIdx[i]], share, dominantMaterial);
            this.wakeSlumpAt(candX[i], candZ[i], 1);
          }
          changed = true;
          stillActive = true;
        } else {
          active[idx] = 0;
        }
      }
    }

    this._slumpAnyActive = stillActive;
    if (changed) {
      this.dirty = true;
      if (!this._batchEdit) this._notifyChange();
    }
    return changed;
  }

  private _wakeWaterAround(worldX: number, worldZ: number, radius: number): void {
    this.onWaterWake?.(
      worldX - radius,
      worldZ - radius,
      worldX + radius,
      worldZ + radius,
    );
  }

  private _notifyChange(): void {
    if (this.onChange) this.onChange(this);
  }

  public serialize(): TerrainSerialized {
    return {
      size: this.size,
      cellSize: this.cellSize,
      heap: { ...this.toolHeap },
      columns: this.columns.map((c) => ({
        material: c.material,
        height: c.height,
        volume: c.volume,
        compaction: c.compaction,
        moisture: c.moisture,
        layers: c.layers.map((l) => ({ ...l })),
      })),
    };
  }

  public deserialize(data: TerrainSerialized): boolean {
    if (!data || data.size !== this.size || data.cellSize !== this.cellSize) return false;
    if (!Array.isArray(data.columns) || data.columns.length !== this.columns.length) return false;
    this.columns = data.columns.map((c) => ({
      material: c.material,
      height: c.height,
      volume: c.volume,
      compaction: c.compaction,
      moisture: c.moisture,
      layers: Array.isArray(c.layers)
        ? c.layers.map((l) => ({
            material: l.material,
            volume: l.volume ?? (l as unknown as { thickness?: number }).thickness ?? 0,
          }))
        : [{ material: c.material, volume: c.volume }],
    }));
    this.recalculateGridVolume();
    this._rebuildMaterialVolumeTotals();
    this._initialMaterialVolume.set(this._materialVolume);
    this.toolHeap = {
      volume: data.heap?.volume ?? 0,
      material: data.heap?.material ?? MATERIALS.TOPSOIL,
      capacity: data.heap?.capacity ?? 8,
    };
    this.initialVolume = this.getGridVolume() + this.toolHeap.volume;
    this._slumpActive.fill(0);
    this._slumpAnyActive = false;
    this.dirty = true;
    this._notifyChange();
    return true;
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}
