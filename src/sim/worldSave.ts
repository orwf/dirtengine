import { MATERIALS, type MaterialId } from './materials';
import type { TerrainCore, ToolPayload } from './terrainCore';
import type { WaterCore } from './waterCore';
import type { DestructibleWorld } from './destructibles';
import type { BridgeSlabState } from './contracts';

export interface VehicleSaveData {
  selectedIndex: number;
  payloads: ToolPayload[];
  transforms?: Array<{
    pos: [number, number, number];
    quat: [number, number, number, number];
    toolLift: number;
    toolTilt: number;
    awd?: boolean;
    diffLock?: boolean;
    lowGear?: boolean;
    winchAnchorId?: string | null;
    winchRestLength?: number;
  }>;
}

export interface VehicleSerializable {
  serialize(): VehicleSaveData;
  deserialize(data: VehicleSaveData): boolean;
}

export interface BinaryWorldSnapshot {
  version: 3;
  savedAt: number;
  size: number;
  cellSize: number;
  initialVolume: number;
  heap: { volume: number; material: MaterialId; capacity: number };
  totalLayers: number;
  compaction: Uint8Array;
  moisture: Uint8Array;
  layerCounts: Uint8Array;
  layerMaterials: Uint8Array;
  layerVolumes: Float32Array;
  waterDepth: Float32Array;
  destructibleAlive: Uint8Array;
  bridge: BridgeSlabState | null;
  vehicles: VehicleSaveData | null;
}

/**
 * Packs the full 720x720 multi-layer terrain grid, water surface, destructible block mask,
 * deployable bridge state, and vehicles into compact TypedArrays (zero verbose JSON).
 */
export function encodeWorldBinary(params: {
  terrain: TerrainCore;
  water: WaterCore;
  vehicles?: VehicleSerializable | null;
  destructibles?: DestructibleWorld | null;
  bridge?: BridgeSlabState | null;
}): BinaryWorldSnapshot {
  const { terrain, water, vehicles = null, destructibles = null, bridge = null } = params;
  const cols = terrain.columns;
  const n = cols.length;

  const compaction = new Uint8Array(n);
  const moisture = new Uint8Array(n);
  const layerCounts = new Uint8Array(n);

  let totalLayers = 0;
  for (let i = 0; i < n; i += 1) {
    const col = cols[i];
    compaction[i] = Math.max(0, Math.min(255, Math.round(col.compaction * 255)));
    moisture[i] = Math.max(0, Math.min(255, Math.round(col.moisture * 255)));
    const lc = Math.min(255, col.layers.length);
    layerCounts[i] = lc;
    totalLayers += lc;
  }

  const layerMaterials = new Uint8Array(totalLayers);
  const layerVolumes = new Float32Array(totalLayers);
  let cursor = 0;
  for (let i = 0; i < n; i += 1) {
    const layers = cols[i].layers;
    const lc = layerCounts[i];
    for (let k = 0; k < lc; k += 1) {
      layerMaterials[cursor] = layers[k].material;
      layerVolumes[cursor] = layers[k].volume;
      cursor += 1;
    }
  }

  return {
    version: 3,
    savedAt: Date.now(),
    size: terrain.size,
    cellSize: terrain.cellSize,
    initialVolume: terrain.initialVolume,
    heap: { ...terrain.toolHeap },
    totalLayers,
    compaction,
    moisture,
    layerCounts,
    layerMaterials,
    layerVolumes,
    waterDepth: new Float32Array(water.depth),
    destructibleAlive: destructibles ? destructibles.serializeAliveMask() : new Uint8Array(0),
    bridge: bridge ? { ...bridge } : null,
    vehicles: vehicles ? vehicles.serialize() : null,
  };
}

/**
 * Restores a compact BinaryWorldSnapshot back into TerrainCore, WaterCore,
 * DestructibleWorld, bridge state, and VehicleSystem.
 */
