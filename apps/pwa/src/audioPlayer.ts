import { ambientAudioPath } from './audioUrl';

const toggle = document.querySelector<HTMLButtonElement>('[data-testid="audio-toggle"]');
const status = document.querySelector<HTMLElement>('[data-testid="audio-status"]');

if (!toggle || !status) {
  throw new Error('No se encontró el control global de música.');
}

const audio = new Audio(ambientAudioPath(import.meta.env.BASE_URL));
audio.loop = true;
audio.volume = 0.3;
audio.preload = 'none';

const updateToggle = (isPlaying: boolean) => {
  toggle.setAttribute('aria-pressed', String(isPlaying));
  toggle.setAttribute('aria-label', isPlaying ? 'Pausar música ambiental' : 'Reproducir música ambiental');
  toggle.textContent = isPlaying ? '⏸ Música' : '▶ Música';
};

audio.addEventListener('play', () => updateToggle(true));
audio.addEventListener('pause', () => updateToggle(false));

toggle.addEventListener('click', () => {
  status.hidden = true;
  status.textContent = '';

  if (audio.paused) {
    void audio.play().catch((error: unknown) => {
      console.error('No se pudo reproducir la música ambiental.', error);
      status.textContent = 'No se pudo reproducir la música. Vuelve a intentarlo.';
      status.hidden = false;
    });
    return;
  }

  audio.pause();
});
