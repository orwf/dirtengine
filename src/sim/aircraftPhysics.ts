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
  /** Signed bending direction: -1 bends down, +1 bends up. */
  bendDirection?: number;
  /** Effective half-span from the wing root to the measured section. */
  spanM?: number;
  /** Effective flexural stiffness EI in N m². */
  stiffnessNm2?: number;
  /** Aircraft mass carried by this wing, not the wing's own structural mass. */
  loadBearingMassKg?: number;
}

export type StressBand = 'green' | 'yellow' | 'orange' | 'red';

export interface WingStressState {
  stress: number;
  strain: number;
  deflectionM: number;
  colorHex: number;
  band: StressBand;
  shouldFail: boolean;
}

/** Smoothly blends the requested green → yellow → orange → red stress ramp. */
export function stressColor(stress: number): { colorHex: number; band: StressBand } {
  const t = Math.max(0, Math.min(1, stress));
  const stops = [
    { at: 0, color: [0x32, 0xcd, 0x68], band: 'green' as const },
    { at: 0.48, color: [0xf0, 0xd4, 0x36], band: 'yellow' as const },
    { at: 0.76, color: [0xf0, 0x8a, 0x28], band: 'orange' as const },
    { at: 1, color: [0xe8, 0x32, 0x32], band: 'red' as const },
  ];
  let index = 0;
  while (index < stops.length - 2 && t > stops[index + 1].at) index += 1;
  const a = stops[index];
  const b = stops[index + 1];
  const f = (t - a.at) / (b.at - a.at);
  const rgb = a.color.map((channel, i) => Math.round(channel + (b.color[i] - channel) * f));
  return {
    colorHex: (rgb[0] << 16) | (rgb[1] << 8) | rgb[2],
    band: t >= 1 ? 'red' : a.band,
  };
}

/**
 * Fixed-step wing beam approximation. Deflection is signed and bounded for rendering;
 * fatigue accumulates under repeated overload rather than making a single gust fatal.
 */
export function solveWingStress(part: StructuralPart, input: WingLoadInput): WingStressState {
  const dt = Math.max(0, Math.min(0.1, Number.isFinite(input.dt) ? input.dt : 0));
  const limit = Math.max(1, input.structuralLimitNm);
  const bending = Math.abs(input.bendingMomentNm) / limit;
  const torsion = Math.abs(input.torsionMomentNm) / Math.max(1, limit * 0.62);
  const aerodynamic = Math.abs(input.liftN) /
    Math.max(1, part.maxLoadFactor * 9.81 * Math.max(1, input.loadBearingMassKg ?? part.massKg));
  const dragRatio = Math.abs(input.aerodynamicDragN) /
    Math.max(1, part.massKg * 9.81 * 0.35);
  const instantaneous = Math.max(bending, torsion, aerodynamic, dragRatio * 0.22);
  const overload = Math.max(0, instantaneous - 0.68);
  const recovery = instantaneous < 0.42 ? 0.018 * dt : 0;
  part.fatigue = Math.max(0, Math.min(2, part.fatigue +
    overload * overload * dt * 0.42 - recovery));
  part.stress = Math.max(0, Math.min(1.5, instantaneous + part.fatigue * 0.18));
  const effectiveLimit = Math.max(0.35, 1 - part.fatigue * 0.34);
  const span = Math.max(0.1, input.spanM ?? 4.5);
  const stiffness = Math.max(1000, input.stiffnessNm2 ?? 2.8e6);
  const signedMoment = input.bendingMomentNm * (input.bendDirection ?? 1);
  const deflectionM = Math.max(-span * 0.22, Math.min(span * 0.22,
    (signedMoment * span * span) / (6 * stiffness)));
  const visualStress = Math.max(0, Math.min(1, part.stress));
  const color = stressColor(visualStress);
  return {
    stress: part.stress,
    strain: Math.min(0.16, part.stress * 0.035),
    deflectionM,
    colorHex: color.colorHex,
    band: color.band,
    shouldFail: part.attached && (instantaneous >= effectiveLimit || part.fatigue >= 1.35),
  };
}

export interface Vector3Like { x: number; y: number; z: number }

export interface AircraftMotion {
  position: Vector3Like;
  velocity: Vector3Like;
  angularVelocity: Vector3Like;
}

export interface DetachedAircraftPart {
  id: AircraftPartId | 'debris';
  massKg: number;
  position: Vector3Like;
  velocity: Vector3Like;
  angularVelocity: Vector3Like;
  radiusM: number;
  integrity: number;
  age: number;
  grounded: boolean;
}

export interface BreakupResult {
  detached: AircraftPartId[];
  debris: DetachedAircraftPart[];
  impactEnergyJ: number;
  severity: number;
}

/** Velocity at a point on a rotating aircraft includes ω × r, preserving momentum on separation. */
export function velocityAtOffset(motion: AircraftMotion, offset: Vector3Like): Vector3Like {
  return {
    x: motion.velocity.x + motion.angularVelocity.y * offset.z - motion.angularVelocity.z * offset.y,
    y: motion.velocity.y + motion.angularVelocity.z * offset.x - motion.angularVelocity.x * offset.z,
    z: motion.velocity.z + motion.angularVelocity.x * offset.y - motion.angularVelocity.y * offset.x,
  };
}

