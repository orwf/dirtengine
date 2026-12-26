import test from 'node:test';
import assert from 'node:assert/strict';
import { MATERIALS, MATERIAL_PROPS, type MaterialId } from './materials';
import { TerrainCore } from './terrainCore';
import { computeWheelSoilRollingDragN, solveToolSoilInteraction } from './soilPhysics';
import { WaterCore, computeInfiltrationDepth } from './waterCore';
import { FixedSimulationClock, FIXED_SIMULATION_STEP_SECONDS } from './fixedClock';
import { applyAircraftImpactCrater, evaluateCrashBreakup, solveWingStress, stressColor } from './aircraftPhysics';

test('fixed simulation clock advances consistently across render rates', () => {
  for (const renderRate of [30, 60, 120, 144]) {
    const clock = new FixedSimulationClock();
    let steps = 0;
    for (let frame = 0; frame < renderRate; frame += 1) {
      steps += clock.advance(1 / renderRate);
    }
    assert.equal(steps, 60, `${renderRate} Hz rendering should produce 60 physics steps per second`);
    assert.ok(clock.droppedSeconds < 1e-8, `${renderRate} Hz rendering should not drop simulation time`);
  }
});

test('fixed simulation clock bounds hitch catch-up and resets partial time on pause', () => {
  const clock = new FixedSimulationClock();

  assert.equal(clock.advance(1), 6, 'a one-second hitch should run no more than six catch-up steps');
  assert.ok(Math.abs(clock.droppedSeconds - 0.9) < 1e-8, 'time beyond the catch-up budget should be recorded');

  assert.equal(clock.advance(FIXED_SIMULATION_STEP_SECONDS / 2), 0);
  clock.reset();
  assert.equal(clock.advance(FIXED_SIMULATION_STEP_SECONDS / 2), 0, 'paused fractional time must not carry over');
  assert.ok(Math.abs(clock.droppedSeconds - 0.9) < 1e-8, 'resetting must preserve the dropped-time diagnostic');
});

test('multi-layer stratigraphy exposes clay/gravel/rock when top layers are excavated', () => {
  const terrain = new TerrainCore({ size: 24, cellSize: 0.5 });
  terrain.generate();

  const col = terrain.getColumnAt(0, 0);
  const initialLayers = col.layers.length;
  assert.ok(initialLayers >= 2, 'column should contain multiple strata layers');
  assert.equal(col.layers[0].material, MATERIALS.ROCK, 'bottom layer should be bedrock');

  const payload = { volume: 0, material: MATERIALS.TOPSOIL, capacity: 50 };
  for (let i = 0; i < 40; i += 1) {
    terrain.scoopAt(0, 0, 0.25, payload);
  }
  const updated = terrain.getColumnAt(0, 0);
  assert.equal(updated.material, MATERIALS.ROCK, 'deep excavation should expose bedrock layer');
});

test('regenerating terrain resets its authoritative volume ledger', () => {
  const terrain = new TerrainCore({ size: 24, cellSize: 0.5 });
  terrain.generate();
  const initialVolume = terrain.getGridVolume();

  assert.ok(Number.isFinite(initialVolume) && initialVolume > 0);
  terrain.generate();

  assert.ok(
    Math.abs(terrain.getGridVolume() - initialVolume) < 1e-8,
    'terrain regeneration must rebuild, not accumulate, its volume ledger',
  );
  assert.equal(terrain.initialVolume, initialVolume);
});

