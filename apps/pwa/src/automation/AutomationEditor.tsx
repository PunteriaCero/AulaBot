import * as Blockly from 'blockly';
import CodeMirror from '@uiw/react-codemirror';
import { json } from '@codemirror/lang-json';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  automationSchema,
  validateConfig,
  type Automation,
  type BoardProfileId,
  type Config,
} from '@aulabot/schema';

type EditorMode = Automation['authoringMode'];

interface AutomationEditorProps {
  cacheKey: string;
  automation: Automation;
  config: Config;
  boardProfileId: BoardProfileId;
  onChange: (automation: Automation) => void;
  onModeChange: (mode: EditorMode) => void;
  onDraftValidityChange: (message: string | undefined) => void;
}

const codeDrafts = new Map<string, string>();
type WorkspaceState = ReturnType<typeof Blockly.serialization.workspaces.save>;
const blockSnapshots = new Map<string, WorkspaceState>();
const CODE_DRAFT_STORAGE_KEY = 'aulabot.automation-code-drafts.v1';

const allowedRootKeys = ['id', 'name', 'enabled', 'authoringMode', 'trigger', 'conditions', 'actions', 'cooldownMs'];
const allowedTriggerKeys = ['kind', 'sourceId', 'sourceField', 'op', 'value'];
const allowedConditionKeys: Record<string, string[]> = {
  state_eq: ['kind', 'sourceId', 'value'],
  reading_compare: ['kind', 'sourceId', 'sourceField', 'op', 'value'],
};
const allowedActionKeys: Record<string, string[]> = {
  set_led: ['type', 'targetId', 'state'],
  toggle_led: ['type', 'targetId'],
  set_servo: ['type', 'targetId', 'angle'],
  set_buzzer: ['type', 'targetId', 'state', 'durationMs'],
  play_melody: ['type', 'targetId', 'rtttl'],
  delay: ['type', 'durationMs'],
};

function hasOnlyKeys(value: unknown, allowed: string[]): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.keys(value).every((key) => allowed.includes(key));
}

function hasOnlyAutomationKeys(value: unknown): boolean {
  if (!hasOnlyKeys(value, allowedRootKeys)) return false;
  const record = value as Record<string, unknown>;
  if (!hasOnlyKeys(record.trigger, allowedTriggerKeys) ||
      !Array.isArray(record.conditions) || !Array.isArray(record.actions)) return false;
  return record.conditions.every((condition) => {
    if (typeof condition !== 'object' || condition === null || Array.isArray(condition)) return false;
    const kind = (condition as Record<string, unknown>).kind;
    return typeof kind === 'string' && allowedConditionKeys[kind] !== undefined &&
      hasOnlyKeys(condition, allowedConditionKeys[kind]);
  }) && record.actions.every((action) => {
    if (typeof action !== 'object' || action === null || Array.isArray(action)) return false;
    const type = (action as Record<string, unknown>).type;
    return typeof type === 'string' && allowedActionKeys[type] !== undefined &&
      hasOnlyKeys(action, allowedActionKeys[type]);
  });
}

export function canRepresentAutomation(automation: Automation): boolean {
  return automation.trigger.kind === 'reading_changed' &&
    automation.conditions.every((condition) =>
      condition.kind === 'state_eq' || condition.kind === 'reading_compare') &&
    automation.actions.every((action) => Object.hasOwn(allowedActionKeys, action.type));
}

function readCodeDrafts(): Record<string, string> {
  const raw = window.localStorage.getItem(CODE_DRAFT_STORAGE_KEY);
  if (raw === null) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('El almacenamiento de borradores JSON tiene un formato inválido.');
  }
  const drafts: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') throw new Error('El almacenamiento de borradores JSON tiene un formato inválido.');
    drafts[key] = value;
  }
  return drafts;
}

function readCodeDraft(cacheKey: string): string | undefined {
  const cached = codeDrafts.get(cacheKey);
  if (cached !== undefined) return cached;
  const value = readCodeDrafts()[cacheKey];
  if (value !== undefined) codeDrafts.set(cacheKey, value);
  return value;
}

