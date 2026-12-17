---
name: js-dirt-physics
description: Design and implement high-fidelity deformable dirt, mud, sand, gravel and snow simulations in JavaScript using Three.js, Web Workers, WebAssembly and WebGPU. Covers persistent terrain, granular flow, cohesive soil, vehicle terramechanics, excavation, grading, water, voxel destruction and performance architecture.
---

# High-fidelity dirt and terrain physics in JavaScript

## Mission and quality bar

Build a persistent, interactive earthwork simulation whose *observable behaviour* approaches the strongest features of Dirt Town, SnowRunner/MudRunner, RoadCraft and Teardown. Do not claim engine-level parity: their internal implementations, budgets and proprietary tuning are not fully public. Treat the named games as behavioural references, not as sources of implementation details.

The target is not a terrain mesh that is cosmetically pushed down when a tyre passes. The target is a material system: matter has mass, composition, moisture, compaction, velocity and history; tools and vehicles exchange momentum with it; and changes persist after the machine leaves.

### Reference behaviours

| Reference | Observable target | Required system |
|---|---|---|
| Dirt Town | Dig, plow, stack and grade material anywhere; layered materials; wetness affects grip and movement; water flows; changes persist | Persistent material ledger, layered terrain, granular/cohesive solvers, hydrology, saveable sparse chunks |
| SnowRunner / MudRunner | Deep ruts, sinkage, wheelspin, mud displacement, changing traction and increasingly damaged tracks | Terramechanics contact, shear displacement, plastic sinkage, bulldozing, wheel torque feedback |
| RoadCraft | Heavy machines reshape ground, push material, build/repair routes and interact with debris | Rigid-body implement contacts, blade resistance, cut/fill accounting, compaction and material logistics |
| Teardown | Destructible structures, local voxel damage, debris and separated fragments | Sparse voxel chunks, damage fields, connectivity analysis, rigid-body fragment conversion |

These games do not all simulate the same thing. A terrain heightfield is excellent for vehicle ruts and road grading but cannot represent a tunnel roof or a vertical cave wall. A voxel field represents those shapes but is expensive for smooth earthmoving. Use multiple representations and explicit conversion rules.

## 1. Non-negotiable design principles

1. **Conserve material.** Every excavation, displacement, particle spawn, bucket load, dump, erosion event and chunk conversion must account for mass. If a particle pool is full, do not silently delete the material; leave it in the source cell or deposit it into a fallback pile.
2. **Separate mass from volume.** Compaction changes bulk volume and density, not mass. Store dry solid mass (or a consistent mass-equivalent quantity) independently from current occupied volume.
3. **Separate simulation from rendering.** Mesh vertices, decals and shader displacement are views of authoritative simulation state, never the state itself.
4. **Use a fixed simulation clock.** Render at display rate; simulate at fixed substeps. Never feed arbitrary render-frame delta directly into contact, granular or fluid solvers.
5. **Use the cheapest valid representation.** Do not run a full particle solver over the entire map. Use a persistent coarse field globally, detailed solvers only in active regions, and rigid bodies for discrete rocks/props.
6. **Make interactions two-way.** Soil pushes back on wheels, blades and buckets. Implement forces must affect vehicle motion; soil movement must affect the terrain state.
7. **Keep history where physics needs it.** Plastic sinkage, compaction, shear displacement, moisture and material mixing cannot be reconstructed from surface height alone.
8. **Determinism is a feature.** Stable update order, seeded randomness, fixed-point or deterministic reductions where practical, and explicit ownership of cells make saves, replays and multiplayer much easier.
9. **Never hide numerical failure with visual smoothing.** Clamp invalid states, record diagnostics and fix the solver. Rendering may smooth the appearance, not conceal mass loss or unstable physics.

## 2. Recommended hybrid architecture

Use four coupled terrain representations, not one universal data structure.

```text
                         INPUT / TOOLS
                 wheels, tracks, blade, bucket
                            |       ^
                            v       |
 VEHICLE RIGID BODY <--> CONTACT / FORCE EXCHANGE
                            |
          +-----------------+------------------+
          |                 |                  |
          v                 v                  v
 PERSISTENT TERRAIN   ACTIVE MATERIAL      SPARSE VOXEL
 FIELD / LAYERS       SOLVER REGION        SOLIDS / CAVES
 SCM-like grid        DEM / PBD / MPM       occupancy + damage
          |                 |                  |
          +----------+------+------------------+
                     |
              WATER / MOISTURE
              shallow water + seepage
                     |
                     v
       AUTHORITATIVE CHUNK STATE + MASS LEDGER
                     |
           dirty-region extraction / LOD
                     v
          THREE.JS GPU RENDERING
     height/material textures, meshes, particles,
       voxel meshes, decals, water and debris
```

### Representation selection

