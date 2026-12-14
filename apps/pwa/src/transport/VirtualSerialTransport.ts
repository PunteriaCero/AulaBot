import type { SerialTransport } from './SerialTransport';

type DeviceHandler = (line: string) => string | string[] | null | Promise<string | string[] | null>;

/** Transporte en memoria para tests y demo sin placa. Simula un ESP32 con `handler`. */
export class VirtualSerialTransport implements SerialTransport {
  private queue: string[] = [];
  private waiters: Array<(line: string) => void> = [];
  private disconnectCbs: Array<() => void> = [];
  private connected = false;

  constructor(private handler: DeviceHandler = defaultDevice) {}

  async connect() {
    this.connected = true;
  }

  async write(line: string) {
    if (!this.connected) throw new Error('not_connected');
    const reply = await this.handler(line);
    for (const l of reply === null ? [] : Array.isArray(reply) ? reply : [reply]) this.push(l);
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

  /** Simula que se desenchufa el cable USB. */
  unplug() {
    this.connected = false;
    this.disconnectCbs.forEach((cb) => cb());
  }

  private push(line: string) {
    const w = this.waiters.shift();
    if (w) w(line);
    else this.queue.push(line);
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
    case 'get_status':
      return JSON.stringify({ ok: true, fw: '0.0.1', schemaVersion: '1.0', configLoaded: false, safeMode: false, uptimeMs: 0 });
    default:
      return JSON.stringify({ ok: false, error: 'unknown_cmd' });
  }
}
