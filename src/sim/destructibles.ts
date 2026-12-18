import { MATERIAL_PROPS, MATERIALS, type MaterialId } from './materials';
import type { TerrainCore } from './terrainCore';

export type DestructibleKind = 'concrete' | 'brick' | 'timber' | 'boulder';

export interface DestructibleBlock {
  id: number;
  structureId: string;
  gx: number;
  gy: number;
  gz: number;
  x: number;
  y: number;
  z: number;
  size: number;
  kind: DestructibleKind;
  soilEquivalent: MaterialId;
  colorHex: number;
  strength: number; // Impulse threshold (N*s) / energy required to shatter
  hp: number;
  maxHp: number;
  grounded: boolean;
  alive: boolean;
}

export interface DestructibleFractureEvent {
  brokenBlocks: DestructibleBlock[];
  collapsedBlocks: DestructibleBlock[];
  totalAddedVolume: number;
}

const NEIGHBOR_6: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

const KIND_SPECS: Record<
  DestructibleKind,
  { strength: number; hp: number; color: number; soil: MaterialId }
> = {
  timber: { strength: 2200, hp: 100, color: 0x9c6b3b, soil: MATERIALS.TOPSOIL },
  brick: { strength: 4200, hp: 180, color: 0xa64b35, soil: MATERIALS.GRAVEL },
  concrete: { strength: 6200, hp: 260, color: 0x9a9c99, soil: MATERIALS.GRAVEL },
  boulder: { strength: 7800, hp: 340, color: 0x6f7378, soil: MATERIALS.ROCK },
};

/**
 * Teardown-inspired discrete voxel structures with local fracture thresholds
 * and BFS structural collapse when supporting base voxels are destroyed.
 */
export class DestructibleWorld {
  public readonly blocks: DestructibleBlock[] = [];
  public dirty = true;
  private readonly structureLookup = new Map<string, Map<string, DestructibleBlock>>();

  public generateQuarryStructures(terrain: TerrainCore): void {
    this.blocks.length = 0;
    this.structureLookup.clear();

    // 1. Concrete & Brick Ford Barrier Wall blocking the West ford road around (-8.8, -0.6)
    this._addBoxStructure(terrain, {
      structureId: 'ford_barrier',
      centerX: -8.8,
      centerZ: -0.6,
      nx: 11,
      ny: 4,
      nz: 2,
      blockSize: 0.28,
      kind: 'concrete',
      topKind: 'brick',
    });

    // 2. Shatterable Quarry Boulders flanking the West ford barrier and North-West trail
    this._addBoulderCluster(terrain, 'ford_boulder_west', -10.8, -1.8, 4, 3, 4, 0.28);
    this._addBoulderCluster(terrain, 'ford_boulder_east', -6.6, -1.5, 4, 3, 3, 0.28);
    this._addBoulderCluster(terrain, 'north_boulder', 3.4, -9.8, 5, 4, 4, 0.28);

    // 3. Timber Quarry Guard Shack & Supply Crates near (4.4, 0.4)
    this._addTimberShack(terrain, 'timber_shack', 4.4, 0.4, 0.26);

    // 4. Stacked Timber Crates near (-3.8, -0.4)
    this._addBoxStructure(terrain, {
      structureId: 'supply_crates',
      centerX: -3.6,
      centerZ: -0.2,
      nx: 4,
      ny: 4,
      nz: 3,
      blockSize: 0.26,
      kind: 'timber',
    });

    for (const block of this.blocks) {
      if (block.alive) {
        terrain.registerExternalDebrisVolume(block.size ** 3, block.soilEquivalent);
      }
    }
    this.dirty = true;
  }

  public getTotalMassKg(): number {
    let massKg = 0;
    for (const block of this.blocks) {
      if (!block.alive) continue;
      massKg += block.size ** 3 * MATERIAL_PROPS[block.soilEquivalent].density;
    }
    return massKg;
  }

  private _key(gx: number, gy: number, gz: number): string {
    return `${gx},${gy},${gz}`;
  }

  private _pushBlock(
    structureId: string,
    gx: number,
    gy: number,
    gz: number,
    x: number,
    y: number,
    z: number,
    size: number,
    kind: DestructibleKind,
  ): void {
    const spec = KIND_SPECS[kind];
    const block: DestructibleBlock = {
      id: this.blocks.length,
      structureId,
      gx,
      gy,
      gz,
      x,
      y,
      z,
      size,
      kind,
      soilEquivalent: spec.soil,
      colorHex: spec.color,
      strength: spec.strength,
      hp: spec.hp,
      maxHp: spec.hp,
      grounded: gy === 0,
      alive: true,
    };
    this.blocks.push(block);
    let map = this.structureLookup.get(structureId);
    if (!map) {
      map = new Map<string, DestructibleBlock>();
      this.structureLookup.set(structureId, map);
    }
    map.set(this._key(gx, gy, gz), block);
  }