| Representation | Use it for | Do not use it for |
|---|---|---|
| Layered heightfield / SCM-like grid | Large terrain, roads, tyre ruts, compaction, broad grading | Caves, undercuts, vertical walls, true side displacement by itself |
| Cell-based material volume / sparse voxels | Excavation anywhere, tunnels, overhangs, vertical faces, destructible ground | High-resolution full-map simulation at all times |
| DEM granular particles | Sand, gravel, loose spoil, rock fragments, avalanches and dumping | Cohesive wet clay as isolated frictionless grains |
| PBD / XPBD particles | Browser-friendly clumps, piles, collision constraints and tool-local material | Accurate continuum stress without calibration |
| MLS-MPM / continuum solver | Local cohesive soil flow, shear bands, clumping and large deformation | Entire open world at high resolution on a modest browser GPU |
| Rigid-body engine | Rocks, logs, vehicles, attachments and detached debris | Replacing the deformable ground model |

A practical implementation starts with a sparse, layered terrain field plus an SCM-style contact model. Add local granular regions for spoil and a sparse voxel representation only where the player creates overhangs, tunnels or vertical cuts. Add MPM only after profiling proves the cheaper models cannot produce the required behaviour.

## 3. Coordinate system, units and simulation clock

Choose one convention and use it everywhere. Recommended: metres, kilograms, seconds, radians, +Y up, world XZ as the terrain plane, Newtons for forces and Pascals for stress. Convert to kN only at a clearly defined API boundary.

Suggested initial budgets (tune for hardware and scene scale):

| Quantity | Starting range | Notes |
|---|---:|---|
| Coarse terrain cell | 0.15–0.30 m | Broad landscape and distant terrain |
| Active soil cell | 0.05–0.12 m | Wheel ruts, blade cuts and bucket contact |
| Granular particle diameter | 0.04–0.12 m | Visual/physical clods, not literal grains |
| Chunk width | 32–64 coarse cells | Sparse activation and save granularity |
| Vehicle/contact fixed step | 1/120–1/240 s | Depends on stiffness and rigid-body solver |
| Granular substeps | 2–8 per 1/60 s | Use stability tests, not a fixed dogma |
| Water step | 1/30–1/60 s | CFL-limited; can run slower when calm |
| Terrain relaxation | 1/30–1/10 s | Event-driven / dirty-region based |

These are starting points, not universal physical constants. Cell size must be small enough to resolve the tyre footprint and blade thickness. As a rule, aim for at least 3–5 cells across the narrowest contact dimension; otherwise the rut aliases and force distribution becomes visibly blocky.

Use an accumulator:

```js
accumulator += Math.min(frameDt, MAX_FRAME_CATCHUP);
while (accumulator >= FIXED_DT) {
  simulate(FIXED_DT);
  accumulator -= FIXED_DT;
}
render(accumulator / FIXED_DT);
```

Do not increase the physics step to catch up indefinitely after a hitch. Cap catch-up work, preserve the authoritative simulation clock, and expose dropped-time diagnostics during development.

## 4. Authoritative material state

### 4.1 Store physical quantities, not just height

Each terrain cell or voxel region should carry enough state to describe the material that occupies it. A useful minimum per material parcel is:

```ts
interface MaterialParcel {
  materialId: number;
  dryMass: number;          // kg; invariant under compaction
  waterMass: number;        // kg; may migrate separately
  bulkVolume: number;       // m^3 at current compaction / void ratio
  compaction: number;       // normalized state, calibrated per material
  plasticStrain: number;    // accumulated irreversible deformation
  damage: number;           // disturbance / remoulding state
  temperature?: number;     // useful for snow / freeze-thaw
}
```

Do not use an ambiguous `mass` field to mean loose-equivalent height in one subsystem and kilograms in another. If a simplified prototype uses solid-equivalent volume, name it explicitly and centralize all conversions.

A terrain column can hold ordered layers. A more general cell can hold a short list of parcels or a compact mixture. Store the top few layers explicitly and merge deeper layers only under a documented rule. Never merge away a thin hardpan or gravel cap if it changes vehicle support.

Recommended cell state:

- `bedrockHeight` or solid base reference.
- Layer/parcel range into a pooled parcel array.
- Current surface elevation and normal cache.
- Moisture / saturation and pore-water pressure approximation.
- Compaction, plastic sinkage and maximum historical stress.
- Shear displacement / remoulding state.
- Optional water depth and sediment load.
- Dirty flags for physics, collision, render and save updates.

Use structure-of-arrays typed buffers for hot loops. Avoid allocating JS objects, arrays, closures or `Map` entries per cell per tick. A readable object-oriented prototype is fine; production loops should use typed arrays, pools and stable indices.

### 4.2 Material catalogue

Represent materials with independently tunable properties. Do not assume one parameter set can describe every soil type.

