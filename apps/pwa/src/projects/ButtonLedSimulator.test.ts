import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEmptyConfig } from './ProjectStore';
import { ButtonLedSimulator } from './ButtonLedSimulator';

afterEach(() => vi.useRealTimers());

describe('ButtonLedSimulator', () => {
  it('debounces button input and toggles only on a stable press', () => {
    vi.useFakeTimers();
    const config = createEmptyConfig('Prueba');
    config.peripherals = [
      { id: 'boton', name: 'Botón', type: 'button', role: 'sensor', pins: { signal: 26 }, config: { activeLow: true, internalPullup: true, debounceMs: 50 } },
      { id: 'luz', name: 'LED', type: 'led', role: 'actuator', pins: { signal: 25 }, config: { activeLow: false, pwm: false } },
    ];
    config.automations = [
      {
        id: 'alternar_led',
        name: 'Botón alterna el LED',
        enabled: true,
        authoringMode: 'form',
        trigger: { kind: 'reading_changed', sourceId: 'boton', op: 'eq', value: true },
        conditions: [],
        actions: [{ type: 'toggle_led', targetId: 'luz' }],
        cooldownMs: 0,
      },
    ];
    const simulator = new ButtonLedSimulator(config, () => {});

    simulator.setButtonPressed(true);
    vi.advanceTimersByTime(49);
    expect(simulator.getState()).toEqual({ buttonPressed: false, ledOn: false });
    vi.advanceTimersByTime(1);
    expect(simulator.getState()).toEqual({ buttonPressed: true, ledOn: true });

    simulator.setButtonPressed(false);
    vi.advanceTimersByTime(50);
    simulator.setButtonPressed(true);
    vi.advanceTimersByTime(50);
    expect(simulator.getState()).toEqual({ buttonPressed: true, ledOn: false });
    simulator.dispose();
  });
});
