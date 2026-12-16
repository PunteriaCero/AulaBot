import { describe, expect, it } from 'vitest';
import {
  appendCommunicationHistoryEntry,
  MAX_COMMUNICATION_HISTORY_ENTRIES,
  newestCommunicationHistoryFirst,
  redactCommunicationLine,
} from './communicationHistory';

describe('communication history ordering and size', () => {
  it('muestra primero los mensajes más nuevos sin cambiar el historial almacenado', () => {
    const entries = ['más viejo', 'más nuevo'];

    expect(newestCommunicationHistoryFirst(entries)).toEqual(['más nuevo', 'más viejo']);
    expect(entries).toEqual(['más viejo', 'más nuevo']);
  });

  it('conserva únicamente los últimos 2000 mensajes', () => {
    const entries = Array.from({ length: MAX_COMMUNICATION_HISTORY_ENTRIES }, (_, index) => index);

    appendCommunicationHistoryEntry(entries, MAX_COMMUNICATION_HISTORY_ENTRIES);

    expect(entries).toHaveLength(MAX_COMMUNICATION_HISTORY_ENTRIES);
    expect(entries[0]).toBe(1);
    expect(entries[entries.length - 1]).toBe(MAX_COMMUNICATION_HISTORY_ENTRIES);
  });
});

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

  it('redacta la clave del comando dedicado de configuración Wi-Fi', () => {
    const line = JSON.stringify({ cmd: 'set_wifi_config', ssid: 'aulabot', password: 'secret' });

    expect(JSON.parse(redactCommunicationLine(line))).toEqual({
      cmd: 'set_wifi_config',
      ssid: 'aulabot',
      password: '[REDACTADA]',
    });
  });

  it('redacta el código de emparejamiento en solicitudes y respuestas', () => {
    const line = JSON.stringify({ ok: true, pairingCode: 'a'.repeat(32) });

    expect(JSON.parse(redactCommunicationLine(line))).toEqual({
      ok: true,
      pairingCode: '[REDACTADA]',
    });
  });

  it('preserva como texto los mensajes serie que no son JSON', () => {
    expect(redactCommunicationLine('boot: ready')).toBe('boot: ready');
  });
});
