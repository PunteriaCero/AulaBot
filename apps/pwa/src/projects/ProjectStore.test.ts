import { describe, expect, it } from 'vitest';
import { DEFAULT_BOARD_PROFILE_ID } from '@aulabot/schema';
import { ProjectStore } from './ProjectStore';

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

describe('ProjectStore', () => {
  it('persists projects and resolves import name collisions without overwriting', () => {
    const store = new ProjectStore(new MemoryStorage());
    const original = store.create('Botón y LED');
    const imported = store.importProject(JSON.stringify(original));

    expect(store.list()).toHaveLength(2);
    expect(imported.projectName).toBe('Botón y LED (2)');
    expect(imported.projectId).not.toBe(original.projectId);
  });

  it('creates a project from a downloaded config without overwriting and resolves name collisions', () => {
    const store = new ProjectStore(new MemoryStorage());
    const original = store.create('AulaBot');
    const downloaded = store.createFromConfig(original.config);

    expect(store.list()).toHaveLength(2);
    expect(downloaded.projectName).toBe('AulaBot (2)');
    expect(downloaded.projectId).not.toBe(original.projectId);
    expect(downloaded.config).toEqual(original.config);
  });

  it('rejects malformed imports and leaves existing projects untouched', () => {
    const store = new ProjectStore(new MemoryStorage());
    store.create('Proyecto');

    expect(() => store.importProject('{')).toThrow();
    expect(store.list()).toHaveLength(1);
  });

  it('keeps Wi-Fi credentials out of imported and persisted projects', () => {
    const store = new ProjectStore(new MemoryStorage());
    const original = store.create('Proyecto');
    const imported = store.importProject(JSON.stringify({
      ...original,
      config: {
        ...original.config,
        device: {
          ...original.config.device,
          wifi: { enabled: true, ssid: 'Aula', password: 'secret123' },
        },
      },
    }));

    expect(imported.config.device.wifi).toEqual({ enabled: false, ssid: '', password: '' });
    expect(JSON.stringify(store.list())).not.toContain('secret123');
  });

  it('persists component positions and rejects positions outside the editor canvas', () => {
    const store = new ProjectStore(new MemoryStorage());
    const project = store.create('Tablero');
    store.save({
      ...project,
      editorLayout: { button: { x: 180, y: 240 }, led: { x: 760, y: 360 } },
    });

    expect(store.get(project.projectId)?.editorLayout).toEqual({
      button: { x: 180, y: 240 },
      led: { x: 760, y: 360 },
    });
    expect(() => store.save({
      ...project,
      editorLayout: { button: { x: 1200, y: 240 } },
    })).toThrow('proyecto_invalido');
  });

  it('persists the selected board and defaults old project files to the classic board', () => {
    const store = new ProjectStore(new MemoryStorage());
    const project = store.create('Placa S3');
    const saved = store.save({
      ...project,
      boardProfileId: 'esp32-s3-devkitc-1-v1-1-n16r8',
    });

    expect(store.get(project.projectId)?.boardProfileId).toBe('esp32-s3-devkitc-1-v1-1-n16r8');

    const legacy = store.importProject(JSON.stringify({ ...saved, boardProfileId: undefined }));
    expect(legacy.boardProfileId).toBe('esp32-devkitc-v4');
    expect(legacy.boardProfileId).toBe(DEFAULT_BOARD_PROFILE_ID);
  });
});
