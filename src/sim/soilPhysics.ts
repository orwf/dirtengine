import { MATERIAL_PROPS, MATERIALS, type MaterialId } from './materials';
import { clamp, type SurfaceInfo } from './terrainCore';

export interface ToolPhysicsSample {
  worldX: number;
  worldY: number;
  worldZ: number;
  groundY: number;
  surface: SurfaceInfo;
}

export interface SoilContactResult {
  inContact: boolean;
  maxPenetration: number;
  avgPenetration: number;
  totalNormalForceN: number;
  totalDragForceN: number;
  totalResistanceN: number;
  normalizedLoad: number; // 0..1.5 (>1 means hydraulic stall / rock deflection)
  hydraulicRateScale: number; // slows lift/tilt when buried in heavy soil
  isRockStrike: boolean;
  dominantMaterial: MaterialId;
  cutCapacityFactor: number; // 0..1 how smoothly soil cuts into bucket
  forceVector: { x: number; y: number; z: number };
  contactPoint: { x: number; y: number; z: number };
}

export interface SoilSolveParams {
  samples: ToolPhysicsSample[];
  toolType: 'blade' | 'bucket' | 'bed' | 'roller';
  toolVelocity: { x: number; y: number; z: number };
  forwardDir: { x: number; z: number };
  toolForwardY?: number; // >0 = curled back/up (belly/heel contact), <0 = pitched nose-down (teeth biting)
  payloadFillRatio: number; // 0..1
  vehicleMassKg: number;
  maxBreakoutForceN: number;
}

/**
 * Computes physical soil reaction forces (bearing/upward support + shear cutting drag)
 * so blades and buckets never phase weightlessly through terrain.
 */
export function solveToolSoilInteraction(params: SoilSolveParams): SoilContactResult {
  const {
    samples,
    toolType,
    toolVelocity,
    forwardDir,
    toolForwardY = 0,
    payloadFillRatio,
    vehicleMassKg,
    maxBreakoutForceN,
  } = params;

  if (samples.length === 0 || toolType === 'bed') {
    return {
      inContact: false,
      maxPenetration: 0,
      avgPenetration: 0,
      totalNormalForceN: 0,
      totalDragForceN: 0,
      totalResistanceN: 0,
      normalizedLoad: 0,
      hydraulicRateScale: 1,
      isRockStrike: false,
      dominantMaterial: MATERIALS.TOPSOIL,
      cutCapacityFactor: 0,
      forceVector: { x: 0, y: 0, z: 0 },
      contactPoint: { x: 0, y: 0, z: 0 },
    };
  }

  let contactCount = 0;
  let sumPenetration = 0;
  let maxPenetration = 0;
  let totalNormal = 0;
  let totalDrag = 0;
  let rockContacts = 0;
  let dominantMaterial: MaterialId = MATERIALS.TOPSOIL;
  let deepestWeight = 0;

  let contactX = 0;
  let contactY = 0;
  let contactZ = 0;

  const horizSpeed = Math.hypot(toolVelocity.x, toolVelocity.z);
  const forwardSpeed = toolVelocity.x * forwardDir.x + toolVelocity.z * forwardDir.z;
  const perSampleWeight = 1 / samples.length;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const penetration = s.groundY - s.worldY;
    if (penetration <= 0.005) continue;

    contactCount += 1;
    sumPenetration += penetration;
    if (penetration > maxPenetration) maxPenetration = penetration;

    const props = MATERIAL_PROPS[s.surface.material];
    if (s.surface.material === MATERIALS.ROCK) rockContacts += 1;
    if (penetration * props.dig > deepestWeight) {
      deepestWeight = penetration * props.dig;
      dominantMaterial = s.surface.material;
    }

    // Compaction stiffens soil strongly; wet clay sticks, saturated mud weakens bearing
    const compactionFactor = 1 + s.surface.compaction * 1.45;
    const moistureBearing =
      s.surface.material === MATERIALS.CLAY
        ? 1 - Math.max(0, s.surface.moisture - 0.35) * 0.45
        : 1 - Math.max(0, s.surface.moisture - 0.4) * 0.35;
    const moistureShear =
      s.surface.material === MATERIALS.CLAY && s.surface.moisture > 0.15 && s.surface.moisture < 0.65
        ? 1 + s.surface.moisture * 0.42
        : 1 - Math.max(0, s.surface.moisture - 0.65) * 0.35;

    // Bearing / upward normal support force: broad dozer moldboard & curled-back bucket heel
    // spread load to compact soil, while nose-down teeth bite deeper before bearing lifts.
    const curlFactor = toolType === 'bucket' ? clamp(toolForwardY, -0.5, 0.5) : 0;
    const toolBearingMul =
      toolType === 'roller' ? 1.24 : toolType === 'blade' ? 1.12 : 0.86 + curlFactor * 0.42;
    const toolShearMul =
      toolType === 'roller' ? 0.24 : toolType === 'bucket' ? 0.92 - curlFactor * 0.26 : 1.05;
    const bearingK = 44000 * toolBearingMul * props.stiffness * compactionFactor * moistureBearing;
    const dampY = toolVelocity.y < 0 ? -toolVelocity.y * 9800 * props.stiffness : 0;
    const sampleNormal =
      (bearingK * penetration * (1 + penetration * 1.9) + dampY) * perSampleWeight;

    // Horizontal cutting / bulldozing resistance (Rankine passive soil wedge + Coulomb friction)
    const wedgeDepth = penetration * (1 + penetration * 2.8);
    const fillBackPressure = 1 + payloadFillRatio * 0.85;
    const speedFactor = 0.28 + Math.min(1.6, horizSpeed * 0.72);
    const shearForce =
      26000 *
      toolShearMul *
      props.dig *
      compactionFactor *
      moistureShear *
      wedgeDepth *
      fillBackPressure *
      speedFactor *
      perSampleWeight;
    const frictionForce = sampleNormal * (0.42 + props.angle * 0.32);

    totalNormal += sampleNormal;
    totalDrag += shearForce + frictionForce;

    contactX += s.worldX * penetration;
    contactY += s.worldY * penetration;
    contactZ += s.worldZ * penetration;
  }

  if (contactCount === 0) {
    return {
      inContact: false,
      maxPenetration: 0,
      avgPenetration: 0,
      totalNormalForceN: 0,
      totalDragForceN: 0,
      totalResistanceN: 0,
      normalizedLoad: 0,
      hydraulicRateScale: 1,
      isRockStrike: false,
      dominantMaterial: MATERIALS.TOPSOIL,
      cutCapacityFactor: 0,
      forceVector: { x: 0, y: 0, z: 0 },
      contactPoint: { x: 0, y: 0, z: 0 },
    };
  }

  const avgPenetration = sumPenetration / contactCount;
  const isRockStrike = rockContacts > 0 && maxPenetration > 0.025;
  // Cap normal reaction & drag forces realistically so digging pitches slightly without catapulting vehicles;
  // rock strikes deflect firmer to stop teeth/blade from phasing into solid bedrock.
  const maxSafeNormal = vehicleMassKg * 9.82 * (isRockStrike ? 0.59 : 0.48);
  const clampedNormal = Math.min(totalNormal, maxSafeNormal);
  const clampedDrag = Math.min(totalDrag, maxBreakoutForceN * (isRockStrike ? 1.35 : 1.15));
  const totalResistance = Math.hypot(clampedNormal, clampedDrag);

  // Direction opposing tool horizontal motion (or opposing forward push if nearly stationary)
  let dragDirX = 0;
  let dragDirZ = 0;
  if (horizSpeed > 0.05) {
    dragDirX = -toolVelocity.x / horizSpeed;
    dragDirZ = -toolVelocity.z / horizSpeed;
  } else if (Math.abs(forwardSpeed) <= 0.05) {
    dragDirX = -forwardDir.x * 0.25;
    dragDirZ = -forwardDir.z * 0.25;
  }

  const normalizedLoad = clamp(totalResistance / maxBreakoutForceN, 0, 1.5);
  const hydraulicRateScale = clamp(1 - normalizedLoad * 0.58, 0.16, 1);

  // How cleanly the tool slices & collects dirt vs stalling/bouncing off hard bedrock
  const digDifficulty = MATERIAL_PROPS[dominantMaterial].dig;
  const cutCapacityFactor = isRockStrike
    ? 0.08
    : clamp(
        ((1 - Math.max(0, normalizedLoad - 0.65) * 0.7) / Math.sqrt(digDifficulty)) *
          (toolType === 'bucket' ? 1.12 : 1.0),
        0.12,
        1,
      );

  return {
    inContact: true,
    maxPenetration,
    avgPenetration,
    totalNormalForceN: clampedNormal,
    totalDragForceN: clampedDrag,
    totalResistanceN: totalResistance,
    normalizedLoad,
    hydraulicRateScale,
    isRockStrike,
    dominantMaterial,
    cutCapacityFactor,
    forceVector: {
      x: dragDirX * clampedDrag,
      y: clampedNormal,
      z: dragDirZ * clampedDrag,
    },
    contactPoint: {
      x: contactX / sumPenetration,
      y: contactY / sumPenetration,
      z: contactZ / sumPenetration,
    },
  };
}