function saveCodeDraft(cacheKey: string, value: string): void {
  codeDrafts.set(cacheKey, value);
  const drafts = readCodeDrafts();
  drafts[cacheKey] = value;
  window.localStorage.setItem(CODE_DRAFT_STORAGE_KEY, JSON.stringify(drafts));
}

function asSvgBlock(block: Blockly.Block): Blockly.BlockSvg {
  if (!(block instanceof Blockly.BlockSvg)) throw new Error('Blockly creó un bloque que no se puede dibujar.');
  return block;
}

function registerBlocks(sensorOptions: [string, string][], peripheralOptions: [string, string][]): void {
  const safeSensors: [string, string][] = sensorOptions.length ? sensorOptions : [['Sin sensores', '']];
  const safePeripherals: [string, string][] = peripheralOptions.length ? peripheralOptions : [['Sin componentes', '']];
  const sourceFieldOptions: [string, string][] = [
    ['Lectura completa', ''],
    ['Temperatura °C', 'temperatureC'],
    ['Humedad %', 'humidityPct'],
  ];
  const comparisonOptions: [string, string][] = [
    ['igual a', 'eq'],
    ['distinto de', 'neq'],
    ['menor que', 'lt'],
    ['menor o igual que', 'lte'],
    ['mayor que', 'gt'],
    ['mayor o igual que', 'gte'],
  ];

  Blockly.Blocks.aulabot_rule = {
    init() {
      this.appendDummyInput()
        .appendField('Regla')
        .appendField(new Blockly.FieldTextInput('regla_1'), 'ID')
        .appendField(new Blockly.FieldTextInput('Mi regla'), 'NAME')
        .appendField('Activada')
        .appendField(new Blockly.FieldCheckbox('TRUE'), 'ENABLED');
      this.appendDummyInput()
        .appendField('Espera entre ejecuciones (ms)')
        .appendField(new Blockly.FieldNumber(0, 0, 60000, 1), 'COOLDOWN');
      this.appendValueInput('TRIGGER').setCheck('AulaBotTrigger').appendField('CUANDO');
      this.appendStatementInput('CONDITIONS').setCheck('AulaBotCondition').appendField('Y TAMBIÉN (todas)');
      this.appendStatementInput('ACTIONS').setCheck('AulaBotAction').appendField('HACER EN ORDEN');
      this.setColour(210);
      this.setDeletable(false);
      this.setMovable(false);
    },
  };
  Blockly.Blocks.aulabot_trigger = {
    init() {
      this.appendDummyInput()
        .appendField('Si')
        .appendField(new Blockly.FieldDropdown(safeSensors), 'SOURCE')
        .appendField(new Blockly.FieldDropdown(sourceFieldOptions), 'SOURCE_FIELD')
        .appendField(new Blockly.FieldDropdown(comparisonOptions), 'OP')
        .appendField(new Blockly.FieldDropdown([['número', 'number'], ['verdadero/falso', 'boolean']]), 'VALUE_KIND')
        .appendField(new Blockly.FieldTextInput('true'), 'VALUE');
      this.setOutput(true, 'AulaBotTrigger');
      this.setColour(35);
    },
  };
  Blockly.Blocks.aulabot_condition = {
    init() {
      this.appendDummyInput()
        .appendField(new Blockly.FieldDropdown([['Comparar lectura', 'reading_compare'], ['Estado igual a', 'state_eq']]), 'KIND')
        .appendField(new Blockly.FieldDropdown(safeSensors), 'SOURCE')
        .appendField(new Blockly.FieldDropdown(sourceFieldOptions), 'SOURCE_FIELD')
        .appendField(new Blockly.FieldDropdown(comparisonOptions), 'OP')
        .appendField(new Blockly.FieldDropdown([['número', 'number'], ['verdadero/falso', 'boolean']]), 'VALUE_KIND')
        .appendField(new Blockly.FieldTextInput('true'), 'VALUE');
      this.setPreviousStatement(true, 'AulaBotCondition');
      this.setNextStatement(true, 'AulaBotCondition');
      this.setColour(35);
    },
  };
  Blockly.Blocks.aulabot_action = {
    init() {
      this.appendDummyInput()
        .appendField('Acción')
        .appendField(new Blockly.FieldDropdown([
          ['Encender/apagar LED', 'set_led'],
          ['Alternar LED', 'toggle_led'],
          ['Mover servo', 'set_servo'],
          ['Activar zumbador', 'set_buzzer'],
          ['Reproducir melodía', 'play_melody'],
          ['Esperar', 'delay'],
        ]), 'TYPE')
        .appendField('Componente')
        .appendField(new Blockly.FieldDropdown(safePeripherals), 'TARGET');
      this.appendDummyInput()
        .appendField('Estado')
        .appendField(new Blockly.FieldCheckbox('TRUE'), 'STATE')
        .appendField('Ángulo')
        .appendField(new Blockly.FieldNumber(90, 0, 180, 1), 'ANGLE')
        .appendField('Duración (ms)')
        .appendField(new Blockly.FieldNumber(1000, 0, 60000, 1), 'DURATION');
      this.appendDummyInput()
        .appendField('Duración de zumbador (ms)')
        .appendField(new Blockly.FieldNumber(1000, 50, 5000, 50), 'BUZZER_DURATION');
      this.appendDummyInput()
        .appendField('Melodía RTTTL')
        .appendField(new Blockly.FieldTextInput('Aula:d=4,o=5,b=120:c,p,g'), 'RTTTL');
      this.setPreviousStatement(true, 'AulaBotAction');
      this.setNextStatement(true, 'AulaBotAction');
      this.setColour(145);
    },
  };
}

