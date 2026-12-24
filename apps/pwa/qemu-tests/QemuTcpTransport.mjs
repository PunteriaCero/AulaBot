import net from 'node:net';

const delay = (durationMs) => new Promise((resolve) => setTimeout(resolve, durationMs));

export class QemuTcpTransport {
  #host;
  #port;
  #socket;
  #buffer = '';
  #lines = [];
  #waiters = [];
  #disconnectCallbacks = [];
  #trafficCallbacks = [];
  #eventCallbacks = [];
  #connected = false;

  constructor(host, port) {
    this.#host = host;
    this.#port = port;
  }

  async connect(timeoutMs = 10_000) {
    if (this.#connected) return;

    const deadline = Date.now() + timeoutMs;
    let lastError;
    while (Date.now() < deadline) {
      try {
        await this.#connectOnce();
        return;
      } catch (error) {
        lastError = error;
        await delay(100);
      }
    }

    throw new Error(`qemu_serial_connect_timeout: ${lastError?.message ?? 'unknown error'}`);
  }

  async #connectOnce() {
    await new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.#host, port: this.#port });
      const onError = (error) => {
        socket.destroy();
        reject(error);
      };

      socket.once('error', onError);
      socket.once('connect', () => {
        socket.off('error', onError);
        this.#socket = socket;
        this.#connected = true;
        socket.on('data', (chunk) => this.#consume(chunk));
        socket.on('error', (error) => this.#rejectWaiters(error));
        socket.on('close', () => this.#handleClose());
        resolve();
      });
    });
  }

  async write(line) {
    if (!this.#connected || !this.#socket) throw new Error('not_connected');
    this.#notifyTraffic('sent', line);
    await new Promise((resolve, reject) => {
      this.#socket.write(`${line}\n`, (error) => error ? reject(error) : resolve());
    });
  }

  readLine(timeoutMs = 2000) {
    const next = this.#lines.shift();
    if (next !== undefined) return Promise.resolve(next);
    if (!this.#connected) return Promise.reject(new Error('not_connected'));

    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.#waiters = this.#waiters.filter((item) => item !== waiter);
          reject(new Error('timeout'));
        }, timeoutMs),
      };
      this.#waiters.push(waiter);
    });
  }

  async disconnect() {
    this.#socket?.destroy();
    this.#handleClose();
  }

  drain() {
    return this.#lines.splice(0);
  }

  onDisconnect(callback) {
    this.#disconnectCallbacks.push(callback);
  }

  onTraffic(callback) {
    this.#trafficCallbacks.push(callback);
  }

  onEvent(callback) {
    this.#eventCallbacks.push(callback);
  }

  #consume(chunk) {
    this.#buffer += chunk.toString('utf8');
    let newlineIndex = this.#buffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = this.#buffer.slice(0, newlineIndex).replace(/\r$/, '');
      this.#buffer = this.#buffer.slice(newlineIndex + 1);
      this.#notifyTraffic('received', line);
      if (line.startsWith('{')) {
        try {
          const message = JSON.parse(line);
          if (message !== null && typeof message === 'object' && 'event' in message) {
            this.#eventCallbacks.forEach((callback) => callback(message));
          }
        } catch {
          // Keep malformed lines available to sendCommand for its normal recovery behavior.
        }
      }

      const waiter = this.#waiters.shift();
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve(line);
      } else {
        this.#lines.push(line);
      }
      newlineIndex = this.#buffer.indexOf('\n');
    }
  }

  #handleClose() {
    if (!this.#connected) return;
    this.#connected = false;
    this.#socket = undefined;
    this.#disconnectCallbacks.forEach((callback) => callback());
    this.#rejectWaiters(new Error('disconnected'));
  }

  #rejectWaiters(error) {
    const waiters = this.#waiters.splice(0);
    waiters.forEach((waiter) => {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    });
  }

  #notifyTraffic(direction, line) {
    if (line) this.#trafficCallbacks.forEach((callback) => callback(direction, line));
  }
}
