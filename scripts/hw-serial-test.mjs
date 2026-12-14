#!/usr/bin/env node
// Runner de pruebas contra un ESP32 real (USB serie) o un dispositivo simulado (--mock).
// Uso: pnpm hw:ports | pnpm hw:test -- --port COM5 | pnpm hw:test:mock
// Salida: un reporte JSON en stdout; exit code 0 si todo PASS, 1 si hay FAIL.
import { SerialPort } from 'serialport';
import { ReadlineParser } from '@serialport/parser-readline';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};

if (flag('list')) {
  const ports = await SerialPort.list();
  console.log(JSON.stringify(ports, null, 2));
  process.exit(0);
}

/** Transporte sobre un puerto serie real. */
async function openReal(path, baudRate) {
  const port = new SerialPort({ path, baudRate, autoOpen: false });
  await new Promise((res, rej) => port.open((e) => (e ? rej(e) : res())));
  await new Promise((res, rej) => port.set({ dtr: false, rts: false }, (e) => (e ? rej(e) : res())));
  const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));
  const queue = [];
  let waiter;
  parser.on('data', (l) => (waiter ? waiter(l) : queue.push(l)));
  return {
    write: (line) => port.write(line + '\n'),
    readLine: (ms) =>
      new Promise((resolve, reject) => {
        if (queue.length) return resolve(queue.shift());
        const t = setTimeout(() => ((waiter = undefined), reject(new Error('timeout'))), ms);
        waiter = (l) => (clearTimeout(t), (waiter = undefined), resolve(l));
      }),
    close: () => new Promise((r) => port.close(() => r())),
  };
}

/** Dispositivo simulado con el mismo protocolo (docs/protocol-and-schema.md). */
function openMock() {
  const out = [];
  let waiter;
  const push = (l) => (waiter ? waiter(l) : out.push(l));
  return {
    write: (line) => {
      const msg = JSON.parse(line);
      if (msg.cmd === 'ping') push(JSON.stringify({ ok: true, pong: true }));
      else if (msg.cmd === 'get_status')
        push(JSON.stringify({ ok: true, fw: '0.0.2', schemaVersion: '1.0', configLoaded: false, safeMode: false, uptimeMs: 1 }));
      else push(JSON.stringify({ ok: false, error: 'unknown_cmd' }));
    },
    readLine: (ms) =>
      new Promise((resolve, reject) => {
        if (out.length) return resolve(out.shift());
        const t = setTimeout(() => ((waiter = undefined), reject(new Error('timeout'))), ms);
        waiter = (l) => (clearTimeout(t), (waiter = undefined), resolve(l));
      }),
    close: async () => {},
  };
}

async function request(dev, cmd, timeoutMs = 2000) {
  dev.write(JSON.stringify(cmd));
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('timeout');
    const line = (await dev.readLine(left)).trim();
    if (!line.startsWith('{')) continue;
    const msg = JSON.parse(line);
    if (!('event' in msg)) return msg;
  }
}

const checks = [
  ['ping responde pong', async (d) => (await request(d, { cmd: 'ping' })).pong === true],
  [
    'get_status informa versión y schema',
    async (d) => {
      const s = await request(d, { cmd: 'get_status' });
      return s.ok === true && typeof s.fw === 'string' && s.schemaVersion === '1.0';
    },
  ],
  [
    'comando desconocido devuelve error',
    async (d) => (await request(d, { cmd: 'nope' })).ok === false,
  ],
];

const port = opt('port', process.env.ESP32_PORT);
if (!flag('mock') && !port) {
  console.error('Falta --port <COMx|/dev/ttyUSB0> (o variable ESP32_PORT). Use --list para ver puertos o --mock.');
  process.exit(2);
}

const dev = flag('mock') ? openMock() : await openReal(port, Number(opt('baud', 115200)));
if (!flag('mock')) await new Promise((r) => setTimeout(r, 1500)); // el ESP32 se reinicia al abrir el puerto

const results = [];
for (const [name, fn] of checks) {
  try {
    results.push({ name, status: (await fn(dev)) ? 'PASS' : 'FAIL' });
  } catch (e) {
    results.push({ name, status: 'FAIL', error: e.message });
  }
}
await dev.close();

const failed = results.filter((r) => r.status === 'FAIL').length;
console.log(JSON.stringify({ target: flag('mock') ? 'mock' : port, passed: results.length - failed, failed, results }, null, 2));
process.exit(failed ? 1 : 0);
