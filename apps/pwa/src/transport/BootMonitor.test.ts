import { describe, expect, it } from 'vitest';
import { BOOT_LOOP_WINDOW_MS, BootMonitor } from './BootMonitor';

describe('BootMonitor', () => {
  it('reconoce el aviso de brownout aunque llegue con bytes corruptos (issue #34)', () => {
    for (const line of [
      'E BOD: Brownout detector was triggered',
      ' E BD: Brownout detector was triggered',
      ' B: Brownout detector was triggered',
      ' BDÉ½Ý¹ï¿½ï¿½ï¿½ detector was triggered',
    ]) {
      const monitor = new BootMonitor();
      monitor.observe(line);
      expect(monitor.brownoutDetected, line).toBe(true);
    }
  });

  it('ignora el log normal de arranque', () => {
    const monitor = new BootMonitor();
    ['ets Jul 29 2019 12:21:46', 'rst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)', '{"event":"boot"}']
      .forEach((line) => monitor.observe(line));

    expect(monitor.brownoutDetected).toBe(false);
    expect(monitor.bootLoopDetected).toBe(false);
  });

  it('detecta un ciclo de reinicios y lo olvida cuando la placa se estabiliza', () => {
    let now = 0;
    const monitor = new BootMonitor(() => now);
    for (let boot = 0; boot < 3; boot += 1) {
      monitor.observe('rst:0x3 (SW_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)');
      now += 850;
    }
    expect(monitor.bootLoopDetected).toBe(true);

    now += BOOT_LOOP_WINDOW_MS;
    expect(monitor.bootLoopDetected).toBe(false);
  });
});
