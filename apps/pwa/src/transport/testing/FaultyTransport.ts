import type { DeviceTransport, SerialTrafficDirection } from '../SerialTransport';

/** Qué hacer con una línea recibida: entregar estas líneas (vacío = perderla), con demora opcional. */
export interface LineFault {
  lines: string[];
  delayMs?: number;
}

export interface FaultPlan {
  /** Transforma cada línea recibida del transporte real. */
  onReceived?(line: string, index: number): LineFault | undefined;
  /** Se invoca antes de cada escritura; lanzar simula una desconexión durante el envío. */
  beforeWrite?(line: string, index: number): void;
}

/** Corrompe una línea JSON como lo haría ruido en el cable (byte inválido y llave final perdida). */
export function corruptLine(line: string): string {
  const middle = Math.floor(line.length / 2);
  return `${line.slice(0, middle)}\uFFFD${line.slice(middle + 1, -1)}`;
}

/**
 * Decorador de pruebas: inyecta latencia, pérdidas, corrupción, duplicados y líneas espontáneas
 * (p. ej. `{"event":"boot"}`) sobre cualquier transporte, real o virtual.
 */
export class FaultyTransport implements DeviceTransport {
  private readonly pending: string[] = [];
  private received = 0;
  private written = 0;

  constructor(private readonly inner: DeviceTransport, private plan: FaultPlan = {}) {}

  setPlan(plan: FaultPlan): void {
    this.plan = plan;
  }

  /** Encola una línea como si la placa la hubiera emitido espontáneamente. */
  inject(line: string): void {
    this.pending.push(line);
  }

  drain(): string[] {
    return [...this.pending.splice(0), ...(this.inner.drain?.() ?? [])];
  }

  connect(): Promise<void> {
    return this.inner.connect();
  }

  async write(line: string): Promise<void> {
    this.plan.beforeWrite?.(line, this.written++);
    await this.inner.write(line);
  }

  async readLine(timeoutMs = 2000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const queued = this.pending.shift();
      if (queued !== undefined) return queued;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('timeout');
      const line = await this.inner.readLine(remaining);
      const fault = this.plan.onReceived?.(line, this.received++) ?? { lines: [line] };
      if (fault.delayMs) {
        const wait = Math.min(fault.delayMs, Math.max(0, deadline - Date.now()));
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (wait < fault.delayMs) {
          // La respuesta llega tarde: queda disponible para la próxima lectura.
          this.pending.push(...fault.lines);
          throw new Error('timeout');
        }
      }
      this.pending.push(...fault.lines);
    }
  }

  disconnect(): Promise<void> {
    return this.inner.disconnect();
  }

  onDisconnect(cb: () => void): void {
    this.inner.onDisconnect(cb);
  }

  onTraffic(cb: (direction: SerialTrafficDirection, line: string) => void): void {
    this.inner.onTraffic(cb);
  }

  onEvent(cb: (event: Record<string, unknown>) => void): void {
    this.inner.onEvent(cb);
  }
}
