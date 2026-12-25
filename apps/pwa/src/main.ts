/// <reference types="vite-plugin-pwa/client" />

import {
  BOARD_PROFILES,
  busyInfo,
  checkPin,
  DEFAULT_BOARD_PROFILE_ID,
  FIRMWARE_VERSION,
  getBoardProfile,
  getBoardProfileForFamily,
  isAnalogInputPin,
  isBoardProfileId,
  isChipFamily,
  MAX_AUTOMATIONS,
  MAX_RTTTL_CHARS,
  MAX_RTTTL_DURATION_MS,
  MAX_RTTTL_NOTES,
  parseRtttlMelody,
  PROTOCOL_VERSION,
  validateConfig,
  type Automation,
  type BoardProfileId,
  type BootEvent,
  type ChipFamily,
  type Config,
  type Peripheral,
} from '@aulabot/schema';
import './styles.css';
import { registerSW } from 'virtual:pwa-register';
import { FrontendUpdateNotice, registerFrontendUpdates } from './frontendUpdate';
import {
  DEFAULT_PROFILE_NAME,
  PROFILE_AVATAR_IDS,
  ProfileStore,
  type LocalProfile,
  type ProfileAvatarId,
  type ProfileImage,
} from './profiles/ProfileStore';
import { profileAvatarDataUrl, profileAvatarName } from './profiles/avatars';
import {
  applyClarityConsent,
  createBrowserClarityRuntime,
  readClarityConsent,
  saveClarityConsent,
  type ClarityConsentChoice,
} from './clarityConsent';
import { ProjectStore, type CircuitEditorLayout, type ProjectRecord } from './projects/ProjectStore';
import { captureProfileImage, normalizeProfileImage } from './profiles/profileImage';
import {
  clampCircuitPosition,
  componentTitle,
  pointInCircuitSvg,
  renderBoardPreview,
  renderCircuitEditor,
  updateCircuitComponentPosition,
  updateCircuitRuntimeDisplay,
  type CircuitComponentType,
  type CircuitPosition,
  type RuntimeDisplayState,
  type SelectedCircuitWire,
} from './circuit/CircuitBoard';
import { sha256Hex } from './projects/hash';
import { flashFirmware } from './firmware/flasher';
import { type DeviceTransport, type SerialTrafficDirection } from './transport/SerialTransport';
import { DeviceRebootedError } from './transport/DeviceChannel';
import { DeviceSession } from './device/DeviceSession';
import { configTimeoutMessage, probeDeviceAfterTimeout } from './transport/commandRecovery';
import {
  appendCommunicationHistoryEntry,
  newestCommunicationHistoryFirst,
  redactCommunicationLine,
} from './transport/communicationHistory';
import {
  appendDiagnosticLogEntry,
  createDiagnosticBundle,
  formatDiagnosticValue,
  type DiagnosticLogEntry,
  type DiagnosticSeverity,
} from './diagnostics/diagnosticBundle';
import { createGitHubIssueUrl } from './diagnostics/githubIssue';
import { VirtualSerialTransport } from './transport/VirtualSerialTransport';
import { createVirtualDevice } from './transport/VirtualDevice';
import { PortSelectionCancelledError, WebSerialTransport } from './transport/WebSerialTransport';
import { normalizeLocalIpv4, WifiTransport } from './transport/WifiTransport';
import {
  createEmptyTeacherPlan,
  createEmptyTeacherPlanSequence,
  TeacherPlanStore,
  type TeacherPlanDraft,
  type TeacherPlanSequence,
} from './teacher/TeacherPlanStore';
import { initializeApplicationInsights } from './telemetry';

const root = document.querySelector<HTMLElement>('#app');
if (!root) throw new Error('app_root_missing');

const USB_STARTUP_PING_TIMEOUT_MS = 5000;
const CURRENT_APP_VERSION = '0.0.1';
const frontendUpdateNotice = new FrontendUpdateNotice(window.sessionStorage);
let frontendUpdateError = '';
const BOARD_PROFILE_PREFERENCE_KEY = 'aulabot.firmware-board-profile.v1';
const WIFI_PAIRING_CODE_KEY = 'aulabot.wifi-pairing-code.v1';
const WIFI_DEVICE_ADDRESS_KEY = 'aulabot.wifi-device-address.v1';
const clarityProjectId = import.meta.env.VITE_CLARITY_PROJECT_ID?.trim() ?? '';
const clarityRuntime = createBrowserClarityRuntime();
let clarityConsent: ClarityConsentChoice | null = null;
let clarityConsentError = '';
let clarityAdultConfirmation = false;
const profileStore = new ProfileStore();
const store = new ProjectStore();
let activeProfileId: string | undefined;
let projectOwnershipMigrated = false;
let profileDialogMode: 'switch' | 'create' | 'edit' = 'switch';
let profileDraftName = '';
let profileDraftImage: ProfileImage = { kind: 'avatar', avatarId: PROFILE_AVATAR_IDS[0] };
let profileError = '';
let profileCameraStream: MediaStream | undefined;
const teacherPlanStore = new TeacherPlanStore();
if (clarityProjectId) {
  try {
    clarityConsent = readClarityConsent(window.localStorage);
  } catch (error) {
    console.error('clarity_consent_read_failed', error);
    clarityConsentError = 'No se pudo leer la preferencia de analítica. Podés rechazarla o volver a intentarlo.';
  }
  if (clarityConsent === 'accepted') {
    try {
      applyClarityConsent(clarityProjectId, 'accepted', clarityRuntime, handleClarityScriptError);
    } catch (error) {
      console.error('clarity_consent_apply_failed', error);
      clarityConsentError = 'No se pudo iniciar Clarity. Se intentará nuevamente al recargar la aplicación.';
    }
  }
}
const updateServiceWorker = registerFrontendUpdates(registerSW, () => {
  frontendUpdateError = '';
  frontendUpdateNotice.markAvailable();
  refreshFrontendUpdateArea();
}, () => window.location.reload());
function readBoardProfilePreference(): BoardProfileId {
  const savedProfileId = window.localStorage.getItem(BOARD_PROFILE_PREFERENCE_KEY);
  return isBoardProfileId(savedProfileId) ? savedProfileId : DEFAULT_BOARD_PROFILE_ID;
}

let currentProjectId: string | undefined;
let tab: 'circuit' | 'automation' = 'circuit';
let activeScreen: 'landing' | 'project' | 'firmware' | 'teacher' = 'landing';
let teacherPlanDraft: TeacherPlanDraft | undefined;
let teacherPrintUpdateTimer: ReturnType<typeof setTimeout> | undefined;
let browserOnline = navigator.onLine;
let teacherPlanError = '';
let teacherPlanLoaded = false;
let activeDialog: 'device-info' | 'history' | 'wifi' | 'wifi-connect' | 'profile' | 'clarity-consent' | undefined;
/** Dueño único de la conexión. `transport` y `connected` son proyecciones de su estado. */
const session = new DeviceSession();
let transport: DeviceTransport | undefined;
let connected = false;
let detectedChipFamily: ChipFamily | undefined;
let deviceBoardProfileId: BoardProfileId | undefined;
let deviceBoardProfileStored = false;
let firmwareProtocolAvailable = false;
let selectedBoardProfileId = readBoardProfilePreference();
let compatible = false;
let connectionStatus: 'disconnected' | 'connecting' | 'connected' | 'outdated' | 'error' = 'disconnected';
let storageReady = false;
let connectionText = 'Desconectado';
let boardInfo = 'Conectá una placa ESP32 por USB.';
let syncText = 'No verificable';
let loadedConfigHash: string | undefined;
let loadedProjectIds = new Set<string>();
let projectDownloadInProgress = false;
let automationPaused: boolean | undefined;
let feedback = '';
let feedbackKind: 'hint' | 'error' | 'warning' = 'hint';
let boardButtonPressed = false;
let boardLedOn = false;
let sensorValues: Record<string, unknown> = {};
let componentValues: Record<string, unknown> = {};
let runtimeStateAvailable = false;
let flashInProgress = false;
let flashProgress = 0;
let flashPort: SerialPort | undefined;
let sensorPollingTimer: ReturnType<typeof setInterval> | undefined;
let sensorPollingBusy = false;
let sensorPollingFailed = false;
let sensorPollingError = '';
let deviceInfoLoading = false;
let deviceInfoError = '';
let deviceStatus: Record<string, unknown> | undefined;
let deviceConfig: unknown;
type WifiConnectionStatus = 'disabled' | 'connecting' | 'connected' | 'disconnected' | 'error';
interface WifiStatus {
  status: WifiConnectionStatus;
  enabled: boolean;
  configuredSsid: string;
  hasPassword: boolean;
  openNetwork: boolean;
  ssid?: string;
  ip?: string;
  error?: string;
}
interface WifiScanNetwork {
  ssid: string;
  rssi: number;
  secured: boolean;
}
let wifiStatus: WifiStatus | undefined;
let wifiStatusError = '';
let wifiSsid = '';
let wifiPassword = '';
let wifiOpenNetwork = false;
let wifiFormEdited = false;
let wifiNetworks: WifiScanNetwork[] = [];
let wifiScanStatus: 'idle' | 'scanning' | 'complete' | 'error' = 'idle';
let wifiScanError = '';
let wifiScanResultsLoaded = false;
let wifiSaving = false;
let wifiPollingTimer: ReturnType<typeof setInterval> | undefined;
let wifiPollingBusy = false;
let wifiPairingCode = window.localStorage.getItem(WIFI_PAIRING_CODE_KEY) ?? '';
let wifiConnectAddress = window.localStorage.getItem(WIFI_DEVICE_ADDRESS_KEY) ?? '';
let wifiConnectError = '';
let communicationHistory: Array<{
  timestamp: string;
  direction: SerialTrafficDirection | 'firmware' | 'system';
  message: string;
}> = [];
const diagnosticLog: DiagnosticLogEntry[] = [];
let selectedWirePeripheral: SelectedCircuitWire | undefined;
let circuitZoom = 1;
let circuitFitToWidth = false;
let draggingPaletteComponent: { type: CircuitComponentType; pointerId: number } | undefined;
let draggingComponent: {
  peripheralId: string;
  projectId: string;
  offset: CircuitPosition;
  position: CircuitPosition;
  pointerId: number;
} | undefined;

function sendToDevice(
  target: DeviceTransport,
  command: Record<string, unknown>,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  return session.request(command, timeoutMs, target);
}

/** Serializa una secuencia de órdenes en la cola de la sesión actual. */
function enqueueDeviceOperation<T>(operation: () => Promise<T>): Promise<T> {
  return session.enqueue(() => operation());
}

function sessionEventLabel(boot: BootEvent): string {
  return boot.resetReason ? ` (motivo: ${boot.resetReason})` : '';
}

session.subscribe((event) => {
  switch (event.type) {
    case 'state':
      transport = session.transport;
      connected = transport !== undefined;
      return;
    case 'disconnected':
      handleTransportLost(event.transport);
      return;
    case 'rebooted':
      void handleDeviceRebooted(event.transport, event.boot);
      return;
    case 'control-lost':
      if (transport !== event.transport) return;
      recordDiagnosticError(event.error, 'control-heartbeat', false);
      connectionStatus = 'error';
      connectionText = 'Se perdió el control de la placa; se reintentará automáticamente.';
      refreshSensorPolling();
      render();
      return;
    case 'control-restored':
      if (transport !== event.transport) return;
      connectionStatus = compatible ? 'connected' : 'outdated';
      connectionText = 'Conectado';
      recordCommunication('system', 'Se recuperó el control de la placa.');
      refreshSensorPolling();
      render();
      return;
    case 'discarded-line':
      recordDiagnosticLog(
        'warning',
        'serial-discarded-line',
        `${event.reason}: ${redactCommunicationLine(event.line)}`,
        false,
      );
      return;
  }
});

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function projectEquivalentConfig(config: Config): Config {
  return {
    ...config,
    device: {
      ...config.device,
      wifi: { enabled: false, ssid: '', password: '' },
    },
  };
}

function projectEquivalentHash(config: Config): Promise<string> {
  return sha256Hex(JSON.stringify(projectEquivalentConfig(config)));
}

function isCircuitComponentType(value: unknown): value is CircuitComponentType {
  return [
    'button', 'led', 'buzzer', 'passive_buzzer', 'servo', 'ultrasonic',
    'potentiometer', 'photoresistor', 'dht', 'dht11', 'i2c_display',
  ].includes(String(value));
}

function recordCommunication(direction: SerialTrafficDirection | 'firmware' | 'system', line: string) {
  const message = redactCommunicationLine(line);
  appendCommunicationHistoryEntry(communicationHistory, { timestamp: new Date().toISOString(), direction, message });
  const history = document.querySelector<HTMLElement>('#communication-history-log');
  if (history) history.textContent = communicationHistoryMarkup();
}

function recordDiagnosticLog(
  severity: DiagnosticSeverity,
  source: string,
  message: string,
  refresh = true,
): void {
  appendDiagnosticLogEntry(diagnosticLog, {
    timestamp: new Date().toISOString(),
    severity,
    source,
    message,
  });
  if (refresh) refreshDiagnosticDownloadArea();
}

function recordDiagnosticError(error: unknown, source: string, refresh = true): void {
  recordDiagnosticLog('error', source, formatDiagnosticValue(error), refresh);
}

function diagnosticDownloadMarkup(): string {
  const errorCount = diagnosticLog.filter((entry) => entry.severity === 'error').length;
  if (!errorCount) return '';

  return `<section class="diagnostic-download" data-testid="diagnostic-download" role="alert">
    <p>Se registraron ${errorCount} errores. Al pulsar «Reportar error», se descargará el informe JSON y se abrirá GitHub para que lo adjuntes al issue antes de publicarlo.</p>
    <button class="secondary" type="button" data-action="report-diagnostics" data-testid="report-diagnostics" aria-label="Reportar error en GitHub">Reportar error</button>
  </section>`;
}

function refreshDiagnosticDownloadArea(): void {
  const area = root!.querySelector<HTMLElement>('#diagnostic-download-area');
  if (area) area.innerHTML = diagnosticDownloadMarkup();
}

function handleDeviceEvent(event: Record<string, unknown>): void {
  if (event.event !== 'sensors' || !isRecord(event.values)) return;
  sensorValues = { ...sensorValues, ...event.values };
  componentValues = { ...componentValues, ...event.values };
  if (connected && compatible && storageReady && syncText === 'Sincronizada') {
    runtimeStateAvailable = true;
  }
  const project = currentProject();
  const firstButton = project?.config.peripherals.find((item) => item.type === 'button');
  if (firstButton && typeof event.values[firstButton.id] === 'boolean') {
    boardButtonPressed = event.values[firstButton.id] as boolean;
  }
  refreshVisibleCircuitRuntime();
}

function isServoSliderFocused(): boolean {
  return document.activeElement instanceof HTMLInputElement &&
    document.activeElement.matches('[data-servo-angle]');
}

function refreshVisibleCircuitRuntime(): void {
  if (activeScreen !== 'project' || tab !== 'circuit' || draggingComponent || isServoSliderFocused()) return;
  const project = currentProject();
  if (!project) return;

  const stateAvailable = currentRuntimeStateAvailable();
  const state: RuntimeDisplayState = {
    available: stateAvailable,
    buttonPressed: boardButtonPressed,
    ledOn: boardLedOn,
    sensorValues,
    componentValues,
  };
  updateCircuitRuntimeDisplay(root!, project, state);

  const componentValuesOutputs = root!.querySelectorAll<HTMLOutputElement>('[data-component-value]');
  for (const output of componentValuesOutputs) {
    const peripheral = project.config.peripherals.find((item) => item.id === output.dataset.componentValue);
    if (peripheral) output.textContent = componentValueText(peripheral, componentValues[peripheral.id], stateAvailable);
  }

  for (const peripheral of project.config.peripherals) {
    if (peripheral.type !== 'led' || !stateAvailable) continue;
    const value = componentValues[peripheral.id];
    if (typeof value !== 'boolean') continue;
    const control = Array.from(root!.querySelectorAll<HTMLElement>('[data-component-control]'))
      .find((element) => element.dataset.componentControl === peripheral.id);
    if (!control) continue;
    if (control instanceof HTMLButtonElement) {
      control.setAttribute('aria-checked', String(value));
      control.dataset.value = String(!value);
      control.disabled = !canManuallyControlComponents();
      const label = control.querySelector('span:last-child');
      if (label) label.textContent = value ? 'Apagar' : 'Encender';
      continue;
    }

    const ledSwitch = document.createElement('button');
    ledSwitch.className = 'output-state-switch';
    ledSwitch.type = 'button';
    ledSwitch.setAttribute('role', 'switch');
    ledSwitch.setAttribute('aria-label', peripheral.name);
    ledSwitch.setAttribute('aria-checked', String(value));
    ledSwitch.dataset.action = 'set-actuator-state';
    ledSwitch.dataset.componentId = peripheral.id;
    ledSwitch.dataset.componentControl = peripheral.id;
    ledSwitch.dataset.value = String(!value);
    ledSwitch.dataset.testid = `led-state-switch-${peripheral.id}`;
    ledSwitch.disabled = !canManuallyControlComponents();
    const track = document.createElement('span');
    track.className = 'switch-track';
    track.setAttribute('aria-hidden', 'true');
    const thumb = document.createElement('span');
    thumb.className = 'switch-thumb';
    track.append(thumb);
    const label = document.createElement('span');
    label.textContent = value ? 'Apagar' : 'Encender';
    ledSwitch.append(track, label);
    control.replaceWith(ledSwitch);
  }

  const servoSliders = root!.querySelectorAll<HTMLInputElement>('[data-servo-angle]');
  for (const slider of servoSliders) {
    const peripheralId = slider.dataset.servoAngle;
    const angle = peripheralId ? componentValues[peripheralId] : undefined;
    if (typeof angle !== 'number') continue;
    slider.value = String(angle);
    const valueOutput = Array.from(root!.querySelectorAll<HTMLOutputElement>('[data-servo-value]'))
      .find((output) => output.dataset.servoValue === peripheralId);
    if (valueOutput) valueOutput.textContent = `${angle}°`;
  }
}

function communicationHistoryMarkup(): string {
  return newestCommunicationHistoryFirst(communicationHistory)
    .map(({ timestamp, direction, message }) => {
      const label = direction === 'sent'
        ? 'ENVIADO'
        : direction === 'received'
          ? 'RECIBIDO'
          : direction === 'firmware'
            ? 'FIRMWARE'
            : 'INFO';
      return `${new Date(timestamp).toLocaleString('es-AR')} [${label}] ${message}`;
    })
    .join('\n');
}

function connectionStatusLabel(): string {
  switch (connectionStatus) {
    case 'connecting': return 'Conectando';
    case 'connected': return 'Conectado';
    case 'outdated': return 'Firmware o esquema desactualizado/incompatible';
    case 'error': return 'Error de conexión';
    default: return 'Desconectado';
  }
}

