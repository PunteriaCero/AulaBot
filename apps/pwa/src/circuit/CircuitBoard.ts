import {
  checkPin,
  getBoardProfile,
  type BoardHeaderPin,
  type BoardProfile,
  type BoardProfileId,
  type Config,
  type Peripheral,
} from '@aulabot/schema';
import type { CircuitEditorLayout, ProjectRecord } from '../projects/ProjectStore';

export type CircuitComponentType = Extract<
  Peripheral['type'],
  'button' | 'led' | 'servo' | 'ultrasonic' | 'dht' | 'dht11' | 'i2c_display' |
  'buzzer' | 'passive_buzzer' | 'potentiometer' | 'photoresistor'
>;
export interface SelectedCircuitWire {
  peripheralId: string;
  pinName: string;
}
export interface CircuitViewportOptions {
  zoom: number;
  fitToWidth: boolean;
}
export interface CircuitPosition {
  x: number;
  y: number;
}

export interface RuntimeDisplayState {
  available: boolean;
  buttonPressed: boolean;
  ledOn: boolean;
  sensorValues?: Record<string, unknown>;
  componentValues?: Record<string, unknown>;
}

export const EXTERNAL_SUPPLY_LIMIT_MA = 2000;
export const SG90_SOURCE_BUDGET_MA = 750;
export const HC_SR04_SOURCE_BUDGET_MA = 20;

export interface ExternalLoadEstimate {
  servoCount: number;
  ultrasonicCount: number;
  servoBudgetMa: number;
  ultrasonicBudgetMa: number;
  totalBudgetMa: number;
}

export function isExternalLoadAtOrAboveLimit(totalBudgetMa: number): boolean {
  return totalBudgetMa >= EXTERNAL_SUPPLY_LIMIT_MA;
}

export function estimateExternalLoad(peripherals: readonly Peripheral[]): ExternalLoadEstimate {
  const servoCount = peripherals.filter((item) => item.type === 'servo').length;
  const ultrasonicCount = peripherals.filter((item) => item.type === 'ultrasonic').length;
  const servoBudgetMa = servoCount * SG90_SOURCE_BUDGET_MA;
  const ultrasonicBudgetMa = ultrasonicCount * HC_SR04_SOURCE_BUDGET_MA;
  return {
    servoCount,
    ultrasonicCount,
    servoBudgetMa,
    ultrasonicBudgetMa,
    totalBudgetMa: servoBudgetMa + ultrasonicBudgetMa,
  };
}

const VIEW_WIDTH = 1200;
const MIN_VIEW_HEIGHT = 620;
const DEFAULT_POSITIONS: Partial<Record<CircuitComponentType, CircuitPosition>> = {
  button: { x: 820, y: 190 },
  led: { x: 820, y: 360 },
};

function componentPosition(
  layout: CircuitEditorLayout | undefined,
  peripheral: Peripheral,
  index: number,
  firstOfType: boolean,
): CircuitPosition {
  const legacyPosition = firstOfType && (peripheral.type === 'button' || peripheral.type === 'led')
    ? layout?.[peripheral.type]
    : undefined;
  return layout?.components?.[peripheral.id] ??
    legacyPosition ??
    (firstOfType ? DEFAULT_POSITIONS[peripheral.type] : undefined) ??
    { x: index % 2 === 0 ? 190 : 850, y: 130 + Math.floor(index / 2) * 148 };
}

function headerPinPosition(
  profile: BoardProfile,
  headerIndex: number,
  pinIndex: number,
): CircuitPosition {
  const maxRows = Math.max(...profile.headers.map((header) => header.pins.length));
  const spacing = Math.min(18.5, 350 / Math.max(1, maxRows - 1));
  return {
    x: headerIndex === 0 ? 360 : 640,
    y: 88 + pinIndex * spacing,
  };
}

function pinPosition(pin: number, profile: BoardProfile): CircuitPosition | undefined {
  for (let headerIndex = 0; headerIndex < profile.headers.length; headerIndex++) {
    const header = profile.headers[headerIndex];
    const pinIndex = header.pins.findIndex((headerPin) => headerPin.gpio === pin);
    if (pinIndex >= 0) return headerPinPosition(profile, headerIndex, pinIndex);
  }
  return undefined;
}

