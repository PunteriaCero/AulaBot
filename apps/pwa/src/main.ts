import { sendCommand, type SerialTransport } from './transport/SerialTransport';
import { VirtualSerialTransport } from './transport/VirtualSerialTransport';
import { WebSerialTransport } from './transport/WebSerialTransport';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $('status');
const log = $('log');
const pingBtn = $<HTMLButtonElement>('ping');

let transport: SerialTransport | undefined;

function print(text: string) {
  log.textContent += text + '\n';
}

async function connect(t: SerialTransport) {
  try {
    await t.connect();
    t.onDisconnect(() => {
      status.textContent = 'Se desconectó el cable, revisá la conexión';
      pingBtn.disabled = true;
    });
    transport = t;
    status.textContent = 'Conectado';
    pingBtn.disabled = false;
  } catch (e) {
    status.textContent = `No se pudo conectar: ${(e as Error).message}`;
  }
}

$('connect-usb').addEventListener('click', () => connect(new WebSerialTransport()));
$('connect-virtual').addEventListener('click', () => connect(new VirtualSerialTransport()));
pingBtn.addEventListener('click', async () => {
  try {
    print(JSON.stringify(await sendCommand(transport!, { cmd: 'ping' })));
  } catch (e) {
    print(`error: ${(e as Error).message}`);
  }
});

// Permite a los tests E2E inyectar una placa simulada controlable
(window as unknown as { __aulabot: unknown }).__aulabot = {
  useVirtual: (t: VirtualSerialTransport) => connect(t),
  VirtualSerialTransport,
};
