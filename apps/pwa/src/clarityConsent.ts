export type ClarityConsentChoice = 'accepted' | 'rejected';

type ClarityApi = ((...args: unknown[]) => void) & { q?: unknown[][] };

declare global {
  interface ImportMetaEnv {
    readonly VITE_CLARITY_PROJECT_ID?: string;
  }

  interface Window {
    clarity?: ClarityApi;
  }
}

export interface ClarityRuntime {
  getClarity(): ClarityApi | undefined;
  setClarity(api: ClarityApi): void;
  hasClarityScript(): boolean;
  appendClarityScript(src: string, onError: (error: Error) => void): void;
}

const CLARITY_CONSENT_KEY = 'aulabot.clarity-consent.v1';
const CLARITY_SCRIPT_ID = 'aulabot-clarity-script';

type ConsentStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function readClarityConsent(storage: Pick<Storage, 'getItem'>): ClarityConsentChoice | null {
  const choice = storage.getItem(CLARITY_CONSENT_KEY);
  return choice === 'accepted' || choice === 'rejected' ? choice : null;
}

export function saveClarityConsent(storage: ConsentStorage, choice: ClarityConsentChoice): void {
  storage.setItem(CLARITY_CONSENT_KEY, choice);
}

export function applyClarityConsent(
  projectId: string,
  choice: ClarityConsentChoice,
  runtime: ClarityRuntime,
  onScriptError: (error: Error) => void,
): void {
  const normalizedProjectId = projectId.trim();
  if (!normalizedProjectId) return;

  const clarity = runtime.getClarity();
  if (choice === 'rejected') {
    clarity?.('consentv2', { ad_Storage: 'denied', analytics_Storage: 'denied' });
    return;
  }

  const api = clarity ?? createQueuedClarityApi();
  if (!clarity) runtime.setClarity(api);
  api('consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' });

  if (!runtime.hasClarityScript()) {
    runtime.appendClarityScript(
      `https://www.clarity.ms/tag/${encodeURIComponent(normalizedProjectId)}`,
      onScriptError,
    );
  }
}

export function createBrowserClarityRuntime(
  targetWindow: Window = window,
  targetDocument: Document = document,
): ClarityRuntime {
  return {
    getClarity: () => targetWindow.clarity,
    setClarity: (api) => {
      targetWindow.clarity = api;
    },
    hasClarityScript: () => targetDocument.getElementById(CLARITY_SCRIPT_ID) !== null,
    appendClarityScript: (src, onError) => {
      const script = targetDocument.createElement('script');
      script.id = CLARITY_SCRIPT_ID;
      script.async = true;
      script.src = src;
      script.onerror = () => {
        script.remove();
        onError(new Error('clarity_script_load_failed'));
      };
      targetDocument.head.appendChild(script);
    },
  };
}

function createQueuedClarityApi(): ClarityApi {
  const queue: unknown[][] = [];
  const api = (...args: unknown[]) => {
    queue.push(args);
  };
  api.q = queue;
  return api;
}