test('per-material mass ledger matches layer volumes through deposits and excavation', () => {
  const terrain = new TerrainCore({ size: 24, cellSize: 0.5 });
  terrain.generate();

  const expectedInitialKg = terrain.columns.reduce((total, column) => {
    return total + column.layers.reduce((columnKg, layer) => {
      return columnKg + layer.volume * MATERIAL_PROPS[layer.material].density;
    }, 0);
  }, 0);
  assert.ok(
    Math.abs(terrain.getTotalMassKg() - expectedInitialKg) < 1e-5,
    'generated material mass must equal the sum of stratified layer masses',
  );

  const beforeDepositKg = terrain.getTotalMassKg();
  assert.equal(terrain.placeCubeAt(0, 0, 0.08, MATERIALS.SAND), true);
  const afterDepositKg = terrain.getTotalMassKg();
  assert.ok(
    Math.abs(afterDepositKg - beforeDepositKg - 0.08 * MATERIAL_PROPS[MATERIALS.SAND].density) < 1e-5,
    'deposited sand must increase terrain mass by its own material density',
  );

  const payload = { volume: 0, material: MATERIALS.SAND, capacity: 1 };
  const cut = terrain.scoopAt(0, 0, 0.0001, payload);
  assert.ok(cut.removed > 0);
  assert.equal(cut.material, MATERIALS.SAND);
  const restoredMass = terrain.getTotalMassKg() + payload.volume * MATERIAL_PROPS[payload.material].density;
  assert.ok(
    Math.abs(restoredMass - afterDepositKg) < 1e-5,
    'moving excavated sand into the tool payload must preserve total mass',
  );
});

test('river terrain channel seeds water at the ford', () => {
  const terrain = new TerrainCore({ size: 256, cellSize: 0.085 });
  terrain.generate();

  const centerZ = terrain.getRiverCenterZ(-9);
  const riverSurface = terrain.getRiverSurfaceHeight(-9);
  assert.ok(Math.abs(centerZ - (-6.15)) < 1e-8, 'river should cross the bridge target');
  assert.ok(
    terrain.getSurfaceHeight(-9, centerZ) < riverSurface - 0.02,
    'terrain channel must sit below the river surface',
  );
  assert.ok(
    terrain.getSurfaceHeight(-9, centerZ + 4) > riverSurface,
    'river banks should remain above the seeded water line',
  );

  const water = new WaterCore(terrain);
  water.seedRiver();
  assert.equal(water.riverSeeded, true);
  assert.ok(water.getWaterDepthAt(-9, centerZ) > 0);
});

test('water seeding is safe with legacy terrain objects missing river prototype methods', () => {
  const terrain = new TerrainCore({ size: 256, cellSize: 0.085 });
  terrain.generate();

  // Simulate a stale/HMR terrain instance whose runtime prototype predates the river API.
  const legacyTerrain = Object.create(terrain) as TerrainCore;
  Object.defineProperty(legacyTerrain, 'getRiverCenterZ', { value: undefined });
  Object.defineProperty(legacyTerrain, 'getRiverSurfaceHeight', { value: undefined });

  const water = new WaterCore(legacyTerrain);
  assert.doesNotThrow(() => water.seedRiver());
  assert.equal(water.riverSeeded, true);
  assert.ok(water.getWaterDepthAt(-9, -6.15) > 0);
});

test('strict mass conservation across cuts, spills, slumps, and deposits', () => {
  const terrain = new TerrainCore({ size: 24, cellSize: 0.5 });
  terrain.generate();

  const payload = { volume: 0, material: MATERIALS.TOPSOIL, capacity: 4.5 };
  const initial = terrain.initialVolume;

  // Perform repeated cuts exceeding capacity (triggering neighbor spills)
  for (let i = 0; i < 30; i += 1) {
    terrain.cutArea(1.5, -2.5, 1.2, 0.22, payload, { x: 0, z: -1 });
  }
  // Slump terrain
  for (let i = 0; i < 10; i += 1) {
    terrain.slump();
  }
  // Deposit partially elsewhere
  terrain.depositArea(-3.0, 2.0, 1.2, 1.5, payload);

  const balance = terrain.getMassBalance([payload]);
  assert.ok(
    Math.abs(balance.total - initial) < 1e-4,
    `expected total mass ${balance.total} to match initial ${initial}`,
  );
});

