export const FIXED_SIMULATION_STEP_SECONDS = 1 / 60;

const MAX_STEPS_PER_FRAME = 6;
const MAX_FRAME_CATCHUP_SECONDS = FIXED_SIMULATION_STEP_SECONDS * MAX_STEPS_PER_FRAME;

export class FixedSimulationClock {
  private accumulatedSeconds = 0;
  public droppedSeconds = 0;

  public advance(frameDeltaSeconds: number): number {
    if (!Number.isFinite(frameDeltaSeconds) || frameDeltaSeconds <= 0) return 0;

    const acceptedDelta = Math.min(frameDeltaSeconds, MAX_FRAME_CATCHUP_SECONDS);
    this.droppedSeconds += frameDeltaSeconds - acceptedDelta;
    this.accumulatedSeconds += acceptedDelta;

    const steps = Math.min(
      MAX_STEPS_PER_FRAME,
      Math.floor((this.accumulatedSeconds + FIXED_SIMULATION_STEP_SECONDS * 1e-9) / FIXED_SIMULATION_STEP_SECONDS),
    );
    this.accumulatedSeconds = Math.max(
      0,
      this.accumulatedSeconds - steps * FIXED_SIMULATION_STEP_SECONDS,
    );

    if (this.accumulatedSeconds >= FIXED_SIMULATION_STEP_SECONDS) {
      const droppedSteps = Math.floor(this.accumulatedSeconds / FIXED_SIMULATION_STEP_SECONDS);
      this.accumulatedSeconds -= droppedSteps * FIXED_SIMULATION_STEP_SECONDS;
      this.droppedSeconds += droppedSteps * FIXED_SIMULATION_STEP_SECONDS;
    }

    return steps;
  }

  public reset(): void {
    this.accumulatedSeconds = 0;
  }
}
