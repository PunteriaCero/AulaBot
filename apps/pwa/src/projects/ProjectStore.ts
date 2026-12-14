import { configSchema, type Config } from '@aulabot/schema';

const STORAGE_KEY = 'aulabot.projects.v1';

export interface ProjectRecord {
  format: 'aulabot-project';
  formatVersion: 1;
  projectId: string;
  projectName: string;
  createdAt: string;
  updatedAt: string;
  config: Config;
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
  if (
    project.format !== 'aulabot-project' ||
    project.formatVersion !== 1 ||
    typeof project.projectId !== 'string' ||
    typeof project.projectName !== 'string' ||
    typeof project.createdAt !== 'string' ||
    typeof project.updatedAt !== 'string' ||
    !parsedConfig.success
  ) {
    throw new Error('proyecto_invalido');
  }
  return { ...project, config: parsedConfig.data } as ProjectRecord;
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

  create(projectName: string): ProjectRecord {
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
    };
    this.write([...this.list(), project]);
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
    let projectName = baseName;
    let suffix = 2;
    while (projects.some((project) => project.projectName === projectName)) {
      projectName = `${baseName} (${suffix++})`;
    }
    const now = new Date().toISOString();
    const imported: ProjectRecord = {
      ...incoming,
      projectId: crypto.randomUUID(),
      projectName,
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
