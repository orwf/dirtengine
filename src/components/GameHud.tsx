import React, { useState } from 'react';
import {
  Anchor,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  CloudRain,
  FolderOpen,
  Pause,
  RotateCcw,
  Save,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { MATERIAL_LIST, MATERIAL_PROPS, type MaterialId } from '../sim/materials';
import type { GameState, HudSnapshot, MouseEditMode } from '../scene/DirtworksEngine';

interface GameHudProps {
  hud: HudSnapshot;
  gameState: GameState;
  onSelectVehicle: (index: number) => void;
  onToggleAwd: () => void;
  onToggleDiffLock: () => void;
  onToggleLowGear: () => void;
  onToggleWinch: () => void;
  onDeployBridge: () => void;
  onToggleRain: () => void;
  onToggleMute: () => void;
  onSave: () => void;
  onLoad: () => void;
  onReset: () => void;
  onPauseToggle: () => void;
  onReturnToTitle: () => void;
  onSetMouseEditMode: (mode: MouseEditMode) => void;
  onSetBrushMaterial: (mat: MaterialId) => void;
}

const VEHICLES_META = [
  { index: 0, label: 'Dozer', keyHint: '1' },
  { index: 1, label: 'Loader', keyHint: '2' },
  { index: 2, label: 'Dump', keyHint: '3' },
  { index: 3, label: 'Roller', keyHint: '4' },
] as const;

export const GameHud: React.FC<GameHudProps> = ({
  hud,
  gameState,
  onSelectVehicle,
  onToggleAwd,
  onToggleDiffLock,
  onToggleLowGear,
  onToggleWinch,
  onDeployBridge,
  onToggleRain,
  onToggleMute,
  onSave,
  onLoad,
  onReset,
  onPauseToggle,
  onReturnToTitle,
  onSetMouseEditMode,
  onSetBrushMaterial,
}) => {
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [contractsOpen, setContractsOpen] = useState(false);

  const { telemetry } = hud;
  const loadPct = Math.min(100, Math.round(telemetry.normalizedLoad * 100));
  const payloadPct =
    telemetry.payloadCapacity > 0 && Number.isFinite(telemetry.payloadCapacity)
      ? Math.min(100, Math.round((telemetry.payloadVolume / telemetry.payloadCapacity) * 100))
      : Math.min(100, Math.round((telemetry.payloadVolume / 4.0) * 100));
  const groundProps = MATERIAL_PROPS[telemetry.groundMaterial];
  const payloadProps = MATERIAL_PROPS[telemetry.payloadMaterial];
  const completedCount = hud.contracts.filter((c) => c.completed).length;

  return (
    <div className="fixed inset-0 z-10 pointer-events-none select-none">
      {/* Center Crosshair when pointer-locked or sculpting */}
      {(hud.pointerLocked || hud.mouseEditMode !== 'none') && gameState === 'playing' && (
        <div
          aria-hidden="true"
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-5 pointer-events-none opacity-80"
        >
          <div className="absolute left-1/2 top-0 -translate-x-1/2 w-0.5 h-5 bg-white shadow-sm" />
          <div className="absolute top-1/2 left-0 -translate-y-1/2 h-0.5 w-5 bg-white shadow-sm" />
        </div>
      )}

      {/* Transient Status Toast */}
      {hud.statusMessage && (
        <div
          role="status"
          className="fixed top-4 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded text-xs font-medium text-stone-100 border border-stone-700/80 shadow-lg"
          style={{ backgroundColor: 'rgba(24, 21, 18, 0.92)' }}
        >
          {hud.statusMessage}
        </div>
      )}

      {/* Top-Left Instrumentation Cluster */}
      <div
        className="fixed top-3 left-3 w-[348px] rounded-md border border-stone-700/80 p-3 text-stone-100 shadow-lg pointer-events-auto"
        style={{ backgroundColor: 'rgba(24, 21, 18, 0.88)' }}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="font-display text-lg font-bold tracking-wider text-amber-400 leading-none">
            DIRTWORKS
          </span>
          <div className="flex items-center gap-2 text-[11px] font-mono-tabular text-stone-300">
            {telemetry.inWater && <span className="text-sky-400 font-semibold">WATER</span>}
            <span>{Math.round(telemetry.speed * 3.6)} km/h</span>
          </div>
        </div>

        {/* Vehicle Switcher (1..4) */}
        <div className="grid grid-cols-4 gap-1 mb-2" role="group" aria-label="Select machine">
          {VEHICLES_META.map((v) => {
            const active = hud.selectedIndex === v.index;
            return (
              <button
                key={v.index}
                type="button"
                tabIndex={-1}
                onClick={(e) => {
                  e.currentTarget.blur();
                  onSelectVehicle(v.index);
                }}
                className={`px-1.5 py-1.5 rounded text-center transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-amber-500 text-stone-950 font-semibold'
                    : 'bg-stone-800/90 text-stone-200 hover:bg-stone-700'
                }`}
              >
                <div className="text-[11px] leading-tight truncate">
                  [{v.keyHint}] {v.label}
                </div>
              </button>
            );
          })}
        </div>

        {/* Off-Road Drivetrain & Tow Winch Controls */}
        <div className="grid grid-cols-4 gap-1 mb-2.5" role="group" aria-label="Drivetrain and winch">
          <button
            type="button"
            tabIndex={-1}
            data-testid="toggle-awd"
            disabled={telemetry.isTracked}
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleAwd();
            }}
            className={`px-1.5 py-1 rounded text-[10px] font-mono-tabular font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              telemetry.awd
                ? 'bg-emerald-500/90 text-stone-950'
                : 'bg-stone-800 text-stone-300 hover:bg-stone-700'
            } ${telemetry.isTracked ? 'opacity-70 cursor-default' : ''}`}
            title="Toggle AWD (F)"
          >
            AWD [F]
          </button>

          <button
            type="button"
            tabIndex={-1}
            data-testid="toggle-difflock"
            disabled={telemetry.isTracked}
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleDiffLock();
            }}
            className={`px-1.5 py-1 rounded text-[10px] font-mono-tabular font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              telemetry.diffLock
                ? 'bg-amber-500 text-stone-950'
                : 'bg-stone-800 text-stone-300 hover:bg-stone-700'
            } ${telemetry.isTracked ? 'opacity-70 cursor-default' : ''}`}
            title="Toggle Diff-Lock (G)"
          >
            DIFF [G]
          </button>

          <button
            type="button"
            tabIndex={-1}
            data-testid="toggle-lowgear"
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleLowGear();
            }}
            className={`px-1.5 py-1 rounded text-[10px] font-mono-tabular font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              telemetry.lowGear
                ? 'bg-sky-400 text-stone-950'
                : 'bg-stone-800 text-stone-300 hover:bg-stone-700'
            }`}
            title="Toggle Low Torque Gear (Shift)"
          >
            {telemetry.lowGear ? 'LOW [⇧]' : 'AUTO [⇧]'}
          </button>

          <button
            type="button"
            tabIndex={-1}
            data-testid="toggle-winch"
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleWinch();
            }}
            className={`px-1.5 py-1 rounded text-[10px] font-mono-tabular font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1 whitespace-nowrap ${
              telemetry.winchConnected
                ? 'bg-amber-400 text-stone-950'
                : 'bg-stone-800 text-stone-300 hover:bg-stone-700'
            }`}
            title="Attach / Release Winch (V), Hold B to Reel"
          >
            <Anchor className="w-3 h-3" />
            <span>[V]</span>
          </button>
        </div>

        {telemetry.winchConnected && (
          <div className="mb-2 px-2 py-1 rounded bg-stone-900/90 border border-amber-500/40 flex items-center justify-between text-[10px] font-mono-tabular text-amber-300">
            <span className="truncate">Hooked: {telemetry.winchAnchorLabel}</span>
            <span className="whitespace-nowrap ml-2">
              {telemetry.winchDistanceM.toFixed(1)}m · {telemetry.winchTensionKN.toFixed(1)}kN [B]
            </span>
          </div>
        )}

        {hud.canDeployBridge && !hud.bridgeDeployed && (
          <button
            type="button"
            tabIndex={-1}
            data-testid="deploy-bridge"
            onClick={(e) => {
              e.currentTarget.blur();
              onDeployBridge();
            }}
            className="w-full mb-2 py-1.5 px-2 rounded bg-amber-500 hover:bg-amber-400 text-stone-950 text-[11px] font-semibold transition-colors cursor-pointer"
          >
            Deploy Steel River Bridge [X]
          </button>
        )}

        {/* Dynamic Soil Resistance & Hydraulic Strain */}
        <div className="mb-2">
          <div className="flex items-center justify-between text-[11px] mb-1">
            <span className="text-stone-300">
              Soil Resistance
              {telemetry.toolAction !== 'idle' && (
                <span data-testid="tool-action" className="ml-1.5 text-amber-300 font-medium capitalize">
                  · {telemetry.toolAction}
                </span>
              )}
            </span>
            <span
              data-testid="resistance-readout"
              className={`font-mono-tabular font-semibold ${
                telemetry.isRockStrike
                  ? 'text-rose-400'
                  : loadPct > 75
                    ? 'text-amber-300'
                    : 'text-stone-100'
              }`}
            >
              {Math.round(telemetry.resistanceKN)} kN · {loadPct}%
              {telemetry.isRockStrike ? ' Bedrock' : ''}
            </span>
          </div>
          <div className="h-1.5 w-full bg-stone-800 rounded-sm overflow-hidden">
            <div
              className={`h-full transition-all duration-100 ${
                telemetry.isRockStrike
                  ? 'bg-rose-500'
                  : loadPct > 75
                    ? 'bg-amber-400'
                    : 'bg-emerald-400'
              }`}
              style={{ width: `${loadPct}%` }}
            />
          </div>
        </div>

        {/* Payload Weight & Cube Count / Blade Flow / Drum Compaction */}
        {telemetry.tool === 'blade' ? (
          <div className="mb-2">
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="text-stone-300">Blade Push Flow</span>
              <span data-testid="payload-readout" className="font-mono-tabular text-stone-100">
                {telemetry.displacedRate.toFixed(2)} m³/s · Live Cubes
              </span>
            </div>
            <div className="h-1.5 w-full bg-stone-800 rounded-sm overflow-hidden">
              <div
                className="h-full bg-amber-500 transition-all duration-100"
                style={{ width: `${Math.min(100, Math.round(telemetry.displacedRate * 38))}%` }}
              />
            </div>
          </div>
        ) : telemetry.tool === 'roller' ? (
          <div className="mb-2">
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="text-stone-300">Vibratory Drum Density</span>
              <span data-testid="payload-readout" className="font-mono-tabular text-stone-100">
                {Math.round(telemetry.groundCompaction * 100)}% Surface
              </span>
            </div>
            <div className="h-1.5 w-full bg-stone-800 rounded-sm overflow-hidden">
              <div
                className="h-full bg-emerald-400 transition-all duration-100"
                style={{ width: `${Math.round(telemetry.groundCompaction * 100)}%` }}
              />
            </div>
          </div>
        ) : (
          <div className="mb-2">
            <div className="flex items-center justify-between gap-2 text-[11px] mb-1">
              <span className="text-stone-300 whitespace-nowrap">
                Payload ({payloadProps.label})
              </span>
              <span data-testid="payload-readout" className="font-mono-tabular text-stone-100 whitespace-nowrap">
                {telemetry.carriedCubes} cubes · {telemetry.payloadVolume.toFixed(2)} m³ · {telemetry.payloadMassKg} kg
              </span>
            </div>
            <div className="h-1.5 w-full bg-stone-800 rounded-sm overflow-hidden">
              <div className="h-full bg-amber-500 transition-all duration-100" style={{ width: `${payloadPct}%` }} />
            </div>
          </div>
        )}

        {/* Strata, Moisture, Compaction, Mass Balance */}
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] pt-2 border-t border-stone-700/70">
          <div className="flex justify-between">
            <span className="text-stone-400">Ground</span>
            <span data-testid="ground-material" className="font-medium text-stone-100">
              {groundProps.label}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-stone-400">Grip / Slip</span>
            <span className="font-mono-tabular text-stone-100">
              {telemetry.grip.toFixed(2)} · {Math.round(telemetry.slipRatio * 100)}%
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-stone-400">Moisture</span>
            <span data-testid="moisture-readout" className="font-mono-tabular text-stone-100">
              {Math.round(telemetry.groundMoisture * 100)}%
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-stone-400">Compaction</span>
            <span data-testid="compaction-readout" className="font-mono-tabular text-stone-100">
              {Math.round(telemetry.groundCompaction * 100)}%
            </span>
          </div>
          <div className="col-span-2 flex justify-between pt-0.5">
            <span className="text-stone-400">Mass Conserved</span>
            <span data-testid="mass-balance" className="font-mono-tabular text-stone-200">
              {hud.massTotal.toFixed(1)} / {hud.massInitial.toFixed(1)} m³
            </span>
          </div>
        </div>
      </div>

      {/* Top-Right Compact Utility Controls + Collapsible Site Contracts */}
      <div className="fixed top-3 right-3 flex flex-col items-end gap-2 pointer-events-none">
        <div
          className="flex items-center gap-1.5 p-1.5 rounded-md border border-stone-700/80 shadow-lg pointer-events-auto"
          style={{ backgroundColor: 'rgba(24, 21, 18, 0.88)' }}
        >
          <button
            type="button"
            tabIndex={-1}
            data-testid="toggle-contracts"
            onClick={(e) => {
              e.currentTarget.blur();
              setContractsOpen((p) => !p);
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              contractsOpen
                ? 'bg-amber-500 text-stone-950 font-semibold'
                : 'bg-stone-800 text-stone-200 hover:bg-stone-700'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            <span>
              Contracts ({completedCount}/{hud.contracts.length})
            </span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label="Toggle rain [H]"
            title="Toggle Rain (H)"
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleRain();
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
              hud.rainEnabled
                ? 'bg-sky-500 text-stone-950'
                : 'bg-stone-800 text-stone-200 hover:bg-stone-700'
            }`}
          >
            <CloudRain className="w-3.5 h-3.5" />
            <span>{hud.rainEnabled ? 'Rain On' : 'Rain'}</span>
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label={hud.muted ? 'Unmute audio [M]' : 'Mute audio [M]'}
            title="Mute / Unmute (M)"
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleMute();
            }}
            className="p-2 rounded bg-stone-800 text-stone-200 hover:bg-stone-700 transition-colors cursor-pointer"
          >
            {hud.muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            tabIndex={-1}
            data-testid="save-button"
            aria-label="Save quarry [P]"
            title="Save Quarry (P)"
            onClick={(e) => {
              e.currentTarget.blur();
              onSave();
            }}
            className="p-2 rounded bg-stone-800 text-stone-200 hover:bg-stone-700 transition-colors cursor-pointer"
          >
            <Save className="w-4 h-4" />
          </button>

          <button
            type="button"
            tabIndex={-1}
            data-testid="load-button"
            aria-label="Load quarry [L]"
            title="Load Quarry (L)"
            onClick={(e) => {
              e.currentTarget.blur();
              onLoad();
            }}
            className="p-2 rounded bg-stone-800 text-stone-200 hover:bg-stone-700 transition-colors cursor-pointer"
          >
            <FolderOpen className="w-4 h-4" />
          </button>

          <button
            type="button"
            tabIndex={-1}
            data-testid="reset-button"
            aria-label="Reset quarry [K]"
            title="Reset Quarry (K)"
            onClick={(e) => {
              e.currentTarget.blur();
              onReset();
            }}
            className="p-2 rounded bg-stone-800 text-stone-200 hover:bg-stone-700 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label="Pause simulation [Esc]"
            title="Pause (Esc)"
            onClick={(e) => {
              e.currentTarget.blur();
              onPauseToggle();
            }}
            className="p-2 rounded bg-stone-800 text-stone-200 hover:bg-stone-700 transition-colors cursor-pointer"
          >
            <Pause className="w-4 h-4" />
          </button>
        </div>

        {contractsOpen && (
          <div
            data-testid="contracts-panel"
            className="w-[310px] rounded-md border border-stone-700/80 p-3 text-stone-100 shadow-lg pointer-events-auto"
            style={{ backgroundColor: 'rgba(24, 21, 18, 0.9)' }}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="font-display text-sm font-bold tracking-wider text-amber-400 uppercase">
                Site Engineering Orders
              </span>
              {hud.lastSavedAt && (
                <span data-testid="saved-indicator" className="text-[10px] font-mono-tabular text-emerald-400">
                  Saved
                </span>
              )}
            </div>
            <div className="flex flex-col gap-2">
              {hud.contracts.map((c) => (
                <div
                  key={c.id}
                  data-testid={`contract-${c.id}`}
                  className="p-2 rounded bg-stone-900/85 border border-stone-800"
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold mb-0.5">
                    <span className={c.completed ? 'text-emerald-400' : 'text-stone-100'}>
                      {c.title}
                    </span>
                    {c.completed ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <span className="font-mono-tabular text-[10px] text-amber-300">
                        {Math.round(c.progress * 100)}%
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-stone-400 mb-1.5">{c.subtitle}</div>
                  <div className="h-1 w-full bg-stone-800 rounded-sm overflow-hidden mb-1">
                    <div
                      className={`h-full transition-all duration-150 ${
                        c.completed ? 'bg-emerald-400' : 'bg-amber-500'
                      }`}
                      style={{ width: `${Math.round(c.progress * 100)}%` }}
                    />
                  </div>
                  <div className="text-[10px] font-mono-tabular text-stone-300">{c.detail}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Bottom Control Dock */}
      <div className="fixed bottom-3 left-1/2 -translate-x-1/2 flex flex-col items-center pointer-events-none max-w-[94vw]">
        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.currentTarget.blur();
            setDockCollapsed((prev) => !prev);
          }}
          className="pointer-events-auto flex items-center gap-1.5 px-3 py-1 mb-1 rounded-t text-[11px] font-medium text-stone-200 border border-stone-700/80 cursor-pointer"
          style={{ backgroundColor: 'rgba(24, 21, 18, 0.9)' }}
        >
          {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          <span>{dockCollapsed ? 'Show Controls' : 'Hide Controls'}</span>
        </button>

        {!dockCollapsed && (
          <div
            className="pointer-events-auto rounded-md border border-stone-700/80 px-3.5 py-2.5 shadow-lg flex flex-wrap items-center justify-center gap-4 text-xs text-stone-200"
            style={{ backgroundColor: 'rgba(24, 21, 18, 0.9)' }}
          >
            {/* Hydraulic Lift / Tilt Bars */}
            <div className="flex items-center gap-3">
              <div className="w-20">
                <div className="flex justify-between text-[10px] text-stone-400 mb-0.5">
                  <span>Lift E/Q</span>
                  <span className="font-mono-tabular">{Math.round(telemetry.toolLift * 100)}%</span>
                </div>
                <div className="h-1.5 bg-stone-800 rounded-sm overflow-hidden">
                  <div className="h-full bg-amber-400" style={{ width: `${telemetry.toolLift * 100}%` }} />
                </div>
              </div>
              <div className="w-20">
                <div className="flex justify-between text-[10px] text-stone-400 mb-0.5">
                  <span>Tilt C/Z</span>
                  <span className="font-mono-tabular">{Math.round(telemetry.toolTilt * 100)}%</span>
                </div>
                <div className="h-1.5 bg-stone-800 rounded-sm overflow-hidden">
                  <div className="h-full bg-sky-400" style={{ width: `${telemetry.toolTilt * 100}%` }} />
                </div>
              </div>
            </div>

            {/* Mouse Tool Mode */}
            <div className="flex items-center gap-1 border-l border-stone-700/70 pl-3">
              {(
                [
                  { id: 'none', label: 'Orbit Drag' },
                  { id: 'dig', label: 'Dig Brush' },
                  { id: 'pour', label: 'Pour Brush' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onSetMouseEditMode(m.id);
                  }}
                  className={`px-2 py-1 rounded text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
                    hud.mouseEditMode === m.id
                      ? 'bg-amber-500 text-stone-950 font-semibold'
                      : 'bg-stone-800 text-stone-300 hover:bg-stone-700'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {/* Pour Brush Material Swatches (when Pour mode is selected) */}
            {hud.mouseEditMode === 'pour' && (
              <div className="flex items-center gap-1 border-l border-stone-700/70 pl-3">
                {MATERIAL_LIST.filter((m) => m.id !== 5).map((mat) => (
                  <button
                    key={mat.id}
                    type="button"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onSetBrushMaterial(mat.id);
                    }}
                    className={`px-2 py-1 rounded text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                      hud.brushMaterial === mat.id
                        ? 'bg-stone-100 text-stone-950 font-semibold'
                        : 'bg-stone-800 text-stone-300 hover:bg-stone-700'
                    }`}
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-xs inline-block"
                      style={{ backgroundColor: mat.hex }}
                    />
                    <span>{mat.label}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="text-[11px] text-stone-400 font-mono-tabular border-l border-stone-700/70 pl-3 whitespace-nowrap">
              WASD Drive · E/Q Lift · Z/C Curl · R Drop · V/B Winch · X Bridge
            </div>
          </div>
        )}
      </div>

      {/* Pause Modal */}
      {gameState === 'paused' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Simulation Paused"
          className="fixed inset-0 z-30 flex items-center justify-center p-4 pointer-events-auto"
          style={{ backgroundColor: 'rgba(14, 12, 10, 0.72)' }}
        >
          <div
            className="w-full max-w-sm rounded-lg border border-stone-700 p-6 shadow-2xl text-stone-100"
            style={{ backgroundColor: '#1b1815' }}
          >
            <h2 className="font-display text-2xl font-bold tracking-wide text-amber-400 mb-1">
              SIMULATION PAUSED
            </h2>
            <p className="text-xs text-stone-400 mb-5">
              Terrain voxels, destructibles, river water, and vehicles are saved automatically.
            </p>

            <div className="grid grid-cols-2 gap-2 mb-5 p-3 rounded bg-stone-900/90 text-xs">
              <div>
                <div className="text-stone-400">Active Machine</div>
                <div className="font-semibold text-stone-100">{telemetry.name}</div>
              </div>
              <div>
                <div className="text-stone-400">Mass Conserved</div>
                <div className="font-mono-tabular text-stone-100">
                  {hud.massTotal.toFixed(1)} m³
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={onPauseToggle}
                className="w-full py-2.5 bg-amber-500 hover:bg-amber-400 text-stone-950 font-semibold text-sm rounded transition-colors cursor-pointer"
              >
                Resume
              </button>
              <button
                type="button"
                onClick={() => {
                  onReset();
                  onPauseToggle();
                }}
                className="w-full py-2 bg-stone-800 hover:bg-stone-700 text-stone-200 text-sm rounded transition-colors cursor-pointer"
              >
                Restart Quarry
              </button>
              <button
                type="button"
                onClick={onReturnToTitle}
                className="w-full py-2 bg-stone-900 hover:bg-stone-800 text-stone-300 text-sm rounded transition-colors cursor-pointer"
              >
                Title Screen
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
