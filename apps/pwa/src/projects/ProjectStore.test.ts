import { describe, expect, it } from 'vitest';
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

  it('rejects malformed imports and leaves existing projects untouched', () => {
    const store = new ProjectStore(new MemoryStorage());
    store.create('Proyecto');

    expect(() => store.importProject('{')).toThrow();
    expect(store.list()).toHaveLength(1);
  });
});