```js
export const MATERIALS = {
  drySand: {
    density: 1550, cohesion: 0, frictionAngleDeg: 34,
    bekkerKc: 0, bekkerKphi: 1.2e6, bekkerN: 1.0,
    shearLength: 0.025, permeability: 2e-4,
    porosity: 0.38, reposeDeg: 33, cohesionLossOnRemould: 0.0
  },
  sandyLoam: {
    density: 1450, cohesion: 2500, frictionAngleDeg: 30,
    bekkerKc: 8e3, bekkerKphi: 7e5, bekkerN: 0.85,
    shearLength: 0.035, permeability: 4e-5,
    porosity: 0.45, reposeDeg: 36, cohesionLossOnRemould: 0.25
  },
  clay: {
    density: 1700, cohesion: 12000, frictionAngleDeg: 18,
    bekkerKc: 2e4, bekkerKphi: 3e5, bekkerN: 0.65,
    shearLength: 0.02, permeability: 2e-7,
    porosity: 0.48, reposeDeg: 42, cohesionLossOnRemould: 0.65
  },
  gravel: {
    density: 1850, cohesion: 0, frictionAngleDeg: 40,
    bekkerKc: 0, bekkerKphi: 1.5e6, bekkerN: 1.0,
    shearLength: 0.018, permeability: 8e-4,
    porosity: 0.30, reposeDeg: 39, cohesionLossOnRemould: 0.0
  },
  snow: {
    density: 300, cohesion: 1500, frictionAngleDeg: 25,
    bekkerKc: 2e3, bekkerKphi: 1.5e5, bekkerN: 1.2,
    shearLength: 0.05, permeability: 1e-5,
    porosity: 0.65, reposeDeg: 45, cohesionLossOnRemould: 0.35
  }
};
```

The numbers above are deliberately only seed values for a game model. They are not a validated soil database and must not be copied into a physically calibrated simulation without unit checks and tests. Bekker coefficients are unit-sensitive and depend on the adopted convention and contact geometry. Prefer measured soil-bin data or published parameter-identification procedures when accuracy matters.

### 4.3 Moisture is not a single visual slider

Track water content separately from material strength. A useful game model distinguishes:

- **Dry:** low cohesion for clean sand; high friction but dusty loose surface.
- **Damp:** capillary bonding may increase apparent cohesion in some granular soils.
- **Wet / near saturation:** lower effective stress, reduced bearing capacity, higher viscous drag and more material remoulding.
- **Saturated:** pore pressure can sharply reduce effective normal stress; water and soil may move as a slurry.

Do not apply a universal monotonic “more water = less friction” curve to all materials. Fine clay, damp sand, saturated sand and snow behave differently. Use per-material response curves or a small lookup table over saturation and compaction.

A simple effective-stress approximation is:

\[
\sigma' = \max(0,\sigma - u)
\]

where `sigma` is total normal stress and `u` is pore-water pressure. Use `sigma'` in frictional strength terms. Cohesion and viscosity may also depend on saturation and remoulding.

## 5. Terrain solvers and mass transport

### 5.1 Global heightfield / SCM-like terrain

Use a regular grid for broad terrain and fast contact queries. The grid stores elevation plus material/history channels. Update only touched cells and their neighbourhoods.

The classic Bekker pressure-sinkage relation is:

\[
p = \left(\frac{k_c}{b}+k_\phi\right)z^n
\]

where `p` is pressure, `z` is sinkage, `b` is a characteristic contact width, and coefficients must use a consistent unit system. It is empirical, not a universal constitutive law.

The heightfield solver should support:

- Elastic recovery under small unloading, with bounded damping.
- Plastic sinkage after yield, retained after the wheel leaves.
- Compaction that increases density / bearing capacity without deleting mass.
- Lateral bulldozing or an explicit displaced-material ledger.
- Surface relaxation by material-specific slope stability.
- Material-layer exposure when the top layer is removed.

A heightfield-only rut can look convincing, but it is not mass-conserving if the rut is simply lowered. For every plastic depression, either move material to shoulders / berms, move it into a tracked displaced-material store, or explicitly model compaction as a reduction in void volume while preserving dry mass. Keep those cases distinct.

### 5.2 Granular solver: DEM or PBD

For sand, gravel, loose earth and spoil piles, use a local particle region. Each particle represents a clod or parcel, not an individual grain. Use a spatial hash or counting-sort grid to find neighbours.

A practical browser solver:

1. Integrate gravity and external forces with a fixed substep.
2. Build particle-to-cell ranges using integer cell keys.
3. Solve particle-particle non-penetration constraints.
4. Solve friction / tangential constraints with a Coulomb limit.
5. Solve particle-terrain and particle-tool contacts.
6. Apply a small number of position-based iterations.
7. Sleep settled particles and deposit them back into the authoritative terrain ledger.

For better granular behaviour, add rolling resistance, particle shape variation, cohesion for damp clumps and a repose-angle calibration. A sphere-only pile often rolls too freely; use clumped multi-sphere shapes or irregular proxy particles when the budget allows.

Do not spawn thousands of decorative particles and assume they form a physically correct pile. Each active particle must carry material identity and mass, and deposit must restore the same mass and composition to the terrain.

### 5.3 Cohesive soil: continuum / MPM

Wet clay and cohesive soil need persistent deformation and shear. Isolated frictional particles tend to look like gravel. For a high-fidelity local solver, use MLS-MPM or another continuum method in a bounded active volume around the excavator, wheel or blade.

MLS-MPM substep outline:

1. Reset the local grid accumulators.
2. Particle-to-grid (P2G): transfer mass and momentum with quadratic B-spline weights; transfer stress through the affine/APIC state.
3. Grid update: normalize momentum, apply gravity, boundary conditions, collision impulses and external tool forces.
4. Grid-to-particle (G2P): gather velocity and affine velocity gradient.
5. Advect particles and update deformation gradient.
6. Apply a calibrated plasticity model (e.g. Drucker–Prager return mapping) and update density / volume.
7. Resolve particle boundaries and transfer settled material back to the persistent field when safe.

