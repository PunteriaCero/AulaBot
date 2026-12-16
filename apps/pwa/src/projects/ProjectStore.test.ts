import { describe, expect, it } from 'vitest';
import { DEFAULT_BOARD_PROFILE_ID } from '@aulabot/schema';
import { ProjectStore } from './ProjectStore';

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

const OWNER = 'profile-1';
const OTHER_OWNER = 'profile-2';

describe('ProjectStore', () => {
  it('persists projects and resolves import name collisions without overwriting', () => {
    const store = new ProjectStore(new MemoryStorage());
    const original = store.create('Botón y LED', OWNER);
    const imported = store.importProject(JSON.stringify(original), OWNER);

    expect(store.list(OWNER)).toHaveLength(2);
    expect(imported.projectName).toBe('Botón y LED (2)');
    expect(imported.projectId).not.toBe(original.projectId);
  });

  it('creates a project from a downloaded config without overwriting and resolves name collisions', () => {
    const store = new ProjectStore(new MemoryStorage());
    const original = store.create('AulaBot', OWNER);
    const downloaded = store.createFromConfig(original.config, OWNER);

    expect(store.list(OWNER)).toHaveLength(2);
    expect(downloaded.projectName).toBe('AulaBot (2)');
    expect(downloaded.projectId).not.toBe(original.projectId);
    expect(downloaded.config).toEqual(original.config);
  });

  it('rejects malformed imports and leaves existing projects untouched', () => {
    const store = new ProjectStore(new MemoryStorage());
    store.create('Proyecto', OWNER);

    expect(() => store.importProject('{', OWNER)).toThrow();
    expect(store.list(OWNER)).toHaveLength(1);
  });

  it('keeps Wi-Fi credentials out of imported and persisted projects', () => {
    const store = new ProjectStore(new MemoryStorage());
    const original = store.create('Proyecto', OWNER);
    const imported = store.importProject(JSON.stringify({
      ...original,
      config: {
        ...original.config,
        device: {
          ...original.config.device,
          wifi: { enabled: true, ssid: 'Aula', password: 'secret123' },
        },
      },
    }), OWNER);

    expect(imported.config.device.wifi).toEqual({ enabled: false, ssid: '', password: '' });
    expect(JSON.stringify(store.list(OWNER))).not.toContain('secret123');
  });

  it('persists component positions and rejects positions outside the editor canvas', () => {
    const store = new ProjectStore(new MemoryStorage());
    const project = store.create('Tablero', OWNER);
    store.save({
      ...project,
      editorLayout: { button: { x: 180, y: 240 }, led: { x: 760, y: 360 } },
    });

    expect(store.get(project.projectId, OWNER)?.editorLayout).toEqual({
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
    const project = store.create('Placa S3', OWNER);
    const saved = store.save({
      ...project,
      boardProfileId: 'esp32-s3-devkitc-1-v1-1-n16r8',
    });

    expect(store.get(project.projectId, OWNER)?.boardProfileId).toBe('esp32-s3-devkitc-1-v1-1-n16r8');

    const legacy = store.importProject(JSON.stringify({ ...saved, boardProfileId: undefined }), OWNER);
    expect(legacy.boardProfileId).toBe('esp32-devkitc-v4');
    expect(legacy.boardProfileId).toBe(DEFAULT_BOARD_PROFILE_ID);
  });

  it('isolates project libraries and assigns imports to the active profile', () => {
    const store = new ProjectStore(new MemoryStorage());
    const first = store.create('Proyecto', OWNER);
    const second = store.create('Proyecto', OTHER_OWNER);
    const imported = store.importProject(JSON.stringify(first), OTHER_OWNER);

    expect(store.list(OWNER)).toEqual([first]);
    expect(store.list(OTHER_OWNER)).toHaveLength(2);
    expect(second.projectName).toBe('Proyecto');
    expect(imported.projectName).toBe('Proyecto (2)');
    expect(imported.ownerProfileId).toBe(OTHER_OWNER);
    expect(store.get(first.projectId, OTHER_OWNER)).toBeUndefined();
    expect(() => store.save({ ...first, ownerProfileId: OTHER_OWNER })).toThrow('proyecto_no_encontrado');
  });

  it('migrates ownerless projects to the initial anonymous profile', () => {
    const storage = new MemoryStorage();
    const store = new ProjectStore(storage);
    const legacyProject = store.create('Proyecto legado', OWNER);
    const legacyRecord = JSON.parse(JSON.stringify(legacyProject)) as Record<string, unknown>;
    delete legacyRecord.ownerProfileId;
    storage.setItem('aulabot.projects.v1', JSON.stringify([legacyRecord]));

    store.migrateUnownedProjects(OWNER);

    expect(store.list(OWNER)).toHaveLength(1);
    expect(store.list(OTHER_OWNER)).toHaveLength(0);
    expect(JSON.parse(storage.getItem('aulabot.projects.v1') ?? '[]')[0].ownerProfileId).toBe(OWNER);
  });
});
