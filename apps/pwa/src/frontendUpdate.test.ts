import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FrontendUpdateNotice,
  registerFrontendUpdates,
  startFrontendUpdateChecks,
  type FrontendUpdateRegistrar,
  type FrontendUpdateRegistrationOptions,
} from './frontendUpdate';

let registerOptions: FrontendUpdateRegistrationOptions | undefined;
let updateWorkerCalls = 0;
const updateWorker = async () => {
  updateWorkerCalls += 1;
};

function createSessionStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

describe('FrontendUpdateNotice', () => {
  it('allows only one update attempt at a time and permits retry after failure', () => {
    const notice = new FrontendUpdateNotice(createSessionStorage());

    expect(notice.beginApplying()).toBe(true);
    expect(notice.isApplying).toBe(true);
    expect(notice.beginApplying()).toBe(false);

    notice.failApplying();

    expect(notice.isApplying).toBe(false);
    expect(notice.beginApplying()).toBe(true);
  });

  it('keeps a dismissed update hidden for the current tab session only', () => {
    const tabStorage = createSessionStorage();
    const notice = new FrontendUpdateNotice(tabStorage);
    notice.markAvailable();
    expect(notice.visible).toBe(true);

    notice.dismiss();
    expect(notice.visible).toBe(false);

    const afterReload = new FrontendUpdateNotice(tabStorage);
    afterReload.markAvailable();
    expect(afterReload.visible).toBe(false);

    const newTab = new FrontendUpdateNotice(createSessionStorage());
    newTab.markAvailable();
    expect(newTab.visible).toBe(true);
  });
});

describe('registerFrontendUpdates', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    registerOptions = undefined;
    updateWorkerCalls = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('notifies without applying the update until requested and delegates the request', async () => {
    const onUpdateAvailable = vi.fn();
    const registrar: FrontendUpdateRegistrar = (options) => {
      registerOptions = options;
      return updateWorker;
    };
    const applyUpdate = registerFrontendUpdates(registrar, onUpdateAvailable, vi.fn());
    const options = registerOptions;

    expect(options?.immediate).toBe(true);
    options?.onNeedRefresh?.();
    expect(onUpdateAvailable).toHaveBeenCalledTimes(1);
    expect(updateWorkerCalls).toBe(0);

    await applyUpdate();
    expect(updateWorkerCalls).toBe(1);
  });

  it('reloads only after the updated service worker takes control', async () => {
    const onUpdateAvailable = vi.fn();
    const onNeedReload = vi.fn();
    const registrar: FrontendUpdateRegistrar = (options) => {
      registerOptions = options;
      return updateWorker;
    };
    const applyUpdate = registerFrontendUpdates(registrar, onUpdateAvailable, onNeedReload);
    const options = registerOptions;

    options?.onNeedRefresh?.();
    await applyUpdate();

    expect(onUpdateAvailable).toHaveBeenCalledTimes(1);
    expect(onNeedReload).not.toHaveBeenCalled();

    options?.onNeedReload?.();

    expect(onUpdateAvailable).toHaveBeenCalledTimes(1);
    expect(onNeedReload).toHaveBeenCalledTimes(1);
  });

  it('checks for updates immediately and every five minutes', () => {
    const registration = {
      update: vi.fn().mockResolvedValue(undefined),
    };
    startFrontendUpdateChecks(registration);
    expect(registration.update).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(registration.update).toHaveBeenCalledTimes(2);
  });
});