function formatUptime(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 'No disponible';
  const seconds = Math.floor(value / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  return hours
    ? `${hours} h ${minutes} min`
    : minutes
      ? `${minutes} min ${remainingSeconds} s`
      : `${remainingSeconds} s`;
}

function initializeProfileContext(): { active: LocalProfile; profiles: LocalProfile[] } {
  const defaultProfile = profileStore.ensureAnonymousProfile();
  const profiles = profileStore.list();
  const savedProfileId = profileStore.getActiveProfileId();
  const active = profiles.find((profile) => profile.profileId === savedProfileId) ?? defaultProfile;
  activeProfileId = active.profileId;
  if (!projectOwnershipMigrated) {
    store.migrateUnownedProjects(defaultProfile.profileId);
    projectOwnershipMigrated = true;
  }
  return { active, profiles };
}

function currentProfile(): LocalProfile {
  const profile = activeProfileId ? profileStore.get(activeProfileId) : undefined;
  if (!profile) throw new Error('perfil_no_encontrado');
  return profile;
}

function currentProject(): ProjectRecord | undefined {
  return currentProjectId && activeProfileId
    ? store.get(currentProjectId, activeProfileId)
    : undefined;
}

function stopProfileCamera(): void {
  profileCameraStream?.getTracks().forEach((track) => track.stop());
  profileCameraStream = undefined;
}

function profileErrorText(error: unknown): string {
  const code = error instanceof DOMException
    ? error.name
    : error instanceof Error
      ? error.message
      : String(error);
  switch (code) {
    case 'nombre_requerido': return 'Escribí un nombre para el perfil.';
    case 'nombre_demasiado_largo': return `El nombre no puede superar 40 caracteres.`;
    case 'nombre_de_perfil_en_uso': return 'Ese nombre ya está en uso en este navegador.';
    case 'perfil_no_encontrado': return 'No se encontró ese perfil local.';
    case 'formato_imagen_invalido': return 'Elegí una imagen JPG, PNG o WebP.';
    case 'imagen_no_disponible': return 'No se pudo procesar la imagen en este navegador.';
    case 'imagen_demasiado_grande': return 'No se pudo reducir la imagen al tamaño permitido.';
    case 'camara_no_lista': return 'La cámara todavía no está lista. Esperá un momento e intentá otra vez.';
    case 'NotAllowedError': return 'No se concedió permiso para usar la cámara.';
    case 'NotFoundError': return 'No se encontró una cámara disponible.';
    default: return `No se pudo guardar el perfil: ${code}.`;
  }
}

function activateProfile(profileId: string): void {
  profileStore.setActiveProfile(profileId);
  activeProfileId = profileId;
  activeScreen = 'project';
  currentProjectId = undefined;
  tab = 'circuit';
  selectedWirePeripheral = undefined;
  runtimeStateAvailable = false;
  sensorValues = {};
  componentValues = {};
  boardButtonPressed = false;
  boardLedOn = false;
  syncText = 'No verificable';
  loadedProjectIds.clear();
  stopSensorPolling();
  stopProfileCamera();
  activeDialog = undefined;
  profileError = '';
  feedback = '';
  render();
  void refreshLoadedProjectMatches().then(render).catch((error: unknown) => {
    setFeedback(`No se pudo actualizar la biblioteca del perfil: ${errorText(error)}.`, 'error');
  });
}

function saveBoardProfilePreference(profileId: BoardProfileId): void {
  selectedBoardProfileId = profileId;
  window.localStorage.setItem(BOARD_PROFILE_PREFERENCE_KEY, profileId);
}

async function persistBoardProfileOnDevice(profileId: BoardProfileId, target: DeviceTransport): Promise<void> {
  const profile = getBoardProfile(profileId);
  if (detectedChipFamily && profile.family !== detectedChipFamily) {
    throw new Error(`El modelo ${profile.name} no coincide con la familia conectada (${detectedChipFamily}).`);
  }
  const response = await sendToDevice(target, { cmd: 'set_board_profile', boardProfileId: profileId });
  if (response.ok !== true || response.boardProfileId !== profileId) {
    throw new Error(`No se pudo guardar el perfil de placa en el ESP32 (${String(response.error ?? 'respuesta_invalida')}).`);
  }
  deviceBoardProfileId = profileId;
  deviceBoardProfileStored = true;
  saveBoardProfilePreference(profileId);
}

function setFeedback(message: string, kind: 'hint' | 'error' | 'warning' = 'hint') {
  if (kind === 'error') recordDiagnosticLog('error', 'application', message, false);
  feedback = message;
  feedbackKind = kind;
  render();
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface DiagnosticsWindow extends Window {
  __aulabotDiagnosticCapture?: (
    severity: DiagnosticSeverity,
    source: string,
    values: readonly unknown[],
  ) => void;
  __aulabotDiagnosticHooksInstalled?: boolean;
}

function installDiagnosticCapture(): void {
  const diagnosticsWindow = window as DiagnosticsWindow;
  diagnosticsWindow.__aulabotDiagnosticCapture = (severity, source, values) => {
    recordDiagnosticLog(severity, source, values.map(formatDiagnosticValue).join(' '));
  };
  if (diagnosticsWindow.__aulabotDiagnosticHooksInstalled) return;

  window.addEventListener('error', (event) => {
    const detail = event.error ?? `${event.message}${event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : ''}`;
    diagnosticsWindow.__aulabotDiagnosticCapture?.('error', 'window.error', [detail]);
  });
  window.addEventListener('unhandledrejection', (event) => {
    diagnosticsWindow.__aulabotDiagnosticCapture?.('error', 'unhandledrejection', [event.reason]);
  });

  const originalError = console.error.bind(console);
  console.error = (...values: Parameters<Console['error']>) => {
    diagnosticsWindow.__aulabotDiagnosticCapture?.('error', 'console.error', values);
    originalError(...values);
  };
  const originalWarn = console.warn.bind(console);
  console.warn = (...values: Parameters<Console['warn']>) => {
    diagnosticsWindow.__aulabotDiagnosticCapture?.('warning', 'console.warn', values);
    originalWarn(...values);
  };
  diagnosticsWindow.__aulabotDiagnosticHooksInstalled = true;
}

function makeProjectName(): string {
  return currentProject()?.projectName ?? 'Mi proyecto';
}

function configValidationMessage(
  config: Config,
  boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID,
): string {
  const validation = validateConfig(config, boardProfileId);
  if (!validation.ok) return validation.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
  if (validation.config.peripherals.some((item) => item.type === 'i2c_display')) {
    return 'El display I²C heredado se conserva en el proyecto, pero no está implementado en esta versión del firmware.';
  }
  return '';
}

function automationReferencesPeripheral(automation: Automation, peripheralId: string): boolean {
  return automation.trigger.sourceId === peripheralId ||
    automation.conditions.some((condition) => condition.sourceId === peripheralId) ||
    automation.actions.some((action) => 'targetId' in action && action.targetId === peripheralId);
}

function defaultAutomation(config: Config): Automation {
  const sensor = config.peripherals.find((item) => item.role === 'sensor');
  if (!sensor) throw new Error('Agregá un sensor en Circuito para definir cuándo se ejecuta la regla.');
  const actuator = config.peripherals.find((item) => item.type === 'led') ??
    config.peripherals.find((item) => item.type === 'servo') ??
    config.peripherals.find((item) => item.type === 'buzzer') ??
    config.peripherals.find((item) => item.type === 'passive_buzzer');
  const index = config.automations.length + 1;
  const baseId = `regla_${index}`;
  let suffix = index;
  let id = baseId;
  while (config.automations.some((automation) => automation.id === id)) id = `regla_${++suffix}`;
  const trigger = sensor.type === 'button'
    ? { kind: 'reading_changed' as const, sourceId: sensor.id, op: 'eq' as const, value: true }
    : sensor.type === 'dht' || sensor.type === 'dht11'
      ? { kind: 'reading_changed' as const, sourceId: sensor.id, sourceField: 'temperatureC' as const, op: 'gte' as const, value: 25 }
      : { kind: 'reading_changed' as const, sourceId: sensor.id, op: 'gt' as const, value: 0 };
  const action: Automation['actions'][number] = actuator?.type === 'led'
    ? { type: 'toggle_led', targetId: actuator.id }
    : actuator?.type === 'servo'
      ? { type: 'set_servo', targetId: actuator.id, angle: 90 }
      : actuator?.type === 'buzzer'
        ? { type: 'set_buzzer', targetId: actuator.id, state: true, durationMs: 1000 }
        : actuator?.type === 'passive_buzzer'
          ? { type: 'play_melody', targetId: actuator.id, rtttl: 'Aula:d=4,o=5,b=120:c,p,g' }
          : { type: 'delay', durationMs: 0 };
  return {
    id,
    name: `Regla ${index}`,
    enabled: true,
    authoringMode: 'form',
    trigger,
    conditions: [],
    actions: [action],
    cooldownMs: 0,
  };
}

function addAutomation(config: Config): Config {
  if (config.automations.length >= MAX_AUTOMATIONS) {
    throw new Error(`El proyecto admite hasta ${MAX_AUTOMATIONS} reglas.`);
  }
  return {
    ...config,
    automations: [...config.automations, defaultAutomation(config)],
  };
}

function addSimpleAutomation(config: Config): Config {
  if (config.automations.length >= MAX_AUTOMATIONS) {
    throw new Error(`El proyecto admite hasta ${MAX_AUTOMATIONS} reglas.`);
  }
  const button = config.peripherals.find((item) => item.type === 'button');
  const led = config.peripherals.find((item) => item.type === 'led');
  if (!button || !led) throw new Error('Agregá un botón y un LED en Circuito para usar esta regla.');
  const index = config.automations.length + 1;
  let id = `regla_${index}`;
  let suffix = index;
  while (config.automations.some((automation) => automation.id === id)) id = `regla_${++suffix}`;
  const automation: Automation = {
    id,
    name: 'Botón alterna LED',
    enabled: true,
    authoringMode: 'form',
    trigger: { kind: 'reading_changed', sourceId: button.id, op: 'eq', value: true },
    conditions: [],
    actions: [{ type: 'toggle_led', targetId: led.id }],
    cooldownMs: 0,
  };
  return { ...config, automations: [...config.automations, automation] };
}

function isSimpleButtonLedAutomation(automation: Automation, config: Config): boolean {
  const button = config.peripherals.find((item) => item.type === 'button');
  const led = config.peripherals.find((item) => item.type === 'led');
  const action = automation.actions[0];
  return Boolean(
    automation.name === 'Botón alterna LED' &&
    button &&
    led &&
    automation.trigger.kind === 'reading_changed' &&
    automation.trigger.sourceId === button.id &&
    automation.trigger.op === 'eq' &&
    automation.trigger.value === true &&
    automation.conditions.length === 0 &&
    automation.actions.length === 1 &&
    action?.type === 'toggle_led' &&
    action.targetId === led.id &&
    automation.cooldownMs === 0,
  );
}

function newCondition(sensor: Peripheral): Automation['conditions'][number] {
  return sensor.type === 'button'
    ? { kind: 'reading_compare', sourceId: sensor.id, op: 'eq', value: true }
    : sensor.type === 'dht' || sensor.type === 'dht11'
      ? { kind: 'reading_compare', sourceId: sensor.id, sourceField: 'temperatureC', op: 'gte', value: 25 }
      : { kind: 'reading_compare', sourceId: sensor.id, op: 'gt', value: 0 };
}

function setAutomation(
  project: ProjectRecord,
  index: number,
  update: (automation: Automation) => Automation,
  renderAfterUpdate = true,
): void {
  const automation = project.config.automations[index];
  if (!automation) throw new Error('La regla que querés editar ya no existe.');
  const automations = [...project.config.automations];
  automations[index] = update(automation);
  updateProject(project, { ...project.config, automations });
  if (renderAfterUpdate) render();
}

function availableActionTargets(config: Config, type: Automation['actions'][number]['type']): Peripheral[] {
  return config.peripherals.filter((peripheral) => {
    if (type === 'set_led' || type === 'toggle_led') return peripheral.type === 'led';
    if (type === 'set_servo') return peripheral.type === 'servo';
    if (type === 'set_buzzer') return peripheral.type === 'buzzer';
    if (type === 'play_melody') return peripheral.type === 'passive_buzzer';
    return false;
  });
}

function newAction(
  type: Automation['actions'][number]['type'],
  config: Config,
): Automation['actions'][number] {
  const target = availableActionTargets(config, type)[0];
  if (type === 'delay') return { type, durationMs: 0 };
  if (!target) throw new Error('Agregá al circuito un componente compatible con esta acción.');
  if (type === 'set_led') return { type, targetId: target.id, state: true };
  if (type === 'toggle_led') return { type, targetId: target.id };
  if (type === 'set_servo') return { type, targetId: target.id, angle: 90 };
  if (type === 'set_buzzer') return { type, targetId: target.id, state: true, durationMs: 1000 };
  return { type: 'play_melody', targetId: target.id, rtttl: 'Aula:d=4,o=5,b=120:c,p,g' };
}

function automationControlChanged(
  target: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
): boolean {
  const field = target.dataset.automationField;
  if (!field) return false;
  if (field === 'action-rtttl') {
    try {
      parseRtttlMelody(target.value);
    } catch {
      return true;
    }
  }
  const project = currentProject();
  const ruleIndex = Number(target.dataset.ruleIndex);
  if (!project || !Number.isInteger(ruleIndex) || ruleIndex < 0) return true;
  const actionIndex = Number(target.dataset.actionIndex);
  const conditionIndex = Number(target.dataset.conditionIndex);
  const renderAfterUpdate = field === 'trigger-source' ||
    field === 'condition-source' ||
    field === 'action-type';
  setAutomation(project, ruleIndex, (automation) => {
    if (field === 'name') return { ...automation, name: target.value };
    if (field === 'enabled' && target instanceof HTMLInputElement) {
      return { ...automation, enabled: target.checked };
    }
    if (field === 'trigger-source') {
      const sensor = project.config.peripherals.find((item) => item.id === target.value && item.role === 'sensor');
      if (!sensor) return automation;
      const defaults = newCondition(sensor);
      return { ...automation, trigger: { ...defaults, kind: 'reading_changed' } as Automation['trigger'] };
    }
    if (field === 'trigger-measurement') {
      if (target.value !== 'temperatureC' && target.value !== 'humidityPct') return automation;
      return { ...automation, trigger: { ...automation.trigger, sourceField: target.value } };
    }
    if (field === 'trigger-op') {
      const op = target.value as Automation['trigger']['op'];
      const trigger = typeof automation.trigger.value === 'boolean'
        ? { ...automation.trigger, op: op as 'eq' | 'neq' }
        : { ...automation.trigger, op };
      return { ...automation, trigger };
    }
    if (field === 'trigger-value') {
      const sensor = project.config.peripherals.find((item) => item.id === automation.trigger.sourceId);
      const value = sensor?.type === 'button' ? target.value === 'true' : Number(target.value);
      return { ...automation, trigger: { ...automation.trigger, value } as Automation['trigger'] };
    }
    if (field.startsWith('condition-') && Number.isInteger(conditionIndex)) {
      const conditions = [...automation.conditions];
      let condition = conditions[conditionIndex];
      if (!condition) return automation;
      if (field === 'condition-source') {
        const sensor = project.config.peripherals.find((item) => item.id === target.value && item.role === 'sensor');
        if (!sensor) return automation;
        condition = newCondition(sensor);
      } else if (field === 'condition-measurement') {
        if (condition.kind !== 'reading_compare' ||
            (target.value !== 'temperatureC' && target.value !== 'humidityPct')) return automation;
        condition = { ...condition, sourceField: target.value };
      } else if (field === 'condition-op') {
        if (condition.kind !== 'reading_compare') return automation;
        condition = { ...condition, op: target.value as typeof condition.op };
      } else if (field === 'condition-value') {
        const sensor = project.config.peripherals.find((item) => item.id === condition.sourceId);
        const value = sensor?.type === 'button' ? target.value === 'true' : Number(target.value);
        if (condition.kind === 'state_eq') condition = { ...condition, value };
        else condition = { ...condition, value };
      }
      conditions[conditionIndex] = condition;
      return { ...automation, conditions };
    }
    if (field.startsWith('action-') && Number.isInteger(actionIndex)) {
      const actions = [...automation.actions];
      let action = actions[actionIndex];
      if (!action) return automation;
      if (field === 'action-type') {
        const type = target.value as Automation['actions'][number]['type'];
        action = newAction(type, project.config);
      } else if (field === 'action-target' && 'targetId' in action) {
        action = { ...action, targetId: target.value } as Automation['actions'][number];
      } else if (field === 'action-state' && target instanceof HTMLInputElement &&
          (action.type === 'set_led' || action.type === 'set_buzzer')) {
        action = { ...action, state: target.checked };
      } else if (field === 'action-angle' && action.type === 'set_servo') {
        action = { ...action, angle: Number(target.value) };
      } else if (field === 'action-duration') {
        if (action.type === 'delay') action = { ...action, durationMs: Number(target.value) };
        else if (action.type === 'set_buzzer') action = { ...action, durationMs: Number(target.value) };
      } else if (field === 'action-rtttl' && action.type === 'play_melody') {
        action = { ...action, rtttl: target.value };
      }
      actions[actionIndex] = action;
      return { ...automation, actions };
    }
    return automation;
  }, renderAfterUpdate);
  return true;
}

function updateProject(
  project: ProjectRecord,
  config: Config,
  editorLayout: CircuitEditorLayout | undefined = project.editorLayout,
  boardProfileId: BoardProfileId = project.boardProfileId,
): ProjectRecord {
  const saved = store.save({ ...project, config, editorLayout, boardProfileId });
  loadedProjectIds.delete(project.projectId);
  runtimeStateAvailable = false;
  sensorValues = {};
  componentValues = {};
  sensorPollingFailed = false;
  sensorPollingError = '';
  if (connected) syncText = 'Pendiente de envío';
  return saved;
}

function nextSafePin(
  config: Config,
  type: CircuitComponentType,
  pinName: string,
  boardProfileId: BoardProfileId,
): number {
  const preferred = type === 'button' ? 26 : type === 'led' || type === 'servo' ? 25 : -1;
  const direction = type === 'button' || type === 'potentiometer' || type === 'photoresistor' ||
    (type === 'ultrasonic' && pinName === 'echo')
    ? 'input'
    : 'output';
  const usedPins = new Set(config.peripherals.flatMap((item) => Object.values(item.pins)));
  const profilePins = getBoardProfile(boardProfileId).headers
    .flatMap((header) => header.pins.flatMap((headerPin) => headerPin.gpio === undefined ? [] : [headerPin.gpio]));
  const candidates = [preferred, ...profilePins];
  const pin = candidates.find((candidate, index) =>
    candidates.indexOf(candidate) === index &&
    candidate >= 0 &&
    !usedPins.has(candidate) &&
    (() => {
      const issue = checkPin(candidate, direction, boardProfileId);
      return issue === null &&
        (!(type === 'potentiometer' || type === 'photoresistor') || isAnalogInputPin(candidate, boardProfileId));
    })(),
  );
  if (pin === undefined) throw new Error('No quedan pines seguros disponibles para este componente.');
  return pin;
}

function circuitPinDirection(peripheral: Peripheral, pinName: string): 'input' | 'output' {
  return pinName === 'trig' || peripheral.role === 'actuator' ||
    peripheral.type === 'dht' || peripheral.type === 'dht11' ? 'output' : 'input';
}

function addCircuitComponent(type: CircuitComponentType, position?: CircuitPosition): void {
  const project = currentProject();
  if (!project) throw new Error('Abrí un proyecto antes de agregar componentes.');
  if (project.config.peripherals.length >= 20) throw new Error('El proyecto admite hasta 20 componentes.');
  const names: Record<CircuitComponentType, string> = {
    button: 'Botón', led: 'LED', buzzer: 'Zumbador pasivo', passive_buzzer: 'Zumbador pasivo',
    servo: 'Servo SG90', ultrasonic: 'HC-SR04', dht: 'DHT11', dht11: 'DHT11',
    potentiometer: 'Potenciómetro', photoresistor: 'Fotoresistencia', i2c_display: 'Display I²C',
  };
  const idBase = type === 'button' || type === 'led' ? type : type.replace('passive_', '');
  const matchingIds = project.config.peripherals.filter((item) => item.id === idBase || item.id.startsWith(`${idBase}_`));
  const id = matchingIds.length ? `${idBase}_${matchingIds.length + 1}` : idBase;
  const pins: Record<string, number> = type === 'ultrasonic'
    ? {
        trig: nextSafePin(project.config, type, 'trig', project.boardProfileId),
        echo: -1,
      }
    : { signal: nextSafePin(project.config, type, 'signal', project.boardProfileId) };
  if (type === 'ultrasonic') pins.echo = nextSafePin(
    { ...project.config, peripherals: [...project.config.peripherals, { id, name: names[type], type, role: 'sensor', pins: { trig: pins.trig }, config: {} } as Peripheral] },
    type,
    'echo',
    project.boardProfileId,
  );
  const role: Peripheral['role'] = type === 'led' || type === 'servo' || type === 'buzzer' || type === 'passive_buzzer'
    ? 'actuator'
    : 'sensor';
  const peripheral: Peripheral = {
    id,
    name: matchingIds.length ? `${names[type]} ${matchingIds.length + 1}` : names[type],
    type,
    role,
    pins,
    config: type === 'button' ? { activeLow: true, internalPullup: true, debounceMs: 50 }
      : type === 'led' ? { activeLow: false, pwm: false }
        : {},
  };
  const editorLayout = {
    ...project.editorLayout,
    components: {
      ...project.editorLayout?.components,
      [id]: clampCircuitPosition(position ?? { x: project.config.peripherals.length % 2 ? 850 : 190, y: 130 + Math.floor(project.config.peripherals.length / 2) * 148 }),
    },
  };
  updateProject(project, { ...project.config, peripherals: [...project.config.peripherals, peripheral] }, editorLayout);
  feedback = `${peripheral.name} agregado con sus terminales asignados a GPIO ${Object.values(pins).join(' y GPIO')}.`;
}

function connectCircuitComponent(peripheralId: string, pinName: string, pin: number): void {
  const project = currentProject();
  if (!project) throw new Error('Abrí un proyecto antes de conectar componentes.');
  const peripheral = project.config.peripherals.find((item) => item.id === peripheralId);
  if (!peripheral) throw new Error('Agregá el componente antes de conectarlo.');
  const analog = peripheral.type === 'potentiometer' || peripheral.type === 'photoresistor';
  const direction = circuitPinDirection(peripheral, pinName);
  const issue = checkPin(pin, direction, project.boardProfileId);
  if (issue && issue !== 'strapping') {
    throw new Error(`GPIO${pin} no es válido para ${peripheral.name} (${issue}).`);
  }
  if (analog && !isAnalogInputPin(pin, project.boardProfileId)) {
    throw new Error(`GPIO${pin} no admite ADC1 en ${getBoardProfile(project.boardProfileId).name}.`);
  }
  if (project.config.peripherals.some((item) =>
    item.id !== peripheral.id && Object.values(item.pins).includes(pin))) {
    throw new Error(`GPIO${pin} ya está conectado a otro componente.`);
  }
  const peripherals = project.config.peripherals.map((item) =>
    item.id === peripheral.id ? { ...item, pins: { ...item.pins, [pinName]: pin } } : item,
  );
  updateProject(project, { ...project.config, peripherals });
  selectedWirePeripheral = undefined;
  feedback = issue === 'strapping'
    ? `Conexión guardada en GPIO${pin}. Atención: es un pin de arranque especial.`
    : `Conexión guardada: ${peripheral.name} · ${pinName.toUpperCase()} → GPIO${pin}.`;
  feedbackKind = issue === 'strapping' ? 'warning' : 'hint';
}

function removeCircuitComponent(peripheralId: string): void {
  const project = currentProject();
  if (!project) return;
  const peripheral = project.config.peripherals.find((item) => item.id === peripheralId);
  if (!peripheral) return;
  const matchingAutomation = project.config.automations.some((automation) =>
    automationReferencesPeripheral(automation, peripheralId));
  const message = matchingAutomation
    ? `¿Quitar ${peripheral.name} y la regla que lo usa?`
    : `¿Quitar ${peripheral.name} del tablero?`;
  if (!window.confirm(message)) return;
  const editorLayout = { ...project.editorLayout, components: { ...project.editorLayout?.components } };
  delete editorLayout.components?.[peripheralId];
  if (peripheral.type === 'button') delete editorLayout.button;
  if (peripheral.type === 'led') delete editorLayout.led;
  updateProject(project, {
    ...project.config,
    peripherals: project.config.peripherals.filter((item) => item.id !== peripheral.id),
    automations: project.config.automations.filter((automation) =>
      !automationReferencesPeripheral(automation, peripheralId)),
  }, editorLayout);
  selectedWirePeripheral = undefined;
  feedback = `${peripheral.name} quitado del tablero.`;
  render();
}

function isSerialConfigurationTransport(
  target: DeviceTransport | undefined,
): target is WebSerialTransport | VirtualSerialTransport {
  return target instanceof WebSerialTransport || target instanceof VirtualSerialTransport;
}

/** La sesión informó que el cable o la red se perdió: limpia la vista de la placa. */
function handleTransportLost(lost: DeviceTransport): void {
  stopSensorPolling();
  detectedChipFamily = undefined;
  deviceBoardProfileId = undefined;
  deviceBoardProfileStored = false;
  firmwareProtocolAvailable = false;
  firmwareUpdateAlertDismissed = false;
  deviceBoardProfileMismatch = false;
  compatible = false;
  loadedConfigHash = undefined;
  loadedProjectIds.clear();
  connectionStatus = 'disconnected';
  runtimeStateAvailable = false;
  sensorValues = {};
  componentValues = {};
  if (activeDialog === 'device-info' || activeDialog === 'wifi' || activeDialog === 'wifi-connect') {
    if (activeDialog === 'wifi') stopWifiPolling();
    activeDialog = undefined;
  }
  connectionText = lost instanceof WifiTransport
    ? 'Se perdió la conexión Wi-Fi local'
    : 'Se desconectó el cable, revisá la conexión';
  boardInfo = 'La placa puede seguir ejecutando la última configuración cargada.';
  syncText = 'No verificable';
  automationPaused = undefined;
  render();
}

/**
 * La placa avisó que se reinició: las órdenes manuales pendientes se perdieron y la concesión
 * se recupera en la sesión. Aquí solo se vuelve a leer su estado para que la vista sea fiel.
 */
async function handleDeviceRebooted(target: DeviceTransport, boot: BootEvent): Promise<void> {
  recordCommunication('system', `La placa se reinició${sessionEventLabel(boot)}.`);
  if (!compatible || transport !== target) return;
  pendingComponentCommands.clear();
  pendingServoAngles.clear();
  runtimeStateAvailable = false;
  if (boot.resetReason === 'brownout') {
    setFeedback('El ESP32 se reinició por un brownout. Revisá la alimentación USB y desconectá temporalmente los actuadores.', 'warning');
  }
  try {
    const status = await sendToDevice(target, { cmd: 'get_status' });
    session.rememberBootId(status.bootId);
    automationPaused = typeof status.safeMode === 'boolean' ? status.safeMode : undefined;
    await checkSync();
  } catch (error) {
    recordDiagnosticError(error, 'reboot-status');
  }
  refreshSensorPolling();
  render();
}

function connect(t: DeviceTransport): Promise<void> {
  return (async () => {
    try {
      loadedConfigHash = undefined;
      loadedProjectIds.clear();
      detectedChipFamily = undefined;
      deviceBoardProfileId = undefined;
      deviceBoardProfileStored = false;
      firmwareProtocolAvailable = false;
      firmwareUpdateAlertDismissed = false;
      deviceBoardProfileMismatch = false;
      connectionStatus = 'connecting';
      connectionText = 'Conectando';
      automationPaused = undefined;
      sensorPollingFailed = false;
      sensorPollingError = '';
      t.onTraffic((direction, line) => recordCommunication(direction, line));
      t.onEvent(handleDeviceEvent);
      render();
      await session.open(t);
      flashPort = t instanceof WebSerialTransport ? t.getConnectedPort() : undefined;
      runtimeStateAvailable = false;
      sensorValues = {};
      componentValues = {};
      sensorPollingFailed = false;
      sensorPollingError = '';
      compatible = false;
      connectionText = 'Conectado';
      boardInfo = t instanceof WifiTransport
        ? 'Red local alcanzada. Verificando firmware AulaBot…'
        : 'Puerto abierto. Verificando firmware AulaBot…';
      syncText = 'No verificable';
      render();
      let recoveredStatus: Record<string, unknown> | undefined;
      let ping: Record<string, unknown>;
      try {
        ping = await sendToDevice(
          t,
          { cmd: 'ping' },
          t instanceof WebSerialTransport ? USB_STARTUP_PING_TIMEOUT_MS : 2000,
        );
      } catch (error) {
        if (!(t instanceof WebSerialTransport &&
            t.brownoutDetected &&
            error instanceof Error &&
            error.message === 'timeout')) {
          throw error;
        }
        recoveredStatus = await enqueueDeviceOperation(() => probeDeviceAfterTimeout(t));
        if (!recoveredStatus) throw error;
        ping = { ok: true, pong: true };
      }
      if (ping.ok !== true || ping.pong !== true) {
        if (typeof ping.error === 'string') {
          throw new Error(ping.error === 'pairing_invalid'
            ? 'El código de emparejamiento no es válido.'
            : ping.error === 'pairing_required'
              ? 'La placa todavía no tiene un código de emparejamiento. Conectala por USB para configurarla.'
              : `No se pudo consultar la placa (${ping.error}).`);
        }
        connectionStatus = 'error';
        connectionText = t instanceof WifiTransport ? 'La placa no respondió por Wi-Fi' : 'Puerto abierto, sin respuesta';
        boardInfo = t instanceof WifiTransport
          ? 'Verificá que la IP corresponda a la placa y que ambos equipos estén en la misma red.'
          : 'La placa no respondió al ping. Podés intentar el flasheo de recuperación.';
        activeScreen = 'firmware';
        render();
        return;
      }
      let control = await session.claimControl();
      const controlTaken = busyInfo(control)?.scope === 'control';
      if (controlTaken && t instanceof WebSerialTransport) {
        if (window.confirm('Otra conexión está controlando la placa. ¿Tomar el control por USB?')) {
          control = await session.claimControl(true);
        }
      }
      // Un firmware anterior al protocolo de control responde ping pero no conoce claim_control.
      const legacyFirmware = control.ok !== true && control.error === 'unknown_cmd';
      if (control.ok !== true && !legacyFirmware) {
        throw new Error(busyInfo(control)?.scope === 'control'
          ? 'La placa está ocupada por otro controlador. Esperá a que se desconecte o tomá el control por USB.'
          : `No se pudo tomar el control de la placa (${String(control.error ?? 'error_desconocido')}).`);
      }
      const status = recoveredStatus ?? await sendToDevice(t, { cmd: 'get_status' });
      session.rememberBootId(status.bootId);
      detectedChipFamily = isChipFamily(status.chipFamily) ? status.chipFamily : undefined;
      firmwareProtocolAvailable = !legacyFirmware &&
        status.fw === FIRMWARE_VERSION &&
        status.protocol === PROTOCOL_VERSION &&
        status.schemaVersion === '1.0';
      session.strictCorrelation = firmwareProtocolAvailable && t instanceof WebSerialTransport;
      storageReady = status.storageReady === true;
      const reportedBoardProfileId = isBoardProfileId(status.boardProfileId) &&
        detectedChipFamily &&
        getBoardProfile(status.boardProfileId).family === detectedChipFamily
        ? status.boardProfileId
        : undefined;
      deviceBoardProfileMismatch = status.boardProfileId !== undefined &&
        status.boardProfileId !== null &&
        reportedBoardProfileId === undefined;
      deviceBoardProfileStored = status.boardProfileStored === true && reportedBoardProfileId !== undefined;
      deviceBoardProfileId = reportedBoardProfileId;
      let profilePersistenceError = '';
      if (detectedChipFamily) {
        const selectedProfile = getBoardProfile(selectedBoardProfileId);
        const profileToUse = selectedProfile.family === detectedChipFamily
          ? selectedBoardProfileId
          : reportedBoardProfileId ?? getBoardProfileForFamily(detectedChipFamily).id;
        if (deviceBoardProfileStored && reportedBoardProfileId) {
          saveBoardProfilePreference(reportedBoardProfileId);
        } else {
          saveBoardProfilePreference(profileToUse);
          if (firmwareProtocolAvailable && storageReady) {
            try {
              await persistBoardProfileOnDevice(profileToUse, t);
            } catch (error) {
              recordDiagnosticError(error, 'profile-persistence', false);
              profilePersistenceError = errorText(error);
            }
          }
        }
      }
      compatible = firmwareProtocolAvailable &&
        deviceBoardProfileId !== undefined &&
        detectedChipFamily !== undefined &&
        getBoardProfile(deviceBoardProfileId).family === detectedChipFamily;
      connectionStatus = compatible ? 'connected' : 'outdated';
      flashPort = undefined;
      automationPaused = typeof status.safeMode === 'boolean' ? status.safeMode : undefined;
      if (status.ok === true && typeof status.safeMode === 'boolean') {
        pendingComponentCommands.clear();
        pendingServoAngles.clear();
      }
      const familyStatus = detectedChipFamily
        ? ` · ${detectedChipFamily} detectado${deviceBoardProfileId ? ` · ${getBoardProfile(deviceBoardProfileId).name}` : ''}`
        : ' · no se pudo detectar la familia; elegi la placa manualmente';
      boardInfo = compatible
        ? `Firmware AulaBot ${String(status.fw)} · esquema ${String(status.schemaVersion)}${storageReady ? '' : ' · almacenamiento sin inicializar'}${deviceBoardProfileStored ? '' : ' · perfil sin guardar'}${profilePersistenceError ? ` · ${profilePersistenceError}` : ''}${familyStatus}`
        : `${t instanceof WifiTransport ? 'La placa respondió por Wi-Fi, pero' : 'Puerto abierto, pero'} el firmware o el esquema no son compatibles.${familyStatus}`;
      syncText = 'No verificable';
      if (compatible) await checkSync();
      if (status.powerProtection === true) {
        setFeedback('El ESP32 se reinició por un brownout y arrancó con el circuito pausado para protegerse. Revisá la alimentación de los actuadores antes de iniciarlo.', 'warning');
      }
      render();
    } catch (error) {
      if (t instanceof WifiTransport && connected) {
        try {
          await session.close();
        } catch (disconnectError) {
          recordDiagnosticError(disconnectError, 'wifi-connect-cleanup', false);
        }
      }
      if (error instanceof PortSelectionCancelledError) {
        compatible = false;
        connectionStatus = 'disconnected';
        loadedConfigHash = undefined;
        loadedProjectIds.clear();
        connectionText = 'Desconectado';
        boardInfo = 'Conectá una placa ESP32 por USB.';
        syncText = 'No verificable';
        automationPaused = undefined;
        runtimeStateAvailable = false;
        render();
        return;
      }
      recordDiagnosticError(error, 'connection', false);
      connectionStatus = 'error';
      const diagnosis = serialTimeoutDiagnosis(error, t);
      if (diagnosis) recordDiagnosticLog('error', 'connection-diagnosis', diagnosis.title, false);
      const brownoutHint = t instanceof WebSerialTransport && t.brownoutDetected
        ? ' El ESP32 informó un brownout; revisá la alimentación USB y desconectá temporalmente los actuadores.'
        : '';
      loadedConfigHash = undefined;
      loadedProjectIds.clear();
      if (diagnosis) {
        compatible = false;
        firmwareProtocolAvailable = false;
        connectionText = diagnosis.title;
        boardInfo = diagnosis.detail;
      } else if (connected) {
        compatible = false;
        detectedChipFamily = undefined;
        deviceBoardProfileId = undefined;
        deviceBoardProfileStored = false;
        firmwareProtocolAvailable = false;
        connectionText = t instanceof WifiTransport ? `No se pudo verificar la placa por Wi-Fi: ${errorText(error)}` : 'Puerto abierto, sin respuesta';
        boardInfo = t instanceof WifiTransport
          ? 'Revisá la dirección local, el código de emparejamiento y el permiso de red del navegador.'
          : `Puerto abierto, pero no se pudo verificar el firmware: ${errorText(error)}.${brownoutHint}`;
        activeScreen = 'firmware';
      } else {
        connectionText = `No se pudo conectar: ${errorText(error)}`;
        boardInfo = t instanceof WifiTransport
          ? 'Revisá la dirección local, el código de emparejamiento y el permiso de red del navegador.'
          : `Revisá el puerto, el cable y que la placa tenga firmware AulaBot.${brownoutHint}`;
      }
      render();
    }
  })();
}

async function checkSync(): Promise<void> {
  const project = currentProject();
  if (!transport || !compatible) {
    loadedConfigHash = undefined;
    loadedProjectIds.clear();
    syncText = 'No verificable';
    return;
  }
  const response = await sendToDevice(transport, { cmd: 'get_config_hash' });
  if (response.ok !== true || response.configLoaded !== true ||
      typeof response.projectConfigHash !== 'string') {
    loadedConfigHash = undefined;
    loadedProjectIds.clear();
    syncText = !project
      ? 'No verificable'
      : deviceBoardProfileId && project.boardProfileId !== deviceBoardProfileId
        ? 'Perfil de placa distinto'
        : 'Pendiente de envío';
    return;
  }
  loadedConfigHash = response.projectConfigHash;
  await refreshLoadedProjectMatches();
  if (!project) {
    syncText = 'No verificable';
    return;
  }
  if (!deviceBoardProfileId || project.boardProfileId !== deviceBoardProfileId) {
    syncText = 'Perfil de placa distinto';
    return;
  }
  if (!deviceBoardProfileStored) {
    syncText = 'Perfil de placa no guardado';
    return;
  }
  if (configValidationMessage(project.config, project.boardProfileId)) {
    syncText = 'Configuración inválida';
    return;
  }
  const localHash = await projectEquivalentHash(project.config);
  syncText = response.projectConfigHash === localHash ? 'Sincronizada' : 'Pendiente de envío';
}

async function refreshLoadedProjectMatches(): Promise<void> {
  const expectedHash = loadedConfigHash;
  const expectedProfileId = activeProfileId;
  if (!connected || !compatible || !expectedHash || !expectedProfileId) {
    loadedProjectIds.clear();
    return;
  }
  const matches = await Promise.all(store.list(expectedProfileId).map(async (project) => {
    const hash = await projectEquivalentHash(project.config);
    return deviceBoardProfileStored &&
      project.boardProfileId === deviceBoardProfileId &&
      hash === expectedHash
      ? project.projectId
      : undefined;
  }));
  if (
    !connected ||
    !compatible ||
    activeProfileId !== expectedProfileId ||
    loadedConfigHash !== expectedHash
  ) return;
  loadedProjectIds = new Set(matches.filter((projectId): projectId is string => projectId !== undefined));
}

async function downloadEspProject(): Promise<void> {
  if (!connected || !compatible || !transport || !loadedConfigHash || loadedProjectIds.size > 0) {
    throw new Error('No hay una configuración desconocida disponible para descargar desde el ESP32.');
  }
  projectDownloadInProgress = true;
  render();
  try {
    const response = await sendToDevice(transport, { cmd: 'get_config' });
    if (response.ok !== true || !isRecord(response.config)) {
      throw new Error(`No se pudo leer la configuración del ESP32 (${String(response.error ?? 'respuesta_invalida')}).`);
    }
    const boardProfileId = deviceBoardProfileId;
    if (!boardProfileId || !deviceBoardProfileStored) {
      throw new Error('El ESP32 todavía no tiene un perfil de placa guardado.');
    }
    const validation = validateConfig(response.config, boardProfileId);
    if (!validation.ok) {
      throw new Error(`La configuración del ESP32 no es válida: ${validation.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}`);
    }

    const projectConfig = projectEquivalentConfig(validation.config);
    loadedConfigHash = await projectEquivalentHash(projectConfig);
    await refreshLoadedProjectMatches();
    if (loadedProjectIds.size > 0) {
      feedback = 'La configuración ya coincide con un proyecto de la biblioteca; no se creó un duplicado.';
    } else {
      const ownerProfileId = activeProfileId;
      if (!ownerProfileId) throw new Error('perfil_no_encontrado');
      const project = store.createFromConfig(projectConfig, ownerProfileId, boardProfileId);
      await refreshLoadedProjectMatches();
      feedback = `Se descargó “${project.projectName}” desde el ESP32.`;
    }
    feedbackKind = 'hint';
  } finally {
    projectDownloadInProgress = false;
    render();
  }
}

async function refreshAutomationPaused(): Promise<boolean> {
  if (!transport || !compatible) {
    automationPaused = undefined;
    throw new Error('Conectá primero un ESP32 compatible.');
  }
  const status = await sendToDevice(transport, { cmd: 'get_status' });
  if (status.ok !== true || typeof status.safeMode !== 'boolean') {
    automationPaused = undefined;
    throw new Error('No se pudo verificar el estado de las automatizaciones.');
  }
  automationPaused = status.safeMode;
  for (const [id, commandState] of pendingComponentCommands) {
    if (commandState === 'reconnect-required') {
      pendingComponentCommands.delete(id);
      pendingServoAngles.delete(id);
    }
  }
  return automationPaused;
}

async function initializeStorage(): Promise<boolean> {
  if (!transport || !compatible || storageReady) {
    throw new Error('El almacenamiento no requiere inicialización.');
  }
  if (!window.confirm('El sistema de archivos de la placa no se pudo montar. Formatearlo puede borrar los datos inaccesibles que queden en LittleFS. Tus proyectos locales se conservan. ¿Inicializar?')) return false;
  const response = await sendToDevice(transport, { cmd: 'format_storage', confirm: true });
  if (response.ok !== true) throw new Error(`No se pudo inicializar LittleFS (${String(response.error ?? 'error_desconocido')}).`);
  const status = await sendToDevice(transport, { cmd: 'get_status' });
  storageReady = status.storageReady === true;
  if (!storageReady) throw new Error('LittleFS respondió a la inicialización, pero sigue sin estar disponible.');
  if (deviceBoardProfileId) await persistBoardProfileOnDevice(deviceBoardProfileId, transport);
  await checkSync();
  return true;
}

async function selectFirmwareBoardProfile(profileId: BoardProfileId): Promise<void> {
  const profile = getBoardProfile(profileId);
  if (detectedChipFamily && profile.family !== detectedChipFamily) {
    throw new Error(`El perfil seleccionado no corresponde a la familia ${detectedChipFamily} detectada.`);
  }
  if (connected && firmwareProtocolAvailable) {
    if (!transport) throw new Error('No hay una conexión serie disponible para guardar el perfil.');
    if (!storageReady) throw new Error('Inicializá LittleFS antes de guardar el perfil.');
    await persistBoardProfileOnDevice(profileId, transport);
    await checkSync();
    feedback = `Perfil ${profile.name} guardado en el ESP32.`;
    feedbackKind = 'hint';
  } else {
    saveBoardProfilePreference(profileId);
    feedback = `Perfil ${profile.name} seleccionado para el próximo proyecto.`;
    feedbackKind = 'hint';
  }
  render();
}

async function sendProjectConfig(): Promise<void> {
  const project = currentProject();
  if (!project || !transport || !compatible) throw new Error('Conectá una placa compatible antes de enviar.');
  const target = transport;
  if (!deviceBoardProfileId || !deviceBoardProfileStored) {
    throw new Error('Guardá primero el perfil de placa del ESP32 desde la pantalla Firmware.');
  }
  if (project.boardProfileId !== deviceBoardProfileId) {
    throw new Error('El perfil de placa del proyecto difiere del ESP32. Alineá el modelo antes de sincronizar.');
  }
  if (!storageReady) throw new Error('El almacenamiento de la placa no está inicializado. Confirmá su inicialización primero.');
  const issue = configValidationMessage(project.config, project.boardProfileId);
  if (issue) throw new Error(issue);
  if (!window.confirm(`Se reemplazará la configuración de la placa con “${project.projectName}”. La placa quedará pausada. ¿Continuar?`)) return;
  let response: Record<string, unknown>;
  try {
    response = await sendToDevice(target, { cmd: 'set_config', config: project.config });
  } catch (error) {
    if (error instanceof DeviceRebootedError) {
      throw new Error(configTimeoutMessage(
        { resetReason: error.boot.resetReason ?? 'unknown' },
        error.boot.resetReason === 'brownout',
      ));
    }
    if (!(error instanceof Error && error.message === 'timeout')) throw error;
    let status: Record<string, unknown> | undefined;
    try {
      status = await enqueueDeviceOperation(() =>
        probeDeviceAfterTimeout(
          target,
          firmwareProtocolAvailable && target instanceof WebSerialTransport,
        ));
    } catch (probeError) {
      throw new Error(`No se recibió confirmación al guardar y tampoco se pudo diagnosticar la placa: ${errorText(probeError)}`);
    }
    throw new Error(configTimeoutMessage(
      status,
      target instanceof WebSerialTransport && target.brownoutDetected,
    ));
  }
  if (response.ok !== true) throw new Error(`La placa rechazó el proyecto (${String(response.error ?? 'error_desconocido')}).`);
  runtimeStateAvailable = false;
  sensorValues = {};
  componentValues = {};
  await checkSync();
  if (syncText !== 'Sincronizada') throw new Error('La configuración se guardó, pero no se pudo verificar el hash.');
  await refreshAutomationPaused();
  setFeedback(`Proyecto enviado y verificado (${String(response.configHash)}). Las automatizaciones quedaron pausadas y las lecturas siguen activas.`, 'hint');
}

function profileImageSource(image: ProfileImage): string {
  return image.kind === 'avatar' ? profileAvatarDataUrl(image.avatarId) : image.dataUrl;
}

function profileImageMarkup(image: ProfileImage, className: string): string {
  return `<img class="${className}" src="${escapeHtml(profileImageSource(image))}" alt="" aria-hidden="true">`;
}

function profileButtonMarkup(profile: LocalProfile): string {
  return `<button class="secondary profile-button" data-clarity-mask="true" data-action="show-profiles" data-testid="profile-menu" aria-label="Perfil local">
    ${profileImageMarkup(profile.image, 'profile-avatar')}
    <span>${escapeHtml(profile.displayName)}</span>
  </button>`;
}

function profileDialogMarkup(profiles: LocalProfile[], profile: LocalProfile): string {
  if (profileDialogMode === 'switch') {
    const choices = profiles.map((item) => `
      <button class="profile-choice${item.profileId === profile.profileId ? ' active' : ''}" data-action="activate-profile" data-id="${escapeHtml(item.profileId)}" ${item.profileId === profile.profileId ? 'aria-current="true"' : ''}>
        ${profileImageMarkup(item.image, 'profile-avatar')}
        <span>${escapeHtml(item.displayName)}</span>
        ${item.profileId === profile.profileId ? '<small>En uso</small>' : ''}
      </button>`).join('');
    return `
      <dialog class="app-dialog profile-dialog" data-clarity-mask="true" aria-labelledby="profile-dialog-title" data-testid="profile-dialog">
        <div class="dialog-head"><div><p class="eyebrow">Perfiles de este navegador</p><h2 id="profile-dialog-title">¿Quién está usando AulaBot?</h2></div><button class="ghost" data-action="close-profile-dialog" aria-label="Cerrar">✕</button></div>
        <p class="profile-privacy-note">Los perfiles solo organizan proyectos. No hay contraseñas ni protección entre personas que usan este navegador.</p>
        <div class="profile-choice-list">${choices}</div>
        <div class="action-line">
          <button class="primary" data-action="create-profile">＋ Crear perfil</button>
          <button class="secondary" data-action="edit-profile">Editar este perfil</button>
        </div>
      </dialog>`;
  }

  const imageOptions = PROFILE_AVATAR_IDS.map((avatarId) => {
    const selected = profileDraftImage.kind === 'avatar' && profileDraftImage.avatarId === avatarId;
    return `<button type="button" class="profile-avatar-choice${selected ? ' selected' : ''}" data-action="choose-profile-avatar" data-avatar-id="${avatarId}" aria-pressed="${selected}">
      <img src="${profileAvatarDataUrl(avatarId)}" alt="">
      <span>${escapeHtml(profileAvatarName(avatarId))}</span>
    </button>`;
  }).join('');
  const cameraAvailable = Boolean(navigator.mediaDevices?.getUserMedia);
  const preview = profileImageMarkup(profileDraftImage, 'profile-preview-image');
  const camera = profileCameraStream
    ? `<div class="profile-camera-area"><video data-profile-camera autoplay muted playsinline aria-label="Vista previa de la cámara"></video><div class="action-line"><button class="primary" type="button" data-action="capture-profile-photo">Tomar esta foto</button><button class="secondary" type="button" data-action="stop-profile-camera">Cerrar cámara</button></div></div>`
    : '';
  const cameraButton = !cameraAvailable
    ? '<button type="button" class="secondary" disabled title="Este navegador no ofrece acceso a una cámara">Cámara no disponible</button>'
    : profileCameraStream
      ? '<button type="button" class="secondary" disabled>Cámara activa</button>'
      : '<button type="button" class="secondary" data-action="start-profile-camera">Tomar foto</button>';
  return `
    <dialog class="app-dialog profile-dialog" data-clarity-mask="true" aria-labelledby="profile-dialog-title" data-testid="profile-dialog">
      <div class="dialog-head"><div><p class="eyebrow">${profileDialogMode === 'create' ? 'Nuevo perfil local' : 'Perfil local'}</p><h2 id="profile-dialog-title">${profileDialogMode === 'create' ? 'Crear perfil' : 'Editar perfil'}</h2></div><button class="ghost" data-action="close-profile-dialog" aria-label="Cerrar">✕</button></div>
      <form id="profile-form" class="profile-form" data-testid="profile-form">
        <label>Nombre<input name="profile-name" type="text" maxlength="40" required autocomplete="off" value="${escapeHtml(profileDraftName)}" data-testid="profile-name" data-profile-name></label>
        <p class="muted profile-form-hint">El nombre solo te ayuda a reconocer el perfil en este navegador; no verifica quién sos.</p>
        <fieldset class="profile-avatar-fieldset"><legend>Elegí un avatar</legend><div class="profile-avatar-grid">${imageOptions}</div></fieldset>
        <div class="profile-photo-tools">
          <div class="profile-image-preview">${preview}<span>${profileDraftImage.kind === 'avatar' ? escapeHtml(profileAvatarName(profileDraftImage.avatarId)) : 'Foto seleccionada'}</span></div>
          <div class="action-line">
            <button type="button" class="secondary" data-action="choose-profile-image">Subir imagen</button>
            <input id="profile-image-file" class="hidden" type="file" accept="image/jpeg,image/png,image/webp">
            ${cameraButton}
          </div>
          <p class="muted profile-form-hint">La imagen se recorta a un cuadrado de hasta 256 × 256 px y queda guardada solo en este navegador.</p>
          ${camera}
        </div>
        ${profileError ? `<p class="error" role="alert" data-testid="profile-error">${escapeHtml(profileError)}</p>` : ''}
        <div class="action-line">
          <button class="primary" type="submit">${profileDialogMode === 'create' ? 'Crear perfil' : 'Guardar cambios'}</button>
          <button class="secondary" type="button" data-action="cancel-profile-edit">Cancelar</button>
        </div>
      </form>
    </dialog>`;
}

function libraryMarkup(projects: ProjectRecord[]): string {
  const canDownloadEspProject = connected && compatible && deviceBoardProfileStored &&
    Boolean(loadedConfigHash) && loadedProjectIds.size === 0;
  const projectCards = projects.map((project) => `
        <article class="project-card${connected && compatible && loadedProjectIds.has(project.projectId) ? ' project-card-loaded' : ''}">
          ${connected && compatible && loadedProjectIds.has(project.projectId) ? '<span class="project-loaded-badge" data-testid="loaded-project">En ESP32</span>' : ''}
          <div class="project-icon">🧩</div>
          <h3>${escapeHtml(project.projectName)}</h3>
          <p>Actualizado ${new Date(project.updatedAt).toLocaleDateString('es-AR')}</p>
          <div class="card-actions">
            <button data-action="open-project" data-id="${escapeHtml(project.projectId)}">Abrir proyecto</button>
            <details class="project-menu">
              <summary aria-label="Acciones para ${escapeHtml(project.projectName)}" title="Acciones del proyecto">⋮</summary>
              <div class="project-menu-items" role="menu">
                <button role="menuitem" data-action="rename-project" data-id="${escapeHtml(project.projectId)}">Cambiar nombre</button>
                <button role="menuitem" data-action="export-project" data-id="${escapeHtml(project.projectId)}">Exportar JSON</button>
                <button class="danger" role="menuitem" data-action="delete-project" data-id="${escapeHtml(project.projectId)}">Eliminar</button>
              </div>
            </details>
          </div>
        </article>`).join('');
  const downloadCard = canDownloadEspProject
    ? `<article class="project-card project-card-clone" data-testid="download-esp-project-card">
        <div class="project-icon" aria-hidden="true">📥</div>
        <h3>Clonar proyecto del ESP32</h3>
        <p>Recuperá la configuración que está cargada en la placa.</p>
        <div class="card-actions">
          <button class="secondary" data-action="download-esp-project" ${projectDownloadInProgress ? 'disabled' : ''}>${projectDownloadInProgress ? 'Descargando…' : 'Descargar del ESP32'}</button>
        </div>
      </article>`
    : '';
  const cards = projects.length || canDownloadEspProject
    ? `<div class="project-grid">${projectCards}${downloadCard}</div>`
    : `<div class="empty-state"><div style="font-size:2.4rem">🛠️</div><h3>Tu primer invento empieza acá</h3><p>Creá un proyecto y armá una actividad con botón y LED.</p></div>`;

  return `
    <section class="hero">
      <div class="hero-copy">
        <p class="eyebrow">Laboratorio creativo</p>
        <h1>Aprendé robótica, paso a paso.</h1>
        <p>Diseñá un circuito, inventá una regla y probala en tu placa ESP32. Tus proyectos se guardan en este dispositivo.</p>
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
    ${feedback ? `<div class="feedback ${feedbackKind === 'error' ? 'error' : feedbackKind === 'warning' ? 'warning' : 'hint'}" role="${feedbackKind === 'error' ? 'alert' : 'status'}">${escapeHtml(feedback)}</div>` : ''}
    ${cards}`;
}

function currentRuntimeStateAvailable(): boolean {
  return runtimeStateAvailable && connected && compatible && storageReady && syncText === 'Sincronizada';
}

function canManuallyControlComponents(): boolean {
  return connected && compatible && storageReady &&
    syncText === 'Sincronizada' && automationPaused === true;
}

function componentValueText(peripheral: Peripheral, value: unknown, available: boolean): string {
  if (!available || value === undefined || value === null) return 'Sin lectura';
  if (peripheral.type === 'button') return value === true ? 'Presionado' : 'Suelto';
  if (peripheral.type === 'led') return value === true ? 'Encendido' : 'Apagado';
  if (peripheral.type === 'servo') return typeof value === 'number' ? `Ángulo ${value}°` : 'Sin lectura';
  if (peripheral.type === 'buzzer' || peripheral.type === 'passive_buzzer') {
    return value === true ? 'Activo' : 'Apagado';
  }
  if (peripheral.type === 'ultrasonic') {
    return typeof value === 'number' ? `${value.toFixed(1)} cm` : 'Sin lectura';
  }
  if (peripheral.type === 'potentiometer' || peripheral.type === 'photoresistor') {
    return typeof value === 'number' ? `RAW ${Math.round(value)}` : 'Sin lectura';
  }
  if ((peripheral.type === 'dht' || peripheral.type === 'dht11') && isRecord(value)) {
    return `${String(value.temperatureC ?? '—')} °C · ${String(value.humidityPct ?? '—')} %RH`;
  }
  return 'Sin lectura';
}

const pendingComponentCommands = new Map<string, 'waiting' | 'reconnect-required'>();
const pendingServoAngles = new Map<string, number>();

function componentWidgetsMarkup(project: ProjectRecord): string {
  if (project.config.peripherals.length === 0) return '';
  const canControl = canManuallyControlComponents();
  const stateAvailable = currentRuntimeStateAvailable();
  return `
    <div class="component-state-widgets" aria-label="Estado de los componentes">
      ${project.config.peripherals.map((peripheral) => {
        const value = componentValues[peripheral.id];
        const stateText = componentValueText(peripheral, value, stateAvailable);
        const commandState = pendingComponentCommands.get(peripheral.id);
        const canControlComponent = canControl && !commandState;
        const removeButton = `<button class="secondary component-remove" type="button" data-action="remove-component" data-component-id="${peripheral.id}" data-testid="remove-component-${peripheral.id}" aria-label="Quitar ${escapeHtml(peripheral.name)}">Quitar</button>`;
        let control = '';
        if (peripheral.type === 'led') {
          control = stateAvailable && typeof value === 'boolean'
            ? `<button class="output-state-switch" type="button" role="switch" aria-label="${escapeHtml(peripheral.name)}" aria-checked="${value}" data-action="set-actuator-state" data-component-id="${peripheral.id}" data-component-control="${peripheral.id}" data-value="${!value}" data-testid="led-state-switch-${peripheral.id}" ${canControlComponent ? '' : 'disabled'}>
                <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
                <span>${value ? 'Apagar' : 'Encender'}</span>
              </button>`
            : `<div class="component-widget-actions" data-component-control="${peripheral.id}">
                <button type="button" data-action="set-actuator-state" data-component-id="${peripheral.id}" data-value="true" data-testid="led-set-on-${peripheral.id}" ${canControlComponent ? '' : 'disabled'}>Encender</button>
                <button class="secondary" type="button" data-action="set-actuator-state" data-component-id="${peripheral.id}" data-value="false" data-testid="led-set-off-${peripheral.id}" ${canControlComponent ? '' : 'disabled'}>Apagar</button>
              </div>`;
        } else if (peripheral.type === 'servo') {
          const angle = pendingServoAngles.get(peripheral.id) ?? (typeof value === 'number' ? value : 90);
          control = `<label class="component-servo-control">Posición
              <input type="range" min="0" max="180" step="1" value="${angle}" data-servo-angle="${peripheral.id}" data-testid="servo-angle-${peripheral.id}" aria-label="Posición de ${escapeHtml(peripheral.name)}" ${canControlComponent ? '' : 'disabled'} />
              <output data-servo-value="${peripheral.id}">${angle}°</output>
            </label>`;
        } else if (peripheral.type === 'buzzer' || peripheral.type === 'passive_buzzer') {
          control = `<button type="button" data-action="buzzer-test" data-component-id="${peripheral.id}" data-testid="buzzer-test-${peripheral.id}" ${canControlComponent ? '' : 'disabled'}>Tocar tono breve</button>`;
        }
        const pendingStatus = commandState
          ? `<p class="component-widget-pending" data-testid="component-command-pending-${peripheral.id}" role="status">${commandState === 'waiting' ? 'Esperando confirmación del dispositivo…' : 'Sin confirmar; reconectá la placa para volver a probar.'}</p>`
          : '';
        return `
          <article class="component-state-widget" data-testid="component-widget-${peripheral.id}" aria-busy="${commandState ? 'true' : 'false'}">
            <header class="component-widget-heading">
              <span><strong>${escapeHtml(peripheral.name)}</strong><small>${componentTitle(peripheral.type as CircuitComponentType)}</small></span>
              ${removeButton}
            </header>
            <p class="component-widget-value" aria-live="polite">Estado: <output data-component-value="${peripheral.id}">${escapeHtml(stateText)}</output></p>
            ${control}
            ${pendingStatus}
          </article>`;
      }).join('')}
    </div>`;
}

function mobilePinConnectionsMarkup(project: ProjectRecord): string {
  const profilePins = Array.from(new Set(getBoardProfile(project.boardProfileId).headers
    .flatMap((header) => header.pins.flatMap((headerPin) =>
      headerPin.gpio === undefined ? [] : [headerPin.gpio]))));
  const connections = project.config.peripherals
    .filter((peripheral) => peripheral.type !== 'i2c_display')
    .flatMap((peripheral) => Object.entries(peripheral.pins).map(([pinName, currentPin]) => {
      const direction = circuitPinDirection(peripheral, pinName);
      const analog = peripheral.type === 'potentiometer' || peripheral.type === 'photoresistor';
      const options = profilePins.flatMap((pin) => {
        const issue = checkPin(pin, direction, project.boardProfileId);
        if ((issue && issue !== 'strapping') || (analog && !isAnalogInputPin(pin, project.boardProfileId))) return [];
        const occupied = project.config.peripherals.some((other) =>
          Object.entries(other.pins).some(([otherPinName, otherPin]) =>
            otherPin === pin && (other.id !== peripheral.id || otherPinName !== pinName)));
        const label = `GPIO${pin}${pin === currentPin ? ' · conectado' : occupied ? ' · ocupado' : issue === 'strapping' ? ' · requiere cuidado' : ''}`;
        return [`<option value="${pin}" ${pin === currentPin ? 'selected' : ''} ${occupied ? 'disabled' : ''}>${label}</option>`];
      });
      if (!options.some((option) => option.includes(`value="${currentPin}"`))) {
        options.unshift(`<option value="${currentPin}" selected disabled>GPIO${currentPin} · actual</option>`);
      }
      const label = `${peripheral.name} · ${pinName.toUpperCase()}`;
      return `<label class="mobile-pin-connection">
        <span>${escapeHtml(label)}</span>
        <select data-circuit-pin-peripheral="${escapeHtml(peripheral.id)}" data-circuit-pin-name="${escapeHtml(pinName)}" data-testid="mobile-pin-picker-${escapeHtml(peripheral.id)}-${escapeHtml(pinName)}" aria-label="GPIO para ${escapeHtml(label)}">
          ${options.join('')}
        </select>
      </label>`;
    }));
  if (!connections.length) return '';
  return `
    <section class="mobile-pin-connections" data-testid="mobile-pin-connections" aria-labelledby="mobile-pin-connections-title">
      <h3 id="mobile-pin-connections-title">Conexiones por terminal</h3>
      <p class="muted">Elegí un GPIO compatible. Los pines ocupados no se pueden seleccionar.</p>
      <div class="mobile-pin-connection-list">${connections.join('')}</div>
    </section>`;
}

function sensorPollingStatusMarkup(): string {
  return sensorPollingError
    ? `<p class="warning" role="status" aria-live="polite">${escapeHtml(sensorPollingError)}</p>`
    : '';
}

function refreshSensorPollingStatus(): void {
  const area = root!.querySelector<HTMLElement>('[data-testid="sensor-polling-status"]');
  if (area) area.innerHTML = sensorPollingStatusMarkup();
}

function circuitMarkup(project: ProjectRecord): string {
  const hasButton = project.config.peripherals.some((item) => item.type === 'button');
  const hasLed = project.config.peripherals.some((item) => item.type === 'led');
  return `
    <p class="eyebrow">Circuito</p>
    <h2>Armá tu circuito</h2>
    <p class="muted">Agregá uno o varios componentes, arrastralos al tablero y conectá sus terminales a GPIO compatibles. No hace falta combinar botón y LED.</p>
    <div data-testid="sensor-polling-status">${sensorPollingStatusMarkup()}</div>
    <div class="board-profile-setting circuit-board-profile" data-testid="project-board-profile" data-board-profile="${project.boardProfileId}">
      <label for="project-board-profile-select">Modelo de ESP32</label>
      <select id="project-board-profile-select" data-field="project-board-profile" data-testid="project-board-profile-select">
        ${BOARD_PROFILES.map((profile) => `
          <option value="${profile.id}" ${profile.id === project.boardProfileId ? 'selected' : ''}>${escapeHtml(profile.name)} (${escapeHtml(profile.module)})</option>
        `).join('')}
      </select>
      <span class="muted">El circuito usa el pinout del modelo seleccionado. No hace falta conectar un ESP32.</span>
    </div>
    ${hasButton && hasLed ? '<p class="muted">La automatización disponible conserva el comportamiento fijo: el primer botón alterna el primer LED.</p>' : ''}
    ${renderCircuitEditor(project, {
      available: currentRuntimeStateAvailable(),
      buttonPressed: boardButtonPressed,
      ledOn: boardLedOn,
      sensorValues,
      componentValues,
    }, selectedWirePeripheral, { zoom: circuitZoom, fitToWidth: circuitFitToWidth })}
    ${mobilePinConnectionsMarkup(project)}
    ${componentWidgetsMarkup(project)}`;
}

function runtimeStatusMarkup(): string {
  const stateAvailable = currentRuntimeStateAvailable();
  const buttonState = stateAvailable ? (boardButtonPressed ? 'Presionado' : 'Suelto') : 'Sin lectura';
  const ledState = stateAvailable ? (boardLedOn ? 'Encendido' : 'Apagado') : 'Sin lectura';
  return `
    <div class="runtime-monitor" aria-live="polite">
      <div class="runtime-device" data-testid="runtime-button" data-pressed="${stateAvailable ? String(boardButtonPressed) : 'unknown'}">
        <span class="runtime-button-icon ${stateAvailable && boardButtonPressed ? 'is-pressed' : ''}" aria-hidden="true"></span>
        <span><strong>Botón</strong><small>${buttonState}</small></span>
      </div>
      <div class="runtime-device" data-testid="runtime-led" data-on="${stateAvailable ? String(boardLedOn) : 'unknown'}">
        <span class="runtime-led-icon ${stateAvailable && boardLedOn ? 'is-on' : ''}" aria-hidden="true"></span>
        <span><strong>LED</strong><small>${ledState}</small></span>
      </div>
    </div>`;
}

function automationMarkup(project: ProjectRecord): string {
  const sensors = project.config.peripherals.filter((item) => item.role === 'sensor');
  const optionMarkup = (items: Peripheral[], selectedId: string): string => items.map((item) =>
    `<option value="${escapeHtml(item.id)}" ${item.id === selectedId ? 'selected' : ''}>${escapeHtml(item.name)}</option>`,
  ).join('');
  const sourceFieldMarkup = (sourceId: string, selectedField?: 'temperatureC' | 'humidityPct'): string => {
    const source = project.config.peripherals.find((item) => item.id === sourceId);
    if (source?.type !== 'dht' && source?.type !== 'dht11') return '';
    return `<label>Medición
      <select data-automation-field="measurement">
        <option value="temperatureC" ${selectedField === 'temperatureC' ? 'selected' : ''}>Temperatura (°C)</option>
        <option value="humidityPct" ${selectedField === 'humidityPct' ? 'selected' : ''}>Humedad (%RH)</option>
      </select>
    </label>`;
  };
  const compareMarkup = (
    value: number | boolean,
    op: Automation['trigger']['op'],
    isBoolean: boolean,
    fieldName: string,
    label: string,
  ): string => `
    <label>${label}
      <select data-automation-field="${fieldName}-op" aria-label="${label}: comparación">
        ${(isBoolean ? [['eq', 'es igual a'], ['neq', 'es distinto de']] : [
          ['lt', 'menor que'], ['lte', 'menor o igual que'], ['gt', 'mayor que'],
          ['gte', 'mayor o igual que'], ['eq', 'igual a'], ['neq', 'distinto de'],
        ]).map(([operator, text]) => `<option value="${operator}" ${operator === op ? 'selected' : ''}>${text}</option>`).join('')}
      </select>
    </label>
    <label>Valor
      ${isBoolean
        ? `<select data-automation-field="${fieldName}-value" aria-label="${label}: valor">
            <option value="true" ${value === true ? 'selected' : ''}>Presionado / verdadero</option>
            <option value="false" ${value === false ? 'selected' : ''}>Suelto / falso</option>
          </select>`
        : `<input type="number" step="any" data-automation-field="${fieldName}-value" aria-label="${label}: valor" value="${value}" />`}
    </label>`;
  const conditionMarkup = (condition: Automation['conditions'][number], ruleIndex: number, conditionIndex: number): string => {
    const source = project.config.peripherals.find((item) => item.id === condition.sourceId);
    const isBoolean = source?.type === 'button';
    const value = condition.kind === 'state_eq' ? condition.value : condition.value;
    const op = condition.kind === 'state_eq' ? 'eq' : condition.op;
    return `<div class="rule-part automation-condition" data-rule-index="${ruleIndex}" data-testid="automation-condition-${ruleIndex}-${conditionIndex}">
      <div class="component-widget-heading"><strong>Y además</strong>
        <button class="secondary component-remove" type="button" data-action="remove-rule-condition" data-rule-index="${ruleIndex}" data-condition-index="${conditionIndex}" aria-label="Quitar condición ${conditionIndex + 1}">Quitar</button>
      </div>
      <label>Sensor
        <select data-automation-field="condition-source" data-rule-index="${ruleIndex}" data-condition-index="${conditionIndex}" aria-label="Condición ${conditionIndex + 1}: sensor">
          ${optionMarkup(sensors, condition.sourceId)}
        </select>
      </label>
      ${condition.kind === 'reading_compare' ? sourceFieldMarkup(condition.sourceId, condition.sourceField)
        .replace('data-automation-field="measurement"', `data-automation-field="condition-measurement" data-rule-index="${ruleIndex}" data-condition-index="${conditionIndex}"`) : ''}
      ${compareMarkup(value, op, isBoolean || typeof value === 'boolean', `condition-${conditionIndex}`, 'Comparación')
        .replaceAll(`data-automation-field="condition-${conditionIndex}-op"`, `data-automation-field="condition-op" data-rule-index="${ruleIndex}" data-condition-index="${conditionIndex}"`)
        .replaceAll(`data-automation-field="condition-${conditionIndex}-value"`, `data-automation-field="condition-value" data-rule-index="${ruleIndex}" data-condition-index="${conditionIndex}"`)}
    </div>`;
  };
  const actionMarkup = (action: Automation['actions'][number], ruleIndex: number, actionIndex: number, actionCount: number): string => {
    const targetTypes: Record<Automation['actions'][number]['type'], string> = {
      set_led: 'LED',
      toggle_led: 'LED',
      set_servo: 'Servo',
      set_buzzer: 'Zumbador activo',
      play_melody: 'Zumbador pasivo',
      delay: 'Esperar',
    };
    const compatibleTargets = availableActionTargets(project.config, action.type);
    const actionControls = action.type === 'delay'
      ? `<label>Duración (ms)
          <input type="number" min="0" max="60000" step="1" data-automation-field="action-duration" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" value="${action.durationMs}" aria-label="Acción ${actionIndex + 1}: duración de espera en milisegundos" />
        </label>`
      : `
        <label>${action.type === 'set_buzzer' ? 'Zumbador activo' : targetTypes[action.type]}
          <select data-automation-field="action-target" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" aria-label="Acción ${actionIndex + 1}: componente">
            ${optionMarkup(compatibleTargets, action.targetId)}
          </select>
        </label>
        ${action.type === 'set_led'
          ? `<label><span><input type="checkbox" data-automation-field="action-state" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" ${action.state ? 'checked' : ''} /> Encender LED</span></label>`
          : action.type === 'set_servo'
            ? `<label>Ángulo (°)
                <input type="number" min="0" max="180" step="1" data-automation-field="action-angle" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" value="${action.angle}" aria-label="Acción ${actionIndex + 1}: ángulo del servo" />
              </label>`
            : action.type === 'set_buzzer'
              ? `<label><span><input type="checkbox" data-automation-field="action-state" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" ${action.state ? 'checked' : ''} /> Activar zumbador</span></label>
                <label>Duración (ms)
                  <input type="number" min="50" max="5000" step="1" data-automation-field="action-duration" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" value="${action.durationMs ?? 1000}" aria-label="Acción ${actionIndex + 1}: duración del zumbador en milisegundos" />
                </label>`
              : action.type === 'play_melody'
                ? (() => {
                    let melodyError = '';
                    try {
                      parseRtttlMelody(action.rtttl);
                    } catch {
                      melodyError = 'Formato RTTTL inválido o fuera de los límites.';
                    }
                    return `<label>Melodía RTTTL
                      <textarea rows="2" maxlength="${MAX_RTTTL_CHARS}" data-automation-field="action-rtttl" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" aria-label="Acción ${actionIndex + 1}: melodía RTTTL" aria-invalid="${Boolean(melodyError)}">${escapeHtml(action.rtttl)}</textarea>
                      <small class="rtttl-validation ${melodyError ? 'error' : 'muted'}" ${melodyError ? 'role="alert"' : ''}>${melodyError || `Hasta ${MAX_RTTTL_CHARS} caracteres, ${MAX_RTTTL_NOTES} notas y ${MAX_RTTTL_DURATION_MS / 1000} s de duración.`}</small>
                    </label>`;
                  })()
                : ''}`;
    return `<div class="rule-part automation-action" data-testid="automation-action-${ruleIndex}-${actionIndex}">
      <div class="component-widget-heading">
        <strong>Hacer · ${actionIndex + 1}</strong>
        <div class="component-widget-actions">
          <button class="secondary component-remove" type="button" data-action="move-rule-action" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" data-direction="-1" aria-label="Subir acción ${actionIndex + 1}" ${actionIndex === 0 ? 'disabled' : ''}>↑</button>
          <button class="secondary component-remove" type="button" data-action="move-rule-action" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" data-direction="1" aria-label="Bajar acción ${actionIndex + 1}" ${actionIndex === actionCount - 1 ? 'disabled' : ''}>↓</button>
          <button class="secondary component-remove" type="button" data-action="remove-rule-action" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" aria-label="Quitar acción ${actionIndex + 1}" ${actionCount === 1 ? 'disabled' : ''}>Quitar</button>
        </div>
      </div>
      <label>Acción
        <select data-automation-field="action-type" data-rule-index="${ruleIndex}" data-action-index="${actionIndex}" aria-label="Acción ${actionIndex + 1}: tipo">
          ${(['set_led', 'toggle_led', 'set_servo', 'set_buzzer', 'play_melody', 'delay'] as const)
            .filter((type) => type === 'delay' || availableActionTargets(project.config, type).length > 0)
            .map((type) => `<option value="${type}" ${type === action.type ? 'selected' : ''}>${targetTypes[type]}</option>`).join('')}
        </select>
      </label>
      ${actionControls}
    </div>`;
  };
  const addRuleButton = `<button class="primary" data-action="add-automation" ${sensors.length === 0 || project.config.automations.length >= MAX_AUTOMATIONS ? 'disabled' : ''}>Agregar regla</button>`;
  const ruleEditorMarkup = `
    ${sensors.length === 0 ? '<p class="hint">Agregá al menos un sensor en Circuito para crear reglas.</p>' : ''}
    <div class="component-state-widgets automation-rule-list">
      ${project.config.automations.map((automation, ruleIndex) => {
        const triggerSensor = project.config.peripherals.find((item) => item.id === automation.trigger.sourceId);
        const triggerBoolean = triggerSensor?.type === 'button';
        const triggerValue = automation.trigger.value;
        const actions = automation.actions;
        return `<article class="component-state-widget automation-rule" data-testid="automation-card-${escapeHtml(automation.id)}">
          <header class="component-widget-heading">
            <label>Nombre de la regla
              <input maxlength="60" data-automation-field="name" data-rule-index="${ruleIndex}" value="${escapeHtml(automation.name)}" aria-label="Nombre de la regla ${ruleIndex + 1}" />
            </label>
            <label><span><input type="checkbox" data-automation-field="enabled" data-rule-index="${ruleIndex}" ${automation.enabled ? 'checked' : ''} /> Activada</span></label>
            <button class="secondary component-remove" type="button" data-action="remove-automation" data-rule-index="${ruleIndex}" aria-label="Quitar regla ${ruleIndex + 1}">Quitar regla</button>
          </header>
          <div class="rule-part automation-trigger">
            <span class="eyebrow">CUANDO</span>
            <label>Sensor
              <select data-automation-field="trigger-source" data-rule-index="${ruleIndex}" aria-label="Regla ${ruleIndex + 1}: sensor de inicio">
                ${optionMarkup(sensors, automation.trigger.sourceId)}
              </select>
            </label>
            ${sourceFieldMarkup(automation.trigger.sourceId, automation.trigger.sourceField)
              .replace('data-automation-field="measurement"', `data-automation-field="trigger-measurement" data-rule-index="${ruleIndex}"`)}
            ${compareMarkup(triggerValue, automation.trigger.op, triggerBoolean || typeof triggerValue === 'boolean', 'trigger', 'Lectura')
              .replaceAll('data-automation-field="trigger-op"', `data-automation-field="trigger-op" data-rule-index="${ruleIndex}"`)
              .replaceAll('data-automation-field="trigger-value"', `data-automation-field="trigger-value" data-rule-index="${ruleIndex}"`)}
          </div>
          ${automation.conditions.length
            ? `<div class="automation-conditions"><span class="eyebrow">Y TAMBIÉN (TODAS)</span>
                ${automation.conditions.map((condition, conditionIndex) => conditionMarkup(condition, ruleIndex, conditionIndex)).join('')}
              </div>`
            : ''}
          <div class="action-line">
            <button class="secondary" type="button" data-action="add-rule-condition" data-rule-index="${ruleIndex}" ${sensors.length === 0 ? 'disabled' : ''}>Agregar condición AND</button>
          </div>
          <div class="automation-actions"><span class="eyebrow">HACER EN ORDEN</span>
            ${actions.map((action, actionIndex) => actionMarkup(action, ruleIndex, actionIndex, actions.length)).join('')}
            <div class="component-widget-actions">
              ${(['set_led', 'toggle_led', 'set_servo', 'set_buzzer', 'play_melody', 'delay'] as const)
                .filter((type) => type === 'delay' || availableActionTargets(project.config, type).length > 0)
                .map((type) => `<button class="secondary" type="button" data-action="add-rule-action" data-rule-index="${ruleIndex}" data-action-type="${type}">Agregar ${type === 'set_led' ? 'acción LED' : type === 'toggle_led' ? 'alternar LED' : type === 'set_servo' ? 'movimiento de servo' : type === 'set_buzzer' ? 'zumbador activo' : type === 'play_melody' ? 'melodía RTTTL' : 'espera'}</button>`).join('')}
            </div>
          </div>
        </article>`;
      }).join('')}
    </div>
    ${project.config.automations.length >= MAX_AUTOMATIONS
      ? `<p class="hint">El proyecto admite hasta ${MAX_AUTOMATIONS} reglas.</p>` : ''}
    <div class="action-line">${addRuleButton}<button class="secondary" data-action="go-circuit">Volver a Circuito</button></div>`;
  const headingMarkup = `
    <p class="eyebrow">Automatizaciones</p>
    <h2>Reglas del circuito</h2>
    <p class="muted">Elegí una regla sencilla para empezar o personalizá condiciones y acciones.</p>`;
  const button = project.config.peripherals.find((item) => item.type === 'button');
  const led = project.config.peripherals.find((item) => item.type === 'led');

  if (project.config.automations.length === 0) {
    const starterMarkup = button && led
      ? `<section class="simple-automation-starter" data-testid="simple-automation-starter">
          <p class="eyebrow">Para empezar</p>
          <h3>Cuando presionás ${escapeHtml(button.name)}, alternar ${escapeHtml(led.name)}</h3>
          <p>La regla se crea solo si elegís agregarla. Después podés editarla o quitarla.</p>
          <button class="primary" type="button" data-action="add-simple-automation" data-testid="create-simple-automation">Crear regla sencilla</button>
        </section>`
      : `<section class="simple-automation-starter" data-testid="simple-automation-starter">
          <p class="eyebrow">Para empezar</p>
          <h3>Una regla sencilla necesita un botón y un LED</h3>
          <p>Agregalos en Circuito para poder crear la actividad guiada.</p>
          <button class="secondary" type="button" data-action="go-circuit">Ir a Circuito</button>
        </section>`;
    return `${headingMarkup}${starterMarkup}
      <details class="automation-advanced">
        <summary>Crear una regla avanzada</summary>
        ${ruleEditorMarkup}
      </details>`;
  }

  const simpleAutomation = project.config.automations[0];
  if (project.config.automations.length === 1 && simpleAutomation &&
      button && led && isSimpleButtonLedAutomation(simpleAutomation, project.config)) {
    return `${headingMarkup}
      <article class="simple-automation-summary" data-testid="simple-automation-summary">
        <p class="eyebrow">Regla sencilla</p>
        <h3>Cuando presionás ${escapeHtml(button.name)}, alternar ${escapeHtml(led.name)}</h3>
        <p>Estado: ${simpleAutomation.enabled ? 'Activada' : 'Pausada'}</p>
        <details class="automation-advanced" data-testid="simple-rule-advanced">
          <summary>Editar opciones avanzadas de esta regla</summary>
          ${ruleEditorMarkup}
        </details>
      </article>`;
  }

  return `${headingMarkup}${ruleEditorMarkup}`;
}

function projectStatusMarkup(project: ProjectRecord): string {
  const validationIssue = configValidationMessage(project.config, project.boardProfileId);
  const profileMismatch = connected && compatible &&
    deviceBoardProfileId !== undefined &&
    project.boardProfileId !== deviceBoardProfileId;
  const hasEnabledAutomation = project.config.automations.some((automation) => automation.enabled);
  const hasSensors = project.config.peripherals.some((peripheral) => peripheral.role === 'sensor');
  const canSync = connected && compatible && storageReady && deviceBoardProfileStored &&
    !profileMismatch && syncText !== 'Sincronizada' && !validationIssue;
  const showSyncAction = !connected || !compatible || !storageReady || syncText !== 'Sincronizada';
  const canControlRun = connected && compatible && storageReady &&
    syncText === 'Sincronizada' && (hasEnabledAutomation || hasSensors) &&
    typeof automationPaused === 'boolean';
  const runAction = automationPaused === false ? 'pause-board' : 'start-board';
  const runLabel = typeof automationPaused !== 'boolean'
    ? 'Estado de ejecución no verificado'
    : automationPaused
      ? hasEnabledAutomation ? 'Iniciar automatizaciones' : 'Iniciar circuito'
      : hasEnabledAutomation ? 'Pausar automatizaciones' : 'Pausar circuito';
  const syncStatusClass = !connected || !compatible || !storageReady
    ? 'unavailable'
    : syncText === 'Sincronizada'
      ? 'synced'
      : 'pending';
  const syncStatusText = connectionStatus === 'connecting'
    ? 'Conectando · sincronización no verificada'
    : !connected
      ? 'Desconectado · sincronización no verificada'
      : connectionStatus === 'outdated'
        ? 'Firmware no compatible'
        : connectionStatus === 'error'
          ? 'No se pudo verificar el firmware'
      : !storageReady
        ? 'Almacenamiento no disponible · revisá Firmware'
          : profileMismatch
            ? 'El perfil del proyecto no coincide con el ESP32'
            : !deviceBoardProfileStored
              ? 'Perfil de placa sin guardar · revisá Firmware'
        : syncText === 'Sincronizada'
          ? 'Sincronizado con este ESP32'
          : 'Cambios pendientes de sincronizar';
  const syncHint = connectionStatus === 'connecting'
    ? 'Esperá a que termine la verificación de la placa.'
    : !connected
      ? 'Usá Conectar en la cabecera para verificar y sincronizar.'
      : connectionStatus === 'outdated'
        ? 'Actualizá el firmware desde la pantalla Firmware.'
        : connectionStatus === 'error'
          ? 'Revisá la conexión y el firmware desde Firmware.'
      : !storageReady
        ? 'La inicialización del dispositivo está disponible en Firmware.'
          : profileMismatch
            ? 'Alineá el modelo del proyecto con el perfil guardado en el ESP32 para validar los pines y sincronizar.'
            : !deviceBoardProfileStored
              ? 'Guardá el perfil de placa en el ESP32 desde la pantalla Firmware antes de sincronizar.'
        : validationIssue
          ? validationIssue
          : '';
  return `
    <section class="project-statusbar" aria-label="Estado del proyecto" aria-live="polite">
      <div class="project-status-copy">
        <strong class="project-sync-indicator ${syncStatusClass}">${syncStatusText}</strong>
        ${syncHint ? `<span class="muted">${escapeHtml(syncHint)}</span>` : ''}
      </div>
      <div class="project-status-actions">
        ${profileMismatch ? '<button class="secondary" data-action="adopt-device-profile" data-testid="adopt-device-profile">Usar perfil del ESP32</button>' : ''}
        ${showSyncAction ? `<button class="secondary" data-action="send-config" data-testid="project-sync" ${canSync ? '' : 'disabled'}>Sincronizar</button>` : ''}
        <button class="${automationPaused === false ? 'secondary' : 'primary'}" data-action="${runAction}" data-testid="automation-toggle" ${canControlRun ? '' : 'disabled'}>${runLabel}</button>
      </div>
    </section>
  `;
}

function projectGuidanceMarkup(project: ProjectRecord): string {
  const validationIssue = configValidationMessage(project.config, project.boardProfileId);
  const profileMismatch = connected && compatible &&
    deviceBoardProfileId !== undefined &&
    project.boardProfileId !== deviceBoardProfileId;
  const hasComponents = project.config.peripherals.length > 0;
  const hasButtonAndLed = project.config.peripherals.some((item) => item.type === 'button') &&
    project.config.peripherals.some((item) => item.type === 'led');
  const hasAutomation = project.config.automations.some((automation) => automation.enabled);
  const hasSensors = project.config.peripherals.some((peripheral) => peripheral.role === 'sensor');
  let title = 'Agregá al menos un componente';
  let description = 'Elegí un componente para empezar a armar tu circuito. Podés diseñarlo sin conectar una placa.';
  let action = '<button class="secondary" data-action="go-circuit">Ir a Circuito</button>';

  if (hasComponents && validationIssue) {
    title = 'Revisá tu circuito';
    description = validationIssue;
  } else if (hasComponents && !connected) {
    title = 'Tu proyecto está guardado';
    description = 'El circuito queda en este navegador. Conectá una ESP32 compatible cuando quieras probarlo.';
    action = '<button class="secondary" data-action="connect-usb">Conectar ESP32</button>';
  } else if (hasComponents && connected && (!compatible || !storageReady || !deviceBoardProfileStored)) {
    title = 'Prepará la placa';
    description = 'Verificá el firmware, el almacenamiento y el perfil de la ESP32 antes de sincronizar.';
    action = '<button class="secondary" data-action="show-firmware">Abrir Firmware</button>';
  } else if (hasComponents && profileMismatch) {
    title = 'Alineá los modelos de placa';
    description = 'El perfil del proyecto debe coincidir con el guardado en la ESP32 para validar los pines.';
    action = '<button class="secondary" data-action="adopt-device-profile">Usar perfil del ESP32</button>';
  } else if (hasComponents && connected && syncText !== 'Sincronizada') {
    title = 'Sincronizá el proyecto';
    description = 'La placa recibirá una copia de la configuración y quedará pausada hasta que decidas iniciarla.';
    action = `<button class="secondary" data-action="send-config" ${validationIssue ? 'disabled' : ''}>Sincronizar</button>`;
  } else if (hasComponents && connected && syncText === 'Sincronizada' && automationPaused === false) {
    title = 'El circuito está en marcha';
    description = 'Observá las lecturas y los estados de los componentes en el diagrama.';
    action = '<button class="secondary" data-action="pause-board">Pausar circuito</button>';
  } else if (hasComponents && connected && syncText === 'Sincronizada' && automationPaused === true &&
      (hasAutomation || hasSensors)) {
    title = 'La placa está lista para probar';
    description = 'Iniciá el circuito cuando quieras observar los sensores y ejecutar las automatizaciones activadas.';
    action = '<button class="primary" data-action="start-board">Iniciar circuito</button>';
  } else if (hasComponents) {
    title = 'El circuito está listo para seguir';
    description = 'La automatización es opcional; podés agregar una regla o continuar diseñando.';
    action = '<button class="secondary" data-action="go-circuit">Seguir en Circuito</button>';
  }

  const optionalAutomation = hasButtonAndLed && project.config.automations.length === 0
    ? '<button class="ghost" data-action="go-automation">Explorar una regla opcional</button>'
    : '';
  return `
    <aside class="project-guidance" data-testid="project-guidance" aria-labelledby="project-guidance-title">
      <div>
        <p class="eyebrow">Ruta sugerida · podés avanzar a tu ritmo</p>
        <h2 id="project-guidance-title">Tu siguiente paso</h2>
        <strong>${escapeHtml(title)}</strong>
        <p>${escapeHtml(description)}</p>
      </div>
      <div class="project-guidance-actions">${action}${optionalAutomation}</div>
    </aside>`;
}

function workspaceMarkup(project: ProjectRecord): string {
  const validationIssue = configValidationMessage(project.config, project.boardProfileId);
  const tabMarkup = `
    <nav class="tabs" aria-label="Secciones del proyecto">
      <button class="${tab === 'circuit' ? 'active' : ''}" data-action="navigate" data-tab="circuit">Circuito</button>
      <button class="${tab === 'automation' ? 'active' : ''}" data-action="navigate" data-tab="automation">Automatizaciones</button>
    </nav>`;
  const content = tab === 'circuit'
    ? circuitMarkup(project)
    : automationMarkup(project);
  return `
    <div class="workspace-head">
      <div class="workspace-title">
        <button class="ghost library-link" data-action="back-library"><span aria-hidden="true">←</span> Biblioteca</button>
        <div>
          <p class="eyebrow">Proyecto</p>
          <h1>${escapeHtml(project.projectName)}</h1>
        </div>
      </div>
    </div>
    ${projectStatusMarkup(project)}
    ${projectGuidanceMarkup(project)}
    <div class="section-head" style="margin-top:0">
      ${tabMarkup}
      <span class="status ${readyClass(validationIssue)}">${validationIssue ? 'Borrador' : 'Listo'}</span>
    </div>
    <section class="step-panel">
      ${content}
      ${tab === 'circuit' ? `
        <div class="device-name-setting">
          <label>Nombre del dispositivo
            <input data-field="device-name" value="${escapeHtml(project.config.device.name)}" maxlength="32" />
          </label>
        </div>` : ''}
      ${validationIssue ? `<div class="feedback ${feedbackKind === 'error' ? 'error' : 'warning'}">${escapeHtml(validationIssue)}</div>` : ''}
      ${feedback ? `<div class="feedback ${feedbackKind === 'error' ? 'error' : feedbackKind === 'warning' ? 'warning' : 'hint'}">${escapeHtml(feedback)}</div>` : ''}
    </section>
  `;
}

/**
 * Explica un timeout a partir del log serie observado: ciclo de reinicios o un firmware que no es
 * AulaBot. Devuelve `undefined` si el log no aporta una causa.
 */
function serialTimeoutDiagnosis(
  error: unknown,
  target: DeviceTransport | undefined,
): { title: string; detail: string } | undefined {
  if (errorText(error) !== 'timeout' || !(target instanceof WebSerialTransport)) return undefined;
  if (target.bootLoopDetected) {
    const firmwareHint = target.legacyBootEventDetected
      ? `La placa informa un arranque sin versión ni protección de brownout; actualizá el firmware desde la pantalla Firmware a AulaBot ${FIRMWARE_VERSION}.`
      : `Confirmá en la pantalla Firmware que esté instalado AulaBot ${FIRMWARE_VERSION}, que pausa el circuito después de un brownout.`;
    return {
      title: 'La placa se reinicia continuamente',
      detail: `El ESP32 arranca y vuelve a reiniciarse cada pocos segundos${target.brownoutDetected ? ' por una caída de tensión (brownout)' : ''}. Desconectá servos, motores y otros actuadores o alimentalos con una fuente externa, probá otro cable o puerto USB y volvé a conectar. ${firmwareHint}`,
    };
  }
  const foreign = target.foreignFirmware;
  if (foreign) {
    return {
      title: foreign === 'esphome'
        ? 'La placa responde, pero tiene firmware ESPHome'
        : 'La placa responde, pero no tiene firmware AulaBot',
      detail: 'Puede que hayas elegido el puerto de otro dispositivo. Elegí el puerto correcto o, si es la placa del proyecto, instalá AulaBot desde la pantalla Firmware.',
    };
  }
  return undefined;
}

/** Explica por qué falló la conexión; antes este diagnóstico se calculaba pero no se mostraba. */
function connectionProblemMarkup(): string {
  if (activeScreen === 'landing' || connectionStatus !== 'error') return '';
  return `<section class="feedback error" role="alert" data-testid="connection-problem">
    <strong>${escapeHtml(connectionText)}</strong>
    <p>${escapeHtml(boardInfo)}</p>
  </section>`;
}

/** Un timeout con una causa reconocible en el log serie se informa por esa causa. */
function deviceErrorText(error: unknown, target: DeviceTransport | undefined): string {
  const diagnosis = serialTimeoutDiagnosis(error, target);
  return diagnosis ? `${diagnosis.title}. ${diagnosis.detail}` : errorText(error);
}

function deviceInfoMarkup(): string {
  const status = deviceStatus;
  const configMarkup = status?.configLoaded === true
    ? deviceConfig === undefined
      ? '<p class="muted">No se pudo leer la configuración instalada.</p>'
      : `<pre class="log config-json">${escapeHtml(JSON.stringify(redactWifiPassword(deviceConfig), null, 2))}</pre>`
    : '<p class="muted">La placa no tiene una configuración instalada.</p>';
  return `
    <dialog class="app-dialog" aria-labelledby="device-info-title" data-testid="device-info-dialog">
      <div class="dialog-head">
        <div><p class="eyebrow">ESP32 conectado</p><h2 id="device-info-title">Información del dispositivo</h2></div>
        <button class="ghost" data-action="close-dialog" aria-label="Cerrar información">×</button>
      </div>
      ${deviceInfoLoading ? '<p role="status">Consultando la placa…</p>' : ''}
      ${deviceInfoError ? `<div class="error" role="alert">${escapeHtml(deviceInfoError)}</div>` : ''}
      ${status ? `
        <dl class="device-details">
          <div><dt>Firmware</dt><dd>${escapeHtml(String(status.fw ?? 'No disponible'))}</dd></div>
          <div><dt>Versión de esquema</dt><dd>${escapeHtml(String(status.schemaVersion ?? 'No disponible'))}</dd></div>
          <div><dt>Familia de chip</dt><dd>${escapeHtml(String(status.chipFamily ?? 'No disponible'))}</dd></div>
          <div><dt>Perfil de placa</dt><dd>${isBoardProfileId(status.boardProfileId) ? escapeHtml(getBoardProfile(status.boardProfileId).name) : 'No disponible'}${status.boardProfileStored === true ? ' · guardado' : ' · pendiente de guardar'}</dd></div>
          <div><dt>Almacenamiento</dt><dd>${status.storageReady === true ? 'Listo' : status.storageReady === false ? 'No disponible' : 'Desconocido'}</dd></div>
          <div><dt>Configuración instalada</dt><dd>${status.configLoaded === true ? 'Sí' : 'No'}</dd></div>
          <div><dt>Ejecución</dt><dd>${status.safeMode === true ? 'Pausada' : status.safeMode === false ? 'Activa' : 'Desconocida'}</dd></div>
          <div><dt>Tiempo encendido</dt><dd>${escapeHtml(formatUptime(status.uptimeMs))}</dd></div>
        </dl>
        <h3>Configuración instalada</h3>
        <p class="warning">La contraseña Wi-Fi se oculta en esta vista.</p>
        ${configMarkup}
      ` : ''}
      <div class="action-line">
        <button class="secondary" data-action="refresh-device-info" ${deviceInfoLoading ? 'disabled' : ''}>Actualizar información</button>
        <button data-action="close-dialog">Cerrar</button>
      </div>
    </dialog>`;
}

function redactWifiPassword(config: unknown): unknown {
  if (!isRecord(config) || !isRecord(config.device) || !isRecord(config.device.wifi)) return config;
  const safeConfig = structuredClone(config);
  const device = safeConfig.device as Record<string, unknown>;
  const wifi = device.wifi as Record<string, unknown>;
  if (typeof wifi.password === 'string' && wifi.password.length > 0) wifi.password = '[REDACTADA]';
  return safeConfig;
}

function wifiStatusLabel(status: WifiConnectionStatus | undefined): string {
  switch (status) {
    case 'disabled': return 'No configurado';
    case 'connecting': return 'Conectando';
    case 'connected': return 'Conectado';
    case 'disconnected': return 'Desconectado';
    case 'error': return 'Error de conexión';
    default: return 'Consultando estado';
  }
}

function wifiErrorLabel(error: string | undefined): string {
  switch (error) {
    case 'no_ap': return 'No se encontró el punto de acceso guardado.';
    case 'connection_failed': return 'El punto de acceso rechazó la conexión. Revisá la clave.';
    case 'scan_failed': return 'No se pudo completar la búsqueda de redes.';
    case 'scan_timeout': return 'La búsqueda de redes tardó demasiado. Volvé a intentarlo.';
    case 'wifi_password_required': return 'Ingresá una clave para esta red protegida.';
    default: return error ?? '';
  }
}

function wifiCurrentContentMarkup(): string {
  const status = wifiStatus;
  const currentNetwork = status?.ssid || status?.configuredSsid || 'Sin red configurada';
  const statusDetail = status?.status === 'error' && status.error
    ? `<p class="error" role="alert">${escapeHtml(wifiErrorLabel(status.error))}</p>`
    : '';
  return `
    <span class="status ${status?.status ?? 'connecting'}" data-testid="wifi-connection-status" role="status">${escapeHtml(wifiStatusLabel(status?.status))}</span>
    <dl class="wifi-live-details">
      <div><dt>Red</dt><dd>${escapeHtml(currentNetwork)}</dd></div>
      <div><dt>Dirección IP</dt><dd>${escapeHtml(status?.ip ?? 'No disponible')}</dd></div>
    </dl>
    ${statusDetail}
    ${wifiStatusError ? `<p class="error" role="alert">${escapeHtml(wifiStatusError)}</p>` : ''}`;
}

function wifiScanContentMarkup(): string {
  const networks = wifiNetworks.map((network, index) => {
    const signal = network.rssi >= -55 ? 'Muy buena' : network.rssi >= -67 ? 'Buena' : network.rssi >= -75 ? 'Regular' : 'Débil';
    const networkName = network.ssid || 'Red oculta';
    return `<li>
      <button class="wifi-network" type="button" data-action="select-wifi-network" data-index="${index}" ${network.ssid ? '' : 'disabled'}>
        <span><strong>${escapeHtml(networkName)}</strong><small>${network.secured ? 'Protegida' : 'Abierta'}</small></span>
        <span class="wifi-signal">${signal} · ${network.rssi} dBm</span>
      </button>
    </li>`;
  }).join('');
  const scanMessage = wifiScanStatus === 'scanning'
    ? '<p class="muted" role="status">Buscando redes Wi-Fi…</p>'
    : wifiScanStatus === 'error'
      ? `<p class="error" role="alert">${escapeHtml(wifiErrorLabel(wifiScanError))}</p>`
      : wifiScanStatus === 'complete' && wifiNetworks.length === 0
        ? '<p class="muted">No se encontraron redes anunciadas. También podés escribir un SSID oculto.</p>'
        : '';
  return `
    <div class="wifi-scan-heading">
      <div><h3 id="wifi-scan-title">Redes disponibles</h3><p class="muted">Elegí una red o escribí su SSID manualmente.</p></div>
      <button class="secondary" type="button" data-action="scan-wifi" ${wifiScanStatus === 'scanning' ? 'disabled' : ''}>${wifiScanStatus === 'scanning' ? 'Buscando…' : 'Buscar redes'}</button>
    </div>
    ${scanMessage}
    ${wifiNetworks.length ? `<ul class="wifi-network-list" data-testid="wifi-network-list">${networks}</ul>` : ''}`;
}

function refreshWifiDialogStatus(refreshScan: boolean): void {
  const currentStatus = root!.querySelector<HTMLElement>('[data-testid="wifi-current"]');
  if (currentStatus) currentStatus.innerHTML = wifiCurrentContentMarkup();
  if (refreshScan) {
    const scanArea = root!.querySelector<HTMLElement>('[data-testid="wifi-scan"]');
    if (scanArea) scanArea.innerHTML = wifiScanContentMarkup();
  }
  const saveButton = root!.querySelector<HTMLButtonElement>('[data-testid="wifi-save"]');
  if (saveButton) {
    saveButton.disabled = wifiSaving || !storageReady || wifiScanStatus === 'scanning';
    saveButton.textContent = wifiSaving ? 'Guardando…' : 'Guardar y conectar';
  }
}

function refreshWifiFields(): void {
  const ssidInput = root!.querySelector<HTMLInputElement>('[data-wifi-field="ssid"]');
  const passwordInput = root!.querySelector<HTMLInputElement>('[data-wifi-field="password"]');
  const openNetworkInput = root!.querySelector<HTMLInputElement>('[data-wifi-field="open-network"]');
  if (ssidInput) ssidInput.value = wifiSsid;
  if (passwordInput) {
    passwordInput.value = wifiPassword;
    passwordInput.disabled = wifiOpenNetwork;
  }
  if (openNetworkInput) openNetworkInput.checked = wifiOpenNetwork;
  const secretHint = root!.querySelector<HTMLElement>('[data-testid="wifi-secret-hint"]');
  if (secretHint) {
    secretHint.innerHTML = wifiStatus?.hasPassword && wifiSsid === wifiStatus.configuredSsid && !wifiOpenNetwork
      ? '<p class="muted">La clave guardada se conserva si dejás este campo vacío.</p>'
      : '';
  }
}

function wifiDialogMarkup(): string {
  return `
    <dialog class="app-dialog wifi-dialog" aria-labelledby="wifi-title" data-testid="wifi-dialog">
      <div class="dialog-head">
        <div><p class="eyebrow">Conexión Wi-Fi</p><h2 id="wifi-title">Configurar red</h2></div>
        <button class="ghost" data-action="close-dialog" aria-label="Cerrar Wi-Fi">×</button>
      </div>
      <section class="wifi-current" data-testid="wifi-current" aria-label="Estado actual de Wi-Fi">
        ${wifiCurrentContentMarkup()}
      </section>
      <section class="wifi-scan" data-testid="wifi-scan" aria-labelledby="wifi-scan-title">
        ${wifiScanContentMarkup()}
      </section>
      <form id="wifi-config-form" class="wifi-config-form">
        <label>Nombre de red (SSID)
          <input name="ssid" data-wifi-field="ssid" value="${escapeHtml(wifiSsid)}" maxlength="32" autocomplete="off" required />
        </label>
        <label>Contraseña
          <input name="password" data-wifi-field="password" type="password" value="${escapeHtml(wifiPassword)}" maxlength="64" autocomplete="new-password" ${wifiOpenNetwork ? 'disabled' : ''} />
        </label>
        <div data-testid="wifi-secret-hint">${wifiStatus?.hasPassword && wifiSsid === wifiStatus.configuredSsid && !wifiOpenNetwork
          ? '<p class="muted wifi-secret-hint">La clave guardada se conserva si dejás este campo vacío.</p>'
          : ''}</div>
        <label class="wifi-open-toggle">
          <input type="checkbox" data-wifi-field="open-network" ${wifiOpenNetwork ? 'checked' : ''} />
          Red abierta (sin contraseña)
        </label>
        ${!storageReady ? '<p class="warning" role="status">Inicializá el almacenamiento del ESP32 para guardar la red.</p>' : ''}
        <div class="action-line">
          <button class="primary" type="submit" data-testid="wifi-save" ${wifiSaving || !storageReady || wifiScanStatus === 'scanning' ? 'disabled' : ''}>${wifiSaving ? 'Guardando…' : 'Guardar y conectar'}</button>
          <button class="secondary" type="button" data-action="close-dialog">Cerrar</button>
        </div>
      </form>
      <section class="wifi-pairing" aria-labelledby="wifi-pairing-title">
        <h3 id="wifi-pairing-title">Código de emparejamiento</h3>
        <p class="muted">Usalo para conectar esta placa por Wi-Fi desde otro navegador. Se guarda en este perfil y no se incluye en proyectos.</p>
        <code data-testid="wifi-pairing-code">${escapeHtml(wifiPairingCode || 'Se genera al configurar Wi-Fi')}</code>
      </section>
    </dialog>`;
}

function wifiConnectDialogMarkup(): string {
  return `
    <dialog class="app-dialog wifi-connect-dialog" aria-labelledby="wifi-connect-title" data-testid="wifi-connect-dialog">
      <div class="dialog-head">
        <div><p class="eyebrow">Conexión Wi-Fi local</p><h2 id="wifi-connect-title">Conectar ESP32</h2></div>
        <button class="ghost" data-action="close-dialog" aria-label="Cerrar conexión Wi-Fi">×</button>
      </div>
      <p class="muted">Conectá este equipo a la misma red Wi-Fi que la placa. La primera configuración y actualización del firmware se hacen por USB.</p>
      ${wifiConnectError ? `<p class="error" role="alert">${escapeHtml(wifiConnectError)}</p>` : ''}
      <form id="wifi-connect-form" class="wifi-connect-form">
        <label>Dirección IPv4 local del ESP32
          <input name="address" data-testid="wifi-address" value="${escapeHtml(wifiConnectAddress)}" inputmode="decimal" autocomplete="off" placeholder="192.168.1.42" required />
        </label>
        <label>Código de emparejamiento
          <input name="pairingCode" data-testid="wifi-pairing-input" value="${escapeHtml(wifiPairingCode)}" maxlength="32" autocomplete="off" spellcheck="false" required />
        </label>
        <p class="muted">El navegador puede pedir permiso para acceder a la red local. La PWA no busca ni escanea otros dispositivos.</p>
        <p class="muted">La IP y el código se guardan en este perfil del navegador. Evitá usar un perfil compartido; estos datos no se incluyen en proyectos.</p>
        <div class="action-line">
          <button class="primary" type="submit" data-testid="wifi-connect-submit">Conectar por Wi-Fi</button>
          <button class="secondary" type="button" data-action="close-dialog">Cancelar</button>
        </div>
      </form>
    </dialog>`;
}

function historyDialogMarkup(): string {
  return `
    <dialog class="app-dialog history-dialog" aria-labelledby="history-title" data-testid="history-dialog">
      <div class="dialog-head">
        <div><p class="eyebrow">Sesión actual</p><h2 id="history-title">Historial de comunicación</h2></div>
        <button class="ghost" data-action="close-dialog" aria-label="Cerrar historial">×</button>
      </div>
      <p class="muted">Las contraseñas Wi‑Fi y los códigos de emparejamiento se redactan. El historial no se conserva al recargar la página.</p>
      ${communicationHistory.length
        ? `<pre class="log communication-history-log" id="communication-history-log">${escapeHtml(communicationHistoryMarkup())}</pre>`
        : '<p class="muted">Todavía no hay mensajes de comunicación en esta sesión.</p>'}
      <div class="action-line">
        <button class="secondary" data-action="clear-history" ${communicationHistory.length ? '' : 'disabled'}>Limpiar historial</button>
        <button class="secondary" data-action="export-history" ${communicationHistory.length ? '' : 'disabled'}>Exportar historial</button>
        <button data-action="close-dialog">Cerrar</button>
      </div>
    </dialog>`;
}

function frontendUpdateAlertMarkup(): string {
  if (!frontendUpdateNotice.visible) return '';

  return `<section class="warning frontend-update-alert" data-testid="frontend-update-alert" role="status" aria-live="polite">
    <p>Hay una nueva versión de AulaBot disponible.</p>
    ${frontendUpdateError
      ? '<p role="alert">No se pudo actualizar. Comprueba tu conexión e inténtalo de nuevo.</p>'
      : ''}
    <div class="action-line">
      <button class="primary" data-action="apply-frontend-update" data-testid="frontend-update-action" ${frontendUpdateNotice.isApplying ? 'disabled aria-busy="true"' : ''}>
        ${frontendUpdateNotice.isApplying
          ? '<span class="frontend-update-spinner" aria-hidden="true"></span> Actualizando página…'
          : 'Actualizar ahora'}
      </button>
      <button class="secondary" data-action="dismiss-frontend-update" data-testid="dismiss-frontend-update" aria-label="Posponer actualización de AulaBot">Ahora no</button>
    </div>
  </section>`;
}

function refreshFrontendUpdateArea(): void {
  const area = root!.querySelector<HTMLElement>('#frontend-update-area');
  if (area) area.innerHTML = frontendUpdateAlertMarkup();
}

function networkNoticeMarkup(): string {
  return browserOnline
    ? ''
    : '<p class="warning" data-testid="offline-notice" role="status" aria-live="polite">Sin internet. Tus proyectos siguen disponibles localmente.</p>';
}

function refreshNetworkNotice(): void {
  const area = root!.querySelector<HTMLElement>('#network-status-area');
  if (area) area.innerHTML = networkNoticeMarkup();
}

function clarityConsentDetailsMarkup(): string {
  return `<p>Ayuda a mejorar AulaBot registrando interacciones de uso. Esto permitirá que recibas soporte técnico frente a eventuales problemas.</p>
    <label class="clarity-adult-confirmation">
      <input type="checkbox" data-clarity-adult-confirmation ${clarityAdultConfirmation ? 'checked' : ''}>
      <span>Confirmo que soy adulto responsable y autorizo su uso.</span>
    </label>`;
}

function clarityConsentErrorMarkup(): string {
  return clarityConsentError ? `<p class="error" role="alert">${clarityConsentError}</p>` : '';
}

function clarityConsentBannerMarkup(): string {
  if (!clarityProjectId || clarityConsent) return '';

  return `<section class="warning clarity-consent-notice" aria-labelledby="clarity-consent-banner-title">
    <h2 id="clarity-consent-banner-title">Privacidad y analítica</h2>
    ${clarityConsentDetailsMarkup()}
    ${clarityConsentErrorMarkup()}
    <div class="action-line">
      <button class="primary" data-action="accept-clarity-consent" ${clarityAdultConfirmation ? '' : 'disabled'}>Aceptar analítica</button>
      <button class="secondary" data-action="reject-clarity-consent">Rechazar</button>
    </div>
  </section>`;
}

function clarityConsentDialogMarkup(): string {
  if (activeDialog !== 'clarity-consent') return '';

  const consentActions = clarityConsent === 'accepted'
    ? '<button class="secondary" data-action="withdraw-clarity-consent">Retirar consentimiento</button>'
    : `<button class="primary" data-action="accept-clarity-consent" ${clarityAdultConfirmation ? '' : 'disabled'}>Aceptar analítica</button>
      <button class="secondary" data-action="reject-clarity-consent">Rechazar</button>`;

  return `<dialog class="app-dialog clarity-consent-dialog" aria-labelledby="clarity-consent-title">
    <div class="dialog-head">
      <div><p class="eyebrow">Preferencias de privacidad</p><h2 id="clarity-consent-title">Privacidad y analítica</h2></div>
      <button class="ghost" data-action="close-dialog" aria-label="Cerrar preferencias de privacidad">×</button>
    </div>
    ${clarityConsentErrorMarkup()}
    ${clarityConsent === 'accepted'
      ? '<p>Aceptaste compartir datos de uso para ayudar a mejorar AulaBot y recibir soporte técnico.</p>'
      : clarityConsentDetailsMarkup()}
    <div class="action-line">${consentActions}</div>
  </dialog>`;
}

function handleClarityScriptError(error: Error): void {
  console.error('clarity_script_load_failed', error);
  clarityConsentError = 'No se pudo cargar Clarity. Se intentará nuevamente al recargar la aplicación.';
  render();
}

function updateClarityConsent(choice: ClarityConsentChoice): void {
  try {
    saveClarityConsent(window.localStorage, choice);
  } catch (error) {
    console.error('clarity_consent_save_failed', error);
    clarityConsentError = 'No se pudo guardar la preferencia de analítica. Podés volver a intentarlo.';
    render();
    return;
  }

  clarityConsent = choice;
  clarityConsentError = '';
  clarityAdultConfirmation = false;
  try {
    applyClarityConsent(clarityProjectId, choice, clarityRuntime, handleClarityScriptError);
  } catch (error) {
    console.error('clarity_consent_apply_failed', error);
    clarityConsentError = 'No se pudo actualizar la analítica. Se intentará nuevamente al recargar la aplicación.';
    activeDialog = 'clarity-consent';
    render();
    return;
  }
  activeDialog = undefined;
  render();
}

let firmwareUpdateAlertDismissed = false;
let deviceBoardProfileMismatch = false;

function firmwareUpdateAlertMarkup(): string {
  const selectedProfile = getBoardProfile(selectedBoardProfileId);
  const selectedProfileMatchesChip = detectedChipFamily !== undefined &&
    selectedProfile.family === detectedChipFamily;
  if (!connected || firmwareProtocolAvailable || !selectedProfileMatchesChip ||
      deviceBoardProfileMismatch || firmwareUpdateAlertDismissed) return '';

  return `<section class="warning firmware-update-alert" data-testid="firmware-update-alert" role="status" aria-live="polite">
    <p>El firmware de la placa está desactualizado. Actualizalo para asegurar la compatibilidad con AulaBot.</p>
    <div class="action-line">
      <button class="primary" data-action="show-firmware" data-testid="firmware-update-alert-action">Actualizar firmware</button>
      <button class="secondary" data-action="dismiss-firmware-alert" data-testid="dismiss-firmware-update-alert" aria-label="Cerrar aviso de firmware desactualizado">Cerrar</button>
    </div>
  </section>`;
}

function firmwareMarkup(): string {
  const selectedProfile = getBoardProfile(selectedBoardProfileId);
  const selectedProfileMatchesChip = detectedChipFamily !== undefined &&
    selectedProfile.family === detectedChipFamily;
  const canFlashFirmware = connected && transport instanceof WebSerialTransport &&
    selectedProfileMatchesChip &&
    !deviceBoardProfileMismatch && connectionStatus !== 'error';
  const profileSelectionStatus = !connected
    ? 'El perfil se guarda localmente hasta conectar la placa.'
    : detectedChipFamily && !compatible
      ? `${detectedChipFamily} detectado. Actualizá el firmware para guardar el perfil en el ESP32.`
      : deviceBoardProfileStored
        ? `Perfil guardado en el ESP32: ${deviceBoardProfileId ? getBoardProfile(deviceBoardProfileId).name : 'verificado'}.`
        : storageReady
          ? 'El perfil seleccionado todavía no está guardado en el ESP32.'
          : 'Inicializá LittleFS para guardar el perfil del ESP32.';
  const profileSelectorDisabled = flashInProgress ||
    (connected && firmwareProtocolAvailable && !storageReady);
  return `
    <section class="step-panel firmware-screen" data-testid="firmware-screen">
      <p class="eyebrow">Mantenimiento del ESP32</p>
      <h1>Firmware y modelo de placa</h1>
      <p class="muted">Elegí el modelo exacto del ESP32 para mostrar su pinout. Al conectarte, AulaBot lee el perfil guardado en la placa; la configuración y los proyectos de LittleFS se conservan al actualizar el firmware.</p>
      <div class="firmware-board-profile">
        <div class="board-profile-setting firmware-profile-setting">
          <label for="firmware-board-profile-select">Modelo de ESP32</label>
          <select id="firmware-board-profile-select" data-field="firmware-board-profile" data-testid="firmware-board-profile-select" aria-describedby="firmware-board-profile-status" ${profileSelectorDisabled ? 'disabled' : ''}>
            ${BOARD_PROFILES.map((profile) => `
              <option value="${profile.id}" ${profile.id === selectedProfile.id ? 'selected' : ''} ${detectedChipFamily && profile.family !== detectedChipFamily ? 'disabled' : ''}>${escapeHtml(profile.name)} (${escapeHtml(profile.module)})</option>
            `).join('')}
          </select>
          <span class="muted" id="firmware-board-profile-status">${escapeHtml(profileSelectionStatus)}</span>
        </div>
        <p class="muted">Vista previa del pinout seleccionado</p>
        ${renderBoardPreview(selectedProfile.id)}
      </div>
      <ol class="firmware-steps">
        <li><strong>Confirmá la conexión.</strong> El modelo seleccionado debe corresponder al pinout físico. El actualizador reutiliza el mismo puerto serie autorizado al conectar; no abre otro selector de dispositivo.</li>
        <li><strong>Iniciá la actualización.</strong> AulaBot liberará el puerto para flashear. Si la placa no entra en modo de arranque, mantené presionado BOOT durante la conexión y soltalo cuando comience el flasheo.</li>
        <li><strong>Esperá la verificación.</strong> No cierres la página ni desconectes la placa. Al terminar, AulaBot guardará el perfil en el ESP32 y comprobará la versión; no enviará ni iniciará tu proyecto automáticamente.</li>
      </ol>
      <div class="warning">El flasheo conserva LittleFS y los proyectos locales. La actualización debe iniciarse explícitamente y puede requerir mantener BOOT.</div>
      ${connected && compatible && !storageReady ? `
        <div class="warning storage-warning" role="status">
          El ESP32 no pudo montar LittleFS. Inicializarlo puede borrar los datos inaccesibles que queden en la placa; tus proyectos locales no se modifican.
          <div class="action-line"><button class="danger" data-action="format-storage" data-testid="format-storage">Inicializar almacenamiento</button></div>
        </div>` : ''}
      ${flashInProgress ? `<div class="flash-progress" role="status"><progress id="flash-progress" max="100" value="${flashProgress}"></progress><span id="flash-progress-label">${flashProgress}%</span></div>` : ''}
      ${feedback ? `<div class="feedback ${feedbackKind === 'error' ? 'error' : feedbackKind === 'warning' ? 'warning' : 'hint'}" role="status">${escapeHtml(feedback)}</div>` : ''}
      <div class="action-line">
        ${flashInProgress
          ? ''
          : connectionStatus === 'error' && flashPort
            ? '<button class="primary" data-action="flash" data-testid="retry-flash-firmware">Reintentar</button>'
          : canFlashFirmware
          ? `${connected && compatible && storageReady && !deviceBoardProfileStored
              ? '<button class="secondary" data-action="save-board-profile" data-testid="save-board-profile">Guardar perfil en el ESP32</button>'
              : ''}
            <button class="primary" data-action="flash" data-testid="flash-firmware">${firmwareProtocolAvailable ? 'Reflashear firmware' : 'Actualizar firmware'}</button>`
          : connected && compatible && storageReady && !deviceBoardProfileStored
          ? '<button class="primary" data-action="save-board-profile" data-testid="save-board-profile">Guardar perfil en el ESP32</button>'
          : connected && !(transport instanceof WebSerialTransport)
          ? '<p class="muted">Conectá la placa por USB para actualizar o reflashear el firmware.</p>'
          : `<p class="muted">${connected ? 'Firmware AulaBot compatible y perfil verificado.' : 'Conectá una placa para verificar el firmware y guardar el perfil seleccionado.'}</p>`}
        <button class="secondary" data-action="show-project">Volver a la aplicación</button>
      </div>
    </section>`;
}

type TeacherPlanTextField = Exclude<keyof TeacherPlanDraft, 'format' | 'formatVersion' | 'sequences'>;

function teacherTextField(
  label: string,
  field: TeacherPlanTextField,
  value: string,
  multiline = false,
  placeholder = '',
): string {
  const control = multiline
    ? `<textarea rows="3" data-plan-field="${field}" placeholder="${escapeHtml(placeholder)}">${escapeHtml(value)}</textarea>`
    : `<input data-plan-field="${field}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" />`;
  return `<label>${label}${control}</label>`;
}

function teacherSequenceField(
  label: string,
  field: keyof TeacherPlanSequence,
  value: string,
  multiline = false,
  placeholder = '',
): string {
  const control = multiline
    ? `<textarea rows="3" data-sequence-field="${field}" placeholder="${escapeHtml(placeholder)}">${escapeHtml(value)}</textarea>`
    : `<input data-sequence-field="${field}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" />`;
  return `<label>${label}${control}</label>`;
}

function teacherSequenceMarkup(sequence: TeacherPlanSequence, index: number, count: number): string {
  return `
    <fieldset class="teacher-sequence" data-teacher-sequence data-testid="teacher-sequence">
      <legend>Unidad o secuencia ${index + 1}</legend>
      <div class="teacher-sequence-heading">
        <p class="muted">Organizá los aprendizajes y actividades a lo largo del ciclo lectivo.</p>
        <button class="secondary" type="button" data-action="remove-teacher-sequence" data-index="${index}" ${count === 1 ? 'disabled' : ''}>Quitar unidad</button>
      </div>
      <div class="grid-two">
        ${teacherSequenceField('Nombre de la unidad o secuencia', 'title', sequence.title, false, 'Ej.: Entradas, salidas y automatizaciones')}
        ${teacherSequenceField('Duración estimada', 'duration', sequence.duration, false, 'Ej.: 4 clases')}
        ${teacherSequenceField('Propósitos o aprendizajes', 'learningGoals', sequence.learningGoals, true)}
        ${teacherSequenceField('Contenidos', 'contents', sequence.contents, true)}
        ${teacherSequenceField('Ejercicios y actividades de robótica', 'activities', sequence.activities, true, 'Describí el desafío, los pasos y cómo probar la solución.')}
        ${teacherSequenceField('Recursos', 'resources', sequence.resources, true)}
        ${teacherSequenceField('Evaluación de la secuencia', 'evaluation', sequence.evaluation, true, 'Criterios, evidencias e instrumentos')}
      </div>
    </fieldset>`;
}

function teacherFormMarkup(plan: TeacherPlanDraft): string {
  return `
    <section class="step-panel teacher-builder" aria-labelledby="teacher-builder-title">
      <div class="section-head">
        <div>
          <p class="eyebrow">Plantilla adaptable</p>
          <h2 id="teacher-builder-title">Prepará tu planificación anual</h2>
          <p>Completá los datos del curso y agregá las unidades o secuencias que necesites.</p>
        </div>
      </div>
      <p class="hint">Este formulario organiza tus aportes; no genera ni reemplaza el diseño curricular oficial. Los cambios se guardan automáticamente solo en este navegador.</p>
      <form id="teacher-plan-form" data-testid="teacher-plan-form">
        <h3>Datos del curso</h3>
        <div class="grid-two teacher-form-grid">
          ${teacherTextField('Jurisdicción (provincia o CABA)', 'jurisdiction', plan.jurisdiction)}
          ${teacherTextField('Institución', 'institution', plan.institution)}
          ${teacherTextField('Docente (opcional)', 'teacherName', plan.teacherName)}
          ${teacherTextField('Ciclo lectivo', 'schoolYear', plan.schoolYear, false, 'Ej.: 2026')}
          ${teacherTextField('Nivel y modalidad', 'level', plan.level, false, 'Ej.: Primaria · Segundo ciclo')}
          ${teacherTextField('Año/ciclo y curso/división', 'course', plan.course, false, 'Usá la denominación de tu jurisdicción')}
          ${teacherTextField('Espacio curricular', 'subject', plan.subject, false, 'Ej.: Educación tecnológica')}
          ${teacherTextField('Diseño curricular y referencias locales', 'curriculumReference', plan.curriculumReference, true, 'Área, eje, aprendizaje o página que corresponda')}
        </div>

        <h3>Marco y decisiones pedagógicas</h3>
        <div class="grid-two teacher-form-grid">
          ${teacherTextField('Contexto del grupo', 'context', plan.context, true)}
          ${teacherTextField('Fundamentación', 'rationale', plan.rationale, true)}
          ${teacherTextField('Propósitos y aprendizajes esperados', 'learningGoals', plan.learningGoals, true)}
          ${teacherTextField('Contenidos', 'contents', plan.contents, true)}
          ${teacherTextField('Estrategias de enseñanza', 'teachingStrategies', plan.teachingStrategies, true)}
          ${teacherTextField('Inclusión y ajustes para el grupo', 'inclusion', plan.inclusion, true)}
          ${teacherTextField('Evaluación anual: criterios, evidencias e instrumentos', 'evaluation', plan.evaluation, true)}
          ${teacherTextField('Bibliografía y otros recursos', 'bibliography', plan.bibliography, true)}
        </div>

        <div class="section-head teacher-units-head">
          <div><h3>Unidades, secuencias y ejercicios</h3><p>La cantidad y el orden dependen de tu planificación y del calendario escolar local.</p></div>
          <button class="secondary" type="button" data-action="add-teacher-sequence" data-testid="add-teacher-sequence">Agregar unidad o secuencia</button>
        </div>
        <div class="teacher-sequences">
          ${plan.sequences.map((sequence, index) => teacherSequenceMarkup(sequence, index, plan.sequences.length)).join('')}
        </div>
      </form>
      <div class="teacher-save-status" id="teacher-plan-save-status" role="${teacherPlanError ? 'alert' : 'status'}" data-testid="teacher-save-status">${escapeHtml(teacherPlanError || 'Los cambios se guardan automáticamente en este navegador; no se envían a ningún servidor.')}</div>
      <div class="action-line teacher-form-actions">
        <button class="primary" type="button" data-action="print-teacher-plan" data-testid="print-teacher-plan">Imprimir o guardar como PDF</button>
        <button class="secondary" type="button" data-action="clear-teacher-plan" data-testid="clear-teacher-plan">Borrar planificación</button>
      </div>
    </section>`;
}

function teacherPrintField(label: string, value: string): string {
  const text = escapeHtml(value.trim()).replace(/\n/g, '<br>') || '—';
  return `<section class="teacher-print-field"><h3>${label}</h3><p>${text}</p></section>`;
}

function teacherPrintDocumentMarkup(plan: TeacherPlanDraft): string {
  const sequences = plan.sequences.map((sequence, index) => `
    <section class="teacher-print-sequence">
      <h2>${index + 1}. ${escapeHtml(sequence.title.trim() || `Unidad o secuencia ${index + 1}`)}</h2>
      <p><strong>Duración:</strong> ${escapeHtml(sequence.duration.trim() || '—')}</p>
      ${teacherPrintField('Propósitos o aprendizajes', sequence.learningGoals)}
      ${teacherPrintField('Contenidos', sequence.contents)}
      ${teacherPrintField('Ejercicios y actividades', sequence.activities)}
      ${teacherPrintField('Recursos', sequence.resources)}
      ${teacherPrintField('Evaluación', sequence.evaluation)}
    </section>`).join('');

  return `
    <section class="teacher-print-document" data-testid="teacher-print-document">
      <p class="eyebrow">AulaBot · Robótica educativa</p>
      <h1>Planificación didáctica anual</h1>
      <dl class="teacher-print-meta">
        <div><dt>Jurisdicción</dt><dd>${escapeHtml(plan.jurisdiction || '—')}</dd></div>
        <div><dt>Institución</dt><dd>${escapeHtml(plan.institution || '—')}</dd></div>
        <div><dt>Docente</dt><dd>${escapeHtml(plan.teacherName || '—')}</dd></div>
        <div><dt>Ciclo lectivo</dt><dd>${escapeHtml(plan.schoolYear || '—')}</dd></div>
        <div><dt>Nivel y modalidad</dt><dd>${escapeHtml(plan.level || '—')}</dd></div>
        <div><dt>Año/ciclo y curso/división</dt><dd>${escapeHtml(plan.course || '—')}</dd></div>
        <div><dt>Espacio curricular</dt><dd>${escapeHtml(plan.subject || '—')}</dd></div>
        <div><dt>Diseño curricular y referencias locales</dt><dd>${escapeHtml(plan.curriculumReference || '—')}</dd></div>
      </dl>
      ${teacherPrintField('Contexto del grupo', plan.context)}
      ${teacherPrintField('Fundamentación', plan.rationale)}
      ${teacherPrintField('Propósitos y aprendizajes esperados', plan.learningGoals)}
      ${teacherPrintField('Contenidos', plan.contents)}
      ${teacherPrintField('Estrategias de enseñanza', plan.teachingStrategies)}
      ${teacherPrintField('Inclusión y ajustes', plan.inclusion)}
      ${teacherPrintField('Evaluación anual', plan.evaluation)}
      ${teacherPrintField('Bibliografía y otros recursos', plan.bibliography)}
      <h2>Unidades, secuencias y ejercicios</h2>
      ${sequences}
      <p class="teacher-print-note">Planificación orientativa elaborada por el equipo docente. Adecuar al diseño curricular, normativa y proyecto institucional vigentes.</p>
    </section>`;
}

function loadTeacherPlan(): void {
  if (teacherPlanLoaded) return;
  teacherPlanLoaded = true;
  try {
    teacherPlanDraft = teacherPlanStore.load();
    teacherPlanError = '';
  } catch (error) {
    teacherPlanDraft = undefined;
    recordDiagnosticError(error, 'teacher-plan-load');
    teacherPlanError = errorText(error);
  }
}

function teacherMarkup(): string {
  loadTeacherPlan();
  const planSection = teacherPlanDraft
    ? `${teacherFormMarkup(teacherPlanDraft)}${teacherPrintDocumentMarkup(teacherPlanDraft)}`
    : `<section class="step-panel teacher-storage-error" role="alert">
        <h2>No se pudo abrir el borrador local</h2>
        <p>${escapeHtml(teacherPlanError)}</p>
        <p>Podés borrar el borrador dañado y empezar una planificación nueva.</p>
        <button class="danger" type="button" data-action="clear-teacher-plan">Borrar borrador y empezar de nuevo</button>
      </section>`;

  return `
    <section class="teacher-screen" data-testid="teacher-screen" aria-labelledby="teacher-section-title">
      <section class="teacher-intro">
        <p class="eyebrow">Espacio para docentes</p>
        <h1 id="teacher-section-title">Planificá robótica para tu curso</h1>
        <p>Una guía práctica para vincular propuestas con AulaBot, los aprendizajes del nivel y el diseño curricular de tu jurisdicción.</p>
        <a class="teacher-jump-link" href="#teacher-plan-form" data-testid="teacher-jump-to-plan">Ir directo a mi planificación</a>
      </section>

      <section class="step-panel teacher-guidance" aria-labelledby="teacher-guidance-title">
        <div class="section-head">
          <div><p class="eyebrow">Antes de planificar</p><h2 id="teacher-guidance-title">Qué establece el marco nacional</h2></div>
        </div>
        <div class="warning">
          <strong>No hay un único formulario nacional de planificación docente.</strong>
          <span>En las fuentes oficiales consultadas no encontramos un formato nacional obligatorio para presentarla. Confirmá los requisitos de supervisión, institución y jurisdicción.</span>
        </div>
        <details class="teacher-curriculum-details" data-testid="teacher-curriculum-details">
          <summary>Leer el marco completo y sus fuentes</summary>
          <div class="teacher-curriculum-details-content">
            <p>La Ley de Educación Nacional 26.206 indica que el trabajo docente debe respetar los lineamientos y diseños curriculares de la Nación y de la jurisdicción (art. 67), y prevé acuerdos federales sobre estructuras y aprendizajes comunes (art. 85). La forma de organizar y presentar la planificación debe verificarse localmente.</p>
            <p>La Resolución CFE 343/18 aprobó los NAP de Educación Digital, Programación y Robótica y acordó que las jurisdicciones los incorporen en sus documentos curriculares. Están organizados por ciclos, no como una secuencia nacional fija año por año; sus aprendizajes no son indicadores vinculantes de promoción. Tomalos como marco común y articulalos con el diseño vigente de tu jurisdicción.</p>
            <p>Fundamentación, propósitos, contenidos, secuencias, actividades y evaluación son apartados útiles para organizar una planificación; esta guía no los presenta como requisitos obligatorios fijados por un formato nacional.</p>
            <ul class="teacher-source-list">
              <li><a href="https://www.argentina.gob.ar/normativa/nacional/ley-26206-123542/texto" target="_blank" rel="noreferrer">Ley de Educación Nacional 26.206 (texto oficial)</a></li>
              <li><a href="https://www.educ.ar/recursos/150123/nap-de-educacion-digital-programacion-y-robotica" target="_blank" rel="noreferrer">NAP de Educación Digital, Programación y Robótica · Resolución CFE 343/18</a></li>
              <li><a href="https://www.argentina.gob.ar/nucleos-de-aprendizaje-prioritarios" target="_blank" rel="noreferrer">Núcleos de Aprendizajes Prioritarios · portal oficial</a></li>
            </ul>
            <p class="muted">Consultá también el diseño curricular, la normativa de evaluación y las pautas de planificación de tu provincia o CABA y de tu institución. En ETP y otras modalidades, revisá sus marcos específicos.</p>
          </div>
        </details>
      </section>

      <section class="teacher-examples" aria-labelledby="teacher-examples-title">
        <div class="section-head">
          <div><p class="eyebrow">Ideas para adaptar</p><h2 id="teacher-examples-title">Progresión orientativa de ejercicios</h2></div>
        </div>
        <p class="muted">Son propuestas de AulaBot, no una secuencia oficial prescrita. Ajustá la complejidad al año, los saberes previos, los recursos y el currículo local. Los ejemplos se limitan al prototipo actual de botón y LED.</p>
        <div class="teacher-example-grid">
          <article class="panel teacher-example-card">
            <h3>Primaria · Primer ciclo</h3>
            <p>Reconocer el botón como entrada y el LED como salida; anticipar qué sucede al presionar y registrar observaciones con dibujos o palabras.</p>
          </article>
          <article class="panel teacher-example-card">
            <h3>Primaria · Segundo ciclo</h3>
            <p>Diseñar, probar y depurar una secuencia simple de entrada y salida; proponer una mejora para una necesidad del aula o la escuela.</p>
          </article>
          <article class="panel teacher-example-card">
            <h3>Secundaria · Ciclo Básico</h3>
            <p>Representar una automatización «cuando ocurre X, hacer Y», probar distintos casos y explicar cómo corregir un resultado inesperado.</p>
          </article>
          <article class="panel teacher-example-card">
            <h3>Secundaria · Ciclo Orientado</h3>
            <p>Elegir un problema del entorno, diseñar un prototipo con botón y LED, justificar sus decisiones y analizar qué otras entradas o salidas requeriría una solución completa.</p>
          </article>
        </div>
      </section>

      ${planSection}
    </section>`;
}

function landingMarkup(): string {
  return `
    <div class="landing-screen" data-testid="landing-screen">
      <section class="hero landing-hero">
        <div class="hero-copy">
          <p class="eyebrow">Robótica para aprender haciendo</p>
          <h1>Convertí una idea en tu primer proyecto con ESP32.</h1>
          <p>Diseñá un circuito sencillo, probá una automatización y descubrí cómo interactúan las entradas y salidas de una placa.</p>
          <div class="landing-actions">
            <button class="primary" data-action="open-tool" data-testid="landing-open-tool">Abrir herramienta</button>
            <a class="landing-text-link" href="#esp32-intro">Conocer el ESP32</a>
          </div>
        </div>
        <div class="hero-art" aria-hidden="true">🤖</div>
      </section>

      <section class="landing-section esp32-intro" id="esp32-intro" aria-labelledby="esp32-title">
        <div class="section-head">
          <div>
            <p class="eyebrow">Una computadora pequeña para crear</p>
            <h2 id="esp32-title">¿Qué es el ESP32?</h2>
          </div>
        </div>
        <p>El ESP32 es un microcontrolador que puede leer señales de componentes y controlar otros, como un botón y un LED. AulaBot te guía para armar y probar una primera automatización, sin necesitar escribir código en esta actividad.</p>
        <div class="landing-capability-grid">
          <article class="panel landing-capability">
            <span class="landing-capability-icon" aria-hidden="true">🔌</span>
            <h3>Armá un circuito</h3>
            <p>Ubicá un botón y un LED en el editor y conectalos a pines compatibles del ESP32.</p>
          </article>
          <article class="panel landing-capability">
            <span class="landing-capability-icon" aria-hidden="true">💡</span>
            <h3>Probá una regla</h3>
            <p>Configurá la actividad guiada: al presionar el botón, cambiar el estado del LED.</p>
          </article>
          <article class="panel landing-capability">
            <span class="landing-capability-icon" aria-hidden="true">🧪</span>
            <h3>Conectá y observá</h3>
            <p>Con una placa conectada, sincronizá el proyecto y observá el estado de sus componentes.</p>
          </article>
        </div>
        <aside class="landing-requirements">
          <strong>Para conectar una placa</strong>
          <p>Configurá la Wi-Fi inicial por USB; después conectá desde un navegador actualizado en la misma red local.</p>
        </aside>
      </section>

      <section class="landing-teacher-card" aria-labelledby="landing-teacher-title">
        <div>
          <p class="eyebrow">Un espacio para enseñar</p>
          <h2 id="landing-teacher-title">¿Enseñás robótica?</h2>
          <p>Encontrá ideas para el aula y una planificación adaptable a tu curso.</p>
        </div>
        <button class="secondary" data-action="show-teacher" data-testid="teacher-resources">Ver recursos docentes</button>
      </section>
    </div>`;
}

function readyClass(issue: string): string {
  return issue ? '' : 'connected';
}

function render(): void {
  let projects: ProjectRecord[];
  let profileContext: { active: LocalProfile; profiles: LocalProfile[] };
  try {
    profileContext = initializeProfileContext();
    projects = store.list(profileContext.active.profileId);
  } catch (error) {
    recordDiagnosticError(error, 'project-library', false);
    root!.innerHTML = `<main class="shell"><h1>AulaBot</h1><div class="error">No se pudieron leer los datos locales: ${escapeHtml(errorText(error))}</div><div id="diagnostic-download-area">${diagnosticDownloadMarkup()}</div></main>`;
    return;
  }

  const { active: profile, profiles } = profileContext;
  const project = currentProject();
  if (currentProjectId && !project) currentProjectId = undefined;
  const statusLabel = connectionStatusLabel();
  const connectLabel = connected ? 'Desconectar' : 'Conectar';
  const firmwareActionLabel = connectionStatus === 'outdated' ? 'Actualizar firmware' : 'Firmware y almacenamiento';
  const wifiActionLabel = !connected
    ? 'Conectá la placa por USB para configurar Wi-Fi'
    : !compatible
      ? 'Actualizá el firmware para configurar Wi-Fi'
      : !isSerialConfigurationTransport(transport)
        ? 'Conectá por USB para configurar la red Wi-Fi'
      : 'Configurar Wi-Fi';
  const screenActionMarkup = activeScreen === 'landing'
    ? `<nav class="topbar-navigation" aria-label="Navegación principal">
        <a href="#esp32-intro">ESP32</a>
        <button class="ghost" data-action="show-teacher" data-testid="teacher-open">Para docentes</button>
        <button class="secondary" data-action="open-tool" data-testid="nav-open-tool">Abrir herramienta</button>
      </nav>`
    : '';
  const profileActionMarkup = activeScreen === 'project' ? profileButtonMarkup(profile) : '';
  const backToAppActionMarkup = activeScreen === 'firmware'
    ? `<button class="secondary icon-button responsive-label topbar-back" data-action="show-project" data-testid="back-to-app" aria-label="Volver a la aplicación" title="Volver a la aplicación">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M19 12H5m0 0 7 7m-7-7 7-7"/></svg>
        <span class="icon-button-label">Volver</span>
      </button>`
    : '';
  const topbarControlsMarkup = screenActionMarkup || profileActionMarkup
    ? `<div class="topbar-controls${screenActionMarkup ? ' topbar-controls-navigation' : ''}">${screenActionMarkup}${profileActionMarkup}</div>`
    : '';
  const firmwareActionMarkup = activeScreen === 'project' || activeScreen === 'teacher'
    ? `<button class="ghost icon-button responsive-label" data-action="show-firmware" aria-label="${firmwareActionLabel}" title="${firmwareActionLabel}" data-testid="open-firmware">
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 15V3m0 0L8 7m4-4 4 4M5 13v6h14v-6"/></svg>
        <span class="icon-button-label">Firmware</span>
      </button>`
    : '';
  const wifiActionMarkup = `<button class="secondary icon-button responsive-label" data-action="show-wifi" data-testid="open-wifi" aria-label="${wifiActionLabel}" title="${wifiActionLabel}" ${connected && compatible && isSerialConfigurationTransport(transport) ? '' : 'disabled'}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2.5 8.8a15 15 0 0 1 19 0M5.7 12a10 10 0 0 1 12.6 0m-9.4 3.2a5 5 0 0 1 6.2 0M12 19h.01"/></svg>
        <span class="icon-button-label">Wi-Fi</span>
      </button>`;
  const wifiConnectMarkup = !connected
    ? '<button class="secondary" data-action="connect-wifi" data-testid="connect-wifi">Conectar por Wi-Fi</button>'
    : '';
  const connectionMarkup = activeScreen === 'landing' ? '' : `
        <div class="connection">
          <span class="status ${connectionStatus}" data-testid="status" role="status" aria-label="${escapeHtml(statusLabel)}" title="${escapeHtml(statusLabel)}"></span>
          <button class="secondary icon-button responsive-label ${connected ? '' : 'with-label'}" data-action="connect-usb" data-testid="connect-usb" aria-label="${connectLabel}" title="${connectLabel}">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2v10m0 0-4-4m4 4 4-4M7 12a5 5 0 0 0 10 0M12 17v5"/></svg>
            <span class="icon-button-label">${connectLabel}</span>
          </button>
          ${wifiConnectMarkup}
          ${connected ? `<button class="secondary icon-button responsive-label" data-action="show-device-info" data-testid="device-info" aria-label="Información del dispositivo" title="Información del dispositivo">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9h.01"/></svg>
            <span class="icon-button-label">Info</span>
          </button>` : ''}
          ${wifiActionMarkup}
          <button class="ghost icon-button responsive-label" data-action="show-history" data-testid="communication-history" aria-label="Historial de comunicación" title="Historial de comunicación">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5m4-1v5l3 2"/></svg>
            <span class="icon-button-label">Historial</span>
          </button>
          ${firmwareActionMarkup}
        </div>`;
  root!.innerHTML = `
    <main class="shell">
      <header class="topbar">
        <div class="topbar-brand-group">
          ${backToAppActionMarkup}
          <a class="brand brand-link" href="/" data-action="show-landing" data-testid="brand-home" aria-label="AulaBot, inicio"><div class="brand-mark" aria-hidden="true">⚡</div><div><div class="brand-name">AulaBot</div><div class="brand-tag">Robótica para aprender haciendo</div></div></a>
        </div>
        ${topbarControlsMarkup}
        ${connectionMarkup}
      </header>
      <div id="diagnostic-download-area">${diagnosticDownloadMarkup()}</div>
      ${connectionProblemMarkup()}
      <div id="frontend-update-area">${frontendUpdateAlertMarkup()}</div>
      <div id="network-status-area">${networkNoticeMarkup()}</div>
      ${clarityConsentBannerMarkup()}
      ${firmwareUpdateAlertMarkup()}
      ${activeScreen === 'firmware'
        ? firmwareMarkup()
        : activeScreen === 'landing'
          ? landingMarkup()
          : activeScreen === 'teacher'
            ? teacherMarkup()
          : project
            ? workspaceMarkup(project)
            : libraryMarkup(projects)}
      ${activeDialog === 'device-info'
        ? deviceInfoMarkup()
        : activeDialog === 'history'
          ? historyDialogMarkup()
          : activeDialog === 'wifi'
            ? wifiDialogMarkup()
            : activeDialog === 'wifi-connect'
              ? wifiConnectDialogMarkup()
              : activeDialog === 'profile'
                ? profileDialogMarkup(profiles, profile)
              : clarityConsentDialogMarkup()}
      <div class="feedback" aria-live="polite"></div>
      <p class="footer-note">Sin cuentas ni nube · Tus proyectos quedan guardados en este navegador.
        ${clarityProjectId ? '<button class="ghost clarity-settings-button" data-action="open-clarity-consent">Privacidad y analítica</button>' : ''}
      </p>
    </main>`;
  const dialog = root!.querySelector<HTMLDialogElement>('dialog.app-dialog');
  if (dialog && !dialog.open) dialog.showModal();
  const cameraPreview = root!.querySelector<HTMLVideoElement>('[data-profile-camera]');
  if (cameraPreview && profileCameraStream && cameraPreview.srcObject !== profileCameraStream) {
    cameraPreview.srcObject = profileCameraStream;
    void cameraPreview.play().catch((error: unknown) => {
      stopProfileCamera();
      profileError = `No se pudo iniciar la vista previa de la cámara: ${errorText(error)}.`;
      render();
    });
  }
  refreshSensorPolling();
}

function stopSensorPolling(): void {
  if (sensorPollingTimer) clearInterval(sensorPollingTimer);
  sensorPollingTimer = undefined;
}

function refreshSensorPolling(): void {
  const project = currentProject();
  const shouldPoll = Boolean(
    connected &&
    compatible &&
    storageReady &&
    activeDialog !== 'wifi' &&
    activeDialog !== 'profile' &&
    syncText === 'Sincronizada' &&
    project?.config.peripherals.length &&
    !sensorPollingFailed,
  );
  if (!shouldPoll) {
    stopSensorPolling();
    return;
  }
  if (sensorPollingTimer) return;
  sensorPollingTimer = setInterval(async () => {
    const target = transport;
    if (sensorPollingBusy || !target) return;
    sensorPollingBusy = true;
    try {
      const response = await sendToDevice(target, { cmd: 'get_runtime_state' }, 750);
      if (response.ok !== true || typeof response.buttonPressed !== 'boolean' ||
          typeof response.ledOn !== 'boolean' || !isRecord(response.components)) {
        throw new Error(`No se pudo leer el estado de los componentes (${String(response.error ?? 'respuesta_invalida')}).`);
      }
      const changed = !runtimeStateAvailable ||
        boardButtonPressed !== response.buttonPressed ||
        boardLedOn !== response.ledOn ||
        JSON.stringify(componentValues) !== JSON.stringify(response.components);
      boardButtonPressed = response.buttonPressed;
      boardLedOn = response.ledOn;
      componentValues = response.components;
      runtimeStateAvailable = true;
      if (changed) refreshVisibleCircuitRuntime();
    } catch (error) {
      if (!connected || transport !== target) return;
      sensorPollingFailed = true;
      runtimeStateAvailable = false;
      recordDiagnosticError(error, 'sensor-polling', false);
      sensorPollingError = `Se detuvo la lectura automática de los componentes: ${errorText(error)}.`;
      refreshVisibleCircuitRuntime();
      refreshSensorPollingStatus();
    } finally {
      sensorPollingBusy = false;
    }
  }, 400);
}

function downloadProject(project: ProjectRecord): void {
  const blob = new Blob([JSON.stringify({ ...project, ownerProfileId: undefined }, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${project.projectName.replace(/[^\p{L}\p{N}-]+/gu, '-').toLowerCase() || 'aulabot-project'}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function downloadDiagnosticBundle(): void {
  const page = `${window.location.origin}${window.location.pathname}`;
  const bundle = createDiagnosticBundle(diagnosticLog, communicationHistory, {
    appVersion: CURRENT_APP_VERSION,
    page,
    userAgent: navigator.userAgent,
  });
  const blob = new Blob([bundle], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `aulabot-diagnostico-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function reportDiagnosticError(issueUrl: string): void {
  downloadDiagnosticBundle();
  const issueWindow = window.open(issueUrl, '_blank');
  if (issueWindow) {
    issueWindow.opener = null;
    return;
  }

  window.location.assign(issueUrl);
}

function currentDiagnosticIssueUrl(): string {
  const latestError = [...diagnosticLog].reverse().find((entry) => entry.severity === 'error');
  return createGitHubIssueUrl({
    latestError: latestError?.message ?? '',
    errorTimestamp: latestError?.timestamp ?? '',
    appVersion: CURRENT_APP_VERSION,
    userAgent: navigator.userAgent,
  });
}

function stopWifiPolling(): void {
  if (wifiPollingTimer) clearInterval(wifiPollingTimer);
  wifiPollingTimer = undefined;
  wifiPollingBusy = false;
  wifiPassword = '';
}

function isWifiConnectionStatus(value: unknown): value is WifiConnectionStatus {
  return value === 'disabled' || value === 'connecting' || value === 'connected' ||
    value === 'disconnected' || value === 'error';
}

function isWifiScanStatus(value: unknown): value is typeof wifiScanStatus {
  return value === 'idle' || value === 'scanning' || value === 'complete' || value === 'error';
}

async function readWifiStatus(target: DeviceTransport): Promise<WifiStatus> {
  const response = await sendToDevice(target, { cmd: 'get_wifi_status' });
  if (response.ok !== true || !isWifiConnectionStatus(response.status) ||
      typeof response.enabled !== 'boolean' || typeof response.configuredSsid !== 'string' ||
      typeof response.hasPassword !== 'boolean' || typeof response.openNetwork !== 'boolean') {
    throw new Error(`No se pudo leer el estado Wi-Fi (${String(response.error ?? 'respuesta_invalida')}).`);
  }
  const status: WifiStatus = {
    status: response.status,
    enabled: response.enabled,
    configuredSsid: response.configuredSsid,
    hasPassword: response.hasPassword,
    openNetwork: response.openNetwork,
    ...(typeof response.ssid === 'string' ? { ssid: response.ssid } : {}),
    ...(typeof response.ip === 'string' ? { ip: response.ip } : {}),
    ...(typeof response.error === 'string' ? { error: response.error } : {}),
  };
  if (status.ip) {
    wifiConnectAddress = status.ip;
    window.localStorage.setItem(WIFI_DEVICE_ADDRESS_KEY, status.ip);
  }
  wifiStatus = status;
  return status;
}

async function readWifiScanResults(target: DeviceTransport, total: number): Promise<void> {
  const results: WifiScanNetwork[] = [];
  for (let offset = 0; offset < total; offset += 10) {
    const response = await sendToDevice(target, {
      cmd: 'get_wifi_scan_results',
      offset,
      limit: 10,
    });
    if (response.ok !== true || !Array.isArray(response.networks)) {
      throw new Error(`No se pudo leer la lista de redes Wi-Fi (${String(response.error ?? 'respuesta_invalida')}).`);
    }
    for (const value of response.networks) {
      if (!isRecord(value) || typeof value.ssid !== 'string' ||
          typeof value.rssi !== 'number' || !Number.isInteger(value.rssi) ||
          typeof value.secured !== 'boolean') {
        throw new Error('El firmware devolvió una red Wi-Fi con formato inválido.');
      }
      results.push({ ssid: value.ssid, rssi: value.rssi, secured: value.secured });
    }
    if (response.networks.length === 0 && offset < total) {
      throw new Error('La lista de redes Wi-Fi llegó incompleta.');
    }
  }
  wifiNetworks = results.sort((left, right) => right.rssi - left.rssi || left.ssid.localeCompare(right.ssid));
  wifiScanResultsLoaded = true;
}

async function refreshWifiScanStatus(target: DeviceTransport): Promise<void> {
  const response = await sendToDevice(target, { cmd: 'get_wifi_scan_status' });
  if (response.ok !== true || !isWifiScanStatus(response.status)) {
    throw new Error(`No se pudo consultar la búsqueda de redes (${String(response.error ?? 'respuesta_invalida')}).`);
  }
  wifiScanStatus = response.status;
  if (wifiScanStatus === 'error') {
    wifiScanError = typeof response.error === 'string' ? response.error : 'scan_failed';
  } else if (wifiScanStatus === 'complete' && !wifiScanResultsLoaded) {
    if (typeof response.total !== 'number' || !Number.isInteger(response.total) || response.total < 0) {
      throw new Error('El firmware devolvió una cantidad inválida de redes Wi-Fi.');
    }
    await readWifiScanResults(target, response.total);
    wifiScanError = '';
  }
}

async function pollWifiDialog(): Promise<void> {
  if (!transport || !connected || !compatible || activeDialog !== 'wifi' || wifiPollingBusy) return;
  wifiPollingBusy = true;
  const previousScanState = JSON.stringify([wifiScanStatus, wifiScanError, wifiScanResultsLoaded, wifiNetworks]);
  try {
    await readWifiStatus(transport);
    if (wifiScanStatus === 'scanning') await refreshWifiScanStatus(transport);
    wifiStatusError = '';
  } catch (error) {
    wifiStatusError = errorText(error);
    recordDiagnosticError(error, 'wifi-status', false);
  } finally {
    wifiPollingBusy = false;
    if (activeDialog === 'wifi') {
      const currentScanState = JSON.stringify([wifiScanStatus, wifiScanError, wifiScanResultsLoaded, wifiNetworks]);
      refreshWifiDialogStatus(currentScanState !== previousScanState);
    }
  }
}

async function openWifiDialog(): Promise<void> {
  if (!isSerialConfigurationTransport(transport) || !connected || !compatible) {
    throw new Error('Conectá por USB una placa con el firmware AulaBot actualizado.');
  }
  stopWifiPolling();
  activeDialog = 'wifi';
  wifiStatus = undefined;
  wifiStatusError = '';
  wifiSsid = '';
  wifiOpenNetwork = false;
  wifiFormEdited = false;
  wifiNetworks = [];
  wifiScanStatus = 'idle';
  wifiScanError = '';
  wifiScanResultsLoaded = false;
  render();
  try {
    const status = await readWifiStatus(transport);
    const pairing = await sendToDevice(transport, { cmd: 'get_pairing_code' });
    if (pairing.ok !== true || typeof pairing.pairingCode !== 'string' ||
        !/^[0-9a-f]{32}$/.test(pairing.pairingCode)) {
      throw new Error(`No se pudo obtener el código de emparejamiento (${String(pairing.error ?? 'respuesta_invalida')}).`);
    }
    wifiPairingCode = pairing.pairingCode;
    window.localStorage.setItem(WIFI_PAIRING_CODE_KEY, wifiPairingCode);
    if (!wifiFormEdited) {
      wifiSsid = status.configuredSsid;
      wifiOpenNetwork = status.openNetwork;
    }
    await refreshWifiScanStatus(transport);
  } catch (error) {
    wifiStatusError = errorText(error);
    recordDiagnosticError(error, 'wifi-status', false);
  } finally {
    if (activeDialog === 'wifi') {
      refreshWifiDialogStatus(true);
      refreshWifiFields();
      wifiPollingTimer = setInterval(() => void pollWifiDialog(), 3000);
    }
  }
}

function openWifiConnectDialog(): void {
  wifiConnectAddress = window.localStorage.getItem(WIFI_DEVICE_ADDRESS_KEY) ?? wifiConnectAddress;
  wifiPairingCode = window.localStorage.getItem(WIFI_PAIRING_CODE_KEY) ?? wifiPairingCode;
  wifiConnectError = '';
  activeDialog = 'wifi-connect';
  render();
}

async function connectWifiFromForm(form: HTMLFormElement): Promise<void> {
  const formData = new FormData(form);
  const addressValue = formData.get('address');
  const pairingValue = formData.get('pairingCode');
  if (typeof addressValue !== 'string' || typeof pairingValue !== 'string') {
    throw new Error('Completá la dirección IP y el código de emparejamiento.');
  }
  const address = normalizeLocalIpv4(addressValue);
  const pairingCode = pairingValue.trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(pairingCode)) {
    throw new Error('El código de emparejamiento debe tener 32 caracteres hexadecimales.');
  }

  wifiConnectAddress = address;
  wifiPairingCode = pairingCode;
  window.localStorage.setItem(WIFI_DEVICE_ADDRESS_KEY, address);
  window.localStorage.setItem(WIFI_PAIRING_CODE_KEY, pairingCode);
  wifiConnectError = '';
  activeDialog = undefined;
  render();
  await connect(new WifiTransport(address, pairingCode));
  if (!connected && connectionStatus === 'error') {
    wifiConnectError = connectionText;
    activeDialog = 'wifi-connect';
    render();
  }
}

async function startWifiScan(): Promise<void> {
  if (!transport || !connected || !compatible || activeDialog !== 'wifi') return;
  wifiScanStatus = 'scanning';
  wifiScanError = '';
  wifiScanResultsLoaded = false;
  wifiNetworks = [];
  refreshWifiDialogStatus(true);
  try {
    const response = await sendToDevice(transport, { cmd: 'start_wifi_scan' });
    if (response.ok !== true) throw new Error(`No se pudo iniciar la búsqueda (${String(response.error ?? 'error_desconocido')}).`);
    await refreshWifiScanStatus(transport);
  } catch (error) {
    wifiScanStatus = 'error';
    wifiScanError = errorText(error);
    recordDiagnosticError(error, 'wifi-scan', false);
  } finally {
    if (activeDialog === 'wifi') refreshWifiDialogStatus(true);
  }
}

async function saveWifiConfiguration(): Promise<void> {
  if (!isSerialConfigurationTransport(transport) || !connected || !compatible) {
    wifiStatusError = 'Conectá una placa con firmware actualizado antes de guardar.';
    refreshWifiDialogStatus(false);
    return;
  }
  const ssid = wifiSsid.trim();
  if (!ssid || new TextEncoder().encode(ssid).length > 32) {
    wifiStatusError = 'El SSID debe tener entre 1 y 32 bytes UTF-8.';
    refreshWifiDialogStatus(false);
    return;
  }
  const passwordBytes = new TextEncoder().encode(wifiPassword).length;
  if (!wifiOpenNetwork && passwordBytes > 0 && passwordBytes < 8) {
    wifiStatusError = 'La contraseña debe tener entre 8 y 64 bytes UTF-8.';
    refreshWifiDialogStatus(false);
    return;
  }
  if (passwordBytes > 64) {
    wifiStatusError = 'La contraseña no puede superar 64 bytes UTF-8.';
    refreshWifiDialogStatus(false);
    return;
  }
  if (!wifiOpenNetwork && !wifiPassword &&
      (!wifiStatus?.hasPassword || ssid !== wifiStatus.configuredSsid)) {
    wifiStatusError = 'Ingresá la contraseña de esta red protegida.';
    refreshWifiDialogStatus(false);
    return;
  }

  wifiSaving = true;
  wifiStatusError = '';
  refreshWifiDialogStatus(false);
  try {
    const response = await sendToDevice(transport, {
      cmd: 'set_wifi_config',
      ssid,
      password: wifiOpenNetwork ? '' : wifiPassword,
      openNetwork: wifiOpenNetwork,
    });
    if (response.ok !== true) {
      throw new Error(wifiErrorLabel(String(response.error ?? 'No se pudo guardar la configuración Wi-Fi.')));
    }
    const pairing = await sendToDevice(transport, { cmd: 'get_pairing_code' });
    if (pairing.ok !== true || typeof pairing.pairingCode !== 'string' ||
        !/^[0-9a-f]{32}$/.test(pairing.pairingCode)) {
      throw new Error(`La red se guardó, pero no se pudo obtener el código de emparejamiento (${String(pairing.error ?? 'respuesta_invalida')}).`);
    }
    wifiPairingCode = pairing.pairingCode;
    window.localStorage.setItem(WIFI_PAIRING_CODE_KEY, wifiPairingCode);
    wifiConnectAddress = '';
    window.localStorage.removeItem(WIFI_DEVICE_ADDRESS_KEY);
    wifiSsid = ssid;
    wifiPassword = '';
    wifiStatus = {
      status: 'connecting',
      enabled: true,
      configuredSsid: ssid,
      hasPassword: !wifiOpenNetwork,
      openNetwork: wifiOpenNetwork,
    };
    try {
      await checkSync();
    } catch (error) {
      wifiStatusError = `La red se guardó, pero no se pudo verificar la configuración: ${errorText(error)}`;
      recordDiagnosticError(error, 'wifi-config-sync', false);
    }
    try {
      await readWifiStatus(transport);
    } catch (error) {
      if (!wifiStatusError) {
        wifiStatusError = `La red se guardó, pero no se pudo actualizar el estado: ${errorText(error)}`;
      }
      recordDiagnosticError(error, 'wifi-status', false);
    }
  } catch (error) {
    wifiStatusError = errorText(error);
    recordDiagnosticError(error, 'wifi-config', false);
  } finally {
    wifiSaving = false;
    if (activeDialog === 'wifi') {
      refreshWifiDialogStatus(false);
      refreshWifiFields();
    }
  }
}

async function openDeviceInfo(): Promise<void> {
  if (!transport || !connected) throw new Error('Conectá el ESP32 antes de consultar su información.');
  activeDialog = 'device-info';
  deviceInfoLoading = true;
  deviceInfoError = '';
  deviceStatus = undefined;
  deviceConfig = undefined;
  render();
  try {
    const ping = await sendToDevice(transport, { cmd: 'ping' });
    if (ping.ok !== true || ping.pong !== true) throw new Error('La placa no respondió al ping.');
    const status = await sendToDevice(transport, { cmd: 'get_status' });
    if (status.ok !== true) throw new Error(`No se pudo leer el estado (${String(status.error ?? 'error_desconocido')}).`);
    deviceStatus = status;
    if (status.configLoaded === true) {
      const response = await sendToDevice(transport, { cmd: 'get_config' });
      if (response.ok !== true || !isRecord(response.config)) {
        throw new Error(`No se pudo leer la configuración instalada (${String(response.error ?? 'respuesta_invalida')}).`);
      }
      deviceConfig = response.config;
    }
  } catch (error) {
    recordDiagnosticError(error, 'device-info', false);
    deviceInfoError = deviceErrorText(error, transport);
  } finally {
    deviceInfoLoading = false;
    render();
  }
}

function downloadCommunicationHistory(): void {
  const blob = new Blob([JSON.stringify(communicationHistory, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'aulabot-communication-history.json';
  link.click();
  URL.revokeObjectURL(url);
}

function collectTeacherPlanForm(): TeacherPlanDraft {
  const form = root!.querySelector<HTMLFormElement>('#teacher-plan-form');
  if (!form) throw new Error('No se encontró el formulario de planificación docente.');

  const planValue = (field: TeacherPlanTextField): string =>
    form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-plan-field="${field}"]`)?.value ?? '';
  const sequences = Array.from(form.querySelectorAll<HTMLElement>('[data-teacher-sequence]'))
    .map((section): TeacherPlanSequence => {
      const sequenceValue = (field: keyof TeacherPlanSequence): string =>
        section.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-sequence-field="${field}"]`)?.value ?? '';
      return {
        title: sequenceValue('title'),
        duration: sequenceValue('duration'),
        learningGoals: sequenceValue('learningGoals'),
        contents: sequenceValue('contents'),
        activities: sequenceValue('activities'),
        resources: sequenceValue('resources'),
        evaluation: sequenceValue('evaluation'),
      };
    });

  return {
    format: 'aulabot-teacher-plan',
    formatVersion: 1,
    jurisdiction: planValue('jurisdiction'),
    institution: planValue('institution'),
    teacherName: planValue('teacherName'),
    schoolYear: planValue('schoolYear'),
    level: planValue('level'),
    course: planValue('course'),
    subject: planValue('subject'),
    curriculumReference: planValue('curriculumReference'),
    context: planValue('context'),
    rationale: planValue('rationale'),
    learningGoals: planValue('learningGoals'),
    contents: planValue('contents'),
    teachingStrategies: planValue('teachingStrategies'),
    inclusion: planValue('inclusion'),
    evaluation: planValue('evaluation'),
    bibliography: planValue('bibliography'),
    sequences: sequences.length ? sequences : [createEmptyTeacherPlanSequence()],
  };
}

function saveTeacherPlanDraft(draft: TeacherPlanDraft): void {
  teacherPlanDraft = draft;
  try {
    teacherPlanStore.save(draft);
    teacherPlanError = '';
  } catch (error) {
    recordDiagnosticError(error, 'teacher-plan-save');
    teacherPlanError = `No se pudo guardar el borrador local: ${errorText(error)}`;
  }

  const status = root!.querySelector<HTMLElement>('#teacher-plan-save-status');
  if (status) {
    status.textContent = teacherPlanError || 'Borrador guardado en este navegador.';
    status.setAttribute('role', teacherPlanError ? 'alert' : 'status');
  }
  if (teacherPrintUpdateTimer) clearTimeout(teacherPrintUpdateTimer);
  teacherPrintUpdateTimer = setTimeout(() => {
    teacherPrintUpdateTimer = undefined;
    refreshTeacherPrintDocument(draft);
  }, 250);
}

function refreshTeacherPrintDocument(draft: TeacherPlanDraft): void {
  if (teacherPrintUpdateTimer) clearTimeout(teacherPrintUpdateTimer);
  teacherPrintUpdateTimer = undefined;
  const printDocument = root!.querySelector<HTMLElement>('.teacher-print-document');
  if (printDocument) printDocument.outerHTML = teacherPrintDocumentMarkup(draft);
}

async function handleAction(button: HTMLElement): Promise<void> {
  const action = button.dataset.action;
  button.closest<HTMLDetailsElement>('details.project-menu')?.removeAttribute('open');
  stopSensorPolling();
  try {
    if (action === 'show-profiles') {
      profileDialogMode = 'switch';
      profileError = '';
      activeDialog = 'profile';
      render();
    } else if (action === 'activate-profile') {
      const profileId = button.dataset.id;
      if (!profileId) throw new Error('perfil_no_encontrado');
      if (profileId === activeProfileId) {
        stopProfileCamera();
        activeDialog = undefined;
        render();
      } else {
        activateProfile(profileId);
      }
    } else if (action === 'create-profile') {
      profileDialogMode = 'create';
      profileDraftName = '';
      profileDraftImage = { kind: 'avatar', avatarId: PROFILE_AVATAR_IDS[0] };
      profileError = '';
      render();
    } else if (action === 'edit-profile') {
      const profile = currentProfile();
      profileDialogMode = 'edit';
      profileDraftName = profile.displayName;
      profileDraftImage = profile.image;
      profileError = '';
      render();
    } else if (action === 'choose-profile-avatar') {
      const avatarId = button.dataset.avatarId;
      if (!PROFILE_AVATAR_IDS.includes(avatarId as ProfileAvatarId)) {
        throw new Error('El avatar seleccionado no es válido.');
      }
      stopProfileCamera();
      profileDraftImage = { kind: 'avatar', avatarId: avatarId as ProfileAvatarId };
      profileError = '';
      render();
    } else if (action === 'choose-profile-image') {
      stopProfileCamera();
      render();
      root!.querySelector<HTMLInputElement>('#profile-image-file')?.click();
    } else if (action === 'start-profile-camera') {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('La cámara no está disponible en este navegador.');
      profileCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
      profileError = '';
      render();
    } else if (action === 'capture-profile-photo') {
      const video = root!.querySelector<HTMLVideoElement>('[data-profile-camera]');
      if (!video) throw new Error('camara_no_lista');
      profileDraftImage = captureProfileImage(video);
      profileError = '';
      stopProfileCamera();
      render();
    } else if (action === 'stop-profile-camera') {
      stopProfileCamera();
      profileError = '';
      render();
    } else if (action === 'cancel-profile-edit') {
      stopProfileCamera();
      profileDialogMode = 'switch';
      profileError = '';
      render();
    } else if (action === 'close-profile-dialog') {
      stopProfileCamera();
      activeDialog = undefined;
      profileError = '';
      render();
    } else if (action === 'open-tool') {
      activeScreen = 'project';
      currentProjectId = undefined;
      feedback = '';
      render();
    } else if (action === 'show-landing') {
      activeScreen = 'landing';
      currentProjectId = undefined;
      feedback = '';
      render();
    } else if (action === 'new-project') {
      if (connected && (!compatible || !deviceBoardProfileId)) {
        throw new Error('Actualizá el firmware y guardá el perfil de placa antes de crear un proyecto conectado.');
      }
      const projectBoardProfileId = connected ? deviceBoardProfileId : selectedBoardProfileId;
      if (!projectBoardProfileId) throw new Error('No se pudo determinar el perfil de placa del proyecto.');
      const name = window.prompt('¿Cómo se va a llamar tu proyecto?', 'Mi primer robot');
      if (name === null) return;
      const ownerProfileId = activeProfileId;
      if (!ownerProfileId) throw new Error('perfil_no_encontrado');
      const project = store.create(name, ownerProfileId, projectBoardProfileId);
      currentProjectId = project.projectId;
      tab = 'circuit';
      circuitZoom = 1;
      circuitFitToWidth = false;
      runtimeStateAvailable = false;
      sensorValues = {};
      componentValues = {};
      selectedWirePeripheral = undefined;
      feedback = '';
      if (connected) await checkSync();
      render();
    } else if (action === 'open-project') {
      currentProjectId = button.dataset.id;
      tab = 'circuit';
      circuitZoom = 1;
      circuitFitToWidth = false;
      runtimeStateAvailable = false;
      sensorValues = {};
      componentValues = {};
      selectedWirePeripheral = undefined;
      feedback = '';
      if (connected) await checkSync();
      render();
    } else if (action === 'back-library') {
      currentProjectId = undefined;
      await refreshLoadedProjectMatches();
      render();
    } else if (action === 'delete-project') {
      const project = store.get(button.dataset.id ?? '', activeProfileId ?? '');
      if (project && window.confirm(`¿Eliminar “${project.projectName}” de este navegador? La placa no se modifica.`)) {
        store.remove(project.projectId, activeProfileId ?? '');
        loadedProjectIds.delete(project.projectId);
        currentProjectId = undefined;
        render();
      }
    } else if (action === 'rename-project') {
      const project = store.get(button.dataset.id ?? '', activeProfileId ?? '');
      if (project) {
        const name = window.prompt('¿Cómo se va a llamar tu proyecto?', project.projectName);
        if (name === null) return;
        store.rename(project.projectId, name, activeProfileId ?? '');
        render();
      }
    } else if (action === 'export-project') {
      const project = store.get(button.dataset.id ?? '', activeProfileId ?? '') ?? currentProject();
      if (project) downloadProject(project);
    } else if (action === 'download-esp-project') {
      await downloadEspProject();
    } else if (action === 'adopt-device-profile') {
      const project = currentProject();
      if (!project || !deviceBoardProfileId) throw new Error('No hay un perfil de placa verificado para este ESP32.');
      updateProject(project, project.config, project.editorLayout, deviceBoardProfileId);
      await checkSync();
      const validationIssue = configValidationMessage(project.config, deviceBoardProfileId);
      setFeedback(
      validationIssue
        ? `Perfil alineado. Corregí la configuración antes de sincronizar: ${validationIssue}`
        : 'Perfil del proyecto alineado con el ESP32.',
      validationIssue ? 'warning' : 'hint',
      );
    } else if (action === 'save-board-profile') {
      if (!transport || !deviceBoardProfileId || !storageReady) {
        throw new Error('Conectá el ESP32 e inicializá LittleFS antes de guardar el perfil.');
      }
      await persistBoardProfileOnDevice(selectedBoardProfileId, transport);
      await checkSync();
      setFeedback(`Perfil ${getBoardProfile(selectedBoardProfileId).name} guardado en el ESP32.`, 'hint');
    } else if (action === 'import-project') {
      root!.querySelector<HTMLInputElement>('#import-file')?.click();
    } else if (action === 'show-firmware') {
      activeScreen = 'firmware';
      feedback = '';
      render();
    } else if (action === 'show-teacher') {
      activeScreen = 'teacher';
      feedback = '';
      render();
    } else if (action === 'show-project') {
      activeScreen = 'project';
      feedback = '';
      render();
    } else if (action === 'add-teacher-sequence') {
      const draft = collectTeacherPlanForm();
      draft.sequences.push(createEmptyTeacherPlanSequence());
      saveTeacherPlanDraft(draft);
      render();
    } else if (action === 'remove-teacher-sequence') {
      const index = Number(button.dataset.index);
      const draft = collectTeacherPlanForm();
      if (!Number.isInteger(index) || index < 0 || index >= draft.sequences.length) {
        throw new Error('La unidad que querés quitar no es válida.');
      }
      draft.sequences.splice(index, 1);
      if (!draft.sequences.length) draft.sequences.push(createEmptyTeacherPlanSequence());
      saveTeacherPlanDraft(draft);
      render();
    } else if (action === 'print-teacher-plan') {
      const draft = collectTeacherPlanForm();
      saveTeacherPlanDraft(draft);
      refreshTeacherPrintDocument(draft);
      window.print();
    } else if (action === 'clear-teacher-plan') {
      if (!window.confirm('Se borrará el borrador de planificación guardado en este navegador. ¿Continuar?')) return;
      teacherPlanStore.clear();
      teacherPlanDraft = createEmptyTeacherPlan();
      teacherPlanError = '';
      render();
    } else if (action === 'show-device-info' || action === 'refresh-device-info') {
      await openDeviceInfo();
    } else if (action === 'show-wifi') {
      await openWifiDialog();
    } else if (action === 'connect-wifi') {
      openWifiConnectDialog();
    } else if (action === 'scan-wifi') {
      await startWifiScan();
    } else if (action === 'select-wifi-network') {
      const index = Number(button.dataset.index);
      const network = wifiNetworks[index];
      if (!Number.isInteger(index) || !network?.ssid) throw new Error('La red seleccionada no es válida.');
      wifiSsid = network.ssid;
      wifiPassword = '';
      wifiOpenNetwork = !network.secured;
      wifiFormEdited = true;
      wifiStatusError = '';
      refreshWifiFields();
      refreshWifiDialogStatus(false);
    } else if (action === 'show-history') {
      activeDialog = 'history';
      render();
    } else if (action === 'report-diagnostics') {
      reportDiagnosticError(currentDiagnosticIssueUrl());
    } else if (action === 'apply-frontend-update') {
      if (!frontendUpdateNotice.beginApplying()) return;
      frontendUpdateError = '';
      refreshFrontendUpdateArea();
      try {
        await updateServiceWorker();
      } catch (error) {
        console.error('frontend_update_apply_failed', error);
        frontendUpdateNotice.failApplying();
        frontendUpdateError = 'No se pudo actualizar. Comprueba tu conexión e inténtalo de nuevo.';
        refreshFrontendUpdateArea();
      }
    } else if (action === 'dismiss-frontend-update') {
      frontendUpdateNotice.dismiss();
      refreshFrontendUpdateArea();
    } else if (action === 'dismiss-firmware-alert') {
      firmwareUpdateAlertDismissed = true;
      render();
    } else if (action === 'open-clarity-consent') {
      if (!clarityProjectId) {
        clarityConsentError = 'Microsoft Clarity no está configurado para esta publicación.';
      } else {
        clarityAdultConfirmation = false;
        activeDialog = 'clarity-consent';
      }
      render();
    } else if (action === 'accept-clarity-consent') {
      if (!clarityAdultConfirmation) {
        clarityConsentError = 'Confirma que eres una persona adulta responsable antes de habilitar la analítica.';
        render();
      } else {
        updateClarityConsent('accepted');
      }
    } else if (action === 'reject-clarity-consent' || action === 'withdraw-clarity-consent') {
      updateClarityConsent('rejected');
    } else if (action === 'close-dialog') {
      if (activeDialog === 'wifi') stopWifiPolling();
      if (activeDialog === 'profile') stopProfileCamera();
      activeDialog = undefined;
      render();
    } else if (action === 'clear-history') {
      communicationHistory = [];
      render();
    } else if (action === 'export-history') {
      downloadCommunicationHistory();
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
    } else if (action === 'circuit-zoom-in') {
      circuitZoom = Math.min(1.6, Math.round((circuitZoom + 0.15) * 100) / 100);
      circuitFitToWidth = false;
      render();
    } else if (action === 'circuit-zoom-out') {
      circuitZoom = Math.max(0.7, Math.round((circuitZoom - 0.15) * 100) / 100);
      circuitFitToWidth = false;
      render();
    } else if (action === 'circuit-fit-to-width') {
      circuitFitToWidth = true;
      render();
    } else if (action === 'add-component') {
      const type = button.dataset.componentType;
      if (!isCircuitComponentType(type) || type === 'i2c_display') throw new Error('Tipo de componente desconocido.');
      addCircuitComponent(type);
      feedbackKind = 'hint';
      render();
    } else if (action === 'remove-component') {
      const peripheralId = button.dataset.componentId;
      if (!peripheralId) throw new Error('No se indicó qué componente quitar.');
      removeCircuitComponent(peripheralId);
    } else if (action === 'add-automation') {
      const project = currentProject();
      if (!project) return;
      updateProject(project, addAutomation(project.config));
      tab = 'automation';
      render();
    } else if (action === 'add-simple-automation') {
      const project = currentProject();
      if (!project) return;
      updateProject(project, addSimpleAutomation(project.config));
      tab = 'automation';
      render();
    } else if (action === 'remove-automation') {
      const project = currentProject();
      const ruleIndex = Number(button.dataset.ruleIndex);
      if (!project || !Number.isInteger(ruleIndex) || !project.config.automations[ruleIndex]) return;
      updateProject(project, {
        ...project.config,
        automations: project.config.automations.filter((_, index) => index !== ruleIndex),
      });
      render();
    } else if (action === 'add-rule-condition') {
      const project = currentProject();
      const ruleIndex = Number(button.dataset.ruleIndex);
      const sensor = project?.config.peripherals.find((item) => item.role === 'sensor');
      if (!project || !sensor) throw new Error('Agregá un sensor antes de sumar condiciones.');
      setAutomation(project, ruleIndex, (automation) => ({
        ...automation,
        conditions: [...automation.conditions, newCondition(sensor)],
      }));
    } else if (action === 'remove-rule-condition') {
      const project = currentProject();
      const ruleIndex = Number(button.dataset.ruleIndex);
      const conditionIndex = Number(button.dataset.conditionIndex);
      if (!project) return;
      setAutomation(project, ruleIndex, (automation) => ({
        ...automation,
        conditions: automation.conditions.filter((_, index) => index !== conditionIndex),
      }));
    } else if (action === 'add-rule-action') {
      const project = currentProject();
      const ruleIndex = Number(button.dataset.ruleIndex);
      const selectedType = button.dataset.actionType;
      if (!project || !selectedType) return;
      setAutomation(project, ruleIndex, (automation) => ({
        ...automation,
        actions: [...automation.actions, newAction(selectedType as Automation['actions'][number]['type'], project.config)],
      }));
    } else if (action === 'remove-rule-action') {
      const project = currentProject();
      const ruleIndex = Number(button.dataset.ruleIndex);
      const actionIndex = Number(button.dataset.actionIndex);
      if (!project) return;
      setAutomation(project, ruleIndex, (automation) => ({
        ...automation,
        actions: automation.actions.filter((_, index) => index !== actionIndex),
      }));
    } else if (action === 'move-rule-action') {
      const project = currentProject();
      const ruleIndex = Number(button.dataset.ruleIndex);
      const actionIndex = Number(button.dataset.actionIndex);
      const direction = Number(button.dataset.direction);
      if (!project) return;
      setAutomation(project, ruleIndex, (automation) => {
        const destination = actionIndex + direction;
        if (!automation.actions[actionIndex] || !automation.actions[destination]) return automation;
        const actions = [...automation.actions];
        [actions[actionIndex], actions[destination]] = [actions[destination], actions[actionIndex]];
        return { ...automation, actions };
      });
    } else if (action === 'connect-usb') {
      flashPort = undefined;
      if (connected) {
        try {
          await session.close();
        } catch (error) {
          recordDiagnosticError(error, 'disconnect');
          setFeedback(`Se cerró la conexión local, pero no se pudo confirmar la liberación del control: ${errorText(error)}`, 'error');
        } finally {
          detectedChipFamily = undefined;
          deviceBoardProfileId = undefined;
          deviceBoardProfileStored = false;
          firmwareProtocolAvailable = false;
          compatible = false;
          connectionStatus = 'disconnected';
          loadedConfigHash = undefined;
          loadedProjectIds.clear();
          connectionText = 'Desconectado';
          boardInfo = 'Conectá una placa ESP32 por USB o por Wi-Fi.';
          syncText = 'No verificable';
          automationPaused = undefined;
          runtimeStateAvailable = false;
          sensorValues = {};
          componentValues = {};
          stopWifiPolling();
          activeDialog = undefined;
          render();
        }
      } else {
        await connect(new WebSerialTransport());
      }
    } else if (action === 'ping') {
      if (!transport) throw new Error('not_connected');
      try {
        await sendToDevice(transport, { cmd: 'ping' });
      } catch (error) {
        recordDiagnosticError(error, 'ping');
        const message = errorText(error);
        recordCommunication(
          'system',
          message === 'timeout'
            ? 'Sin respuesta. Verificá que seleccionaste el puerto del ESP32 y que tiene cargado el firmware AulaBot.'
            : `Error: ${message}`,
        );
      }
    } else if (action === 'flash') {
      const connectedTransport = transport;
      let selectedPort: SerialPort;
      if (connected && connectedTransport instanceof WebSerialTransport) {
        selectedPort = connectedTransport.getConnectedPort();
      } else if (connectionStatus === 'error' && flashPort) {
        selectedPort = flashPort;
      } else {
        throw new Error('Conectá un ESP32 con firmware incompatible antes de iniciar la actualización.');
      }
      const profileToFlash = selectedBoardProfileId;
      if (detectedChipFamily && getBoardProfile(profileToFlash).family !== detectedChipFamily) {
        throw new Error(`El perfil seleccionado no corresponde a la familia ${detectedChipFamily} detectada.`);
      }
      if (!window.confirm('Se escribirá el firmware AulaBot en el ESP32. La PWA no borrará LittleFS ni tus proyectos locales. ¿Continuar?')) return;
      flashPort = selectedPort;
      if (connectedTransport instanceof WebSerialTransport) await session.close();
      compatible = false;
      automationPaused = undefined;
      connectionStatus = 'connecting';
      connectionText = 'Preparando flasheo';
      activeScreen = 'firmware';
      flashInProgress = true;
      flashProgress = 0;
      render();
      try {
        const result = await flashFirmware(
          selectedPort,
          profileToFlash,
          (progress) => {
            flashProgress = progress;
            const progressElement = document.querySelector<HTMLProgressElement>('#flash-progress');
            const label = document.querySelector<HTMLElement>('#flash-progress-label');
            if (progressElement) progressElement.value = progress;
            if (label) label.textContent = `${progress}%`;
          },
          (message) => {
            recordCommunication('firmware', message);
          },
        );
        connectionText = 'Firmware instalado';
        boardInfo = `AulaBot ${result.firmwareVersion} instalado. Reconectando y verificando…`;
        render();
        await new Promise((resolve) => setTimeout(resolve, 1200));
        await connect(new WebSerialTransport(115200, result.port));
        flashInProgress = false;
      } catch (error) {
        flashInProgress = false;
        connectionStatus = 'error';
        connectionText = 'Flasheo no completado';
        const message = errorText(error);
        const bootHelp = /connect|timeout|sync/i.test(message)
          ? ' Mantené presionado BOOT, hacé clic en reintentar y soltá BOOT cuando comience la conexión.'
          : '';
        const brownoutHelp = connectedTransport instanceof WebSerialTransport && connectedTransport.brownoutDetected
          ? ' La placa informó un brownout antes del flasheo; desconectá servos y motores y asegurá una alimentación estable antes de reintentar.'
          : '';
        if (!bootHelp) flashPort = undefined;
        setFeedback(`${message}${bootHelp}${brownoutHelp}`, 'error');
        render();
      }
      if (compatible) {
        if (storageReady) {
          setFeedback(`Firmware AulaBot verificado. LittleFS y el proyecto se conservaron; no se envió ni se inició el proyecto.`, 'hint');
        } else {
          const initialized = await initializeStorage();
          setFeedback(
            initialized
              ? `Firmware AulaBot verificado e inicialización de LittleFS comprobada. El proyecto no se envió ni se inició.`
              : `Firmware AulaBot verificado. LittleFS sigue sin inicializar; podés reintentarlo desde esta pantalla.`,
            initialized ? 'hint' : 'warning',
          );
        }
      } else if (connectionStatus !== 'error') {
        setFeedback('El flasheo terminó, pero no se pudo verificar el firmware. Revisá la conexión y probá de nuevo.', 'warning');
      }
    } else if (action === 'send-config') {
      await sendProjectConfig();
    } else if (action === 'format-storage') {
      if (await initializeStorage()) {
        setFeedback('Almacenamiento inicializado y verificado. Ya podés sincronizar el proyecto.', 'hint');
      }
    } else if (action === 'start-board' || action === 'pause-board') {
      if (!transport || !compatible) throw new Error('Conectá primero un ESP32 compatible.');
      const pause = action === 'pause-board';
      const response = await sendToDevice(transport, { cmd: 'safe_mode', enabled: pause });
      if (response.ok !== true) throw new Error(`No se pudo cambiar el estado (${String(response.error ?? 'error_desconocido')}).`);
      runtimeStateAvailable = false;
      componentValues = {};
      const stream = await sendToDevice(transport, { cmd: 'stream_sensors', enabled: true, periodMs: 1000 });
      if (stream.ok !== true) throw new Error(`No se pudo mantener la lectura de sensores (${String(stream.error ?? 'respuesta_invalida')}).`);
      if (stream.enabled !== true) throw new Error('La placa no confirmó que las lecturas sigan activas.');
      const paused = await refreshAutomationPaused();
      if (paused !== pause) throw new Error('La placa no confirmó el estado solicitado.');
      const hasEnabledAutomation = currentProject()?.config.automations.some((item) => item.enabled) ?? false;
      setFeedback(paused
        ? hasEnabledAutomation
          ? 'Automatizaciones pausadas; las lecturas continúan en la placa.'
          : 'Circuito pausado; las lecturas continúan en la placa.'
        : hasEnabledAutomation
          ? 'Automatizaciones iniciadas; las lecturas están activas en la placa.'
          : 'Circuito iniciado; las lecturas están activas en la placa.', 'hint');
    } else if (action === 'read-button') {
      if (!transport) throw new Error('Conectá una placa primero.');
      const buttonId = currentProject()?.config.peripherals.find((item) => item.type === 'button')?.id;
      if (!buttonId) throw new Error('Agregá un botón al proyecto.');
      const response = await sendToDevice(transport, { cmd: 'read_sensor', id: buttonId });
      if (response.ok !== true) throw new Error(`No se pudo leer el botón (${String(response.error ?? 'error_desconocido')}).`);
      boardButtonPressed = response.value === true;
      sensorPollingFailed = false;
      sensorPollingError = '';
      render();
    } else if (action === 'set-actuator-state') {
      const value = button.dataset.value;
      if (value !== 'true' && value !== 'false') throw new Error('El estado solicitado para el LED no es válido.');
      const target = transport;
      if (!target || !connected || !compatible) throw new Error('Conectá primero un ESP32 compatible.');
      if (!storageReady) throw new Error('Inicializá el almacenamiento de la placa.');
      if (syncText !== 'Sincronizada') throw new Error('Sincronizá el proyecto con el ESP32.');
      if (automationPaused !== true) throw new Error('Pausá las automatizaciones antes de controlar el LED.');
      const id = button.dataset.componentId;
      const led = currentProject()?.config.peripherals.find((item) => item.id === id && item.type === 'led');
      if (!id || !led) throw new Error('No se encontró el LED que querés controlar.');
      const nextLedState = value === 'true';
      let recoveredFromBusy = false;
      await runComponentCommand(
        id,
        target,
        () => session.enqueue(async (active) => {
          const command = { cmd: 'set_actuator_state', id, value: nextLedState };
          let response = await session.send(active, command);
          if (busyInfo(response)?.scope === 'automation') {
            const pauseResponse = await session.send(active, { cmd: 'safe_mode', enabled: true });
            if (pauseResponse.ok !== true) {
              throw new Error(`No se pudo pausar el circuito para recuperar el LED (${String(pauseResponse.error ?? 'respuesta_invalida')}).`);
            }
            recoveredFromBusy = true;
            response = await session.send(active, command);
          }
          return response;
        }, target),
        () => {
          if (recoveredFromBusy) automationPaused = true;
          componentValues = { ...componentValues, [id]: nextLedState };
          if (currentProject()?.config.peripherals.find((item) => item.type === 'led')?.id === id) {
            boardLedOn = nextLedState;
          }
          runtimeStateAvailable = true;
        },
        (response) => `No se pudo controlar el LED (${String(response.error ?? 'error_desconocido')}).`,
        () => recoveredFromBusy
          ? 'El circuito se pausó para recuperar el control del LED.'
          : `Estado de ${led.name}: ${nextLedState ? 'encendido' : 'apagado'}.`,
      );
    } else if (action === 'buzzer-test') {
      const id = button.dataset.componentId;
      const target = transport;
      if (!id || !target || !connected || !compatible) throw new Error('Conectá primero un ESP32 compatible.');
      if (!storageReady || syncText !== 'Sincronizada') throw new Error('Sincronizá el proyecto antes de probar actuadores.');
      if (automationPaused !== true) throw new Error('Pausá las automatizaciones antes de probar actuadores.');
      const buzzer = currentProject()?.config.peripherals.find((item) => item.id === id &&
        (item.type === 'buzzer' || item.type === 'passive_buzzer'));
      if (!buzzer) throw new Error('No se encontró el zumbador que querés probar.');
      await runComponentCommand(
        id,
        target,
        () => sendToDevice(target, { cmd: 'test_actuator', id, value: true }),
        () => undefined,
        (response) => `No se pudo probar el actuador (${String(response.error ?? 'respuesta_invalida')}).`,
        `Señal breve enviada a ${buzzer.name}.`,
      );
    }
  } catch (error) {
    if (activeDialog === 'profile') {
      profileError = profileErrorText(error);
      render();
    } else {
      setFeedback(errorText(error), 'error');
    }
  } finally {
    refreshSensorPolling();
  }
}

root.addEventListener('cancel', (event) => {
  if (!(event.target instanceof HTMLDialogElement)) return;
  event.preventDefault();
  if (activeDialog === 'wifi') stopWifiPolling();
  if (activeDialog === 'profile') stopProfileCamera();
  activeDialog = undefined;
  render();
}, true);

root.addEventListener('submit', (event) => {
  if (event.target instanceof HTMLFormElement && event.target.id === 'profile-form') {
    event.preventDefault();
    const formData = new FormData(event.target);
    const name = formData.get('profile-name');
    try {
      if (typeof name !== 'string') throw new Error('nombre_requerido');
      if (profileDialogMode === 'create') {
        const profile = profileStore.create(name, profileDraftImage);
        activateProfile(profile.profileId);
      } else {
        const profile = currentProfile();
        profileStore.update(profile.profileId, name, profileDraftImage);
        stopProfileCamera();
        profileDialogMode = 'switch';
        profileError = '';
        render();
      }
    } catch (error) {
      profileError = profileErrorText(error);
      render();
    }
  } else if (event.target instanceof HTMLFormElement && event.target.id === 'teacher-plan-form') {
    event.preventDefault();
  } else if (event.target instanceof HTMLFormElement && event.target.id === 'wifi-config-form') {
    event.preventDefault();
    void saveWifiConfiguration();
  } else if (event.target instanceof HTMLFormElement && event.target.id === 'wifi-connect-form') {
    event.preventDefault();
    void connectWifiFromForm(event.target).catch((error: unknown) => {
      wifiConnectError = errorText(error);
      activeDialog = 'wifi-connect';
      render();
    });
  }
});

async function setServoAngle(id: string, angle: number): Promise<void> {
  if (pendingComponentCommands.has(id)) return;
  const project = currentProject();
  const servo = project?.config.peripherals.find((item) => item.id === id && item.type === 'servo');
  const target = transport;
  if (!servo || !target || !canManuallyControlComponents()) {
    if (connected) setFeedback('El servo solo se puede controlar con el proyecto sincronizado y pausado.', 'error');
    return;
  }

  pendingServoAngles.set(id, angle);
  let recoveredFromBusy = false;
  await runComponentCommand(
    id,
    target,
    () => session.enqueue(async (active) => {
      const command = { cmd: 'set_actuator_state', id, value: angle };
      let response = await session.send(active, command);
      if (busyInfo(response)?.scope === 'automation') {
        const pauseResponse = await session.send(active, { cmd: 'safe_mode', enabled: true });
        if (pauseResponse.ok !== true) {
          throw new Error(`No se pudo pausar el circuito para recuperar el servo (${String(pauseResponse.error ?? 'respuesta_invalida')}).`);
        }
        recoveredFromBusy = true;
        response = await session.send(active, command);
      }
      return response;
    }, target),
    () => {
      if (recoveredFromBusy) automationPaused = true;
      componentValues = { ...componentValues, [id]: angle };
      runtimeStateAvailable = true;
    },
    (response) => `No se pudo mover el servo (${String(response.error ?? 'respuesta_invalida')}).`,
    () => recoveredFromBusy ? 'El circuito se pausó para recuperar el control del servo.' : undefined,
  );
}

async function runComponentCommand(
  id: string,
  target: NonNullable<typeof transport>,
  request: () => Promise<Record<string, unknown>>,
  onSuccess: () => void,
  responseError: (response: Record<string, unknown>) => string,
  successMessage?: string | (() => string | undefined),
): Promise<void> {
  if (pendingComponentCommands.has(id)) return;
  pendingComponentCommands.set(id, 'waiting');
  render();

  let keepLockedForReconnect = false;
  let feedbackMessage: string | undefined;
  let feedbackKind: 'hint' | 'error' = 'hint';
  try {
    const response = await request();
    if (response.ok !== true) throw new Error(responseError(response));
    onSuccess();
    feedbackMessage = typeof successMessage === 'function' ? successMessage() : successMessage;
  } catch (error) {
    if (error instanceof DeviceRebootedError) {
      feedbackMessage = `La placa se reinició mientras ejecutaba la orden${sessionEventLabel(error.boot)}.${
        error.boot.resetReason === 'brownout'
          ? ' Revisá la alimentación USB y desconectá temporalmente los actuadores.'
          : ''}`;
    } else if (errorText(error) === 'timeout') {
      const brownoutHint = target instanceof WebSerialTransport && target.brownoutDetected
        ? ' El ESP32 informó un brownout; revisá la alimentación USB y desconectá temporalmente los actuadores.'
        : '';
      try {
        if (!connected || transport !== target) throw new Error('not_connected');
        const status = await sendToDevice(target, { cmd: 'get_status' });
        if (status.ok !== true || typeof status.safeMode !== 'boolean') {
          throw new Error('No se pudo confirmar el estado de la placa después del timeout.');
        }
        automationPaused = status.safeMode;
        feedbackMessage = `La orden agotó el tiempo de espera; la placa respondió al consultar su estado y el control se reactivó.${brownoutHint}`;
      } catch (recoveryError) {
        keepLockedForReconnect = true;
        recordDiagnosticError(recoveryError, 'component-command-status-recovery');
        feedbackMessage = `La orden agotó el tiempo de espera y no se pudo confirmar el estado. Reconectá la placa para volver a probar.${brownoutHint}`;
      }
    } else {
      feedbackMessage = errorText(error);
    }
    feedbackKind = 'error';
  } finally {
    if (keepLockedForReconnect) {
      pendingComponentCommands.set(id, 'reconnect-required');
    } else {
      pendingComponentCommands.delete(id);
      pendingServoAngles.delete(id);
    }
    if (feedbackMessage) setFeedback(feedbackMessage, feedbackKind);
    else render();
  }
}

root.addEventListener('input', (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.dataset.profileName !== undefined) {
    profileDraftName = target.value;
    return;
  }
  if (target instanceof HTMLTextAreaElement && target.dataset.automationField === 'action-rtttl') {
    const hint = target.closest('label')?.querySelector<HTMLElement>('.rtttl-validation');
    let message = '';
    try {
      parseRtttlMelody(target.value);
    } catch {
      message = 'Formato RTTTL inválido o fuera de los límites.';
    }
    target.setAttribute('aria-invalid', String(Boolean(message)));
    if (hint) {
      hint.textContent = message || `Hasta ${MAX_RTTTL_CHARS} caracteres, ${MAX_RTTTL_NOTES} notas y ${MAX_RTTTL_DURATION_MS / 1000} s de duración.`;
      hint.className = `rtttl-validation ${message ? 'error' : 'muted'}`;
      if (message) hint.setAttribute('role', 'alert');
      else hint.removeAttribute('role');
    }
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.wifiField === 'ssid') {
    wifiSsid = target.value;
    wifiFormEdited = true;
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.wifiField === 'password') {
    wifiPassword = target.value;
    wifiFormEdited = true;
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.wifiField === 'open-network') {
    wifiOpenNetwork = target.checked;
    wifiFormEdited = true;
    if (wifiOpenNetwork) wifiPassword = '';
    return;
  }
  if (target instanceof HTMLInputElement && target.matches('[data-servo-angle]')) {
    const id = target.dataset.servoAngle;
    const angle = Number(target.value);
    if (!id || !Number.isInteger(angle) || angle < 0 || angle > 180) return;
    const valueOutput = [...root!.querySelectorAll<HTMLOutputElement>('[data-servo-value]')]
      .find((output) => output.dataset.servoValue === id);
    if (valueOutput) valueOutput.textContent = `${angle}°`;
    const stateOutput = [...root!.querySelectorAll<HTMLOutputElement>('[data-component-value]')]
      .find((output) => output.dataset.componentValue === id);
    if (stateOutput) stateOutput.textContent = `Ángulo ${angle}°`;
    return;
  }
  if (activeScreen !== 'teacher' || !teacherPlanDraft) return;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) ||
      !target.matches('[data-plan-field], [data-sequence-field]')) return;
  try {
    saveTeacherPlanDraft(collectTeacherPlanForm());
  } catch (error) {
    recordDiagnosticError(error, 'teacher-plan-input');
    teacherPlanError = errorText(error);
    const status = root!.querySelector<HTMLElement>('#teacher-plan-save-status');
    if (status) {
      status.textContent = teacherPlanError;
      status.setAttribute('role', 'alert');
    }
  }
});

