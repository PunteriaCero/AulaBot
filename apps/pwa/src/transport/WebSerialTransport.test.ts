import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSerialTransport } from './WebSerialTransport';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('WebSerialTransport', () => {
  it('keeps DTR and RTS inactive after opening the port', async () => {
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      readable: new ReadableStream<Uint8Array>(),
      writable: new WritableStream<Uint8Array>(),
      setSignals: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('navigator', {
      serial: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const transport = new WebSerialTransport();
    await transport.connect();

    expect(port.setSignals).toHaveBeenCalledWith({
      dataTerminalReady: false,
      requestToSend: false,
    });
    await transport.disconnect();
  });

  it('closes the port so it can be reopened after disconnect', async () => {
    let isOpen = false;
    const port = {
      open: vi.fn(async () => {
        if (isOpen) throw new Error('The port is already open');
        isOpen = true;
      }),
      readable: new ReadableStream<Uint8Array>(),
      writable: new WritableStream<Uint8Array>(),
      setSignals: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      close: vi.fn(async () => {
        if (port.readable.locked || port.writable.locked) throw new Error('The port is locked');
        isOpen = false;
      }),
    };
    vi.stubGlobal('navigator', {
      serial: { requestPort: vi.fn().mockResolvedValue(port) },
    });

    const transport = new WebSerialTransport();
    await transport.connect();
    await transport.disconnect();

    await expect(transport.connect()).resolves.toBeUndefined();
    await transport.disconnect();
  });
});