test('angle of repose slumping: wet sand slumps flatter than dry clay', () => {
  const terrain = new TerrainCore({ size: 16, cellSize: 0.5 });
  terrain.generate();

  const dryClayCol = terrain.getColumnAt(-2, 0);
  dryClayCol.material = MATERIALS.CLAY;
  dryClayCol.moisture = 0.1;
  dryClayCol.compaction = 0.2;

  const wetSandCol = terrain.getColumnAt(2, 0);
  wetSandCol.material = MATERIALS.SAND;
  wetSandCol.moisture = 0.85;
  wetSandCol.compaction = 0.0;

  assert.ok(
    terrain.stableSlope(wetSandCol) < terrain.stableSlope(dryClayCol),
    'wet sand must have shallower angle of repose than dry clay',
  );
});

test('wheel rutting compacts and sinks soft wet soil while conserving volume', () => {
  const terrain = new TerrainCore({ size: 20, cellSize: 0.5 });
  terrain.generate();

  const col = terrain.getColumnAt(0, 0);
  col.material = MATERIALS.TOPSOIL;
  col.compaction = 0.05;
  col.moisture = 0.6;
  col.height = terrain.heightFromColumn(col);
  const hBefore = col.height;
  const volBefore = terrain.getGridVolume();

  for (let i = 0; i < 15; i += 1) {
    terrain.applyWheelRut(0, 0, 0.9, 0.4, 0.05, { x: 1, z: 0 });
  }

  assert.ok(col.height < hBefore, 'wheel rutting should sink column height');
  assert.ok(col.compaction > 0.05, 'wheel rutting should increase compaction');
  assert.ok(
    Math.abs(terrain.getGridVolume() - volBefore) < 1e-5,
    'wheel rutting and side displacement must strictly conserve grid volume',
  );
});

test('soilPhysics prevents bucket phase-through and resists rock far more than loose sand', () => {
  const sandContact = solveToolSoilInteraction({
    samples: [
      {
        worldX: 0,
        worldY: 1.8,
        worldZ: 0,
        groundY: 2.0,
        surface: { height: 2.0, material: MATERIALS.SAND, compaction: 0.05, moisture: 0.1 },
      },
    ],
    toolType: 'bucket',
    toolVelocity: { x: 0, y: -0.2, z: -1.5 },
    forwardDir: { x: 0, z: -1 },
    payloadFillRatio: 0.1,
    vehicleMassKg: 7500,
    maxBreakoutForceN: 46000,
  });

  const rockContact = solveToolSoilInteraction({
    samples: [
      {
        worldX: 0,
        worldY: 1.8,
        worldZ: 0,
        groundY: 2.0,
        surface: { height: 2.0, material: MATERIALS.ROCK, compaction: 0.8, moisture: 0.1 },
      },
    ],
    toolType: 'bucket',
    toolVelocity: { x: 0, y: -0.2, z: -1.5 },
    forwardDir: { x: 0, z: -1 },
    payloadFillRatio: 0.1,
    vehicleMassKg: 7500,
    maxBreakoutForceN: 46000,
  });

  assert.equal(sandContact.inContact, true);
  assert.ok(sandContact.forceVector.y > 0, 'penetrating soil must apply upward support force');
  assert.ok(sandContact.forceVector.z > 0, 'moving forward in -Z must produce +Z drag resistance');
  assert.ok(
    rockContact.totalResistanceN > sandContact.totalResistanceN * 2.5,
    'bedrock contact must resist far more strongly than loose sand',
  );
  assert.equal(rockContact.isRockStrike, true);
  assert.ok(
    rockContact.totalNormalForceN <= 7500 * 9.82 * 0.6,
    'soil bearing force must stay bounded below vehicle flip threshold',
  );
  assert.ok(
    rockContact.cutCapacityFactor < sandContact.cutCapacityFactor,
    'rock cut rate must be drastically lower than sand cut rate',
  );
});

