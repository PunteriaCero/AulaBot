import { MAX_PROFILE_IMAGE_DATA_URL_LENGTH, type ProfileImage } from './ProfileStore';

const PROFILE_IMAGE_SIZE = 256;

function encodeSquareImage(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
): ProfileImage {
  const side = Math.min(sourceWidth, sourceHeight);
  const canvas = document.createElement('canvas');
  canvas.width = PROFILE_IMAGE_SIZE;
  canvas.height = PROFILE_IMAGE_SIZE;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('imagen_no_disponible');
  context.drawImage(
    source,
    (sourceWidth - side) / 2,
    (sourceHeight - side) / 2,
    side,
    side,
    0,
    0,
    PROFILE_IMAGE_SIZE,
    PROFILE_IMAGE_SIZE,
  );
  for (let quality = 0.85; quality >= 0.45; quality -= 0.1) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl.length <= MAX_PROFILE_IMAGE_DATA_URL_LENGTH) {
      return { kind: 'custom', dataUrl };
    }
  }
  throw new Error('imagen_demasiado_grande');
}

export async function normalizeProfileImage(file: File): Promise<ProfileImage> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('formato_imagen_invalido');
  }
  const bitmap = await createImageBitmap(file);
  try {
    return encodeSquareImage(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

export function captureProfileImage(video: HTMLVideoElement): ProfileImage {
  if (!video.videoWidth || !video.videoHeight) throw new Error('camara_no_lista');
  return encodeSquareImage(video, video.videoWidth, video.videoHeight);
}
