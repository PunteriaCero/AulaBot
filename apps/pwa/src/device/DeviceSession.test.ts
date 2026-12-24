import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeviceSession, HEARTBEAT_INTERVAL_MS, type SessionEvent } from './DeviceSession';
import { createVirtualDevice } from '../transport/VirtualDevice';
import { VirtualSerialTransport } from '../transport/VirtualSerialTransport';

afterEach(() => {
  vi.useRealTimers();
});

function recordingBoard(respond?: (request: Record<string, unknown>) => string | null | undefined) {
  const device = createVirtualDevice();
  const commands: string[] = [];
  const transport = new VirtualSerialTransport(async (line) => {
    const request = JSON.parse(line) as Record<string, unknown>;
    commands.push(String(request.cmd));
    const custom = respond?.(request);
    if (custom !== undefined) return custom;
    return device(line);
  });
  return { device, transport, commands };
}

async function openSession(board: ReturnType<typeof recordingBoard>) {
  const session = new DeviceSession();
  const events: SessionEvent[] = [];
  session.subscribe((event) => events.push(event));
  await session.open(board.transport);
  return { session, events };
}

describe('DeviceSession', () => {
  it('libera la concesión antes de cerrar el transporte', async () => {
    const board = recordingBoard();
    const { session } = await openSession(board);
    await expect(session.claimControl()).resolves.toMatchObject({ ok: true });

    await session.close();

    expect(board.commands).toEqual(['claim_control', 'release_control']);
    expect(session.state).toEqual({ phase: 'idle' });
  });

  it('rechaza órdenes de una sesión anterior aunque estuvieran en cola', async () => {
    const board = recordingBoard();
    const { session } = await openSession(board);
    const stale = board.transport;
    await session.close();
    await session.open(recordingBoard().transport);

    await expect(session.request({ cmd: 'ping' }, 2000, stale)).rejects.toThrow('not_connected');
  });

  it('pasa a idle y avisa cuando se pierde el cable', async () => {
    const board = recordingBoard();
    const { session, events } = await openSession(board);

    board.transport.unplug();

    expect(session.state).toEqual({ phase: 'idle' });
    expect(events.at(-1)).toEqual({ type: 'disconnected', transport: board.transport });
    await expect(session.request({ cmd: 'ping' })).rejects.toThrow('not_connected');
  });

  it('recupera la concesión de inmediato cuando la placa avisa un reinicio', async () => {
    const board = recordingBoard();
    const { session, events } = await openSession(board);
    await session.claimControl();
    session.rememberBootId('arranque-original');

    board.transport.emit(board.device.reboot('brownout'));
    await vi.waitFor(() => expect(board.commands.filter((cmd) => cmd === 'claim_control')).toHaveLength(2));

    expect(events).toContainEqual(expect.objectContaining({
      type: 'rebooted',
      boot: expect.objectContaining({ resetReason: 'brownout' }),
    }));
    expect(board.commands).toEqual(['claim_control', 'heartbeat', 'claim_control']);
    expect(session.control).toBe('held');
  });

  it('ignora un evento de arranque repetido del mismo bootId', async () => {
    const board = recordingBoard();
    const { session, events } = await openSession(board);
    session.rememberBootId('abc');

    board.transport.emit('{"event":"boot","bootId":"abc"}');

    expect(events.some((event) => event.type === 'rebooted')).toBe(false);
  });

  it('reintenta reclamar el control si se pierde el acuse de claim_control', async () => {
    vi.useFakeTimers();
    let claimsToDrop = 1;
    const board = recordingBoard((request) => {
      if (request.cmd === 'claim_control' && board.commands.length > 1 && claimsToDrop > 0) {
        claimsToDrop -= 1;
        return null;
      }
      return undefined;
    });
    const { session } = await openSession(board);
    await session.claimControl();
    board.device.expireControlLease();

    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS + 2_000);

    expect(board.commands).toEqual(['claim_control', 'heartbeat', 'claim_control', 'heartbeat', 'claim_control']);
    expect(session.control).toBe('held');
  });

  it('informa la pérdida del control y su recuperación posterior sin reconectar', async () => {
    vi.useFakeTimers();
    let otherOwner = true;
    const board = recordingBoard((request) => {
      if (otherOwner && request.cmd === 'heartbeat') return '{"ok":false,"error":"control_lease_expired"}';
      if (otherOwner && request.cmd === 'claim_control' && board.commands.length > 1) {
        return '{"ok":false,"error":"busy","scope":"control","retryAfterMs":20000}';
      }
      return undefined;
    });
    const { session, events } = await openSession(board);
    await session.claimControl();

    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS + 1_000);
    expect(session.control).toBe('lost');
    expect(events.filter((event) => event.type === 'control-lost')).toHaveLength(1);

    otherOwner = false;
    board.device.expireControlLease();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(session.control).toBe('held');
    expect(events.at(-1)).toMatchObject({ type: 'control-restored' });
  });
});
