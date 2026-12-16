import { describe, expect, it } from 'vitest';
import { DEFAULT_PROFILE_NAME, ProfileStore } from './ProfileStore';

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

describe('ProfileStore', () => {
  it('creates and remembers an anonymous profile on first use', () => {
    const store = new ProfileStore(new MemoryStorage());

    const anonymous = store.ensureAnonymousProfile();

    expect(anonymous.displayName).toBe(DEFAULT_PROFILE_NAME);
    expect(anonymous.image).toEqual({ kind: 'avatar', avatarId: 'robot-01' });
    expect(store.getActiveProfileId()).toBe(anonymous.profileId);
  });

  it('keeps names unique ignoring case and surrounding whitespace', () => {
    const store = new ProfileStore(new MemoryStorage());
    store.ensureAnonymousProfile();
    const created = store.create('  Alex  ');

    expect(() => store.create('alex')).toThrow('nombre_de_perfil_en_uso');
    expect(() => store.update(created.profileId, ' ANÓNIMO ', created.image))
      .toThrow('nombre_de_perfil_en_uso');
  });

  it('persists edits and the selected local profile', () => {
    const storage = new MemoryStorage();
    const store = new ProfileStore(storage);
    const anonymous = store.ensureAnonymousProfile();
    const created = store.create('Luz');
    store.setActiveProfile(created.profileId);
    const updated = store.update(created.profileId, 'Luz M.', {
      kind: 'custom',
      dataUrl: 'data:image/jpeg;base64,AAAA',
    });

    const reloaded = new ProfileStore(storage);
    expect(reloaded.getActiveProfileId()).toBe(created.profileId);
    expect(reloaded.get(created.profileId)).toEqual(updated);
    expect(reloaded.get(anonymous.profileId)?.displayName).toBe(DEFAULT_PROFILE_NAME);
  });

  it('rejects invalid custom profile images', () => {
    const store = new ProfileStore(new MemoryStorage());
    const profile = store.ensureAnonymousProfile();

    expect(() => store.update(profile.profileId, profile.displayName, {
      kind: 'custom',
      dataUrl: 'data:image/png;base64,AAAA',
    })).toThrow('perfil_invalido');
  });
});