root.addEventListener('focusout', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.matches('[data-servo-angle]')) return;
  if (activeScreen === 'project' && tab === 'circuit') refreshVisibleCircuitRuntime();
});

root.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.matches('[data-servo-angle]')) return;
  const id = target.dataset.servoAngle;
  const angle = Number(target.value);
  if (!id || !Number.isInteger(angle) || angle < 0 || angle > 180) return;
  void setServoAngle(id, angle);
});

root.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.matches('[data-clarity-adult-confirmation]')) return;

  clarityAdultConfirmation = target.checked;
  clarityConsentError = '';
  root.querySelectorAll<HTMLInputElement>('[data-clarity-adult-confirmation]').forEach((input) => {
    input.checked = clarityAdultConfirmation;
  });
  root.querySelectorAll<HTMLButtonElement>('[data-action="accept-clarity-consent"]').forEach((button) => {
    button.disabled = !clarityAdultConfirmation;
  });
});

root.addEventListener('click', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const signalTerminal = target.closest<SVGElement>('[data-wire-from]');
  if (signalTerminal) {
    const peripheralId = signalTerminal.dataset.wireFrom;
    const pinName = signalTerminal.dataset.wirePin;
    const peripheral = currentProject()?.config.peripherals.find((item) => item.id === peripheralId);
    if (peripheralId && peripheral && pinName && Object.hasOwn(peripheral.pins, pinName)) {
      selectedWirePeripheral = { peripheralId, pinName };
      feedback = `Terminal ${pinName.toUpperCase()} seleccionado. Elegí un GPIO para ${peripheral.name}.`;
      feedbackKind = 'hint';
      render();
    }
    return;
  }
  const gpioPin = target.closest<SVGGElement>('[data-gpio]');
  if (gpioPin) {
    if (!selectedWirePeripheral) return;
    try {
      connectCircuitComponent(
        selectedWirePeripheral.peripheralId,
        selectedWirePeripheral.pinName,
        Number(gpioPin.dataset.gpio),
      );
      render();
    } catch (error) {
      setFeedback(errorText(error), 'error');
    }
    return;
  }
  const actionTarget = target.closest<HTMLElement>('button[data-action], a[data-action]');
  if (actionTarget) {
    if (actionTarget instanceof HTMLAnchorElement) event.preventDefault();
    void handleAction(actionTarget);
  }
});