/** Impact severity is energy-per-aircraft-mass, not a binary explode switch. */
export function evaluateCrashBreakup(
  motion: AircraftMotion,
  aircraftMassKg: number,
  impactNormalSpeedMs: number,
  parts: StructuralPart[],
  offsets: Partial<Record<AircraftPartId, Vector3Like>> = {},
): BreakupResult {
  const mass = Math.max(1, aircraftMassKg);
  const speed = Math.max(0, impactNormalSpeedMs);
  const impactEnergyJ = 0.5 * mass * speed * speed;
  const severity = Math.max(0, Math.min(1, (speed - 7) / 48));
  const detached: AircraftPartId[] = [];
  const debris: DetachedAircraftPart[] = [];
  const defaultOffsets: Record<AircraftPartId, Vector3Like> = {
    'left-wing': { x: -4.8, y: 0, z: 0 }, 'right-wing': { x: 4.8, y: 0, z: 0 },
    'horizontal-tail': { x: 0, y: 0, z: 5.2 }, 'vertical-tail': { x: 0, y: 1.1, z: 5.1 },
    'left-engine': { x: -1.2, y: -0.2, z: -1.4 }, 'right-engine': { x: 1.2, y: -0.2, z: -1.4 },
    nose: { x: 0, y: 0, z: -4.2 }, fuselage: { x: 0, y: 0, z: 0 },
  };
  for (const part of parts) {
    if (!part.attached) continue;
    const structuralWeakness = Math.max(part.stress, part.fatigue * 0.72);
    const threshold = part.id.includes('wing') ? 0.46 : part.id.includes('tail') ? 0.58 : 0.82;
    if (severity < threshold && structuralWeakness < 0.92) continue;
    const offset = offsets[part.id] ?? defaultOffsets[part.id];
    const pointVelocity = velocityAtOffset(motion, offset);
    part.attached = false;
    detached.push(part.id);
    debris.push({
      id: part.id, massKg: Math.max(1, part.massKg), position: {
        x: motion.position.x + offset.x, y: motion.position.y + offset.y, z: motion.position.z + offset.z,
      },
      velocity: {
        x: pointVelocity.x + offset.x * severity * 0.12,
        y: pointVelocity.y + 1.5 * severity,
        z: pointVelocity.z + offset.z * severity * 0.12,
      },
      angularVelocity: {
        x: motion.angularVelocity.x + (offset.z * 0.08),
        y: motion.angularVelocity.y + (offset.x * 0.08),
        z: motion.angularVelocity.z + (offset.y * 0.08),
      },
      radiusM: Math.max(0.18, Math.cbrt(part.massKg / 180)),
      integrity: Math.max(0.08, 1 - severity * 0.82),
      age: 0,
      grounded: false,
    });
  }
  // High-energy impacts shed small secondary fragments without replacing the major sections.
  if (severity > 0.72) {
    const fragmentCount = Math.min(18, Math.floor((severity - 0.68) * 52));
    for (let i = 0; i < fragmentCount; i += 1) {
      const angle = (i / Math.max(1, fragmentCount)) * Math.PI * 2;
      const offset = { x: Math.cos(angle) * 1.1, y: 0.2 + (i % 3) * 0.16, z: Math.sin(angle) * 1.1 };
      const base = velocityAtOffset(motion, offset);
      debris.push({
        id: 'debris', massKg: Math.max(0.4, mass * 0.0008), position: {
          x: motion.position.x + offset.x, y: motion.position.y + offset.y, z: motion.position.z + offset.z,
        },
        velocity: {
          x: base.x + Math.cos(angle) * severity * 7,
          y: base.y + severity * (2 + (i % 4)),
          z: base.z + Math.sin(angle) * severity * 7,
        },
        angularVelocity: { x: angle * 0.3, y: -angle * 0.2, z: angle * 0.16 },
        radiusM: 0.12 + (i % 4) * 0.035, integrity: 0.35, age: 0, grounded: false,
      });
    }
  }
  return { detached, debris, impactEnergyJ, severity };
}

