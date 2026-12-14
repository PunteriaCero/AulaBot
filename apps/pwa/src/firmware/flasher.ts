import { ESPLoader, Transport } from 'esptool-js';

interface FirmwareImage {
  file: string;
  address: number;
  size: number;
  sha256: string;
}

interface FirmwareManifest {
  format: 'aulabot-firmware';
  formatVersion: 1;
  firmwareVersion: string;
  chip: 'ESP32';
  board: string;
  eraseAll: false;
  flashSize: 'keep';
  flashMode: 'keep';
  flashFreq: 'keep';
  images: FirmwareImage[];
}

export function bytesToBinaryString(bytes: Uint8Array): string {
  let result = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    result += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return result;
}

async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function loadFirmwareBundle(): Promise<{ manifest: FirmwareManifest; files: string[] }> {
  const manifestResponse = await fetch('/firmware/manifest.json');
  if (!manifestResponse.ok) throw new Error('No se encontró el firmware AulaBot empaquetado.');
  const manifest = await manifestResponse.json() as FirmwareManifest;
  if (
    manifest.format !== 'aulabot-firmware' ||
    manifest.formatVersion !== 1 ||
    manifest.chip !== 'ESP32' ||
    manifest.eraseAll !== false ||
    !Array.isArray(manifest.images) ||
    manifest.images.length !== 4
  ) {
    throw new Error('El manifiesto de firmware no es válido.');
  }

  const files: string[] = [];
  for (const image of manifest.images) {
    const response = await fetch(`/firmware/${encodeURIComponent(image.file)}`);
    if (!response.ok) throw new Error(`No se pudo cargar ${image.file}.`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== image.size || await sha256Bytes(bytes) !== image.sha256) {
      throw new Error(`La integridad de ${image.file} no coincide con el manifiesto.`);
    }
    files.push(bytesToBinaryString(bytes));
  }
  return { manifest, files };
}

export async function flashFirmware(
  onProgress: (progress: number) => void,
  onLog: (message: string) => void,
): Promise<{ firmwareVersion: string; port: SerialPort }> {
  if (!('serial' in navigator)) throw new Error('Este navegador no permite flashear por USB. Usá Chrome o Edge de escritorio.');
  const { manifest, files } = await loadFirmwareBundle();
  const port = await navigator.serial.requestPort();
  const serialTransport = new Transport(port, false);
  const sizes = manifest.images.map((image) => image.size);
  const totalSize = sizes.reduce((sum, size) => sum + size, 0);
  const terminal = {
    clean: () => {},
    writeLine: (message: string) => onLog(message),
    write: (message: string) => onLog(message),
  };
  const loader = new ESPLoader({
    transport: serialTransport,
    baudrate: 115200,
    romBaudrate: 115200,
    terminal,
    enableTracing: false,
    debugLogging: false,
  });

  try {
    onLog('Conectando con el ESP32. Si no entra en modo de arranque, mantené BOOT y reintentá.');
    const detectedChip = await loader.main();
    if (loader.chip.CHIP_NAME !== 'ESP32') {
      throw new Error(`La placa detectada (${detectedChip}) no es compatible con este firmware ESP32.`);
    }
    const fileArray = manifest.images.map((image, index) => ({
      address: image.address,
      data: files[index],
    }));
    await loader.writeFlash({
      fileArray,
      flashSize: manifest.flashSize,
      flashMode: manifest.flashMode,
      flashFreq: manifest.flashFreq,
      eraseAll: manifest.eraseAll,
      compress: true,
      reportProgress: (fileIndex, written, fileTotal) => {
        const completedBefore = sizes.slice(0, fileIndex).reduce((sum, size) => sum + size, 0);
        const imageProgress = fileTotal > 0 ? Math.min(1, written / fileTotal) : 0;
        onProgress(Math.min(100, Math.round(((completedBefore + sizes[fileIndex] * imageProgress) / totalSize) * 100)));
      },
    });
    onProgress(100);
    onLog(`Firmware AulaBot ${manifest.firmwareVersion} instalado. Reiniciando la placa.`);
    await loader.after('hard_reset');
    return { firmwareVersion: manifest.firmwareVersion, port };
  } finally {
    if (port.readable || port.writable) await serialTransport.disconnect();
  }
}
