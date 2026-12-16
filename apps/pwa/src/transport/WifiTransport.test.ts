import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendCommand } from './SerialTransport';
import { normalizeLocalIpv4, WifiTransport } from './WifiTransport';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('WifiTransport', () => {
  it('limits addresses to local IPv4 ranges and normalizes octets', () => {
    expect(normalizeLocalIpv4(' 192.168.1.042 ')).toBe('192.168.1.42');
    expect(() => normalizeLocalIpv4('8.8.8.8')).toThrow('Usá una dirección de la red local del ESP32.');
  });

  it('authenticates commands with the pairing code and boot-scoped sequence', async () => {
    const bootId = 'a'.repeat(32);
    const pairingCode = '0123456789abcdef0123456789abcdef';
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      return url.endsWith('/api/hello')
        ? new Response(JSON.stringify({ ok: true, bootId }))
        : new Response(JSON.stringify({ ok: true }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const transport = new WifiTransport('192.168.1.42', pairingCode);
    await transport.connect();
    await expect(sendCommand(transport, { cmd: 'claim_control' })).resolves.toEqual({ ok: true });

    const commandRequest = requests[1];
    const headers = new Headers(commandRequest.init?.headers);
    const body = String(commandRequest.init?.body);
    const sequence = headers.get('X-AulaBot-Sequence');
    const clientId = headers.get('X-AulaBot-Client');
    expect(sequence).toBe('1');
    expect(clientId).toMatch(/^[0-9a-f]{32}$/);
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(pairingCode),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const signature = await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(`${bootId}\n${clientId}\n${sequence}\n${body}`),
    );
    const expectedSignature = Array.from(new Uint8Array(signature), (byte) =>
      byte.toString(16).padStart(2, '0')).join('');
    expect(headers.get('X-AulaBot-Signature')).toBe(expectedSignature);
    expect((commandRequest.init as RequestInit & { targetAddressSpace?: string }).targetAddressSpace).toBe('local');
  });
});
