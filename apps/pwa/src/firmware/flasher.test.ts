import { afterEach, describe, expect, it, vi } from 'vitest';
import { bytesToBinaryString, flashFirmware } from './flasher';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('bytesToBinaryString', () => {
  it('preserves arbitrary byte values without UTF-8 conversion', () => {
    expect(bytesToBinaryString(new Uint8Array([0, 127, 128, 255]))).toBe('\x00\x7f\x80\xff');
  });

  it('loads the firmware manifest under the configured deployment base path', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 404 }));
    vi.stubGlobal('navigator', { serial: {} });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      flashFirmware({} as SerialPort, 'esp32-devkitc-v4', () => {}, () => {}),
    ).rejects.toThrow('No se encontró el firmware AulaBot empaquetado.');
    expect(fetchMock).toHaveBeenCalledWith(`${import.meta.env.BASE_URL}firmware/manifest.json`);
  });
});