The deformation gradient, stress, plastic strain and density must be updated consistently. A short illustrative return-mapping function is not a complete MPM implementation: a real implementation needs a stable SVD or polar decomposition, correct constitutive parameters, determinant safeguards, boundary handling and validation scenes.

Use MPM only in a small active domain. Keep its particles and grid local, pool buffers, and avoid GPU readback every frame. If the user digs a large open pit, convert settled material to the persistent terrain representation rather than keeping every parcel in a permanently active MPM volume.

### 5.4 Avalanche and repose relaxation

Relaxation should transfer mass, not merely average heights. For neighbouring cells, compare surface slope against a material-specific stable slope. Transfer a bounded amount of top-layer material from the unstable cell to the lower cell, preserving material ID, dry mass, water mass and compaction history according to a documented disturbance rule.

Use double-buffered transfers or a deterministic work queue. Updating neighbours in-place in arbitrary order can create directional bias and checkerboarding. Use a 4- or 8-neighbour stencil with correct diagonal distance, and limit the transfer per pass. Run multiple small passes instead of one large correction.

For cohesive banks, repose angle alone is insufficient. Add a simple cohesion / tensile cutoff or a local slope-stability test so damp clay can form steeper faces than dry sand, while saturated weak soil can slump.

## 6. Vehicle contact and terramechanics

### 6.1 Contact patch, not a single wheel point

Sample the actual tyre or track footprint against the terrain. Each sample contributes a contact area, penetration, normal force and shear force. Weight samples so total area equals the footprint area; do not accidentally apply a full cell area to every overlapping sample.

For each contact sample:

1. Query surface height, normal, top material, compaction, moisture and history.
2. Compute geometric penetration and normal velocity.
3. Compute elastic pressure and plastic yield response.
4. Integrate normal force over sample area.
5. Compute longitudinal and lateral slip at the contact point, including wheel angular velocity.
6. Compute shear stress and integrate traction.
7. Apply equal-and-opposite forces and axle torque to the wheel/chassis.
8. Apply plastic sinkage, shear displacement and displaced soil to terrain.

### 6.2 Normal pressure and sinkage

A simple elastic-plastic law can combine an elastic trial pressure with a Bekker-like yield pressure. The implementation must be dimensionally consistent and must not add geometric penetration to an already accumulated plastic sinkage twice.

Use a history variable for permanent sinkage and a separate elastic deflection. On unloading, elastic deformation can recover; plastic deformation remains. Add vertical damping based on relative normal velocity, but cap it to avoid artificial attraction or explosive impulses.

### 6.3 Shear and traction

The Janosi–Hanamoto relationship is a useful starting point:

\[
\tau = (c + \sigma'\tan\phi)\left(1-e^{-j/K}
ight)
\]

where `j` is accumulated shear displacement, `K` is the shear deformation length, `c` is cohesion and `sigma'` is effective normal stress. Limit the resulting tangential force by the available normal force and the chosen friction model.

Compute longitudinal slip from tyre surface velocity relative to the ground and lateral slip from the wheel's side velocity. Apply the shear force opposite relative slip. The reaction torque must oppose wheel spin consistently. Test forward and reverse motion separately; sign mistakes commonly produce a wheel that accelerates itself.

### 6.4 Bulldozing, rut shoulders and remoulding

A wheel does not simply lower a rectangular strip. It pushes soil forward and sideways, creates shoulders, compacts the base, and may carry mud on the tread. Model a fraction of displaced volume as lateral/forward berms based on slip direction, tyre geometry and material state. Preserve the remaining fraction as compaction only if the measured bulk-volume reduction supports it.

Track `shearDisplacement`, `plasticStrain`, `compaction` and `remoulding` independently. Repeated passes can harden dry compactable road base, but remoulded wet clay may lose structure and become weaker. Do not assume every repeated pass increases strength.

### 6.5 Whole-vehicle consequences

Getting stuck should emerge from the coupled model:

- Increased sinkage raises rolling resistance and can place the chassis on the ground.
- Saturation reduces effective stress and available shear strength.
- High wheel slip shears and remoulds soil, displacing it behind and beside the tyre.
- A loaded vehicle increases contact pressure and may exceed bearing capacity.
- Differential wheel loads and suspension articulation change which tyres carry the load.
- Belly contact, axle contact and bumper/plough contact can immobilize the vehicle even if the tyres still have traction.

Use a rigid-body vehicle model with suspension, wheel inertia, engine torque, gearing, brakes and differential behaviour. A visual wheel rotation animation is not a drivetrain simulation. The soil model must feed forces back into wheel angular velocity and chassis motion.

### 6.6 Tracked vehicles

Represent each track as a sequence of shoes or a continuous belt approximation with distributed contact samples. Track grouser geometry should create local shear and bulldozing. Do not approximate a tracked vehicle as two frictionless wide rectangles; it will float unnaturally and fail to create realistic track marks.

## 7. Excavators, buckets, dozers and graders

### 7.1 Tool contact framework

All earthmoving tools should use a common contact interface:

```ts
interface SoilTool {
  transform: Matrix4;
  linearVelocity: Vector3;
  angularVelocity: Vector3;
  contactGeometry: ToolCollider;
  materialCapacity?: number;
  applyReactionForce(force: Vector3, point: Vector3): void;
}
```

