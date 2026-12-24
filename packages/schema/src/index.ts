import { z } from 'zod';
import {
  MAX_RTTTL_CHARS,
  parseRtttlMelody,
} from './rtttl';

export {
  MAX_RTTTL_CHARS,
  MAX_RTTTL_DURATION_MS,
  MAX_RTTTL_NOTES,
  parseRtttlMelody,
} from './rtttl';
export type { RtttlNote } from './rtttl';
export {
  BUSY_SCOPES,
  COMMANDS,
  FIRMWARE_VERSION,
  PROTOCOL_VERSION,
  busyInfo,
  commandPolicy,
  isBootEvent,
} from './protocol';
export type { BootEvent, BusyInfo, BusyScope, CommandName, CommandPolicy } from './protocol';
import {
  DEFAULT_BOARD_PROFILE_ID,
  getBoardProfile,
  type BoardProfileId,
} from './boardProfiles';

export {
  BOARD_PROFILES,
  CHIP_FAMILIES,
  DEFAULT_BOARD_PROFILE_ID,
  getBoardProfile,
  getBoardProfileForFamily,
  isBoardProfileId,
  isChipFamily,
} from './boardProfiles';
export type { BoardHeader, BoardHeaderPin, BoardProfile, BoardProfileId, ChipFamily } from './boardProfiles';

export const SCHEMA_VERSION = '1.0';
export const MAX_PERIPHERALS = 20;
export const MAX_AUTOMATIONS = 30;
export const MAX_SENSOR_PERIOD_MS = 60_000;

// Reglas de pines del ESP32 clásico (ver docs/protocol-and-schema.md)
export const FORBIDDEN_PINS = [6, 7, 8, 9, 10, 11] as const;
export const STRAPPING_PINS = [0, 2, 5, 12, 15] as const;
export const INPUT_ONLY_PINS = [34, 35, 36, 37, 38, 39] as const;
const MAX_GPIO = 48;

export type PinIssue = 'out_of_range' | 'not_available' | 'forbidden' | 'input_only' | 'strapping' | 'not_analog';

export function checkPin(
  pin: number,
  direction: 'input' | 'output',
  boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID,
): PinIssue | null {
  if (!Number.isInteger(pin) || pin < 0 || pin > MAX_GPIO) return 'out_of_range';
  const profile = getBoardProfile(boardProfileId);
  if (!profile.headers.some((header) => header.pins.some((headerPin) => headerPin.gpio === pin))) {
    return 'not_available';
  }
  if (profile.forbiddenPins.includes(pin)) return 'forbidden';
  if (direction === 'output' && profile.inputOnlyPins.includes(pin)) return 'input_only';
  if (profile.strappingPins.includes(pin)) return 'strapping';
  return null;
}

export function isAnalogInputPin(pin: number, boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID): boolean {
  const profile = getBoardProfile(boardProfileId);
  const issue = checkPin(pin, 'input', boardProfileId);
  return profile.adcPins.includes(pin) && (issue === null || issue === 'strapping');
}

const id = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, 'id inválido');
const pin = z.number().int().min(0).max(MAX_GPIO);
const peripheralType = z.enum([
  'led',
  'button',
  'servo',
  'ultrasonic',
  'dht',
  'dht11',
  'buzzer',
  'passive_buzzer',
  'potentiometer',
  'photoresistor',
  'i2c_display',
]);

export const peripheralSchema = z.object({
  id,
  name: z.string().min(1).max(40),
  type: peripheralType,
  role: z.enum(['sensor', 'actuator']),
  pins: z.record(z.string(), pin),
  config: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).default({}),
});

const op = z.enum(['lt', 'lte', 'gt', 'gte', 'eq', 'neq']);
const readingChangedTrigger = z.union([
  z.object({
    kind: z.literal('reading_changed'),
    sourceId: id,
    sourceField: z.enum(['temperatureC', 'humidityPct']).optional(),
    op,
    value: z.number(),
  }),
  z.object({
    kind: z.literal('reading_changed'),
    sourceId: id,
    sourceField: z.enum(['temperatureC', 'humidityPct']).optional(),
    op: z.enum(['eq', 'neq']),
    value: z.boolean(),
  }),
]);

const readingCondition = z.object({
  kind: z.literal('reading_compare'),
  sourceId: id,
  sourceField: z.enum(['temperatureC', 'humidityPct']).optional(),
  op,
  value: z.union([z.boolean(), z.number()]),
});

const melodyText = z.string().max(MAX_RTTTL_CHARS).superRefine((value, context) => {
  try {
    parseRtttlMelody(value);
  } catch {
    context.addIssue({ code: 'custom', message: 'Formato RTTTL inválido o fuera de los límites.' });
  }
});