  private _addBoxStructure(
    terrain: TerrainCore,
    opts: {
      structureId: string;
      centerX: number;
      centerZ: number;
      nx: number;
      ny: number;
      nz: number;
      blockSize: number;
      kind: DestructibleKind;
      topKind?: DestructibleKind;
    },
  ): void {
    const { structureId, centerX, centerZ, nx, ny, nz, blockSize, kind, topKind } = opts;
    const baseY = terrain.getSurfaceHeightBilinear(centerX, centerZ);
    const halfX = ((nx - 1) * blockSize) * 0.5;
    const halfZ = ((nz - 1) * blockSize) * 0.5;

    for (let gy = 0; gy < ny; gy += 1) {
      for (let gz = 0; gz < nz; gz += 1) {
        for (let gx = 0; gx < nx; gx += 1) {
          const wx = centerX - halfX + gx * blockSize;
          const wz = centerZ - halfZ + gz * blockSize;
          const groundY = Math.max(baseY - 0.08, terrain.getSurfaceHeightBilinear(wx, wz));
          const wy = groundY + (gy + 0.5) * blockSize;
          const k = topKind && gy >= ny - 1 ? topKind : kind;
          this._pushBlock(structureId, gx, gy, gz, wx, wy, wz, blockSize, k);
        }
      }
    }
  }

  private _addBoulderCluster(
    terrain: TerrainCore,
    structureId: string,
    centerX: number,
    centerZ: number,
    nx: number,
    ny: number,
    nz: number,
    blockSize: number,
  ): void {
    const cx = (nx - 1) * 0.5;
    const cy = (ny - 1) * 0.35;
    const cz = (nz - 1) * 0.5;
    const maxR = Math.max(nx, ny, nz) * 0.54;
    const baseY = terrain.getSurfaceHeightBilinear(centerX, centerZ);

    for (let gy = 0; gy < ny; gy += 1) {
      for (let gz = 0; gz < nz; gz += 1) {
        for (let gx = 0; gx < nx; gx += 1) {
          const dist = Math.hypot((gx - cx) * 0.95, (gy - cy) * 1.1, (gz - cz) * 0.95);
          if (dist > maxR && gy > 0) continue;
          const wx = centerX + (gx - cx) * blockSize;
          const wz = centerZ + (gz - cz) * blockSize;
          const wy = baseY + (gy + 0.5) * blockSize;
          this._pushBlock(structureId, gx, gy, gz, wx, wy, wz, blockSize, 'boulder');
        }
      }
    }
  }

  private _addTimberShack(
    terrain: TerrainCore,
    structureId: string,
    centerX: number,
    centerZ: number,
    blockSize: number,
  ): void {
    const nx = 6;
    const ny = 5;
    const nz = 6;
    const baseY = terrain.getSurfaceHeightBilinear(centerX, centerZ);
    const halfX = ((nx - 1) * blockSize) * 0.5;
    const halfZ = ((nz - 1) * blockSize) * 0.5;

    for (let gy = 0; gy < ny; gy += 1) {
      for (let gz = 0; gz < nz; gz += 1) {
        for (let gx = 0; gx < nx; gx += 1) {
          const isCorner = (gx === 0 || gx === nx - 1) && (gz === 0 || gz === nz - 1);
          const isWall = gx === 0 || gx === nx - 1 || gz === 0 || gz === nz - 1;
          const isDoorway = gz === nz - 1 && (gx === 2 || gx === 3) && gy < 3;
          const isRoof = gy === ny - 1;
          if (!isRoof && (!isWall || isDoorway)) continue;
          if (!isRoof && gy === 2 && !isCorner && (gx === 2 || gx === 3)) continue;

          const wx = centerX - halfX + gx * blockSize;
          const wz = centerZ - halfZ + gz * blockSize;
          const wy = baseY + (gy + 0.5) * blockSize;
          const kind: DestructibleKind = gy === 0 ? 'brick' : 'timber';
          this._pushBlock(structureId, gx, gy, gz, wx, wy, wz, blockSize, kind);
        }
      }
    }
  }