For each fixed substep, sweep the cutting geometry from previous to current transform. Subdivide movement so the tool advances no more than roughly half an active cell per sweep step. A single endpoint test will tunnel through thin soil layers at speed.

### 7.2 Excavator bucket

A bucket must have a real load state, not a visual dirt mesh parented to the bucket. Track each parcel's material, dry mass, water mass, bulk volume and compaction. Bucket capacity is a volume limit; mass affects the excavator boom, arm, chassis and tipping stability.

Bucket interaction sequence:

1. Sweep cutting edge and bucket interior through the soil.
2. Detect cells/voxels intersected by the cutting volume.
3. Remove only material inside the swept volume, top layers first unless the tool geometry cuts a side face.
4. Transfer parcels into the bucket inventory, respecting capacity and fill efficiency.
5. Apply cutting resistance and soil reaction forces to the bucket linkage.
6. While carrying, include load mass and centre of mass in the machine dynamics.
7. When dumping, release parcels with initial velocity from bucket motion and gravity.
8. Deposit settled parcels into the terrain or active granular solver.

The bucket should not instantly empty when it rotates past an arbitrary angle. Material should remain until gravity, wall friction and cohesion permit it to slide. A simple bucket fill model can approximate this with an angle-dependent release threshold; a more advanced model uses particle collision against the bucket shell.

### 7.3 Bulldozer blade

A dozer blade is a moving obstacle that accumulates and pushes material. Sample along the cutting edge and blade face, compute penetration and passive earth resistance, and move material into a windrow. Blade yaw and tilt must change the direction and distribution of the windrow.

Do not move an entire cell's height into one destination cell. Distribute the displaced parcel across a swept footprint using weights that sum to one. Apply equal-and-opposite reaction force to the blade and machine. The load should build as the blade pushes a larger wedge of soil; resistance should depend on depth, width, material density, cohesion, internal friction and blade geometry.

### 7.4 Grader and compactor

A grader should cut high spots and spread material laterally according to blade angle, articulation and travel direction. A compactor should apply repeated cyclic pressure, increase density and reduce void ratio while preserving dry mass. Do not simply lower the terrain height by a fixed amount on each pass.

Road construction should be a material sequence: subgrade, compacted base, gravel cap and optional surface layer. Each layer should have distinct bearing, permeability, roughness and wear properties.

## 8. Water, saturation, erosion and mud

### 8.1 Shallow-water solver

Use a conservative finite-volume or virtual-pipe shallow-water model for surface runoff. Store water depth and directional flux per cell. Compute outgoing flux from hydraulic head, then scale all outgoing fluxes so a cell cannot export more water than it contains. Update all cells from a separate flux buffer; do not update depth in-place while neighbouring cells are still calculating flux.

For stability, enforce a CFL condition based on water depth, gravity-wave speed and cell size. Clamp only tiny floating-point negatives; large negative depths indicate a solver bug.

### 8.2 Infiltration and pore water

Water should infiltrate according to material permeability, saturation deficit and available surface water. Fine clay drains slowly; sand drains faster. Track water mass in surface water and soil separately. Evaporation, drainage and runoff are explicit mass sinks/sources with documented rates.

A browser-friendly model can use a simplified Green-Ampt-style infiltration capacity or a per-material rate law. The key is that moisture changes gradually and spatially, rather than switching instantly when rain touches a cell.

### 8.3 Erosion and sediment

Erosion depends on flow speed, slope, shear stress and material erodibility. When flow capacity exceeds suspended sediment, detach a bounded quantity of surface material. When capacity falls, deposit sediment. Advect suspended sediment with water flux and preserve its material identity or mixture composition.

Rain should fill ruts and ditches, water should seek lower hydraulic head, and drainage channels should change subsequent moisture and traction. This feedback is essential for believable off-road terrain.

### 8.4 Mud as a coupled material state

Mud is not just brown water. It is saturated or near-saturated soil with reduced effective stress, viscous resistance, shear thinning/remoulding and material transport. Use a continuum solver locally for thick slurry or a simplified viscoplastic constitutive law in the terrain model. A thin wet surface can remain a heightfield with a moisture-dependent traction layer.

## 9. Sparse voxel terrain, tunnels and destruction

### 9.1 Why a heightfield is not enough

A heightfield stores one surface height per XZ coordinate. It cannot represent an overhang, cave, tunnel, vertical cut face, bridge underside or a hole beneath intact ground. Do not attempt to fake these features by stretching a heightfield mesh.

Use a sparse voxel or sparse signed-distance representation in regions where topology changes. A practical hybrid is:

- Heightfield for the ordinary ground surface.
- Sparse 3D voxel chunks for tunnels, caves, vertical cuts and destructible rock.
- Material parcels attached to occupied voxels or voxel clusters.
- A transition/ownership layer to avoid double-counting material where the heightfield and voxel region overlap.

### 9.2 Voxel data

Use chunked typed arrays with occupancy, material ID, damage/health and optional density. For smooth surfaces, use a signed-distance field and extract meshes with marching cubes or dual contouring. For blocky destruction, greedy meshing of occupied voxel faces is cheaper. Choose intentionally; do not mix mesh extraction strategies without clear ownership.