test('infiltration is material-aware and limited by remaining pore capacity', () => {
  const drySand = computeInfiltrationDepth(MATERIALS.SAND, 0, 0.1, 1);
  const dryClay = computeInfiltrationDepth(MATERIALS.CLAY, 0, 0.1, 1);
  const dampSand = computeInfiltrationDepth(MATERIALS.SAND, 0.8, 0.1, 1);
  const saturatedSand = computeInfiltrationDepth(MATERIALS.SAND, 1, 0.1, 1);

  assert.ok(drySand > dryClay * 20, 'sand should infiltrate much faster than clay');
  assert.ok(dampSand < drySand, 'infiltration should slow as soil saturation rises');
  assert.equal(saturatedSand, 0, 'saturated soil cannot accept additional infiltration');
  assert.equal(computeInfiltrationDepth(MATERIALS.SAND, 0.2, 0, 1), 0);
  assert.equal(computeInfiltrationDepth(MATERIALS.SAND, 0.2, 0.1, 0), 0);
});

test('water drains downhill into dug channels and pools in low cells', () => {
  const terrain = new TerrainCore({ size: 16, cellSize: 0.5 });
  terrain.generate();

  // Flatten then dig a clear pocket at (0, 0)
  for (let i = 0; i < terrain.columns.length; i += 1) {
    terrain.columns[i].height = 3.0;
    terrain.columns[i].volume = 3.0 * terrain.cellArea;
    terrain.columns[i].layers = [{ material: MATERIALS.CLAY, volume: 3.0 * terrain.cellArea }];
  }
  const pocket = terrain.getColumnAt(0, 0);
  pocket.height = 1.5;
  pocket.volume = 1.5 * terrain.cellArea;
  pocket.layers = [{ material: MATERIALS.CLAY, volume: 1.5 * terrain.cellArea }];

  const water = new WaterCore(terrain);
  // Pour water uphill at (1.5, 0)
  water.addWaterAt(1.5, 0, 0.8);
  for (let step = 0; step < 60; step += 1) {
    water.update(0.05);
  }
  assert.ok(
    water.getWaterDepthAt(0, 0) > 0.05,
    'water poured uphill must flow into dug low pocket',
  );
  assert.ok(
    MATERIAL_PROPS[MATERIALS.ROCK].dig > MATERIAL_PROPS[MATERIALS.SAND].dig,
    'sanity check material properties',
  );
});

test('pushAndCutSoil builds a forward bow-wave berm while conserving total mass', () => {
  const terrain = new TerrainCore({ size: 24, cellSize: 0.5 });
  terrain.generate();

  const payload = { volume: 0, material: MATERIALS.TOPSOIL, capacity: 4.0 };
  const initial = terrain.initialVolume;
  const aheadHeightBefore = terrain.getSurfaceHeight(0, -1.25);

  const res = terrain.pushAndCutSoil({
    worldX: 0,
    worldZ: 0,
    radius: 0.8,
    amount: 0.45,
    forwardDir: { x: 0, z: -1 },
    rightDir: { x: 1, z: 0 },
    pushFraction: 0.65,
    payload,
  });

  const aheadHeightAfter = terrain.getSurfaceHeight(0, -1.25);
  assert.ok(res.cut > 0, 'should cut soil from swath');
  assert.ok(res.pushed > 0, 'should push soil forward ahead of blade');
  assert.ok(res.captured > 0, 'should capture fraction into continuous heap payload');
  assert.ok(aheadHeightAfter > aheadHeightBefore, 'soil ahead of blade should rise as a bow-wave berm');

  const balance = terrain.getMassBalance([payload]);
  assert.ok(
    Math.abs(balance.total - initial) < 1e-4,
    'pushAndCutSoil must strictly preserve total soil volume',
  );
});

