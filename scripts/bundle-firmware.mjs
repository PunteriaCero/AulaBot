import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFirmwareSizes, firmwareTargets } from './firmware-size-check.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildRoot = path.join(root, 'firmware', 'esp32-base', '.pio', 'build');
const outputDir = path.join(root, 'apps', 'pwa', 'public', 'firmware');
const platformioHome = process.env.PLATFORMIO_CORE_DIR || path.join(os.homedir(), '.platformio');

async function findBootAppImage() {
  const packageRoot = path.join(platformioHome, 'packages');
  const packages = await readdir(packageRoot, { withFileTypes: true });
  const framework = packages.find(
    (entry) => entry.isDirectory() && entry.name.startsWith('framework-arduinoespressif32'),
  );
  if (!framework) throw new Error('No se encontró el paquete de framework Arduino ESP32 de PlatformIO.');
  return path.join(packageRoot, framework.name, 'tools', 'partitions', 'boot_app0.bin');
}

async function addImage(file, source, address) {
  const destination = path.join(outputDir, file);
  await copyFile(source, destination);
  const bytes = await readFile(destination);
  return {
    file,
    address,
    size: (await stat(destination)).size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

await checkFirmwareSizes(root);
await mkdir(outputDir, { recursive: true });
const bootAppImage = await findBootAppImage();
const boards = {};
for (const target of firmwareTargets) {
  const buildDir = path.join(buildRoot, target.environment);
  const prefix = target.family.toLowerCase();
  boards[target.family] = {
    board: target.board,
    images: [
      await addImage(`${prefix}-bootloader.bin`, path.join(buildDir, 'bootloader.bin'), 0x1000),
      await addImage(`${prefix}-partitions.bin`, path.join(buildDir, 'partitions.bin'), 0x8000),
      await addImage(`${prefix}-boot_app0.bin`, bootAppImage, 0xe000),
      await addImage(`${prefix}-firmware.bin`, path.join(buildDir, 'firmware.bin'), 0x10000),
    ],
  };
}

const manifest = {
  format: 'aulabot-firmware',
  formatVersion: 2,
  firmwareVersion: '0.0.6',
  eraseAll: false,
  flashSize: 'keep',
  flashMode: 'keep',
  flashFreq: 'keep',
  boards,
};
await writeFile(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Firmware AulaBot empaquetado para uso offline (${firmwareTargets.length} familias).`);
