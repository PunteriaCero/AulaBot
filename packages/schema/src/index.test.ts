import { describe, expect, it } from 'vitest';
import { checkPin, getBoardProfile, isAnalogInputPin, validateConfig, type Config } from './index';

const base: Config = {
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
    expect(checkPin(39, 'output')).toBe('input_only');
    expect(checkPin(34, 'input')).toBeNull();
    expect(checkPin(12, 'output')).toBe('strapping');
    expect(checkPin(25, 'output')).toBeNull();
    expect(checkPin(99, 'input')).toBe('out_of_range');
  });

  it('aplica disponibilidad y restricciones del perfil de placa seleccionado', () => {
    expect(checkPin(26, 'input', 'esp32-s2-devkitm-1-n4r2')).toBe('forbidden');
    expect(checkPin(35, 'output', 'esp32-s3-devkitc-1-v1-1-n16r8')).toBe('forbidden');
    expect(checkPin(46, 'output', 'esp32-s3-devkitc-1-v1-1-n16r8')).toBe('input_only');
    expect(checkPin(14, 'input', 'esp32-c3-devkitm-1-v1-mini-1')).toBe('not_available');
    expect(checkPin(6, 'output', 'esp32-c3-devkitm-1-v1-mini-1')).toBeNull();
  });
});

describe('board profiles', () => {
  it('preserves physical header order and non-GPIO positions', () => {
    const classic = getBoardProfile('esp32-devkitc-v4');
    expect(classic.headers[0].pins.slice(0, 4).map((headerPin) => headerPin.label)).toEqual([
      '3V3',
      'EN',
      'VP',
      'VN',
    ]);

    const c6 = getBoardProfile('esp32-c6-devkitc-1-v1-2');
    expect(c6.headers[0].pins.at(-1)).toEqual({ label: 'NC' });
    expect(c6.headers[1].pins.at(-1)).toEqual({ label: 'NC' });
  });

  it('limita entradas analógicas a ADC1 expuesto por cada perfil', () => {
    expect(isAnalogInputPin(32, 'esp32-devkitc-v4')).toBe(true);
    expect(isAnalogInputPin(26, 'esp32-devkitc-v4')).toBe(false);
    expect(isAnalogInputPin(10, 'esp32-s2-devkitm-1-n4r2')).toBe(true);
    expect(isAnalogInputPin(19, 'esp32-s3-devkitc-1-v1-1-n16r8')).toBe(false);
    expect(isAnalogInputPin(4, 'esp32-c3-devkitm-1-v1-mini-1')).toBe(true);
    expect(isAnalogInputPin(7, 'esp32-c3-devkitm-1-v1-mini-1')).toBe(false);
    expect(isAnalogInputPin(6, 'esp32-c6-devkitc-1-v1-2')).toBe(true);
  });
});

