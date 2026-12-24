import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DeviceChannel, DeviceRebootedError } from './DeviceChannel';
import { VirtualSerialTransport } from './VirtualSerialTransport';
import { corruptLine, FaultyTransport, type LineFault } from './testing/FaultyTransport';

const BOOT_LINE = '{"event":"boot","bootId":"b2","resetReason":"brownout","protocol":2}';

/** Placa de eco: responde con el número de orden recibido para verificar la correlación. */
function echoDevice(writes: Array<Record<string, unknown>>) {
  return (line: string) => {
    const request = JSON.parse(line) as Record<string, unknown>;
    writes.push(request);
    return JSON.stringify({ ok: true, n: request.n });
  };
}

async function connectedChannel(faults: (line: string, index: number) => LineFault | undefined) {
  const writes: Array<Record<string, unknown>> = [];
  const inner = new VirtualSerialTransport(echoDevice(writes));
  const transport = new FaultyTransport(inner, { onReceived: faults });
  await transport.connect();
  return { channel: new DeviceChannel(transport), transport, writes };
}

describe('DeviceChannel', () => {
  it('reenvía un comando idempotente cuando la respuesta llega corrupta', async () => {
    const { channel, writes } = await connectedChannel((line, index) =>
      ({ lines: [index === 0 ? corruptLine(line) : line] }));

    await expect(channel.request({ cmd: 'get_status', n: 1 })).resolves.toEqual({ ok: true, n: 1 });
    expect(writes).toHaveLength(2);
  });

  it('no reenvía un comando no idempotente ante una respuesta corrupta', async () => {
    const { channel, writes } = await connectedChannel((line) => ({ lines: [corruptLine(line)] }));
    const discarded: string[] = [];
    channel.onDiscardedLine((_line, reason) => discarded.push(reason));

    await expect(channel.request({ cmd: 'set_config', n: 1 }, { timeoutMs: 30 })).rejects.toThrow('timeout');
    expect(writes).toHaveLength(1);
    expect(discarded).toEqual(['corrupted']);
  });

  it('informa el reinicio de la placa durante una orden no idempotente', async () => {
    const { channel } = await connectedChannel((line) => ({ lines: [BOOT_LINE, line] }));

    const result = channel.request({ cmd: 'test_actuator', n: 1 });
    await expect(result).rejects.toBeInstanceOf(DeviceRebootedError);
    await expect(result).rejects.toMatchObject({ boot: { resetReason: 'brownout' } });
  });

  it('repite una consulta idempotente cuando la placa reinicia antes de responder', async () => {
    const { channel, writes } = await connectedChannel((line, index) =>
      ({ lines: index === 0 ? [BOOT_LINE] : [line] }));

    await expect(channel.request({ cmd: 'ping', n: 7 })).resolves.toEqual({ ok: true, n: 7 });
    expect(writes).toHaveLength(2);
  });

  it('descarta la respuesta tardía de una orden vencida y entrega la propia a la siguiente', async () => {
    const { channel } = await connectedChannel((line, index) =>
      ({ lines: [line], delayMs: index === 0 ? 60 : 0 }));
    const discarded: string[] = [];
    channel.onDiscardedLine((_line, reason) => discarded.push(reason));

    await expect(channel.request({ cmd: 'ping', n: 1 }, { timeoutMs: 20 })).rejects.toThrow('timeout');
    await expect(channel.request({ cmd: 'ping', n: 2 }, { timeoutMs: 200 })).resolves.toEqual({ ok: true, n: 2 });
    expect(discarded).toEqual(['stale']);
  });

  it('un arranque anterior a la orden no invalida una orden no idempotente posterior', async () => {
    const { channel, transport } = await connectedChannel(() => undefined);
    transport.inject(BOOT_LINE);

    await expect(channel.request({ cmd: 'set_config', n: 4 })).resolves.toEqual({ ok: true, n: 4 });
  });

  it('reenvía una consulta cuando la placa recibió la línea corrupta durante el arranque (issue #35)', async () => {
    const writes: Array<Record<string, unknown>> = [];
    let replies = 0;
    const inner = new VirtualSerialTransport((line) => {
      const request = JSON.parse(line) as Record<string, unknown>;
      writes.push(request);
      replies += 1;
      return replies === 1
        ? '{"ok":false,"error":"bad_json"}'
        : JSON.stringify({ ok: true, pong: true, requestId: request.requestId });
    });
    await inner.connect();

    await expect(new DeviceChannel(inner).request({ cmd: 'ping' }, { requireRequestId: true }))
      .resolves.toEqual({ ok: true, pong: true });
    expect(writes).toHaveLength(2);
  });

  it('no reenvía una orden no idempotente rechazada con bad_json', async () => {
    const writes: string[] = [];
    const inner = new VirtualSerialTransport((line) => {
      writes.push(line);
      return '{"ok":false,"error":"bad_json"}';
    });
    await inner.connect();

    await expect(new DeviceChannel(inner).request({ cmd: 'set_config' }))
      .resolves.toEqual({ ok: false, error: 'bad_json' });
    expect(writes).toHaveLength(1);
  });

  it('serializa las órdenes concurrentes en el orden en que se pidieron', async () => {
    const { channel, writes } = await connectedChannel(() => undefined);

    const results = await Promise.all([1, 2, 3].map((n) => channel.request({ cmd: 'ping', n })));

    expect(results.map((result) => result.n)).toEqual([1, 2, 3]);
    expect(writes.map((write) => write.n)).toEqual([1, 2, 3]);
  });
});

