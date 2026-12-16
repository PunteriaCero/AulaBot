export const DEFAULT_PROFILE_NAME = 'Anónimo';
export const MAX_PROFILE_NAME_LENGTH = 40;
export const MAX_PROFILE_IMAGE_DATA_URL_LENGTH = 120_000;

export const PROFILE_AVATAR_IDS = [
  'robot-01',
  'robot-02',
  'robot-03',
  'robot-04',
  'robot-05',
  'robot-06',
  'robot-07',
  'robot-08',
  'robot-09',
  'robot-10',
] as const;

export type ProfileAvatarId = typeof PROFILE_AVATAR_IDS[number];

export type ProfileImage =
  | { kind: 'avatar'; avatarId: ProfileAvatarId }
  | { kind: 'custom'; dataUrl: string };

export interface LocalProfile {
  format: 'aulabot-profile';
  formatVersion: 1;
  profileId: string;
  displayName: string;
  image: ProfileImage;
  createdAt: string;
  updatedAt: string;
}

type ProfileStorage = Pick<Storage, 'getItem' | 'setItem'>;

const PROFILES_KEY = 'aulabot.profiles.v1';
const ACTIVE_PROFILE_KEY = 'aulabot.active-profile.v1';

function isAvatarId(value: unknown): value is ProfileAvatarId {
  return typeof value === 'string' && PROFILE_AVATAR_IDS.includes(value as ProfileAvatarId);
}

function parseProfileImage(value: unknown): ProfileImage {
  if (!value || typeof value !== 'object') throw new Error('perfil_invalido');
  const image = value as { kind?: unknown; avatarId?: unknown; dataUrl?: unknown };
  if (image.kind === 'avatar' && isAvatarId(image.avatarId)) {
    return { kind: 'avatar', avatarId: image.avatarId };
  }
  if (
    image.kind === 'custom' &&
    typeof image.dataUrl === 'string' &&
    image.dataUrl.length <= MAX_PROFILE_IMAGE_DATA_URL_LENGTH &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image.dataUrl)
  ) {
    return { kind: 'custom', dataUrl: image.dataUrl };
  }
  throw new Error('perfil_invalido');
}

function parseProfile(value: unknown): LocalProfile {
  if (!value || typeof value !== 'object') throw new Error('perfil_invalido');
  const profile = value as Partial<LocalProfile>;
  const displayName = typeof profile.displayName === 'string' ? profile.displayName.trim() : '';
  if (
    profile.format !== 'aulabot-profile' ||
    profile.formatVersion !== 1 ||
    typeof profile.profileId !== 'string' ||
    !profile.profileId ||
    !displayName ||
    [...displayName].length > MAX_PROFILE_NAME_LENGTH ||
    typeof profile.createdAt !== 'string' ||
    typeof profile.updatedAt !== 'string'
  ) {
    throw new Error('perfil_invalido');
  }
  return {
    format: 'aulabot-profile',
    formatVersion: 1,
    profileId: profile.profileId,
    displayName,
    image: parseProfileImage(profile.image),
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

function normalizedName(name: string): string {
  return name.trim().toLowerCase();
}

export class ProfileStore {
  constructor(private readonly storage: ProfileStorage = window.localStorage) {}

  list(): LocalProfile[] {
    const raw = this.storage.getItem(PROFILES_KEY);
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) throw new Error('perfiles_invalidos');
    return value.map(parseProfile);
  }

  ensureAnonymousProfile(): LocalProfile {
    const profiles = this.list();
    if (profiles.length > 0) return profiles[0];
    const now = new Date().toISOString();
    const profile = parseProfile({
      format: 'aulabot-profile',
      formatVersion: 1,
      profileId: crypto.randomUUID(),
      displayName: DEFAULT_PROFILE_NAME,
      image: { kind: 'avatar', avatarId: PROFILE_AVATAR_IDS[0] },
      createdAt: now,
      updatedAt: now,
    });
    this.write([profile]);
    this.setActiveProfile(profile.profileId);
    return profile;
  }

  getActiveProfileId(): string | undefined {
    const savedId = this.storage.getItem(ACTIVE_PROFILE_KEY);
    const profiles = this.list();
    if (savedId && profiles.some((profile) => profile.profileId === savedId)) return savedId;
    const firstProfile = profiles[0];
    if (!firstProfile) return undefined;
    this.setActiveProfile(firstProfile.profileId);
    return firstProfile.profileId;
  }

  setActiveProfile(profileId: string): void {
    if (!this.list().some((profile) => profile.profileId === profileId)) {
      throw new Error('perfil_no_encontrado');
    }
    this.storage.setItem(ACTIVE_PROFILE_KEY, profileId);
  }

  get(profileId: string): LocalProfile | undefined {
    return this.list().find((profile) => profile.profileId === profileId);
  }

  create(
    displayName: string,
    image: ProfileImage = { kind: 'avatar', avatarId: PROFILE_AVATAR_IDS[0] },
  ): LocalProfile {
    const name = this.validateName(displayName);
    const profiles = this.list();
    this.assertNameAvailable(name, profiles);
    const now = new Date().toISOString();
    const profile: LocalProfile = {
      format: 'aulabot-profile',
      formatVersion: 1,
      profileId: crypto.randomUUID(),
      displayName: name,
      image,
      createdAt: now,
      updatedAt: now,
    };
    this.write([...profiles, profile]);
    return profile;
  }

  update(profileId: string, displayName: string, image: ProfileImage): LocalProfile {
    const name = this.validateName(displayName);
    const profiles = this.list();
    const index = profiles.findIndex((profile) => profile.profileId === profileId);
    if (index < 0) throw new Error('perfil_no_encontrado');
    this.assertNameAvailable(name, profiles, profileId);
    const current = profiles[index];
    const updated = parseProfile({
      ...current,
      displayName: name,
      image,
      updatedAt: new Date().toISOString(),
    });
    profiles[index] = updated;
    this.write(profiles);
    return updated;
  }

  private validateName(displayName: string): string {
    const name = displayName.trim();
    if (!name) throw new Error('nombre_requerido');
    if ([...name].length > MAX_PROFILE_NAME_LENGTH) throw new Error('nombre_demasiado_largo');
    return name;
  }

  private assertNameAvailable(name: string, profiles: LocalProfile[], exceptProfileId?: string): void {
    const normalized = normalizedName(name);
    if (profiles.some((profile) =>
      profile.profileId !== exceptProfileId && normalizedName(profile.displayName) === normalized
    )) {
      throw new Error('nombre_de_perfil_en_uso');
    }
  }

  private write(profiles: LocalProfile[]): void {
    this.storage.setItem(PROFILES_KEY, JSON.stringify(profiles));
  }
}
