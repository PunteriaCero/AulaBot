/** Arranques seguidos dentro de esta ventana indican un ciclo de reinicios. */
export const BOOT_LOOP_WINDOW_MS = 10_000;
export const BOOT_LOOP_MIN_BOOTS = 3;
/** Líneas de texto sin ningún JSON a partir de las cuales se asume otro firmware. */
export const FOREIGN_FIRMWARE_MIN_TEXT_LINES = 20;

export type ForeignFirmware = 'esphome' | 'unknown';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * El aviso del ROM suele llegar con bytes corruptos porque la tensión cae mientras se transmite
 * (p. ej. «E BD: Brownout…», «BDÉ½Ý¹… detector was triggered»), así que no se exige la frase exacta.
 */
const BROWNOUT_PATTERN = /brownout|detector was trigger/i;
/** Primera línea útil del ROM del ESP32 en cada arranque: `rst:0x3 (SW_RESET),boot:0x13 …`. */
const ROM_BOOT_PATTERN = /^\s*rst:0x[0-9a-f]+/i;
/** Log de ESPHome: `[D][wifi:606]: …`, `[C][api:205]: …`. */
const ESPHOME_PATTERN = /^\s*\[[VDICWE]\]\[[\w.]+(?::\d+)?\]:/;
const ESPHOME_MIN_LINES = 2;

/**
 * Observa el log serie para explicar por qué una placa no responde: brownouts, ciclos de reinicio
 * o un firmware que no es AulaBot (p. ej. se eligió el puerto de otro dispositivo).
 */
export class SerialLogMonitor {
  private brownout = false;
  private boots: number[] = [];
  private jsonLines = 0;
  private legacyBootEvent = false;
  private textLines = 0;
  private esphomeLines = 0;

  constructor(private readonly now: () => number = Date.now) {}

  observe(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('{')) {
      this.jsonLines += 1;
      this.observeBootEvent(trimmed);
      return;
    }
    this.textLines += 1;
    if (BROWNOUT_PATTERN.test(trimmed)) this.brownout = true;
    if (ESPHOME_PATTERN.test(trimmed)) this.esphomeLines += 1;
    if (ROM_BOOT_PATTERN.test(trimmed)) {
      const now = this.now();
      this.boots = [...this.boots.filter((time) => now - time < BOOT_LOOP_WINDOW_MS), now];
    }
  }

  get brownoutDetected(): boolean {
    return this.brownout;
  }

  /** El firmware actual incluye datos de versión y protección en cada evento de arranque. */
  get legacyBootEventDetected(): boolean {
    return this.legacyBootEvent;
  }

  /** La placa arrancó varias veces en pocos segundos: está reiniciándose en bucle. */
  get bootLoopDetected(): boolean {
    const now = this.now();
    return this.boots.filter((time) => now - time < BOOT_LOOP_WINDOW_MS).length >= BOOT_LOOP_MIN_BOOTS;
  }

  /** La placa transmite, pero nunca con el protocolo JSON de AulaBot. */
  get foreignFirmware(): ForeignFirmware | undefined {
    if (this.jsonLines > 0) return undefined;
    if (this.esphomeLines >= ESPHOME_MIN_LINES) return 'esphome';
    return this.textLines >= FOREIGN_FIRMWARE_MIN_TEXT_LINES && !this.bootLoopDetected ? 'unknown' : undefined;
  }

  reset(): void {
    this.brownout = false;
    this.boots = [];
    this.jsonLines = 0;
    this.legacyBootEvent = false;
    this.textLines = 0;
    this.esphomeLines = 0;
  }

  private observeBootEvent(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message) || message.event !== 'boot') return;
    this.legacyBootEvent ||= typeof message.bootId !== 'string' ||
      typeof message.fw !== 'string' ||
      typeof message.protocol !== 'number' ||
      typeof message.powerProtection !== 'boolean';
  }
}
