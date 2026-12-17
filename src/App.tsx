import { useEffect, useRef, useState } from 'react';
import { TitleScreen } from './components/TitleScreen';
import { GameHud } from './components/GameHud';
import { DirtworksEngine, type GameState, type HudSnapshot } from './scene/DirtworksEngine';
import { MATERIALS } from './sim/materials';

const INITIAL_HUD: HudSnapshot = {
  telemetry: {
    name: 'Dozer',
    tool: 'blade',
    speed: 0,
    payloadVolume: 0,
    payloadCapacity: 0,
    payloadMassKg: 0,
    payloadMaterial: MATERIALS.TOPSOIL,
    carriedCubes: 0,
    stability: 1,
    toolLift: 0.32,
    toolTilt: 0,
    resistanceKN: 0,
    normalizedLoad: 0,
    isDigging: false,
    isRockStrike: false,
    groundMaterial: MATERIALS.TOPSOIL,
    groundMoisture: 0.15,
    groundCompaction: 0.25,
    grip: 0.74,
    displacedRate: 0,
    toolAction: 'idle',
    awd: true,
    diffLock: true,
    lowGear: false,
    isTracked: true,
    winchConnected: false,
    winchAnchorLabel: null,
    winchDistanceM: 0,
    winchTensionKN: 0,
    boggedFactor: 0,
    slipRatio: 0,
    inWater: false,
  },
  selectedIndex: 0,
  rainEnabled: false,
  muted: false,
  massTotal: 0,
  massInitial: 0,
  pointerLocked: false,
  brushMaterial: MATERIALS.TOPSOIL,
  mouseEditMode: 'none',
  statusMessage: null,
  contracts: [],
  canDeployBridge: false,
  bridgeDeployed: false,
  lastSavedAt: null,
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<DirtworksEngine | null>(null);

  const [gameState, setGameState] = useState<GameState>('title');
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [contextLost, setContextLost] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return undefined;

    const engine = new DirtworksEngine(container, {
      onHudUpdate: (snapshot) => setHud(snapshot),
      onGameStateChange: (state) => setGameState(state),
      onContextLostChange: (lost) => setContextLost(lost),
    });
    engineRef.current = engine;

    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      engine.setGameState('playing');
    } else {
      document.body.dataset.state = 'title';
    }

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  return (
    <div className="relative w-full h-full overflow-hidden bg-stone-950">
      <div ref={mountRef} className="w-full h-full" />

      {contextLost && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-stone-950/90 text-stone-200 text-sm">
          Restoring 3D quarry graphics context...
        </div>
      )}

      {gameState === 'title' && (
        <TitleScreen onStart={() => engineRef.current?.startGame()} />
      )}

      {(gameState === 'playing' || gameState === 'paused') && (
        <GameHud
          hud={hud}
          gameState={gameState}
          onSelectVehicle={(idx) => engineRef.current?.selectVehicle(idx)}
          onToggleAwd={() => engineRef.current?.toggleAwd()}
          onToggleDiffLock={() => engineRef.current?.toggleDiffLock()}
          onToggleLowGear={() => engineRef.current?.toggleLowGear()}
          onToggleWinch={() => engineRef.current?.toggleWinch()}
          onDeployBridge={() => engineRef.current?.deployBridge()}
          onToggleRain={() => engineRef.current?.toggleRain()}
          onToggleMute={() => engineRef.current?.toggleMute()}
          onSave={() => void engineRef.current?.saveWorld()}
          onLoad={() => void engineRef.current?.loadWorld()}
          onReset={() => void engineRef.current?.resetWorld()}
          onPauseToggle={() =>
            engineRef.current?.setGameState(gameState === 'paused' ? 'playing' : 'paused')
          }
          onReturnToTitle={() => engineRef.current?.setGameState('title')}
          onSetMouseEditMode={(mode) => engineRef.current?.setMouseEditMode(mode)}
          onSetBrushMaterial={(mat) => engineRef.current?.setBrushMaterial(mat)}
        />
      )}
    </div>
  );
}
