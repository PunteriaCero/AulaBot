import { checkPin, type Config } from '@aulabot/schema';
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

function pinPosition(pin: number): CircuitPosition {
  const sideIndex = pin < 20 ? pin : pin - 20;
  return { x: pin < 20 ? 360 : 640, y: 88 + sideIndex * 18.5 };
}

function signalTerminal(position: CircuitPosition): CircuitPosition {
  return { x: position.x < 500 ? position.x + 64 : position.x - 64, y: position.y };
}

function groundTerminal(position: CircuitPosition): CircuitPosition {
  return { x: position.x < 500 ? position.x - 64 : position.x + 64, y: position.y };
}

function signalPath(pin: number, position: CircuitPosition): string {
  const start = pinPosition(pin);
  const end = signalTerminal(position);
  const sameSide = (pin < 20) === (position.x < 500);
  if (!sameSide) return `M ${start.x} ${start.y} C ${start.x} 22, ${end.x} 22, ${end.x} ${end.y}`;
  const direction = pin < 20 ? -1 : 1;
  return `M ${start.x} ${start.y} C ${start.x + direction * 55} ${start.y}, ${end.x - direction * 45} ${end.y}, ${end.x} ${end.y}`;
}

function groundPath(position: CircuitPosition): string {
  const leftSide = position.x < 500;
  const start = groundTerminal(position);
  const end = { x: leftSide ? 360 : 640, y: 482 };
  const direction = leftSide ? -1 : 1;
  return `M ${start.x} ${start.y} C ${start.x + direction * 45} ${start.y}, ${end.x + direction * 45} ${end.y}, ${end.x} ${end.y}`;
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
      <rect class="component-body" x="-64" y="-38" width="128" height="76" rx="14" />
      ${type === 'button' ? `
        <text class="component-title" x="0" y="-15" text-anchor="middle">BOTÓN</text>
        <circle class="button-cap" cx="0" cy="${pressed ? 9 : 4}" r="13" />
        <text class="component-state" x="0" y="29" text-anchor="middle">${state.available ? (pressed ? 'PRESIONADO' : 'SUELTO') : 'SIN LECTURA'}</text>
      ` : `
        <text class="component-title" x="0" y="-15" text-anchor="middle">LED</text>
        <circle class="led-bulb" cx="0" cy="5" r="13" />
        <text class="component-state" x="0" y="29" text-anchor="middle">${state.available ? (ledOn ? 'ENCENDIDO' : 'APAGADO') : 'SIN LECTURA'}</text>
      `}
      <circle class="component-terminal signal-terminal" data-wire-from="${type}" cx="${signal.x - position.x}" cy="0" r="8" tabindex="0" role="button"
              aria-label="Seleccionar terminal de señal del ${type === 'button' ? 'botón' : 'LED'} conectado a GPIO${pin}" />
      <text class="terminal-label" x="${signal.x - position.x}" y="-14" text-anchor="middle">SIG</text>
      <circle class="component-terminal ground-terminal" cx="${ground.x - position.x}" cy="0" r="7" />
      <text class="terminal-label" x="${ground.x - position.x}" y="22" text-anchor="middle">GND</text>
    </g>`;
}

function componentWiresMarkup(type: CircuitComponentType, position: CircuitPosition, config: Config): string {
  const peripheral = config.peripherals.find((item) => item.type === type);
  if (!peripheral) return '';
  return `
    <path class="circuit-wire signal-wire" data-circuit-wire="${type}" data-pin="${peripheral.pins.signal}" d="${signalPath(peripheral.pins.signal, position)}" />
    <path class="circuit-wire ground-wire" data-ground-wire="${type}" d="${groundPath(position)}" />`;
}

function pinMarkup(pin: number, selectedWire: CircuitComponentType | undefined, config: Config): string {
  const buttonConnected = config.peripherals.some((item) => item.type === 'button' && item.pins.signal === pin);
  const ledConnected = config.peripherals.some((item) => item.type === 'led' && item.pins.signal === pin);
  const buttonIssue = checkPin(pin, 'input');
  const ledIssue = checkPin(pin, 'output');
  const issue = selectedWire === 'button' ? buttonIssue : selectedWire === 'led' ? ledIssue : null;
  const forbidden = buttonIssue === 'forbidden' && ledIssue === 'forbidden';
  const blocked = selectedWire
    ? issue !== null && issue !== 'strapping'
    : forbidden;
  const strapping = buttonIssue === 'strapping' || ledIssue === 'strapping';
  const selected = selectedWire && !blocked;
  const label = blocked
    ? `GPIO${pin} prohibido para la memoria flash`
    : selectedWire
      ? `Conectar a GPIO${pin}${strapping ? ', pin de arranque: requiere cuidado' : ''}`
      : `GPIO${pin}${strapping ? ', pin de arranque: requiere cuidado' : ''}`;
  const x = pin < 20 ? 360 : 640;
  const labelX = pin < 20 ? 338 : 662;
  const anchor = pin < 20 ? 'end' : 'start';
  return `
    <g class="gpio-pin ${buttonConnected || ledConnected ? 'gpio-connected' : ''} ${selected ? 'gpio-selectable' : ''} ${blocked ? 'gpio-blocked' : ''} ${strapping ? 'gpio-strapping' : ''}"
       data-gpio="${pin}" tabindex="${blocked ? '-1' : '0'}" role="button" aria-disabled="${blocked}" aria-label="${label}">
      <circle cx="${x}" cy="${pinPosition(pin).y}" r="7" />
      <text x="${labelX}" y="${pinPosition(pin).y + 4}" text-anchor="${anchor}">GPIO${pin}</text>
    </g>`;
}

export function renderCircuitEditor(
  project: ProjectRecord,
  state: RuntimeDisplayState,
  selectedWire: CircuitComponentType | undefined,
): string {
  const positions = {
    button: componentPosition(project.editorLayout, 'button'),
    led: componentPosition(project.editorLayout, 'led'),
  };
  const hasButton = project.config.peripherals.some((item) => item.type === 'button');
  const hasLed = project.config.peripherals.some((item) => item.type === 'led');
  const gpioPins = Array.from({ length: 40 }, (_, pin) => pinMarkup(pin, selectedWire, project.config)).join('');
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
        <svg class="circuit-canvas" viewBox="0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}" role="img" aria-label="Tablero de conexiones de la ESP32 con botón y LED">
          <rect class="canvas-background" x="0" y="0" width="${VIEW_WIDTH}" height="${VIEW_HEIGHT}" rx="18" />
          ${componentWiresMarkup('button', positions.button, project.config)}
          ${componentWiresMarkup('led', positions.led, project.config)}
          <rect class="esp-board" x="380" y="56" width="240" height="420" rx="20" />
          <rect class="esp-chip" x="428" y="196" width="144" height="104" rx="12" />
          <text class="board-title" x="500" y="112" text-anchor="middle">ESP32</text>
          <text class="board-subtitle" x="500" y="132" text-anchor="middle">GPIO</text>
          <text class="board-chip-label" x="500" y="248" text-anchor="middle">AulaBot</text>
          <text class="board-chip-label" x="500" y="268" text-anchor="middle">USB</text>
          ${gpioPins}
          <path class="ground-rail" d="M 360 482 H 640" />
          <circle class="ground-pin" cx="360" cy="482" r="8" />
          <circle class="ground-pin" cx="640" cy="482" r="8" />
          <text class="ground-label" x="500" y="508" text-anchor="middle">GND común</text>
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
): void {
  const group = svg.querySelector<SVGGElement>(`[data-circuit-component="${type}"]`);
  group?.setAttribute('transform', `translate(${position.x} ${position.y})`);
  const peripheral = config.peripherals.find((item) => item.type === type);
  const signalWire = svg.querySelector<SVGPathElement>(`[data-circuit-wire="${type}"]`);
  const groundWire = svg.querySelector<SVGPathElement>(`[data-ground-wire="${type}"]`);
  if (peripheral && signalWire) signalWire.setAttribute('d', signalPath(peripheral.pins.signal, position));
  if (groundWire) groundWire.setAttribute('d', groundPath(position));
}
