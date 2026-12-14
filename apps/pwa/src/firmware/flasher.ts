import { ESPLoader, Transport } from 'esptool-js';
import {
  CHIP_FAMILIES,
  getBoardProfile,
  isChipFamily,
  type BoardProfileId,
  type ChipFamily,
} from '@aulabot/schema';

interface FirmwareImage {
  file: string;
  address: number;
  size: number;
  sha256: string;
}

interface BoardFirmware {
  board: string;
  images: FirmwareImage[];
}

interface FirmwareManifest {
  format: 'aulabot-firmware';
  formatVersion: 2;
  firmwareVersion: string;
  eraseAll: false;
  flashSize: 'keep';
  flashMode: 'keep';
  flashFreq: 'keep';
  boards: Record<ChipFamily, BoardFirmware>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFirmwareImage(value: unknown): value is FirmwareImage {
  if (!isRecord(value)) return false;
  return typeof value.file === 'string' &&
    /^[A-Za-z0-9._-]+$/.test(value.file) &&
    Number.isInteger(value.address) && Number(value.address) >= 0 &&
    Number.isInteger(value.size) && Number(value.size) > 0 &&
    typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256);
}

function parseFirmwareManifest(value: unknown): FirmwareManifest {
  if (
    !isRecord(value) ||
    value.format !== 'aulabot-firmware' ||
    value.formatVersion !== 2 ||
    typeof value.firmwareVersion !== 'string' ||
    value.eraseAll !== false ||
    value.flashSize !== 'keep' ||
    value.flashMode !== 'keep' ||
    value.flashFreq !== 'keep' ||
    !isRecord(value.boards)
  ) {
    throw new Error('El manifiesto de firmware no es válido.');
  }

  const boards = {} as Record<ChipFamily, BoardFirmware>;
  for (const family of CHIP_FAMILIES) {
    const board = value.boards[family];
    if (
      !isRecord(board) ||
      typeof board.board !== 'string' ||
      !Array.isArray(board.images) ||
      board.images.length !== 4 ||
      !board.images.every(isFirmwareImage)
    ) {
      throw new Error(`El manifiesto de firmware no contiene imágenes válidas para ${family}.`);
    }
    boards[family] = { board: board.board, images: board.images };
  }

  return {
    format: 'aulabot-firmware',
    formatVersion: 2,
    firmwareVersion: value.firmwareVersion,
    eraseAll: false,
    flashSize: 'keep',
    flashMode: 'keep',
    flashFreq: 'keep',
    boards,
  };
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

async function loadFirmwareManifest(): Promise<FirmwareManifest> {
  const manifestResponse = await fetch(`${import.meta.env.BASE_URL}firmware/manifest.json`);
  if (!manifestResponse.ok) throw new Error('No se encontró el firmware AulaBot empaquetado.');
  return parseFirmwareManifest(await manifestResponse.json() as unknown);
}

async function loadFirmwareImages(images: FirmwareImage[]): Promise<string[]> {
  const files: string[] = [];
  for (const image of images) {
    const response = await fetch(`${import.meta.env.BASE_URL}firmware/${encodeURIComponent(image.file)}`);
    if (!response.ok) throw new Error(`No se pudo cargar ${image.file}.`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== image.size || await sha256Bytes(bytes) !== image.sha256) {
      throw new Error(`La integridad de ${image.file} no coincide con el manifiesto.`);
    }
    files.push(bytesToBinaryString(bytes));
  }
  return files;
}

export async function flashFirmware(
  port: SerialPort,
  boardProfileId: BoardProfileId,
  onProgress: (progress: number) => void,
  onLog: (message: string) => void,
): Promise<{ firmwareVersion: string; port: SerialPort }> {
  if (!('serial' in navigator)) throw new Error('Este navegador no permite flashear por USB. Usá Chrome o Edge de escritorio.');
  const manifest = await loadFirmwareManifest();
  const serialTransport = new Transport(port, false);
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
    const chipFamily = loader.chip.CHIP_NAME;
    if (!isChipFamily(chipFamily)) {
      throw new Error(`La placa detectada (${detectedChip}) no es compatible con el firmware AulaBot.`);
    }
    const selectedProfile = getBoardProfile(boardProfileId);
    if (selectedProfile.family !== chipFamily) {
      throw new Error(`El modelo ${selectedProfile.name} no coincide con la familia detectada (${chipFamily}). No se escribió el firmware.`);
    }
    const board = manifest.boards[chipFamily];
    const files = await loadFirmwareImages(board.images);
    const sizes = board.images.map((image) => image.size);
    const totalSize = sizes.reduce((sum, size) => sum + size, 0);
    const fileArray = board.images.map((image, index) => ({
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
    onLog(`Firmware AulaBot ${manifest.firmwareVersion} para ${chipFamily} instalado. Reiniciando la placa.`);
    await loader.after('hard_reset');
    return { firmwareVersion: manifest.firmwareVersion, port };
  } finally {
    if (port.readable || port.writable) await serialTransport.disconnect();
  }
}