/** Lightweight rigid-body integration for detached sections; caller supplies terrain height. */
export function stepAircraftDebris(
  debris: DetachedAircraftPart[],
  dt: number,
  getGroundHeight: (x: number, z: number) => number,
): void {
  const step = Math.max(0, Math.min(0.05, dt));
  for (const piece of debris) {
    if (piece.grounded) continue;
    piece.age += step;
    piece.velocity.y -= 9.81 * step;
    piece.velocity.x *= Math.max(0, 1 - 0.018 * step);
    piece.velocity.z *= Math.max(0, 1 - 0.018 * step);
    piece.position.x += piece.velocity.x * step;
    piece.position.y += piece.velocity.y * step;
    piece.position.z += piece.velocity.z * step;
    piece.angularVelocity.x *= Math.max(0, 1 - 0.08 * step);
    piece.angularVelocity.y *= Math.max(0, 1 - 0.08 * step);
    piece.angularVelocity.z *= Math.max(0, 1 - 0.08 * step);
    const ground = getGroundHeight(piece.position.x, piece.position.z);
    if (piece.position.y - piece.radiusM <= ground) {
      piece.position.y = ground + piece.radiusM;
      if (Math.abs(piece.velocity.y) > 1.4 && piece.integrity > 0.16) {
        piece.velocity.y = -piece.velocity.y * 0.18;
        piece.velocity.x *= 0.72;
        piece.velocity.z *= 0.72;
        piece.integrity *= 0.72;
      } else {
        piece.velocity.x *= 0.22;
        piece.velocity.z *= 0.22;
        piece.velocity.y = 0;
        piece.grounded = true;
      }
    }
  }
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
 * Cuts a shallow impact bowl into the real stratified terrain and redistributes
 * excavated material over a wide apron. No crater mesh is substituted for soil.
 */
export function applyAircraftImpactCrater(terrain: TerrainCore, input: ImpactInput): ImpactResult {
  const speed = Math.max(0, input.speedMs);
  const mass = Math.max(0, input.massKg);
  const energyJ = 0.5 * mass * speed * speed;
  const strength = Math.max(0.2, input.soilStrength);
  const area = Math.max(0.2, input.contactAreaM2);
  const craterRadiusM = Math.max(0.45, Math.min(9,
    Math.pow(Math.max(0, energyJ / (strength * 95000)), 0.31) * Math.sqrt(area / 2.5)));
  const cellRadius = Math.max(1, Math.ceil(craterRadiusM / terrain.cellSize));
  const center = terrain.worldToGrid(input.position.x, input.position.z);
  let removedVolumeM3 = 0;
  let peakDepthM = 0;
  const ejecta: Array<{ x: number; z: number; volume: number; material: MaterialId }> = [];
  const payload = { volume: 0, material: MATERIALS.TOPSOIL as MaterialId, capacity: Number.MAX_SAFE_INTEGER };

  terrain.batchEdit(() => {
    for (let dz = -cellRadius; dz <= cellRadius; dz += 1) {
      for (let dx = -cellRadius; dx <= cellRadius; dx += 1) {
        const gx = center.x + dx;
        const gz = center.z + dz;
        if (gx < 1 || gz < 1 || gx >= terrain.size - 1 || gz >= terrain.size - 1) continue;
        const distance = Math.hypot(dx, dz) * terrain.cellSize;
        if (distance > craterRadiusM) continue;
        const normalized = distance / craterRadiusM;
        const bowl = Math.pow(1 - normalized * normalized, 1.65);
        const requestedDepth = Math.min(2.8, (energyJ / Math.max(1, mass * 9.81)) * 0.075) * bowl;
        if (requestedDepth <= 0.002) continue;
        const world = terrain.gridToWorld(gx, gz);
        const requestedVolume = requestedDepth * terrain.cellArea;
        const result = terrain.scoopAt(world.x, world.z, requestedVolume * strength, payload);
        if (result.removed <= 0) continue;
        removedVolumeM3 += result.removed;
        peakDepthM = Math.max(peakDepthM, result.removed / terrain.cellArea);
        ejecta.push({ x: world.x, z: world.z, volume: result.removed, material: result.material });
      }
    }
  
    // Spread ejecta across several neighboring columns to avoid narrow vertical spires.
    let displacedVolumeM3 = 0;
    const dirLength = Math.hypot(input.direction.x, input.direction.z) || 1;
    const dirX = input.direction.x / dirLength;
    const dirZ = input.direction.z / dirLength;
    const spread = [
      { angle: -0.72, weight: 0.14 }, { angle: -0.36, weight: 0.22 },
      { angle: 0, weight: 0.28 }, { angle: 0.36, weight: 0.22 }, { angle: 0.72, weight: 0.14 },
    ];
    for (const item of ejecta) {
      const radialX = item.x - input.position.x;
      const radialZ = item.z - input.position.z;
      const radialLength = Math.hypot(radialX, radialZ) || 1;
      const baseAngle = Math.atan2(radialZ, radialX);
      const downwindBias = Math.atan2(dirZ, dirX) * 0.12;
      for (const sample of spread) {
        const angle = baseAngle + sample.angle + downwindBias;
        const radius = craterRadiusM * (1.08 + Math.abs(sample.angle) * 0.12);
        const targetX = input.position.x + Math.cos(angle) * radius;
        const targetZ = input.position.z + Math.sin(angle) * radius;
        const share = item.volume * sample.weight;
        if (terrain.placeCubeAt(targetX, targetZ, share, item.material)) displacedVolumeM3 += share;
        else if (terrain.placeCubeAt(item.x, item.z, share, item.material)) displacedVolumeM3 += share;
      }
    }
  
  });
  terrain.wakeSlumpAt(center.x, center.z, cellRadius + 3);
  return { energyJ, craterRadiusM, removedVolumeM3, displacedVolumeM3, peakDepthM };
}
