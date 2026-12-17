import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendCommand } from './SerialTransport';
import { PortSelectionCancelledError, WebSerialTransport } from './WebSerialTransport';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('WebSerialTransport', () => {
  it('identifies cancellation of the device picker separately from connection errors', async () => {
    const requestPort = vi.fn().mockRejectedValue(new DOMException('User cancelled', 'NotFoundError'));
    vi.stubGlobal('navigator', { serial: { requestPort } });

    await expect(new WebSerialTransport().connect()).rejects.toBeInstanceOf(PortSelectionCancelledError);
    expect(requestPort).toHaveBeenCalledOnce();
  });

  it('preserves non-cancellation errors from the device picker', async () => {
    const permissionError = new DOMException('Permission denied', 'SecurityError');
    vi.stubGlobal('navigator', {
      serial: { requestPort: vi.fn().mockRejectedValue(permissionError) },
    });

    await expect(new WebSerialTransport().connect()).rejects.toBe(permissionError);
  });

  it('notifies disconnect and releases local resources when a write loses the device', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const commands: string[] = [];
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      readable: new ReadableStream<Uint8Array>({
        start(streamController) {
          controller = streamController;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          const command = JSON.parse(new TextDecoder().decode(chunk)) as { cmd: string };
          commands.push(command.cmd);
          if (command.cmd === 'claim_control') {
            controller!.enqueue(new TextEncoder().encode('{"ok":true}\n'));
            return;
          }
          throw new DOMException('The device has been lost.', 'NetworkError');
        },
      }),
      setSignals: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('navigator', {
      serial: { requestPort: vi.fn().mockResolvedValue(port) },
    });
    const transport = new WebSerialTransport();
    const onDisconnect = vi.fn();
    transport.onDisconnect(onDisconnect);
    await transport.connect();
    await expect(sendCommand(transport, { cmd: 'claim_control' })).resolves.toMatchObject({ ok: true });

    await expect(sendCommand(transport, { cmd: 'ping' })).rejects.toThrow('The device has been lost.');
    expect(onDisconnect).toHaveBeenCalledOnce();
    await expect(transport.disconnect()).resolves.toBeUndefined();
    expect(commands).toEqual(['claim_control', 'ping']);
    expect(port.close).toHaveBeenCalledOnce();
  });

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

  it('dispatches asynchronous sensor events received between serial responses', async () => {
    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"event":"sensors","values":{"pot":2048}}\n'));
        controller.close();
      },
    });
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      readable,
      writable: new WritableStream<Uint8Array>(),
      setSignals: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('navigator', { serial: { requestPort: vi.fn().mockResolvedValue(port) } });
    const events: Array<Record<string, unknown>> = [];
    const transport = new WebSerialTransport();
    transport.onEvent((event) => events.push(event));
    await transport.connect();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(events).toEqual([{ event: 'sensors', values: { pot: 2048 } }]);
    await transport.disconnect();
  });

  it('detects a brownout reported in the serial boot log', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      readable: new ReadableStream<Uint8Array>({
        start(streamController) {
          controller = streamController;
        },
      }),
      writable: new WritableStream<Uint8Array>(),
      setSignals: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('navigator', { serial: { requestPort: vi.fn().mockResolvedValue(port) } });
    const transport = new WebSerialTransport();
    await transport.connect();

    controller!.enqueue(new TextEncoder().encode('E BOD: Brownout detector was triggered\n'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(transport.brownoutDetected).toBe(true);
    await transport.disconnect();
  });

  it('rejects a pending line read when the serial stream closes', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const readable = new ReadableStream<Uint8Array>({
      start(streamController) {
        controller = streamController;
      },
    });
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      readable,
      writable: new WritableStream<Uint8Array>(),
      setSignals: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('navigator', { serial: { requestPort: vi.fn().mockResolvedValue(port) } });
    const transport = new WebSerialTransport();
    const onDisconnect = vi.fn();
    transport.onDisconnect(onDisconnect);
    await transport.connect();

    const pendingRead = transport.readLine(1000);
    controller!.close();

    await expect(pendingRead).rejects.toThrow('serial_disconnected');
    expect(onDisconnect).toHaveBeenCalledOnce();
    await transport.disconnect();
  });

  it('preserves serial stream read failures instead of reporting a timeout', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const readable = new ReadableStream<Uint8Array>({
      start(streamController) {
        controller = streamController;
      },
    });
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      readable,
      writable: new WritableStream<Uint8Array>(),
      setSignals: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('navigator', { serial: { requestPort: vi.fn().mockResolvedValue(port) } });
    const transport = new WebSerialTransport();
    const onDisconnect = vi.fn();
    transport.onDisconnect(onDisconnect);
    await transport.connect();

    const pendingRead = transport.readLine(1000);
    controller!.error(new Error('usb_read_failed'));

    await expect(pendingRead).rejects.toThrow('usb_read_failed');
    expect(onDisconnect).toHaveBeenCalledOnce();
    await expect(transport.disconnect()).resolves.toBeUndefined();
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

  it('reuses the connected port without requesting device selection again', async () => {
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      readable: new ReadableStream<Uint8Array>(),
      writable: new WritableStream<Uint8Array>(),
      setSignals: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const requestPort = vi.fn().mockResolvedValue(port);
    vi.stubGlobal('navigator', { serial: { requestPort } });

    const connection = new WebSerialTransport();
    await connection.connect();
    const selectedPort = connection.getConnectedPort();
    await connection.disconnect();

    const flasherConnection = new WebSerialTransport(115200, selectedPort);
    await flasherConnection.connect();

    expect(requestPort).toHaveBeenCalledTimes(1);
    await flasherConnection.disconnect();
  });

  it('releases the control lease before closing the USB connection', async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const readable = new ReadableStream<Uint8Array>({
      start(streamController) {
        controller = streamController;
      },
    });
    const commands: string[] = [];
    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        const request = JSON.parse(new TextDecoder().decode(chunk)) as { cmd: string };
        commands.push(request.cmd);
        controller!.enqueue(new TextEncoder().encode('{"ok":true}\n'));
      },
    });
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      readable,
      writable,
      setSignals: vi.fn().mockResolvedValue(undefined),
      addEventListener: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    vi.stubGlobal('navigator', { serial: { requestPort: vi.fn().mockResolvedValue(port) } });
    const transport = new WebSerialTransport();
    await transport.connect();
    await expect(sendCommand(transport, { cmd: 'claim_control' })).resolves.toMatchObject({ ok: true });

    await transport.disconnect();

    expect(commands).toEqual(['claim_control', 'release_control']);
    expect(port.close).toHaveBeenCalledOnce();
  });
});
