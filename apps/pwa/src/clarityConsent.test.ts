import { describe, expect, it, vi } from 'vitest';
import {
  applyClarityConsent,
  readClarityConsent,
  saveClarityConsent,
  type ClarityRuntime,
} from './clarityConsent';

function createStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

function createRuntime(initialClarity?: (...args: unknown[]) => void): {
  runtime: ClarityRuntime;
  scripts: string[];
  commands: unknown[][];
} {
  let clarity = initialClarity;
  const scripts: string[] = [];
  const commands: unknown[][] = [];
  return {
    runtime: {
      getClarity: () => clarity,
      setClarity: (api) => {
        clarity = api;
      },
      hasClarityScript: () => scripts.length > 0,
      appendClarityScript: (src) => {
        scripts.push(src);
      },
    },
    scripts,
    commands,
  };
}

describe('Clarity consent preferences', () => {
  it('persists and reads only recognized consent choices', () => {
    const storage = createStorage();
    expect(readClarityConsent(storage)).toBeNull();

    saveClarityConsent(storage, 'rejected');
    expect(readClarityConsent(storage)).toBe('rejected');

    storage.setItem('aulabot.clarity-consent.v1', 'invalid');
    expect(readClarityConsent(storage)).toBeNull();
  });
});

describe('applyClarityConsent', () => {
  it('loads Clarity only after acceptance and queues consent before the script', () => {
    const { runtime, scripts } = createRuntime();

    applyClarityConsent(' project-123 ', 'accepted', runtime, vi.fn());

    expect(scripts).toEqual(['https://www.clarity.ms/tag/project-123']);
    const queuedCalls = runtime.getClarity()?.q;
    expect(queuedCalls).toEqual([
      ['consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' }],
    ]);
  });

  it('does not load Clarity when consent is rejected', () => {
    const { runtime, scripts } = createRuntime();

    applyClarityConsent('project-123', 'rejected', runtime, vi.fn());

    expect(scripts).toEqual([]);
    expect(runtime.getClarity()).toBeUndefined();
  });

  it('denies both storage types when consent is withdrawn without loading another script', () => {
    const commands: unknown[][] = [];
    const clarity = (...args: unknown[]) => {
      commands.push(args);
    };
    const { runtime, scripts } = createRuntime(clarity);

    applyClarityConsent('project-123', 'rejected', runtime, vi.fn());

    expect(commands).toEqual([
      ['consentv2', { ad_Storage: 'denied', analytics_Storage: 'denied' }],
    ]);
    expect(scripts).toEqual([]);
  });

  it('does not initialize tracking when the project ID is missing', () => {
    const { runtime, scripts } = createRuntime();

    applyClarityConsent('', 'accepted', runtime, vi.fn());

    expect(runtime.getClarity()).toBeUndefined();
    expect(scripts).toEqual([]);
  });

  it('does not append a duplicate script when consent is granted again', () => {
    const { runtime, scripts } = createRuntime();

    applyClarityConsent('project-123', 'accepted', runtime, vi.fn());
    applyClarityConsent('project-123', 'accepted', runtime, vi.fn());

    expect(scripts).toHaveLength(1);
    expect(runtime.getClarity()?.q).toHaveLength(2);
  });
});
