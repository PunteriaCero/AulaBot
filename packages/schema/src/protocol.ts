/**
 * Contrato del protocolo línea-JSON PWA ↔ ESP32. Ver docs/protocol-and-schema.md.
 * El firmware replica estas constantes en lib/core (PROTOCOL_VERSION, BusyScope).
 */
export const PROTOCOL_VERSION = 2;
export const FIRMWARE_VERSION = '0.0.9';

export interface CommandPolicy {
  /** Repetir el comando deja la placa en el mismo estado y no produce efectos adicionales. */
  idempotent: boolean;
  /** Puede ejecutarse sin poseer la concesión de control. */
  readOnly: boolean;
}

const read = { idempotent: true, readOnly: true } as const;
const setAbsolute = { idempotent: true, readOnly: false } as const;
const effect = { idempotent: false, readOnly: false } as const;

export const COMMANDS = {
  ping: read,
  get_status: read,
  get_config: read,
  get_config_hash: read,
  get_runtime_state: read,
  read_sensor: read,
  get_wifi_status: read,
  get_wifi_scan_status: read,
  get_wifi_scan_results: read,
  get_pairing_code: read,
  claim_control: setAbsolute,
  heartbeat: setAbsolute,
  release_control: effect,
  set_board_profile: setAbsolute,
  set_actuator_state: setAbsolute,
  safe_mode: setAbsolute,
  stream_sensors: setAbsolute,
  set_config: effect,
  set_wifi_config: effect,
  start_wifi_scan: effect,
  test_actuator: effect,
  format_storage: effect,
} as const satisfies Record<string, CommandPolicy>;

export type CommandName = keyof typeof COMMANDS;

const UNKNOWN_COMMAND_POLICY: CommandPolicy = { idempotent: false, readOnly: false };

export function commandPolicy(cmd: unknown): CommandPolicy {
  return typeof cmd === 'string' && Object.prototype.hasOwnProperty.call(COMMANDS, cmd)
    ? COMMANDS[cmd as CommandName]
    : UNKNOWN_COMMAND_POLICY;
}

/**
 * Qué recurso impide atender la orden:
 * - `control`: otro controlador tiene la concesión.
 * - `automation`: el circuito está activo; hay que pausarlo antes del control manual.
 * - `wifi_scan`: ya hay una búsqueda Wi-Fi en curso.
 * - `device`: la placa está atendiendo otra solicitud.
 */
export const BUSY_SCOPES = ['control', 'automation', 'wifi_scan', 'device'] as const;
export type BusyScope = typeof BUSY_SCOPES[number];

export interface BusyInfo {
  scope: BusyScope;
  retryAfterMs?: number;
}

/** Normaliza `busy` (protocolo 2) y los códigos heredados `control_busy`/`device_busy`. */
export function busyInfo(response: Record<string, unknown>): BusyInfo | undefined {
  if (response.ok !== false) return undefined;
  const retryAfterMs = typeof response.retryAfterMs === 'number' && response.retryAfterMs >= 0
    ? response.retryAfterMs
    : undefined;
  if (response.error === 'control_busy') return { scope: 'control', retryAfterMs };
  if (response.error === 'device_busy') return { scope: 'device', retryAfterMs };
  if (response.error !== 'busy') return undefined;
  const scope = (BUSY_SCOPES as readonly unknown[]).includes(response.scope)
    ? response.scope as BusyScope
    : 'automation';
  return { scope, retryAfterMs };
}

export interface BootEvent {
  event: 'boot';
  bootId?: string;
  resetReason?: string;
  fw?: string;
  protocol?: number;
  /** El arranque vino de un brownout: el firmware dejó el circuito pausado y el servo sin pulsos. */
  powerProtection?: boolean;
}

export function isBootEvent(message: unknown): message is BootEvent {
  return typeof message === 'object' && message !== null && !Array.isArray(message) &&
    (message as Record<string, unknown>).event === 'boot';
}