test('shearAndDisplaceSwath pushes 100% live terrain berm for dozer and captures for curled bucket', () => {
  const terrain = new TerrainCore({ size: 24, cellSize: 0.5 });
  terrain.generate();

  const initial = terrain.initialVolume;
  const bladePayload = { volume: 0, material: MATERIALS.TOPSOIL, capacity: 0 };
  const cutBaseY = terrain.getSurfaceHeight(0, 0) - 0.35;
  const aheadBefore = terrain.getSurfaceHeight(0, -0.75);

  const bladeRes = terrain.shearAndDisplaceSwath({
    edgeX: 0,
    edgeZ: 0,
    edgeFloorY: cutBaseY,
    halfWidth: 1.4,
    forwardDir: { x: 0, z: -1 },
    rightDir: { x: 1, z: 0 },
    maxVolumeBudget: 1.5,
    captureFraction: 0,
    payload: bladePayload,
  });

  assert.ok(bladeRes.cut > 0.1, 'dozer swath should shear terrain above blade floor');
  assert.equal(bladePayload.volume, 0, 'dirt must never stick to dozer blade');
  assert.ok(
    terrain.getSurfaceHeight(0, -0.75) > aheadBefore,
    'sheared earth must form a live raised berm right in front of the blade',
  );

  const bucketPayload = { volume: 0, material: MATERIALS.TOPSOIL, capacity: 3.2 };
  const bucketRes = terrain.shearAndDisplaceSwath({
    edgeX: 2.0,
    edgeZ: -1.5,
    edgeFloorY: terrain.getSurfaceHeight(2.0, -1.5) - 0.35,
    halfWidth: 1.2,
    forwardDir: { x: 0, z: -1 },
    rightDir: { x: 1, z: 0 },
    maxVolumeBudget: 1.5,
    captureFraction: 0.84,
    payload: bucketPayload,
  });

  assert.ok(bucketRes.captured > 0.1, 'curled bucket swath should capture soil into bucket load');
  const balance = terrain.getMassBalance([bladePayload, bucketPayload]);
  assert.ok(
    Math.abs(balance.total - initial) < 1e-4,
    'shearAndDisplaceSwath must strictly preserve total soil volume',
  );
});

test('pourSoilStream flows into depressions beneath lip while conserving total volume', () => {
  const terrain = new TerrainCore({ size: 24, cellSize: 0.36 });
  terrain.generate();

  const initial = terrain.initialVolume;
  const payload = { volume: 1.2, material: MATERIALS.SAND, capacity: 3.2 };
  const targetCol = terrain.getColumnAt(0, 0);
  const beforeH = targetCol.height;

  const poured = terrain.pourSoilStream(0, 0, 0.74, 0.45, payload);
  assert.ok(Math.abs(poured - 0.45) < 1e-5, 'should pour requested soil stream volume');
  assert.ok(targetCol.height > beforeH, 'poured soil stream should raise terrain beneath lip');

  const balance = terrain.getMassBalance([payload]);
  assert.ok(
    Math.abs(balance.total - (initial + 1.2)) < 1e-4,
    'pourSoilStream must strictly preserve soil volume between bucket and terrain',
  );
});

