import { describe, expect, it } from 'vitest';
import { ambientAudioPath } from './audioUrl';

describe('ambientAudioPath', () => {
  it('keeps the audio under the application base path', () => {
    expect(ambientAudioPath('/')).toBe('/audio/bosque_tranquilo.mp3');
    expect(ambientAudioPath('/AulaBot/')).toBe('/AulaBot/audio/bosque_tranquilo.mp3');
    expect(ambientAudioPath('/AulaBot')).toBe('/AulaBot/audio/bosque_tranquilo.mp3');
  });
});
