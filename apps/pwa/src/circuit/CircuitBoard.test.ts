import { describe, expect, it } from 'vitest';
import type { BoardProfileId } from '@aulabot/schema';
import type { ProjectRecord } from '../projects/ProjectStore';
import { renderCircuitEditor } from './CircuitBoard';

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