Damage should be applied from tool impact, cutting, explosions or structural stress. When cells are removed, transfer their material mass to debris parcels or a debris pool. Never delete destroyed voxels without accounting for their mass if they represent soil or rock that should fall.

### 9.3 Connectivity and detached fragments

After a structural edit, identify connected components. Flood-fill or union-find can find fragments, but do not run a full-volume scan after every voxel change. Track dirty chunks, update local connectivity, and periodically reconcile component labels. Components still connected to anchored terrain remain static; detached components can become rigid bodies if their size and shape justify it.

For very large structures, use hierarchical connectivity: local components per chunk, then connectivity between chunk boundary faces. Avoid creating one rigid body per voxel. Merge fragments below a mass/size threshold or keep them as debris particles.

### 9.4 Terrain conversion and seams

When converting heightfield material into a voxel excavation region, transfer exact parcel mass and remove it from the heightfield. When converting settled voxel debris back, transfer it once and clear the voxel ownership. Define a single owner for every parcel at all times. This prevents duplicate soil at seams and invisible mass loss.

## 10. Three.js rendering

Rendering must expose the simulation state without becoming the source of truth.

### 10.1 Terrain surface

Use chunked meshes with GPU height/material textures. Update only dirty chunks or dirty texture rectangles. A coarse collision/simulation grid can feed a finer render mesh with shader displacement and normal reconstruction. Keep visual microdetail separate from physical surface geometry.

### 10.2 Material shading

Blend triplanar albedo and normal maps using material weights. Include moisture darkening, roughness/gloss response, compaction smoothing, exposed subsurface layers, disturbed soil colour and wet/dry boundaries. Use physically plausible variation rather than one flat brown material.

### 10.3 Ruts and tracks

The actual terrain deformation must form the rut. Decals are supplemental: tread patterns, mud smears, wheel spray and fine surface scratches. Decals must not imply a rut where the collision surface is flat.

### 10.4 Particles and debris

Use `InstancedMesh` or GPU instancing for active clods, dust, gravel and debris. Use separate visual particles for dust/spray that do not carry mass; clearly distinguish them from physical material parcels. Physical parcels must be deposited or transferred back into the authoritative material state.

### 10.5 LOD and mesh updates

Use near/mid/far terrain LOD. Near the camera, show fine geometry and high-frequency material detail. Far away, use coarser meshes and baked normals. Rebuild mesh topology asynchronously for voxel edits and swap the result when ready. Avoid synchronous full-chunk remeshing in the render loop.

## 11. JavaScript, workers, WASM and WebGPU

### 11.1 Threading

Run simulation away from the main render thread where practical. A dedicated Worker should own authoritative terrain state. Use `SharedArrayBuffer` only when deployment headers permit cross-origin isolation; otherwise use transferable buffers or explicit snapshots. Define buffer ownership and synchronization so the renderer never reads half-written state.

### 11.2 Data layout

Use typed arrays and pooled buffers for hot data. Prefer:

- Flat indices and integer chunk IDs.
- Structure-of-arrays for particles and terrain fields.
- Fixed-capacity pools with explicit overflow handling.
- Spatial hashing / counting sort for neighbours.
- Dirty bitsets instead of allocating `Set` objects every tick.
- Separate physics, render and persistence dirty flags.

### 11.3 WebGPU

WebGPU is appropriate for large parallel kernels: particle-grid transfer, grid updates, material-field operations, water flux, normal generation and mesh preprocessing. Keep rigid-body orchestration and gameplay logic on the CPU initially.

GPU implementation requirements:

- Design explicit buffer layouts and alignment.
- Use ping-pong buffers for read/write separation.
- Avoid floating-point atomics assumptions; use supported integer atomics with fixed-point scaling, or a gather/sort/reduce strategy.
- Calculate fixed-point overflow bounds before selecting scale.
- Keep reductions deterministic where possible.
- Avoid synchronous GPU readback. Read back only changed summaries or asynchronous snapshots.
- Validate GPU kernels against a CPU reference solver on small deterministic scenes.

### 11.4 WASM

Move CPU hotspots to WASM only after profiling. Good candidates include voxel connectivity, meshing, particle neighbour construction and soil contact loops. Keep the JS API stable so the solver can move between JS, WASM and WebGPU without rewriting gameplay systems.

## 12. Persistence, streaming and multiplayer readiness

Store authoritative chunk state, not rendered meshes. Save changed chunks only, using versioned binary data and compression. Persist material parcels, compaction, moisture, plastic sinkage, voxel edits, water and any active material inventory.

Each chunk should have:

- Stable coordinates and version.
- Authoritative simulation arrays.
- Material parcel pool/ranges.
- Dirty revision number.
- Optional compressed baseline plus edit journal.

For multiplayer, do not independently simulate the same shared soil on every client and hope floating-point results match. Use an authoritative host/server or deterministic command replication. Replicate tool transforms/commands and authoritative chunk deltas, with periodic correction snapshots. Include ownership and revision IDs to prevent two clients moving the same parcel twice.

## 13. Debugging and validation tools

Build debug visualizations before tuning art:

