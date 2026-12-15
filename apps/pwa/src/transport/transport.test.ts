import { describe, expect, it } from 'vitest';
import { sendCommand } from './SerialTransport';
import { VirtualSerialTransport } from './VirtualSerialTransport';
import { createVirtualDevice } from './VirtualDevice';

async function sendVirtualCommand(
  device: ReturnType<typeof createVirtualDevice>,
  command: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await device(JSON.stringify(command));
  if (typeof response !== 'string') throw new Error('La respuesta virtual debe ser una línea.');
  return JSON.parse(response);
}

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

describe('VirtualDevice Wi-Fi support', () => {
  it('stores Wi-Fi credentials without returning them in status or responses', async () => {
    const device = createVirtualDevice();
    const missingPassword = await sendVirtualCommand(device, {
      cmd: 'set_wifi_config',
      ssid: 'Red protegida',
      password: '',
      openNetwork: false,
    });
    expect(missingPassword.error).toBe('wifi_password_required');

    const saved = await sendVirtualCommand(device, {
      cmd: 'set_wifi_config',
      ssid: 'Red protegida',
      password: 'clave-segura',
      openNetwork: false,
    });
    expect(saved.ok).toBe(true);
    expect(JSON.stringify(saved)).not.toContain('clave-segura');

    const status = await sendVirtualCommand(device, { cmd: 'get_wifi_status' });
    expect(status).toMatchObject({
      status: 'connected',
      configuredSsid: 'Red protegida',
      hasPassword: true,
    });
    expect(status.password).toBeUndefined();

    const projectHash = await sendVirtualCommand(device, { cmd: 'get_config_hash' });
    expect(projectHash.projectConfigHash).toBeTruthy();

    await sendVirtualCommand(device, {
      cmd: 'set_config',
      config: {
        schemaVersion: '1.0',
        device: { name: 'Proyecto', wifi: { enabled: false, ssid: '', password: '' } },
        peripherals: [],
        automations: [],
      },
    });
    const installed = await sendVirtualCommand(device, { cmd: 'get_config' });
    expect(installed.config).toMatchObject({
      device: {
        wifi: {
          enabled: true,
          ssid: 'Red protegida',
          password: 'clave-segura',
        },
      },
    });
  });

  it('returns every scanned network through bounded result pages ordered by signal', async () => {
    const device = createVirtualDevice();
    await sendVirtualCommand(device, { cmd: 'start_wifi_scan' });

    const status = await sendVirtualCommand(device, { cmd: 'get_wifi_scan_status' });
    expect(status).toMatchObject({ status: 'complete', total: 3 });
    const first = await sendVirtualCommand(device, {
      cmd: 'get_wifi_scan_results',
      offset: 0,
      limit: 2,
    });
    const second = await sendVirtualCommand(device, {
      cmd: 'get_wifi_scan_results',
      offset: 2,
      limit: 2,
    });

    expect(first.networks).toMatchObject([
      { ssid: 'Red laboratorio', secured: true },
      { ssid: 'Red Aula', secured: true },
    ]);
    expect(second.networks).toHaveLength(1);
  });
});
