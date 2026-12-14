import { describe, expect, it } from 'vitest';
import type { BoardProfileId } from '@aulabot/schema';
import type { ProjectRecord } from '../projects/ProjectStore';
import {
  estimateExternalLoad,
  EXTERNAL_SUPPLY_LIMIT_MA,
  isExternalLoadAtOrAboveLimit,
  renderCircuitEditor,
} from './CircuitBoard';

function project(boardProfileId: BoardProfileId): ProjectRecord {
  const now = new Date(0).toISOString();
  return {
    format: 'aulabot-project',
    formatVersion: 1,
    projectId: 'project',
    projectName: 'Proyecto',
    createdAt: now,
    updatedAt: now,
    boardProfileId,
    config: {
      schemaVersion: '1.0',
      device: { name: 'Proyecto', wifi: { enabled: false, ssid: '', password: '' } },
      peripherals: [],
      automations: [],
    },
  };
}

const state = { available: false, buttonPressed: false, ledOn: false };

function renderedGpios(boardProfileId: BoardProfileId): { markup: string; gpios: number[] } {
  const markup = renderCircuitEditor(project(boardProfileId), state, undefined);
  const gpios = Array.from(markup.matchAll(/data-gpio="(\d+)"/g), (match) => Number(match[1]));
  return { markup, gpios };
}

describe('renderCircuitEditor board profiles', () => {
  it('renders the ESP32-DevKitC physical header order', () => {
    const { markup, gpios } = renderedGpios('esp32-devkitc-v4');

    expect(markup).toContain('data-board-profile="esp32-devkitc-v4"');
    expect(gpios.slice(0, 15)).toEqual([36, 39, 34, 35, 32, 33, 25, 26, 27, 14, 12, 13, 9, 10, 11]);
    expect(gpios.slice(15)).toEqual([23, 22, 1, 3, 21, 19, 18, 5, 17, 16, 4, 0, 2, 15, 8, 7, 6]);
  });

  it('renders a different header and labels NC positions for ESP32-C6', () => {
    const { markup, gpios } = renderedGpios('esp32-c6-devkitc-1-v1-2');

    expect(markup).toContain('data-board-profile="esp32-c6-devkitc-1-v1-2"');
    expect(markup.match(/class="gpio-pin board-header-pin/g)).toHaveLength(9);
    expect(gpios.slice(0, 13)).toEqual([4, 5, 6, 7, 0, 1, 8, 10, 11, 2, 3, 16, 17]);
  });
});

describe('shared external supply budget', () => {
  const peripherals = (servoCount: number, ultrasonicCount: number) => [
    ...Array.from({ length: servoCount }, (_, index) => ({
      id: `servo_${index}`,
      name: `Servo ${index}`,
      type: 'servo' as const,
      role: 'actuator' as const,
      pins: { signal: index + 1 },
      config: {},
    })),
    ...Array.from({ length: ultrasonicCount }, (_, index) => ({
      id: `ultrasonic_${index}`,
      name: `HC-SR04 ${index}`,
      type: 'ultrasonic' as const,
      role: 'sensor' as const,
      pins: { trig: index + 20, echo: index + 30 },
      config: {},
    })),
  ];

  it('sums the per-component source budget below and above 2 A', () => {
    const underBudget = estimateExternalLoad(peripherals(2, 18));
    const overBudget = estimateExternalLoad(peripherals(3, 17));

    expect(underBudget.totalBudgetMa).toBe(1860);
    expect(underBudget.totalBudgetMa).toBeLessThan(EXTERNAL_SUPPLY_LIMIT_MA);
    expect(overBudget.totalBudgetMa).toBe(2590);
    expect(overBudget.totalBudgetMa).toBeGreaterThan(EXTERNAL_SUPPLY_LIMIT_MA);
  });

  it('treats a budget equal to the nominal limit as reaching the limit', () => {
    expect(isExternalLoadAtOrAboveLimit(EXTERNAL_SUPPLY_LIMIT_MA - 1)).toBe(false);
    expect(isExternalLoadAtOrAboveLimit(EXTERNAL_SUPPLY_LIMIT_MA)).toBe(true);
    expect(isExternalLoadAtOrAboveLimit(EXTERNAL_SUPPLY_LIMIT_MA + 1)).toBe(true);
  });

  it('shows the SG90 4.8 V regulator requirement and the below-budget estimate', () => {
    const record = project('esp32-devkitc-v4');
    record.config.peripherals = peripherals(1, 0);
    const markup = renderCircuitEditor(record, state, undefined);

    expect(markup).toContain('Regulador externo 5 V → 4,8 V');
    expect(markup).toContain('VCC · 4,8V REG.');
    expect(markup).toContain('1 SG90 × 750 mA + 0 HC-SR04 × 20 mA = 750 mA de 2000 mA');
    expect(markup).toContain('La estimación queda bajo el límite, pero no certifica el consumo real.');
    expect(markup).not.toContain('ADVERTENCIA: el presupuesto alcanza o supera la capacidad nominal');
  });

  it('renders the aggregate and an explicit warning when the source budget is exceeded', () => {
    const record = project('esp32-devkitc-v4');
    record.config.peripherals = peripherals(3, 17);
    const markup = renderCircuitEditor(record, state, undefined);

    expect(markup).toContain('3 SG90 × 750 mA + 17 HC-SR04 × 20 mA = 2590 mA de 2000 mA');
    expect(markup).toContain('ADVERTENCIA: el presupuesto alcanza o supera la capacidad nominal');
    expect(markup).toContain('no conectes esta combinación a una sola fuente de 5 V/2 A sin redimensionarla.');
    expect(markup).toContain('no se detecta ni se valida el equipo físico');
    expect(markup).toContain('no máximo publicado');
  });
});
