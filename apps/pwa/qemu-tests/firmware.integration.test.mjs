import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendCommand } from '../src/transport/SerialTransport.ts';
import { QemuTcpTransport } from './QemuTcpTransport.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const firmwareBuild = path.join(repoRoot, 'firmware', 'esp32-base', '.pio', 'build', 'esp32dev');
const platformioHome = process.env.PLATFORMIO_CORE_DIR || path.join(os.homedir(), '.platformio');
const platformioPackages = path.join(platformioHome, 'packages');
let qemuProcess;
let transport;
let bootEvent;
let tempDirectory;
let qemuOutput = '';

function findOnPath(programNames) {
  for (const directory of (process.env.PATH || '').split(path.delimiter)) {
    for (const programName of programNames) {
      const candidate = path.join(directory, programName);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function requireFile(filePath, description) {
  if (!existsSync(filePath)) throw new Error(`Missing ${description}: ${filePath}`);
  return filePath;
}

function findBootAppImage() {
  const framework = readdirSync(platformioPackages, { withFileTypes: true })
    .find((entry) => entry.isDirectory() && entry.name.startsWith('framework-arduinoespressif32'));
  if (!framework) throw new Error(`PlatformIO Arduino framework not found in ${platformioPackages}`);
  return requireFile(
    path.join(platformioPackages, framework.name, 'tools', 'partitions', 'boot_app0.bin'),
    'boot_app0.bin',
  );
}

function findEsptool() {
  const toolDirectory = path.join(platformioPackages, 'tool-esptool');
  const names = process.platform === 'win32'
    ? ['esptool.exe', 'esptool.py']
    : ['esptool', 'esptool.py'];
  const executable = names.map((name) => path.join(toolDirectory, name)).find(existsSync);
  if (!executable) throw new Error(`PlatformIO esptool not found in ${toolDirectory}`);

  if (executable.endsWith('.py')) {
    return {
      command: process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      prefix: [executable],
    };
  }
  return { command: executable, prefix: [] };
}

function createFlashImage(outputPath) {
  const bootloader = requireFile(path.join(firmwareBuild, 'bootloader.bin'), 'ESP32 bootloader');
  const partitions = requireFile(path.join(firmwareBuild, 'partitions.bin'), 'ESP32 partition table');
  const application = requireFile(path.join(firmwareBuild, 'firmware.bin'), 'ESP32 application');
  const bootApp = findBootAppImage();
  const esptool = findEsptool();
  const args = [
    ...esptool.prefix,
    '--chip', 'esp32',
    'merge-bin',
    '--flash-mode', 'dio',
    '--flash-freq', '40m',
    '--flash-size', '4MB',
    '--pad-to-size', '4MB',
    '--output', outputPath,
    '0x1000', bootloader,
    '0x8000', partitions,
    '0xe000', bootApp,
    '0x10000', application,
  ];
  const result = spawnSync(esptool.command, args, { cwd: repoRoot, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`esptool merge-bin failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
  }
}

function findQemu() {
  const configured = process.env.QEMU_ESP32_BINARY;
  if (configured) return requireFile(configured, 'QEMU ESP32 executable');
  const names = process.platform === 'win32'
    ? ['qemu-system-xtensa.exe']
    : ['qemu-system-xtensa'];
  const executable = findOnPath(names);
  if (!executable) throw new Error('QEMU missing; set QEMU_ESP32_BINARY or add it to PATH.');
  return executable;
}

function findQemuDataDirectory(qemuBinary) {
  const configured = process.env.QEMU_ESP32_DATA_DIR;
  const dataDirectory = configured || path.resolve(path.dirname(qemuBinary), '..', 'share', 'qemu');
  requireFile(path.join(dataDirectory, 'esp32-v3-rom.bin'), 'ESP32 QEMU ROM image');
  return dataDirectory;
}

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close((error) => error ? reject(error) : resolve(address.port));
    });
  });
}

function collectOutput(stream) {
  stream.on('data', (chunk) => {
    qemuOutput = `${qemuOutput}${chunk.toString('utf8')}`.slice(-8000);
  });
}

async function stopQemu() {
  if (!qemuProcess || qemuProcess.exitCode !== null) return;
  const exited = new Promise((resolve) => qemuProcess.once('exit', resolve));
  qemuProcess.kill();
  const timeout = setTimeout(() => {
    if (qemuProcess.exitCode === null) qemuProcess.kill('SIGKILL');
  }, 2000);
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2500))]);
  clearTimeout(timeout);
}

async function waitForFirmwareBoot(transport, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const line = await transport.readLine(deadline - Date.now());
    try {
      const message = JSON.parse(line);
      if (message?.event === 'boot') return message;
    } catch {
      // Startup output may include non-JSON lines.
    }
  }
  throw new Error('firmware_boot_timeout');
}

describe('PWA transport to ESP32 firmware in QEMU', () => {
  beforeAll(async () => {
    const qemuBinary = findQemu();
    const dataDirectory = findQemuDataDirectory(qemuBinary);
    const port = await findAvailablePort();
    tempDirectory = mkdtempSync(path.join(os.tmpdir(), 'aulabot-qemu-'));
    const flashImage = path.join(tempDirectory, 'esp32dev-flash.bin');
    createFlashImage(flashImage);

    qemuProcess = spawn(qemuBinary, [
      '-L', dataDirectory,
      '-nographic',
      '-monitor', 'none',
      '-machine', 'esp32',
      '-drive', `file=${flashImage},if=mtd,format=raw`,
      '-serial', `tcp:127.0.0.1:${port},server,nowait`,
    ], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    collectOutput(qemuProcess.stdout);
    collectOutput(qemuProcess.stderr);
    qemuProcess.once('error', (error) => {
      qemuOutput = `${qemuOutput}\n${error.message}`;
    });

    transport = new QemuTcpTransport('127.0.0.1', port);
    try {
      await transport.connect(15_000);
      bootEvent = await waitForFirmwareBoot(transport);
    } catch (error) {
      throw new Error(`${error.message}\nQEMU output:\n${qemuOutput}`);
    }
  }, 45_000);

  afterAll(async () => {
    if (transport) await transport.disconnect();
    await stopQemu();
    if (tempDirectory) rmSync(tempDirectory, { recursive: true, force: true });
  });

  it('announces each boot with its identity, reset reason and protocol', () => {
    expect(bootEvent).toMatchObject({
      event: 'boot',
      bootId: expect.stringMatching(/^[0-9a-f]{32}$/),
      resetReason: expect.any(String),
      fw: '0.0.9',
      protocol: 2,
    });
  });

  it('sends a PWA ping through the simulated ESP32 UART', async () => {
    await expect(sendCommand(transport, { cmd: 'ping' }, 5000)).resolves.toEqual({
      ok: true,
      pong: true,
    });
  });

  it('reports the live firmware status and storage mode', async () => {
    const status = await sendCommand(transport, { cmd: 'get_status' }, 5000);

    expect(status).toMatchObject({
      ok: true,
      fw: '0.0.9',
      protocol: 2,
      bootId: bootEvent.bootId,
      schemaVersion: '1.0',
      chipFamily: 'ESP32',
      boardProfileId: 'esp32-devkitc-v4',
    });
    expect(typeof status.storageReady).toBe('boolean');
    expect(typeof status.safeMode).toBe('boolean');
    console.info(`[QEMU] storageReady=${status.storageReady} safeMode=${status.safeMode}`);
  });
});
