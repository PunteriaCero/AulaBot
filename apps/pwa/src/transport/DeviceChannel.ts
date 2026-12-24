import { commandPolicy, isBootEvent, type BootEvent } from '@aulabot/schema';
import type { DeviceTransport } from './SerialTransport';

/** La placa se reinició mientras atendía una orden no idempotente: el resultado es incierto. */
export class DeviceRebootedError extends Error {
  constructor(readonly boot: BootEvent) {
    super('device_rebooted');
    this.name = 'DeviceRebootedError';
  }
}

export type DiscardedLineReason = 'stale' | 'corrupted' | 'unidentified';

export interface RequestOptions {
  timeoutMs?: number;
  /** Descarta respuestas sin `requestId` (firmware con protocolo de control). */
  requireRequestId?: boolean;
}

/** Reenvíos máximos de un comando idempotente ante JSON corrupto o reinicio de la placa. */
const MAX_RESENDS = 2;
const MAX_REQUEST_ID = 0xffffffff;
let nextRequestId = 0;

function allocateRequestId(): number {
  nextRequestId = nextRequestId >= MAX_REQUEST_ID ? 1 : nextRequestId + 1;
  return nextRequestId;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Único punto de intercambio petición/respuesta sobre un transporte.
 * Serializa las órdenes, correlaciona por `requestId` y aplica la política de reintentos
 * según la idempotencia declarada en `@aulabot/schema`.
 */
export class DeviceChannel {
  private queue: Promise<void> = Promise.resolve();
  private readonly discardListeners = new Set<(line: string, reason: DiscardedLineReason) => void>();

  constructor(private readonly transport: DeviceTransport) {}

  request(command: Record<string, unknown>, options: RequestOptions = {}): Promise<Record<string, unknown>> {
    const exchange = this.queue.then(() => this.exchange(command, options));
    this.queue = exchange.then(() => undefined, () => undefined);
    return exchange;
  }

  /** Notifica respuestas descartadas (tardías, corruptas o sin identificar) para diagnóstico. */
  onDiscardedLine(listener: (line: string, reason: DiscardedLineReason) => void): () => void {
    this.discardListeners.add(listener);
    return () => this.discardListeners.delete(listener);
  }

  private async exchange(
    command: Record<string, unknown>,
    { timeoutMs = 2000, requireRequestId = false }: RequestOptions,
  ): Promise<Record<string, unknown>> {
    const { idempotent } = commandPolicy(command.cmd);
    const sentRequestIds = new Set<number>();
    let resends = 0;
    const send = async () => {
      const requestId = allocateRequestId();
      sentRequestIds.add(requestId);
      await this.transport.write(JSON.stringify({ ...command, requestId }));
    };
    const resendIfIdempotent = async (): Promise<boolean> => {
      if (!idempotent || resends >= MAX_RESENDS) return false;
      resends += 1;
      await send();
      return true;
    };

    this.discardBufferedLines();
    await send();
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('timeout');
      const received = (await this.transport.readLine(remaining)).trim();
      if (!received.startsWith('{')) continue;

      let message: unknown;
      try {
        message = JSON.parse(received);
      } catch {
        this.notifyDiscarded(received, 'corrupted');
        await resendIfIdempotent();
        continue;
      }
      if (!isRecord(message)) continue;

      if ('event' in message) {
        if (isBootEvent(message)) {
          if (!idempotent) throw new DeviceRebootedError(message);
          await resendIfIdempotent();
        }
        continue;
      }

      // La placa no pudo leer la línea (p. ej. llegó a mitad de un arranque): repetirla si es inocuo.
      const isBadJson = message.ok === false && message.error === 'bad_json';
      if ('requestId' in message) {
        if (typeof message.requestId === 'number' && sentRequestIds.has(message.requestId)) {
          if (isBadJson && await resendIfIdempotent()) continue;
          delete message.requestId;
          return message;
        }
        this.notifyDiscarded(received, 'stale');
        continue;
      }
      if (requireRequestId && !isBadJson) {
        this.notifyDiscarded(received, 'unidentified');
        continue;
      }
      if (isBadJson && await resendIfIdempotent()) continue;
      return message;
    }
  }

  /**
   * Nada recibido antes de enviar puede ser la respuesta de la nueva orden: respuestas tardías,
   * o eventos (incluido `boot`) que el transporte ya notificó por `onEvent`.
   */
  private discardBufferedLines(): void {
    for (const line of this.transport.drain?.() ?? []) {
      const trimmed = line.trim();
      if (trimmed.startsWith('{') && !trimmed.startsWith('{"event"')) this.notifyDiscarded(trimmed, 'stale');
    }
  }

  private notifyDiscarded(line: string, reason: DiscardedLineReason): void {
    this.discardListeners.forEach((listener) => listener(line, reason));
  }
}

const channels = new WeakMap<DeviceTransport, DeviceChannel>();

/** Devuelve el canal único asociado al transporte; nadie más debe leer líneas de él. */
export function channelFor(transport: DeviceTransport): DeviceChannel {
  let channel = channels.get(transport);
  if (!channel) {
    channel = new DeviceChannel(transport);
    channels.set(transport, channel);
  }
  return channel;
}