root.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const target = event.target;
  if (!(target instanceof Element) || !target.matches('[data-gpio], [data-wire-from]')) return;
  event.preventDefault();
  target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});

root.addEventListener('dragstart', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const paletteItem = target.closest<HTMLElement>('[data-component-palette]');
  if (!paletteItem || !event.dataTransfer) return;
  event.dataTransfer.setData('text/plain', paletteItem.dataset.componentPalette ?? '');
  event.dataTransfer.effectAllowed = 'copy';
});

root.addEventListener('dragover', (event) => {
  const target = event.target;
  if (target instanceof Element && target.closest('svg.circuit-canvas')) event.preventDefault();
});

root.addEventListener('drop', (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const svg = target.closest<SVGSVGElement>('svg.circuit-canvas');
  if (!svg || !event.dataTransfer) return;
  event.preventDefault();
  const type = event.dataTransfer.getData('text/plain');
  if (!isCircuitComponentType(type) || type === 'i2c_display') return;
  try {
    addCircuitComponent(type, pointInCircuitSvg(svg, event.clientX, event.clientY));
    render();
  } catch (error) {
    setFeedback(errorText(error), 'error');
  }
});

root.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !event.isPrimary) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const paletteItem = target.closest<HTMLElement>('[data-component-palette]');
  const paletteType = paletteItem?.dataset.componentPalette;
  if (isCircuitComponentType(paletteType) && paletteType !== 'i2c_display' && paletteItem) {
    draggingPaletteComponent = { type: paletteType, pointerId: event.pointerId };
    paletteItem.setPointerCapture(event.pointerId);
    event.preventDefault();
    return;
  }
  if (target.closest('[data-wire-from]')) return;
  const group = target.closest<SVGGElement>('[data-circuit-component]');
  const svg = group?.ownerSVGElement;
  const project = currentProject();
  const peripheralId = group?.dataset.circuitComponentId;
  if (!group || !svg || !project || !peripheralId ||
      !project.config.peripherals.some((item) => item.id === peripheralId)) return;
  const match = /translate\(([-\d.]+)\s+([-\d.]+)\)/.exec(group.getAttribute('transform') ?? '');
  if (!match) return;
  const position = { x: Number(match[1]), y: Number(match[2]) };
  const pointer = pointInCircuitSvg(svg, event.clientX, event.clientY);
  draggingComponent = {
    peripheralId,
    projectId: project.projectId,
    offset: { x: position.x - pointer.x, y: position.y - pointer.y },
    position,
    pointerId: event.pointerId,
  };
  svg.setPointerCapture(event.pointerId);
  event.preventDefault();
});

