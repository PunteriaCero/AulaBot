import type { DeviceTransport } from './SerialTransport';
import { DEFAULT_BOARD_PROFILE_ID, FIRMWARE_VERSION, PROTOCOL_VERSION } from '@aulabot/schema';

type DeviceHandler = (line: string) => string | string[] | null | Promise<string | string[] | null>;

/** Transporte en memoria exclusivo para automatizar tests sin hardware físico. */
export class VirtualSerialTransport implements DeviceTransport {
  private queue: string[] = [];
  private waiters: Array<(line: string) => void> = [];
  private disconnectCbs: Array<() => void> = [];
  private trafficCbs: Array<(direction: 'sent' | 'received', line: string) => void> = [];
  private eventCbs: Array<(event: Record<string, unknown>) => void> = [];
  private connected = false;

  constructor(private handler: DeviceHandler = defaultDevice) {}

  async connect() {
    this.connected = true;
  }

  async write(line: string) {
    if (!this.connected) throw new Error('not_connected');
    this.notifyTraffic('sent', line);
    let requestId: number | undefined;
    try {
      const request: unknown = JSON.parse(line);
      if (typeof request === 'object' && request !== null && !Array.isArray(request)) {
        const requestRecord = request as Record<string, unknown>;
        if (typeof requestRecord.requestId === 'number') requestId = requestRecord.requestId;
      }
    } catch {
      requestId = undefined;
    }
    const reply = await this.handler(line);
    for (const l of reply === null ? [] : Array.isArray(reply) ? reply : [reply]) {
      this.push(this.echoRequestId(l, requestId));
    }
  }

  readLine(timeoutMs = 2000) {
    const next = this.queue.shift();
    if (next !== undefined) return Promise.resolve(next);
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(new Error('timeout'));
      }, timeoutMs);
      const waiter = (l: string) => {
        clearTimeout(timer);
        resolve(l);
      };
      this.waiters.push(waiter);
    });
  }

  async disconnect() {
    this.connected = false;
  }

  onDisconnect(cb: () => void) {
    this.disconnectCbs.push(cb);
  }

  onTraffic(cb: (direction: 'sent' | 'received', line: string) => void) {
    this.trafficCbs.push(cb);
  }

  onEvent(cb: (event: Record<string, unknown>) => void) {
    this.eventCbs.push(cb);
  }

  /** Simula que se desenchufa el cable USB. */
  unplug() {
    this.connected = false;
    this.disconnectCbs.forEach((cb) => cb());
  }

  /** Emite una línea espontánea de la placa (log o evento, p. ej. `{"event":"boot"}`). */
  emit(line: string) {
    this.push(line);
  }

  drain(): string[] {
    return this.queue.splice(0);
  }

  private push(line: string) {
    this.notifyTraffic('received', line);
    if (line.startsWith('{')) {
      try {
        const message = JSON.parse(line) as Record<string, unknown>;
        if ('event' in message) this.eventCbs.forEach((callback) => callback(message));
      } catch {
        // El lector de línea debe recibirla para que sendCommand pueda detectarla y reintentar.
      }
    }
    const w = this.waiters.shift();
    if (w) w(line);
    else this.queue.push(line);
  }

  private echoRequestId(line: string, requestId: number | undefined): string {
    if (requestId === undefined || !line.startsWith('{')) return line;
    try {
      const message: unknown = JSON.parse(line);
      if (typeof message !== 'object' || message === null || Array.isArray(message) ||
          'event' in message || 'requestId' in message) {
        return line;
      }
      return JSON.stringify({ ...message, requestId });
    } catch {
      return line;
    }
  }

  private notifyTraffic(direction: 'sent' | 'received', line: string) {
    if (!line) return;
    this.trafficCbs.forEach((cb) => cb(direction, line));
  }
}

export function defaultDevice(line: string): string {
  let msg: { cmd?: string };
  try {
    msg = JSON.parse(line);
  } catch {
    return JSON.stringify({ ok: false, error: 'bad_json' });
  }
  switch (msg.cmd) {
    case 'ping':
      return JSON.stringify({ ok: true, pong: true });
    case 'claim_control':
      return JSON.stringify({ ok: true, leaseMs: 30000 });
    case 'heartbeat':
    case 'release_control':
      return JSON.stringify({ ok: true });
    case 'get_status':
      return JSON.stringify({
        ok: true,
        fw: FIRMWARE_VERSION,
        protocol: PROTOCOL_VERSION,
        schemaVersion: '1.0',
        chipFamily: 'ESP32',
        boardProfileId: DEFAULT_BOARD_PROFILE_ID,
        boardProfileStored: true,
        configLoaded: false,
        storageReady: true,
        safeMode: false,
        resetReason: 'power_on',
        uptimeMs: 0,
      });
    default:
      return JSON.stringify({ ok: false, error: 'unknown_cmd' });
  }
}
