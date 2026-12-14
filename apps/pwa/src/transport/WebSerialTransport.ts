import type { SerialTransport } from './SerialTransport';

/** Transporte real sobre Web Serial API (Chrome/Edge). Debe iniciarse desde un gesto del usuario. */
export class WebSerialTransport implements SerialTransport {
  private port?: SerialPort;
  private writer?: WritableStreamDefaultWriter<Uint8Array>;
  private reader?: ReadableStreamDefaultReader<string>;
  private pipePromise?: Promise<void>;
  private lines: string[] = [];
  private buffer = '';
  private disconnectCbs: Array<() => void> = [];

  constructor(private baudRate = 115200, private readonly selectedPort?: SerialPort) {}

  async connect() {
    if (!('serial' in navigator)) throw new Error('web_serial_unsupported');
    this.port = this.selectedPort ?? await navigator.serial.requestPort();
    await this.port.open({ baudRate: this.baudRate });
    await this.port.setSignals({ dataTerminalReady: false, requestToSend: false });
    this.writer = this.port.writable!.getWriter();
    const decoder = new TextDecoderStream();
    this.pipePromise = this.port.readable!.pipeTo(decoder.writable as WritableStream<Uint8Array>);
    this.pipePromise.catch(() => this.notifyDisconnect());
    this.reader = decoder.readable.getReader();
    void this.pump();
    this.port.addEventListener('disconnect', () => this.notifyDisconnect());
  }

  async write(line: string) {
    if (!this.writer) throw new Error('not_connected');
    await this.writer.write(new TextEncoder().encode(line + '\n'));
  }

  async readLine(timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const next = this.lines.shift();
      if (next !== undefined) return next;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('timeout');
  }

  async disconnect() {
    const port = this.port;
    const reader = this.reader;
    const writer = this.writer;
    const pipePromise = this.pipePromise;
    let cleanupError: unknown;

    try {
      await reader?.cancel();
    } catch (error) {
      cleanupError = error;
    }
    try {
      await pipePromise;
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) cleanupError ??= error;
    }
    reader?.releaseLock();
    writer?.releaseLock();
    this.reader = undefined;
    this.writer = undefined;
    this.pipePromise = undefined;
    this.port = undefined;
    try {
      await port?.close();
    } catch (error) {
      cleanupError ??= error;
    }
    if (cleanupError) throw cleanupError;
  }

  onDisconnect(cb: () => void) {
    this.disconnectCbs.push(cb);
  }

  private notifyDisconnect() {
    this.disconnectCbs.forEach((cb) => cb());
  }

  private async pump() {
    try {
      for (;;) {
        const { value, done } = await this.reader!.read();
        if (done) break;
        this.buffer += value;
        const parts = this.buffer.split(/\r?\n/);
        this.buffer = parts.pop() ?? '';
        this.lines.push(...parts);
      }
    } catch {
      this.notifyDisconnect();
    }
  }
}