function makeTriggerBlock(workspace: Blockly.Workspace, automation: Automation): Blockly.BlockSvg {
  const block = asSvgBlock(workspace.newBlock('aulabot_trigger'));
  block.setFieldValue(automation.trigger.sourceId, 'SOURCE');
  block.setFieldValue(automation.trigger.sourceField ?? '', 'SOURCE_FIELD');
  block.setFieldValue(automation.trigger.op, 'OP');
  block.setFieldValue(typeof automation.trigger.value === 'boolean' ? 'boolean' : 'number', 'VALUE_KIND');
  block.setFieldValue(String(automation.trigger.value), 'VALUE');
  block.initSvg();
  block.render();
  return block;
}

function makeConditionBlock(workspace: Blockly.Workspace, condition: Automation['conditions'][number]): Blockly.BlockSvg {
  const block = asSvgBlock(workspace.newBlock('aulabot_condition'));
  block.setFieldValue(condition.kind, 'KIND');
  block.setFieldValue(condition.sourceId, 'SOURCE');
  block.setFieldValue(condition.kind === 'reading_compare' ? condition.sourceField ?? '' : '', 'SOURCE_FIELD');
  block.setFieldValue(condition.kind === 'reading_compare' ? condition.op : 'eq', 'OP');
  block.setFieldValue(typeof condition.value === 'boolean' ? 'boolean' : 'number', 'VALUE_KIND');
  block.setFieldValue(String(condition.value), 'VALUE');
  block.initSvg();
  block.render();
  return block;
}

function makeActionBlock(workspace: Blockly.Workspace, action: Automation['actions'][number]): Blockly.BlockSvg {
  const block = asSvgBlock(workspace.newBlock('aulabot_action'));
  block.setFieldValue(action.type, 'TYPE');
  if (action.type !== 'delay') block.setFieldValue(action.targetId, 'TARGET');
  if (action.type === 'set_led' || action.type === 'set_buzzer') {
    block.setFieldValue(action.state ? 'TRUE' : 'FALSE', 'STATE');
  }
  if (action.type === 'set_servo') block.setFieldValue(String(action.angle), 'ANGLE');
  if (action.type === 'set_buzzer') block.setFieldValue(String(action.durationMs ?? 1000), 'BUZZER_DURATION');
  if (action.type === 'play_melody') block.setFieldValue(action.rtttl, 'RTTTL');
  if (action.type === 'delay') block.setFieldValue(String(action.durationMs), 'DURATION');
  block.initSvg();
  block.render();
  return block;
}

