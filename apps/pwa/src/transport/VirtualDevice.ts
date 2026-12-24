import {
  DEFAULT_BOARD_PROFILE_ID,
  FIRMWARE_VERSION,
  PROTOCOL_VERSION,
  getBoardProfile,
  isBoardProfileId,
  parseRtttlMelody,
  validateConfig,
  type Automation,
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

function randomBootId(): string {
  return Array.from({ length: 16 }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join('');
}

export interface VirtualDeviceHandler {
  (line: string): Promise<string | string[]>;
  expireControlLease(): void;
  /** Simula que otro controlador (p. ej. Wi-Fi) tiene la concesión. */
  occupyControl(owner: string): void;
  /** Simula un reinicio (p. ej. brownout): pierde la concesión y devuelve el evento de arranque. */
  reboot(resetReason?: string): string;
  setButtonPressed(pressed: boolean): void;
  setSensorValue(id: string, value: unknown): void;
}

export function createVirtualDevice(boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID): VirtualDeviceHandler {
  let activeBoardProfileId = boardProfileId;
  let config: Config | undefined;
  let configHash: string | undefined;
  let wifiConfig: Config['device']['wifi'] = { enabled: false, ssid: '', password: '' };
  let pairingCode = '0123456789abcdef0123456789abcdef';
  let controlOwner = '';
  let bootId = randomBootId();
  let resetReason = 'power_on';
  let powerProtection = false;
  let controlExpiresAt = 0;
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
  const sensorOverrides = new Map<string, unknown>();
  const lastAutomationRun = new Map<string, number>();
  const buzzerTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const servoTestTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let actuatorValues: Record<string, boolean> = {};
  let servoAngles: Record<string, number> = {};
  const sensorValues = (): Record<string, unknown> => Object.fromEntries((config?.peripherals ?? [])
    .filter((item) => ['button', 'ultrasonic', 'dht', 'dht11', 'potentiometer', 'photoresistor'].includes(item.type))
    .map((item) => [
      item.id,
      item.type === 'button'
        ? buttonPressed
        : sensorOverrides.has(item.id)
          ? sensorOverrides.get(item.id)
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
  const getSensorReading = (sourceId: string, sourceField?: string): unknown => {
    const reading = sensorValues()[sourceId];
    return sourceField && typeof reading === 'object' && reading !== null
      ? (reading as Record<string, unknown>)[sourceField]
      : reading;
  };
  const compareReading = (
    actual: unknown,
    op: 'lt' | 'lte' | 'gt' | 'gte' | 'eq' | 'neq',
    expected: number | boolean,
  ): boolean => {
    if (typeof expected === 'boolean') return op === 'eq' ? actual === expected : op === 'neq' && actual !== expected;
    if (typeof actual !== 'number') return false;
    if (op === 'lt') return actual < expected;
    if (op === 'lte') return actual <= expected;
    if (op === 'gt') return actual > expected;
    if (op === 'gte') return actual >= expected;
    if (op === 'eq') return actual === expected;
    return actual !== expected;
  };
  const conditionsMatch = (automation: Automation): boolean => automation.conditions.every((condition) => {
    if (condition.kind === 'state_eq') {
      return getSensorReading(condition.sourceId) === condition.value;
    }
    return compareReading(
      getSensorReading(condition.sourceId, condition.sourceField),
      condition.op,
      condition.value,
    );
  });
  const cancelBuzzerTimer = (id: string): void => {
    const timer = buzzerTimers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    buzzerTimers.delete(id);
  };
  const cancelServoTestTimer = (id: string): void => {
    const timer = servoTestTimers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    servoTestTimers.delete(id);
  };
  const updateLedState = (id: string, value: boolean): void => {
    actuatorValues[id] = value;
    if (config?.peripherals.find((item) => item.type === 'led')?.id === id) ledOn = value;
  };
  const setBuzzerOutput = (id: string, durationMs?: number): void => {
    cancelBuzzerTimer(id);
    actuatorValues[id] = true;
    if (durationMs === undefined) return;
    buzzerTimers.set(id, setTimeout(() => {
      actuatorValues[id] = false;
      buzzerTimers.delete(id);
    }, durationMs));
  };
  const runActions = async (automation: Automation): Promise<void> => {
    for (const action of automation.actions) {
      if (safeMode) return;
      if (action.type === 'delay') {
        await new Promise<void>((resolve) => setTimeout(resolve, action.durationMs));
      } else if (action.type === 'set_led') {
        updateLedState(action.targetId, action.state);
      } else if (action.type === 'toggle_led') {
        updateLedState(action.targetId, !actuatorValues[action.targetId]);
      } else if (action.type === 'set_servo') {
        servoAngles[action.targetId] = action.angle;
      } else if (action.type === 'set_buzzer') {
        if (action.state) setBuzzerOutput(action.targetId, action.durationMs);
        else {
          cancelBuzzerTimer(action.targetId);
          actuatorValues[action.targetId] = false;
        }
      } else if (action.type === 'play_melody') {
        const durationMs = parseRtttlMelody(action.rtttl).reduce((total, note) => total + note.durationMs, 0);
        setBuzzerOutput(action.targetId, durationMs);
      }
    }
  };
  const runMatchingAutomations = (sourceId: string): void => {
    if (safeMode || !config) return;
    const now = Date.now();
    for (const automation of config.automations) {
      if (!automation.enabled || automation.trigger.sourceId !== sourceId ||
          !compareReading(
            getSensorReading(automation.trigger.sourceId, automation.trigger.sourceField),
            automation.trigger.op,
            automation.trigger.value,
          ) || !conditionsMatch(automation)) continue;
      const lastRun = lastAutomationRun.get(automation.id);
      if (lastRun !== undefined && now - lastRun < automation.cooldownMs) continue;
      lastAutomationRun.set(automation.id, now);
      void runActions(automation);
    }
  };

  const respond = async (line: string): Promise<string | string[]> => {
    let request: Record<string, unknown>;
    try {
      request = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return JSON.stringify({ ok: false, error: 'bad_json' });
    }

    switch (request.cmd) {
      case 'claim_control': {
        if (Date.now() >= controlExpiresAt) controlOwner = '';
        const owner = 'serial';
        if (controlOwner && controlOwner !== owner && request.force !== true) {
          return JSON.stringify({
            ok: false,
            error: 'busy',
            scope: 'control',
            retryAfterMs: Math.max(0, controlExpiresAt - Date.now()),
          });
        }
        controlOwner = owner;
        controlExpiresAt = Date.now() + 30_000;
        return JSON.stringify({ ok: true, leaseMs: 30_000 });
      }
      case 'heartbeat':
        if (controlOwner !== 'serial' || Date.now() >= controlExpiresAt) {
          return JSON.stringify({ ok: false, error: 'control_lease_expired' });
        }
        controlExpiresAt = Date.now() + 30_000;
        return JSON.stringify({ ok: true });
      case 'release_control':
        if (controlOwner === 'serial') controlOwner = '';
        return JSON.stringify({ ok: true });
      case 'ping':
        return JSON.stringify({ ok: true, pong: true });
      case 'get_status':
        return JSON.stringify({
          ok: true,
          fw: FIRMWARE_VERSION,
          protocol: PROTOCOL_VERSION,
          bootId,
          schemaVersion: '1.0',
          chipFamily: getBoardProfile(activeBoardProfileId).family,
          boardProfileId: activeBoardProfileId,
          boardProfileStored,
          configLoaded: Boolean(config),
          storageReady,
          safeMode,
          resetReason,
          powerProtection,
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
      case 'get_pairing_code':
        return JSON.stringify({ ok: true, pairingCode });
      case 'start_wifi_scan':
        if (wifiScanStatus === 'scanning') {
          return JSON.stringify({ ok: false, error: 'busy', scope: 'wifi_scan', retryAfterMs: 1000 });
        }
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
        sensorOverrides.clear();
        lastAutomationRun.clear();
        for (const id of buzzerTimers.keys()) cancelBuzzerTimer(id);
        for (const id of servoTestTimers.keys()) cancelServoTestTimer(id);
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
        if (!pairingCode) pairingCode = '0123456789abcdef0123456789abcdef';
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
          for (const id of buzzerTimers.keys()) cancelBuzzerTimer(id);
          for (const id of servoTestTimers.keys()) cancelServoTestTimer(id);
        }
        return safeMode
          ? JSON.stringify({ ok: true })
          : [sensorEvent(), JSON.stringify({ ok: true })];
      case 'set_actuator_state': {
        if (!config || typeof request.id !== 'string') {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        if (!safeMode) return JSON.stringify({ ok: false, error: 'busy', scope: 'automation' });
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
          cancelServoTestTimer(peripheral.id);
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
        if (safeMode !== true) return JSON.stringify({ ok: false, error: 'busy', scope: 'automation' });
        if (peripheral.type === 'led' && typeof request.value === 'boolean') {
          actuatorValues[peripheral.id] = request.value;
          const firstLed = config.peripherals.find((item) => item.type === 'led');
          if (firstLed?.id === peripheral.id) ledOn = request.value;
        }
        else if (peripheral.type === 'servo' && typeof request.value === 'number' &&
                 Number.isInteger(request.value) && request.value >= 0 && request.value <= 180) {
          cancelServoTestTimer(peripheral.id);
          servoAngles[peripheral.id] = request.value;
          const timer = setTimeout(() => {
            if (servoTestTimers.get(peripheral.id) !== timer) return;
            servoAngles[peripheral.id] = 90;
            servoTestTimers.delete(peripheral.id);
          }, 1000);
          servoTestTimers.set(peripheral.id, timer);
          return JSON.stringify({ ok: true, angle: request.value });
        } else if ((peripheral.type === 'buzzer' || peripheral.type === 'passive_buzzer') && typeof request.value === 'boolean') {
          if (request.value) setBuzzerOutput(peripheral.id, 180);
          else {
            cancelBuzzerTimer(peripheral.id);
            actuatorValues[peripheral.id] = false;
          }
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
        const sensor = config?.peripherals.find((item) => item.id === request.id);
        const unit = sensor?.type === 'ultrasonic'
          ? 'cm'
          : ['potentiometer', 'photoresistor'].includes(sensor?.type ?? '')
            ? 'raw'
            : undefined;
        return JSON.stringify({
          ok: true,
          id: request.id,
          value: value.values[request.id],
          ...(unit ? { unit } : {}),
        });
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
  const handle = async (line: string): Promise<string | string[]> => {
    const reply = await respond(line);
    if (powerProtection && !Array.isArray(reply) && reply.startsWith('{"ok":true')) {
      const { cmd } = JSON.parse(line) as { cmd?: unknown };
      if (cmd === 'set_actuator_state' || cmd === 'test_actuator' || (cmd === 'safe_mode' && !safeMode)) {
        powerProtection = false;
      }
    }
    return reply;
  };
  handle.setButtonPressed = (pressed: boolean) => {
    const wasPressed = buttonPressed;
    buttonPressed = pressed;
    if (pressed !== wasPressed) {
      const button = config?.peripherals.find((item) => item.type === 'button');
      if (button) runMatchingAutomations(button.id);
    }
  };
  handle.setSensorValue = (id: string, value: unknown) => {
    const sensor = config?.peripherals.find((item) => item.id === id && item.role === 'sensor');
    if (!sensor || sensor.type === 'button') return;
    const previousValue = getSensorReading(id);
    sensorOverrides.set(id, value);
    if (JSON.stringify(previousValue) !== JSON.stringify(value)) runMatchingAutomations(id);
  };
  handle.expireControlLease = () => {
    controlOwner = '';
    controlExpiresAt = 0;
  };
  handle.occupyControl = (owner: string) => {
    controlOwner = owner;
    controlExpiresAt = Date.now() + 30_000;
  };
  handle.reboot = (reason = 'power_on') => {
    handle.expireControlLease();
    bootId = randomBootId();
    resetReason = reason;
    // Igual que el firmware: tras un brownout arranca pausado; si no, reanuda las automatizaciones.
    powerProtection = reason === 'brownout';
    safeMode = powerProtection;
    return JSON.stringify({
      event: 'boot',
      bootId,
      resetReason,
      fw: FIRMWARE_VERSION,
      protocol: PROTOCOL_VERSION,
      powerProtection,
    });
  };
  return handle;
}
