import * as THREE from 'three';
import type { DestructibleWorld } from '../sim/destructibles';
import type { BridgeSlabState } from '../sim/contracts';
import type { WinchAnchor } from '../sim/vehicleDrivetrain';
import { COMPACT_PAD_ZONE, BRIDGE_TARGET } from '../sim/contracts';
import type { TerrainCore } from '../sim/terrainCore';

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _cableDir = new THREE.Vector3();

export class SiteWorldMeshView {
  public readonly blocksMesh: THREE.InstancedMesh;
  public readonly bridgeGroup: THREE.Group;
  public readonly winchLine: THREE.Mesh;
  public readonly staticAnchors: WinchAnchor[] = [];
  private readonly propsGroup = new THREE.Group();
  private readonly blockGeo: THREE.BoxGeometry;
  private readonly blockMat: THREE.MeshStandardMaterial;

  constructor(
    scene: THREE.Scene,
    terrain: TerrainCore,
    destructibles: DestructibleWorld,
    sharedTexture: THREE.Texture,
  ) {
    const cap = Math.max(256, destructibles.blocks.length + 32);
    this.blockGeo = new THREE.BoxGeometry(1, 1, 1);
    this.blockMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: sharedTexture,
      bumpMap: sharedTexture,
      bumpScale: 0.04,
      roughness: 0.85,
      metalness: 0.06,
    });

    this.blocksMesh = new THREE.InstancedMesh(this.blockGeo, this.blockMat, cap);
    this.blocksMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.blocksMesh.setColorAt(0, _color.setHex(0xffffff));
    if (this.blocksMesh.instanceColor) {
      this.blocksMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    this.blocksMesh.castShadow = true;
    this.blocksMesh.receiveShadow = true;
    this.blocksMesh.frustumCulled = false;
    scene.add(this.blocksMesh);

    this.bridgeGroup = this._buildBridgeMesh();
    this.bridgeGroup.visible = false;
    scene.add(this.bridgeGroup);

    const winchGeo = new THREE.CylinderGeometry(0.036, 0.036, 1, 6);
    const winchMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0x6b3f04,
      emissiveIntensity: 0.45,
      roughness: 0.4,
      metalness: 0.65,
    });
    this.winchLine = new THREE.Mesh(winchGeo, winchMat);
    this.winchLine.visible = false;
    this.winchLine.castShadow = true;
    this.winchLine.frustumCulled = false;
    scene.add(this.winchLine);

    scene.add(this.propsGroup);
    this._buildAnchorsAndMarkers(terrain);
    this.updateBlocks(destructibles);
  }

  private _buildBridgeMesh(): THREE.Group {
    const group = new THREE.Group();
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x4b535d,
      roughness: 0.55,
      metalness: 0.62,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      color: 0xeab308,
      roughness: 0.42,
      metalness: 0.25,
    });

    const deck = new THREE.Mesh(
      new THREE.BoxGeometry(BRIDGE_TARGET.width, 0.28, BRIDGE_TARGET.length),
      steelMat,
    );
    deck.castShadow = true;
    deck.receiveShadow = true;
    group.add(deck);

    // Side safety curbs
    for (const side of [-1, 1]) {
      const curb = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.36, BRIDGE_TARGET.length),
        hazardMat,
      );
      curb.position.set(side * (BRIDGE_TARGET.width * 0.5 - 0.14), 0.18, 0);
      curb.castShadow = true;
      group.add(curb);
    }

    // Approach ramps at both North and South ends
    for (const end of [-1, 1]) {
      const ramp = new THREE.Mesh(
        new THREE.BoxGeometry(BRIDGE_TARGET.width * 0.94, 0.18, 1.35),
        steelMat,
      );
      ramp.position.set(0, -0.14, end * (BRIDGE_TARGET.length * 0.5 + 0.55));
      ramp.rotation.x = end * -0.18;
      ramp.castShadow = true;
      ramp.receiveShadow = true;
      group.add(ramp);
    }

    return group;
  }

  private _buildAnchorsAndMarkers(terrain: TerrainCore): void {
    this.staticAnchors.length = 0;
    while (this.propsGroup.children.length > 0) {
      this.propsGroup.remove(this.propsGroup.children[0]);
    }

    const pylonSpecs: ReadonlyArray<{ id: string; label: string; x: number; z: number; kind: 'pylon' | 'tree' }> = [
      { id: 'pylon_ford_sw', label: 'Ford South Pylon', x: -11.4, z: -2.3, kind: 'pylon' },
      { id: 'pylon_ford_nw', label: 'Ford North Pylon', x: -10.8, z: -9.8, kind: 'pylon' },
      { id: 'pylon_ford_se', label: 'Ford East Pylon', x: -6.2, z: -2.6, kind: 'pylon' },
      { id: 'pylon_ford_ne', label: 'Ford North-East Tree', x: -6.4, z: -10.2, kind: 'tree' },
      { id: 'pylon_center_s', label: 'Channel South Pylon', x: 1.5, z: -1.6, kind: 'pylon' },
      { id: 'pylon_center_n', label: 'Quarry Bench Anchor', x: 1.2, z: -9.6, kind: 'pylon' },
      { id: 'tree_east_s', label: 'East Bank Pine', x: 12.2, z: -1.2, kind: 'tree' },
      { id: 'tree_east_n', label: 'East Ridge Pine', x: 12.6, z: -10.8, kind: 'tree' },
      { id: 'tree_west_s', label: 'West Bank Pine', x: -17.5, z: -1.8, kind: 'tree' },
      { id: 'pylon_yard_s', label: 'Staging Yard Bollard', x: 0.2, z: 10.6, kind: 'pylon' },
    ];

    const steelMat = new THREE.MeshStandardMaterial({ color: 0x3b4048, roughness: 0.45, metalness: 0.65 });
    const bandMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.35, metalness: 0.2 });
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c4028, roughness: 0.92 });
    const foliageMat = new THREE.MeshStandardMaterial({ color: 0x345932, roughness: 0.88 });

    for (const p of pylonSpecs) {
      const y = terrain.getSurfaceHeightBilinear(p.x, p.z);
      if (p.kind === 'pylon') {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 1.35, 10), steelMat);
        post.position.set(p.x, y + 0.62, p.z);
        post.castShadow = true;
        this.propsGroup.add(post);

        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.16, 10), bandMat);
        cap.position.set(p.x, y + 1.18, p.z);
        this.propsGroup.add(cap);

        this.staticAnchors.push({ id: p.id, label: p.label, x: p.x, y: y + 1.05, z: p.z, kind: 'pylon' });
      } else {
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.28, 2.2, 8), trunkMat);
        trunk.position.set(p.x, y + 1.0, p.z);
        trunk.castShadow = true;
        this.propsGroup.add(trunk);

        const crown1 = new THREE.Mesh(new THREE.ConeGeometry(1.15, 2.2, 8), foliageMat);
        crown1.position.set(p.x, y + 2.45, p.z);
        crown1.castShadow = true;
        this.propsGroup.add(crown1);

        const crown2 = new THREE.Mesh(new THREE.ConeGeometry(0.85, 1.7, 8), foliageMat);
        crown2.position.set(p.x, y + 3.4, p.z);
        crown2.castShadow = true;
        this.propsGroup.add(crown2);

        this.staticAnchors.push({ id: p.id, label: p.label, x: p.x, y: y + 0.9, z: p.z, kind: 'tree' });
      }
    }

    // Corner survey stakes outlining the South Haul Compaction Pad
    const stakeGeo = new THREE.CylinderGeometry(0.06, 0.06, 0.72, 6);
    const corners: ReadonlyArray<[number, number]> = [
      [COMPACT_PAD_ZONE.x - COMPACT_PAD_ZONE.halfW, COMPACT_PAD_ZONE.z - COMPACT_PAD_ZONE.halfD],
      [COMPACT_PAD_ZONE.x + COMPACT_PAD_ZONE.halfW, COMPACT_PAD_ZONE.z - COMPACT_PAD_ZONE.halfD],
      [COMPACT_PAD_ZONE.x - COMPACT_PAD_ZONE.halfW, COMPACT_PAD_ZONE.z + COMPACT_PAD_ZONE.halfD],
      [COMPACT_PAD_ZONE.x + COMPACT_PAD_ZONE.halfW, COMPACT_PAD_ZONE.z + COMPACT_PAD_ZONE.halfD],
    ];
    for (const [cx, cz] of corners) {
      const sy = terrain.getSurfaceHeightBilinear(cx, cz);
      const stake = new THREE.Mesh(stakeGeo, bandMat);
      stake.position.set(cx, sy + 0.34, cz);
      stake.castShadow = true;
      this.propsGroup.add(stake);
    }
  }

  public rebuildAnchorHeights(terrain: TerrainCore): void {
    this._buildAnchorsAndMarkers(terrain);
  }

  public updateBlocks(destructibles: DestructibleWorld): void {
    if (!destructibles.dirty) return;
    destructibles.dirty = false;

    const colArr = this.blocksMesh.instanceColor!.array as Float32Array;
    let count = 0;

    for (let i = 0; i < destructibles.blocks.length; i += 1) {
      const b = destructibles.blocks[i];
      if (!b.alive) continue;

      _dummy.position.set(b.x, b.y, b.z);
      _dummy.rotation.set(0, 0, 0);
      const s = b.size * 0.96;
      _dummy.scale.set(s, s, s);
      _dummy.updateMatrix();
      this.blocksMesh.setMatrixAt(count, _dummy.matrix);

      // Slightly darken damaged blocks so cracks/impacts read clearly
      const hpShade = 0.68 + (b.hp / Math.max(1, b.maxHp)) * 0.32;
      _color.setHex(b.colorHex).multiplyScalar(hpShade);
      const off = count * 3;
      colArr[off] = _color.r;
      colArr[off + 1] = _color.g;
      colArr[off + 2] = _color.b;
      count += 1;
    }

    this.blocksMesh.count = count;
    this.blocksMesh.instanceMatrix.needsUpdate = true;
    if (this.blocksMesh.instanceColor) this.blocksMesh.instanceColor.needsUpdate = true;
  }

  public updateBridge(bridge: BridgeSlabState): void {
    this.bridgeGroup.visible = bridge.deployed;
    if (bridge.deployed) {
      this.bridgeGroup.position.set(bridge.x, bridge.y, bridge.z);
    }
  }

  public updateWinchLine(
    active: boolean,
    hookPos?: { x: number; y: number; z: number },
    anchorPos?: { x: number; y: number; z: number },
  ): void {
    this.winchLine.visible = active && Boolean(hookPos) && Boolean(anchorPos);
    if (!this.winchLine.visible || !hookPos || !anchorPos) return;

    _cableDir.set(anchorPos.x - hookPos.x, anchorPos.y - hookPos.y, anchorPos.z - hookPos.z);
    const len = _cableDir.length();
    if (len < 0.05) {
      this.winchLine.visible = false;
      return;
    }
    this.winchLine.position.set(
      (hookPos.x + anchorPos.x) * 0.5,
      (hookPos.y + anchorPos.y) * 0.5,
      (hookPos.z + anchorPos.z) * 0.5,
    );
    _cableDir.multiplyScalar(1 / len);
    this.winchLine.quaternion.setFromUnitVectors(_upAxis, _cableDir);
    this.winchLine.scale.set(1, len, 1);
  }

  public dispose(): void {
    this.blockGeo.dispose();
    this.blockMat.dispose();
    this.winchLine.geometry.dispose();
    (this.winchLine.material as THREE.Material).dispose();
  }
}