test('extractCubesInBox cuts cubes and placeCubeAt relocates them to new XYZ while conserving mass', () => {
  const terrain = new TerrainCore({ size: 256, cellSize: 0.12 });
  terrain.generate();

  const initial = terrain.initialVolume;
  const col = terrain.getColumnAt(0.8, -10.0);
  const bottomMat = terrain.getMaterialAtHeight(col, 0.2);
  assert.equal(bottomMat, MATERIALS.ROCK, 'deepest slice in column should be bedrock');

  const cutBefore = col.height;
  const { cubes } = terrain.extractCubesInBox({
    edgeX: 0.8,
    edgeZ: -10.0,
    edgeFloorY: cutBefore - 0.65,
    halfWidth: 1.9,
    forwardMin: -0.65,
    forwardMax: 0.95,
    forwardDir: { x: 0, z: -1 },
    rightDir: { x: 1, z: 0 },
    maxVolumeBudget: 6.5,
    maxCubes: 420,
  });

  assert.ok(cubes.length >= 60, 'should cut many 0.12m micro-voxel cubes from dig bank');
  assert.ok(col.height < cutBefore, 'cut column elevation must drop');

  // Relocate every cut cube to a new (x, y, z) destination across the yard
  const targetCol = terrain.getColumnAt(5.0, 3.0);
  const targetBefore = targetCol.height;
  for (const cube of cubes) {
    assert.ok(cube.volume > 0, 'each extracted cube must carry positive soil volume');
    terrain.placeCubeAt(5.0, 3.0, cube.volume, cube.material);
  }
  assert.ok(targetCol.height > targetBefore, 'relocated cubes must build height at target XYZ');

  const balance = terrain.getMassBalance();
  assert.ok(
    Math.abs(balance.total - initial) < 1e-4,
    `cube cutting and XYZ relocation must strictly conserve mass (got ${balance.total}, expected ${initial})`,
  );
});

test('wheel soil rolling resistance: loose wet sand bogs tires far more than compacted gravel or tracks', () => {
  const gravelTireDrag = computeWheelSoilRollingDragN({
    material: MATERIALS.GRAVEL,
    moisture: 0.1,
    compaction: 0.75,
    waterDepth: 0,
    wheelLoadN: 45000,
    speedMs: 4.0,
    isTracked: false,
  });
  const looseSandTireDrag = computeWheelSoilRollingDragN({
    material: MATERIALS.SAND,
    moisture: 0.7,
    compaction: 0.05,
    waterDepth: 0,
    wheelLoadN: 45000,
    speedMs: 4.0,
    isTracked: false,
  });
  const looseSandTrackDrag = computeWheelSoilRollingDragN({
    material: MATERIALS.SAND,
    moisture: 0.7,
    compaction: 0.05,
    waterDepth: 0,
    wheelLoadN: 45000,
    speedMs: 4.0,
    isTracked: true,
  });

  assert.ok(
    looseSandTireDrag > gravelTireDrag * 3,
    'loose wet sand must impose far stronger rolling resistance than compacted gravel',
  );
  assert.ok(
    looseSandTrackDrag < looseSandTireDrag * 0.7,
    'tracked undercarriage must resist soft-soil bogging better than wheeled tires',
  );
});

test('tilted extractCubesInBox slices deeper at nose-down teeth than heel while conserving mass', () => {
  const terrain = new TerrainCore({ size: 64, cellSize: 0.12 });
  terrain.generate();

  // Flatten a uniform bench at height ~1.92m
  for (let i = 0; i < terrain.columns.length; i += 1) {
    const col = terrain.columns[i];
    col.layers = [
      { material: MATERIALS.ROCK, volume: 0.6 * terrain.cellArea },
      { material: MATERIALS.TOPSOIL, volume: 1.4 * terrain.cellArea },
    ];
    col.volume = 2.0 * terrain.cellArea;
    col.compaction = 0.25;
    col.height = terrain.heightFromColumn(col);
  }
  terrain.recalculateGridVolume();
  terrain.initialVolume = terrain.getGridVolume();

  const slicedCubes: Array<{ material: MaterialId; volume: number }> = [];
  for (let pass = 0; pass < 4; pass += 1) {
    const res = terrain.extractCubesInBox({
      edgeX: 0,
      edgeZ: 0,
      edgeFloorY: 1.80,
      floorSlopeFwd: -0.35,
      loosenCompaction: true,
      halfWidth: 1.2,
      forwardMin: -0.6,
      forwardMax: 0.6,
      forwardDir: { x: 0, z: -1 },
      rightDir: { x: 1, z: 0 },
      maxVolumeBudget: 8.0,
      maxCubes: 500,
    });
    slicedCubes.push(...res.cubes);
  }

  assert.ok(slicedCubes.length > 40, 'tilted slice should cut micro-voxel cubes across the bench');
  const frontCol = terrain.getColumnAt(0, -0.48);
  const backCol = terrain.getColumnAt(0, 0.48);
  assert.ok(
    frontCol.height < backCol.height - 0.1,
    `nose-down floorSlopeFwd must carve deeper at front teeth (${frontCol.height.toFixed(3)}) than rear heel (${backCol.height.toFixed(3)})`,
  );

  for (const cube of slicedCubes) {
    terrain.placeCubeAt(2.5, 2.5, cube.volume, cube.material);
  }
  const balance = terrain.getMassBalance();
  assert.ok(
    Math.abs(balance.total - terrain.initialVolume) < 1e-4,
    'tilted slicing + placement must strictly conserve soil mass',
  );
});

