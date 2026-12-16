export const MAX_COMMUNICATION_HISTORY_ENTRIES = 2000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function appendCommunicationHistoryEntry<T>(entries: T[], entry: T): void {
  entries.push(entry);
  if (entries.length > MAX_COMMUNICATION_HISTORY_ENTRIES) {
    entries.splice(0, entries.length - MAX_COMMUNICATION_HISTORY_ENTRIES);
  }
}

export function newestCommunicationHistoryFirst<T>(entries: readonly T[]): T[] {
  return [...entries].reverse();
}

function redactWifiPasswords(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactWifiPasswords);
  if (!isRecord(value)) return value;

  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'pairingCode' && typeof child === 'string' && child) {
      result[key] = '[REDACTADA]';
    } else if (key === 'wifi' && isRecord(child) && typeof child.password === 'string' && child.password) {
      result[key] = { ...child, password: '[REDACTADA]' };
    } else {
      result[key] = redactWifiPasswords(child);
    }
  }
  return result;
}

export function redactCommunicationLine(line: string): string {
  try {
    const parsed: unknown = JSON.parse(line);
    const redacted = redactWifiPasswords(parsed);
    if (isRecord(redacted) && redacted.cmd === 'set_wifi_config' &&
        typeof redacted.password === 'string' && redacted.password) {
      redacted.password = '[REDACTADA]';
    }
    return JSON.stringify(redacted);
  } catch {
    return line;
  }
}