function groundPosition(profile: BoardProfile): CircuitPosition | undefined {
  for (let headerIndex = 0; headerIndex < profile.headers.length; headerIndex++) {
    const header = profile.headers[headerIndex];
    const pinIndex = header.pins.findIndex((headerPin) => headerPin.label === 'GND');
    if (pinIndex >= 0) return headerPinPosition(profile, headerIndex, pinIndex);
  }
  return undefined;
}

function signalTerminal(position: CircuitPosition): CircuitPosition {
  return { x: position.x < 500 ? position.x + 64 : position.x - 64, y: position.y };
}

function groundTerminal(position: CircuitPosition): CircuitPosition {
  return { x: position.x < 500 ? position.x - 74 : position.x + 74, y: position.y + 9 };
}

function signalPath(pin: number, position: CircuitPosition, profile: BoardProfile): string | undefined {
  const start = pinPosition(pin, profile);
  if (!start) return undefined;
  const end = signalTerminal(position);
  const sameSide = (start.x < 500) === (position.x < 500);
  if (!sameSide) return `M ${start.x} ${start.y} C ${start.x} 22, ${end.x} 22, ${end.x} ${end.y}`;
  const direction = start.x < 500 ? -1 : 1;
  return `M ${start.x} ${start.y} C ${start.x + direction * 55} ${start.y}, ${end.x - direction * 45} ${end.y}, ${end.x} ${end.y}`;
}

function groundPath(position: CircuitPosition, profile: BoardProfile): string | undefined {
  const end = groundPosition(profile);
  if (!end) return undefined;
  const start = groundTerminal(position);
  const direction = start.x < 500 ? -1 : 1;
  return `M ${start.x} ${start.y} C ${start.x + direction * 45} ${start.y}, ${end.x - direction * 45} ${end.y}, ${end.x} ${end.y}`;
}

