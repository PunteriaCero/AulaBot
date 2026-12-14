import { checkPin, validateConfig, type Config } from '@aulabot/schema';
import './styles.css';
import { ButtonLedSimulator, type SimulatorState } from './projects/ButtonLedSimulator';
import { ProjectStore, type ProjectRecord } from './projects/ProjectStore';
import { sha256Hex } from './projects/hash';
import { flashFirmware } from './firmware/flasher';
import { sendCommand, type SerialTransport } from './transport/SerialTransport';
import { VirtualSerialTransport } from './transport/VirtualSerialTransport';
import { createVirtualDevice } from './transport/VirtualDevice';
import { WebSerialTransport } from './transport/WebSerialTransport';

const root = document.querySelector<HTMLElement>('#app');
if (!root) throw new Error('app_root_missing');

const store = new ProjectStore();
let currentProjectId: string | undefined;
let tab: 'circuit' | 'automation' | 'test' = 'circuit';
let transport: SerialTransport | undefined;
let connected = false;
let compatible = false;
let storageReady = false;
let connectionText = 'Desconectado';
let boardInfo = 'Conectá una placa o empezá con el simulador.';
let syncText = 'No verificable';
let feedback = '';
let feedbackKind: 'hint' | 'error' | 'warning' = 'hint';
let logs: string[] = [];
let simulator: ButtonLedSimulator | undefined;
let simulatorProjectHash = '';
let simulatorState: SimulatorState = { buttonPressed: false, ledOn: false };
let boardButtonPressed = false;
let manualLedOn = false;
let flashInProgress = false;
let flashProgress = 0;
let commandQueue: Promise<void> = Promise.resolve();
let sensorPollingTimer: ReturnType<typeof setInterval> | undefined;
let sensorPollingBusy = false;
let sensorPollingFailed = false;

function sendToDevice(
  target: SerialTransport,
  command: Record<string, unknown>,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  const operation = commandQueue.then(() => sendCommand(target, command, timeoutMs));
  commandQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!);

function currentProject(): ProjectRecord | undefined {
  return currentProjectId ? store.get(currentProjectId) : undefined;
}

function setFeedback(message: string, kind: 'hint' | 'error' | 'warning' = 'hint') {
  feedback = message;
  feedbackKind = kind;
  render();
}

