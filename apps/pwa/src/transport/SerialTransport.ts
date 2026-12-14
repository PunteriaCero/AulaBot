export type SerialTrafficDirection = 'sent' | 'received';

export interface SerialTransport {
  connect(): Promise<void>;
  /** Envía una línea (se agrega "\n"). */
  write(line: string): Promise<void>;
  /** Lee la próxima línea; rechaza con Error('timeout') si no llega a tiempo. */
  readLine(timeoutMs?: number): Promise<string>;
  disconnect(): Promise<void>;
  onDisconnect(cb: () => void): void;
  onTraffic(cb: (direction: SerialTrafficDirection, line: string) => void): void;
  onEvent(cb: (event: Record<string, unknown>) => void): void;
}

/** Envía un comando y devuelve la primera respuesta JSON, ignorando logs de arranque. */
export async function sendCommand(
  t: SerialTransport,
  cmd: Record<string, unknown>,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  await t.write(JSON.stringify(cmd));
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('timeout');
    const line = (await t.readLine(remaining)).trim();
    if (!line.startsWith('{')) continue;
    const msg = JSON.parse(line) as Record<string, unknown>;
    if ('event' in msg) continue;
    return msg;
  }
}
