import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildRoot = path.join(root, 'firmware', 'esp32-base', '.pio', 'build');
const outputDir = path.join(root, 'apps', 'pwa', 'public', 'firmware');
const platformioHome = process.env.PLATFORMIO_CORE_DIR || path.join(os.homedir(), '.platformio');
const targets = [
  { environment: 'esp32dev', family: 'ESP32', board: 'esp32dev' },
  { environment: 'esp32s2', family: 'ESP32-S2', board: 'esp32-s2-saola-1' },
  { environment: 'esp32s3', family: 'ESP32-S3', board: 'esp32-s3-devkitc-1' },
  { environment: 'esp32c3', family: 'ESP32-C3', board: 'esp32-c3-devkitm-1' },
  { environment: 'esp32c6', family: 'ESP32-C6', board: 'esp32-c6-devkitc-1' },
];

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

await mkdir(outputDir, { recursive: true });
const bootAppImage = await findBootAppImage();
const boards = {};
for (const target of targets) {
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
  firmwareVersion: '0.0.5',
  eraseAll: false,
  flashSize: 'keep',
  flashMode: 'keep',
  flashFreq: 'keep',
  boards,
};
await writeFile(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Firmware AulaBot empaquetado para uso offline (${targets.length} familias).`);