root.addEventListener('pointermove', (event) => {
  if (!draggingComponent || event.pointerId !== draggingComponent.pointerId) return;
  const project = store.get(draggingComponent.projectId, activeProfileId ?? '');
  const svg = root!.querySelector<SVGSVGElement>('svg.circuit-canvas');
  if (!project || !svg) return;
  const pointer = pointInCircuitSvg(svg, event.clientX, event.clientY);
  const position = clampCircuitPosition({
    x: pointer.x + draggingComponent.offset.x,
    y: pointer.y + draggingComponent.offset.y,
  });
  draggingComponent.position = position;
  updateCircuitComponentPosition(svg, draggingComponent.peripheralId, position, project.config, project.boardProfileId);
});

root.addEventListener('pointerup', (event) => {
  if (draggingPaletteComponent && event.pointerId === draggingPaletteComponent.pointerId) {
    const type = draggingPaletteComponent.type;
    draggingPaletteComponent = undefined;
    const svg = root!.querySelector<SVGSVGElement>('svg.circuit-canvas');
    const bounds = svg?.getBoundingClientRect();
    if (svg && bounds &&
        event.clientX >= bounds.left && event.clientX <= bounds.right &&
        event.clientY >= bounds.top && event.clientY <= bounds.bottom) {
      try {
        addCircuitComponent(type, pointInCircuitSvg(svg, event.clientX, event.clientY));
        render();
      } catch (error) {
        setFeedback(errorText(error), 'error');
      }
    }
    return;
  }
  if (!draggingComponent || event.pointerId !== draggingComponent.pointerId) return;
  const drag = draggingComponent;
  draggingComponent = undefined;
  const project = store.get(drag.projectId, activeProfileId ?? '');
  if (project) {
    const peripheral = project.config.peripherals.find((item) => item.id === drag.peripheralId);
    const isFirstOfType = peripheral && project.config.peripherals.find((item) => item.type === peripheral.type)?.id === peripheral.id;
    store.save({
      ...project,
      editorLayout: {
        ...project.editorLayout,
        components: { ...project.editorLayout?.components, [drag.peripheralId]: drag.position },
        ...(isFirstOfType && peripheral?.type === 'button' ? { button: drag.position } : {}),
        ...(isFirstOfType && peripheral?.type === 'led' ? { led: drag.position } : {}),
      },
    });
  }
  render();
});