function print(message: string) {
  logs = [...logs, message].slice(-30);
  const log = document.querySelector<HTMLElement>('#log');
  if (log) log.textContent = logs.join('\n');
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function makeProjectName(): string {
  return currentProject()?.projectName ?? 'Mi proyecto';
}

function mvpReady(config: Config): boolean {
  const buttons = config.peripherals.filter((item) => item.type === 'button' && item.role === 'sensor');
  const leds = config.peripherals.filter((item) => item.type === 'led' && item.role === 'actuator');
  const automation = config.automations[0];
  return config.peripherals.length === 2 &&
    buttons.length === 1 &&
    leds.length === 1 &&
    config.automations.length === 1 &&
    automation.trigger.kind === 'reading_changed' &&
    automation.trigger.sourceId === buttons[0].id &&
    automation.trigger.op === 'eq' &&
    automation.trigger.value === true &&
    automation.conditions.length === 0 &&
    automation.actions.length === 1 &&
    automation.actions[0].type === 'toggle_led' &&
    automation.actions[0].targetId === leds[0].id &&
    automation.cooldownMs === 0;
}

function circuitReady(config: Config): boolean {
  const validation = validateConfig(config);
  return validation.ok &&
    config.peripherals.length === 2 &&
    config.peripherals.filter((item) => item.type === 'button' && item.role === 'sensor').length === 1 &&
    config.peripherals.filter((item) => item.type === 'led' && item.role === 'actuator').length === 1 &&
    config.automations.length === 0;
}

function configValidationMessage(config: Config): string {
  const validation = validateConfig(config);
  if (!validation.ok) return validation.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
  if (!mvpReady(validation.config)) return 'Agregá un botón, un LED y una regla para probar o enviar el proyecto.';
  return '';
}

function createCircuit(config: Config, buttonPin: number, ledPin: number): Config {
  const buttonIssue = checkPin(buttonPin, 'input');
  const ledIssue = checkPin(ledPin, 'output');
  if (buttonIssue && buttonIssue !== 'strapping') throw new Error(`El pin del botón no es válido (${buttonIssue}).`);
  if (ledIssue && ledIssue !== 'strapping') throw new Error(`El pin del LED no es válido (${ledIssue}).`);
  if (buttonPin === ledPin) throw new Error('El botón y el LED no pueden usar el mismo pin.');
  return {
    ...config,
    peripherals: [
      {
        id: 'boton',
        name: 'Botón',
        type: 'button',
        role: 'sensor',
        pins: { signal: buttonPin },
        config: { activeLow: true, internalPullup: true, debounceMs: 50 },
      },
      {
        id: 'luz',
        name: 'LED',
        type: 'led',
        role: 'actuator',
        pins: { signal: ledPin },
        config: { activeLow: false, pwm: false },
      },
    ],
  };
}

function addAutomation(config: Config): Config {
  if (!config.peripherals.some((item) => item.id === 'boton' && item.type === 'button') ||
      !config.peripherals.some((item) => item.id === 'luz' && item.type === 'led')) {
    throw new Error('Primero agregá el botón y el LED al circuito.');
  }
  return {
    ...config,
    automations: [{
      id: 'alternar_led',
      name: 'Botón alterna el LED',
      enabled: true,
      authoringMode: 'form',
      trigger: { kind: 'reading_changed', sourceId: 'boton', op: 'eq', value: true },
      conditions: [],
      actions: [{ type: 'toggle_led', targetId: 'luz' }],
      cooldownMs: 0,
    }],
  };
}

function updateProject(project: ProjectRecord, config: Config): ProjectRecord {
  const saved = store.save({ ...project, config });
  if (connected) syncText = 'Pendiente de envío';
  if (simulatorProjectHash !== JSON.stringify(config)) {
    simulator?.dispose();
    simulator = undefined;
  }
  return saved;
}

function ensureSimulator(project: ProjectRecord): void {
  const hash = JSON.stringify(project.config);
  if (simulator && simulatorProjectHash === hash) return;
  simulator?.dispose();
  simulatorProjectHash = hash;
  simulator = new ButtonLedSimulator(project.config, (state) => {
    simulatorState = state;
    render();
  });
  simulatorState = simulator.getState();
}

function connect(t: SerialTransport): Promise<void> {
  return (async () => {
    try {
      await t.connect();
      transport = t;
      connected = true;
      compatible = false;
      connectionText = 'Conectado';
      boardInfo = 'Puerto abierto. Verificando firmware AulaBot…';
      syncText = 'No verificable';
      t.onDisconnect(() => {
        connected = false;
        compatible = false;
        connectionText = 'Se desconectó el cable, revisá la conexión';
        boardInfo = 'La placa puede seguir ejecutando la última configuración cargada.';
        syncText = 'No verificable';
        render();
      });
      render();
      sensorPollingFailed = false;
      const ping = await sendToDevice(t, { cmd: 'ping' });
      if (ping.ok !== true || ping.pong !== true) {
        boardInfo = 'Puerto abierto, pero la placa no respondió al ping.';
        render();
        return;
      }
      const status = await sendToDevice(t, { cmd: 'get_status' });
      compatible = status.fw === '0.0.1' && status.schemaVersion === '1.0';
      storageReady = status.storageReady === true;
      boardInfo = compatible
        ? `Firmware AulaBot ${String(status.fw)} · esquema ${String(status.schemaVersion)}${storageReady ? '' : ' · almacenamiento sin inicializar'}`
        : 'Puerto abierto, pero el firmware o el esquema no son compatibles.';
      syncText = 'No verificable';
      if (compatible && currentProject()) await checkSync();
      render();
      print(JSON.stringify(status));
    } catch (error) {
      if (connected) {
        compatible = false;
        boardInfo = `Puerto abierto, pero no se pudo verificar el firmware: ${errorText(error)}`;
      } else {
        connectionText = `No se pudo conectar: ${errorText(error)}`;
        boardInfo = 'Revisá el puerto, el cable y que la placa tenga firmware AulaBot.';
      }
      render();
    }
  })();
}

async function checkSync(): Promise<void> {
  const project = currentProject();
  if (!transport || !compatible || !project) {
    syncText = 'No verificable';
    return;
  }
  const localHash = await sha256Hex(JSON.stringify(project.config));
  const response = await sendToDevice(transport, { cmd: 'get_config_hash' });
  if (response.ok !== true || response.configLoaded !== true || typeof response.configHash !== 'string') {
    syncText = 'Pendiente de envío';
    return;
  }
  syncText = response.configHash === localHash ? 'Sincronizada' : 'Pendiente de envío';
}

async function sendProjectConfig(testOnly = false): Promise<void> {
  const project = currentProject();
  if (!project || !transport || !compatible) throw new Error('Conectá una placa compatible antes de enviar.');
  if (!storageReady) throw new Error('El almacenamiento de la placa no está inicializado. Confirmá su inicialización primero.');
  const issue = configValidationMessage(project.config);
  if (issue && !(testOnly && circuitReady(project.config))) throw new Error(issue);
  const actionText = testOnly ? 'Se preparará el circuito para pruebas y quedará pausado.' : 'La placa quedará pausada.';
  if (!window.confirm(`Se reemplazará la configuración de la placa con “${project.projectName}”. ${actionText} ¿Continuar?`)) return;
  const response = await sendToDevice(transport, { cmd: 'set_config', config: project.config });
  if (response.ok !== true) throw new Error(`La placa rechazó el proyecto (${String(response.error ?? 'error_desconocido')}).`);
  await checkSync();
  if (syncText !== 'Sincronizada') throw new Error('La configuración se guardó, pero no se pudo verificar el hash.');
  setFeedback(`Proyecto enviado y verificado (${String(response.configHash)}). La automatización quedó pausada.`, 'hint');
}

function libraryMarkup(projects: ProjectRecord[]): string {
  const cards = projects.length
    ? `<div class="project-grid">${projects.map((project) => `
        <article class="project-card">
          <div class="project-icon">🧩</div>
          <h3>${escapeHtml(project.projectName)}</h3>
          <p>Actualizado ${new Date(project.updatedAt).toLocaleDateString('es-AR')}</p>
          <div class="card-actions">
            <button data-action="open-project" data-id="${escapeHtml(project.projectId)}">Continuar</button>
            <button class="ghost" data-action="export-project" data-id="${escapeHtml(project.projectId)}" aria-label="Exportar ${escapeHtml(project.projectName)}">⇩</button>
          </div>
        </article>`).join('')}</div>`
    : `<div class="empty-state"><div style="font-size:2.4rem">🛠️</div><h3>Tu primer invento empieza acá</h3><p>Creá un proyecto y armá una actividad con botón y LED.</p></div>`;

  return `
    <section class="hero">
      <div class="hero-copy">
        <p class="eyebrow">Laboratorio creativo</p>
        <h1>Aprendé robótica, paso a paso.</h1>
        <p>Diseñá un circuito, inventá una regla y probala en el simulador o en tu placa ESP32. Tus proyectos se guardan en este dispositivo.</p>
        <button class="primary" data-action="new-project">＋ Crear proyecto</button>
      </div>
      <div class="hero-art" aria-hidden="true">🤖</div>
    </section>
    <div class="section-head">
      <div><h2>Mis proyectos</h2><p>Guardados localmente en este navegador.</p></div>
      <div class="action-line">
        <button class="secondary" data-action="import-project">Importar archivo</button>
        <input id="import-file" class="hidden" type="file" accept="application/json,.json" />
      </div>
    </div>
    ${cards}`;
}

function circuitMarkup(project: ProjectRecord): string {
  const button = project.config.peripherals.find((item) => item.type === 'button');
  const led = project.config.peripherals.find((item) => item.type === 'led');
  const buttonPin = button?.pins.signal ?? 0;
  const ledPin = led?.pins.signal ?? 2;
  const warning = checkPin(Number(buttonPin), 'input') === 'strapping' ||
      checkPin(Number(ledPin), 'output') === 'strapping'
    ? '<div class="warning">Uno de estos GPIO es un pin de arranque especial. Elegí otro si no tenés experiencia.</div>'
    : '';
  return `
    <div class="grid-two">
      <div>
        <p class="eyebrow">Paso 1 de 3 · Circuito</p>
        <h2>Armemos el botón y el LED</h2>
        <p class="muted">Empezamos con dos componentes fáciles de probar. Los pines sugeridos se pueden cambiar.</p>
        ${button && led ? `
          <div class="form-row">
            <label>Pin del botón
              <input data-field="button-pin" type="number" min="0" max="39" value="${buttonPin}" />
            </label>
            <label>Pin del LED
              <input data-field="led-pin" type="number" min="0" max="39" value="${ledPin}" />
            </label>
          </div>
          <div class="hint" style="margin-top:12px">El botón usa pull-up interno y se conecta entre GPIO y GND. El LED necesita una resistencia en serie.</div>
          ${warning}
          <div class="action-line"><button class="secondary" data-action="save-pins">Guardar pines</button><button data-action="go-automation">Siguiente: crear regla →</button></div>
        ` : `
          <div class="form-row">
            <label>GPIO para botón
              <input data-field="new-button-pin" type="number" min="0" max="39" value="0" />
            </label>
            <label>GPIO para LED
              <input data-field="new-led-pin" type="number" min="0" max="39" value="2" />
            </label>
          </div>
          <div class="hint" style="margin-top:12px">Sugeridos: GPIO0 (BOOT en muchas placas ESP32 DevKit/WROOM) para el botón y GPIO2 para el LED integrado en placas compatibles. GPIO0 es un pin de arranque: verificá tu placa y soltá BOOT antes de reiniciar o encender. El proyecto queda guardado aunque todavía esté incompleto.</div>
          ${warning}
          <div class="action-line"><button class="primary" data-action="add-circuit">＋ Agregar botón y LED</button></div>
        `}
      </div>
      <div class="wire-card">
        <h3>Guía rápida de cableado</h3>
        <svg viewBox="0 0 420 190" role="img" aria-label="Diagrama de conexión de botón y LED">
          <rect x="18" y="24" width="384" height="140" rx="18" fill="#e5eff0" />
          <text x="42" y="52" fill="#183c57" font-size="16" font-weight="700">ESP32</text>
          <rect x="45" y="66" width="95" height="75" rx="9" fill="#245873" />
          <text x="65" y="98" fill="white" font-size="14">GPIO${buttonPin}</text>
          <text x="65" y="124" fill="white" font-size="14">GPIO${ledPin}</text>
          <path d="M140 91 H224 V72 H260" stroke="#0c8b83" stroke-width="4" fill="none" />
          <path d="M140 118 H224 V136 H270" stroke="#e8795b" stroke-width="4" fill="none" />
          <circle cx="285" cy="72" r="20" fill="#fff3d4" stroke="#d8ae47" stroke-width="4" />
          <text x="314" y="77" fill="#183c57" font-size="13">Botón a GND</text>
          <circle cx="286" cy="136" r="13" fill="#ffd34f" stroke="#d8ae47" stroke-width="3" />
          <path d="M301 136 H320" stroke="#e8795b" stroke-width="4" />
          <rect x="320" y="130" width="28" height="12" rx="3" fill="#b98254" />
          <text x="354" y="141" fill="#183c57" font-size="13">resistencia</text>
          <text x="183" y="177" fill="#647988" font-size="12">Compartir GND entre placa y componentes</text>
        </svg>
        <p class="muted">Usá una resistencia adecuada para proteger el LED. Nunca conectes el LED directamente a 3.3 V.</p>
      </div>
    </div>`;
}

function automationMarkup(project: ProjectRecord): string {
  const automation = project.config.automations[0];
  const hasCircuit = project.config.peripherals.some((item) => item.type === 'button') &&
    project.config.peripherals.some((item) => item.type === 'led');
  if (!hasCircuit) {
    return `
      <p class="eyebrow">Paso 2 de 3 · Automatización</p><h2>¿Qué querés que haga tu circuito?</h2>
      <p class="muted">Primero agregá el botón y el LED en el paso Circuito. Después vas a crear la regla.</p>
      <div class="action-line"><button data-action="go-circuit">← Volver al circuito</button></div>`;
  }
  if (!automation) {
    return `
      <p class="eyebrow">Paso 2 de 3 · Formulario</p>
      <h2>Inventá una regla</h2>
      <p class="muted">Elegí qué evento ocurre y qué debería hacer el proyecto. La regla todavía no está creada.</p>
      <div class="rule-card">
        <div class="rule-part"><span class="eyebrow">CUANDO</span><strong>Se presiona el botón</strong></div>
        <div class="rule-arrow" aria-hidden="true">→</div>
        <div class="rule-part"><span class="eyebrow">HACER</span><strong>Alternar el LED</strong></div>
      </div>
      <div class="action-line"><button class="primary" data-action="add-automation">Crear esta regla</button><button class="secondary" data-action="go-circuit">← Circuito</button></div>`;
  }
  return `
    <p class="eyebrow">Paso 2 de 3 · Formulario</p>
    <h2>Inventá una regla</h2>
    <p class="muted">Completá la idea: qué evento ocurre y qué debería hacer el proyecto.</p>
    <div class="rule-card">
      <div class="rule-part"><span class="eyebrow">CUANDO</span><strong>Se presiona el botón</strong><span class="muted">Una pulsación estable (50 ms)</span></div>
      <div class="rule-arrow" aria-hidden="true">→</div>
      <div class="rule-part"><span class="eyebrow">HACER</span><strong>Alternar el LED</strong><span class="muted">Encendido ↔ apagado</span></div>
    </div>
    <label class="hint"><span><input data-field="rule-enabled" type="checkbox" ${automation.enabled ? 'checked' : ''} style="width:auto;margin-right:8px" /> Activar esta regla cuando inicie el proyecto</span></label>
    <div class="action-line"><button class="secondary" data-action="go-circuit">← Circuito</button><button data-action="go-test">Probar proyecto →</button></div>`;
}

function testMarkup(project: ProjectRecord): string {
  const ready = configValidationMessage(project.config) === '';
  const buttonId = project.config.peripherals.find((item) => item.type === 'button')?.id;
  const ledId = project.config.peripherals.find((item) => item.type === 'led')?.id;
  const hasCircuit = Boolean(buttonId && ledId);
  const canPrepare = circuitReady(project.config);
  if (tab === 'test') ensureSimulator(project);
  return `
    <p class="eyebrow">Paso 3 de 3 · Prueba</p>
    <h2>Probalo antes de llevarlo a la placa</h2>
    <p class="muted">El simulador sirve para ensayar la regla. Para probar componentes reales, conectá el ESP32 por USB.</p>
    <div class="tabs" role="tablist">
      <button class="${deviceMode === 'simulator' ? 'active' : ''}" data-action="select-mode" data-mode="simulator">Simulador</button>
      <button class="${deviceMode === 'hardware' ? 'active' : ''}" data-action="select-mode" data-mode="hardware">ESP32</button>
    </div>
    ${deviceMode === 'simulator' ? `
      ${hasCircuit ? `
        <div class="simulator">
          <div class="sim-part">
            <h3>Presioná el botón virtual</h3>
            <button class="sim-button ${simulatorState.buttonPressed ? 'pressed' : ''}" data-action="press-button" aria-label="Presionar botón virtual" aria-pressed="${simulatorState.buttonPressed}">●</button>
            <span class="muted">${simulatorState.buttonPressed ? 'Botón presionado' : 'Botón suelto'}</span>
          </div>
          <div class="sim-part">
            <h3>Estado del LED</h3>
            <div class="sim-led ${simulatorState.ledOn ? 'on' : ''}" aria-label="${simulatorState.ledOn ? 'LED encendido' : 'LED apagado'}"></div>
            <span class="muted">${simulatorState.ledOn ? 'Encendido' : 'Apagado'}</span>
            <div class="led-controls"><button class="secondary" data-action="manual-led" data-value="true">Encender</button><button class="secondary" data-action="manual-led" data-value="false">Apagar</button></div>
          </div>
        </div>
      ` : `<div class="warning">Primero agregá un botón y un LED en el paso Circuito para probar el montaje.</div>`}
      <div class="hint" style="margin-top:14px">Modo de prueba local. No hay una placa física conectada.</div>
    ` : `
      <div class="panel" style="padding:18px;margin-top:16px">
        <p class="status ${connected ? 'connected' : ''}">${escapeHtml(connectionText)}</p>
        <p id="board-info" class="muted">${escapeHtml(boardInfo)}</p>
        <p>Estado de sincronización: <strong>${escapeHtml(syncText)}</strong></p>
        <div class="action-line">
          <button data-action="connect-usb">Conectar por USB</button>
          <button class="secondary" data-action="connect-virtual">Conectar placa simulada</button>
          <button class="secondary" data-action="ping" ${connected ? '' : 'disabled'}>Probar conexión</button>
        </div>
        ${compatible && !storageReady ? `
          <div class="warning" style="margin-top:14px">
            El ESP32 no puede montar su almacenamiento. La inicialización puede borrar datos inaccesibles de la placa; tus proyectos locales no se modifican.
            <div class="action-line"><button class="danger" data-action="format-storage">Inicializar almacenamiento</button></div>
          </div>
        ` : ''}
        ${compatible && storageReady ? `
          <div class="action-line">
            <button class="secondary" data-action="read-button" ${buttonId && syncText === 'Sincronizada' ? '' : 'disabled'}>Leer botón</button>
            <button class="secondary" data-action="toggle-test-led" ${ledId && syncText === 'Sincronizada' ? '' : 'disabled'}>Probar LED (${manualLedOn ? 'encendido' : 'apagado'})</button>
            ${ready ? `<button data-action="send-config">Enviar proyecto</button>` : canPrepare ? `<button data-action="prepare-circuit">Preparar placa para pruebas</button>` : ''}
            <button class="primary" data-action="start-board" ${ready && syncText === 'Sincronizada' ? '' : 'disabled'}>Iniciar</button>
            <button class="secondary" data-action="pause-board">Pausar</button>
          </div>
          <p>Entrada botón: <strong>${boardButtonPressed ? 'presionado' : 'suelto'}</strong></p>
        ` : ''}
        <div class="hint" style="margin-top:18px">
          <strong>Firmware AulaBot</strong>
          <p>El instalador usa un binario incluido para trabajar offline y no borra LittleFS. Si el ESP32 no entra en modo de arranque, seguí la guía de BOOT y reintentá manualmente.</p>
          <button class="secondary" data-action="flash" ${flashInProgress ? 'disabled' : ''}>${flashInProgress ? 'Instalando firmware…' : 'Instalar / actualizar firmware'}</button>
          ${flashInProgress ? `<div style="margin-top:12px"><progress id="flash-progress" max="100" value="${flashProgress}" style="width:100%"></progress><span id="flash-progress-label">${flashProgress}%</span></div>` : ''}
        </div>
      </div>
    `}
    <div class="action-line"><button class="secondary" data-action="go-automation">← Automatización</button></div>
  `;
}

let deviceMode: 'simulator' | 'hardware' = 'simulator';

function workspaceMarkup(project: ProjectRecord): string {
  const validationIssue = configValidationMessage(project.config);
  const tabMarkup = `
    <nav class="tabs" aria-label="Pasos del proyecto">
      <button class="${tab === 'circuit' ? 'active' : ''}" data-action="navigate" data-tab="circuit">1 · Circuito</button>
      <button class="${tab === 'automation' ? 'active' : ''}" data-action="navigate" data-tab="automation">2 · Regla</button>
      <button class="${tab === 'test' ? 'active' : ''}" data-action="navigate" data-tab="test">3 · Probar</button>
    </nav>`;
  const content = tab === 'circuit'
    ? circuitMarkup(project)
    : tab === 'automation'
      ? automationMarkup(project)
      : testMarkup(project);
  return `
    <div class="workspace-head">
      <div>
        <p class="eyebrow">Proyecto local</p>
        <input aria-label="Nombre del proyecto" data-field="project-name" value="${escapeHtml(project.projectName)}" />
        <p class="muted">El nombre del proyecto y el nombre del dispositivo se guardan por separado.</p>
      </div>
      <div class="action-line">
        <button class="secondary" data-action="export-project" data-id="${escapeHtml(project.projectId)}">Exportar</button>
        <button class="ghost danger" data-action="delete-project" data-id="${escapeHtml(project.projectId)}">Eliminar</button>
        <button class="ghost" data-action="back-library">Biblioteca</button>
      </div>
    </div>
    <div class="section-head" style="margin-top:0">
      ${tabMarkup}
      <span class="status ${readyClass(validationIssue)}">${validationIssue ? 'Borrador' : 'Listo para probar'}</span>
    </div>
    <section class="step-panel">
      ${content}
      ${tab === 'circuit' ? `
        <div class="form-row" style="margin-top:22px;max-width:620px">
          <label>Nombre del dispositivo
            <input data-field="device-name" value="${escapeHtml(project.config.device.name)}" maxlength="32" />
          </label>
          <label>Guardar una copia
            <button class="secondary" data-action="export-project">Exportar proyecto JSON</button>
          </label>
        </div>` : ''}
      ${validationIssue ? `<div class="feedback ${feedbackKind === 'error' ? 'error' : 'warning'}">${escapeHtml(validationIssue)}</div>` : ''}
      ${feedback ? `<div class="feedback ${feedbackKind === 'error' ? 'error' : feedbackKind === 'warning' ? 'warning' : 'hint'}">${escapeHtml(feedback)}</div>` : ''}
    </section>
    <div class="action-line"><button class="secondary" data-action="back-library">← Biblioteca</button></div>`;
}

function readyClass(issue: string): string {
  return issue ? '' : 'connected';
}

function render(): void {
  let projects: ProjectRecord[];
  try {
    projects = store.list();
  } catch (error) {
    root!.innerHTML = `<main class="shell"><h1>AulaBot</h1><div class="error">No se pudo leer la biblioteca local: ${escapeHtml(errorText(error))}</div></main>`;
    return;
  }

  const project = currentProject();
  if (currentProjectId && !project) currentProjectId = undefined;
  root!.innerHTML = `
    <main class="shell">
      <header class="topbar">
        <div class="brand"><div class="brand-mark" aria-hidden="true">⚡</div><div><div class="brand-name">AulaBot</div><div class="brand-tag">Robótica para aprender haciendo</div></div></div>
        <div class="connection">
          <span class="status ${connected ? 'connected' : ''}" data-testid="status">${escapeHtml(connectionText)}</span>
          <button class="secondary" data-action="connect-usb" data-testid="connect-usb">USB</button>
          <button class="secondary" data-action="connect-virtual" data-testid="connect-virtual">Placa simulada</button>
          <button class="ghost" data-action="ping" data-testid="ping" ${connected ? '' : 'disabled'}>Probar conexión</button>
        </div>
      </header>
      ${project ? workspaceMarkup(project) : libraryMarkup(projects)}
      <div class="feedback" aria-live="polite"></div>
      ${logs.length ? `<details style="margin-top:24px"><summary class="muted">Registro de conexión</summary><pre class="log" id="log" data-testid="log">${escapeHtml(logs.join('\n'))}</pre></details>` : `<pre id="log" data-testid="log" class="hidden"></pre>`}
      <p class="footer-note">Sin cuentas ni nube · Tus proyectos quedan guardados en este navegador.</p>
    </main>`;
  refreshSensorPolling();
}

function stopSensorPolling(): void {
  if (sensorPollingTimer) clearInterval(sensorPollingTimer);
  sensorPollingTimer = undefined;
}

function refreshSensorPolling(): void {
  const project = currentProject();
  const buttonId = project?.config.peripherals.find((item) => item.type === 'button')?.id;
  const shouldPoll = Boolean(
    tab === 'test' &&
    deviceMode === 'hardware' &&
    connected &&
    compatible &&
    storageReady &&
    syncText === 'Sincronizada' &&
    buttonId &&
    !sensorPollingFailed,
  );
  if (!shouldPoll) {
    stopSensorPolling();
    return;
  }
  if (sensorPollingTimer) return;
  sensorPollingTimer = setInterval(async () => {
    if (sensorPollingBusy || !transport || !buttonId) return;
    sensorPollingBusy = true;
    try {
      const response = await sendToDevice(transport, { cmd: 'read_sensor', id: buttonId }, 750);
      if (response.ok !== true || typeof response.value !== 'boolean') {
        throw new Error(`Lectura de botón rechazada (${String(response.error ?? 'respuesta_invalida')}).`);
      }
      if (currentProject()?.config.peripherals.some((item) => item.id === buttonId) && boardButtonPressed !== response.value) {
        boardButtonPressed = response.value;
        render();
      }
    } catch (error) {
      sensorPollingFailed = true;
      boardInfo = `Se detuvo la lectura automática del botón: ${errorText(error)}.`;
      render();
    } finally {
      sensorPollingBusy = false;
    }
  }, 400);
}

function downloadProject(project: ProjectRecord): void {
  const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${project.projectName.replace(/[^\p{L}\p{N}-]+/gu, '-').toLowerCase() || 'aulabot-project'}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

async function handleAction(button: HTMLButtonElement): Promise<void> {
  const action = button.dataset.action;
  stopSensorPolling();
  try {
    if (action === 'new-project') {
      const name = window.prompt('¿Cómo se va a llamar tu proyecto?', 'Mi primer robot');
      if (name === null) return;
      const project = store.create(name);
      currentProjectId = project.projectId;
      tab = 'circuit';
      feedback = '';
      if (connected) await checkSync();
      render();
    } else if (action === 'open-project') {
      currentProjectId = button.dataset.id;
      tab = 'circuit';
      feedback = '';
      if (connected) await checkSync();
      render();
    } else if (action === 'back-library') {
      currentProjectId = undefined;
      render();
    } else if (action === 'delete-project') {
      const project = store.get(button.dataset.id ?? '');
      if (project && window.confirm(`¿Eliminar “${project.projectName}” de este navegador? La placa no se modifica.`)) {
        store.remove(project.projectId);
        currentProjectId = undefined;
        render();
      }
    } else if (action === 'export-project') {
      const project = store.get(button.dataset.id ?? '') ?? currentProject();
      if (project) downloadProject(project);
    } else if (action === 'import-project') {
      root!.querySelector<HTMLInputElement>('#import-file')?.click();
    } else if (action === 'navigate') {
      tab = button.dataset.tab as typeof tab;
      feedback = '';
      render();
    } else if (action === 'go-circuit') {
      tab = 'circuit';
      render();
    } else if (action === 'go-automation') {
      tab = 'automation';
      render();
    } else if (action === 'go-test') {
      tab = 'test';
      render();
    } else if (action === 'add-circuit') {
      const project = currentProject();
      if (!project) return;
      const buttonPin = Number(root!.querySelector<HTMLInputElement>('[data-field="new-button-pin"]')?.value);
      const ledPin = Number(root!.querySelector<HTMLInputElement>('[data-field="new-led-pin"]')?.value);
      updateProject(project, createCircuit(project.config, buttonPin, ledPin));
      feedback = 'Circuito guardado. Ahora podés crear la regla.';
      tab = 'circuit';
      render();
    } else if (action === 'save-pins') {
      const project = currentProject();
      if (!project) return;
      const buttonPin = Number(root!.querySelector<HTMLInputElement>('[data-field="button-pin"]')?.value);
      const ledPin = Number(root!.querySelector<HTMLInputElement>('[data-field="led-pin"]')?.value);
      const config = createCircuit(project.config, buttonPin, ledPin);
      updateProject(project, config);
      feedback = 'Pines guardados.';
      render();
    } else if (action === 'add-automation') {
      const project = currentProject();
      if (!project) return;
      updateProject(project, addAutomation(project.config));
      tab = 'automation';
      render();
    } else if (action === 'go-test') {
      const project = currentProject();
      if (!project) return;
      if (project.config.automations.length === 0) {
        updateProject(project, addAutomation(project.config));
      }
      tab = 'test';
      render();
    } else if (action === 'select-mode') {
      deviceMode = button.dataset.mode === 'hardware' ? 'hardware' : 'simulator';
      render();
    } else if (action === 'press-button') {
      simulator?.setButtonPressed(!simulatorState.buttonPressed);
    } else if (action === 'manual-led') {
      const on = button.dataset.value === 'true';
      if (deviceMode === 'simulator') simulator?.setLedOn(on);
      else if (transport) {
        const ledId = currentProject()?.config.peripherals.find((item) => item.type === 'led')?.id;
        if (ledId) await sendToDevice(transport, { cmd: 'test_actuator', id: ledId, value: on });
      }
    } else if (action === 'connect-usb') {
      deviceMode = 'hardware';
      tab = currentProject() ? 'test' : tab;
      render();
      await connect(new WebSerialTransport());
    } else if (action === 'connect-virtual') {
      deviceMode = 'hardware';
      tab = currentProject() ? 'test' : tab;
      render();
      await connect(new VirtualSerialTransport(createVirtualDevice()));
    } else if (action === 'ping') {
      if (!transport) throw new Error('not_connected');
      try {
        print(JSON.stringify(await sendToDevice(transport, { cmd: 'ping' })));
      } catch (error) {
        const message = errorText(error);
        print(
          message === 'timeout'
            ? 'Sin respuesta. Verificá que seleccionaste el puerto del ESP32 y que tiene cargado el firmware AulaBot.'
            : `Error: ${message}`,
        );
      }
    } else if (action === 'flash') {
      if (!window.confirm('Se escribirá el firmware AulaBot en el ESP32. La PWA no borrará LittleFS ni tus proyectos locales. ¿Continuar?')) return;
      if (transport && connected) await transport.disconnect();
      transport = undefined;
      connected = false;
      compatible = false;
      connectionText = 'Preparando flasheo';
      flashInProgress = true;
      flashProgress = 0;
      render();
      try {
        const result = await flashFirmware(
          (progress) => {
            flashProgress = progress;
            const progressElement = document.querySelector<HTMLProgressElement>('#flash-progress');
            const label = document.querySelector<HTMLElement>('#flash-progress-label');
            if (progressElement) progressElement.value = progress;
            if (label) label.textContent = `${progress}%`;
          },
          (message) => print(message),
        );
        connectionText = 'Firmware instalado';
        boardInfo = `AulaBot ${result.firmwareVersion} instalado. Reconectando y verificando…`;
        flashInProgress = false;
        render();
        await new Promise((resolve) => setTimeout(resolve, 1200));
        await connect(new WebSerialTransport(115200, result.port));
        if (compatible) setFeedback(`Firmware AulaBot ${result.firmwareVersion} verificado. El proyecto no se envió ni se inició.`, 'hint');
        else setFeedback('El flasheo terminó, pero no se pudo verificar el firmware. Revisá la conexión y probá de nuevo.', 'warning');
      } catch (error) {
        flashInProgress = false;
        connectionText = 'Flasheo no completado';
        const message = errorText(error);
        const bootHelp = /connect|timeout|sync/i.test(message)
          ? ' Mantené presionado BOOT, hacé clic en reintentar y soltá BOOT cuando comience la conexión.'
          : '';
        setFeedback(`${message}${bootHelp}`, 'error');
        render();
      }
    } else if (action === 'send-config') {
      await sendProjectConfig();
    } else if (action === 'prepare-circuit') {
      await sendProjectConfig(true);
    } else if (action === 'format-storage') {
      if (!transport || !compatible || storageReady) throw new Error('El almacenamiento no requiere inicialización.');
      if (!window.confirm('El sistema de archivos de la placa no se pudo montar. Formatearlo puede borrar los datos inaccesibles que queden en LittleFS. Tus proyectos locales se conservan. ¿Inicializar?')) return;
      const response = await sendToDevice(transport, { cmd: 'format_storage', confirm: true });
      if (response.ok !== true) throw new Error(`No se pudo inicializar LittleFS (${String(response.error ?? 'error_desconocido')}).`);
      storageReady = true;
      await checkSync();
      setFeedback('Almacenamiento inicializado. Ya podés preparar el circuito o enviar el proyecto.', 'hint');
    } else if (action === 'start-board' || action === 'pause-board') {
      if (!transport || !compatible) throw new Error('Conectá primero un ESP32 compatible.');
      const response = await sendToDevice(transport, { cmd: 'safe_mode', enabled: action === 'pause-board' });
      if (response.ok !== true) throw new Error(`No se pudo cambiar el estado (${String(response.error ?? 'error_desconocido')}).`);
      setFeedback(action === 'start-board' ? 'Automatización iniciada en la placa.' : 'Automatización pausada.', 'hint');
    } else if (action === 'read-button') {
      if (!transport) throw new Error('Conectá una placa primero.');
      const buttonId = currentProject()?.config.peripherals.find((item) => item.type === 'button')?.id;
      if (!buttonId) throw new Error('Agregá un botón al proyecto.');
      const response = await sendToDevice(transport, { cmd: 'read_sensor', id: buttonId });
      if (response.ok !== true) throw new Error(`No se pudo leer el botón (${String(response.error ?? 'error_desconocido')}).`);
      boardButtonPressed = response.value === true;
      sensorPollingFailed = false;
      render();
    } else if (action === 'toggle-test-led') {
      if (!transport) throw new Error('Conectá una placa primero.');
      const ledId = currentProject()?.config.peripherals.find((item) => item.type === 'led')?.id;
      if (!ledId) throw new Error('Agregá un LED al proyecto.');
      const nextLedState = !manualLedOn;
      const response = await sendToDevice(transport, { cmd: 'test_actuator', id: ledId, value: nextLedState });
      if (response.ok !== true) throw new Error(`No se pudo controlar el LED (${String(response.error ?? 'error_desconocido')}).`);
      manualLedOn = nextLedState;
      setFeedback(`Prueba manual del LED: ${manualLedOn ? 'encendido' : 'apagado'}.`, 'hint');
    }
  } catch (error) {
    setFeedback(errorText(error), 'error');
  } finally {
    refreshSensorPolling();
  }
}

root.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (button) void handleAction(button);
});

