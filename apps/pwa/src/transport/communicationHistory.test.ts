import { describe, expect, it } from 'vitest';
import { redactCommunicationLine } from './communicationHistory';

describe('redactCommunicationLine', () => {
  it('redacta la contraseña Wi-Fi en comandos y respuestas sin modificar el original', () => {
    const line = JSON.stringify({
      cmd: 'set_config',
      config: { device: { wifi: { enabled: true, ssid: 'aulabot', password: 'secret' } } },
    });

    expect(JSON.parse(redactCommunicationLine(line))).toEqual({
      cmd: 'set_config',
      config: { device: { wifi: { enabled: true, ssid: 'aulabot', password: '[REDACTADA]' } } },
    });
    expect(line).toContain('"password":"secret"');
  });

  it('preserva como texto los mensajes serie que no son JSON', () => {
    expect(redactCommunicationLine('boot: ready')).toBe('boot: ready');
  });
});
