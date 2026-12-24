import { channelFor } from './DeviceChannel';

export type SerialTrafficDirection = 'sent' | 'received';

export interface DeviceTransport {
  connect(): Promise<void>;
  /** Envía una línea (se agrega "\n"). */
  write(line: string): Promise<void>;
  /** Lee la próxima línea; rechaza con Error('timeout') si no llega a tiempo. */
  readLine(timeoutMs?: number): Promise<string>;
  /** Extrae las líneas ya recibidas y aún no leídas (anteriores a la próxima orden). */
  drain?(): string[];
  disconnect(): Promise<void>;
  onDisconnect(cb: () => void): void;
  onTraffic(cb: (direction: SerialTrafficDirection, line: string) => void): void;
  onEvent(cb: (event: Record<string, unknown>) => void): void;
}

export type SerialTransport = DeviceTransport;

/**
 * Envía un comando y devuelve su respuesta JSON, ignorando logs de arranque y eventos.
 * Toda petición pasa por el canal único del transporte (ver DeviceChannel).
 */
export function sendCommand(
  t: DeviceTransport,
  cmd: Record<string, unknown>,
  timeoutMs = 2000,
  requireRequestId = false,
): Promise<Record<string, unknown>> {
  return channelFor(t).request(cmd, { timeoutMs, requireRequestId });
}
