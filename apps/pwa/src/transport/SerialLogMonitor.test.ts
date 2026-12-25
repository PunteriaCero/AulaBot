import { describe, expect, it } from 'vitest';
import { BOOT_LOOP_WINDOW_MS, FOREIGN_FIRMWARE_MIN_TEXT_LINES, SerialLogMonitor } from './SerialLogMonitor';

describe('SerialLogMonitor', () => {
  it('reconoce el aviso de brownout aunque llegue con bytes corruptos (issue #34)', () => {
    for (const line of [
      'E BOD: Brownout detector was triggered',
      ' E BD: Brownout detector was triggered',
      ' B: Brownout detector was triggered',
      ' BDÉ½Ý¹ï¿½ï¿½ï¿½ detector was triggered',
    ]) {
      const monitor = new SerialLogMonitor();
      monitor.observe(line);
      expect(monitor.brownoutDetected, line).toBe(true);
    }
  });

  it('ignora el log normal de arranque de AulaBot', () => {
    const monitor = new SerialLogMonitor();
    ['ets Jul 29 2019 12:21:46', 'rst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)', '{"event":"boot"}']
      .forEach((line) => monitor.observe(line));

    expect(monitor.brownoutDetected).toBe(false);
    expect(monitor.bootLoopDetected).toBe(false);
    expect(monitor.foreignFirmware).toBeUndefined();
  });

  it('detecta eventos de arranque sin metadatos de firmware o protección', () => {
    const monitor = new SerialLogMonitor();
    monitor.observe('{"event":"boot"}');
    expect(monitor.legacyBootEventDetected).toBe(true);

    monitor.reset();
    monitor.observe('{"event":"boot","bootId":"id","fw":"0.0.9","protocol":2,"powerProtection":false}');
    expect(monitor.legacyBootEventDetected).toBe(false);
  });

  it('detecta un ciclo de reinicios y lo olvida cuando la placa se estabiliza', () => {
    let now = 0;
    const monitor = new SerialLogMonitor(() => now);
    for (let boot = 0; boot < 3; boot += 1) {
      monitor.observe('rst:0x3 (SW_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)');
      now += 850;
    }
    expect(monitor.bootLoopDetected).toBe(true);

    now += BOOT_LOOP_WINDOW_MS;
    expect(monitor.bootLoopDetected).toBe(false);
  });

  it('reconoce una placa con ESPHome en el puerto elegido (issue #36)', () => {
    const monitor = new SerialLogMonitor();
    [
      "[D][wifi:606]: - 'Red del aula' (2A:9E:FC:08:33:C2)",
      "[I][wifi:329]: Connecting to 'Red del aula'",
      '[C][api:205]: Server:',
    ].forEach((line) => monitor.observe(line));

    expect(monitor.foreignFirmware).toBe('esphome');
  });

  it('sospecha de otro firmware solo si hay mucho texto y ninguna respuesta JSON', () => {
    const monitor = new SerialLogMonitor();
    for (let line = 0; line < FOREIGN_FIRMWARE_MIN_TEXT_LINES - 1; line += 1) monitor.observe(`salida ${line}`);
    expect(monitor.foreignFirmware).toBeUndefined();

    monitor.observe('una línea más');
    expect(monitor.foreignFirmware).toBe('unknown');

    monitor.observe('{"event":"boot"}');
    expect(monitor.foreignFirmware).toBeUndefined();
  });
});
