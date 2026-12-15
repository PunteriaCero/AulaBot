export interface RtttlNote {
  frequencyHz: number;
  durationMs: number;
}

export const MAX_RTTTL_CHARS = 512;
export const MAX_RTTTL_NOTES = 64;
export const MAX_RTTTL_DURATION_MS = 10_000;

const durationDenominators = new Set([1, 2, 4, 8, 16, 32]);
const noteSemitones: Record<string, number> = {
  c: 0,
  d: 2,
  e: 4,
  f: 5,
  g: 7,
  a: 9,
  b: 11,
};

function invalidRtttl(): never {
  throw new Error('Formato RTTTL inválido.');
}

export function parseRtttlMelody(source: string): RtttlNote[] {
  if (source.length > MAX_RTTTL_CHARS) invalidRtttl();
  const sections = source.trim().split(':');
  if (sections.length !== 3 || !sections[0].trim()) invalidRtttl();

  let defaultDuration = 4;
  let defaultOctave = 5;
  let beatsPerMinute = 100;
  const seenHeaders = new Set<string>();

  const headerSettings = sections[1].trim();
  if (headerSettings) {
    for (const header of headerSettings.split(',')) {
      const match = header.trim().match(/^(d|o|b)\s*=\s*(\d+)$/i);
      if (!match) invalidRtttl();
      const key = match[1].toLowerCase();
      const value = Number(match[2]);
      if (seenHeaders.has(key)) invalidRtttl();
      seenHeaders.add(key);

      if (key === 'd') {
        if (!durationDenominators.has(value)) invalidRtttl();
        defaultDuration = value;
      } else if (key === 'o') {
        if (!Number.isInteger(value) || value < 3 || value > 7) invalidRtttl();
        defaultOctave = value;
      } else {
        if (!Number.isInteger(value) || value < 1 || value > 1000) invalidRtttl();
        beatsPerMinute = value;
      }
    }
  }

  const tokens = sections[2].split(',').map((token) => token.trim());
  if (!tokens.length || tokens.length > MAX_RTTTL_NOTES || tokens.some((token) => !token)) {
    invalidRtttl();
  }

  const notes = tokens.map((token): RtttlNote => {
    const match = token.match(/^(\d+)?([a-gp])(#)?(\.)?(\d+)?$/i);
    if (!match) invalidRtttl();

    const duration = match[1] ? Number(match[1]) : defaultDuration;
    if (!durationDenominators.has(duration)) invalidRtttl();
    const note = match[2].toLowerCase();
    const sharp = Boolean(match[3]);
    const dotted = Boolean(match[4]);
    const octave = match[5] ? Number(match[5]) : defaultOctave;
    if (note === 'p') {
      if (sharp || match[5]) invalidRtttl();
    } else if (!Number.isInteger(octave) || octave < 3 || octave > 7) {
      invalidRtttl();
    }

    const durationMs = Math.round(
      (240_000 / beatsPerMinute / duration) * (dotted ? 1.5 : 1),
    );
    if (durationMs < 20) invalidRtttl();
    const frequencyHz = note === 'p'
      ? 0
      : Math.round(
        440 * 2 ** (
          (12 * (octave + 1) + noteSemitones[note] + (sharp ? 1 : 0) - 69) / 12
        ),
      );
    return { frequencyHz, durationMs };
  });

  if (notes.reduce((total, note) => total + note.durationMs, 0) > MAX_RTTTL_DURATION_MS) {
    invalidRtttl();
  }
  return notes;
}