test('compactAndGradeSwath compacts and levels rough soil while strictly conserving total volume', () => {
  const terrain = new TerrainCore({ size: 64, cellSize: 0.12 });
  terrain.generate();

  for (let gz = 0; gz < terrain.size; gz += 1) {
    for (let gx = 0; gx < terrain.size; gx += 1) {
      const col = terrain.columns[terrain.index(gx, gz)];
      const ripple = ((gx + gz) % 2 === 0 ? 0.14 : -0.14);
      const h = 1.8 + ripple;
      col.layers = [
        { material: MATERIALS.ROCK, volume: 0.6 * terrain.cellArea },
        { material: MATERIALS.TOPSOIL, volume: (h - 0.6) * terrain.cellArea },
      ];
      col.volume = h * terrain.cellArea;
      col.compaction = 0.1;
      col.height = terrain.heightFromColumn(col);
    }
  }
  terrain.recalculateGridVolume();
  terrain.initialVolume = terrain.getGridVolume();

  const peakBefore = terrain.getColumnAt(0, 0).height;
  const compBefore = terrain.getColumnAt(0, 0).compaction;

  const out = terrain.compactAndGradeSwath({
    edgeX: 0,
    edgeZ: 0,
    edgeFloorY: 1.80,
    halfWidth: 1.4,
    forwardMin: -0.9,
    forwardMax: 0.4,
    forwardDir: { x: 0, z: -1 },
    rightDir: { x: 1, z: 0 },
    compactDelta: 0.25,
    gradeStrength: 0.5,
  });

  const colAfter = terrain.getColumnAt(0, 0);
  assert.ok(out.compactedCells > 20, 'should compact swath cells beneath bucket belly');
  assert.ok(out.gradedVolume > 0, 'back-grading should shift high micro-peaks into low ruts');
  assert.ok(colAfter.compaction > compBefore, 'swath compaction should increase');
  assert.ok(colAfter.height < peakBefore, 'compacted & graded peak elevation should drop');

  const balance = terrain.getMassBalance();
  assert.ok(
    Math.abs(balance.total - terrain.initialVolume) < 1e-4,
    `compactAndGradeSwath must conserve exact grid volume (got ${balance.total}, expected ${terrain.initialVolume})`,
  );
});

test('solveToolSoilInteraction differentiates curled heel bearing from nose-down tooth cutting', () => {
  const sample = {
    worldX: 0,
    worldY: 1.85,
    worldZ: 0,
    groundY: 2.0,
    surface: { height: 2.0, material: MATERIALS.TOPSOIL, compaction: 0.2, moisture: 0.2 },
  };
  const baseParams = {
    samples: [sample],
    toolType: 'bucket' as const,
    toolVelocity: { x: 0, y: -0.2, z: -1.4 },
    forwardDir: { x: 0, z: -1 },
    payloadFillRatio: 0.1,
    vehicleMassKg: 14200,
    maxBreakoutForceN: 102000,
  };

  const curledBack = solveToolSoilInteraction({ ...baseParams, toolForwardY: 0.45 });
  const noseDown = solveToolSoilInteraction({ ...baseParams, toolForwardY: -0.45 });

  assert.ok(
    curledBack.totalNormalForceN > noseDown.totalNormalForceN,
    'curled-back bucket belly must develop greater upward bearing support than nose-down teeth',
  );
  assert.ok(
    noseDown.totalDragForceN > curledBack.totalDragForceN * 0.9,
    'nose-down digging teeth must engage strong cutting shear drag',
  );
});