root.addEventListener('pointercancel', () => {
  draggingPaletteComponent = undefined;
  if (!draggingComponent) return;
  draggingComponent = undefined;
  render();
});

root.addEventListener('change', (event) => {
  void handleChangeEvent(event).catch((error: unknown) => recordDiagnosticError(error, 'change-handler'));
});

async function handleChangeEvent(event: Event): Promise<void> {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) return;
  if (target instanceof HTMLInputElement && target.id === 'profile-image-file' && target.files?.[0]) {
    try {
      profileDraftImage = await normalizeProfileImage(target.files[0]);
      profileError = '';
    } catch (error) {
      profileError = profileErrorText(error);
    } finally {
      target.value = '';
      render();
    }
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.wifiField === 'open-network') {
    wifiOpenNetwork = target.checked;
    wifiFormEdited = true;
    if (wifiOpenNetwork) wifiPassword = '';
    refreshWifiFields();
    refreshWifiDialogStatus(false);
    return;
  }
  try {
    if (target instanceof HTMLSelectElement && target.dataset.circuitPinName) {
      const peripheralId = target.dataset.circuitPinPeripheral;
      const pin = Number(target.value);
      if (!peripheralId || !Number.isInteger(pin)) throw new Error('Elegí un GPIO válido para conectar el terminal.');
      connectCircuitComponent(peripheralId, target.dataset.circuitPinName, pin);
      render();
      return;
    }
    if (automationControlChanged(target)) return;
    const project = currentProject();
    if (target.dataset.field === 'project-board-profile' && project) {
      if (!isBoardProfileId(target.value)) throw new Error('El perfil de placa seleccionado no es válido.');
      const validationIssue = configValidationMessage(project.config, target.value);
      updateProject(project, project.config, project.editorLayout, target.value);
      if (connected) await checkSync();
      else saveBoardProfilePreference(target.value);
      setFeedback(
        validationIssue
          ? `Modelo actualizado. Revisá los pines del circuito: ${validationIssue}`
          : `Modelo del proyecto actualizado: ${getBoardProfile(target.value).name}.`,
        validationIssue ? 'warning' : 'hint',
      );
      render();
    } else if (target.dataset.field === 'firmware-board-profile') {
      if (!isBoardProfileId(target.value)) throw new Error('El perfil de placa seleccionado no es válido.');
      await selectFirmwareBoardProfile(target.value);
    } else if (target.dataset.field === 'device-name' && project) {
      updateProject(project, { ...project.config, device: { ...project.config.device, name: target.value } });
      render();
    } else if (target.dataset.field === 'rule-enabled' && project && target instanceof HTMLInputElement) {
      const automation = project.config.automations[0];
      if (automation) {
        updateProject(project, {
          ...project.config,
          automations: [{ ...automation, enabled: target.checked }],
        });
        render();
      }
    } else if (target instanceof HTMLInputElement && target.id === 'import-file' && target.files?.[0]) {
      const ownerProfileId = activeProfileId;
      if (!ownerProfileId) throw new Error('perfil_no_encontrado');
      const imported = store.importProject(await target.files[0].text(), ownerProfileId);
      currentProjectId = imported.projectId;
      tab = 'circuit';
      runtimeStateAvailable = false;
      sensorValues = {};
      componentValues = {};
      selectedWirePeripheral = undefined;
      target.value = '';
      if (connected) await checkSync();
      setFeedback(`Se importó “${imported.projectName}”.`, 'hint');
    }
  } catch (error) {
    setFeedback(errorText(error), 'error');
  }
}

window.addEventListener('online', () => {
  browserOnline = true;
  refreshNetworkNotice();
});
window.addEventListener('offline', () => {
  browserOnline = false;
  refreshNetworkNotice();
});

installDiagnosticCapture();
void initializeApplicationInsights().catch((error: unknown) => {
  recordDiagnosticError(error, 'applicationinsights');
});

(window as unknown as { __aulabot: unknown }).__aulabot = {
  useVirtual: (t: VirtualSerialTransport) => connect(t),
  VirtualSerialTransport,
  createVirtualDevice,
};

render();
