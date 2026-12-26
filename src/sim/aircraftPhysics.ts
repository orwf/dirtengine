import { MATERIALS, type MaterialId } from './materials';
import type { TerrainCore } from './terrainCore';

export type AircraftPartId =
  | 'left-wing' | 'right-wing' | 'horizontal-tail' | 'vertical-tail'
  | 'left-engine' | 'right-engine' | 'nose' | 'fuselage';

export interface StructuralPart {
  id: AircraftPartId;
  maxLoadFactor: number;
  stress: number;
  fatigue: number;
  attached: boolean;
  massKg: number;
}

export interface WingLoadInput {
  liftN: number;
  aerodynamicDragN: number;
  bendingMomentNm: number;
  torsionMomentNm: number;
  structuralLimitNm: number;
  dt: number;
}

/** Integrates visible structural strain and accumulated fatigue at a fixed physics step. */
export function solveWingStress(part: StructuralPart, input: WingLoadInput): {
  stress: number;
  strain: number;
  shouldFail: boolean;
} {
  const bending = Math.abs(input.bendingMomentNm) / Math.max(1, input.structuralLimitNm);
  const torsion = Math.abs(input.torsionMomentNm) / Math.max(1, input.structuralLimitNm * 0.62);
  const aerodynamic = Math.abs(input.liftN) / Math.max(1, part.maxLoadFactor * 9.81 * part.massKg);
  const instantaneous = Math.max(bending, torsion, aerodynamic);
  const overload = Math.max(0, instantaneous - 0.72);
  part.fatigue = Math.min(2, part.fatigue + overload * overload * input.dt * 0.34);
  part.stress = Math.max(0, Math.min(1.5, instantaneous + part.fatigue * 0.2));
  const effectiveLimit = Math.max(0.35, 1 - part.fatigue * 0.38);
  return {
    stress: part.stress,
    strain: Math.min(0.16, part.stress * 0.035),
    shouldFail: part.attached && (instantaneous >= effectiveLimit || part.fatigue >= 1.35),
  };
}

export interface ImpactInput {
  speedMs: number;
  massKg: number;
  contactAreaM2: number;
  soilStrength: number;
  position: { x: number; z: number };
  direction: { x: number; z: number };
}

export interface ImpactResult {
  energyJ: number;
  craterRadiusM: number;
  removedVolumeM3: number;
  displacedVolumeM3: number;
  peakDepthM: number;
}

/**
 * Converts impact energy into a mass-conserving crater. Excavated material is
 * redistributed as a low ejecta berm; terrain remains authoritative and can slump.
 */
export function applyAircraftImpactCrater(terrain: TerrainCore, input: ImpactInput): ImpactResult {
  const speed = Math.max(0, input.speedMs);
  const mass = Math.max(0, input.massKg);
  const energyJ = 0.5 * mass * speed * speed;
  const strength = Math.max(0.2, input.soilStrength);
  const craterRadiusM = Math.max(0.45, Math.min(9, Math.pow(energyJ / (strength * 95000), 0.31)));
  const cellRadius = Math.max(1, Math.ceil(craterRadiusM / terrain.cellSize));
  const center = terrain.worldToGrid(input.position.x, input.position.z);
  const maxRadius = craterRadiusM;
  let removedVolumeM3 = 0;
  let peakDepthM = 0;
  const ejecta: Array<{ x: number; z: number; volume: number; material: MaterialId }> = [];
  const payload = { volume: 0, material: MATERIALS.TOPSOIL as MaterialId, capacity: Number.MAX_SAFE_INTEGER };

  for (let dz = -cellRadius; dz <= cellRadius; dz += 1) {
    for (let dx = -cellRadius; dx <= cellRadius; dx += 1) {
      const gx = center.x + dx;
      const gz = center.z + dz;
      if (gx < 1 || gz < 1 || gx >= terrain.size - 1 || gz >= terrain.size - 1) continue;
      const distance = Math.hypot(dx, dz) * terrain.cellSize;
      if (distance > maxRadius) continue;
      const normalized = distance / maxRadius;
      const bowl = Math.pow(1 - normalized * normalized, 1.65);
      const requestedDepth = Math.min(2.8, (energyJ / Math.max(1, mass * 9.81)) * 0.075) * bowl;
      if (requestedDepth <= 0.002) continue;
      const world = terrain.gridToWorld(gx, gz);
      const before = terrain.getColumnAt(world.x, world.z);
      const material = before?.material ?? MATERIALS.TOPSOIL;
      const requestedVolume = requestedDepth * terrain.cellArea;
      const result = terrain.scoopAt(world.x, world.z, requestedVolume * strength, payload);
      removedVolumeM3 += result.removed;
      peakDepthM = Math.max(peakDepthM, result.removed / terrain.cellArea);
      if (result.removed > 0) ejecta.push({ x: world.x, z: world.z, volume: result.removed, material: result.material });
    }
  }

  // Place most ejecta just outside the rim in a broad, directional debris apron.
  let displacedVolumeM3 = 0;
  const dirLength = Math.hypot(input.direction.x, input.direction.z) || 1;
  const dirX = input.direction.x / dirLength;
  const dirZ = input.direction.z / dirLength;
  for (const item of ejecta) {
    const radialX = item.x - input.position.x;
    const radialZ = item.z - input.position.z;
    const radialLength = Math.hypot(radialX, radialZ) || 1;
    const ejectX = input.position.x + (radialX / radialLength) * (maxRadius * 1.18) + dirX * maxRadius * 0.12;
    const ejectZ = input.position.z + (radialZ / radialLength) * (maxRadius * 1.18) + dirZ * maxRadius * 0.12;
    const share = item.volume * 0.92;
    if (terrain.placeCubeAt(ejectX, ejectZ, share, item.material)) displacedVolumeM3 += share;
    else if (terrain.placeCubeAt(item.x, item.z, share, item.material)) displacedVolumeM3 += share;
  }

  terrain.wakeSlumpAt(center.x, center.z, cellRadius + 2);
  terrain.onChange?.(terrain);
  return { energyJ, craterRadiusM, removedVolumeM3, displacedVolumeM3, peakDepthM };
}
