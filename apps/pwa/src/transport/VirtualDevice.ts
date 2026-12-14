import {
  DEFAULT_BOARD_PROFILE_ID,
  getBoardProfile,
  validateConfig,
  type BoardProfileId,
  type Config,
} from '@aulabot/schema';
import { sha256Hex } from '../projects/hash';

export interface VirtualDeviceHandler {
  (line: string): Promise<string>;
  setButtonPressed(pressed: boolean): void;
}

export function createVirtualDevice(boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID): VirtualDeviceHandler {
  let config: Config | undefined;
  let configHash: string | undefined;
  let storageReady = true;
  let safeMode = true;
  let ledOn = false;
  let buttonPressed = false;

  const handle = async (line: string): Promise<string> => {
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
          fw: '0.0.2',
          schemaVersion: '1.0',
          chipFamily: getBoardProfile(boardProfileId).family,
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
        return JSON.stringify({ ok: true, configLoaded: Boolean(config), configHash: configHash ?? null });
      case 'get_runtime_state':
        if (!config) return JSON.stringify({ ok: false, error: 'invalid_config' });
        return JSON.stringify({ ok: true, buttonPressed, ledOn });
      case 'format_storage':
        if (request.confirm !== true) return JSON.stringify({ ok: false, error: 'invalid_config' });
        if (storageReady || config) return JSON.stringify({ ok: false, error: 'format_not_required' });
        storageReady = true;
        return JSON.stringify({ ok: true });
      case 'set_config': {
        if (!storageReady) return JSON.stringify({ ok: false, error: 'storage_error' });
        const validation = validateConfig(request.config, boardProfileId);
        if (!validation.ok) return JSON.stringify({ ok: false, error: 'invalid_config' });
        if (
          validation.config.peripherals.filter((item) => item.type === 'button').length !== 1 ||
          validation.config.peripherals.filter((item) => item.type === 'led').length !== 1 ||
          validation.config.automations.length > 1
        ) {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        config = validation.config;
        const serialized = JSON.stringify(config);
        configHash = await sha256Hex(serialized);
        safeMode = true;
        ledOn = false;
        return JSON.stringify({ ok: true, configHash });
      }
      case 'safe_mode':
        if (typeof request.enabled !== 'boolean') return JSON.stringify({ ok: false, error: 'invalid_config' });
        safeMode = request.enabled;
        if (safeMode) ledOn = false;
        return JSON.stringify({ ok: true });
      case 'test_actuator': {
        if (!config || typeof request.id !== 'string' || typeof request.value !== 'boolean') {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        if (!config.peripherals.some((item) => item.id === request.id && item.type === 'led')) {
          return JSON.stringify({ ok: false, error: 'unknown_id' });
        }
        ledOn = request.value;
        return JSON.stringify({ ok: true });
      }
      case 'read_sensor': {
        if (!config || typeof request.id !== 'string') {
          return JSON.stringify({ ok: false, error: 'invalid_config' });
        }
        if (!config.peripherals.some((item) => item.id === request.id && item.type === 'button')) {
          return JSON.stringify({ ok: false, error: 'unknown_id' });
        }
        return JSON.stringify({ ok: true, id: request.id, value: buttonPressed });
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
    }
  };
  return handle;
}
