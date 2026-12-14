import { describe, expect, it } from 'vitest';
import { createEmptyTeacherPlan, TeacherPlanStore } from './TeacherPlanStore';

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

describe('TeacherPlanStore', () => {
  it('loads an empty plan, saves its editable fields and clears the local draft', () => {
    const store = new TeacherPlanStore(new MemoryStorage());
    const draft = createEmptyTeacherPlan();
    draft.jurisdiction = 'CABA';
    draft.sequences[0].title = 'Entradas y salidas';

    expect(store.load().sequences).toHaveLength(1);
    store.save(draft);
    expect(store.load()).toEqual(draft);

    store.clear();
    expect(store.load()).toEqual(createEmptyTeacherPlan());
  });

  it('rejects malformed or outdated saved drafts instead of silently replacing them', () => {
    const storage = new MemoryStorage();
    const store = new TeacherPlanStore(storage);
    storage.setItem('aulabot.teacher-plan.v1', '{');

    expect(() => store.load()).toThrow('El borrador guardado no es válido');

    storage.setItem('aulabot.teacher-plan.v1', JSON.stringify({
      ...createEmptyTeacherPlan(),
      formatVersion: 2,
    }));
    expect(() => store.load()).toThrow('El borrador guardado no es válido');
  });
});