type Fault = 'pass' | 'drop' | 'corrupt' | 'duplicate' | 'stale' | 'log' | 'event' | 'boot';

const faultArbitrary = fc.constantFrom<Fault>('pass', 'drop', 'corrupt', 'duplicate', 'stale', 'log', 'event', 'boot');
const commandArbitrary = fc.constantFrom('ping', 'get_status', 'safe_mode', 'set_config', 'test_actuator', 'start_wifi_scan');
const NON_IDEMPOTENT = new Set(['set_config', 'test_actuator', 'start_wifi_scan']);

function applyFault(fault: Fault, line: string): LineFault {
  const response = JSON.parse(line) as Record<string, unknown>;
  switch (fault) {
    case 'drop': return { lines: [] };
    case 'corrupt': return { lines: [corruptLine(line)] };
    case 'duplicate': return { lines: [line, line] };
    case 'stale': return {
      lines: [JSON.stringify({ ok: true, n: -1, requestId: Number(response.requestId) - 1000 }), line],
    };
    case 'log': return { lines: ['E (123) gpio: ruido de arranque', line] };
    case 'event': return { lines: ['{"event":"sensors","values":{"pot":1}}', line] };
    case 'boot': return { lines: [BOOT_LINE, line] };
    default: return { lines: [line] };
  }
}

describe('DeviceChannel bajo fallos aleatorios', () => {
  it('nunca entrega a una orden la respuesta de otra ni repite órdenes no idempotentes', async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(commandArbitrary, { minLength: 1, maxLength: 4 }),
      fc.array(faultArbitrary, { minLength: 12, maxLength: 12 }),
      async (commands, faults) => {
        const { channel, writes } = await connectedChannel((line, index) =>
          applyFault(faults[index % faults.length], line));

        for (const [n, cmd] of commands.entries()) {
          try {
            const response = await channel.request({ cmd, n }, { timeoutMs: 25, requireRequestId: true });
            expect(response).toEqual({ ok: true, n });
          } catch (error) {
            expect(error instanceof DeviceRebootedError || (error as Error).message === 'timeout').toBe(true);
            if (error instanceof DeviceRebootedError) expect(NON_IDEMPOTENT.has(cmd)).toBe(true);
          }
          const sent = writes.filter((write) => write.n === n).length;
          if (NON_IDEMPOTENT.has(cmd)) expect(sent).toBe(1);
          else expect(sent).toBeLessThanOrEqual(3);
        }
      },
    ), { numRuns: 60 });
  });

  it('una orden idempotente sobrevive a cualquier fallo no destructivo', async () => {
    await fc.assert(fc.asyncProperty(
      fc.constantFrom<Fault>('pass', 'duplicate', 'stale', 'log', 'event'),
      fc.constantFrom<Fault>('pass', 'corrupt', 'boot'),
      async (noise, recoverable) => {
        const { channel } = await connectedChannel((line, index) =>
          applyFault(index === 0 ? recoverable : noise, line));

        await expect(channel.request({ cmd: 'get_status', n: 0 }, { requireRequestId: true }))
          .resolves.toEqual({ ok: true, n: 0 });
      },
    ), { numRuns: 30 });
  });
});