- Material ID and layer depth.
- Dry mass / bulk density / porosity.
- Moisture and pore pressure.
- Compaction and plastic strain.
- Contact pressure and shear stress.
- Wheel slip ratio and sinkage.
- Particle velocity and neighbour count.
- Water depth and flux vectors.
- Voxel connectivity IDs.
- Per-chunk CPU/GPU time and dirty-cell count.
- Total mass by material and subsystem.

Expose live parameter controls for material coefficients. Record simulation traces so the same test can be replayed after a code change.

## 14. Performance strategy

1. Start with a small active simulation window around vehicles and tools.
2. Sleep stable terrain chunks and settled particles.
3. Wake chunks from wheel, tool, water or collision events.
4. Keep coarse distant terrain and fine local terrain separate.
5. Use broadphase bounds before cell/voxel queries.
6. Limit particle count with mass-preserving fallback deposition.
7. Pool memory; avoid per-frame garbage collection spikes.
8. Batch GPU uploads and update only dirty ranges.
9. Profile CPU, GPU, memory bandwidth and synchronization separately.
10. Only port a hotspot after a profiler proves it is a bottleneck.

Never promise a fixed particle count or grid size independent of device. Expose quality tiers and adapt active radius, cell resolution, particle budget and solver iterations while preserving the same material rules.

## 15. Acceptance tests

A system is not ready because it looks convincing in one screenshot. It must pass repeatable physical tests.

| Test | Pass condition |
|---|---|
| Mass audit | Total dry mass by material across terrain, particles, buckets, voxels and sediment stays within 0.1% over a 10-minute deterministic test, excluding explicitly measured boundary fluxes |
| Compaction | A loaded compactor reduces bulk volume and raises density without changing dry mass |
| Sand pile | Pile settles to a stable, material-dependent slope without checkerboarding or unexplained mass drift |
| Clay bank | Cohesive damp clay holds a steeper face than dry sand; saturated weak clay slumps more readily |
| Wheel path | Repeated passes create persistent ruts, berms, compaction and changing traction |
| Load sensitivity | A heavier vehicle sinks more on the same weak soil when contact geometry is unchanged |
| Tyre pressure/contact | A wider contact patch generally lowers average pressure and sinkage, subject to tyre deformation model |
| Wheelspin | Excess slip shears/remoulds soil, throws material and reduces useful traction rather than creating free acceleration |
| Reverse | Reverse wheel rotation produces correctly signed traction and axle reaction torque |
| Chassis belly | A vehicle can become grounded on its underbody even when wheels still rotate |
| Dozer pass | Blade produces a windrow, changes machine resistance and conserves displaced material |
| Bucket | Bucket capacity, material mass and centre of mass change as it fills; dumping deposits the same material once |
| Water | Water flows downhill, fills ruts, drains according to permeability and never becomes negative |
| Erosion | Sediment is detached, advected and deposited with a mass ledger |
| Tunnel | A tunnel retains a roof and side walls; a heightfield-only implementation must fail this test by design |
| Voxel destruction | Detached components become debris without duplicating or deleting represented mass |
| Frame-rate independence | A fixed simulation replay gives the same result at 30, 60, 120 and 144 Hz render rates |
| Save/load | Reloaded chunk state reproduces geometry, material layers, moisture, compaction and vehicle tracks |
| Stress test | Worst-case active region stays within target frame and memory budgets without unbounded queues |

## 16. Recommended implementation roadmap

Do not attempt every solver at once. Build a complete, testable loop at each stage.

### Phase 1 — Persistent material terrain

- Fixed timestep and world units.
- Sparse chunked terrain grid.
- Layered material parcels and mass audit.
- Surface mesh and dirty-chunk updates.
- Dig/raise debug brush and slope relaxation.

**Exit gate:** dig a trench and pile the removed material beside it; mass remains constant and changes survive save/load.

### Phase 2 — Vehicle contact

- Rigid-body vehicle with suspension and wheel inertia.
- Contact patch sampling.
- Elastic/plastic sinkage and shear traction.
- Compaction history, berm displacement and chassis contact.

**Exit gate:** drive repeated paths through sand, clay and gravel; observe distinct sinkage, slip and rut behaviour.

### Phase 3 — Earthmoving equipment

- Swept blade and bucket geometry.
- Bucket parcel inventory and load mass.
- Windrows, grading, compaction and material layers.
- Tool reaction forces on machine joints.

**Exit gate:** excavate, load, transport, dump and grade a road without material duplication or loss.

### Phase 4 — Granular material

- Local particle region with neighbour search.
- Friction, rolling resistance, cohesion and sleep/deposit.
- Mass-preserving pool overflow.

**Exit gate:** sand/gravel piles flow naturally from a bucket and settle without jitter.

### Phase 5 — Water and wet soil

- Conservative shallow-water flux.
- Infiltration, saturation, drainage and erosion.
- Effective stress and moisture-dependent material response.

**Exit gate:** rain fills ruts, water drains through permeable material, and a saturated road changes vehicle behaviour.

### Phase 6 — Voxel topology and destruction

- Sparse voxel chunks or SDF regions.
- Tunnel and overhang support.
- Connectivity and detached fragments.
- Heightfield/voxel material ownership transfer.

**Exit gate:** dig a tunnel, remove a wall section and let detached debris settle without seams or mass errors.

### Phase 7 — High-fidelity local continuum

