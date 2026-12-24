/** Arranques seguidos dentro de esta ventana indican un ciclo de reinicios. */
export const BOOT_LOOP_WINDOW_MS = 10_000;
export const BOOT_LOOP_MIN_BOOTS = 3;

/**
 * El aviso del ROM suele llegar con bytes corruptos porque la tensión cae mientras se transmite
 * (p. ej. «E BD: Brownout…», «BDÉ½Ý¹… detector was triggered»), así que no se exige la frase exacta.
 */
const BROWNOUT_PATTERN = /brownout|detector was trigger/i;
/** Primera línea útil del ROM del ESP32 en cada arranque: `rst:0x3 (SW_RESET),boot:0x13 …`. */
const ROM_BOOT_PATTERN = /^\s*rst:0x[0-9a-f]+/i;

/** Observa el log serie para reconocer brownouts y ciclos de reinicio sin depender del firmware. */
export class BootMonitor {
  private brownout = false;
  private boots: number[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  observe(line: string): void {
    if (BROWNOUT_PATTERN.test(line)) this.brownout = true;
    if (ROM_BOOT_PATTERN.test(line)) {
      const now = this.now();
      this.boots = [...this.boots.filter((time) => now - time < BOOT_LOOP_WINDOW_MS), now];
    }
  }

  get brownoutDetected(): boolean {
    return this.brownout;
  }

  /** La placa arrancó varias veces en pocos segundos: está reiniciándose en bucle. */
  get bootLoopDetected(): boolean {
    const now = this.now();
    return this.boots.filter((time) => now - time < BOOT_LOOP_WINDOW_MS).length >= BOOT_LOOP_MIN_BOOTS;
  }

  reset(): void {
    this.brownout = false;
    this.boots = [];
  }
}