/**
 * Computes rolling resistance + soft-soil sinkage drag (Newtons per wheel)
 * based on terrain material stiffness, moisture, compaction, and machine running gear.
 */
export function computeWheelSoilRollingDragN(params: {
  material: MaterialId;
  moisture: number;
  compaction: number;
  waterDepth: number;
  wheelLoadN: number;
  speedMs: number;
  isTracked: boolean;
}): number {
  const { material, moisture, compaction, waterDepth, wheelLoadN, speedMs, isTracked } = params;
  if (speedMs < 0.04) return 0;

  const props = MATERIAL_PROPS[material];
  // Soft uncompacted sand/topsoil or saturated clay creates strong sinkage rolling drag;
  // tracks spread weight over larger contact patch so dozers bog far less than tires.
  const baseCrr =
    material === MATERIALS.ROCK
      ? 0.015
      : material === MATERIALS.GRAVEL
        ? 0.032
        : material === MATERIALS.CLAY
          ? 0.042 + Math.max(0, moisture - 0.35) * 0.18
          : material === MATERIALS.SAND
            ? 0.075 + moisture * 0.08
            : 0.052 + moisture * 0.09;

  const looseScale = 1 + Math.max(0, 0.45 - compaction) * 1.15;
  const trackFootprintScale = isTracked ? 0.55 : 1.0;
  const speedScale = clamp(speedMs * 1.6, 0.2, 1.0);
  const soilDrag = wheelLoadN * baseCrr * looseScale * trackFootprintScale * speedScale;

  // Shallow water hydrodynamic drag scales with submerged depth and speed
  const waterDrag = waterDepth > 0.04 ? Math.min(4800, waterDepth * 6800) * speedMs : 0;

  // Higher stiffness resists sinkage slightly when compacted
  const stiffnessRelief = props.stiffness > 1.2 && compaction > 0.4 ? 0.82 : 1.0;
  return soilDrag * stiffnessRelief + waterDrag;
}
