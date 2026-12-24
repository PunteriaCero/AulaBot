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

  it('reintenta cuando una respuesta JSON contiene bytes o claves corruptas', async () => {
    let attempts = 0;
    const t = new VirtualSerialTransport(() => {
      attempts += 1;
      return attempts === 1
        ? '{"ok":true,"networks":[{"ssid":"TeleCentro Wifi","�...":-90,"secured":false}]'
        : '{"ok":true,"networks":[{"ssid":"TeleCentro Wifi","rssi":-90,"secured":false}]}';
    });
    await t.connect();

    await expect(sendCommand(t, { cmd: 'get_wifi_scan_results', offset: 40, limit: 10 }))
      .resolves.toEqual({ ok: true, networks: [{ ssid: 'TeleCentro Wifi', rssi: -90, secured: false }] });
  });

  it('registra líneas enviadas y recibidas con el identificador de solicitud', async () => {
    const t = new VirtualSerialTransport(() => ['ets boot', '{"ok":true,"pong":true}']);
    const traffic: Array<[string, string]> = [];
    t.onTraffic((direction, line) => traffic.push([direction, line]));
    await t.connect();

    await sendCommand(t, { cmd: 'ping' });

    expect(traffic).toHaveLength(3);
    expect(traffic[0][0]).toBe('sent');
    expect(JSON.parse(traffic[0][1])).toMatchObject({ cmd: 'ping', requestId: expect.any(Number) });
    expect(traffic[1]).toEqual(['received', 'ets boot']);
    expect(traffic[2][0]).toBe('received');
    expect(JSON.parse(traffic[2][1])).toMatchObject({ ok: true, pong: true, requestId: expect.any(Number) });
  });

  it('ignora respuestas tardías de otros comandos usando requestId', async () => {
    const t = new VirtualSerialTransport((line) => {
      const { requestId } = JSON.parse(line) as { requestId: number };
      return [
        JSON.stringify({ ok: true, pong: false, requestId: requestId - 1 }),
        JSON.stringify({ ok: true, pong: true }),
      ];
    });
    await t.connect();

    await expect(sendCommand(t, { cmd: 'ping' }, 100, true)).resolves.toEqual({
      ok: true,
      pong: true,
    });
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

describe('VirtualDevice command coverage', () => {
  it('reports device status and only accepts a board profile from the same chip family', async () => {
    const device = createVirtualDevice('esp32-c3-devkitm-1-v1-mini-1');

    await expect(sendVirtualCommand(device, { cmd: 'get_status' })).resolves.toMatchObject({
      ok: true,
      fw: '0.0.9',
      chipFamily: 'ESP32-C3',
      boardProfileId: 'esp32-c3-devkitm-1-v1-mini-1',
      configLoaded: false,
      storageReady: true,
      safeMode: true,
    });
    await expect(sendVirtualCommand(device, {
      cmd: 'set_board_profile',
      boardProfileId: 'esp32-s3-devkitc-1-v1-1-n16r8',
    })).resolves.toMatchObject({ ok: false, error: 'board_profile_mismatch' });
    await expect(sendVirtualCommand(device, { cmd: 'get_status' })).resolves.toMatchObject({
      boardProfileId: 'esp32-c3-devkitm-1-v1-mini-1',
    });
    await expect(sendVirtualCommand(device, {
      cmd: 'set_board_profile',
      boardProfileId: 'esp32-c3-devkitm-1-v1-mini-1',
    })).resolves.toMatchObject({ ok: true, boardProfileId: 'esp32-c3-devkitm-1-v1-mini-1' });
  });

  it('reads sensors and reflects manual and timed actuator commands', async () => {
    const device = createVirtualDevice();
    const config = {
      schemaVersion: '1.0',
      device: { name: 'Proyecto', wifi: { enabled: false, ssid: '', password: '' } },
      peripherals: [
        { id: 'button', name: 'Botón', type: 'button', role: 'sensor', pins: { signal: 26 }, config: {} },
        { id: 'distance', name: 'Distancia', type: 'ultrasonic', role: 'sensor', pins: { trig: 18, echo: 19 }, config: {} },
        { id: 'light', name: 'Luz', type: 'potentiometer', role: 'sensor', pins: { signal: 32 }, config: {} },
        { id: 'led', name: 'LED', type: 'led', role: 'actuator', pins: { signal: 25 }, config: {} },
        { id: 'servo', name: 'Servo', type: 'servo', role: 'actuator', pins: { signal: 27 }, config: {} },
        { id: 'buzzer', name: 'Zumbador', type: 'buzzer', role: 'actuator', pins: { signal: 14 }, config: {} },
      ],
      automations: [],
    };

    await expect(sendVirtualCommand(device, { cmd: 'set_config', config })).resolves.toMatchObject({ ok: true });
    await expect(sendVirtualCommand(device, { cmd: 'read_sensor', id: 'distance' })).resolves.toMatchObject({
      ok: true,
      id: 'distance',
      value: 24.5,
      unit: 'cm',
    });
    await expect(sendVirtualCommand(device, { cmd: 'read_sensor', id: 'light' })).resolves.toMatchObject({
      ok: true,
      id: 'light',
      value: 2048,
      unit: 'raw',
    });

    await sendVirtualCommand(device, { cmd: 'set_actuator_state', id: 'led', value: true });
    await sendVirtualCommand(device, { cmd: 'set_actuator_state', id: 'servo', value: 135 });
    await expect(sendVirtualCommand(device, { cmd: 'get_runtime_state' })).resolves.toMatchObject({
      components: { led: true, servo: 135 },
    });

    await sendVirtualCommand(device, { cmd: 'test_actuator', id: 'servo', value: 45 });
    await sendVirtualCommand(device, { cmd: 'test_actuator', id: 'buzzer', value: true });
    await expect(sendVirtualCommand(device, { cmd: 'get_runtime_state' })).resolves.toMatchObject({
      components: { servo: 45, buzzer: true },
    });
    await sendVirtualCommand(device, { cmd: 'safe_mode', enabled: true });
    await expect(sendVirtualCommand(device, { cmd: 'get_runtime_state' })).resolves.toMatchObject({
      components: { servo: 90, buzzer: false },
    });
  });

  it('handles control leases and serial pairing commands', async () => {
    const device = createVirtualDevice();

    await expect(sendVirtualCommand(device, { cmd: 'get_pairing_code' })).resolves.toMatchObject({
      ok: true,
      pairingCode: '0123456789abcdef0123456789abcdef',
    });

    await expect(sendVirtualCommand(device, { cmd: 'claim_control' })).resolves.toMatchObject({
      ok: true,
      leaseMs: 30_000,
    });
    await expect(sendVirtualCommand(device, { cmd: 'heartbeat' })).resolves.toEqual({ ok: true });
    await expect(sendVirtualCommand(device, { cmd: 'release_control' })).resolves.toEqual({ ok: true });
    await expect(sendVirtualCommand(device, { cmd: 'heartbeat' })).resolves.toMatchObject({
      ok: false,
      error: 'control_lease_expired',
    });
  });

  it('requires explicit confirmation and refuses to format available storage', async () => {
    const device = createVirtualDevice();

    await expect(sendVirtualCommand(device, { cmd: 'format_storage' })).resolves.toMatchObject({
      ok: false,
      error: 'invalid_config',
    });
    await expect(sendVirtualCommand(device, { cmd: 'format_storage', confirm: true })).resolves.toMatchObject({
      ok: false,
      error: 'format_not_required',
    });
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

  describe('VirtualDevice automation execution', () => {
    it('runs matching rules with AND conditions, ordered delay actions, and DHT melodies', async () => {
      const device = createVirtualDevice();
      const config = {
        schemaVersion: '1.0',
        device: { name: 'Proyecto', wifi: { enabled: false, ssid: '', password: '' } },
        peripherals: [
          { id: 'button', name: 'Botón', type: 'button', role: 'sensor', pins: { signal: 26 }, config: {} },
          { id: 'dht', name: 'DHT11', type: 'dht11', role: 'sensor', pins: { signal: 33 }, config: {} },
          { id: 'led', name: 'LED', type: 'led', role: 'actuator', pins: { signal: 25 }, config: {} },
          { id: 'servo', name: 'Servo', type: 'servo', role: 'actuator', pins: { signal: 27 }, config: {} },
          { id: 'buzzer', name: 'Zumbador', type: 'buzzer', role: 'actuator', pins: { signal: 14 }, config: {} },
          { id: 'passive', name: 'Pasivo', type: 'passive_buzzer', role: 'actuator', pins: { signal: 13 }, config: {} },
        ],
        automations: [
          {
            id: 'button_rule',
            name: 'Botón y humedad',
            enabled: true,
            authoringMode: 'form',
            trigger: { kind: 'reading_changed', sourceId: 'button', op: 'eq', value: true },
            conditions: [
              { kind: 'state_eq', sourceId: 'button', value: true },
              { kind: 'reading_compare', sourceId: 'dht', sourceField: 'humidityPct', op: 'gte', value: 40 },
            ],
            actions: [
              { type: 'set_led', targetId: 'led', state: true },
              { type: 'delay', durationMs: 20 },
              { type: 'set_servo', targetId: 'servo', angle: 45 },
              { type: 'set_buzzer', targetId: 'buzzer', state: true, durationMs: 50 },
            ],
            cooldownMs: 0,
          },
          {
            id: 'temperature_rule',
            name: 'Temperatura alta',
            enabled: true,
            authoringMode: 'form',
            trigger: { kind: 'reading_changed', sourceId: 'dht', sourceField: 'temperatureC', op: 'gt', value: 25 },
            conditions: [],
            actions: [{ type: 'play_melody', targetId: 'passive', rtttl: 'Escala:d=4,o=5,b=120:c,p,g' }],
            cooldownMs: 0,
          },
        ],
      };

      expect((await sendVirtualCommand(device, { cmd: 'set_config', config })).ok).toBe(true);
      const started = await device(JSON.stringify({ cmd: 'safe_mode', enabled: false }));
      expect(Array.isArray(started)).toBe(true);
      device.setButtonPressed(true);

      const immediateState = await sendVirtualCommand(device, { cmd: 'get_runtime_state' });
      expect(immediateState.components).toMatchObject({ led: true, servo: 90 });
      await new Promise((resolve) => setTimeout(resolve, 35));
      const orderedState = await sendVirtualCommand(device, { cmd: 'get_runtime_state' });
      expect(orderedState.components).toMatchObject({ led: true, servo: 45, buzzer: true });

      device.setSensorValue('dht', { temperatureC: 30, humidityPct: 45 });
      const melodyState = await sendVirtualCommand(device, { cmd: 'get_runtime_state' });
      expect(melodyState.components).toMatchObject({ passive: true });

      await new Promise((resolve) => setTimeout(resolve, 60));
      const expiredBuzzerState = await sendVirtualCommand(device, { cmd: 'get_runtime_state' });
      expect(expiredBuzzerState.components).toMatchObject({ buzzer: false });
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
