import { sendCommand, type SerialTransport } from './SerialTransport';

const RECOVERY_ATTEMPTS = 8;
const RECOVERY_TIMEOUT_MS = 500;
const RECOVERY_INTERVAL_MS = 200;

/** Reconnect probe for a command that timed out while the device may be rebooting. */
export async function probeDeviceAfterTimeout(
  transport: SerialTransport,
  requireRequestId = false,
): Promise<Record<string, unknown> | undefined> {
  for (let attempt = 0; attempt < RECOVERY_ATTEMPTS; attempt += 1) {
    try {
      const ping = await sendCommand(transport, { cmd: 'ping' }, RECOVERY_TIMEOUT_MS, requireRequestId);
      if (ping.ok !== true || ping.pong !== true) throw new Error('invalid_ping_response');
      const status = await sendCommand(transport, { cmd: 'get_status' }, RECOVERY_TIMEOUT_MS, requireRequestId);
      if (status.ok !== true) throw new Error('invalid_status_response');
      return status;
    } catch (error) {
      if (!(error instanceof Error && error.message === 'timeout')) throw error;
      if (attempt + 1 < RECOVERY_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, RECOVERY_INTERVAL_MS));
      }
    }
  }
  return undefined;
}

export function configTimeoutMessage(
  status?: Record<string, unknown>,
  brownoutDetected = false,
): string {
  if (brownoutDetected) {
    return 'La placa detectó un brownout durante el envío. Revisá la alimentación USB y desconectá temporalmente los actuadores. No se pudo confirmar si el proyecto quedó guardado; verificá la sincronización antes de reintentar.';
  }
  if (!status) {
    return 'La placa no respondió después del timeout. Revisá la alimentación y el cable USB, reconectá y verificá la sincronización antes de reintentar.';
  }
  const resetReason = typeof status.resetReason === 'string' ? status.resetReason : 'unknown';
  const cause = resetReason === 'brownout'
    ? 'Se detectó un brownout; revisá la alimentación USB y desconectá temporalmente los actuadores.'
    : `Motivo del último arranque: ${resetReason}.`;
  return `La placa volvió a responder después del timeout. ${cause} No se pudo confirmar si el proyecto quedó guardado; verificá la sincronización antes de reintentar.`;
}
