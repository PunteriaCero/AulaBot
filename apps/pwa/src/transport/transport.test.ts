import { describe, expect, it } from 'vitest';
import { sendCommand } from './SerialTransport';
import { VirtualSerialTransport } from './VirtualSerialTransport';

describe('VirtualSerialTransport + sendCommand', () => {
  it('responde ping', async () => {
    const t = new VirtualSerialTransport();
    await t.connect();
    expect(await sendCommand(t, { cmd: 'ping' })).toEqual({ ok: true, pong: true });
  });

  it('ignora logs de arranque que no son JSON', async () => {
    const t = new VirtualSerialTransport(() => ['ets Jun  8 2016 00:22:57', '{"ok":true,"pong":true}']);
    await t.connect();
    expect(await sendCommand(t, { cmd: 'ping' })).toEqual({ ok: true, pong: true });
  });

  it('registra líneas enviadas y recibidas, incluidos logs de arranque', async () => {
    const t = new VirtualSerialTransport(() => ['ets boot', '{"ok":true,"pong":true}']);
    const traffic: Array<[string, string]> = [];
    t.onTraffic((direction, line) => traffic.push([direction, line]));
    await t.connect();

    await sendCommand(t, { cmd: 'ping' });

    expect(traffic).toEqual([
      ['sent', '{"cmd":"ping"}'],
      ['received', 'ets boot'],
      ['received', '{"ok":true,"pong":true}'],
    ]);
  });

  it('entrega eventos espontáneos sin consumir la respuesta del comando', async () => {
    const t = new VirtualSerialTransport(() => ['{"event":"sensors","values":{"pot":2048}}', '{"ok":true}']);
    const events: Array<Record<string, unknown>> = [];
    t.onEvent((event) => events.push(event));
    await t.connect();

    expect(await sendCommand(t, { cmd: 'stream_sensors', enabled: true, periodMs: 1000 })).toEqual({ ok: true });
    expect(events).toEqual([{ event: 'sensors', values: { pot: 2048 } }]);
  });

  it('da timeout si la placa no responde', async () => {
    const t = new VirtualSerialTransport(() => null);
    await t.connect();
    await expect(sendCommand(t, { cmd: 'ping' }, 50)).rejects.toThrow('timeout');
  });

  it('avisa cuando se desenchufa el cable', async () => {
    const t = new VirtualSerialTransport();
    await t.connect();
    let called = false;
    t.onDisconnect(() => (called = true));
    t.unplug();
    expect(called).toBe(true);
    await expect(t.write('{}')).rejects.toThrow('not_connected');
  });
});
