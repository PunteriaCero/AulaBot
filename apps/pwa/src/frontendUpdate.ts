const FRONTEND_UPDATE_DISMISSED_KEY = 'aulabot.frontend-update-dismissed.v1';
const FRONTEND_UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;

export interface FrontendUpdateRegistrationOptions {
  immediate: boolean;
  onNeedRefresh: () => void;
  onNeedReload: () => void;
  onRegisteredSW: (scriptUrl: string, registration: ServiceWorkerRegistration | undefined) => void;
  onRegisterError: (error: Error) => void;
}

export type FrontendUpdateRegistrar = (
  options: FrontendUpdateRegistrationOptions,
) => (reloadPage?: boolean) => Promise<void>;

export class FrontendUpdateNotice {
  private available = false;
  private applying = false;
  private dismissed: boolean;

  constructor(private readonly sessionStorage: Pick<Storage, 'getItem' | 'setItem'>) {
    this.dismissed = sessionStorage.getItem(FRONTEND_UPDATE_DISMISSED_KEY) === 'true';
  }

  get visible(): boolean {
    return this.available && !this.dismissed;
  }

  get isApplying(): boolean {
    return this.applying;
  }

  markAvailable(): void {
    this.available = true;
  }

  beginApplying(): boolean {
    if (this.applying) return false;
    this.applying = true;
    return true;
  }

  failApplying(): void {
    this.applying = false;
  }

  dismiss(): void {
    this.dismissed = true;
    this.sessionStorage.setItem(FRONTEND_UPDATE_DISMISSED_KEY, 'true');
  }
}

export function startFrontendUpdateChecks(registration: Pick<ServiceWorkerRegistration, 'update'>): void {
  const checkForUpdates = () => {
    void registration.update().catch((error: unknown) => {
      console.error('frontend_update_check_failed', error);
    });
  };

  checkForUpdates();
  globalThis.setInterval(checkForUpdates, FRONTEND_UPDATE_CHECK_INTERVAL_MS);
}

export function registerFrontendUpdates(
  registerSW: FrontendUpdateRegistrar,
  onUpdateAvailable: () => void,
  onNeedReload: () => void,
): (reloadPage?: boolean) => Promise<void> {
  return registerSW({
    immediate: true,
    onNeedRefresh: onUpdateAvailable,
    onNeedReload,
    onRegisteredSW: (_scriptUrl, registration) => {
      if (!registration) return;
      startFrontendUpdateChecks(registration);
    },
    onRegisterError: (error: Error) => {
      console.error('frontend_update_registration_failed', error);
    },
  });
}
