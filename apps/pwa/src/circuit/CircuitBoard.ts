import {
  checkPin,
  getBoardProfile,
  type BoardHeaderPin,
  type BoardProfile,
  type BoardProfileId,
  type Config,
} from '@aulabot/schema';
import type { CircuitEditorLayout, ProjectRecord } from '../projects/ProjectStore';

export type CircuitComponentType = 'button' | 'led';
export interface CircuitPosition {
  x: number;
  y: number;
}

export interface RuntimeDisplayState {
  available: boolean;
  buttonPressed: boolean;
  ledOn: boolean;
}

const VIEW_WIDTH = 1000;
const VIEW_HEIGHT = 560;
const DEFAULT_POSITIONS: Record<CircuitComponentType, CircuitPosition> = {
  button: { x: 820, y: 190 },
  led: { x: 820, y: 360 },
};

function componentPosition(layout: CircuitEditorLayout | undefined, type: CircuitComponentType): CircuitPosition {
  return layout?.[type] ?? DEFAULT_POSITIONS[type];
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
  return { x: position.x < 500 ? position.x - 64 : position.x + 64, y: position.y };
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

function componentMarkup(
  type: CircuitComponentType,
  position: CircuitPosition,
  config: Config,
  state: RuntimeDisplayState,
  selectedWire: CircuitComponentType | undefined,
): string {
  const peripheral = config.peripherals.find((item) => item.type === type);
  if (!peripheral) return '';
  const signal = signalTerminal(position);
  const ground = groundTerminal(position);
  const pressed = type === 'button' && state.available && state.buttonPressed;
  const ledOn = type === 'led' && state.available && state.ledOn;
  const pin = peripheral.pins.signal;
  const title = type === 'button'
    ? `Botón conectado a GPIO${pin}, ${state.available ? (pressed ? 'presionado' : 'suelto') : 'sin estado en vivo'}`
    : `LED conectado a GPIO${pin}, ${state.available ? (ledOn ? 'encendido' : 'apagado') : 'sin estado en vivo'}`;
  return `
    <g class="circuit-component ${selectedWire === type ? 'wire-selected' : ''} ${pressed ? 'button-pressed' : ''} ${ledOn ? 'led-on' : ''}"
       data-circuit-component="${type}" data-testid="component-${type}"
       data-pressed="${state.available && type === 'button' ? String(state.buttonPressed) : 'unknown'}"
       data-on="${state.available && type === 'led' ? String(state.ledOn) : 'unknown'}"
       transform="translate(${position.x} ${position.y})" tabindex="0" role="group" aria-label="${title}">
      <rect class="component-body" x="-72" y="-44" width="144" height="88" rx="16" />
      ${type === 'button' ? `
        <text class="component-title" x="0" y="-27" text-anchor="middle">BOTÓN</text>
        <g class="button-switch">
          <rect class="button-switch-base" x="-26" y="-12" width="52" height="28" rx="6" />
          <rect class="button-switch-bezel" x="-20" y="-8" width="40" height="20" rx="4" />
          <circle class="button-cap-shadow" cx="0" cy="4" r="10" />
          <circle class="button-cap" cx="0" cy="${pressed ? 3 : -2}" r="9" />
          <path class="button-cap-highlight" d="M -4 -6 A 7 7 0 0 1 4 -6" />
        </g>
        <rect class="component-state-background" x="-43" y="22" width="86" height="16" rx="8" />
        <text class="component-state" x="0" y="33" text-anchor="middle">${state.available ? (pressed ? 'PRESIONADO' : 'SUELTO') : 'SIN LECTURA'}</text>
      ` : `
        <text class="component-title" x="0" y="-27" text-anchor="middle">LED</text>
        <g class="led-indicator">
          <circle class="led-glow" cx="0" cy="0" r="19" />
          <path class="led-lead" d="M -14 2 H -48 M 14 2 H 48" />
          <path class="led-lens" d="M -13 1 A 13 13 0 0 1 13 1 V 8 H -13 Z" />
          <path class="led-reflection" d="M -7 -5 A 8 8 0 0 1 -2 -9" />
          <path class="led-lens-base" d="M -13 8 H 13 V 12 H -13 Z" />
          <text class="led-polarity" x="-34" y="17" text-anchor="middle">+</text>
          <text class="led-polarity" x="34" y="17" text-anchor="middle">−</text>
        </g>
        <rect class="component-state-background" x="-43" y="22" width="86" height="16" rx="8" />
        <text class="component-state" x="0" y="33" text-anchor="middle">${state.available ? (ledOn ? 'ENCENDIDO' : 'APAGADO') : 'SIN LECTURA'}</text>
      `}
      <circle class="component-terminal signal-terminal" data-wire-from="${type}" cx="${signal.x - position.x}" cy="0" r="8" tabindex="0" role="button"
              aria-label="Seleccionar terminal de señal del ${type === 'button' ? 'botón' : 'LED'} conectado a GPIO${pin}" />
      <text class="terminal-label" x="${signal.x - position.x}" y="-14" text-anchor="middle">SIG</text>
      <circle class="component-terminal ground-terminal" cx="${ground.x - position.x}" cy="0" r="7" />
      <text class="terminal-label" x="${ground.x - position.x}" y="22" text-anchor="middle">GND</text>
    </g>`;
}

function componentWiresMarkup(
  type: CircuitComponentType,
  position: CircuitPosition,
  config: Config,
  profile: BoardProfile,
): string {
  const peripheral = config.peripherals.find((item) => item.type === type);
  if (!peripheral) return '';
  const signal = signalPath(peripheral.pins.signal, position, profile);
  const ground = groundPath(position, profile);
  return `
    ${signal ? `<path class="circuit-wire signal-wire" data-circuit-wire="${type}" data-pin="${peripheral.pins.signal}" d="${signal}" />` : ''}
    ${ground ? `<path class="circuit-wire ground-wire" data-ground-wire="${type}" d="${ground}" />` : ''}`;
}

function pinMarkup(
  headerPin: BoardHeaderPin,
  headerIndex: number,
  pinIndex: number,
  profileId: BoardProfileId,
  selectedWire: CircuitComponentType | undefined,
  config: Config,
): string {
  const gpio = headerPin.gpio;
  const position = headerPinPosition(getBoardProfile(profileId), headerIndex, pinIndex);
  const pin = gpio ?? -1;
  const buttonConnected = config.peripherals.some((item) => item.type === 'button' && item.pins.signal === pin);
  const ledConnected = config.peripherals.some((item) => item.type === 'led' && item.pins.signal === pin);
  const buttonIssue = gpio === undefined ? 'not_available' : checkPin(gpio, 'input', profileId);
  const ledIssue = gpio === undefined ? 'not_available' : checkPin(gpio, 'output', profileId);
  const issue = selectedWire === 'button' ? buttonIssue : selectedWire === 'led' ? ledIssue : null;
  const forbidden = gpio === undefined || (
    buttonIssue !== null && buttonIssue !== 'strapping' &&
    ledIssue !== null && ledIssue !== 'strapping'
  );
  const blocked = selectedWire
    ? issue !== null && issue !== 'strapping'
    : forbidden;
  const strapping = buttonIssue === 'strapping' || ledIssue === 'strapping';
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
      ? `Conectar a GPIO${gpio}${strapping ? ', pin de arranque: requiere cuidado' : ''}`
      : `GPIO${gpio}${strapping ? ', pin de arranque: requiere cuidado' : ''}`;
  return `
    <g class="gpio-pin ${gpio === undefined ? 'board-header-pin' : ''} ${buttonConnected || ledConnected ? 'gpio-connected' : ''} ${selected ? 'gpio-selectable' : ''} ${blocked ? 'gpio-blocked' : ''} ${strapping ? 'gpio-strapping' : ''}"
       ${gpio === undefined ? '' : `data-gpio="${gpio}"`} tabindex="${blocked ? '-1' : '0'}" role="button" aria-disabled="${blocked}" aria-label="${label}">
      <circle cx="${x}" cy="${position.y}" r="7" />
      <text x="${labelX}" y="${position.y + 4}" text-anchor="${anchor}">${pinLabel}</text>
    </g>`;
}

export function renderCircuitEditor(
  project: ProjectRecord,
  state: RuntimeDisplayState,
  selectedWire: CircuitComponentType | undefined,
): string {
  const profile = getBoardProfile(project.boardProfileId);
  const positions = {
    button: componentPosition(project.editorLayout, 'button'),
    led: componentPosition(project.editorLayout, 'led'),
  };
  const hasButton = project.config.peripherals.some((item) => item.type === 'button');
  const hasLed = project.config.peripherals.some((item) => item.type === 'led');
  const headerPins = profile.headers.map((header, headerIndex) =>
    header.pins.map((headerPin, pinIndex) =>
      pinMarkup(headerPin, headerIndex, pinIndex, profile.id, selectedWire, project.config),
    ).join(''),
  ).join('');
  const headerNames = profile.headers.map((header, headerIndex) =>
    `<text class="board-header-name" x="${headerIndex === 0 ? 360 : 640}" y="77" text-anchor="middle">${header.name}</text>`,
  ).join('');
  const selectionHint = selectedWire
    ? `Ahora elegí un pin GPIO para el terminal SIG del ${selectedWire === 'button' ? 'botón' : 'LED'}.`
    : 'Elegí SIG en un componente y luego un GPIO para dibujar su conexión.';
  return `
    <div class="circuit-editor">
      <div class="component-palette" aria-label="Biblioteca de componentes">
        <span class="palette-title">Componentes</span>
        ${!hasButton ? '<button data-action="add-component" data-component-type="button" data-component-palette="button" draggable="true">＋ Botón</button>' : ''}
        ${!hasLed ? '<button data-action="add-component" data-component-type="led" data-component-palette="led" draggable="true">＋ LED</button>' : ''}
        ${hasButton ? '<button class="secondary" data-action="remove-component" data-component-type="button">Quitar botón</button>' : ''}
        ${hasLed ? '<button class="secondary" data-action="remove-component" data-component-type="led">Quitar LED</button>' : ''}
        <span class="muted">${selectionHint}</span>
      </div>
      <div class="circuit-canvas-scroll">
        <svg class="circuit-canvas" data-board-profile="${profile.id}" viewBox="0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}" role="img" aria-label="Tablero de conexiones de la ESP32 con botón y LED">
          <rect class="canvas-background" x="0" y="0" width="${VIEW_WIDTH}" height="${VIEW_HEIGHT}" rx="18" />
          ${componentWiresMarkup('button', positions.button, project.config, profile)}
          ${componentWiresMarkup('led', positions.led, project.config, profile)}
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
          ${headerPins}
          <text class="canvas-note" x="500" y="540" text-anchor="middle">Vista simplificada · confirmá los pines en tu placa</text>
          ${componentMarkup('button', positions.button, project.config, state, selectedWire)}
          ${componentMarkup('led', positions.led, project.config, state, selectedWire)}
        </svg>
      </div>
      <div class="circuit-legend">
        ${hasButton ? `<span><i class="legend-dot button-dot"></i> Botón · GPIO${project.config.peripherals.find((item) => item.type === 'button')!.pins.signal} · ${state.available ? (state.buttonPressed ? 'presionado' : 'suelto') : 'sin lectura'}</span>` : '<span>Agregá un botón desde la biblioteca.</span>'}
        ${hasLed ? `<span><i class="legend-dot led-dot ${state.available && state.ledOn ? 'is-on' : ''}"></i> LED · GPIO${project.config.peripherals.find((item) => item.type === 'led')!.pins.signal} · ${state.available ? (state.ledOn ? 'encendido' : 'apagado') : 'sin lectura'}</span>` : '<span>Agregá un LED desde la biblioteca.</span>'}
      </div>
      <p class="hint circuit-safety">El botón usa el pull-up interno y vuelve a GND. El LED necesita una resistencia en serie; conectá también GND. Los cables de señal se guardan en la configuración del proyecto.</p>
    </div>`;
}

export function clampCircuitPosition(position: CircuitPosition): CircuitPosition {
  return {
    x: Math.max(80, Math.min(920, position.x)),
    y: Math.max(80, Math.min(500, position.y)),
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
  type: CircuitComponentType,
  position: CircuitPosition,
  config: Config,
  boardProfileId: BoardProfileId,
): void {
  const group = svg.querySelector<SVGGElement>(`[data-circuit-component="${type}"]`);
  group?.setAttribute('transform', `translate(${position.x} ${position.y})`);
  const peripheral = config.peripherals.find((item) => item.type === type);
  const signalWire = svg.querySelector<SVGPathElement>(`[data-circuit-wire="${type}"]`);
  const groundWire = svg.querySelector<SVGPathElement>(`[data-ground-wire="${type}"]`);
  const profile = getBoardProfile(boardProfileId);
  const signal = peripheral ? signalPath(peripheral.pins.signal, position, profile) : undefined;
  const ground = groundPath(position, profile);
  if (signal && signalWire) signalWire.setAttribute('d', signal);
  if (ground && groundWire) groundWire.setAttribute('d', ground);
}
