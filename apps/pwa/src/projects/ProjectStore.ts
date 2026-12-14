import {
  configSchema,
  DEFAULT_BOARD_PROFILE_ID,
  isBoardProfileId,
  type BoardProfileId,
  type Config,
} from '@aulabot/schema';

const STORAGE_KEY = 'aulabot.projects.v1';

export interface ProjectRecord {
  format: 'aulabot-project';
  formatVersion: 1;
  projectId: string;
  projectName: string;
  createdAt: string;
  updatedAt: string;
  config: Config;
  boardProfileId: BoardProfileId;
  editorLayout?: CircuitEditorLayout;
}

export interface CircuitEditorLayout {
  button?: { x: number; y: number };
  led?: { x: number; y: number };
}

type ProjectStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function createEmptyConfig(projectName: string): Config {
  return {
    schemaVersion: '1.0',
    device: {
      name: projectName.trim().slice(0, 32) || 'Mi proyecto',
      wifi: { enabled: false, ssid: '', password: '' },
    },
    peripherals: [],
    automations: [],
  };
}

function parseProject(value: unknown): ProjectRecord {
  if (!value || typeof value !== 'object') throw new Error('proyecto_invalido');
  const project = value as Partial<ProjectRecord>;
  const parsedConfig = configSchema.safeParse(project.config);
  const boardProfileId = project.boardProfileId === undefined
    ? DEFAULT_BOARD_PROFILE_ID
    : isBoardProfileId(project.boardProfileId)
      ? project.boardProfileId
      : undefined;
  if (
    project.format !== 'aulabot-project' ||
    project.formatVersion !== 1 ||
    typeof project.projectId !== 'string' ||
    typeof project.projectName !== 'string' ||
    typeof project.createdAt !== 'string' ||
    typeof project.updatedAt !== 'string' ||
    !parsedConfig.success ||
    !boardProfileId
  ) {
    throw new Error('proyecto_invalido');
  }
  return {
    ...project,
    config: parsedConfig.data,
    boardProfileId,
    editorLayout: parseEditorLayout(project.editorLayout),
  } as ProjectRecord;
}

function uniqueProjectName(baseName: string, projects: ProjectRecord[]): string {
  let projectName = baseName;
  let suffix = 2;
  while (projects.some((project) => project.projectName === projectName)) {
    projectName = `${baseName} (${suffix++})`;
  }
  return projectName;
}

function parseEditorLayout(value: unknown): CircuitEditorLayout | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') throw new Error('proyecto_invalido');

  const layout = value as Partial<CircuitEditorLayout>;
  const result: CircuitEditorLayout = {};
  for (const component of ['button', 'led'] as const) {
    const position = layout[component];
    if (position === undefined) continue;
    if (
      !position ||
      typeof position.x !== 'number' ||
      typeof position.y !== 'number' ||
      !Number.isFinite(position.x) ||
      !Number.isFinite(position.y) ||
      position.x < 80 ||
      position.x > 920 ||
      position.y < 80 ||
      position.y > 500
    ) {
      throw new Error('proyecto_invalido');
    }
    result[component] = { x: position.x, y: position.y };
  }
  return result;
}

export class ProjectStore {
  constructor(private readonly storage: ProjectStorage = window.localStorage) {}

  list(): ProjectRecord[] {
    const raw = this.storage.getItem(STORAGE_KEY);
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) throw new Error('biblioteca_invalida');
    return value.map(parseProject);
  }

  create(projectName: string, boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID): ProjectRecord {
    const name = projectName.trim();
    if (!name) throw new Error('nombre_requerido');
    const now = new Date().toISOString();
    const project: ProjectRecord = {
      format: 'aulabot-project',
      formatVersion: 1,
      projectId: crypto.randomUUID(),
      projectName: name,
      createdAt: now,
      updatedAt: now,
      config: createEmptyConfig(name),
      boardProfileId,
    };
    this.write([...this.list(), project]);
    return project;
  }

  createFromConfig(config: Config, boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID): ProjectRecord {
    const projects = this.list();
    const baseName = config.device.name.trim() || 'Proyecto del ESP32';
    const now = new Date().toISOString();
    const project = parseProject({
      format: 'aulabot-project',
      formatVersion: 1,
      projectId: crypto.randomUUID(),
      projectName: uniqueProjectName(baseName, projects),
      createdAt: now,
      updatedAt: now,
      config,
      boardProfileId,
    });
    this.write([...projects, project]);
    return project;
  }

  save(project: ProjectRecord): ProjectRecord {
    const validated = parseProject(project);
    const saved = { ...validated, updatedAt: new Date().toISOString() };
    const projects = this.list();
    const index = projects.findIndex((item) => item.projectId === saved.projectId);
    if (index < 0) throw new Error('proyecto_no_encontrado');
    projects[index] = saved;
    this.write(projects);
    return saved;
  }

  rename(projectId: string, projectName: string): ProjectRecord {
    const name = projectName.trim();
    if (!name) throw new Error('nombre_requerido');
    const project = this.get(projectId);
    if (!project) throw new Error('proyecto_no_encontrado');
    return this.save({ ...project, projectName: name });
  }

  get(projectId: string): ProjectRecord | undefined {
    return this.list().find((project) => project.projectId === projectId);
  }

  remove(projectId: string): void {
    const projects = this.list();
    this.write(projects.filter((project) => project.projectId !== projectId));
  }

  importProject(raw: string): ProjectRecord {
    const incoming = parseProject(JSON.parse(raw) as unknown);
    const projects = this.list();
    const baseName = incoming.projectName;
    const now = new Date().toISOString();
    const imported: ProjectRecord = {
      ...incoming,
      projectId: crypto.randomUUID(),
      projectName: uniqueProjectName(baseName, projects),
      createdAt: now,
      updatedAt: now,
    };
    this.write([...projects, imported]);
    return imported;
  }

  private write(projects: ProjectRecord[]): void {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(projects));
  }
}