test('aircraft wing stress has a continuous four-colour ramp and overload fracture threshold', () => {
  assert.equal(stressColor(0.1).band, 'green');
  assert.equal(stressColor(0.55).band, 'yellow');
  assert.equal(stressColor(0.85).band, 'orange');
  assert.equal(stressColor(1.1).band, 'red');

  const wing = { id: 'left-wing' as const, maxLoadFactor: 3.8, stress: 0, fatigue: 0, attached: true, massKg: 82 };
  const safe = solveWingStress(wing, {
    liftN: 900,
    aerodynamicDragN: 80,
    bendingMomentNm: 2400,
    torsionMomentNm: 150,
    structuralLimitNm: 18000,
    loadBearingMassKg: 590,
    spanM: 2.6,
    stiffnessNm2: 880000,
    dt: 1 / 60,
  });
  assert.equal(safe.shouldFail, false);
  assert.ok(Number.isFinite(safe.deflectionM));

  const overloaded = solveWingStress(wing, {
    liftN: 26000,
    aerodynamicDragN: 900,
    bendingMomentNm: 26000,
    torsionMomentNm: 4200,
    structuralLimitNm: 18000,
    loadBearingMassKg: 590,
    spanM: 2.6,
    stiffnessNm2: 880000,
    dt: 1 / 60,
  });
  assert.equal(overloaded.shouldFail, true);
});

test('aircraft impact crater deforms live terrain and conserves the soil volume ledger', () => {
  const terrain = new TerrainCore({ size: 96, cellSize: 0.24 });
  terrain.generate();
  const initial = terrain.getGridVolume();
  const before = terrain.getSurfaceHeight(0, 0);
  const result = applyAircraftImpactCrater(terrain, {
    speedMs: 32,
    massKg: 1180,
    contactAreaM2: 4.2,
    soilStrength: 1,
    position: { x: 0, z: 0 },
    direction: { x: 0, z: -1 },
  });
  const after = terrain.getSurfaceHeight(0, 0);
  assert.ok(result.energyJ > 0);
  assert.ok(result.craterRadiusM > 0.45);
  assert.ok(result.removedVolumeM3 > 0);
  assert.ok(result.displacedVolumeM3 > 0);
  assert.ok(after < before, 'impact should leave a real depression in terrain columns');
  assert.ok(Math.abs(terrain.getGridVolume() - initial) < 1e-4, 'ejecta redistribution must conserve terrain volume');
});

test('high-energy aircraft breakup separates structural sections with inherited motion', () => {
  const parts = [
    { id: 'left-wing' as const, maxLoadFactor: 3.8, stress: 0.2, fatigue: 0, attached: true, massKg: 82 },
    { id: 'fuselage' as const, maxLoadFactor: 5, stress: 0.1, fatigue: 0, attached: true, massKg: 420 },
  ];
  const result = evaluateCrashBreakup(
    {
      position: { x: 0, y: 12, z: 0 },
      velocity: { x: 0, y: -42, z: -18 },
      angularVelocity: { x: 0.2, y: 0.4, z: 0.1 },
    },
    1180,
    48,
    parts,
  );
  assert.ok(result.impactEnergyJ > 1_000_000);
  assert.ok(result.detached.includes('left-wing'));
  assert.ok(result.debris.length >= 1);
  assert.equal(parts[0].attached, false);
  assert.ok(result.debris[0].velocity.z < 0, 'detached parts should retain the aircraft velocity');
});
