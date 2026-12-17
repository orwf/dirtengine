import { MATERIALS, type MaterialId } from './materials';
import { clamp } from './terrainCore';

export interface DrivetrainState {
  awd: boolean;
  diffLock: boolean;
  lowGear: boolean;
  isTracked: boolean;
}

export interface WheelGroundSample {
  isInContact: boolean;
  isDriven: boolean;
  grip: number;
  material: MaterialId;
  moisture: number;
  compaction: number;
  waterDepth: number;
}

export interface DrivetrainSolveOutput {
  wheelForces: [number, number, number, number];
  wheelFrictions: [number, number, number, number];
  effectiveSpeedCapMs: number;
  steerPenaltyScale: number;
  slipRatio: number;
  boggedFactor: number;
  riverCurrentForce: { x: number; z: number };
  sinkageOffsetM: [number, number, number, number];
}

/**
 * SnowRunner / MudRunner inspired observable drivetrain solver:
 * - Open differentials bottleneck axle torque on the lowest-grip wheel (one spinning wheel in mud starves the gripping wheel).
 * - Engaging Diff-Lock equalizes drive across both sides at the cost of wider turning resistance on dry rock/gravel.
 * - AWD engages front axle torque in addition to rear axle.
 * - Low Gear multiplies tractive torque (1.48x) while capping top speed (46%) and reducing mud rut spin.
 * - Submerged tires experience realistic downstream (+X) river current drag & buoyancy traction reduction.
 */
export function solveOffroadDrivetrain(params: {
  drivetrain: DrivetrainState;
  wheels: readonly [WheelGroundSample, WheelGroundSample, WheelGroundSample, WheelGroundSample];
  requestedEngineForceN: number;
  baseMaxSpeedMs: number;
  digDragTraction: number;
  vehicleMassKg: number;
  submergedRiverFlowSpeedMs?: number;
}): DrivetrainSolveOutput {
  const {
    drivetrain,
    wheels,
    requestedEngineForceN,
    baseMaxSpeedMs,
    digDragTraction,
    vehicleMassKg,
    submergedRiverFlowSpeedMs = 1.65,
  } = params;

  const gearTorqueMult = drivetrain.lowGear ? 1.72 : 1.0;
  const effectiveSpeedCapMs = drivetrain.lowGear ? baseMaxSpeedMs * 0.46 : baseMaxSpeedMs;

  // Per-wheel effective traction factor before diff coupling
  const rawTraction: [number, number, number, number] = [0, 0, 0, 0];
  const wheelFrictions: [number, number, number, number] = [0, 0, 0, 0];
  const sinkageOffsetM: [number, number, number, number] = [0, 0, 0, 0];
  let submergedWheels = 0;
  let avgWaterDepth = 0;
  let bogSum = 0;
  let hardGroundSum = 0;

  for (let i = 0; i < 4; i += 1) {
    const w = wheels[i];
    if (!w.isInContact) {
      rawTraction[i] = 0.08;
      wheelFrictions[i] = 0.5;
      continue;
    }

    const mudWet =
      w.material === MATERIALS.CLAY
        ? Math.max(0, w.moisture - 0.36) * 0.72
        : w.material === MATERIALS.SAND
          ? Math.max(0, w.moisture - 0.25) * 0.48
          : Math.max(0, w.moisture - 0.42) * 0.42;
    const loosePenalty = Math.max(0, 0.42 - w.compaction) * (drivetrain.isTracked ? 0.22 : 0.56);
    const mudPenalty = clamp(1 - mudWet - loosePenalty, 0.26, 1);

    const waterPenalty = w.waterDepth > 0.04 ? clamp(1 - w.waterDepth * 0.42, 0.44, 1) : 1;
    const trackBonus = drivetrain.isTracked ? 1.38 : 1.0;

    rawTraction[i] = clamp(w.grip * mudPenalty * waterPenalty * trackBonus, 0.20, 1.42);
    wheelFrictions[i] = (3.8 + w.grip * 7.8) * trackBonus * waterPenalty;

    // Visible mud/soft-soil sinkage offset (tracks float far higher than heavy tires in mud)
    const softness =
      w.material === MATERIALS.ROCK || w.material === MATERIALS.GRAVEL
        ? 0.02
        : (1 - w.compaction * 0.8) * (0.28 + w.moisture * 0.85);
    sinkageOffsetM[i] = drivetrain.isTracked
      ? clamp(softness * 0.06, 0, 0.07)
      : clamp(softness * 0.16, 0, 0.22);

    if (w.waterDepth > 0.08) {
      submergedWheels += 1;
      avgWaterDepth += w.waterDepth;
    }
    bogSum += clamp(1 - mudPenalty * waterPenalty, 0, 1);
    if (w.material === MATERIALS.ROCK || (w.material === MATERIALS.GRAVEL && w.compaction > 0.55)) {
      hardGroundSum += 0.25;
    }
  }

  // Axle coupling: indices 0,1 = front left/right; 2,3 = rear left/right
  const frontActive = drivetrain.awd || drivetrain.isTracked;
  const rearActive = true;

  const wheelForces: [number, number, number, number] = [0, 0, 0, 0];
  let drivenWeight = 0;
  let totalTractionDelivered = 0;

  if (frontActive) {
    drivenWeight += 2;
    if (drivetrain.diffLock || drivetrain.isTracked) {
      // Locked axle distributes torque independently to whichever tire still grips
      wheelForces[0] = requestedEngineForceN * gearTorqueMult * rawTraction[0] * digDragTraction;
      wheelForces[1] = requestedEngineForceN * gearTorqueMult * rawTraction[1] * digDragTraction;
    } else {
      // Open differential: torque to both sides is capped by the weaker/slipping tire
      const minFront = Math.min(rawTraction[0], rawTraction[1]);
      const coupled = minFront * 0.78 + ((rawTraction[0] + rawTraction[1]) * 0.5) * 0.22;
      wheelForces[0] = requestedEngineForceN * gearTorqueMult * coupled * digDragTraction;
      wheelForces[1] = requestedEngineForceN * gearTorqueMult * coupled * digDragTraction;
    }
    totalTractionDelivered += rawTraction[0] + rawTraction[1];
  }

  if (rearActive) {
    drivenWeight += 2;
    if (drivetrain.diffLock || drivetrain.isTracked) {
      wheelForces[2] = requestedEngineForceN * gearTorqueMult * rawTraction[2] * digDragTraction;
      wheelForces[3] = requestedEngineForceN * gearTorqueMult * rawTraction[3] * digDragTraction;
    } else {
      const minRear = Math.min(rawTraction[2], rawTraction[3]);
      const coupled = minRear * 0.78 + ((rawTraction[2] + rawTraction[3]) * 0.5) * 0.22;
      wheelForces[2] = requestedEngineForceN * gearTorqueMult * coupled * digDragTraction;
      wheelForces[3] = requestedEngineForceN * gearTorqueMult * coupled * digDragTraction;
    }
    totalTractionDelivered += rawTraction[2] + rawTraction[3];
  }

  // If AWD is off on a wheeled vehicle, rear wheels work slightly harder to transfer drive
  if (!frontActive) {
    wheelForces[2] *= 1.12;
    wheelForces[3] *= 1.12;
  }

  // Locked diffs widen turning radius on high-grip compacted surfaces
  const steerPenaltyScale =
    drivetrain.diffLock && !drivetrain.isTracked ? clamp(1 - hardGroundSum * 0.28, 0.72, 1) : 1;

  // River current pushes submerged hulls gently downstream (+X) proportional to depth
  let currentForceX = 0;
  if (submergedWheels > 0) {
    const meanD = avgWaterDepth / submergedWheels;
    const hydroScale = clamp((meanD - 0.06) * 1.45, 0, 1.3) * (submergedWheels / 4);
    // Downstream push in +X direction
    currentForceX = Math.min(vehicleMassKg * 3.8, vehicleMassKg * submergedRiverFlowSpeedMs * hydroScale * 0.85);
  }

  const avgDrivenTraction = drivenWeight > 0 ? totalTractionDelivered / drivenWeight : 0;
  const slipRatio = clamp(1 - avgDrivenTraction * (drivetrain.lowGear ? 1.15 : 0.92), 0, 1);

  return {
    wheelForces,
    wheelFrictions,
    effectiveSpeedCapMs,
    steerPenaltyScale,
    slipRatio,
    boggedFactor: clamp(bogSum / 4, 0, 1),
    riverCurrentForce: { x: currentForceX, z: 0 },
    sinkageOffsetM,
  };
}

