import type { Config } from '@aulabot/schema';

export interface SimulatorState {
  buttonPressed: boolean;
  ledOn: boolean;
}

export class ButtonLedSimulator {
  private state: SimulatorState = { buttonPressed: false, ledOn: false };
  private candidatePressed = false;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly config: Config,
    private readonly onChange: (state: SimulatorState) => void,
  ) {}

  getState(): SimulatorState {
    return { ...this.state };
  }

  setButtonPressed(pressed: boolean): void {
    this.candidatePressed = pressed;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      if (this.state.buttonPressed === this.candidatePressed) return;
      this.state.buttonPressed = this.candidatePressed;
      const rule = this.config.automations.find((automation) =>
        automation.enabled &&
        automation.trigger.kind === 'reading_changed' &&
        automation.trigger.sourceId === this.config.peripherals.find((p) => p.type === 'button')?.id &&
        automation.trigger.op === 'eq' &&
        automation.trigger.value === true &&
        automation.actions.some(
          (action) =>
            action.type === 'toggle_led' &&
            action.targetId === this.config.peripherals.find((p) => p.type === 'led')?.id,
        ),
      );
      if (pressed && rule) this.state.ledOn = !this.state.ledOn;
      this.onChange(this.getState());
    }, 50);
  }

  setLedOn(ledOn: boolean): void {
    this.state.ledOn = ledOn;
    this.onChange(this.getState());
  }

  dispose(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = undefined;
  }
}
