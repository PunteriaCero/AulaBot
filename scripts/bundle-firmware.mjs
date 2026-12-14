import { createHash } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = path.join(root, 'firmware', 'esp32-base', '.pio', 'build', 'esp32dev');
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

await mkdir(outputDir, { recursive: true });
const images = [
  await addImage('bootloader.bin', path.join(buildDir, 'bootloader.bin'), 0x1000),
  await addImage('partitions.bin', path.join(buildDir, 'partitions.bin'), 0x8000),
  await addImage('boot_app0.bin', await findBootAppImage(), 0xe000),
  await addImage('firmware.bin', path.join(buildDir, 'firmware.bin'), 0x10000),
];

const manifest = {
  format: 'aulabot-firmware',
  formatVersion: 1,
  firmwareVersion: '0.0.1',
  chip: 'ESP32',
  board: 'esp32dev',
  eraseAll: false,
  flashSize: 'keep',
  flashMode: 'keep',
  flashFreq: 'keep',
  images,
};
await writeFile(path.join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Firmware AulaBot empaquetado para uso offline (${images.map((image) => image.file).join(', ')}).`);
