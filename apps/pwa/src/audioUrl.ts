export function ambientAudioPath(baseUrl: string): string {
  const normalizedBaseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${normalizedBaseUrl}audio/bosque_tranquilo.mp3`;
}
