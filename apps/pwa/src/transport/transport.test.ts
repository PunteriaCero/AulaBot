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
