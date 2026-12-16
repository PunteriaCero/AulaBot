import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const firmwareTargets = [
  { environment: 'esp32dev', family: 'ESP32', board: 'esp32dev', firmwareAddress: 0x10000 },
  { environment: 'esp32s2', family: 'ESP32-S2', board: 'esp32-s2-saola-1', firmwareAddress: 0x10000 },
  { environment: 'esp32s3', family: 'ESP32-S3', board: 'esp32-s3-devkitc-1', firmwareAddress: 0x10000 },
  { environment: 'esp32c3', family: 'ESP32-C3', board: 'esp32-c3-devkitm-1', firmwareAddress: 0x10000 },
  { environment: 'esp32c6', family: 'ESP32-C6', board: 'esp32-c6-devkitc-1', firmwareAddress: 0x10000 },
];

export function parsePartitionTable(table) {
  if (!(table instanceof Uint8Array) || table.byteLength < 32 || table.byteLength % 32 !== 0) {
    throw new Error('La tabla de particiones no tiene un formato binario válido.');
  }

  const entries = [];
  for (let offset = 0; offset + 32 <= table.byteLength; offset += 32) {
    const magic = table.readUInt16LE(offset);
    if (magic === 0xffff || magic === 0xebeb) break;
    if (magic !== 0x50aa) {
      throw new Error(`Entrada inválida en la tabla de particiones (offset ${offset}).`);
    }

    const type = table[offset + 2];
    const subtype = table[offset + 3];
    const start = table.readUInt32LE(offset + 4);
    const size = table.readUInt32LE(offset + 8);
    const label = table.toString('utf8', offset + 12, offset + 28).replace(/\0.*$/, '');
    if (size === 0 || start + size > 0x100000000) {
      throw new Error(`Rango inválido para la partición ${label || '(sin nombre)'}.`);
    }
    entries.push({ type, subtype, start, size, label });
  }

  if (entries.length === 0) throw new Error('La tabla de particiones no contiene entradas.');
  return entries;
}

export function validateFirmwareImage({ family, partitionTable, firmwareAddress, firmwareSize }) {
  if (!Number.isSafeInteger(firmwareSize) || firmwareSize <= 0) {
    throw new Error(`El tamaño de firmware de ${family} no es válido.`);
  }

  const entries = parsePartitionTable(partitionTable);
  const appPartitions = entries.filter((entry) => entry.type === 0 && entry.start === firmwareAddress);
  if (appPartitions.length !== 1) {
    throw new Error(`No hay una partición de aplicación única en 0x${firmwareAddress.toString(16)} para ${family}.`);
  }

  const app = appPartitions[0];
  const nextPartition = entries
    .filter((entry) => entry.start > app.start)
    .sort((left, right) => left.start - right.start)[0];
  if (nextPartition && app.start + app.size > nextPartition.start) {
    throw new Error(`La partición ${app.label} de ${family} se superpone con ${nextPartition.label}.`);
  }
  if (firmwareSize > app.size) {
    throw new Error(
      `Firmware ${family} de ${firmwareSize} bytes excede la partición ${app.label} (${app.size} bytes) por ${firmwareSize - app.size} bytes.`,
    );
  }

  return { appPartition: app, remainingBytes: app.size - firmwareSize };
}

export async function checkFirmwareSizes(projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')) {
  const buildRoot = path.join(projectRoot, 'firmware', 'esp32-base', '.pio', 'build');
  for (const target of firmwareTargets) {
    const buildDir = path.join(buildRoot, target.environment);
    const partitionTable = await readFile(path.join(buildDir, 'partitions.bin'));
    const firmwareSize = (await stat(path.join(buildDir, 'firmware.bin'))).size;
    const { appPartition, remainingBytes } = validateFirmwareImage({
      ...target,
      partitionTable,
      firmwareSize,
    });
    console.log(
      `OK ${target.family}: firmware=${firmwareSize} bytes; ${appPartition.label}=${appPartition.size} bytes; libres=${remainingBytes}`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await checkFirmwareSizes();
}
