function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function redactWifiPasswords(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactWifiPasswords);
  if (!isRecord(value)) return value;

  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'wifi' && isRecord(child) && typeof child.password === 'string' && child.password) {
      result[key] = { ...child, password: '[REDACTADA]' };
    } else {
      result[key] = redactWifiPasswords(child);
    }
  }
  return result;
}

export function redactCommunicationLine(line: string): string {
  try {
    return JSON.stringify(redactWifiPasswords(JSON.parse(line)));
  } catch {
    return line;
  }
}