export interface WinchAnchor {
  id: string;
  label: string;
  x: number;
  y: number;
  z: number;
  kind: 'pylon' | 'boulder' | 'tree' | 'vehicle';
}

export interface WinchPullResult {
  tensionForce: { x: number; y: number; z: number };
  distance: number;
  tensionKN: number;
}

/**
 * Pure spring-damper steel winch cable solver toward a fixed or dynamic anchor.
 */
export function solveWinchPullForce(params: {
  hookPos: { x: number; y: number; z: number };
  anchorPos: { x: number; y: number; z: number };
  vehicleVel: { x: number; y: number; z: number };
  restLength: number;
  reelingIn: boolean;
  maxPullForceN: number;
}): WinchPullResult {
  const { hookPos, anchorPos, vehicleVel, restLength, reelingIn, maxPullForceN } = params;
  const dx = anchorPos.x - hookPos.x;
  const dy = anchorPos.y - hookPos.y;
  const dz = anchorPos.z - hookPos.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 0.25) {
    return { tensionForce: { x: 0, y: 0, z: 0 }, distance: dist, tensionKN: 0 };
  }

  const nx = dx / dist;
  const ny = dy / dist;
  const nz = dz / dist;

  const stretch = Math.max(0, dist - restLength);
  const velAlong = vehicleVel.x * nx + vehicleVel.y * ny + vehicleVel.z * nz;

  let pullMag = 0;
  if (reelingIn) {
    // Active hydraulic winch drum pulls steadily up to maxPullForceN even from rest
    pullMag = Math.min(maxPullForceN, maxPullForceN * 0.58 + stretch * 18000 - velAlong * 4200);
  } else if (stretch > 0.05) {
    // Passive taut tether prevents sliding away downhill or downstream
    pullMag = Math.min(maxPullForceN * 0.82, stretch * 22000 - velAlong * 3600);
  }

  pullMag = Math.max(0, pullMag);
  return {
    tensionForce: {
      x: nx * pullMag,
      y: ny * pullMag * 0.65,
      z: nz * pullMag,
    },
    distance: dist,
    tensionKN: pullMag / 1000,
  };
}