  /**
   * Tests a sphere (vehicle bumper, blade edge, bucket lip, or roller drum) against all intact blocks.
   * Blocks hit with sufficient kinetic momentum fracture off and trigger BFS structural collapse
   * on any disconnected upper voxels.
   */
  public applyImpactSphere(params: {
    x: number;
    y: number;
    z: number;
    radius: number;
    impulseNs: number;
  }): DestructibleFractureEvent {
    const { x, y, z, radius, impulseNs } = params;
    const brokenBlocks: DestructibleBlock[] = [];
    const affectedStructures = new Set<string>();
    const rSq = radius * radius;

    for (let i = 0; i < this.blocks.length; i += 1) {
      const b = this.blocks[i];
      if (!b.alive) continue;
      const dx = b.x - x;
      const dy = b.y - y;
      const dz = b.z - z;
      const hitRadius = radius + b.size * 0.58;
      if (dx * dx + dy * dy + dz * dz > hitRadius * hitRadius) continue;

      const distFactor = 1 - Math.min(0.75, Math.hypot(dx, dy, dz) / Math.max(0.2, radius + b.size));
      const dmg = (impulseNs / Math.max(100, b.strength)) * 120 * Math.max(0.25, distFactor);
      if (dmg < 6 && impulseNs < b.strength * 0.4) continue;

      b.hp -= dmg;
      if (b.hp <= 0) {
        b.alive = false;
        brokenBlocks.push(b);
        affectedStructures.add(b.structureId);
      }
    }

    const collapsedBlocks: DestructibleBlock[] = [];
    if (affectedStructures.size > 0) {
      for (const sid of affectedStructures) {
        const collapsed = this._resolveStructuralCollapse(sid);
        collapsedBlocks.push(...collapsed);
      }
      this.dirty = true;
    }

    let totalAddedVolume = 0;
    for (let i = 0; i < brokenBlocks.length; i += 1) {
      const s = brokenBlocks[i].size;
      totalAddedVolume += s * s * s;
    }
    for (let i = 0; i < collapsedBlocks.length; i += 1) {
      const s = collapsedBlocks[i].size;
      totalAddedVolume += s * s * s;
    }

    // Ignore unused warning on rSq in case minification checks
    void rSq;

    return {
      brokenBlocks,
      collapsedBlocks,
      totalAddedVolume,
    };
  }

  private _resolveStructuralCollapse(structureId: string): DestructibleBlock[] {
    const map = this.structureLookup.get(structureId);
    if (!map) return [];

    const visited = new Set<number>();
    const queue: DestructibleBlock[] = [];

    for (const block of map.values()) {
      if (block.alive && block.grounded) {
        visited.add(block.id);
        queue.push(block);
      }
    }

    let head = 0;
    while (head < queue.length) {
      const cur = queue[head];
      head += 1;
      for (let n = 0; n < NEIGHBOR_6.length; n += 1) {
        const [dx, dy, dz] = NEIGHBOR_6[n];
        const nb = map.get(this._key(cur.gx + dx, cur.gy + dy, cur.gz + dz));
        if (nb && nb.alive && !visited.has(nb.id)) {
          visited.add(nb.id);
          queue.push(nb);
        }
      }
    }

    const collapsed: DestructibleBlock[] = [];
    for (const block of map.values()) {
      if (block.alive && !visited.has(block.id)) {
        block.alive = false;
        collapsed.push(block);
      }
    }
    return collapsed;
  }

  /**
   * Computes pushback resistance against alive obstacle blocks colliding with a moving hull/tool.
   */
  public findBlockingContact(
    x: number,
    y: number,
    z: number,
    halfWidth: number,
    halfHeight: number,
  ): { hit: boolean; pushX: number; pushZ: number; blockCount: number } {
    let sumPushX = 0;
    let sumPushZ = 0;
    let count = 0;
    const reach = halfWidth + 0.25;

    for (let i = 0; i < this.blocks.length; i += 1) {
      const b = this.blocks[i];
      if (!b.alive) continue;
      if (Math.abs(b.y - y) > halfHeight + b.size * 0.6) continue;
      const dx = x - b.x;
      const dz = z - b.z;
      const distSq = dx * dx + dz * dz;
      const minSep = reach + b.size * 0.45;
      if (distSq < minSep * minSep && distSq > 1e-6) {
        const dist = Math.sqrt(distSq);
        const overlap = minSep - dist;
        sumPushX += (dx / dist) * overlap;
        sumPushZ += (dz / dist) * overlap;
        count += 1;
      }
    }

    return {
      hit: count > 0,
      pushX: count > 0 ? sumPushX / count : 0,
      pushZ: count > 0 ? sumPushZ / count : 0,
      blockCount: count,
    };
  }

  public getStructureIntactFraction(structureIds: readonly string[]): number {
    let total = 0;
    let alive = 0;
    for (let i = 0; i < this.blocks.length; i += 1) {
      const b = this.blocks[i];
      if (!structureIds.includes(b.structureId)) continue;
      total += 1;
      if (b.alive) alive += 1;
    }
    return total > 0 ? alive / total : 0;
  }

  public serializeAliveMask(): Uint8Array {
    const mask = new Uint8Array(this.blocks.length);
    for (let i = 0; i < this.blocks.length; i += 1) {
      mask[i] = this.blocks[i].alive ? 1 : 0;
    }
    return mask;
  }

  public deserializeAliveMask(mask: Uint8Array): boolean {
    if (!mask || mask.length !== this.blocks.length) return false;
    for (let i = 0; i < this.blocks.length; i += 1) {
      const isAlive = mask[i] > 0;
      this.blocks[i].alive = isAlive;
      this.blocks[i].hp = isAlive ? this.blocks[i].maxHp : 0;
    }
    this.dirty = true;
    return true;
  }
}
