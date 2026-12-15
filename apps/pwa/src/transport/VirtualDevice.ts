import {
  DEFAULT_BOARD_PROFILE_ID,
  getBoardProfile,
  isBoardProfileId,
  validateConfig,
  type BoardProfileId,
  type Config,
} from '@aulabot/schema';
import { sha256Hex } from '../projects/hash';

function projectEquivalentConfig(config: Config): Config {
  return {
    ...config,
    device: {
      ...config.device,
      wifi: { enabled: false, ssid: '', password: '' },
    },
  };
}

export interface VirtualDeviceHandler {
  (line: string): Promise<string | string[]>;
  setButtonPressed(pressed: boolean): void;
}

export function createVirtualDevice(boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID): VirtualDeviceHandler {
  let activeBoardProfileId = boardProfileId;
  let config: Config | undefined;
  let configHash: string | undefined;
  let wifiConfig: Config['device']['wifi'] = { enabled: false, ssid: '', password: '' };
  let wifiStatus: 'disabled' | 'connecting' | 'connected' | 'disconnected' | 'error' = 'disabled';
  let wifiScanStatus: 'idle' | 'scanning' | 'complete' | 'error' = 'idle';
  const wifiNetworks = [
    { ssid: 'Aula abierta', rssi: -70, secured: false },
    { ssid: 'Red Aula', rssi: -52, secured: true },
    { ssid: 'Red laboratorio', rssi: -41, secured: true },
  ].sort((left, right) => right.rssi - left.rssi);
  let storageReady = true;
  let boardProfileStored = true;
  let safeMode = true;
  let ledOn = false;
  let buttonPressed = false;
  let actuatorValues: Record<string, boolean> = {};
  let servoAngles: Record<string, number> = {};
  const sensorValues = (): Record<string, unknown> => Object.fromEntries((config?.peripherals ?? [])
    .filter((item) => ['button', 'ultrasonic', 'dht', 'dht11', 'potentiometer', 'photoresistor'].includes(item.type))
    .map((item) => [
      item.id,
      item.type === 'button'
        ? buttonPressed
        : item.type === 'ultrasonic'
          ? 24.5
          : item.type === 'dht' || item.type === 'dht11'
            ? { temperatureC: 22, humidityPct: 45 }
            : 2048,
    ]));
  const componentValues = (): Record<string, unknown> => {
    const readings = sensorValues();
    return Object.fromEntries((config?.peripherals ?? []).map((item) => [
      item.id,
      item.type === 'servo'
        ? servoAngles[item.id] ?? 90
        : ['led', 'buzzer', 'passive_buzzer'].includes(item.type)
          ? actuatorValues[item.id] ?? false
          : readings[item.id] ?? null,
    ]));
  };
  const sensorEvent = (): string => JSON.stringify({
    event: 'sensors',
    values: sensorValues(),
  });

  const handle = async (line: string): Promise<string | string[]> => {
    let request: Record<string, unknown>;
    try {
      request = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return JSON.stringify({ ok: false, error: 'bad_json' });
    }

    switch (request.cmd) {
      case 'ping':
        return JSON.stringify({ ok: true, pong: true });
      case 'get_status':
        return JSON.stringify({
          ok: true,
          fw: '0.0.5',
          schemaVersion: '1.0',
          chipFamily: getBoardProfile(activeBoardProfileId).family,
          boardProfileId: activeBoardProfileId,
          boardProfileStored,
          configLoaded: Boolean(config),
          storageReady,
          safeMode,
          uptimeMs: 0,
        });
      case 'get_config':
        return config
          ? JSON.stringify({ ok: true, config })
          : JSON.stringify({ ok: false, error: 'invalid_config' });
      case 'get_config_hash':
        return JSON.stringify({
          ok: true,
          configLoaded: Boolean(config),
          configHash: configHash ?? null,
          projectConfigHash: config ? await sha256Hex(JSON.stringify(projectEquivalentConfig(config))) : null,
        });
      case 'get_runtime_state':
        if (!config) return JSON.stringify({ ok: false, error: 'invalid_config' });
        return JSON.stringify({ ok: true, buttonPressed, ledOn, components: componentValues() });
      case 'get_wifi_status':
        return JSON.stringify({
          ok: true,
          status: wifiStatus,
          enabled: wifiConfig.enabled,
          configuredSsid: wifiConfig.ssid,
          hasPassword: Boolean(wifiConfig.password),
          openNetwork: wifiConfig.enabled && !wifiConfig.password,
          ...(wifiStatus === 'connected' ? { ssid: wifiConfig.ssid, ip: '192.168.1.100' } : {}),
        });
      case 'start_wifi_scan':
        if (wifiScanStatus === 'scanning') return JSON.stringify({ ok: false, error: 'busy' });
        wifiScanStatus = 'complete';
        return JSON.stringify({ ok: true, status: 'scanning' });
      case 'get_wifi_scan_status':
        return JSON.stringify({ ok: true, status: wifiScanStatus, total: wifiNetworks.length });
      case 'get_wifi_scan_results': {
        if (wifiScanStatus !== 'complete') return JSON.stringify({ ok: false, error: 'wifi_scan_not_ready' });
        if (typeof request.offset !== 'number' || !Number.isInteger(request.offset) || request.offset < 0 ||
            typeof request.limit !== 'number' || !Number.isInteger(request.limit) ||
            request.limit < 1 || request.limit > 10 || request.offset > wifiNetworks.length) {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        return JSON.stringify({
          ok: true,
          offset: request.offset,
          total: wifiNetworks.length,
          networks: wifiNetworks.slice(request.offset, request.offset + request.limit),
        });
      }
      case 'format_storage':
        if (request.confirm !== true) return JSON.stringify({ ok: false, error: 'invalid_config' });
        if (storageReady || config) return JSON.stringify({ ok: false, error: 'format_not_required' });
        storageReady = true;
        boardProfileStored = false;
        return JSON.stringify({ ok: true });
      case 'set_board_profile': {
        if (!isBoardProfileId(request.boardProfileId)) {
          return JSON.stringify({ ok: false, error: 'board_profile_mismatch' });
        }
        if (getBoardProfile(request.boardProfileId).family !== getBoardProfile(activeBoardProfileId).family) {
          return JSON.stringify({ ok: false, error: 'board_profile_mismatch' });
        }
        if (!storageReady) return JSON.stringify({ ok: false, error: 'storage_error' });
        activeBoardProfileId = request.boardProfileId;
        boardProfileStored = true;
        return JSON.stringify({ ok: true, boardProfileId: activeBoardProfileId });
      }
      case 'set_config': {
        if (!storageReady) return JSON.stringify({ ok: false, error: 'storage_error' });
        const validation = validateConfig(request.config, activeBoardProfileId);
        if (!validation.ok) return JSON.stringify({ ok: false, error: 'invalid_config' });
        config = {
          ...validation.config,
          device: { ...validation.config.device, wifi: { ...wifiConfig } },
        };
        const serialized = JSON.stringify(config);
        configHash = await sha256Hex(serialized);
        safeMode = true;
        ledOn = false;
        actuatorValues = Object.fromEntries(config.peripherals
          .filter((item) => ['led', 'buzzer', 'passive_buzzer'].includes(item.type))
          .map((item) => [item.id, false]));
        servoAngles = Object.fromEntries(config.peripherals
          .filter((item) => item.type === 'servo')
          .map((item) => [item.id, 90]));
        return JSON.stringify({ ok: true, configHash });
      }
      case 'set_wifi_config': {
        if (!storageReady) return JSON.stringify({ ok: false, error: 'storage_error' });
        if (typeof request.ssid !== 'string' || typeof request.password !== 'string' ||
            typeof request.openNetwork !== 'boolean') {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        const ssid = request.ssid;
        let password = request.password;
        const ssidBytes = new TextEncoder().encode(ssid).length;
        const passwordBytes = new TextEncoder().encode(password).length;
        if (!ssid || ssidBytes > 32 || passwordBytes > 64) {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        if (request.openNetwork) {
          if (password) return JSON.stringify({ ok: false, error: 'invalid_config' });
          password = '';
        } else if (!password) {
          if (ssid !== wifiConfig.ssid || !wifiConfig.password) {
            return JSON.stringify({ ok: false, error: 'wifi_password_required' });
          }
          password = wifiConfig.password;
        } else if (passwordBytes < 8) {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        wifiConfig = { enabled: true, ssid, password };
        const baseConfig: Config = config ?? {
          schemaVersion: '1.0',
          device: { name: 'AulaBot', wifi: { enabled: false, ssid: '', password: '' } },
          peripherals: [],
          automations: [],
        };
        config = { ...baseConfig, device: { ...baseConfig.device, wifi: { ...wifiConfig } } };
        const serialized = JSON.stringify(config);
        configHash = await sha256Hex(serialized);
        wifiStatus = 'connected';
        return JSON.stringify({
          ok: true,
          configHash,
          projectConfigHash: await sha256Hex(JSON.stringify(projectEquivalentConfig(config))),
        });
      }
      case 'safe_mode':
        if (typeof request.enabled !== 'boolean') return JSON.stringify({ ok: false, error: 'invalid_config' });
        safeMode = request.enabled;
        if (safeMode) {
          ledOn = false;
          actuatorValues = Object.fromEntries(Object.keys(actuatorValues).map((id) => [id, false]));
          servoAngles = Object.fromEntries(Object.keys(servoAngles).map((id) => [id, 90]));
        }
        return safeMode
          ? JSON.stringify({ ok: true })
          : [sensorEvent(), JSON.stringify({ ok: true })];
      case 'set_actuator_state': {
        if (!config || typeof request.id !== 'string') {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        if (!safeMode) return JSON.stringify({ ok: false, error: 'busy' });
        const peripheral = config.peripherals.find((item) => item.id === request.id);
        if (!peripheral || !['led', 'servo'].includes(peripheral.type)) {
          return JSON.stringify({ ok: false, error: 'unknown_id' });
        }
        if (peripheral.type === 'led' && typeof request.value === 'boolean') {
          actuatorValues[peripheral.id] = request.value;
          const firstLed = config.peripherals.find((item) => item.type === 'led');
          if (firstLed?.id === peripheral.id) ledOn = request.value;
        } else if (peripheral.type === 'servo' && typeof request.value === 'number' &&
                   Number.isInteger(request.value) && request.value >= 0 && request.value <= 180) {
          servoAngles[peripheral.id] = request.value;
        } else return JSON.stringify({ ok: false, error: 'invalid_config' });
        return JSON.stringify({ ok: true });
      }
      case 'test_actuator': {
        if (!config || typeof request.id !== 'string') {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        const peripheral = config.peripherals.find((item) => item.id === request.id);
        if (!peripheral || !['led', 'servo', 'buzzer', 'passive_buzzer'].includes(peripheral.type)) {
          return JSON.stringify({ ok: false, error: 'unknown_id' });
        }
        if (safeMode !== true) return JSON.stringify({ ok: false, error: 'busy' });
        if (peripheral.type === 'led' && typeof request.value === 'boolean') {
          actuatorValues[peripheral.id] = request.value;
          const firstLed = config.peripherals.find((item) => item.type === 'led');
          if (firstLed?.id === peripheral.id) ledOn = request.value;
        }
        else if (peripheral.type === 'servo' && typeof request.value === 'number' && request.value >= 0 && request.value <= 180) {
          return JSON.stringify({ ok: true, angle: request.value });
        } else if ((peripheral.type === 'buzzer' || peripheral.type === 'passive_buzzer') && typeof request.value === 'boolean') {
          return JSON.stringify({ ok: true });
        } else return JSON.stringify({ ok: false, error: 'invalid_config' });
        return JSON.stringify({ ok: true });
      }
      case 'read_sensor': {
        if (!config || typeof request.id !== 'string') {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        const value = JSON.parse(sensorEvent()) as { values: Record<string, unknown> };
        if (!(request.id in value.values)) return JSON.stringify({ ok: false, error: 'unknown_id' });
        return JSON.stringify({ ok: true, id: request.id, value: value.values[request.id] });
      }
      case 'stream_sensors': {
        if (!config || typeof request.enabled !== 'boolean') return JSON.stringify({ ok: false, error: 'invalid_config' });
        if (request.enabled && typeof request.periodMs !== 'number') return JSON.stringify({ ok: false, error: 'invalid_config' });
        return request.enabled
          ? [sensorEvent(), JSON.stringify({ ok: true, enabled: true })]
          : JSON.stringify({ ok: true, enabled: false });
      }
      default:
        return JSON.stringify({ ok: false, error: 'unknown_cmd' });
    }
  };
  handle.setButtonPressed = (pressed: boolean) => {
    const wasPressed = buttonPressed;
    buttonPressed = pressed;
    if (
      pressed &&
      !wasPressed &&
      !safeMode &&
      config?.automations[0]?.enabled
    ) {
      ledOn = !ledOn;
      const firstLed = config.peripherals.find((item) => item.type === 'led');
      if (firstLed) actuatorValues[firstLed.id] = ledOn;
    }
  };
  return handle;
}