describe('validateConfig', () => {
  it('acepta una configuración válida', () => {
    expect(validateConfig(base).ok).toBe(true);
  });

  it('valida SSID y credenciales Wi-Fi sin impedir redes abiertas', () => {
    const openNetwork = structuredClone(base);
    openNetwork.device.wifi = { enabled: true, ssid: 'Aula abierta', password: '' };
    expect(validateConfig(openNetwork).ok).toBe(true);

    const invalid = structuredClone(base);
    invalid.device.wifi = { enabled: true, ssid: '', password: 'short' };
    expect(validateConfig(invalid).ok).toBe(false);

    const invalidLength = structuredClone(base);
    invalidLength.device.wifi = { enabled: true, ssid: 's'.repeat(33), password: 'password8' };
    expect(validateConfig(invalidLength).ok).toBe(false);

    const invalidUtf8Length = structuredClone(base);
    invalidUtf8Length.device.wifi = { enabled: true, ssid: 'é'.repeat(17), password: 'é'.repeat(33) };
    expect(validateConfig(invalidUtf8Length).ok).toBe(false);

    const validUtf8Password = structuredClone(base);
    validUtf8Password.device.wifi = { enabled: true, ssid: 'é'.repeat(16), password: 'é'.repeat(4) };
    expect(validateConfig(validUtf8Password).ok).toBe(true);
  });

  it('rechaza pines prohibidos y pines repetidos', () => {
    const bad = structuredClone(base);
    bad.peripherals[0].pins.signal = 8;
    bad.peripherals[1].pins.signal = 8;
    const res = validateConfig(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.length).toBeGreaterThanOrEqual(2);
  });

  it('valida una configuracion usando la familia de placa correspondiente', () => {
    const c3Config = structuredClone(base);
    c3Config.peripherals[0].pins.signal = 7;
    c3Config.peripherals[1].pins.signal = 6;

    expect(validateConfig(c3Config, 'esp32-c3-devkitm-1-v1-mini-1').ok).toBe(true);
    expect(validateConfig(c3Config).ok).toBe(false);
  });

  it('rechaza referencias a periféricos inexistentes', () => {
    const bad = structuredClone(base);
    bad.automations[0].actions = [{ type: 'set_led', targetId: 'fantasma', state: true }];
    const res = validateConfig(bad);
    expect(res.ok).toBe(false);
  });

  it('acepta triggers booleanos de botón y la acción toggle_led', () => {
    const config = structuredClone(base);
    config.automations[0].trigger = { kind: 'reading_changed', sourceId: 'boton', op: 'eq', value: true };
    config.automations[0].actions = [{ type: 'toggle_led', targetId: 'led_rojo' }];

    expect(validateConfig(config).ok).toBe(true);
  });

  it('acepta reglas con mediciones DHT y acciones compatibles por componente', () => {
    const config: Config = {
      ...structuredClone(base),
      peripherals: [
        ...structuredClone(base.peripherals),
        { id: 'clima', name: 'DHT11', type: 'dht11', role: 'sensor', pins: { signal: 32 }, config: {} },
        { id: 'servo', name: 'Servo', type: 'servo', role: 'actuator', pins: { signal: 18 }, config: {} },
        { id: 'activo', name: 'Zumbador activo', type: 'buzzer', role: 'actuator', pins: { signal: 19 }, config: {} },
        { id: 'pasivo', name: 'Zumbador pasivo', type: 'passive_buzzer', role: 'actuator', pins: { signal: 21 }, config: {} },
      ],
      automations: [{
        ...structuredClone(base.automations[0]),
        trigger: { kind: 'reading_changed', sourceId: 'clima', sourceField: 'temperatureC', op: 'gt', value: 28 },
        conditions: [
          { kind: 'reading_compare', sourceId: 'clima', sourceField: 'humidityPct', op: 'gt', value: 70 },
        ],
        actions: [
          { type: 'set_servo', targetId: 'servo', angle: 90 },
          { type: 'delay', durationMs: 500 },
          { type: 'set_buzzer', targetId: 'activo', state: true, durationMs: 200 },
          { type: 'play_melody', targetId: 'pasivo', rtttl: 'tone:d=4,o=5,b=120:c' },
        ],
      }],
    };

    expect(validateConfig(config).ok).toBe(true);
  });

  it('rechaza condiciones que leen actuadores, mediciones no disponibles y acciones incompatibles', () => {
    const invalid = {
      ...structuredClone(base),
      automations: [{
        ...structuredClone(base.automations[0]),
        trigger: {
          kind: 'reading_changed',
          sourceId: 'boton',
          op: 'eq',
          value: true,
          sourceField: 'temperatureC',
        },
        conditions: [
          {
            kind: 'reading_compare',
            sourceId: 'led_rojo',
            op: 'gt',
            value: 1,
          },
          {
            kind: 'reading_compare',
            sourceId: 'boton',
            op: 'gt',
            value: 1,
          },
        ],
        actions: [{ type: 'set_servo', targetId: 'led_rojo', angle: 90 }],
      }],
    };

    const result = validateConfig(invalid);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((issue) => issue.path)).toEqual(expect.arrayContaining([
        'automations.0.trigger.sourceField',
        'automations.0.conditions.0.sourceId',
        'automations.0.conditions.1',
        'automations.0.actions.0.targetId',
      ]));
    }
  });

  it('limita el proyecto a 30 automatizaciones', () => {
    const config = structuredClone(base);
    config.automations = Array.from({ length: 30 }, (_, index) => ({
      ...structuredClone(base.automations[0]),
      id: `auto_${index}`,
    }));
    expect(validateConfig(config).ok).toBe(true);

    config.automations.push({
      ...structuredClone(base.automations[0]),
      id: 'auto_30',
    });
    expect(validateConfig(config).ok).toBe(false);
  });

  it('rechaza comparaciones numéricas de valores booleanos', () => {
    const config = structuredClone(base);
    const invalid = {
      ...config,
      automations: [{
        ...config.automations[0],
        trigger: { kind: 'reading_changed', sourceId: 'boton', op: 'gt', value: true },
      }],
    };

    expect(validateConfig(invalid).ok).toBe(false);
  });

  it('rechaza toggle_led cuando el destino no es un actuador LED', () => {
    const config = structuredClone(base);
    config.automations[0].actions = [{ type: 'toggle_led', targetId: 'boton' }];

    const result = validateConfig(config);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.some((issue) => issue.path === 'automations.0.actions.0.targetId')).toBe(true);
  });

  it('admite combinaciones de componentes sin botón ni LED y varios análogos', () => {
    const config: Config = {
      ...structuredClone(base),
      peripherals: [
        { id: 'servo_1', name: 'Servo', type: 'servo', role: 'actuator', pins: { signal: 18 }, config: {} },
        { id: 'pot_1', name: 'Potenciómetro', type: 'potentiometer', role: 'sensor', pins: { signal: 32 }, config: {} },
        { id: 'foto_1', name: 'Fotoresistencia', type: 'photoresistor', role: 'sensor', pins: { signal: 33 }, config: {} },
        { id: 'eco_1', name: 'Distancia', type: 'ultrasonic', role: 'sensor', pins: { trig: 19, echo: 21 }, config: {} },
      ],
      automations: [],
    };

    expect(validateConfig(config).ok).toBe(true);
  });

  it('requiere un pin capaz de salida para el bus bidireccional del DHT11', () => {
    const config: Config = {
      ...structuredClone(base),
      peripherals: [
        { id: 'sensor_clima', name: 'DHT11', type: 'dht11', role: 'sensor', pins: { signal: 34 }, config: {} },
      ],
      automations: [],
    };

    expect(validateConfig(config, 'esp32-devkitc-v4').ok).toBe(false);
    config.peripherals[0].pins.signal = 32;
    expect(validateConfig(config, 'esp32-devkitc-v4').ok).toBe(true);
  });

  it('rechaza entradas analógicas fuera de ADC1 y exceso de canales PWM', () => {
    const analog = {
      ...structuredClone(base),
      peripherals: [{
        id: 'pot_1',
        name: 'Potenciómetro',
        type: 'potentiometer',
        role: 'sensor',
        pins: { signal: 25 },
        config: {},
      }],
      automations: [],
    };
    const analogResult = validateConfig(analog);
    expect(analogResult.ok).toBe(false);
    if (!analogResult.ok) expect(analogResult.issues.some((issue) => issue.message.includes('ADC1'))).toBe(true);

    const pwm = {
      ...structuredClone(base),
      peripherals: Array.from({ length: 7 }, (_, index) => ({
        id: `servo_${index}`,
        name: `Servo ${index}`,
        type: 'servo',
        role: 'actuator',
        pins: { signal: [0, 1, 3, 4, 5, 6, 7][index] },
        config: {},
      })),
      automations: [],
    };
    const pwmResult = validateConfig(pwm, 'esp32-c3-devkitm-1-v1-mini-1');
    expect(pwmResult.ok).toBe(false);
    if (!pwmResult.ok) expect(pwmResult.issues.some((issue) => issue.message.includes('canales'))).toBe(true);
  });
});
