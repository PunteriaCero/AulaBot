import { describe, expect, it } from 'vitest';
import {
  MAX_RTTTL_CHARS,
  MAX_RTTTL_DURATION_MS,
  MAX_RTTTL_NOTES,
  parseRtttlMelody,
} from './rtttl';

describe('parseRtttlMelody', () => {
  it('converts RTTTL notes, sharps, dotted notes and rests to bounded playback notes', () => {
    const notes = parseRtttlMelody('mario:d=4,o=5,b=100:16e6,16e6,32p,8e6');

    expect(notes).toEqual([
      { frequencyHz: 1319, durationMs: 150 },
      { frequencyHz: 1319, durationMs: 150 },
      { frequencyHz: 0, durationMs: 75 },
      { frequencyHz: 1319, durationMs: 300 },
    ]);
    expect(notes.reduce((total, note) => total + note.durationMs, 0)).toBeLessThanOrEqual(
      MAX_RTTTL_DURATION_MS,
    );
  });

  it('applies the default note settings and dotted duration', () => {
    expect(parseRtttlMelody('tune:d=4,o=5,b=100:c.')[0]).toEqual({
      frequencyHz: 523,
      durationMs: 900,
    });
  });

  it.each([
    '',
    'missing-separators',
    'tune:d=3,o=5,b=100:c',
    'tune:d=4,o=8,b=100:c',
    'tune:d=4,o=5,b=0:c',
    'tune:d=4,o=5,b=100:c#p',
    'tune:d=4,o=5,b=100:3c',
    'tune:d=4,o=5,b=1:c',
    `tune:d=4,o=5,b=100:${Array(MAX_RTTTL_NOTES + 1).fill('c').join(',')}`,
    `tune:d=4,o=5,b=100:c${' '.repeat(MAX_RTTTL_CHARS)}`,
  ])('rejects invalid or unsafe melody %j', (source) => {
    expect(() => parseRtttlMelody(source)).toThrow('Formato RTTTL inválido.');
  });
});