export function decodeWorldBinary(
  snapshot: BinaryWorldSnapshot,
  targets: {
    terrain: TerrainCore;
    water: WaterCore;
    vehicles?: VehicleSerializable | null;
    destructibles?: DestructibleWorld | null;
    bridge?: BridgeSlabState | null;
  },
): boolean {
  const { terrain, water, vehicles = null, destructibles = null, bridge = null } = targets;
  if (!snapshot || snapshot.version !== 3) return false;
  if (snapshot.size !== terrain.size || Math.abs(snapshot.cellSize - terrain.cellSize) > 1e-6) {
    return false;
  }
  const n = terrain.columns.length;
  if (
    !snapshot.compaction ||
    snapshot.compaction.length !== n ||
    snapshot.moisture.length !== n ||
    snapshot.layerCounts.length !== n ||
    snapshot.waterDepth.length !== n
  ) {
    return false;
  }

  const cols = terrain.columns;
  let cursor = 0;
  for (let i = 0; i < n; i += 1) {
    const col = cols[i];
    col.compaction = snapshot.compaction[i] / 255;
    col.moisture = snapshot.moisture[i] / 255;
    const lc = snapshot.layerCounts[i];
    const nextLayers = col.layers;
    nextLayers.length = 0;
    for (let k = 0; k < lc; k += 1) {
      const mat = snapshot.layerMaterials[cursor] as MaterialId;
      const vol = snapshot.layerVolumes[cursor];
      if (vol > 1e-7) {
        nextLayers.push({ material: mat, volume: vol });
      }
      cursor += 1;
    }
    terrain.syncColumnAfterRestore(col);
  }

  terrain.toolHeap = {
    volume: snapshot.heap?.volume ?? 0,
    material: snapshot.heap?.material ?? MATERIALS.TOPSOIL,
    capacity: snapshot.heap?.capacity ?? 8,
  };
  terrain.initialVolume =
    Number.isFinite(snapshot.initialVolume) && snapshot.initialVolume > 0
      ? snapshot.initialVolume
      : terrain.getGridVolume() + terrain.toolHeap.volume;
  terrain.rebuildMassLedgerAfterRestore();
  terrain.markAllDirty();

  water.depth.set(snapshot.waterDepth);
  let anyWater = false;
  for (let i = 0; i < water.depth.length; i += 1) {
    if (water.depth[i] > 0.003) {
      anyWater = true;
      break;
    }
  }
  water.hasSurfaceWater = anyWater;
  water.riverSeeded = anyWater;
  water.dirty = true;

  if (destructibles && snapshot.destructibleAlive.length > 0) {
    destructibles.deserializeAliveMask(snapshot.destructibleAlive);
  }
  if (bridge && snapshot.bridge) {
    bridge.deployed = Boolean(snapshot.bridge.deployed);
    bridge.x = snapshot.bridge.x;
    bridge.y = snapshot.bridge.y;
    bridge.z = snapshot.bridge.z;
    bridge.length = snapshot.bridge.length;
    bridge.width = snapshot.bridge.width;
  }
  if (vehicles && snapshot.vehicles) {
    vehicles.deserialize(snapshot.vehicles);
  }
  return true;
}

const DB_NAME = 'dirtworks-idb-v1';
const STORE_NAME = 'world';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export class WorldSave {
  private readonly key: string;
  private savingPromise: Promise<void> | null = null;

  constructor(key = 'quarry-main-v3') {
    this.key = key;
  }

  public async saveAsync(params: {
    terrain: TerrainCore;
    water: WaterCore;
    vehicles?: VehicleSerializable | null;
    destructibles?: DestructibleWorld | null;
    bridge?: BridgeSlabState | null;
  }): Promise<number> {
    const snapshot = encodeWorldBinary(params);
    try {
      const db = await openDb();
      const op = new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(snapshot, this.key);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error('Failed to write IndexedDB'));
        };
      });
      this.savingPromise = op;
      await op;
    } catch {
      // Ignore IndexedDB quota/private-mode errors
    } finally {
      this.savingPromise = null;
    }
    return snapshot.savedAt;
  }

  public async loadAsync(targets: {
    terrain: TerrainCore;
    water: WaterCore;
    vehicles?: VehicleSerializable | null;
    destructibles?: DestructibleWorld | null;
    bridge?: BridgeSlabState | null;
  }): Promise<{ loaded: boolean; savedAt: number | null }> {
    try {
      if (this.savingPromise) await this.savingPromise;
      const db = await openDb();
      const snapshot = await new Promise<BinaryWorldSnapshot | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(this.key);
        req.onsuccess = () => {
          db.close();
          resolve(req.result as BinaryWorldSnapshot | undefined);
        };
        req.onerror = () => {
          db.close();
          reject(req.error ?? new Error('Failed to read IndexedDB'));
        };
      });
      if (!snapshot) return { loaded: false, savedAt: null };
      const ok = decodeWorldBinary(snapshot, targets);
      return { loaded: ok, savedAt: ok ? snapshot.savedAt : null };
    } catch {
      return { loaded: false, savedAt: null };
    }
  }

  public async clearAsync(): Promise<void> {
    try {
      const db = await openDb();
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(this.key);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      });
    } catch {
      // Ignore
    }
  }
}