function loadAutomation(workspace: Blockly.Workspace, automation: Automation): void {
  const root = asSvgBlock(workspace.newBlock('aulabot_rule'));
  root.setFieldValue(automation.id, 'ID');
  root.setFieldValue(automation.name, 'NAME');
  root.setFieldValue(automation.enabled ? 'TRUE' : 'FALSE', 'ENABLED');
  root.setFieldValue(String(automation.cooldownMs), 'COOLDOWN');
  root.initSvg();
  root.render();

  const trigger = makeTriggerBlock(workspace, automation);
  const triggerConnection = root.getInput('TRIGGER')?.connection;
  if (triggerConnection && trigger.outputConnection) triggerConnection.connect(trigger.outputConnection);

  let conditionConnection = root.getInput('CONDITIONS')?.connection;
  automation.conditions.forEach((condition) => {
    const block = makeConditionBlock(workspace, condition);
    if (conditionConnection && block.previousConnection) conditionConnection.connect(block.previousConnection);
    conditionConnection = block.nextConnection;
  });

  let actionConnection = root.getInput('ACTIONS')?.connection;
  automation.actions.forEach((action) => {
    const block = makeActionBlock(workspace, action);
    if (actionConnection && block.previousConnection) actionConnection.connect(block.previousConnection);
    actionConnection = block.nextConnection;
  });
}

function readAutomation(workspace: Blockly.Workspace): Automation {
  const root = workspace.getTopBlocks(false).find((block) => block.type === 'aulabot_rule');
  const trigger = root?.getInputTargetBlock('TRIGGER');
  if (!root || !trigger) throw new Error('La regla necesita un bloque CUANDO.');

  const sourceId = trigger.getFieldValue('SOURCE');
  const valueKind = trigger.getFieldValue('VALUE_KIND');
  const valueText = trigger.getFieldValue('VALUE');
  const triggerValue: boolean | number = valueKind === 'boolean'
    ? valueText === 'true'
    : Number(valueText);
  const automation: Automation = {
    id: root.getFieldValue('ID'),
    name: root.getFieldValue('NAME'),
    enabled: root.getFieldValue('ENABLED') === 'TRUE',
    authoringMode: 'blocks',
    trigger: {
      kind: 'reading_changed',
      sourceId,
      ...(trigger.getFieldValue('SOURCE_FIELD') ? { sourceField: trigger.getFieldValue('SOURCE_FIELD') } : {}),
      op: trigger.getFieldValue('OP') as Automation['trigger']['op'],
      value: triggerValue,
    } as Automation['trigger'],
    conditions: [],
    actions: [],
    cooldownMs: Number(root.getFieldValue('COOLDOWN')),
  };

  let conditionBlock = root.getInputTargetBlock('CONDITIONS');
  while (conditionBlock) {
    const kind = conditionBlock.getFieldValue('KIND');
    const value = conditionBlock.getFieldValue('VALUE_KIND') === 'boolean'
      ? conditionBlock.getFieldValue('VALUE') === 'true'
      : Number(conditionBlock.getFieldValue('VALUE'));
    automation.conditions.push(kind === 'state_eq'
      ? {
          kind,
          sourceId: conditionBlock.getFieldValue('SOURCE'),
          value,
        }
      : {
          kind,
          sourceId: conditionBlock.getFieldValue('SOURCE'),
          ...(conditionBlock.getFieldValue('SOURCE_FIELD')
            ? { sourceField: conditionBlock.getFieldValue('SOURCE_FIELD') }
            : {}),
          op: conditionBlock.getFieldValue('OP') as Extract<Automation['conditions'][number], { kind: 'reading_compare' }>['op'],
          value,
        });
    conditionBlock = conditionBlock.getNextBlock();
  }

  let actionBlock = root.getInputTargetBlock('ACTIONS');
  while (actionBlock) {
    const type = actionBlock.getFieldValue('TYPE') as Automation['actions'][number]['type'];
    const targetId = actionBlock.getFieldValue('TARGET');
    if (type === 'delay') {
      automation.actions.push({ type, durationMs: Number(actionBlock.getFieldValue('DURATION')) });
    } else if (type === 'set_led') {
      automation.actions.push({ type, targetId, state: actionBlock.getFieldValue('STATE') === 'TRUE' });
    } else if (type === 'toggle_led') {
      automation.actions.push({ type, targetId });
    } else if (type === 'set_servo') {
      automation.actions.push({ type, targetId, angle: Number(actionBlock.getFieldValue('ANGLE')) });
    } else if (type === 'set_buzzer') {
      automation.actions.push({
        type,
        targetId,
        state: actionBlock.getFieldValue('STATE') === 'TRUE',
        durationMs: Number(actionBlock.getFieldValue('BUZZER_DURATION')),
      });
    } else {
      automation.actions.push({ type, targetId, rtttl: actionBlock.getFieldValue('RTTTL') });
    }
    actionBlock = actionBlock.getNextBlock();
  }
  return automation;
}

