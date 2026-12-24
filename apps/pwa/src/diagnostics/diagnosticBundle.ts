export const MAX_DIAGNOSTIC_LOG_ENTRIES = 200;
export const MAX_DIAGNOSTIC_COMMUNICATION_ENTRIES = 100;
/** Órdenes enviadas y mensajes del sistema que se conservan aunque el log de arranque los desplace. */
export const MAX_DIAGNOSTIC_CONTEXT_ENTRIES = 30;

export type DiagnosticSeverity = 'error' | 'warning';

export interface DiagnosticLogEntry {
  timestamp: string;
  severity: DiagnosticSeverity;
  source: string;
  message: string;
}

export interface DiagnosticCommunicationEntry {
  timestamp: string;
  direction: string;
  message: string;
}

export interface DiagnosticBundleMetadata {
  appVersion: string;
  page: string;
  userAgent: string;
  generatedAt?: string;
}

const sensitiveKeyPattern = /password|passwd|secret|token|authorization|api[_-]?key|access[_-]?key|pairing[_-]?code/i;
const sensitiveTextPattern = /(["']?(?:password|passwd|secret|token|authorization|api[_-]?key|access[_-]?key|pairing[_-]?code)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi;
const configTextPattern = /(\bconfig(?:uration)?\s*[:=]\s*)(?:\{.*|\[.*)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value !== 'object' || value === null) {
    return typeof value === 'string' ? redactDiagnosticText(value) : value;
  }
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((child) => redactValue(child, seen));
  if (!isRecord(value)) return typeof value === 'string' ? redactDiagnosticText(value) : value;

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      key.toLowerCase() === 'config'
        ? '[OMITIDA]'
        : sensitiveKeyPattern.test(key)
          ? '[REDACTADA]'
          : redactValue(child, seen),
    ]),
  );
}

export function redactDiagnosticText(value: string): string {
  try {
    return JSON.stringify(redactValue(JSON.parse(value)));
  } catch {
    return value
      .replace(configTextPattern, '$1[OMITIDA]')
      .replace(sensitiveTextPattern, '$1"[REDACTADA]"')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTADA]');
  }
}

export function formatDiagnosticValue(value: unknown): string {
  if (value instanceof Error) {
    const stack = value.stack ? `\n${value.stack}` : '';
    return redactDiagnosticText(`${value.name}: ${value.message}${stack}`);
  }
  if (typeof value === 'string') return redactDiagnosticText(value);

  try {
    return redactDiagnosticText(JSON.stringify(redactValue(value)) ?? String(value));
  } catch {
    return '[No se pudo serializar este valor]';
  }
}

export function appendDiagnosticLogEntry(
  entries: DiagnosticLogEntry[],
  entry: DiagnosticLogEntry,
): void {
  entries.push({
    ...entry,
    source: redactDiagnosticText(entry.source),
    message: redactDiagnosticText(entry.message),
  });
  if (entries.length > MAX_DIAGNOSTIC_LOG_ENTRIES) {
    entries.splice(0, entries.length - MAX_DIAGNOSTIC_LOG_ENTRIES);
  }
}

export function createDiagnosticBundle(
  logs: readonly DiagnosticLogEntry[],
  communication: readonly DiagnosticCommunicationEntry[],
  metadata: DiagnosticBundleMetadata,
): string {
  const recentStart = Math.max(0, communication.length - MAX_DIAGNOSTIC_COMMUNICATION_ENTRIES);
  const olderContext = communication
    .slice(0, recentStart)
    .filter((entry) => entry.direction !== 'received')
    .slice(-MAX_DIAGNOSTIC_CONTEXT_ENTRIES);
  const selectedCommunication = [...olderContext, ...communication.slice(recentStart)];
  return JSON.stringify({
    format: 'aulabot-diagnostic-bundle',
    formatVersion: 1,
    generatedAt: metadata.generatedAt ?? new Date().toISOString(),
    app: {
      version: metadata.appVersion,
      page: metadata.page,
      userAgent: metadata.userAgent,
    },
    browserLogs: logs.slice(-MAX_DIAGNOSTIC_LOG_ENTRIES).map((entry) => ({
      ...entry,
      source: redactDiagnosticText(entry.source),
      message: redactDiagnosticText(entry.message),
    })),
    communicationHistory: selectedCommunication.map((entry) => ({
      ...entry,
      message: redactDiagnosticText(entry.message),
    })),
  }, null, 2);
}
