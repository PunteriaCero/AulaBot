import { describe, expect, it } from 'vitest';
import { configTimeoutMessage, probeDeviceAfterTimeout } from './commandRecovery';
import { sendCommand } from './SerialTransport';
import { VirtualSerialTransport } from './VirtualSerialTransport';

describe('probeDeviceAfterTimeout', () => {
  it('detecta el motivo de arranque cuando el dispositivo vuelve tras el timeout', async () => {
    const sentCommands: string[] = [];
    const transport = new VirtualSerialTransport((line) => {
      const command = JSON.parse(line) as { cmd: string };
      sentCommands.push(command.cmd);
      if (command.cmd === 'set_config') return null;
      if (command.cmd === 'ping') return '{"ok":true,"pong":true}';
      if (command.cmd === 'get_status') return '{"ok":true,"resetReason":"brownout"}';
      return null;
    });
    await transport.connect();

    await expect(sendCommand(transport, { cmd: 'set_config' }, 10)).rejects.toThrow('timeout');

    expect(await probeDeviceAfterTimeout(transport)).toMatchObject({ resetReason: 'brownout' });
    expect(sentCommands).toEqual(['set_config', 'ping', 'get_status']);
  });

  it('advierte sobre brownout sin afirmar que el proyecto se guardó', () => {
    const message = configTimeoutMessage({ resetReason: 'brownout' });
    expect(message).toContain('brownout');
    expect(message).toContain('No se pudo confirmar si el proyecto quedó guardado');
  });

  it('recomienda revisar alimentación cuando la placa sigue sin responder', () => {
    expect(configTimeoutMessage()).toContain('Revisá la alimentación y el cable USB');
  });

  it('identifica un brownout detectado en los logs serie aunque el estado reporte unknown', () => {
    const message = configTimeoutMessage({ resetReason: 'unknown' }, true);
    expect(message).toContain('detectó un brownout');
    expect(message).toContain('desconectá temporalmente los actuadores');
    expect(message).toContain('No se pudo confirmar si el proyecto quedó guardado');
  });
});
