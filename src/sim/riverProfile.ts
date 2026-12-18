/**
 * Deterministic river centreline and water-surface profile shared by terrain generation
 * and hydrology. Keeping these pure functions outside TerrainCore avoids runtime prototype
 * coupling when a cached/legacy terrain instance is passed into WaterCore.
 */
export function riverCenterAtX(worldX: number): number {
  const alongRiver = worldX + 9;
  return -6.15 + Math.sin(alongRiver * 0.12) * 0.72 + Math.sin(alongRiver * 0.37) * 0.28;
}

export function riverSurfaceAtX(worldX: number): number {
  const alongRiver = Math.max(-24, Math.min(24, worldX + 9));
  return 1.82 - alongRiver * 0.003;
}
