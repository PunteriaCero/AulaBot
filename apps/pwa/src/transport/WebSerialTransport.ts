import { SerialLogMonitor, type ForeignFirmware } from './SerialLogMonitor';
import type { DeviceTransport } from './SerialTransport';

export class PortSelectionCancelledError extends Error {
  constructor() {
    super('port_selection_cancelled');
    this.name = 'PortSelectionCancelledError';
  }
}

/** Transporte real sobre Web Serial API (Chrome/Edge). Debe iniciarse desde un gesto del usuario. */
export class WebSerialTransport implements DeviceTransport {
  private port?: SerialPort;
  private writer?: WritableStreamDefaultWriter<Uint8Array>;
  private reader?: ReadableStreamDefaultReader<string>;
  private pipePromise?: Promise<void>;
  private lines: string[] = [];
  private buffer = '';
  private readFailure?: Error;
  private readonly logMonitor = new SerialLogMonitor();
  private disconnecting = false;
  private disconnectCbs: Array<() => void> = [];
  private trafficCbs: Array<(direction: 'sent' | 'received', line: string) => void> = [];
  private eventCbs: Array<(event: Record<string, unknown>) => void> = [];

  constructor(private baudRate = 115200, private readonly selectedPort?: SerialPort) {}

  async connect() {
    if (!('serial' in navigator)) throw new Error('web_serial_unsupported');
    this.readFailure = undefined;
    this.logMonitor.reset();
    this.disconnecting = false;
    if (this.selectedPort) {
      this.port = this.selectedPort;
    } else {
      try {
        this.port = await navigator.serial.requestPort();
      } catch (error) {
        if (error instanceof Error && error.name === 'NotFoundError') {
          throw new PortSelectionCancelledError();
        }
        throw error;
      }
    }
    await this.port.open({ baudRate: this.baudRate });
    await this.port.setSignals({ dataTerminalReady: false, requestToSend: false });
    this.writer = this.port.writable!.getWriter();
    const decoder = new TextDecoderStream();
    this.pipePromise = this.port.readable!.pipeTo(decoder.writable as WritableStream<Uint8Array>);
    this.pipePromise.catch((error: unknown) => this.failRead(error));
    this.reader = decoder.readable.getReader();
    void this.pump();
    this.port.addEventListener('disconnect', () => this.failRead(new Error('serial_disconnected')));
  }

  async write(line: string) {
    if (!this.writer) throw new Error('not_connected');
    try {
      await this.writer.write(new TextEncoder().encode(line + '\n'));
    } catch (error) {
      this.failRead(error);
      throw error;
    }
    this.notifyTraffic('sent', line);
  }

  async readLine(timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const next = this.lines.shift();
      if (next !== undefined) return next;
      if (this.readFailure) throw this.readFailure;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('timeout');
  }

  drain(): string[] {
    return this.lines.splice(0);
  }

  async disconnect() {
    this.disconnecting = true;
    const port = this.port;
    let cleanupError: unknown;
    const reader = this.reader;
    const writer = this.writer;
    const pipePromise = this.pipePromise;

    try {
      await reader?.cancel();
    } catch (error) {
      if (!this.readFailure) cleanupError ??= error;
    }
    try {
      await pipePromise;
    } catch (error) {
      if (!this.readFailure && !(error instanceof Error && error.name === 'AbortError')) {
        cleanupError ??= error;
      }
    }
    try {
      reader?.releaseLock();
    } catch (error) {
      cleanupError ??= error;
    }
    try {
      writer?.releaseLock();
    } catch (error) {
      cleanupError ??= error;
    }
    this.reader = undefined;
    this.writer = undefined;
    this.pipePromise = undefined;
    this.port = undefined;
    this.disconnecting = false;
    try {
      await port?.close();
    } catch (error) {
      cleanupError ??= error;
    }
    if (cleanupError) throw cleanupError;
  }

  getConnectedPort(): SerialPort {
    if (!this.port || !this.reader || !this.writer) throw new Error('not_connected');
    return this.port;
  }

  get brownoutDetected(): boolean {
    return this.logMonitor.brownoutDetected;
  }

  /** La placa se reinició varias veces en pocos segundos (típico de una alimentación insuficiente). */
  get bootLoopDetected(): boolean {
    return this.logMonitor.bootLoopDetected;
  }

  get legacyBootEventDetected(): boolean {
    return this.logMonitor.legacyBootEventDetected;
  }

  /** El puerto transmite, pero no con el protocolo AulaBot (p. ej. ESPHome u otro dispositivo). */
  get foreignFirmware(): ForeignFirmware | undefined {
    return this.logMonitor.foreignFirmware;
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

  private notifyTraffic(direction: 'sent' | 'received', line: string) {
    if (!line) return;
    this.trafficCbs.forEach((cb) => cb(direction, line));
  }

  private failRead(error: unknown) {
    if (this.disconnecting || this.readFailure) return;
    this.readFailure = error instanceof Error ? error : new Error(String(error));
    this.disconnectCbs.forEach((cb) => cb());
  }

  private async pump() {
    try {
      for (;;) {
        const { value, done } = await this.reader!.read();
        if (done) {
          if (!this.disconnecting) this.failRead(new Error('serial_disconnected'));
          break;
        }
        this.buffer += value;
        const parts = this.buffer.split(/\r?\n/);
        this.buffer = parts.pop() ?? '';
        parts.forEach((line) => {
          this.logMonitor.observe(line);
          this.notifyTraffic('received', line);
          if (!line.startsWith('{')) return;
          try {
            const message = JSON.parse(line) as Record<string, unknown>;
            if ('event' in message) this.eventCbs.forEach((callback) => callback(message));
          } catch {
            return;
          }
        });
        this.lines.push(...parts);
      }
    } catch (error) {
      this.failRead(error);
    }
  }
}