export const automationSchema = z.object({
  id,
  name: z.string().min(1).max(60),
  enabled: z.boolean(),
  authoringMode: z.enum(['form', 'blocks', 'code']),
  trigger: readingChangedTrigger,
  conditions: z
    .array(z.union([
      z.object({ kind: z.literal('state_eq'), sourceId: id, value: z.union([z.boolean(), z.number()]) }),
      readingCondition,
    ]))
    .default([]),
  actions: z
    .array(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('set_led'), targetId: id, state: z.boolean() }),
        z.object({ type: z.literal('toggle_led'), targetId: id }),
        z.object({ type: z.literal('set_servo'), targetId: id, angle: z.number().min(0).max(180) }),
        z.object({
          type: z.literal('set_buzzer'),
          targetId: id,
          state: z.boolean(),
          durationMs: z.number().int().min(50).max(5000).optional(),
        }),
        z.object({ type: z.literal('play_melody'), targetId: id, rtttl: melodyText }),
        z.object({ type: z.literal('delay'), durationMs: z.number().int().min(0).max(60000) }),
      ]),
    )
    .min(1),
  cooldownMs: z.number().int().min(0).default(0),
});

const wifiSchema = z.object({
  enabled: z.boolean(),
  ssid: z.string().max(32),
  password: z.string().max(64),
}).superRefine((wifi, context) => {
  if (wifi.enabled && !wifi.ssid.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['ssid'], message: 'El SSID es obligatorio con Wi-Fi habilitado.' });
  }
  if (new TextEncoder().encode(wifi.ssid).length > 32) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['ssid'], message: 'El SSID no puede superar 32 bytes UTF-8.' });
  }
  const passwordBytes = new TextEncoder().encode(wifi.password).length;
  if (passwordBytes > 64 || (passwordBytes > 0 && passwordBytes < 8)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message: 'La contraseña Wi-Fi debe tener entre 8 y 64 bytes UTF-8.' });
  }
});

export const configSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  device: z.object({
    name: z.string().min(1).max(32),
    wifi: wifiSchema,
  }),
  peripherals: z.array(peripheralSchema).max(MAX_PERIPHERALS),
  automations: z.array(automationSchema).max(MAX_AUTOMATIONS),
});

export type Config = z.infer<typeof configSchema>;
export type Peripheral = z.infer<typeof peripheralSchema>;
export type Automation = z.infer<typeof automationSchema>;

export interface ValidationIssue {
  path: string;
  message: string;
}

