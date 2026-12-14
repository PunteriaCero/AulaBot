import type { SerialTransport } from './SerialTransport';

type DeviceHandler = (line: string) => string | string[] | null | Promise<string | string[] | null>;

/** Transporte en memoria exclusivo para automatizar tests sin hardware físico. */
export class VirtualSerialTransport implements SerialTransport {
  private queue: string[] = [];
  private waiters: Array<(line: string) => void> = [];
  private disconnectCbs: Array<() => void> = [];
  private trafficCbs: Array<(direction: 'sent' | 'received', line: string) => void> = [];
  private connected = false;

  constructor(private handler: DeviceHandler = defaultDevice) {}

  async connect() {
    this.connected = true;
  }

  async write(line: string) {
    if (!this.connected) throw new Error('not_connected');
    this.notifyTraffic('sent', line);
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

  onTraffic(cb: (direction: 'sent' | 'received', line: string) => void) {
    this.trafficCbs.push(cb);
  }

  /** Simula que se desenchufa el cable USB. */
  unplug() {
    this.connected = false;
    this.disconnectCbs.forEach((cb) => cb());
  }

  private push(line: string) {
    this.notifyTraffic('received', line);
    const w = this.waiters.shift();
    if (w) w(line);
    else this.queue.push(line);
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
    case 'get_status':
      return JSON.stringify({ ok: true, fw: '0.0.2', schemaVersion: '1.0', chipFamily: 'ESP32', configLoaded: false, safeMode: false, uptimeMs: 0 });
    default:
      return JSON.stringify({ ok: false, error: 'unknown_cmd' });
  }
}
