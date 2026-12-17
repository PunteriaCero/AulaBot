export type SerialTrafficDirection = 'sent' | 'received';

export interface DeviceTransport {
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

export type SerialTransport = DeviceTransport;

let nextRequestId = 0;
const MAX_REQUEST_ID = 0xffffffff;

/** Envía un comando y devuelve la primera respuesta JSON, ignorando logs de arranque. */
export async function sendCommand(
  t: DeviceTransport,
  cmd: Record<string, unknown>,
  timeoutMs = 2000,
  requireRequestId = false,
): Promise<Record<string, unknown>> {
  nextRequestId = nextRequestId >= MAX_REQUEST_ID ? 1 : nextRequestId + 1;
  const requestId = nextRequestId;
  const line = JSON.stringify({ ...cmd, requestId });
  await t.write(line);
  const deadline = Date.now() + timeoutMs;
  let malformedResponses = 0;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('timeout');
    const received = (await t.readLine(remaining)).trim();
    if (!received.startsWith('{')) continue;
    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(received);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
      msg = parsed as Record<string, unknown>;
    } catch {
      if (malformedResponses < 2) {
        malformedResponses += 1;
        await t.write(line);
      }
      continue;
    }
    if ('event' in msg) continue;
    if ('requestId' in msg) {
      if (msg.requestId !== requestId) continue;
      delete msg.requestId;
    } else if (requireRequestId && !(msg.ok === false && msg.error === 'bad_json')) {
      continue;
    }
    return msg;
  }
}
