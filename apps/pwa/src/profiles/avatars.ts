import { PROFILE_AVATAR_IDS, type ProfileAvatarId } from './ProfileStore';

const avatarColors = [
  ['#2b83a6', '#dff6ff'],
  ['#d97847', '#fff0d9'],
  ['#7956a8', '#efe4ff'],
  ['#39896b', '#e0f7e9'],
  ['#c14f6a', '#ffe4eb'],
  ['#b28224', '#fff3ce'],
  ['#4170b4', '#e2edff'],
  ['#547b85', '#e0f1f3'],
  ['#8b6541', '#f7eadb'],
  ['#547c3c', '#e9f4d8'],
] as const;

const avatarNames = [
  'Robot azul',
  'Robot naranja',
  'Robot violeta',
  'Robot verde',
  'Robot coral',
  'Robot dorado',
  'Robot celeste',
  'Robot gris',
  'Robot cobre',
  'Robot lima',
] as const;

export function profileAvatarName(id: ProfileAvatarId): string {
  return avatarNames[PROFILE_AVATAR_IDS.indexOf(id)];
}

export function profileAvatarDataUrl(id: ProfileAvatarId): string {
  const index = PROFILE_AVATAR_IDS.indexOf(id);
  const [color, background] = avatarColors[index];
  const antenna = index % 2 === 0
    ? '<path d="M32 13V8m0 0-3-3m3 3 3-3" stroke="#183c57" stroke-width="2.5" stroke-linecap="round"/>'
    : '<path d="M32 13V7" stroke="#183c57" stroke-width="2.5" stroke-linecap="round"/><circle cx="32" cy="5" r="3" fill="#f4c95d"/>';
  const decoration = index % 3 === 0
    ? '<path d="M21 39h22" stroke="#fff" stroke-width="3" stroke-linecap="round"/>'
    : index % 3 === 1
      ? '<circle cx="20" cy="31" r="2" fill="#fff"/><circle cx="44" cy="31" r="2" fill="#fff"/>'
      : '<path d="M23 41h18" stroke="#183c57" stroke-width="2" stroke-linecap="round"/>';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="18" fill="${background}"/>${antenna}<rect x="12" y="15" width="40" height="36" rx="${index % 2 === 0 ? 11 : 17}" fill="${color}"/><rect x="17" y="23" width="30" height="18" rx="8" fill="#fff" opacity=".92"/><circle cx="26" cy="32" r="3" fill="#183c57"/><circle cx="38" cy="32" r="3" fill="#183c57"/>${decoration}<rect x="19" y="51" width="8" height="5" rx="2.5" fill="#183c57"/><rect x="37" y="51" width="8" height="5" rx="2.5" fill="#183c57"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
