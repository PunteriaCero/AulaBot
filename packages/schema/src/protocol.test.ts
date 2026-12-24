import { describe, expect, it } from 'vitest';
import contract from '../contract/protocol.json';
import { busyInfo, commandPolicy, COMMANDS, isBootEvent, PROTOCOL_VERSION } from './protocol';

describe('contrato del protocolo', () => {
  it('el catálogo compartido con el firmware coincide con COMMANDS', () => {
    expect(contract.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(contract.commands).toEqual(COMMANDS);
  });

  it('trata un comando desconocido como no idempotente', () => {
    expect(commandPolicy('reboot_now')).toEqual({ idempotent: false, readOnly: false });
    expect(commandPolicy('toString')).toEqual({ idempotent: false, readOnly: false });
  });
});

describe('busyInfo', () => {
  it('lee el alcance y la espera sugerida del error busy', () => {
    expect(busyInfo({ ok: false, error: 'busy', scope: 'control', retryAfterMs: 1200 }))
      .toEqual({ scope: 'control', retryAfterMs: 1200 });
  });

  it('normaliza los códigos heredados del protocolo 1', () => {
    expect(busyInfo({ ok: false, error: 'control_busy' })).toEqual({ scope: 'control', retryAfterMs: undefined });
    expect(busyInfo({ ok: false, error: 'busy' })).toEqual({ scope: 'automation', retryAfterMs: undefined });
  });

  it('ignora respuestas que no son busy', () => {
    expect(busyInfo({ ok: true })).toBeUndefined();
    expect(busyInfo({ ok: false, error: 'unknown_id' })).toBeUndefined();
  });
});

describe('isBootEvent', () => {
  it('reconoce el evento de arranque con o sin metadatos', () => {
    expect(isBootEvent({ event: 'boot' })).toBe(true);
    expect(isBootEvent({ event: 'boot', bootId: 'abc', protocol: 2 })).toBe(true);
    expect(isBootEvent({ event: 'sensors' })).toBe(false);
    expect(isBootEvent(null)).toBe(false);
  });
});
