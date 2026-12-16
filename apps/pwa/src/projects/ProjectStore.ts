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
  ownerProfileId: string;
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
  components?: Record<string, { x: number; y: number }>;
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

function parseProject(value: unknown, defaultOwnerProfileId?: string): ProjectRecord {
  if (!value || typeof value !== 'object') throw new Error('proyecto_invalido');
  const project = value as Partial<ProjectRecord>;
  const ownerProfileId = project.ownerProfileId === undefined
    ? defaultOwnerProfileId
    : typeof project.ownerProfileId === 'string' && project.ownerProfileId.trim()
      ? project.ownerProfileId
      : undefined;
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
    !ownerProfileId ||
    typeof project.projectName !== 'string' ||
    typeof project.createdAt !== 'string' ||
    typeof project.updatedAt !== 'string' ||
    !parsedConfig.success ||
    !boardProfileId
  ) {
    throw new Error('proyecto_invalido');
  }
  const projectConfig: Config = {
    ...parsedConfig.data,
    device: {
      ...parsedConfig.data.device,
      wifi: { enabled: false, ssid: '', password: '' },
    },
  };
  return {
    ...project,
    ownerProfileId,
    config: projectConfig,
    boardProfileId,
    editorLayout: parseEditorLayout(project.editorLayout),
  } as ProjectRecord;
}

function uniqueProjectName(baseName: string, projects: ProjectRecord[], ownerProfileId: string): string {
  let projectName = baseName;
  let suffix = 2;
  while (projects.some((project) =>
    project.ownerProfileId === ownerProfileId && project.projectName === projectName
  )) {
    projectName = `${baseName} (${suffix++})`;
  }
  return projectName;
}

function parseEditorLayout(value: unknown): CircuitEditorLayout | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') throw new Error('proyecto_invalido');

  const layout = value as Partial<CircuitEditorLayout>;
  const result: CircuitEditorLayout = {};
  const parsePosition = (position: unknown): { x: number; y: number } => {
    if (
      !position ||
      typeof position !== 'object' ||
      typeof (position as { x?: unknown }).x !== 'number' ||
      typeof (position as { y?: unknown }).y !== 'number' ||
      !Number.isFinite((position as { x: number }).x) ||
      !Number.isFinite((position as { y: number }).y) ||
      (position as { x: number }).x < 80 ||
      (position as { x: number }).x > 1120 ||
      (position as { y: number }).y < 80 ||
      (position as { y: number }).y > 1800
    ) {
      throw new Error('proyecto_invalido');
    }
    return { x: (position as { x: number }).x, y: (position as { y: number }).y };
  };
  for (const component of ['button', 'led'] as const) {
    const position = layout[component];
    if (position === undefined) continue;
    result[component] = parsePosition(position);
  }
  if (layout.components !== undefined) {
    if (!layout.components || typeof layout.components !== 'object' || Array.isArray(layout.components)) {
      throw new Error('proyecto_invalido');
    }
    result.components = {};
    for (const [id, position] of Object.entries(layout.components)) {
      if (!/^[a-z][a-z0-9_]{0,31}$/.test(id)) throw new Error('proyecto_invalido');
      result.components[id] = parsePosition(position);
    }
  }
  return result;
}

export class ProjectStore {
  constructor(private readonly storage: ProjectStorage = window.localStorage) {}

  migrateUnownedProjects(defaultOwnerProfileId: string): void {
    const raw = this.storage.getItem(STORAGE_KEY);
    if (raw === null) return;
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) throw new Error('biblioteca_invalida');
    let migrated = false;
    const projects = value.map((item) => {
      if (item && typeof item === 'object' && !('ownerProfileId' in item)) migrated = true;
      return parseProject(item, defaultOwnerProfileId);
    });
    if (migrated) this.write(projects);
  }

  list(ownerProfileId: string): ProjectRecord[] {
    return this.readAll().filter((project) => project.ownerProfileId === ownerProfileId);
  }

  create(
    projectName: string,
    ownerProfileId: string,
    boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID,
  ): ProjectRecord {
    const name = projectName.trim();
    if (!name) throw new Error('nombre_requerido');
    if (!ownerProfileId.trim()) throw new Error('perfil_requerido');
    const now = new Date().toISOString();
    const project: ProjectRecord = {
      format: 'aulabot-project',
      formatVersion: 1,
      projectId: crypto.randomUUID(),
      ownerProfileId,
      projectName: name,
      createdAt: now,
      updatedAt: now,
      config: createEmptyConfig(name),
      boardProfileId,
    };
    this.write([...this.readAll(), project]);
    return project;
  }

  createFromConfig(
    config: Config,
    ownerProfileId: string,
    boardProfileId: BoardProfileId = DEFAULT_BOARD_PROFILE_ID,
  ): ProjectRecord {
    if (!ownerProfileId.trim()) throw new Error('perfil_requerido');
    const projects = this.readAll();
    const baseName = config.device.name.trim() || 'Proyecto del ESP32';
    const now = new Date().toISOString();
    const project = parseProject({
      format: 'aulabot-project',
      formatVersion: 1,
      projectId: crypto.randomUUID(),
      ownerProfileId,
      projectName: uniqueProjectName(baseName, projects, ownerProfileId),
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
    const projects = this.readAll();
    const index = projects.findIndex((item) =>
      item.projectId === saved.projectId && item.ownerProfileId === saved.ownerProfileId
    );
    if (index < 0) throw new Error('proyecto_no_encontrado');
    projects[index] = saved;
    this.write(projects);
    return saved;
  }

  rename(projectId: string, projectName: string, ownerProfileId: string): ProjectRecord {
    const name = projectName.trim();
    if (!name) throw new Error('nombre_requerido');
    const project = this.get(projectId, ownerProfileId);
    if (!project) throw new Error('proyecto_no_encontrado');
    return this.save({ ...project, projectName: name });
  }

  get(projectId: string, ownerProfileId: string): ProjectRecord | undefined {
    return this.list(ownerProfileId).find((project) => project.projectId === projectId);
  }

  remove(projectId: string, ownerProfileId: string): void {
    const projects = this.readAll();
    this.write(projects.filter((project) =>
      project.projectId !== projectId || project.ownerProfileId !== ownerProfileId
    ));
  }

  importProject(raw: string, ownerProfileId: string): ProjectRecord {
    if (!ownerProfileId.trim()) throw new Error('perfil_requerido');
    const incoming = parseProject(JSON.parse(raw) as unknown, ownerProfileId);
    const projects = this.readAll();
    const baseName = incoming.projectName;
    const now = new Date().toISOString();
    const imported: ProjectRecord = {
      ...incoming,
      projectId: crypto.randomUUID(),
      ownerProfileId,
      projectName: uniqueProjectName(baseName, projects, ownerProfileId),
      createdAt: now,
      updatedAt: now,
    };
    this.write([...projects, imported]);
    return imported;
  }

  private write(projects: ProjectRecord[]): void {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(projects));
  }

  private readAll(): ProjectRecord[] {
    const raw = this.storage.getItem(STORAGE_KEY);
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) throw new Error('biblioteca_invalida');
    return value.map((item) => parseProject(item));
  }
}
