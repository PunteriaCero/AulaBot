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
});