function escapeMarkup(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

export function componentTitle(type: CircuitComponentType): string {
  const titles: Record<CircuitComponentType, string> = {
    button: 'BOTÓN',
    led: 'LED',
    servo: 'SERVO SG90',
    ultrasonic: 'HC-SR04',
    dht: 'DHT11',
    dht11: 'DHT11',
    i2c_display: 'DISPLAY I²C',
    buzzer: 'ZUMBADOR PASIVO',
    passive_buzzer: 'ZUMBADOR PASIVO',
    potentiometer: 'POTENCIÓMETRO',
    photoresistor: 'FOTORRESISTENCIA',
  };
  return titles[type];
}

function requiredAccessories(type: CircuitComponentType): string {
  const accessories: Partial<Record<CircuitComponentType, string>> = {
    led: 'Resistencia serie 330 Ω · ¼ W',
    servo: 'Regulador externo 5 V → 4,8 V',
    ultrasonic: 'ECHO: divisor 1,5 kΩ + 1,8 kΩ · ¼ W',
    dht: 'Pull-up 4,7 kΩ · ¼ W',
    dht11: 'Pull-up 4,7 kΩ · ¼ W',
    buzzer: 'Driver NPN + resistencia base 1 kΩ',
    passive_buzzer: 'Driver NPN + resistencia base 1 kΩ',
    photoresistor: 'Divisor: resistencia fija 10 kΩ · ¼ W',
    potentiometer: 'Potenciómetro 10 kΩ',
    i2c_display: 'Periférico heredado no ejecutable en esta fase',
  };
  return accessories[type] ?? (type === 'button' ? 'Pull-up interno · GND común' : '—');
}

function sensorValueText(peripheral: Peripheral, state: RuntimeDisplayState): string {
  const value = state.componentValues && Object.hasOwn(state.componentValues, peripheral.id)
    ? state.componentValues[peripheral.id]
    : state.sensorValues?.[peripheral.id];
  if (!state.available || value === undefined || value === null) return 'SIN LECTURA';
  if (peripheral.type === 'button') return value === true ? 'PRESIONADO' : 'SUELTO';
  if (peripheral.type === 'ultrasonic') return `${Number(value).toFixed(1)} cm`;
  if (peripheral.type === 'potentiometer' || peripheral.type === 'photoresistor') return `RAW ${Math.round(Number(value))}`;
  if ((peripheral.type === 'dht' || peripheral.type === 'dht11') && typeof value === 'object') {
    const reading = value as { temperatureC?: unknown; humidityPct?: unknown };
    return `${String(reading.temperatureC ?? '—')} °C · ${String(reading.humidityPct ?? '—')} %RH`;
  }
  return 'SIN LECTURA';
}

function componentStateText(peripheral: Peripheral, state: RuntimeDisplayState): string {
  const value = state.componentValues?.[peripheral.id];
  if (peripheral.type === 'button' || peripheral.type === 'ultrasonic' || peripheral.type === 'dht' ||
      peripheral.type === 'dht11' || peripheral.type === 'potentiometer' || peripheral.type === 'photoresistor') {
    return sensorValueText(peripheral, state);
  }
  if (peripheral.type === 'led') {
    const ledOn = typeof value === 'boolean' ? value : state.ledOn;
    return state.available ? (ledOn ? 'ENCENDIDO' : 'APAGADO') : 'SIN LECTURA';
  }
  if (peripheral.type === 'servo') {
    return state.available && typeof value === 'number' ? `${value}°` : 'SIN LECTURA';
  }
  return state.available ? (value === true ? 'ACTIVADO' : 'APAGADO') : 'SIN LECTURA';
}

export function updateCircuitRuntimeDisplay(
  container: ParentNode,
  project: ProjectRecord,
  state: RuntimeDisplayState,
): void {
  const components = new Map<string, SVGGElement>();
  for (const component of container.querySelectorAll<SVGGElement>('[data-circuit-component-id]')) {
    const id = component.dataset.circuitComponentId;
    if (id) components.set(id, component);
  }
  for (const peripheral of project.config.peripherals) {
    const component = components.get(peripheral.id);
    if (!component) continue;

    const value = state.componentValues?.[peripheral.id];
    const pressed = peripheral.type === 'button' && state.available &&
      (typeof value === 'boolean' ? value : state.buttonPressed);
    const ledOn = peripheral.type === 'led' && state.available &&
      (typeof value === 'boolean' ? value : state.ledOn);
    if (peripheral.type === 'button') {
      component.dataset.pressed = state.available ? String(pressed) : 'unknown';
      component.classList.toggle('button-pressed', pressed);
      component.querySelector<SVGCircleElement>('.button-cap')?.setAttribute('cy', pressed ? '2' : '-2');
    }
    if (peripheral.type === 'led') {
      component.dataset.on = state.available ? String(ledOn) : 'unknown';
      component.classList.toggle('led-on', ledOn);
    }
    const stateLabel = component.querySelector<SVGTextElement>('.component-state');
    if (stateLabel) stateLabel.textContent = componentStateText(peripheral, state);
  }
}

interface ComponentLead {
  role: string;
  label: string;
  color: string;
}

function signalLead(type: CircuitComponentType, pinName: string): ComponentLead {
  if (type === 'led') return { role: 'anode', label: 'ANODE', color: '#e53935' };
  if (type === 'buzzer' || type === 'passive_buzzer') {
    return { role: 'signal', label: 'SIG', color: '#e53935' };
  }
  if (type === 'servo') return { role: 'signal', label: 'SIG', color: '#f57c00' };
  if (type === 'ultrasonic') {
    return pinName === 'trig'
      ? { role: 'trig', label: 'TRIG', color: '#f4c95d' }
      : { role: 'echo', label: 'ECHO', color: '#43a047' };
  }
  return { role: 'signal', label: pinName === 'signal' ? 'SIG' : pinName.toUpperCase(), color: '#f4c95d' };
}

function componentMarkup(
  peripheral: Peripheral,
  position: CircuitPosition,
  state: RuntimeDisplayState,
  selectedWire: SelectedCircuitWire | undefined,
): string {
  const type = peripheral.type as CircuitComponentType;
  const value = state.componentValues?.[peripheral.id];
  const pressed = type === 'button' && state.available &&
    (typeof value === 'boolean' ? value : state.buttonPressed);
  const ledOn = type === 'led' && state.available &&
    (typeof value === 'boolean' ? value : state.ledOn);
  const pinEntries = Object.entries(peripheral.pins);
  const terminalX = position.x < 500 ? 74 : -74;
  const signalTerminals = pinEntries.map(([pinName, pin], index) => {
    const y = pinEntries.length === 1 ? 0 : (index - (pinEntries.length - 1) / 2) * 22;
    const lead = signalLead(type, pinName);
    const selected = selectedWire?.peripheralId === peripheral.id && selectedWire.pinName === pinName;
    return `
      <circle class="component-terminal signal-terminal ${selected ? 'wire-selected' : ''}"
        data-component-lead="true" data-lead-kind="signal" data-lead-role="${lead.role}" data-lead-color="${lead.color}" style="fill:${lead.color}"
        data-wire-from="${peripheral.id}" data-wire-pin="${pinName}" cx="${terminalX}" cy="${y}" r="8" tabindex="0" role="button"
        aria-label="Seleccionar ${lead.label} de ${escapeMarkup(peripheral.name)}, conectado a GPIO${pin}" />
      <text class="terminal-label" x="${terminalX}" y="${y - 13}" text-anchor="middle">${lead.label} · GPIO${pin}</text>`;
  }).join('');
  const stateText = componentStateText(peripheral, state);
  const vcc = type === 'servo'
    ? 'VCC · 4,8V REG.'
    : type === 'ultrasonic' ? 'VCC · 5V EXT.' : 'VCC · 3V3';
  const powerX = -terminalX;
  const powerTerminals = [
    { role: 'vcc', shortLabel: 'VCC', color: '#e53935', y: -9 },
    { role: 'ground', shortLabel: 'GND', color: type === 'servo' ? '#795548' : '#000000', y: 9 },
  ].map((lead) => `
    <circle class="component-terminal power-terminal fixed-terminal"
      data-component-lead="true" data-lead-kind="power" data-lead-role="${lead.role}" data-lead-color="${lead.color}" style="fill:${lead.color}"
      cx="${powerX}" cy="${lead.y}" r="7" pointer-events="none" aria-hidden="true" />
    <text class="terminal-label" x="${powerX}" y="${lead.y - 11}" text-anchor="middle">${lead.shortLabel}</text>`).join('');
  const title = `${componentTitle(type)} · ${peripheral.name}`;
  return `
    <g class="circuit-component ${selectedWire?.peripheralId === peripheral.id ? 'wire-selected' : ''} ${pressed ? 'button-pressed' : ''} ${ledOn ? 'led-on' : ''}"
       data-circuit-component="${type}" data-circuit-component-id="${peripheral.id}"
       data-testid="component-${type}" data-peripheral-id="${peripheral.id}"
       data-pressed="${state.available && type === 'button' ? String(pressed) : 'unknown'}"
       data-on="${state.available && type === 'led' ? String(ledOn) : 'unknown'}"
       transform="translate(${position.x} ${position.y})" tabindex="0" role="group" aria-label="${escapeMarkup(title)}">
      <rect class="component-body" x="-72" y="-54" width="144" height="108" rx="14" />
      <text class="component-title" x="0" y="-36" text-anchor="middle">${componentTitle(type)}</text>
      <text class="component-name" x="0" y="-19" text-anchor="middle">${escapeMarkup(peripheral.name)}</text>
      ${type === 'button' ? `
        <g class="button-switch">
          <rect class="button-switch-base" x="-24" y="-12" width="48" height="24" rx="6" />
          <circle class="button-cap" cx="0" cy="${pressed ? 2 : -2}" r="8" />
        </g>
      ` : type === 'led' ? `
        <g class="led-indicator">
          <circle class="led-glow" cx="0" cy="0" r="16" />
          <path class="led-lens" d="M -11 1 A 11 11 0 0 1 11 1 V 8 H -11 Z" />
        </g>
      ` : `<text class="component-icon" x="0" y="4" text-anchor="middle">${type === 'servo' ? '↻' : type === 'ultrasonic' ? ')))' : type === 'buzzer' || type === 'passive_buzzer' ? '♪' : type === 'dht' || type === 'dht11' ? '°' : type === 'potentiometer' ? '◉' : type === 'photoresistor' ? '☼' : ''}</text>`}
      <rect class="component-state-background" x="-62" y="18" width="124" height="16" rx="8" />
      <text class="component-state" x="0" y="30" text-anchor="middle">${stateText}</text>
      <text class="component-accessory" x="0" y="47" text-anchor="middle">${requiredAccessories(type)}</text>
      <text class="component-power-label" x="0" y="68" text-anchor="middle">${vcc}</text>
      ${powerTerminals}
      ${signalTerminals}
    </g>`;
}

function componentWiresMarkup(
  peripheral: Peripheral,
  position: CircuitPosition,
  profile: BoardProfile,
): string {
  const pins = Object.entries(peripheral.pins).map(([pinName, pin]) => {
    const signal = signalPath(pin, position, profile);
    return signal
      ? `<path class="circuit-wire signal-wire" data-circuit-wire="${peripheral.id}" data-wire-pin="${pinName}" data-pin="${pin}" d="${signal}" />`
      : '';
  }).join('');
  const ground = groundPath(position, profile);
  return `${pins}${ground ? `<path class="circuit-wire ground-wire" data-ground-wire="${peripheral.id}" d="${ground}" />` : ''}`;
}

function pinMarkup(
  headerPin: BoardHeaderPin,
  headerIndex: number,
  pinIndex: number,
  profileId: BoardProfileId,
  selectedWire: SelectedCircuitWire | undefined,
  config: Pick<Config, 'peripherals'>,
  interactive = true,
): string {
  const gpio = headerPin.gpio;
  const position = headerPinPosition(getBoardProfile(profileId), headerIndex, pinIndex);
  const pin = gpio ?? -1;
  const connected = config.peripherals.some((item) => Object.values(item.pins).includes(pin));
  const selectedPeripheral = selectedWire
    ? config.peripherals.find((item) => item.id === selectedWire.peripheralId)
    : undefined;
  const selectedOutput = Boolean(
    selectedPeripheral &&
    (selectedPeripheral.role === 'actuator' || selectedWire?.pinName === 'trig' ||
      selectedPeripheral.type === 'dht' || selectedPeripheral.type === 'dht11'),
  );
  const inputIssue = gpio === undefined ? 'not_available' : checkPin(gpio, 'input', profileId);
  const outputIssue = gpio === undefined ? 'not_available' : checkPin(gpio, 'output', profileId);
  const selectedIssue = selectedOutput ? outputIssue : inputIssue;
  const forbidden = gpio === undefined || (
    inputIssue !== null && inputIssue !== 'strapping' &&
    outputIssue !== null && outputIssue !== 'strapping'
  );
  const blocked = selectedWire
    ? selectedIssue !== null && selectedIssue !== 'strapping'
    : forbidden;
  const strapping = inputIssue === 'strapping' || outputIssue === 'strapping';
  const selected = Boolean(selectedWire && !blocked);
  const x = position.x;
  const labelX = position.x < 500 ? 338 : 662;
  const anchor = position.x < 500 ? 'end' : 'start';
  const pinLabel = gpio === undefined
    ? headerPin.label
    : headerPin.label === `IO${gpio}` ? `GPIO${gpio}` : `${headerPin.label} / GPIO${gpio}`;
  const label = blocked
    ? gpio === undefined
      ? `${headerPin.label}, no es un GPIO seleccionable`
      : `GPIO${gpio} no disponible en ${getBoardProfile(profileId).name}`
    : selectedWire
    ? `Conectar ${selectedWire.pinName.toUpperCase()} de ${selectedPeripheral?.name ?? 'componente'} a GPIO${gpio}${strapping ? ', pin de arranque: requiere cuidado' : ''}`
      : `GPIO${gpio}${strapping ? ', pin de arranque: requiere cuidado' : ''}`;
  return `
    <g class="gpio-pin ${gpio === undefined ? 'board-header-pin' : ''} ${connected ? 'gpio-connected' : ''} ${selected ? 'gpio-selectable' : ''} ${blocked ? 'gpio-blocked' : ''} ${strapping ? 'gpio-strapping' : ''}"
       ${gpio === undefined ? '' : `data-gpio="${gpio}"`} ${interactive ? `tabindex="${blocked ? '-1' : '0'}" role="button" aria-disabled="${blocked}" aria-label="${label}"` : 'aria-hidden="true"'}>
      <circle cx="${x}" cy="${position.y}" r="7" />
      <text x="${labelX}" y="${position.y + 4}" text-anchor="${anchor}">${pinLabel}</text>
    </g>`;
}

function boardGraphicMarkup(
  profile: BoardProfile,
  selectedWire: SelectedCircuitWire | undefined,
  config: Pick<Config, 'peripherals'>,
  interactive: boolean,
): string {
  const headerPins = profile.headers.map((header, headerIndex) =>
    header.pins.map((headerPin, pinIndex) =>
      pinMarkup(headerPin, headerIndex, pinIndex, profile.id, selectedWire, config, interactive),
    ).join(''),
  ).join('');
  const headerNames = profile.headers.map((header, headerIndex) =>
    `<text class="board-header-name" x="${headerIndex === 0 ? 360 : 640}" y="77" text-anchor="middle">${header.name}</text>`,
  ).join('');
  return `
    <rect class="esp-board" x="380" y="56" width="240" height="420" rx="20" />
    <circle class="esp-mount-hole" cx="397" cy="73" r="6" />
    <circle class="esp-mount-hole" cx="603" cy="73" r="6" />
    <circle class="esp-mount-hole" cx="397" cy="459" r="6" />
    <circle class="esp-mount-hole" cx="603" cy="459" r="6" />
    <g class="esp-antenna">
      <path d="M 443 69 V 83 H 450 V 76 H 457 V 83 H 464 V 76 H 471 V 83 H 478 V 76 H 485 V 83 H 492 V 76 H 499 V 83 H 506 V 76 H 513 V 83 H 520 V 76 H 527 V 83 H 534 V 69" />
      <path d="M 439 67 H 538" />
    </g>
    <text class="board-title" x="500" y="108" text-anchor="middle">AulaBot · ${profile.family}</text>
    <rect class="esp-module" x="414" y="118" width="172" height="116" rx="10" />
    <rect class="esp-module-antenna" x="424" y="124" width="152" height="18" rx="3" />
    <path class="esp-module-trace" d="M 433 128 V 137 H 440 V 130 H 447 V 137 H 454 V 130 H 461 V 137 H 468 V 130 H 475 V 137 H 482 V 130 H 489 V 137 H 496 V 130 H 503 V 137 H 510 V 130 H 517 V 137 H 524 V 130 H 531 V 137 H 538 V 130 H 545 V 137 H 552 V 130 H 559 V 137 H 567" />
    <rect class="esp-module-shield" x="424" y="147" width="152" height="78" rx="6" />
    <text class="board-module-label" x="500" y="181" text-anchor="middle">${profile.module}</text>
    <text class="board-module-subtitle" x="500" y="199" text-anchor="middle">Wi-Fi · Bluetooth</text>
    <rect class="esp-chip" x="438" y="254" width="124" height="48" rx="7" />
    <text class="board-chip-label" x="500" y="275" text-anchor="middle">USB · UART</text>
    <text class="board-chip-subtitle" x="500" y="290" text-anchor="middle">puente serie</text>
    <g class="esp-board-control">
      <rect x="420" y="326" width="70" height="34" rx="7" />
      <circle cx="455" cy="340" r="7" />
      <text x="455" y="373" text-anchor="middle">BOOT</text>
      <rect x="510" y="326" width="70" height="34" rx="7" />
      <circle cx="545" cy="340" r="7" />
      <text x="545" y="373" text-anchor="middle">EN</text>
    </g>
    <rect class="esp-usb-port" x="466" y="430" width="68" height="32" rx="6" />
    <rect class="esp-usb-insert" x="474" y="437" width="52" height="17" rx="3" />
    <path class="esp-usb-detail" d="M 489 442 V 449 M 500 442 V 449 M 511 442 V 449" />
    ${headerNames}
    ${headerPins}`;
}

export function renderBoardPreview(profileId: BoardProfileId): string {
  const profile = getBoardProfile(profileId);
  return `
    <svg class="board-pinout-preview" data-board-profile="${profile.id}" viewBox="300 48 400 475" role="img" aria-label="Pinout de ${profile.name}">
      <rect class="canvas-background" x="300" y="48" width="400" height="475" rx="18" />
      ${boardGraphicMarkup(profile, undefined, { peripherals: [] }, false)}
    </svg>`;
}

export function renderCircuitEditor(
  project: ProjectRecord,
  state: RuntimeDisplayState,
  selectedWire: SelectedCircuitWire | undefined,
  viewport: CircuitViewportOptions = { zoom: 1, fitToWidth: false },
): string {
  const profile = getBoardProfile(project.boardProfileId);
  const peripherals = project.config.peripherals;
  const height = Math.max(MIN_VIEW_HEIGHT, Math.ceil(peripherals.length / 2) * 148 + 260);
  const positions = new Map<string, CircuitPosition>();
  const seenTypes = new Set<string>();
  peripherals.forEach((peripheral, index) => {
    positions.set(
      peripheral.id,
      componentPosition(project.editorLayout, peripheral, index, !seenTypes.has(peripheral.type)),
    );
    seenTypes.add(peripheral.type);
  });
  const externalLoad = estimateExternalLoad(peripherals);
  const hasExternalLoad = externalLoad.servoCount > 0 || externalLoad.ultrasonicCount > 0;
  const externalPowerWarning = hasExternalLoad
    ? `Presupuesto de diseño para la fuente representada de 5 V/2 A: ${externalLoad.servoCount} SG90 × ${SG90_SOURCE_BUDGET_MA} mA + ${externalLoad.ultrasonicCount} HC-SR04 × ${HC_SR04_SOURCE_BUDGET_MA} mA = ${externalLoad.totalBudgetMa} mA de ${EXTERNAL_SUPPLY_LIMIT_MA} mA. ${
        isExternalLoadAtOrAboveLimit(externalLoad.totalBudgetMa)
          ? 'ADVERTENCIA: el presupuesto alcanza o supera la capacidad nominal; no conectes esta combinación a una sola fuente de 5 V/2 A sin redimensionarla.'
          : 'La estimación queda bajo el límite, pero no certifica el consumo real.'
      }`
    : 'Usá la fuente externa de 5 V/2 A para cargas de 5 V y uní su GND con GND de la ESP32.';
  const selectionHint = selectedWire
    ? `Ahora elegí un GPIO para ${selectedWire.pinName.toUpperCase()} de ${peripherals.find((item) => item.id === selectedWire.peripheralId)?.name ?? 'un componente'}.`
    : 'Elegí una terminal de señal y luego un GPIO para dibujar su conexión.';
  const zoom = Math.max(0.7, Math.min(1.6, viewport.zoom));
  const canvasStyle = viewport.fitToWidth
    ? 'width:100%; min-width:0'
    : `width:${Math.round(zoom * 100)}%; min-width:${Math.round(860 * zoom)}px`;
  const paletteItems: Array<[CircuitComponentType, string]> = [
    ['button', 'Botón'], ['led', 'LED'], ['buzzer', 'Zumbador pasivo'], ['servo', 'Servo SG90'],
    ['ultrasonic', 'HC-SR04'], ['potentiometer', 'Potenciómetro'], ['photoresistor', 'Fotoresistencia'], ['dht', 'DHT11'],
  ];
  const supply = `
    <g class="external-power-source" data-testid="external-power-source" transform="translate(1010 ${height - 110})">
      <rect x="-82" y="-38" width="164" height="76" rx="12" />
      <text x="0" y="-13" text-anchor="middle">FUENTE EXTERNA</text>
      <text x="0" y="7" text-anchor="middle">5 V · 2 A</text>
      <text x="0" y="25" text-anchor="middle">VCC + GND común</text>
    </g>`;
  return `
    <div class="circuit-editor">
      <div class="component-palette" aria-label="Biblioteca de componentes">
        <span class="palette-title">Componentes</span>
        ${paletteItems.map(([type, label]) => `<button data-action="add-component" data-component-type="${type}" data-component-palette="${type}" draggable="true" ${peripherals.length >= 20 ? 'disabled' : ''}>＋ ${label}</button>`).join('')}
        <span class="muted">${selectionHint}</span>
      </div>
      <p class="hint circuit-safety">Cada componente muestra sus terminales SIG/TRIG/ECHO, VCC y GND. Los accesorios pasivos se agregan automáticamente dentro del grupo visual del componente; al moverlo o quitarlo, se mueven o quitan con él. ${escapeMarkup(externalPowerWarning)} La fuente es una representación del diagrama, no se detecta ni se valida el equipo físico. Reserva presupuestaria: ${SG90_SOURCE_BUDGET_MA} mA por servo a la entrada de 5 V (margen de diseño, no máximo publicado) y ${HC_SR04_SOURCE_BUDGET_MA} mA por HC-SR04 (15 mA de corriente de trabajo en la hoja citada más margen). DHT11, potenciómetro y fotoresistencia se alimentan desde 3,3 V y no se suman a esta fuente. TowerPro no publica la corriente de bloqueo del SG90: un valor bajo ${EXTERNAL_SUPPLY_LIMIT_MA} mA no garantiza que la fuente/regulador real alcance. Las conexiones y componentes se guardan en el mismo config.json.</p>
      <div class="circuit-canvas-toolbar" role="group" aria-label="Tamaño del diagrama">
        <button class="secondary" type="button" data-action="circuit-zoom-out" data-testid="circuit-zoom-out" aria-label="Alejar diagrama" ${zoom <= 0.7 ? 'disabled' : ''}>−</button>
        <output data-testid="circuit-zoom-level">${viewport.fitToWidth ? 'Ajustar al ancho' : `${Math.round(zoom * 100)}%`}</output>
        <button class="secondary" type="button" data-action="circuit-zoom-in" data-testid="circuit-zoom-in" aria-label="Acercar diagrama" ${zoom >= 1.6 ? 'disabled' : ''}>＋</button>
        <button class="ghost" type="button" data-action="circuit-fit-to-width" data-testid="circuit-fit-to-width">Ajustar al ancho</button>
      </div>
      <div class="circuit-canvas-scroll">
        <svg class="circuit-canvas" data-board-profile="${profile.id}" viewBox="0 0 ${VIEW_WIDTH} ${height}" style="${canvasStyle}" role="img" aria-label="Diagrama simplificado de componentes, pines y alimentación externa">
          <rect class="canvas-background" x="0" y="0" width="${VIEW_WIDTH}" height="${height}" rx="18" />
          ${peripherals.map((item) => componentWiresMarkup(item, positions.get(item.id)!, profile)).join('')}
          ${boardGraphicMarkup(profile, selectedWire, project.config, true)}
          ${peripherals.map((item) => componentMarkup(item, positions.get(item.id)!, state, selectedWire)).join('')}
          ${supply}
          <text class="canvas-note" x="500" y="${height - 18}" text-anchor="middle">Vista simplificada, sin protoboard · confirmar el pinout físico antes de alimentar</text>
        </svg>
      </div>
    </div>`;
}

export function clampCircuitPosition(position: CircuitPosition): CircuitPosition {
  return {
    x: Math.max(80, Math.min(1120, position.x)),
    y: Math.max(80, Math.min(1800, position.y)),
  };
}

export function pointInCircuitSvg(svg: SVGSVGElement, clientX: number, clientY: number): CircuitPosition {
  const matrix = svg.getScreenCTM();
  if (!matrix) throw new Error('No se pudo ubicar el tablero.');
  const point = svg.createSVGPoint();
  point.x = clientX;
  point.y = clientY;
  const transformed = point.matrixTransform(matrix.inverse());
  return clampCircuitPosition({ x: transformed.x, y: transformed.y });
}

export function updateCircuitComponentPosition(
  svg: SVGSVGElement,
  peripheralId: string,
  position: CircuitPosition,
  config: Config,
  boardProfileId: BoardProfileId,
): void {
  const group = svg.querySelector<SVGGElement>(`[data-circuit-component-id="${peripheralId}"]`);
  group?.setAttribute('transform', `translate(${position.x} ${position.y})`);
  const peripheral = config.peripherals.find((item) => item.id === peripheralId);
  const profile = getBoardProfile(boardProfileId);
  const wires = Array.from(svg.querySelectorAll<SVGPathElement>(`[data-circuit-wire="${peripheralId}"]`));
  for (const wire of wires) {
    const pinName = wire.dataset.wirePin ?? 'signal';
    const pin = peripheral?.pins[pinName];
    const signal = typeof pin === 'number' ? signalPath(pin, position, profile) : undefined;
    if (signal) wire.setAttribute('d', signal);
  }
  const groundWire = svg.querySelector<SVGPathElement>(`[data-ground-wire="${peripheralId}"]`);
  const ground = groundPath(position, profile);
  if (ground && groundWire) groundWire.setAttribute('d', ground);
}