function validationMessage(
  config: Config,
  automation: Automation,
  boardProfileId: BoardProfileId,
): string | undefined {
  const parsed = automationSchema.safeParse(automation);
  if (!parsed.success) return parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
  const nextConfig = {
    ...config,
    automations: config.automations.map((item) => item.id === automation.id ? parsed.data : item),
  };
  const result = validateConfig(nextConfig, boardProfileId);
  return result.ok ? undefined : result.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
}

function parseCodeDraft(
  value: string,
  config: Config,
  boardProfileId: BoardProfileId,
): { automation?: Automation; message?: string } {
  try {
    const input: unknown = JSON.parse(value);
    if (!hasOnlyAutomationKeys(input)) {
      return { message: 'El JSON contiene campos que este editor no reconoce; se conservaron en el borrador.' };
    }
    const parsed = automationSchema.safeParse(input);
    if (!parsed.success) {
      return { message: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ') };
    }
    const automation = { ...parsed.data, authoringMode: 'code' as const };
    const message = validationMessage(config, automation, boardProfileId);
    return message ? { message } : { automation };
  } catch (error) {
    return {
      message: error instanceof SyntaxError
        ? 'JSON inválido: revisá las comas, llaves, comillas y valores.'
        : error instanceof Error
          ? error.message
          : String(error),
    };
  }
}

export function AutomationEditor({
  cacheKey,
  automation,
  config,
  boardProfileId,
  onChange,
  onModeChange,
  onDraftValidityChange,
}: AutomationEditorProps): ReactElement {
  const [draft, setDraft] = useState(() => codeDrafts.get(cacheKey) ?? JSON.stringify(automation, null, 2));
  const [error, setError] = useState('');
  const blockHost = useRef<HTMLDivElement>(null);
  const currentConfig = useRef(config);
  const currentAutomation = useRef(automation);
  const onChangeRef = useRef(onChange);
  const validityRef = useRef(onDraftValidityChange);

  currentConfig.current = config;
  currentAutomation.current = automation;
  onChangeRef.current = onChange;
  validityRef.current = onDraftValidityChange;

  useEffect(() => {
    if (automation.authoringMode !== 'blocks' || !blockHost.current) return;
    const sensors = config.peripherals
      .filter((peripheral) => peripheral.role === 'sensor')
      .map((peripheral) => [peripheral.name, peripheral.id] as [string, string]);
    const peripherals = config.peripherals.map((peripheral) => [peripheral.name, peripheral.id] as [string, string]);
    registerBlocks(sensors, peripherals);
    const workspace = Blockly.inject(blockHost.current, {
      toolbox: {
        kind: 'categoryToolbox',
        contents: [
          { kind: 'category', name: 'Condiciones', colour: '35', contents: [{ kind: 'block', type: 'aulabot_condition' }] },
          { kind: 'category', name: 'Acciones', colour: '145', contents: [{ kind: 'block', type: 'aulabot_action' }] },
        ],
      },
      trashcan: true,
      move: { scrollbars: true, drag: true, wheel: true },
      zoom: { controls: true, wheel: true, startScale: 0.9 },
      sounds: false,
    });

    const savedState = blockSnapshots.get(cacheKey);
    if (savedState) {
      Blockly.serialization.workspaces.load(savedState, workspace);
    } else {
      loadAutomation(workspace, automation);
    }

    const handleChange = (event: Blockly.Events.Abstract): void => {
      if (event.isUiEvent) return;
      try {
        const next = readAutomation(workspace);
        const issue = validationMessage(currentConfig.current, next, boardProfileId);
        if (issue) {
          setError(issue);
          return;
        }
        setError('');
        blockSnapshots.set(cacheKey, Blockly.serialization.workspaces.save(workspace));
        onChangeRef.current(next);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    };
    workspace.addChangeListener(handleChange);
    return () => {
      blockSnapshots.set(cacheKey, Blockly.serialization.workspaces.save(workspace));
      workspace.dispose();
    };
  }, [automation.authoringMode, boardProfileId, cacheKey, config.peripherals, automation]);

  useEffect(() => {
    if (automation.authoringMode === 'code') {
      let savedDraft: string | undefined;
      let storageError = '';
      try {
        savedDraft = readCodeDraft(cacheKey);
      } catch (caught) {
        storageError = caught instanceof Error ? caught.message : String(caught);
      }
      const initialDraft = savedDraft ?? JSON.stringify(automation, null, 2);
      codeDrafts.set(cacheKey, initialDraft);
      setDraft(initialDraft);
      const parsed = parseCodeDraft(initialDraft, currentConfig.current, boardProfileId);
      const message = storageError
        ? `No se pudo leer el borrador local: ${storageError}`
        : parsed.message;
      setError(message ?? '');
      validityRef.current(message);
      if (parsed.automation && savedDraft !== undefined && !storageError) onChangeRef.current(parsed.automation);
    }
  }, [automation.id, automation.authoringMode, boardProfileId, cacheKey]);

  const handleCodeChange = (value: string): void => {
    setDraft(value);
    try {
      saveCodeDraft(cacheKey, value);
    } catch (caught) {
      const message = `No se pudo guardar el borrador local: ${caught instanceof Error ? caught.message : String(caught)}`;
      setError(message);
      validityRef.current(message);
      return;
    }
    const result = parseCodeDraft(value, currentConfig.current, boardProfileId);
    setError(result.message ?? '');
    validityRef.current(result.message);
    if (result.automation) onChangeRef.current(result.automation);
  };

  return (
    <section className="automation-editor" aria-label={`Editor ${automation.name}`}>
      <nav className="editor-mode-tabs" aria-label="Modo de edición">
        <button type="button" className="secondary" aria-pressed={automation.authoringMode === 'form'} onClick={() => onModeChange('form')}>Formulario</button>
        <button type="button" className="secondary" aria-pressed={automation.authoringMode === 'blocks'} onClick={() => onModeChange('blocks')}>Bloques</button>
        <button type="button" className="secondary" aria-pressed={automation.authoringMode === 'code'} onClick={() => onModeChange('code')}>Código JSON</button>
      </nav>
      {automation.authoringMode === 'blocks' ? (
        <div className="blockly-editor">
          <p>Uní los bloques para describir cuándo se ejecuta la regla y qué acciones ocurren.</p>
          <div ref={blockHost} className="blockly-workspace" data-testid={`automation-blocks-${automation.id}`} />
        </div>
      ) : (
        <div className="json-editor" data-testid={`automation-json-${automation.id}`}>
          <p>Este borrador edita solo esta automatización. El programa de la placa sigue siendo el `Config` validado.</p>
          <CodeMirror
            value={draft}
            height="380px"
            extensions={[json()]}
            onChange={handleCodeChange}
            aria-label={`JSON de ${automation.name}`}
          />
        </div>
      )}
      {error ? <p className="feedback error" role="alert">{error}</p> : null}
      {automation.authoringMode === 'code' && !error
        ? <p className="feedback hint" role="status">JSON válido. Los cambios se guardan en el borrador local.</p>
        : null}
    </section>
  );
}