root.addEventListener('change', async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  try {
    const project = currentProject();
    if (target.dataset.field === 'project-name' && project) {
      store.rename(project.projectId, target.value);
      render();
    } else if (target.dataset.field === 'device-name' && project) {
      updateProject(project, { ...project.config, device: { ...project.config.device, name: target.value } });
      render();
    } else if (target.dataset.field === 'rule-enabled' && project) {
      const automation = project.config.automations[0];
      if (automation) {
        updateProject(project, {
          ...project.config,
          automations: [{ ...automation, enabled: target.checked }],
        });
        render();
      }
    } else if (target.id === 'import-file' && target.files?.[0]) {
      const imported = store.importProject(await target.files[0].text());
      currentProjectId = imported.projectId;
      tab = 'circuit';
      target.value = '';
      if (connected) await checkSync();
      setFeedback(`Se importó “${imported.projectName}”.`, 'hint');
    }
  } catch (error) {
    setFeedback(errorText(error), 'error');
  }
});

window.addEventListener('beforeunload', () => simulator?.dispose());
window.addEventListener('online', render);
window.addEventListener('offline', () => {
  boardInfo = 'Sin internet. Tus proyectos y el simulador siguen disponibles localmente.';
  render();
});

(window as unknown as { __aulabot: unknown }).__aulabot = {
  useVirtual: (t: VirtualSerialTransport) => connect(t),
  VirtualSerialTransport,
};

render();
