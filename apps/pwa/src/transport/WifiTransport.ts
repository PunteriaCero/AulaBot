import type { DeviceTransport, SerialTrafficDirection } from './SerialTransport';

const PAIRING_CODE_PATTERN = /^[0-9a-f]{32}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeLocalIpv4(value: string): string {
  const address = value.trim();
  const octets = address.split('.');
  if (octets.length !== 4 || octets.some((octet) => !/^\d{1,3}$/.test(octet))) {
    throw new Error('Ingresá la dirección IPv4 local que informa el ESP32.');
  }
  const numbers = octets.map(Number);
  if (numbers.some((octet) => octet < 0 || octet > 255)) {
    throw new Error('La dirección IP ingresada no es válida.');
  }
  const [first, second] = numbers;
  const isPrivate = first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254);
  if (!isPrivate) throw new Error('Usá una dirección de la red local del ESP32.');
  return numbers.join('.');
}

function randomHex(byteCount: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

interface LocalRequestInit extends RequestInit {
  targetAddressSpace: 'local';
}

export class WifiTransport implements DeviceTransport {
  private readonly baseUrl: string;
  private readonly clientId = randomHex(16);
  private readonly lines: string[] = [];
  private readonly disconnectCallbacks: Array<() => void> = [];
  private readonly trafficCallbacks: Array<(direction: SerialTrafficDirection, line: string) => void> = [];
  private readonly eventCallbacks: Array<(event: Record<string, unknown>) => void> = [];
  private sequence = 0;
  private bootId = '';
  private connected = false;
  private controlClaimed = false;
  private pendingLine: ((line: string) => void) | undefined;

  constructor(address: string, private readonly pairingCode: string) {
    const ip = normalizeLocalIpv4(address);
    if (!PAIRING_CODE_PATTERN.test(pairingCode)) {
      throw new Error('El código de emparejamiento debe tener 32 caracteres hexadecimales.');
    }
    this.baseUrl = `http://${ip}`;
  }

  async connect(): Promise<void> {
    const response = await this.fetchLocal(`${this.baseUrl}/api/hello`, {
      method: 'GET',
      cache: 'no-store',
      mode: 'cors',
    });
    const result: unknown = await response.json();
    if (!response.ok || !isRecord(result) || result.ok !== true ||
        typeof result.bootId !== 'string' || !PAIRING_CODE_PATTERN.test(result.bootId)) {
      throw new Error('El ESP32 no respondió con un saludo Wi-Fi válido.');
    }
    this.bootId = result.bootId;
    this.connected = true;
  }

  async write(line: string): Promise<void> {
    if (!this.connected) throw new Error('not_connected');
    let request: unknown;
    try {
      request = JSON.parse(line);
    } catch {
      throw new Error('invalid_command');
    }
    const sequence = ++this.sequence;
    const signedMessage = `${this.bootId}\n${this.clientId}\n${sequence}\n${line}`;
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(this.pairingCode),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const signature = toHex(await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(signedMessage),
    ));
    this.notifyTraffic('sent', line);
    const response = await this.fetchLocal(`${this.baseUrl}/api/command`, {
      method: 'POST',
      cache: 'no-store',
      mode: 'cors',
      headers: {
        'Content-Type': 'application/json',
        'X-AulaBot-Client': this.clientId,
        'X-AulaBot-Sequence': String(sequence),
        'X-AulaBot-Signature': signature,
      },
      body: line,
    });
    const responseLine = await response.text();
    if (!responseLine) throw new Error('Respuesta Wi-Fi vacía del ESP32.');
    this.notifyTraffic('received', responseLine);
    this.lines.push(responseLine);
    if (this.pendingLine) {
      const resolve = this.pendingLine;
      this.pendingLine = undefined;
      resolve(this.lines.shift()!);
    }

    try {
      const parsedResponse: unknown = JSON.parse(responseLine);
      if (isRecord(request) && request.cmd === 'claim_control' && isRecord(parsedResponse) &&
          parsedResponse.ok === true) {
        this.controlClaimed = true;
      } else if (isRecord(request) && request.cmd === 'release_control' && isRecord(parsedResponse) &&
          parsedResponse.ok === true) {
        this.controlClaimed = false;
      }
    } catch {
      return;
    }

    if (isRecord(request) && request.cmd === 'get_runtime_state') {
      try {
        const parsed: unknown = JSON.parse(responseLine);
        if (isRecord(parsed) && parsed.ok === true && isRecord(parsed.components)) {
          this.notifyEvent({ event: 'sensors', values: parsed.components });
        }
      } catch {
        return;
      }
    }
  }

  async readLine(timeoutMs = 2000): Promise<string> {
    const line = this.lines.shift();
    if (line !== undefined) return line;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingLine = undefined;
        reject(new Error('timeout'));
      }, timeoutMs);
      this.pendingLine = (receivedLine) => {
        clearTimeout(timeout);
        resolve(receivedLine);
      };
    });
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    try {
      if (this.controlClaimed) {
        await this.write(JSON.stringify({ cmd: 'release_control' }));
        const response = await this.readLine();
        const parsed: unknown = JSON.parse(response);
        if (!isRecord(parsed) || parsed.ok !== true) {
          throw new Error('No se pudo liberar el control Wi-Fi del ESP32.');
        }
      }
    } finally {
      this.connected = false;
      this.controlClaimed = false;
      this.lines.length = 0;
      this.pendingLine = undefined;
    }
  }

  onDisconnect(callback: () => void): void {
    this.disconnectCallbacks.push(callback);
  }

  onTraffic(callback: (direction: SerialTrafficDirection, line: string) => void): void {
    this.trafficCallbacks.push(callback);
  }

  onEvent(callback: (event: Record<string, unknown>) => void): void {
    this.eventCallbacks.push(callback);
  }

  private async fetchLocal(url: string, init: Omit<LocalRequestInit, 'targetAddressSpace'>): Promise<Response> {
    const request: LocalRequestInit = { ...init, targetAddressSpace: 'local' };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      return await fetch(url, { ...request, signal: controller.signal });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        this.markDisconnected();
        throw new Error('wifi_timeout');
      }
      if (this.connected) {
        this.markDisconnected();
      }
      throw new Error('No se pudo acceder al ESP32. Verificá la red local y el permiso del navegador.');
    } finally {
      clearTimeout(timeout);
    }
  }

  private notifyTraffic(direction: SerialTrafficDirection, line: string): void {
    this.trafficCallbacks.forEach((callback) => callback(direction, line));
  }

  private notifyEvent(event: Record<string, unknown>): void {
    this.eventCallbacks.forEach((callback) => callback(event));
  }

  private markDisconnected(): void {
    if (!this.connected) return;
    this.connected = false;
    this.disconnectCallbacks.forEach((callback) => callback());
  }
}
