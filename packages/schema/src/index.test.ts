import { describe, expect, it } from 'vitest';
import { checkPin, validateConfig } from './index';

const base = {
  schemaVersion: '1.0',
  device: { name: 'semaforo-aula', wifi: { enabled: false, ssid: '', password: '' } },
  peripherals: [
    { id: 'led_rojo', name: 'Luz Roja', type: 'led', role: 'actuator', pins: { signal: 25 }, config: {} },
    { id: 'boton', name: 'Botón', type: 'button', role: 'sensor', pins: { signal: 27 }, config: { pull: 'up' } },
  ],
  automations: [
    {
      id: 'auto_1',
      name: 'Prender luz',
      enabled: true,
      authoringMode: 'form',
      trigger: { kind: 'reading_changed', sourceId: 'boton', op: 'eq', value: 1 },
      conditions: [],
      actions: [{ type: 'set_led', targetId: 'led_rojo', state: true }],
      cooldownMs: 100,
    },
  ],
};

describe('checkPin', () => {
  it('bloquea pines de flash, solo-entrada como salida y strapping', () => {
    expect(checkPin(7, 'output')).toBe('forbidden');
    expect(checkPin(34, 'output')).toBe('input_only');
    expect(checkPin(34, 'input')).toBeNull();
    expect(checkPin(12, 'output')).toBe('strapping');
    expect(checkPin(25, 'output')).toBeNull();
    expect(checkPin(99, 'input')).toBe('out_of_range');
  });
});

describe('validateConfig', () => {
  it('acepta una configuración válida', () => {
    expect(validateConfig(base).ok).toBe(true);
  });

  it('rechaza pines prohibidos y pines repetidos', () => {
    const bad = structuredClone(base);
    bad.peripherals[0].pins.signal = 8;
    bad.peripherals[1].pins.signal = 8;
    const res = validateConfig(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.length).toBeGreaterThanOrEqual(2);
  });

  it('rechaza referencias a periféricos inexistentes', () => {
    const bad = structuredClone(base);
    bad.automations[0].actions = [{ type: 'set_led', targetId: 'fantasma', state: true }];
    const res = validateConfig(bad);
    expect(res.ok).toBe(false);
  });
});
