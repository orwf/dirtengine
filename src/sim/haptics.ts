export interface HapticPulse {
  intensity: number; // 0..1
  isRockStrike: boolean;
  isDumping: boolean;
}

export class HapticManager {
  private lastVibrateMs = 0;
  private enabled = true;

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public trigger(pulse: HapticPulse): void {
    if (!this.enabled) return;
    if (pulse.intensity < 0.04 && !pulse.isRockStrike && !pulse.isDumping) return;

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const minInterval = pulse.isRockStrike ? 90 : 75;
    if (now - this.lastVibrateMs < minInterval) return;
    this.lastVibrateMs = now;

    // 1. Mobile / Web Vibration API
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        if (pulse.isRockStrike) {
          navigator.vibrate([26, 14, 34]);
        } else if (pulse.isDumping) {
          navigator.vibrate(18);
        } else {
          const duration = Math.round(10 + Math.min(1, pulse.intensity) * 28);
          navigator.vibrate(duration);
        }
      } catch {
        // Ignore browser vibration permission restrictions
      }
    }

    // 2. Gamepad dual-rumble actuator (if a controller is connected)
    if (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function') {
      try {
        const pads = navigator.getGamepads();
        for (let i = 0; i < pads.length; i += 1) {
          const pad = pads[i];
          const actuator = (
            pad as (Gamepad & {
              vibrationActuator?: {
                playEffect?: (
                  type: string,
                  params: {
                    duration: number;
                    strongMagnitude: number;
                    weakMagnitude: number;
                  },
                ) => Promise<void>;
              };
            }) | null
          )?.vibrationActuator;
          if (actuator && typeof actuator.playEffect === 'function') {
            const strong = pulse.isRockStrike
              ? 0.95
              : Math.min(0.85, pulse.intensity * 0.8);
            const weak = pulse.isRockStrike
              ? 0.7
              : Math.min(0.95, pulse.intensity * 0.65);
            void actuator.playEffect('dual-rumble', {
              duration: pulse.isRockStrike ? 110 : 70,
              strongMagnitude: strong,
              weakMagnitude: weak,
            });
          }
        }
      } catch {
        // Ignore unsupported gamepad haptics
      }
    }
  }
}