- MLS-MPM or another validated continuum solver.
- Local active domains and stable plasticity.
- CPU reference implementation and GPU parity tests.

**Exit gate:** cohesive wet soil visibly shears and flows in cases where the cheaper terrain and particle models fail.

### Phase 8 — Production optimization

- Worker ownership and buffer protocol.
- WASM/WebGPU hotspots.
- LOD, streaming, persistence and profiling.
- Deterministic replication if multiplayer is required.

## 17. Common implementation mistakes

- **Height-only terrain:** produces holes in the mass ledger and cannot represent tunnels.
- **Compaction deletes volume:** confusing bulk volume with dry mass causes material to disappear.
- **One particle per grain everywhere:** destroys browser performance and is unnecessary for game-scale clods.
- **Particles without material ownership:** creates visually good but non-conservative dirt effects.
- **One universal moisture curve:** makes sand, clay and snow behave alike.
- **Point-contact tyres:** create narrow, noisy ruts and unstable forces.
- **Incorrect contact area:** multiplying pressure by the same cell area for every sample overestimates force.
- **Mixing kPa, Pa, kN and N:** causes forces to be wrong by factors of 1,000 or more.
- **Applying penetration twice:** double-counts plastic sinkage and makes wheels sink without limit.
- **In-place neighbour updates:** creates directional bias and order-dependent avalanches.
- **Endpoint-only tool tests:** buckets and blades tunnel through terrain.
- **Instant bucket dumping:** ignores cohesion, friction, bucket motion and payload mass.
- **Visual-only rut decals:** the tyre appears embedded while collision remains flat.
- **Unbounded GPU readback:** stalls the CPU and removes the benefit of GPU simulation.
- **Unvalidated MPM shader:** can look plausible while violating mass, momentum or plasticity constraints.

## 18. Technical references

Use these as foundations for algorithms and validation, not as proof that any named commercial game uses the same implementation.

- Pavel Zagrebelnyy, “Mud and Water of Spintires: MudRunner,” Game Developer (2017): terrain texture channels, local mud deformation and visual/physics representation. https://www.gamedeveloper.com/programming/mud-and-water-of-spintires-mudrunner
- Project Chrono, Vehicle terrain models: SCM, granular, FEA and continuum terrain choices; Bekker pressure-sinkage formulation and sparse deformed-node strategy. https://api.projectchrono.org/vehicle_terrain.html
- Project Chrono, CRM deformable terrain guide: SCM heightfield versus SPH continuum trade-offs. https://api.chrono.projectchrono.org/vehicle_terrain_crm_api_.html
- Project Chrono, terrain synchronization: sparse deformed-node state and implications for sharing terrain edits. https://api.projectchrono.org/10.0.0/terrain_synchronization.html
- Wong, J. Y., *Theory of Ground Vehicles*: terramechanics, Bekker pressure-sinkage and vehicle-soil interaction.
- Janosi and Hanamoto (1961): shear displacement relationship for tyre/soil traction.
- Macklin et al. (2014), “Unified Particle Physics for Real-Time Applications”: position-based constraints and stable real-time particle simulation.
- Hu et al. (2018), “A Moving Least Squares Material Point Method with Displacement Discontinuity and Two-Way Rigid Body Coupling”: MPM foundations for large deformation and coupling.
- Klár et al. (2016), “Drucker-Prager Elastoplasticity for Sand Animation”: granular plasticity for animation.
- Mei, Decaudin and Hu (2007), “Fast Hydraulic Erosion Simulation and Visualization on GPU”: virtual-pipe water flow and erosion.
- Official Dirt Town store description: stated player-facing features include persistent site-wide terrain changes, layered materials, moisture-dependent grip/material movement, water flow, and interaction with rocks and trees. https://store.steampowered.com/app/5275590/Dirt_Town/
- Saber Interactive, RoadCraft: stated design target of heavy machinery reshaping terrain and interacting with materials and objects. https://saber.games/games/roadcraft

## 19. Instructions for an AI coding agent using this skill

When asked to implement or improve a dirt simulation:

1. Inspect the existing project, current physics engine, coordinate convention, terrain representation, render loop and file structure before proposing code.
2. Identify which representation currently owns terrain mass and surface collision. Do not add a second competing source of truth.
3. State the current fidelity tier and the next measurable target. Do not claim Dirt Town/SnowRunner/Teardown parity based on visual resemblance alone.
4. Preserve working vehicle controls, camera behaviour, input mappings and existing application bridges unless explicitly asked to change them.
5. Implement one complete vertical slice at a time: state, solver, force exchange, rendering, persistence and tests.
6. Use fixed timestep, typed arrays, pooled allocations and dirty-region updates in hot paths.
7. Add a mass audit before adding more particle effects or excavation tools.
8. Add debug overlays for contact pressure, sinkage, moisture, compaction and material IDs before tuning coefficients.
9. Validate forward/reverse, different frame rates, material changes, save/load and pool overflow.
10. Explain approximations and limitations honestly. If a requested feature requires voxels or continuum mechanics, do not fake it with a height offset and call it complete.

The desired result is a coherent material simulation in which every visible change has a corresponding physical state transition, every tool receives a believable reaction force, and the terrain remembers what happened.