/** Valida estructura, ids únicos, referencias cruzadas y pines seguros. */
export function validateConfig(
  input: unknown,
  boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID,
): { ok: true; config: Config } | { ok: false; issues: ValidationIssue[] } {
  const parsed = configSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  }
  const config = parsed.data;
  const issues: ValidationIssue[] = [];
  const ids = new Set<string>();
  const usedPins = new Map<number, string>();
  const peripheralsById = new Map(config.peripherals.map((peripheral) => [peripheral.id, peripheral]));

  config.peripherals.forEach((p, i) => {
    if (ids.has(p.id)) issues.push({ path: `peripherals.${i}.id`, message: `id duplicado: ${p.id}` });
    ids.add(p.id);
    const requiredPins = p.type === 'ultrasonic'
      ? ['trig', 'echo']
      : ['signal'];
    const isAnalog = p.type === 'potentiometer' || p.type === 'photoresistor';
    const expectedRole = p.type === 'led' || p.type === 'servo' ||
      p.type === 'buzzer' || p.type === 'passive_buzzer'
      ? 'actuator'
      : 'sensor';
    if (p.role !== expectedRole) {
      issues.push({ path: `peripherals.${i}.role`, message: `el tipo ${p.type} requiere rol ${expectedRole}` });
    }
    if (Object.keys(p.pins).length !== requiredPins.length ||
        requiredPins.some((name) => !(name in p.pins))) {
      issues.push({ path: `peripherals.${i}.pins`, message: `el tipo ${p.type} requiere los pines ${requiredPins.join(', ')}` });
    }
    for (const [name, value] of Object.entries(p.pins)) {
      const direction = name === 'trig' || expectedRole === 'actuator' ||
        p.type === 'dht' || p.type === 'dht11' ? 'output' : 'input';
      const issue = checkPin(value, direction, boardProfileId);
      if (issue && issue !== 'strapping') {
        issues.push({ path: `peripherals.${i}.pins.${name}`, message: `pin ${value} no permitido (${issue})` });
      }
      if (isAnalog && name === 'signal' && !isAnalogInputPin(value, boardProfileId)) {
        issues.push({ path: `peripherals.${i}.pins.${name}`, message: `GPIO${value} no admite ADC1 en ${getBoardProfile(boardProfileId).name}` });
      }
      const owner = usedPins.get(value);
      if (owner) issues.push({ path: `peripherals.${i}.pins.${name}`, message: `pin ${value} ya usado por ${owner}` });
      usedPins.set(value, p.id);
    }
  });
  const pwmUsers = config.peripherals.filter((p) =>
    p.type === 'servo' || p.type === 'buzzer' || p.type === 'passive_buzzer',
  ).length;
  const pwmLimit = getBoardProfile(boardProfileId).pwmChannels;
  if (pwmUsers > pwmLimit) {
    issues.push({ path: 'peripherals', message: `${pwmUsers} actuadores PWM superan los ${pwmLimit} canales de ${getBoardProfile(boardProfileId).name}` });
  }

  config.automations.forEach((a, i) => {
    const refs: string[] = [];
    if (a.trigger.kind === 'reading_changed') {
      refs.push(a.trigger.sourceId);
      const source = peripheralsById.get(a.trigger.sourceId);
      if (source && source.role !== 'sensor') {
        issues.push({ path: `automations.${i}.trigger.sourceId`, message: 'El trigger debe referenciar un sensor' });
      }
      if (source && typeof a.trigger.value === 'boolean' && source.type !== 'button') {
        issues.push({ path: `automations.${i}.trigger.value`, message: 'Los valores booleanos requieren un botón' });
      }
    }
    if (a.trigger.kind === 'reading_changed') {
      const source = peripheralsById.get(a.trigger.sourceId);
      const isDht = source?.type === 'dht' || source?.type === 'dht11';
      if (source && (
        (isDht && a.trigger.sourceField !== 'temperatureC' &&
          a.trigger.sourceField !== 'humidityPct') ||
        (!isDht && a.trigger.sourceField !== undefined)
      )) {
        issues.push({
          path: `automations.${i}.trigger.sourceField`,
          message: 'Seleccioná una medición válida para este componente.',
        });
      }
    }
    a.conditions.forEach((c, conditionIndex) => {
      refs.push(c.sourceId);
      const source = peripheralsById.get(c.sourceId);
      if (source && source.role !== 'sensor') {
        issues.push({
          path: `automations.${i}.conditions.${conditionIndex}.sourceId`,
          message: 'Las condiciones deben referirse a sensores del proyecto.',
        });
      }
      if (source && c.kind === 'reading_compare') {
        const isDht = source.type === 'dht' || source.type === 'dht11';
        if (
          (isDht && c.sourceField !== 'temperatureC' && c.sourceField !== 'humidityPct') ||
          (!isDht && c.sourceField !== undefined)
        ) {
          issues.push({
            path: `automations.${i}.conditions.${conditionIndex}.sourceField`,
            message: 'Seleccioná una medición válida para este componente.',
          });
        }
        const validValue = source.type === 'button'
          ? typeof c.value === 'boolean' && (c.op === 'eq' || c.op === 'neq')
          : typeof c.value === 'number';
        if (!validValue) {
          issues.push({
            path: `automations.${i}.conditions.${conditionIndex}`,
            message: 'El tipo de comparación debe coincidir con la lectura del sensor.',
          });
        }
      }
    });
    a.actions.forEach((act, actionIndex) => {
      if (act.type === 'delay' || act.type === 'toggle_led') return;
      const target = peripheralsById.get(act.targetId);
      const validTarget = act.type === 'set_led'
        ? target?.type === 'led'
        : act.type === 'set_servo'
          ? target?.type === 'servo'
          : act.type === 'play_melody'
            ? target?.type === 'passive_buzzer'
            : target?.type === 'buzzer' || target?.type === 'passive_buzzer';
      if (target && !validTarget) {
        issues.push({
          path: `automations.${i}.actions.${actionIndex}.targetId`,
          message: 'El tipo de componente no es compatible con esta acción.',
        });
      }
    });
    a.actions.forEach((act, actionIndex) => {
      if (!('targetId' in act)) return;
      refs.push(act.targetId);
      if (act.type === 'toggle_led') {
        const target = peripheralsById.get(act.targetId);
        if (target && (target.type !== 'led' || target.role !== 'actuator')) {
          issues.push({
            path: `automations.${i}.actions.${actionIndex}.targetId`,
            message: 'toggle_led requiere un periférico led con rol actuator',
          });
        }
      }
    });
    for (const ref of refs) {
      if (!ids.has(ref)) issues.push({ path: `automations.${i}`, message: `referencia a periférico inexistente: ${ref}` });
    }
  });

  return issues.length ? { ok: false, issues } : { ok: true, config };
}
