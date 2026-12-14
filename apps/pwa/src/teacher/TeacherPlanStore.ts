export interface TeacherPlanSequence {
  title: string;
  duration: string;
  learningGoals: string;
  contents: string;
  activities: string;
  resources: string;
  evaluation: string;
}

export interface TeacherPlanDraft {
  format: 'aulabot-teacher-plan';
  formatVersion: 1;
  jurisdiction: string;
  institution: string;
  teacherName: string;
  schoolYear: string;
  level: string;
  course: string;
  subject: string;
  curriculumReference: string;
  context: string;
  rationale: string;
  learningGoals: string;
  contents: string;
  teachingStrategies: string;
  inclusion: string;
  evaluation: string;
  bibliography: string;
  sequences: TeacherPlanSequence[];
}

const STORAGE_KEY = 'aulabot.teacher-plan.v1';
type TeacherPlanStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const planTextFields = [
  'jurisdiction',
  'institution',
  'teacherName',
  'schoolYear',
  'level',
  'course',
  'subject',
  'curriculumReference',
  'context',
  'rationale',
  'learningGoals',
  'contents',
  'teachingStrategies',
  'inclusion',
  'evaluation',
  'bibliography',
] as const satisfies readonly (keyof Omit<TeacherPlanDraft, 'format' | 'formatVersion' | 'sequences'>)[];

const sequenceTextFields = [
  'title',
  'duration',
  'learningGoals',
  'contents',
  'activities',
  'resources',
  'evaluation',
] as const satisfies readonly (keyof TeacherPlanSequence)[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isTeacherPlanSequence(value: unknown): value is TeacherPlanSequence {
  return isRecord(value) && sequenceTextFields.every((field) => typeof value[field] === 'string');
}

function isTeacherPlanDraft(value: unknown): value is TeacherPlanDraft {
  return isRecord(value) &&
    value.format === 'aulabot-teacher-plan' &&
    value.formatVersion === 1 &&
    planTextFields.every((field) => typeof value[field] === 'string') &&
    Array.isArray(value.sequences) &&
    value.sequences.length > 0 &&
    value.sequences.every(isTeacherPlanSequence);
}

export function createEmptyTeacherPlan(): TeacherPlanDraft {
  return {
    format: 'aulabot-teacher-plan',
    formatVersion: 1,
    jurisdiction: '',
    institution: '',
    teacherName: '',
    schoolYear: '',
    level: '',
    course: '',
    subject: '',
    curriculumReference: '',
    context: '',
    rationale: '',
    learningGoals: '',
    contents: '',
    teachingStrategies: '',
    inclusion: '',
    evaluation: '',
    bibliography: '',
    sequences: [createEmptyTeacherPlanSequence()],
  };
}

export function createEmptyTeacherPlanSequence(): TeacherPlanSequence {
  return {
    title: '',
    duration: '',
    learningGoals: '',
    contents: '',
    activities: '',
    resources: '',
    evaluation: '',
  };
}

export class TeacherPlanStore {
  constructor(private readonly storage: TeacherPlanStorage = window.localStorage) {}

  load(): TeacherPlanDraft {
    const raw = this.storage.getItem(STORAGE_KEY);
    if (raw === null) return createEmptyTeacherPlan();

    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      throw new Error('El borrador guardado no es válido. Borrálo para empezar uno nuevo.');
    }
    if (!isTeacherPlanDraft(value)) {
      throw new Error('El borrador guardado no es válido. Borrálo para empezar uno nuevo.');
    }
    return value;
  }

  save(draft: TeacherPlanDraft): void {
    if (!isTeacherPlanDraft(draft)) throw new Error('El plan docente tiene datos inválidos.');
    this.storage.setItem(STORAGE_KEY, JSON.stringify(draft));
  }

  clear(): void {
    this.storage.removeItem(STORAGE_KEY);
  }
}
