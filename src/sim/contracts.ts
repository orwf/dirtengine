import type { DestructibleWorld } from './destructibles';
import { clamp, type TerrainCore } from './terrainCore';

export interface ContractStatus {
  id: 'clear_ford' | 'river_crossing' | 'compact_pad';
  title: string;
  subtitle: string;
  progress: number; // 0..1
  completed: boolean;
  detail: string;
}

export interface BridgeSlabState {
  deployed: boolean;
  x: number;
  y: number;
  z: number;
  length: number;
  width: number;
}

export const FORD_CLEAR_STRUCTURES = ['ford_barrier'] as const;

export const BRIDGE_TARGET = {
  x: -9.0,
  z: -6.15,
  length: 7.4,
  width: 4.2,
} as const;

export const COMPACT_PAD_ZONE = {
  x: 0.0,
  z: 1.4,
  halfW: 3.8,
  halfD: 2.2,
} as const;

/**
 * RoadCraft-inspired site engineering contracts evaluated directly from live
 * TerrainCore elevation/compaction, DestructibleWorld obstacles, and bridge deployment.
 */
export class ContractManager {
  public bridge: BridgeSlabState = {
    deployed: false,
    x: BRIDGE_TARGET.x,
    y: 2.08,
    z: BRIDGE_TARGET.z,
    length: BRIDGE_TARGET.length,
    width: BRIDGE_TARGET.width,
  };

  public reset(): void {
    this.bridge.deployed = false;
  }

  public canDeployBridge(vehicleX: number, vehicleZ: number, destructibles: DestructibleWorld): boolean {
    if (this.bridge.deployed) return false;
    const distToFord = Math.hypot(vehicleX - BRIDGE_TARGET.x, vehicleZ - BRIDGE_TARGET.z);
    if (distToFord > 11.5) return false;
    const intactFrac = destructibles.getStructureIntactFraction(FORD_CLEAR_STRUCTURES);
    return intactFrac <= 0.35;
  }

  public deployBridge(terrain: TerrainCore): void {
    const southBankY = terrain.getSurfaceHeightBilinear(BRIDGE_TARGET.x, BRIDGE_TARGET.z + 3.8);
    const northBankY = terrain.getSurfaceHeightBilinear(BRIDGE_TARGET.x, BRIDGE_TARGET.z - 3.8);
    this.bridge.y = Math.max(2.04, Math.min(2.45, Math.max(southBankY, northBankY) + 0.08));
    this.bridge.deployed = true;
  }

  public evaluate(terrain: TerrainCore, destructibles: DestructibleWorld): ContractStatus[] {
    // 1. Demolish / clear the Concrete Ford Barrier
    const intactFrac = destructibles.getStructureIntactFraction(FORD_CLEAR_STRUCTURES);
    const clearProg = clamp((1 - intactFrac) / 0.75, 0, 1);
    const clearDone = intactFrac <= 0.25;

    // 2. River crossing: either deploy prefabricated Steel Bridge [X] OR build & compact a gravel causeway >= 1.94m above river water
    let fordCols = 0;
    let filledCols = 0;
    let avgComp = 0;
    const step = Math.max(0.25, terrain.cellSize * 2.5);
    for (let wx = BRIDGE_TARGET.x - 1.25; wx <= BRIDGE_TARGET.x + 1.25; wx += step) {
      const centerZ = terrain.getRiverCenterZ(wx);
      for (let dz = -1.25; dz <= 1.25; dz += step) {
        const info = terrain.getSurfaceInfo(wx, centerZ + dz);
        fordCols += 1;
        avgComp += info.compaction;
        if (info.height >= 1.94) filledCols += 1;
      }
    }
    const fillFrac = fordCols > 0 ? filledCols / fordCols : 0;
    const fordComp = fordCols > 0 ? avgComp / fordCols : 0;
    const earthCausewayProg = clamp(fillFrac * 0.65 + clamp(fordComp / 0.62, 0, 1) * 0.35, 0, 1);
    const crossingDone = this.bridge.deployed || (fillFrac >= 0.78 && fordComp >= 0.62);
    const crossingProg = crossingDone ? 1 : earthCausewayProg;

    // 3. Compact & Grade South Haul Pad (RoadCraft Compactor / Roller job)
    let padCols = 0;
    let padCompSum = 0;
    let padCompactedCols = 0;
    for (let wx = COMPACT_PAD_ZONE.x - COMPACT_PAD_ZONE.halfW; wx <= COMPACT_PAD_ZONE.x + COMPACT_PAD_ZONE.halfW; wx += step) {
      for (let wz = COMPACT_PAD_ZONE.z - COMPACT_PAD_ZONE.halfD; wz <= COMPACT_PAD_ZONE.z + COMPACT_PAD_ZONE.halfD; wz += step) {
        const info = terrain.getSurfaceInfo(wx, wz);
        padCols += 1;
        padCompSum += info.compaction;
        if (info.compaction >= 0.56) padCompactedCols += 1;
      }
    }
    const meanPadComp = padCols > 0 ? padCompSum / padCols : 0;
    const padCoverage = padCols > 0 ? padCompactedCols / padCols : 0;
    const padDone = meanPadComp >= 0.56 && padCoverage >= 0.65;
    const padProg = clamp((meanPadComp / 0.56) * 0.5 + (padCoverage / 0.65) * 0.5, 0, 1);

    return [
      {
        id: 'clear_ford',
        title: 'Breach Ford Barrier',
        subtitle: 'Ram & shatter the concrete ford wall (-9, -1)',
        progress: clearDone ? 1 : clearProg,
        completed: clearDone,
        detail: clearDone
          ? 'Ford approach cleared'
          : `${Math.round((1 - intactFrac) * 100)}% / 75% demolished`,
      },
      {
        id: 'river_crossing',
        title: 'Establish River Crossing',
        subtitle: 'Dump & compact ford fill OR press [X] at ford for bridge',
        progress: crossingProg,
        completed: crossingDone,
        detail: this.bridge.deployed
          ? 'Steel bridge slab deployed'
          : `${Math.round(fillFrac * 100)}% raised · ${Math.round(fordComp * 100)}% compacted`,
      },
      {
        id: 'compact_pad',
        title: 'Compact Haul Apron',
        subtitle: 'Roll [4] Compactor across south yard apron (0, 1.4)',
        progress: padDone ? 1 : padProg,
        completed: padDone,
        detail: padDone
          ? `${Math.round(meanPadComp * 100)}% density achieved`
          : `${Math.round(meanPadComp * 100)}% / 56% density`,
      },
    ];
  }
}
