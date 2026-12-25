import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function connectTestBoard(
  page: Page,
  failRuntimeReads = false,
  boardProfileId?: string,
  failServoWrites = false,
  makeServoBusyOnce = false,
  returnServoBusyOnce = false,
  delayWifiScanMs = 0,
  delayServoWritesMs = 0,
  makeLedBusyOnce = false,
): Promise<void> {
  await page.evaluate(async ({
    failRuntimeReads,
    boardProfileId,
    failServoWrites,
    makeServoBusyOnce,
    returnServoBusyOnce,
    delayWifiScanMs,
    delayServoWritesMs,
    makeLedBusyOnce,
  }) => {
    const w = window as any;
    const device = w.__aulabot.createVirtualDevice(boardProfileId);
    w.__aulabot.configureVirtualWifi = () => device(JSON.stringify({
      cmd: 'set_wifi_config',
      ssid: 'Red de prueba',
      password: 'clave-de-prueba',
      openNetwork: false,
    }));
    let controlClaimCount = 0;
    let ledBusyReturned = false;
    const servoWriteValues: number[] = [];
    w.__aulabot.expireVirtualControlLease = device.expireControlLease;
    w.__aulabot.getControlClaimCount = () => controlClaimCount;
    let servoBusyReturned = false;
    let runtimeReadsFailing = failRuntimeReads;
    const manualCommandResponses = new Map<string, string | null>();
    const manualCommandSequences = new Map<string, Array<string | null | undefined>>();
    const manualCommandDelays = new Map<string, number>();
    w.__aulabot.setButtonPressed = device.setButtonPressed;
    w.__aulabot.setRuntimeReadsFailing = (fail: boolean) => {
      runtimeReadsFailing = fail;
    };
    const commandKey = (cmd: string, id = '') => `${cmd}:${id}`;
    w.__aulabot.setManualCommandResponse = (cmd: string, id: string, response: string | null | undefined) => {
      const key = commandKey(cmd, id);
      if (response === undefined) manualCommandResponses.delete(key);
      else manualCommandResponses.set(key, response);
    };
    w.__aulabot.setManualCommandSequence = (
      cmd: string,
      id: string,
      responses: Array<string | null | undefined>,
    ) => {
      manualCommandSequences.set(commandKey(cmd, id), [...responses]);
    };
    w.__aulabot.setManualCommandDelay = (cmd: string, id: string, delayMs: number) => {
      const key = commandKey(cmd, id);
      if (delayMs <= 0) manualCommandDelays.delete(key);
      else manualCommandDelays.set(key, delayMs);
    };
    const createTransport = () => new w.__aulabot.VirtualSerialTransport(async (line: string) => {
      const request = JSON.parse(line);
      const key = commandKey(request.cmd, request.id);
      if (request.cmd === 'claim_control') controlClaimCount += 1;
      const sequence = manualCommandSequences.get(key);
      if (sequence?.length) {
        const response = sequence.shift();
        if (sequence.length === 0) manualCommandSequences.delete(key);
        if (response !== undefined) return response;
      }
      if (manualCommandResponses.has(key)) return manualCommandResponses.get(key);
      if (manualCommandDelays.has(key)) {
        await new Promise((resolve) => setTimeout(resolve, manualCommandDelays.get(key)));
      }
      if (request.cmd === 'set_actuator_state' && request.id === 'servo') {
        servoWriteValues.push(request.value);
        if (delayServoWritesMs > 0 && servoWriteValues.length === 1) {
          await new Promise((resolve) => setTimeout(resolve, delayServoWritesMs));
        }
      }
      if (runtimeReadsFailing && request.cmd === 'get_runtime_state') {
        return JSON.stringify({ ok: false, error: 'test_runtime_unavailable' });
      }
      if (failServoWrites && request.cmd === 'set_actuator_state' && request.id === 'servo') {
        return JSON.stringify({ ok: false, error: 'busy' });
      }
      if (makeServoBusyOnce && !servoBusyReturned &&
          request.cmd === 'set_actuator_state' && request.id === 'servo') {
        servoBusyReturned = true;
        await device(JSON.stringify({ cmd: 'safe_mode', enabled: false }));
        return JSON.stringify({ ok: false, error: 'busy' });
      }
      if (makeLedBusyOnce && !ledBusyReturned &&
          request.cmd === 'set_actuator_state' && request.id === 'led') {
        ledBusyReturned = true;
        await device(JSON.stringify({ cmd: 'safe_mode', enabled: false }));
        return JSON.stringify({ ok: false, error: 'busy' });
      }
      if (returnServoBusyOnce && !servoBusyReturned &&
          request.cmd === 'set_actuator_state' && request.id === 'servo') {
        servoBusyReturned = true;
        return JSON.stringify({ ok: false, error: 'busy' });
      }
      if (delayWifiScanMs > 0 && request.cmd === 'start_wifi_scan') {
        await new Promise((resolve) => setTimeout(resolve, delayWifiScanMs));
      }
      return device(line);
    });
    let transport = createTransport();
    w.__aulabot.reconnectVirtual = async () => {
      transport = createTransport();
      await w.__aulabot.useVirtual(transport);
    };
    w.__aulabot.getServoWriteValues = () => [...servoWriteValues];
    w.__aulabot.unplugVirtual = () => transport.unplug();
    w.__aulabot.rebootVirtual = (resetReason: string) => transport.emit(device.reboot(resetReason));
    w.__aulabot.emitTestSensorEvent = (values: Record<string, unknown>) =>
      transport.push(JSON.stringify({ event: 'sensors', values }));
    await w.__aulabot.useVirtual(transport);
  }, {
    failRuntimeReads,
    boardProfileId,
    failServoWrites,
    makeServoBusyOnce,
    returnServoBusyOnce,
    delayWifiScanMs,
    delayServoWritesMs,
    makeLedBusyOnce,
  });
}

async function connectOutdatedBoard(
  page: Page,
  boardProfileId: string | undefined = 'esp32-devkitc-v4',
  supportsClaimControl = true,
): Promise<void> {
  await page.evaluate(async ({ reportedBoardProfileId, supportsClaimControl }) => {
    const w = window as any;
    const outdatedBoard = new w.__aulabot.VirtualSerialTransport((line: string) => {
      const request = JSON.parse(line);
      if (request.cmd === 'ping') return '{"ok":true,"pong":true}';
      if (supportsClaimControl && (request.cmd === 'claim_control' || request.cmd === 'heartbeat' ||
          request.cmd === 'release_control')) return '{"ok":true,"leaseMs":30000}';
      if (request.cmd === 'get_status') {
        return JSON.stringify({
          ok: true,
          fw: '0.0.1',
          schemaVersion: '1.0',
          chipFamily: 'ESP32',
          ...(reportedBoardProfileId === undefined ? {} : { boardProfileId: reportedBoardProfileId }),
          storageReady: true,
          configLoaded: false,
          safeMode: true,
          uptimeMs: 1000,
        });
      }
      return '{"ok":false,"error":"unknown_cmd"}';
    });
    await w.__aulabot.useVirtual(outdatedBoard);
  }, { reportedBoardProfileId: boardProfileId, supportsClaimControl });
}

async function addButtonAndLed(page: Page): Promise<void> {
  await page.getByRole('button', { name: '＋ Botón' }).click();
  await page.getByRole('button', { name: '＋ LED' }).click();
}

async function openTool(page: Page): Promise<void> {
  await page.getByTestId('landing-open-tool').click();
  await expect(page.getByRole('heading', { name: 'Mis proyectos' })).toBeVisible();
}

test('mantiene la landing limpia y abre la herramienta y los recursos docentes', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('landing-screen')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Convertí una idea en tu primer proyecto con ESP32/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: '¿Qué es el ESP32?' })).toBeVisible();
  await expect(page.getByTestId('landing-open-tool')).toBeVisible();
  await expect(page.getByTestId('teacher-resources')).toBeVisible();
  await expect(page.getByTestId('teacher-screen')).toHaveCount(0);
  await expect(page.getByTestId('status')).toHaveCount(0);
  await expect(page.getByTestId('connect-usb')).toHaveCount(0);
  await expect(page.getByTestId('communication-history')).toHaveCount(0);
  await expect(page.getByTestId('open-firmware')).toHaveCount(0);

  await openTool(page);
  await expect(page.getByTestId('connect-usb')).toBeVisible();
  await expect(page.getByTestId('brand-home')).toHaveAttribute('href', '/');
  await expect(page.getByTestId('back-to-app')).toHaveCount(0);
  await page.getByTestId('brand-home').click();
  await expect(page.getByTestId('landing-screen')).toBeVisible();
  await page.getByTestId('teacher-open').click();
  await expect(page.getByTestId('teacher-screen')).toBeVisible();
  await expect(page.getByTestId('connect-usb')).toBeVisible();
  await page.getByTestId('brand-home').click();
  await page.getByTestId('teacher-resources').click();
  await expect(page.getByTestId('teacher-screen')).toBeVisible();
});

test('orienta el primer paso de un proyecto sin requerir una placa conectada', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  page.once('dialog', async (dialog) => dialog.accept('Primer proyecto'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();

  const guidance = page.getByTestId('project-guidance');
  await expect(guidance).toBeVisible();
  await expect(guidance).toContainText('Agregá al menos un componente');
  await expect(page.getByTestId('connect-usb')).toBeVisible();
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');
});

test('muestra el nombre de las acciones de placa en pantallas estrechas', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.setViewportSize({ width: 390, height: 844 });

  await expect(page.getByTestId('open-wifi')).toContainText('Wi-Fi');
  await expect(page.getByTestId('communication-history')).toContainText('Historial');
  await expect(page.getByTestId('open-firmware')).toContainText('Firmware');
  await expect(page.getByTestId('open-firmware')).toHaveAttribute('aria-label', 'Firmware y almacenamiento');
});

test('usa un transporte virtual solo en tests y responde ping', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await expect(page.getByTestId('status')).toHaveText('');
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');
  await expect(page.getByTestId('connect-usb')).toContainText('Conectar');
  await expect(page.getByTestId('connect-usb')).toHaveAttribute('aria-label', 'Conectar');
  await expect(page.getByTestId('connect-usb')).toHaveAttribute('title', 'Conectar');
  await expect(page.getByTestId('open-firmware')).toBeVisible();
  await expect(page.getByTestId('open-firmware')).toHaveAttribute('aria-label', 'Firmware y almacenamiento');
  await expect(page.getByRole('button', { name: 'Placa simulada' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Simulador' })).toHaveCount(0);
  await connectTestBoard(page);
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');
  await expect(page.getByTestId('connect-usb')).toHaveText('Desconectar');
  await expect(page.getByTestId('connect-usb')).toHaveAttribute('aria-label', 'Desconectar');
  await expect(page.getByTestId('open-firmware')).toBeVisible();
  await page.getByTestId('communication-history').click();
  await expect(page.getByTestId('history-dialog')).toContainText('"cmd":"ping"');
  await expect(page.getByTestId('history-dialog')).toContainText('"pong":true');
  await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.getByTestId('connect-usb').click();
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');
  await expect(page.getByTestId('connect-usb')).toContainText('Conectar');
  await page.getByTestId('communication-history').click();
  await expect(page.getByTestId('history-dialog')).toContainText('"cmd":"ping"');
});

test('configura Wi-Fi, lista redes y redacta la clave de comunicación', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  const wifiButton = page.getByTestId('open-wifi');
  await expect(wifiButton).toBeVisible();
  await expect(wifiButton).toBeDisabled();
  await expect(wifiButton).toHaveAttribute('title', 'Conectá la placa por USB para configurar Wi-Fi');

  await connectTestBoard(page, false, undefined, false, false, false, 700);
  await expect(wifiButton).toBeEnabled();
  await wifiButton.click();
  const dialog = page.getByTestId('wifi-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('wifi-connection-status')).toHaveText('No configurado');

  await dialog.getByRole('button', { name: 'Buscar redes' }).click();
  const networkList = page.getByTestId('wifi-network-list');
  await expect(networkList.getByRole('button')).toHaveCount(3);
  await networkList.getByRole('button', { name: /Red laboratorio/ }).click();
  await expect(dialog.getByLabel('Nombre de red (SSID)')).toHaveValue('Red laboratorio');
  await expect(dialog.getByLabel('Red abierta (sin contraseña)')).not.toBeChecked();
  const passwordField = dialog.getByRole('textbox', { name: 'Contraseña' });
  await dialog.getByRole('button', { name: 'Buscar redes' }).click();
  await expect(dialog.getByRole('button', { name: 'Buscando…' })).toBeDisabled();
  await passwordField.fill('wifi-secret-123');
  await passwordField.focus();
  await passwordField.evaluate((element) => {
    element.setAttribute('data-regression-target', 'true');
    (window as any).__regressionPasswordField = element;
  });
  await page.waitForTimeout(3200);
  const passwordFieldState = await page.evaluate(() => ({
    sameNode: (window as any).__regressionPasswordField === document.querySelector('[data-regression-target="true"]'),
    connected: (window as any).__regressionPasswordField.isConnected,
    focused: document.activeElement === (window as any).__regressionPasswordField,
    value: (window as any).__regressionPasswordField.value,
  }));
  expect(passwordFieldState).toEqual({
    sameNode: true,
    connected: true,
    focused: true,
    value: 'wifi-secret-123',
  });
  await expect(dialog.getByTestId('wifi-network-list').getByRole('button')).toHaveCount(3);
  await page.waitForTimeout(3200);
  await expect(passwordField).toBeFocused();
  await dialog.getByTestId('wifi-save').click();
  await expect(page.getByTestId('wifi-connection-status')).toHaveText('Conectado');

  await dialog.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.getByTestId('device-info').click();
  const deviceInfo = page.getByTestId('device-info-dialog');
  await expect(deviceInfo).toContainText('[REDACTADA]');
  await expect(deviceInfo).not.toContainText('wifi-secret-123');
  await deviceInfo.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.getByTestId('communication-history').click();
  const history = page.getByTestId('history-dialog');
  await expect(history).toContainText('[REDACTADA]');
  await expect(history).not.toContainText('wifi-secret-123');
});

test('conecta la PWA por Wi-Fi local con IP y código de emparejamiento', async ({ page }) => {
  await page.addInitScript(() => {
    const nativeFetch = window.fetch.bind(window);
    const bootId = 'a'.repeat(32);
    (window as any).__wifiCommands = [];
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith('http://192.168.1.42/')) return nativeFetch(input, init);
      if (url.endsWith('/api/hello')) {
        return new Response(JSON.stringify({ ok: true, bootId }));
      }
      const command = JSON.parse(String(init?.body));
      (window as any).__wifiCommands.push(command.cmd);
      const replies: Record<string, unknown> = {
        ping: { ok: true, pong: true },
        claim_control: { ok: true, leaseMs: 30000 },
        get_status: {
          ok: true,
          fw: '0.0.9',
          protocol: 2,
          schemaVersion: '1.0',
          chipFamily: 'ESP32',
          boardProfileId: 'esp32-devkitc-v4',
          boardProfileStored: true,
          configLoaded: false,
          storageReady: true,
          safeMode: true,
          uptimeMs: 1000,
        },
        get_config_hash: { ok: true, configLoaded: false, configHash: null, projectConfigHash: null },
        release_control: { ok: true },
      };
      return new Response(JSON.stringify({
        ...(replies[command.cmd] ?? { ok: false, error: 'unknown_cmd' }),
        requestId: command.requestId,
      }));
    };
  });
  await page.goto('/');
  await openTool(page);
  await page.getByTestId('connect-wifi').click();
  await page.getByTestId('wifi-address').fill('192.168.1.42');
  await page.getByTestId('wifi-pairing-input').fill('0123456789abcdef0123456789abcdef');
  await page.getByTestId('wifi-connect-submit').click();
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');
  await expect(page.getByTestId('open-wifi')).toBeDisabled();
  await page.getByTestId('open-firmware').click();
  await expect(page.getByTestId('flash-firmware')).toHaveCount(0);
  await expect(page.getByTestId('firmware-screen')).toContainText('Conectá la placa por USB');
  expect(await page.evaluate(() => localStorage.getItem('aulabot.wifi-pairing-code.v1')))
    .toBe('0123456789abcdef0123456789abcdef');
  expect(await page.evaluate(() => (window as any).__wifiCommands)).toEqual([
    'ping',
    'claim_control',
    'get_status',
    'get_config_hash',
  ]);
  await page.getByTestId('connect-usb').click();
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');
});

test('actualiza el estado de conexión sin interrumpir la edición docente', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('teacher-open').click();
  const field = page.getByLabel('Fundamentación');
  await field.fill('Plan en edición');
  await field.focus();
  await field.evaluate((element) => {
    element.setAttribute('data-regression-target', 'true');
    (window as any).__regressionOfflineField = element;
  });

  await page.context().setOffline(true);
  await expect(page.getByTestId('offline-notice')).toBeVisible();
  expect(await page.evaluate(() => ({
    sameNode: (window as any).__regressionOfflineField === document.querySelector('[data-regression-target="true"]'),
    focused: document.activeElement === (window as any).__regressionOfflineField,
    value: (window as any).__regressionOfflineField.value,
  }))).toEqual({ sameNode: true, focused: true, value: 'Plan en edición' });

  await page.context().setOffline(false);
  await expect(page.getByTestId('offline-notice')).toHaveCount(0);
  await expect(field).toBeFocused();
});

test('recupera el control si el ESP32 reinicia y pierde la concesión', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  await page.evaluate(() => (window as any).__aulabot.expireVirtualControlLease());

  await expect.poll(
    () => page.evaluate(() => (window as any).__aulabot.getControlClaimCount()),
    { timeout: 15000 },
  ).toBe(2);
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');
});

test('reintenta recuperar el control después de un acuse perdido de claim_control', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  await page.evaluate(() => {
    const api = (window as any).__aulabot;
    api.expireVirtualControlLease();
    api.setManualCommandSequence('heartbeat', '', ['{"ok":false,"error":"control_lease_expired"}']);
    api.setManualCommandSequence('claim_control', '', [null, undefined]);
  });

  await expect.poll(
    () => page.evaluate(() => (window as any).__aulabot.getControlClaimCount()),
    { timeout: 15000 },
  ).toBe(3);
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');
});

test('reacciona al aviso de reinicio de la placa sin esperar timeouts', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');

  await page.evaluate(() => (window as any).__aulabot.rebootVirtual('brownout'));

  await expect(page.getByText(/se reinició por un brownout/)).toBeVisible();
  await expect.poll(
    () => page.evaluate(() => (window as any).__aulabot.getControlClaimCount()),
    { timeout: 3000 },
  ).toBe(2);
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');
});

test('deshabilita la configuración Wi-Fi si el firmware está desactualizado', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectOutdatedBoard(page);

  const wifiButton = page.getByTestId('open-wifi');
  await expect(wifiButton).toBeDisabled();
  await expect(wifiButton).toHaveAttribute('title', 'Actualizá el firmware para configurar Wi-Fi');
});

test('avisa del firmware desactualizado y permite abrir la pantalla de actualización', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectOutdatedBoard(page, undefined);

  const alert = page.getByTestId('firmware-update-alert');
  await expect(alert).toBeVisible();
  await page.getByTestId('firmware-update-alert-action').click();
  await expect(page.getByTestId('firmware-screen')).toBeVisible();
  await expect(page.getByTestId('flash-firmware')).toHaveCount(0);
  await expect(page.getByTestId('firmware-screen')).toContainText('Conectá la placa por USB');

  await page.getByTestId('dismiss-firmware-update-alert').click();
  await expect(alert).toHaveCount(0);
  await page.getByTestId('connect-usb').click();
  await connectOutdatedBoard(page, undefined);
  await expect(alert).toBeVisible();
});

test('no muestra el aviso de actualización si el perfil reportado es incompatible', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectOutdatedBoard(page, 'invalid-profile-id');

  await expect(page.getByTestId('firmware-update-alert')).toHaveCount(0);
  await page.getByTestId('open-firmware').click();
  await expect(page.getByTestId('flash-firmware')).toHaveCount(0);
});

test('no ofrece flasheo desde un transporte que no es USB', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);

  await page.getByTestId('open-firmware').click();
  await expect(page.getByTestId('firmware-screen')).toBeVisible();
  await expect(page.getByTestId('flash-firmware')).toHaveCount(0);
  await expect(page.getByTestId('firmware-screen')).toContainText('Conectá la placa por USB');
  await expect(page.getByTestId('firmware-update-alert')).toHaveCount(0);
  await expect(page.getByTestId('back-to-app')).toBeVisible();
  await expect(page.locator('.topbar')).not.toContainText('Volver a la aplicación');
  await page.getByTestId('back-to-app').click();
  await expect(page.getByRole('heading', { name: 'Mis proyectos' })).toBeVisible();
});

test('permite reflashear firmware compatible por USB', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const port = {
      readable: new ReadableStream<Uint8Array>({
        start(streamController) {
          controller = streamController;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          const request = JSON.parse(new TextDecoder().decode(chunk)) as { cmd: string; requestId: number };
          const response = request.cmd === 'ping'
            ? { ok: true, pong: true }
            : request.cmd === 'claim_control'
              ? { ok: true, leaseMs: 30000 }
              : request.cmd === 'get_status'
                ? {
                    ok: true,
                    fw: '0.0.9',
                    protocol: 2,
                    schemaVersion: '1.0',
                    chipFamily: 'ESP32',
                    boardProfileId: 'esp32-devkitc-v4',
                    boardProfileStored: true,
                    configLoaded: false,
                    storageReady: true,
                    safeMode: true,
                    uptimeMs: 1000,
                  }
                : { ok: true, configLoaded: false, configHash: null, projectConfigHash: null };
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify({
            ...response,
            requestId: request.requestId,
          })}\n`));
        },
      }),
      open: async () => {},
      setSignals: async () => {},
      addEventListener: () => {},
      close: async () => {},
    };
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: async () => port },
    });
  });

  await page.getByTestId('connect-usb').click();
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');
  await page.getByTestId('open-firmware').click();
  await expect(page.getByTestId('flash-firmware')).toHaveText('Reflashear firmware');

  let confirmationRequested = false;
  page.once('dialog', async (dialog) => {
    confirmationRequested = true;
    await dialog.dismiss();
  });
  await page.getByTestId('flash-firmware').click();

  expect(confirmationRequested).toBe(true);
  await expect(page.getByTestId('firmware-screen')).not.toContainText(
    'Conectá un ESP32 con firmware incompatible',
  );
});

test('elige el perfil del dispositivo en Firmware y requiere alinear proyectos existentes', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  page.once('dialog', async (dialog) => dialog.accept('Proyecto C3'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await expect(page.getByTestId('project-board-profile')).toHaveAttribute('data-board-profile', 'esp32-devkitc-v4');

  await connectTestBoard(page, false, 'esp32-c3-devkitm-1-v1-mini-1');
  await page.getByTestId('open-firmware').click();

  const selector = page.getByTestId('firmware-board-profile-select');
  await expect(selector).toHaveValue('esp32-c3-devkitm-1-v1-mini-1');
  await expect(page.locator('.board-pinout-preview')).toHaveAttribute('data-board-profile', 'esp32-c3-devkitm-1-v1-mini-1');
  await page.getByTestId('firmware-screen').getByRole('button', { name: 'Volver a la aplicación' }).click();
  await expect(page.getByTestId('adopt-device-profile')).toBeVisible();
  await page.getByTestId('adopt-device-profile').click();
  await expect(page.getByTestId('project-board-profile')).toHaveAttribute('data-board-profile', 'esp32-c3-devkitm-1-v1-mini-1');
});

test('crea proyectos conectados con el perfil reportado por el firmware', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page, false, 'esp32-c3-devkitm-1-v1-mini-1');
  page.once('dialog', async (dialog) => dialog.accept('Proyecto conectado'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await expect(page.getByTestId('project-board-profile')).toHaveAttribute('data-board-profile', 'esp32-c3-devkitm-1-v1-mini-1');
});

test('permite elegir el perfil de placa de un proyecto sin conectar un ESP32', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  page.once('dialog', async (dialog) => dialog.accept('Proyecto offline'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();

  const selector = page.getByTestId('project-board-profile-select');
  await expect(selector).toBeVisible();
  await selector.selectOption('esp32-c3-devkitm-1-v1-mini-1');

  await expect(selector).toHaveValue('esp32-c3-devkitm-1-v1-mini-1');
  await expect(page.getByTestId('project-board-profile')).toHaveAttribute(
    'data-board-profile',
    'esp32-c3-devkitm-1-v1-mini-1',
  );
  await expect(page.locator('.circuit-canvas')).toHaveAttribute(
    'data-board-profile',
    'esp32-c3-devkitm-1-v1-mini-1',
  );
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');

  await page.getByRole('button', { name: /Biblioteca/ }).click();
  page.once('dialog', async (dialog) => dialog.accept('Segundo proyecto offline'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await expect(page.getByTestId('project-board-profile')).toHaveAttribute(
    'data-board-profile',
    'esp32-c3-devkitm-1-v1-mini-1',
  );
});

test('anima el robot de la pantalla principal y respeta movimiento reducido', async ({ page }) => {
  await page.goto('/');
  const robot = page.locator('.hero-art');

  await expect(robot).toHaveCSS('animation-name', 'hero-robot-motion');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(robot).toHaveCSS('animation-name', 'none');
});

test('muestra mensaje amigable al desenchufar el cable', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    const w = window as any;
    const t = new w.__aulabot.VirtualSerialTransport();
    w.__unplug = () => t.unplug();
    return w.__aulabot.useVirtual(t);
  });
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');
  await page.evaluate(() => (window as any).__unplug());
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');
});

test('cancelar el selector de dispositivo mantiene el estado desconectado', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: () => Promise.reject(new DOMException('User cancelled', 'NotFoundError')),
      },
    });
  });

  await page.getByTestId('connect-usb').click();

  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');
  await expect(page.getByTestId('status')).not.toHaveClass(/error/);
  await expect(page.getByTestId('connect-usb')).toHaveAttribute('aria-label', 'Conectar');
  await expect(page.getByText(/No se pudo conectar/)).toHaveCount(0);
});

test('libera el puerto USB perdido antes de permitir reconectar', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    const w = window as any;
    const device = w.__aulabot.createVirtualDevice();
    let isOpen = false;
    let openCount = 0;
    let closeCount = 0;
    let readable: ReadableStream<Uint8Array>;
    let writable: WritableStream<Uint8Array>;
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const disconnectHandlers: Array<(event: Event) => void> = [];
    const port: any = {
      get readable() { return readable; },
      get writable() { return writable; },
      async open() {
        if (isOpen) throw new DOMException('The port is already open.', 'NetworkError');
        isOpen = true;
        openCount += 1;
        readable = new ReadableStream<Uint8Array>({
          start(streamController) {
            controller = streamController;
          },
        });
        writable = new WritableStream<Uint8Array>({
          async write(chunk) {
            const line = new TextDecoder().decode(chunk).trim();
            const request = JSON.parse(line) as { requestId: number };
            const result = await device(line);
            for (const response of Array.isArray(result) ? result : [result]) {
              if (typeof response === 'string') {
                let correlatedResponse = response;
                try {
                  const message = JSON.parse(response) as Record<string, unknown>;
                  if (!('event' in message) && !('requestId' in message)) {
                    correlatedResponse = JSON.stringify({ ...message, requestId: request.requestId });
                  }
                } catch {
                  correlatedResponse = response;
                }
                controller!.enqueue(new TextEncoder().encode(`${correlatedResponse}\n`));
              }
            }
          },
        });
      },
      async setSignals() {},
      addEventListener(type: string, handler: (event: Event) => void) {
        if (type === 'disconnect') disconnectHandlers.push(handler);
      },
      async close() {
        if (readable.locked || writable.locked) throw new Error('port_still_locked');
        isOpen = false;
        closeCount += 1;
      },
    };
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: async () => port },
    });
    w.__loseUsbDevice = () => {
      device.expireControlLease();
      disconnectHandlers.forEach((handler) => handler(new Event('disconnect')));
    };
    w.__usbPortStats = () => ({ openCount, closeCount });
  });

  await page.getByTestId('connect-usb').click();
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');
  await page.evaluate(() => (window as any).__loseUsbDevice());
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');

  await page.getByTestId('connect-usb').click();
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');
  expect(await page.evaluate(() => (window as any).__usbPortStats()))
    .toEqual({ openCount: 2, closeCount: 1 });
  await page.getByTestId('connect-usb').click();
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');
});

test('espera la respuesta al ping USB mientras termina el arranque de la placa', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const port = {
      readable: new ReadableStream<Uint8Array>({
        start(streamController) {
          controller = streamController;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          const request = JSON.parse(new TextDecoder().decode(chunk)) as { cmd: string; requestId: number };
          if (request.cmd === 'ping') {
            controller.enqueue(new TextEncoder().encode('ets boot log\r\n'));
            setTimeout(() => {
              controller.enqueue(new TextEncoder().encode(`${JSON.stringify({
                ok: true,
                pong: true,
                requestId: request.requestId,
              })}\r\n`));
            }, 2200);
            return;
          }
          const response = request.cmd === 'claim_control'
            ? { ok: true, leaseMs: 30000 }
            : request.cmd === 'get_status'
              ? {
                  ok: true,
                  fw: '0.0.9',
                  protocol: 2,
                  schemaVersion: '1.0',
                  chipFamily: 'ESP32',
                  boardProfileId: 'esp32-devkitc-v4',
                  boardProfileStored: true,
                  configLoaded: false,
                  storageReady: true,
                  safeMode: true,
                  uptimeMs: 1000,
                }
              : { ok: true, configLoaded: false, configHash: null, projectConfigHash: null };
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify({
            ...response,
            requestId: request.requestId,
          })}\r\n`));
        },
      }),
      open: async () => {},
      setSignals: async () => {},
      addEventListener: () => {},
      close: async () => {},
    };
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: async () => port },
    });
  });

  await page.getByTestId('connect-usb').click();

  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado', { timeout: 7000 });
});

test('reintenta el ping USB si la placa se reinicia mientras responde', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    let pingAttempts = 0;
    const port = {
      readable: new ReadableStream<Uint8Array>({
        start(streamController) {
          controller = streamController;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          const request = JSON.parse(new TextDecoder().decode(chunk)) as { cmd: string; requestId: number };
          if (request.cmd === 'ping' && ++pingAttempts === 1) {
            controller.enqueue(new TextEncoder().encode('E BOD: Brownout detector was triggered\n'));
            return;
          }
          const response = request.cmd === 'ping'
            ? { ok: true, pong: true }
            : request.cmd === 'claim_control'
              ? { ok: true, leaseMs: 30000 }
              : request.cmd === 'get_status'
                ? {
                    ok: true,
                    fw: '0.0.9',
                    protocol: 2,
                    schemaVersion: '1.0',
                    chipFamily: 'ESP32',
                    boardProfileId: 'esp32-devkitc-v4',
                    boardProfileStored: true,
                    configLoaded: false,
                    storageReady: true,
                    safeMode: true,
                    uptimeMs: 1000,
                  }
                : { ok: true, configLoaded: false, configHash: null, projectConfigHash: null };
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify({
            ...response,
            requestId: request.requestId,
          })}\n`));
        },
      }),
      open: async () => {},
      setSignals: async () => {},
      addEventListener: () => {},
      close: async () => {},
    };
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: async () => port },
    });
    (window as any).__startupPingAttempts = () => pingAttempts;
  });

  await page.getByTestId('connect-usb').click();

  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado', { timeout: 12000 });
  expect(await page.evaluate(() => (window as any).__startupPingAttempts())).toBe(2);
});

test('explica un ciclo de reinicios por brownout en lugar de informar solo un timeout (issue #34)', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    const bootLog = [
      ' E BD: Brownout detector was triggered',
      'ets Jul 29 2019 12:21:46',
      'rst:0x3 (SW_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)',
      'entry 0x4008059c',
      ' {"event":"boot"}',
    ];
    const port = {
      readable: new ReadableStream<Uint8Array>({
        start(streamController) {
          controller = streamController;
          setInterval(() => {
            controller.enqueue(new TextEncoder().encode(`${bootLog.join('\r\n')}\r\n`));
          }, 850);
        },
      }),
      writable: new WritableStream<Uint8Array>({ write() {} }),
      open: async () => {},
      setSignals: async () => {},
      addEventListener: () => {},
      close: async () => {},
    };
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: async () => port },
    });
  });

  await page.getByTestId('connect-usb').click();

  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Error de conexión', { timeout: 30_000 });
  const problem = page.getByTestId('connection-problem');
  await expect(problem).toContainText('La placa se reinicia continuamente');
  await expect(problem).toContainText('brownout');
  await expect(problem).toContainText('sin versión ni protección de brownout');
  await expect(problem).toContainText('actualizá el firmware desde la pantalla Firmware a AulaBot 0.0.9');
  await page.getByTestId('device-info').click();
  await expect(page.getByTestId('device-info-dialog')).toContainText('se reinicia continuamente');
});

test('avisa que el puerto tiene otro firmware en lugar de informar solo un timeout (issue #36)', async ({ page }) => {
  test.setTimeout(30_000);
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    const esphomeLog = [
      "[D][wifi:606]: - 'Red del aula' (2A:9E:FC:08:33:C2)",
      "[I][wifi:329]: Connecting to 'Red del aula'",
      '[C][api:205]: Server:',
      '  Address: dispositivo.local:6053',
    ];
    const port = {
      readable: new ReadableStream<Uint8Array>({
        start(controller) {
          setInterval(() => controller.enqueue(new TextEncoder().encode(`${esphomeLog.join('\r\n')}\r\n`)), 400);
        },
      }),
      writable: new WritableStream<Uint8Array>({ write() {} }),
      open: async () => {},
      setSignals: async () => {},
      addEventListener: () => {},
      close: async () => {},
    };
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: async () => port },
    });
  });

  await page.getByTestId('connect-usb').click();

  const problem = page.getByTestId('connection-problem');
  await expect(problem).toContainText('tiene firmware ESPHome', { timeout: 15_000 });
  await expect(problem).toContainText('Elegí el puerto correcto');
});

test('explica cómo resolver un ping sin respuesta del firmware', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(async () => {
    const w = window as any;
    const silentBoard = new w.__aulabot.VirtualSerialTransport(() => null);
    await w.__aulabot.useVirtual(silentBoard);
  });
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Error de conexión');
  await page.getByTestId('device-info').click();
  await expect(page.getByTestId('device-info-dialog')).toContainText('timeout');
});

test('avisa de un brownout si se pierde el acuse de una orden USB', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    let controller: ReadableStreamDefaultController<Uint8Array>;
    let droppedActuatorResponse = false;
    const device = (window as any).__aulabot.createVirtualDevice();
    const port = {
      readable: new ReadableStream<Uint8Array>({
        start(streamController) {
          controller = streamController;
        },
      }),
      writable: new WritableStream<Uint8Array>({
        async write(chunk) {
          const line = new TextDecoder().decode(chunk);
          const request = JSON.parse(line) as { cmd: string; id?: string };
          const response = await device(line);
          if (request.cmd === 'set_actuator_state' && request.id === 'led' && !droppedActuatorResponse) {
            droppedActuatorResponse = true;
            controller.enqueue(new TextEncoder().encode('E BOD: Brownout detector was triggered\n'));
            return;
          }
          for (const responseLine of Array.isArray(response) ? response : [response]) {
            if (typeof responseLine !== 'string') continue;
            let correlatedResponse = responseLine;
            try {
              const message = JSON.parse(responseLine) as Record<string, unknown>;
              if (!('event' in message) && !('requestId' in message)) {
                correlatedResponse = JSON.stringify({ ...message, requestId: request.requestId });
              }
            } catch {
              correlatedResponse = responseLine;
            }
            controller.enqueue(new TextEncoder().encode(`${correlatedResponse}\n`));
          }
        },
      }),
      open: async () => {},
      setSignals: async () => {},
      addEventListener: () => {},
      close: async () => {},
    };
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { requestPort: async () => port },
    });
  });

  await page.getByTestId('connect-usb').click();
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Conectado');
  page.once('dialog', async (dialog) => dialog.accept('LED con brownout'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await page.getByRole('button', { name: '＋ LED' }).click();
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  const ledSwitch = page.getByTestId('led-state-switch-led');
  await ledSwitch.click();
  await expect(page.getByText(/El ESP32 informó un brownout/)).toBeVisible({ timeout: 8000 });
  await expect(ledSwitch).toBeEnabled();
});

test('guarda un proyecto, permite gestionarlo desde la biblioteca y conserva sus cambios', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  page.once('dialog', async (dialog) => dialog.accept('Botón y LED'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();

  await expect(page.getByRole('heading', { name: 'Botón y LED' })).toBeVisible();
  await addButtonAndLed(page);
  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await page.locator('.project-menu summary').click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Exportar JSON' }).click();
  const projectDownload = await downloadPromise;
  expect(projectDownload.suggestedFilename()).toMatch(/\.json$/);
  const projectPath = await projectDownload.path();
  expect(projectPath).not.toBeNull();
  const exportedProject = JSON.parse(await readFile(projectPath!, 'utf8'));
  expect(exportedProject.ownerProfileId).toBeUndefined();

  await page.locator('.project-menu summary').click();
  page.once('dialog', async (dialog) => dialog.accept('Proyecto renombrado'));
  await page.getByRole('menuitem', { name: 'Cambiar nombre' }).click();
  await expect(page.getByRole('heading', { name: 'Proyecto renombrado' })).toBeVisible();
  await page.getByRole('button', { name: 'Abrir proyecto' }).click();
  await expect(page.getByRole('heading', { name: 'Proyecto renombrado' })).toBeVisible();
  await expect(page.getByLabel('Nombre del dispositivo')).toHaveValue('Botón y LED');
  await page.reload();
  await openTool(page);
  await page.getByRole('button', { name: 'Abrir proyecto' }).click();
  await expect(page.getByRole('heading', { name: 'Proyecto renombrado' })).toBeVisible();
  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await page.locator('.project-menu summary').click();
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByRole('menuitem', { name: 'Eliminar' }).click();
  await expect(page.getByRole('heading', { name: 'Proyecto renombrado' })).toHaveCount(0);
});

test('separa proyectos por perfil local y permite editar el perfil con una imagen propia', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(async () => {
    const w = window as any;
    const device = w.__aulabot.createVirtualDevice();
    const commands: string[] = [];
    const transport = new w.__aulabot.VirtualSerialTransport(async (line: string) => {
      commands.push(JSON.parse(line).cmd);
      return device(line);
    });
    w.__profileSwitchCommands = commands;
    await w.__aulabot.useVirtual(transport);
  });
  await expect(page.getByTestId('profile-menu')).toContainText('Anónimo');
  await expect(page.getByTestId('profile-menu')).toHaveAttribute('data-clarity-mask', 'true');
  page.once('dialog', async (dialog) => dialog.accept('Proyecto anónimo'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await page.getByRole('button', { name: 'Biblioteca' }).click();

  const commandCountBeforeSwitch = await page.evaluate(() => (window as any).__profileSwitchCommands.length);
  await page.getByTestId('profile-menu').click();
  await expect(page.getByTestId('profile-dialog')).toHaveAttribute('data-clarity-mask', 'true');
  await page.getByRole('button', { name: '＋ Crear perfil' }).click();
  await page.getByTestId('profile-name').fill('Alma');
  await page.getByTestId('profile-form').getByRole('button', { name: 'Crear perfil', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__profileSwitchCommands.length))
    .toBe(commandCountBeforeSwitch);
  await expect(page.getByTestId('profile-menu')).toContainText('Alma');
  await expect(page.locator('.empty-state')).toBeVisible();

  page.once('dialog', async (dialog) => dialog.accept('Proyecto de Alma'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await expect(page.getByRole('heading', { name: 'Proyecto de Alma' })).toBeVisible();

  await page.getByTestId('profile-menu').click();
  await page.locator('.profile-choice').filter({ hasText: 'Anónimo' }).click();
  await expect(page.getByRole('heading', { name: 'Proyecto anónimo' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Proyecto de Alma' })).toHaveCount(0);

  await page.getByTestId('profile-menu').click();
  await page.locator('.profile-choice').filter({ hasText: 'Alma' }).click();
  await page.getByTestId('profile-menu').click();
  await page.getByRole('button', { name: 'Editar este perfil' }).click();
  await expect(page.locator('.profile-avatar-choice')).toHaveCount(10);
  await page.locator('[data-avatar-id="robot-03"]').click();
  await page.getByTestId('profile-name').fill('Alma R.');
  await page.locator('#profile-image-file').setInputFiles({
    name: 'avatar.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGPQqNgHRAwQCgAj/gV50lUz6gAAAABJRU5ErkJggg==',
      'base64',
    ),
  });
  await expect(page.locator('.profile-preview-image')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await page.getByTestId('profile-form').getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page.getByTestId('profile-menu')).toContainText('Alma R.');
  await expect(page.getByRole('heading', { name: 'Proyecto de Alma' })).toBeVisible();

  await page.reload();
  await openTool(page);
  await expect(page.getByTestId('profile-menu')).toContainText('Alma R.');
  await expect(page.getByRole('heading', { name: 'Proyecto de Alma' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Proyecto anónimo' })).toHaveCount(0);
  await page.getByTestId('profile-menu').click();
  await page.getByRole('button', { name: 'Editar este perfil' }).click();
  await expect(page.locator('.profile-preview-image')).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await page.getByRole('button', { name: 'Cerrar' }).click();
});

test('permite arrastrar componentes al tablero y conserva su ubicación', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  page.once('dialog', async (dialog) => dialog.accept('Tablero arrastrable'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();

  const canvas = page.locator('.circuit-canvas');
  await page.locator('[data-component-palette="button"]').dragTo(canvas, { targetPosition: { x: 180, y: 190 } });
  await expect(page.locator('[data-testid="component-button"]')).toBeVisible();
  await page.getByRole('button', { name: '＋ LED' }).click();
  const button = page.locator('[data-circuit-component="button"]');
  const originalPosition = await button.getAttribute('transform');
  await button.dragTo(canvas, { targetPosition: { x: 260, y: 250 } });
  const movedPosition = await button.getAttribute('transform');
  expect(movedPosition).not.toBe(originalPosition);

  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await page.reload();
  await openTool(page);
  await page.getByRole('button', { name: 'Abrir proyecto' }).click();
  await expect(page.locator('[data-circuit-component="button"]')).toHaveAttribute('transform', movedPosition!);
});

test('ajusta el diagrama al móvil y ofrece conexiones GPIO validadas', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  page.once('dialog', async (dialog) => dialog.accept('Circuito móvil'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  await page.setViewportSize({ width: 390, height: 844 });

  const canvas = page.locator('.circuit-canvas');
  await page.getByTestId('circuit-zoom-in').click();
  await expect(page.getByTestId('circuit-zoom-level')).toHaveText('115%');
  await page.getByTestId('circuit-fit-to-width').click();
  await expect(canvas).toHaveAttribute('style', /min-width:\s*0/);

  const connections = page.getByTestId('mobile-pin-connections');
  await expect(connections).toBeVisible();
  const buttonPin = connections.locator('[data-circuit-pin-peripheral="button"][data-circuit-pin-name="signal"]');
  await expect(buttonPin).toHaveValue('26');
  await expect(buttonPin.locator('option[value="6"]')).toHaveCount(0);
  await expect(buttonPin.locator('option[value="25"]')).toBeDisabled();
  await buttonPin.selectOption('27');
  await expect(page.locator('[data-circuit-wire="button"]')).toHaveAttribute('data-pin', '27');
});

test('edita reglas, condiciones AND y acciones ordenadas con RTTTL validado', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  page.once('dialog', async (dialog) => dialog.accept('Editor de reglas'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  await page.getByRole('button', { name: '＋ DHT11' }).click();
  await page.getByRole('button', { name: '＋ Servo SG90' }).click();
  await page.getByRole('button', { name: '＋ Zumbador pasivo' }).click();
  await page.evaluate(() => {
    const projects = JSON.parse(localStorage.getItem('aulabot.projects.v1') ?? '[]');
    projects[0].config.peripherals.push({
      id: 'pasivo',
      name: 'Zumbador RTTTL',
      type: 'passive_buzzer',
      role: 'actuator',
      pins: { signal: 14 },
      config: {},
    });
    localStorage.setItem('aulabot.projects.v1', JSON.stringify(projects));
  });
  await page.reload();
  await openTool(page);
  await page.getByRole('button', { name: 'Abrir proyecto' }).click();
  await page.getByRole('button', { name: 'Automatizaciones', exact: true }).click();

  await page.getByText('Crear una regla avanzada').click();
  await page.getByRole('button', { name: 'Agregar regla' }).click();
  const rule = page.locator('[data-testid^="automation-card-"]');
  await expect(rule).toHaveCount(1);
  await rule.getByLabel('Nombre de la regla 1').fill('Al subir la temperatura');
  await rule.getByLabel('Regla 1: sensor de inicio').selectOption('dht');
  await rule.getByLabel('Medición').selectOption('humidityPct');
  await expect(rule.getByLabel('Lectura: valor')).toHaveValue('25');

  await rule.getByRole('button', { name: 'Agregar condición AND' }).click();
  const condition = rule.locator('[data-testid="automation-condition-0-0"]');
  await condition.getByLabel('Condición 1: sensor').selectOption('dht');
  await condition.getByLabel('Medición').selectOption('temperatureC');
  await expect(condition.getByLabel('Comparación: valor')).toHaveValue('25');

  await rule.getByRole('button', { name: 'Agregar melodía RTTTL' }).click();
  const melody = rule.getByLabel('Acción 2: melodía RTTTL');
  await melody.fill('no es RTTTL');
  await expect(rule.getByRole('alert')).toContainText('Formato RTTTL inválido');
  await expect(melody).toHaveAttribute('aria-invalid', 'true');
  await melody.fill('Aula:d=4,o=5,b=120:c,p,g');
  await expect(rule.getByRole('alert')).toHaveCount(0);

  await rule.getByRole('button', { name: 'Agregar zumbador activo' }).click();
  await expect(rule.getByLabel('Acción 3: duración del zumbador en milisegundos')).toHaveValue('1000');
  await rule.getByRole('button', { name: 'Agregar espera' }).click();
  await expect(rule.locator('[data-testid^="automation-action-"]')).toHaveCount(4);
  await rule.getByLabel('Acción 4: duración de espera en milisegundos').fill('150');
  await rule.getByRole('button', { name: 'Subir acción 4' }).click();
  await expect(rule.locator('[data-testid="automation-action-0-2"] select[data-automation-field="action-type"]')).toHaveValue('delay');
  await expect(rule.locator('[data-testid="automation-action-0-3"] select[data-automation-field="action-type"]')).toHaveValue('set_buzzer');
  await rule.getByLabel('Acción 4: duración del zumbador en milisegundos').fill('3200');

  await page.getByRole('button', { name: 'Agregar regla' }).click();
  await expect(page.locator('[data-testid^="automation-card-"]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Quitar regla 2' }).click();
  await expect(page.locator('[data-testid^="automation-card-"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Quitar regla 1' }).click();
  await expect(page.locator('[data-testid^="automation-card-"]')).toHaveCount(0);
});

test('ofrece una receta simple solo cuando se elige y conserva el editor avanzado', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  page.once('dialog', async (dialog) => dialog.accept('Regla sencilla'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  await page.getByTestId('project-guidance').getByRole('button', { name: 'Explorar una regla opcional' }).click();

  await expect(page.getByTestId('simple-automation-starter')).toBeVisible();
  await expect(page.locator('[data-testid^="automation-card-"]')).toHaveCount(0);
  await page.getByTestId('create-simple-automation').click();

  const simpleRule = page.getByTestId('simple-automation-summary');
  await expect(simpleRule).toContainText('Cuando presionás Botón, alternar LED');
  await expect(page.getByTestId('simple-rule-advanced')).toBeVisible();
  await expect(page.locator('[data-testid^="automation-card-"]')).toBeHidden();
  await page.getByText('Editar opciones avanzadas de esta regla').click();
  await expect(page.locator('[data-testid^="automation-card-"]')).toHaveCount(1);
});

test('sincroniza un proyecto con el dispositivo de prueba y separa enviar de iniciar', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  const wifiConfig = await page.evaluate(async () => {
    const response = await (window as any).__aulabot.configureVirtualWifi();
    return JSON.parse(response);
  });
  expect(wifiConfig.ok).toBe(true);
  expect(wifiConfig.configHash).not.toBe(wifiConfig.projectConfigHash);
  page.once('dialog', async (dialog) => dialog.accept('Prueba de placa'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  await page.getByRole('button', { name: 'Automatizaciones', exact: true }).click();
  await page.getByTestId('create-simple-automation').click();
  await page.getByRole('button', { name: 'Circuito', exact: true }).click();
  await expect(page.getByTestId('flash-firmware')).toHaveCount(0);

  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();
  await expect(page.getByText(/Las automatizaciones quedaron pausadas/)).toBeVisible();

  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await expect(page.getByTestId('loaded-project')).toHaveCount(1);
  await page.evaluate(() => {
    const key = 'aulabot.projects.v1';
    const projects = JSON.parse(localStorage.getItem(key) ?? '[]');
    projects.push({
      ...projects[0],
      projectId: crypto.randomUUID(),
      projectName: 'Copia con configuración idéntica',
    });
    localStorage.setItem(key, JSON.stringify(projects));
  });
  await page.getByRole('button', { name: 'Abrir proyecto' }).first().click();
  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await expect(page.getByTestId('loaded-project')).toHaveCount(2);
  await expect(page.getByTestId('download-esp-project')).toHaveCount(0);
  await page.getByRole('button', { name: 'Abrir proyecto' }).first().click();

  await page.getByTestId('device-info').click();
  const deviceInfo = page.getByTestId('device-info-dialog');
  await expect(deviceInfo).toContainText('Firmware');
  await expect(deviceInfo).toContainText('0.0.9');
  await expect(deviceInfo.locator('.config-json')).toContainText('"schemaVersion": "1.0"');
  await deviceInfo.getByRole('button', { name: 'Cerrar', exact: true }).click();

  await page.getByRole('button', { name: 'Iniciar automatizaciones' }).click();
  await expect(page.getByText('Automatizaciones iniciadas; las lecturas están activas en la placa.')).toBeVisible();
  await expect(page.getByTestId('led-state-switch-led')).toBeDisabled();
  await page.evaluate(() => (window as any).__aulabot.setButtonPressed(true));
  await expect(page.locator('[data-testid="component-button"]')).toHaveAttribute('data-pressed', 'true');
  await expect(page.locator('[data-testid="component-led"]')).toHaveAttribute('data-on', 'true');
  await page.evaluate(() => (window as any).__aulabot.setButtonPressed(false));
  await expect(page.locator('[data-testid="component-button"]')).toHaveAttribute('data-pressed', 'false');
  await page.getByRole('button', { name: 'Pausar automatizaciones' }).click();
  await expect(page.getByText('Automatizaciones pausadas; las lecturas continúan en la placa.')).toBeVisible();
  await expect(page.getByTestId('led-state-switch-led')).toBeEnabled();
  await page.getByTestId('led-state-switch-led').click();
  await expect(page.getByTestId('led-state-switch-led')).toHaveAttribute('aria-checked', 'true');
});

test('descarga a la biblioteca una configuración del ESP32 sin coincidencia local', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Proyecto recuperado'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);

  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();
  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await expect(page.getByTestId('loaded-project')).toHaveCount(1);

  await page.evaluate(() => localStorage.removeItem('aulabot.projects.v1'));
  await page.getByRole('button', { name: 'Abrir proyecto' }).click();
  const cloneCard = page.getByTestId('download-esp-project-card');
  await expect(cloneCard).toBeVisible();
  const projectCardSize = await page.locator('.project-card').first().evaluate((element) => {
    const { width, height } = element.getBoundingClientRect();
    return { width, height };
  });
  const cloneCardSize = await cloneCard.evaluate((element) => {
    const { width, height } = element.getBoundingClientRect();
    return { width, height };
  });
  expect(cloneCardSize).toEqual(projectCardSize);
  await cloneCard.getByRole('button', { name: 'Descargar del ESP32' }).click();

  await expect(page.getByRole('heading', { name: 'Proyecto recuperado' })).toBeVisible();
  await expect(page.getByTestId('loaded-project')).toHaveCount(1);
  await expect(page.getByTestId('download-esp-project')).toHaveCount(0);
  await expect(page.getByText('Se descargó “Proyecto recuperado” desde el ESP32.')).toBeVisible();
});

test('ofrece clonar el proyecto del ESP32 cuando la biblioteca está vacía', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Clon desde placa'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);

  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();
  await page.getByRole('button', { name: 'Biblioteca' }).click();
  await page.evaluate(() => localStorage.removeItem('aulabot.projects.v1'));
  await page.getByRole('button', { name: 'Abrir proyecto' }).click();
  const cloneCard = page.getByTestId('download-esp-project-card');
  await expect(cloneCard).toBeVisible();
  await expect(page.locator('.project-card:not(.project-card-clone)')).toHaveCount(0);
  await expect(cloneCard).toHaveClass(/project-card-clone/);
  await cloneCard.getByRole('button', { name: 'Descargar del ESP32' }).click();
  await expect(page.getByRole('heading', { name: 'Clon desde placa' })).toBeVisible();
  await expect(page.getByTestId('loaded-project')).toHaveCount(1);
});

test('permite sincronizar un circuito sin automatización y muestra los componentes en vivo', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Prueba individual'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  await expect(page.locator('.esp-module-shield')).toBeVisible();
  await expect(page.locator('.esp-usb-port')).toBeVisible();
  await expect(page.locator('[data-testid="component-button"] .button-switch-base')).toBeVisible();
  await expect(page.locator('[data-testid="component-led"] .led-lens')).toBeVisible();
  await expect(page.locator('[data-circuit-wire="button"]')).toHaveAttribute('data-pin', '26');
  await expect(page.locator('[data-circuit-wire="led"]')).toHaveAttribute('data-pin', '25');
  await page.locator('[data-wire-from="button"]').click();
  await expect(page.locator('[data-gpio="6"]')).toHaveAttribute('aria-disabled', 'true');
  await page.locator('[data-gpio="27"]').click();
  await expect(page.locator('[data-circuit-wire="button"]')).toHaveAttribute('data-pin', '27');
  await page.locator('[data-wire-from="led"]').click();
  await expect(page.locator('[data-gpio="34"]')).toHaveAttribute('aria-disabled', 'true');
  await page.locator('[data-gpio="27"]').click();
  await expect(page.getByText('GPIO27 ya está conectado a otro componente.')).toBeVisible();
  await expect(page.locator('[data-circuit-wire="led"]')).toHaveAttribute('data-pin', '25');
  await expect(page.getByTestId('led-set-on-led')).toBeDisabled();
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();
  await expect(page.getByTestId('automation-toggle')).toBeEnabled();
  await expect(page.getByTestId('automation-toggle')).toContainText('Iniciar circuito');
  await expect(page.getByRole('button', { name: 'Probar' })).toHaveCount(0);
  const ledSwitch = page.getByTestId('led-state-switch-led');
  await expect(ledSwitch).toBeEnabled();
  await expect(ledSwitch).toHaveAttribute('aria-checked', 'false');
  await ledSwitch.click();
  await expect(ledSwitch).toHaveAttribute('aria-checked', 'true');
  await ledSwitch.click();
  await expect(ledSwitch).toHaveAttribute('aria-checked', 'false');
  await page.evaluate(() => (window as any).__aulabot.setButtonPressed(true));
  await expect(page.locator('[data-testid="component-button"]')).toHaveAttribute('data-pressed', 'true');
  await expect(page.locator('[data-testid="component-led"]')).toHaveAttribute('data-on', 'false');
});

test('actualiza lecturas seriales sin reemplazar el formulario de pines enfocado', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Lecturas sin parpadeo'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  const pinPicker = page.getByTestId('mobile-pin-picker-button-signal');
  await pinPicker.focus();
  await pinPicker.evaluate((element) => {
    element.setAttribute('data-regression-target', 'true');
    (window as any).__regressionPinPicker = element;
  });
  await page.evaluate(() => {
    (window as any).__aulabot.setButtonPressed(true);
    (window as any).__aulabot.emitTestSensorEvent({ button: true });
  });

  await expect(page.getByTestId('component-button')).toHaveAttribute('data-pressed', 'true');
  await page.evaluate(() => {
    (window as any).__aulabot.setButtonPressed(false);
  });
  await expect(page.getByTestId('component-button')).toHaveAttribute('data-pressed', 'false');
  const result = await page.evaluate(() => ({
    sameNode: (window as any).__regressionPinPicker === document.querySelector('[data-regression-target="true"]'),
    connected: (window as any).__regressionPinPicker.isConnected,
    focused: document.activeElement === (window as any).__regressionPinPicker,
    value: (window as any).__regressionPinPicker.value,
  }));
  expect(result).toEqual({ sameNode: true, connected: true, focused: true, value: '26' });
});

test('lee sensores y permite controlar actuadores en pausa', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Periféricos ampliados'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  for (const [label, component] of [
    ['＋ HC-SR04', 'ultrasonic'],
    ['＋ Potenciómetro', 'potentiometer'],
    ['＋ Fotoresistencia', 'photoresistor'],
    ['＋ DHT11', 'dht'],
    ['＋ Servo SG90', 'servo'],
    ['＋ Zumbador pasivo', 'buzzer'],
  ]) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator(`[data-testid="component-${component}"]`)).toBeVisible();
  }

  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();
  const servoSlider = page.getByTestId('servo-angle-servo');
  await expect(servoSlider).toBeEnabled();
  await servoSlider.evaluate((element: HTMLInputElement) => {
    element.value = '135';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByTestId('component-widget-servo')).toContainText('Ángulo 135°');
  const servoPinPicker = page.getByTestId('mobile-pin-picker-servo-signal');
  await servoSlider.focus();
  await servoPinPicker.focus();
  await expect(servoPinPicker).toBeFocused();
  await page.getByTestId('buzzer-test-buzzer').click();
  await expect(page.getByText('Señal breve enviada a Zumbador pasivo.')).toBeVisible();

  await expect(page.locator('[data-testid="component-ultrasonic"] .component-state')).toContainText('24.5 cm');
  await expect(page.locator('[data-testid="component-potentiometer"] .component-state')).toContainText('RAW 2048');
  await expect(page.locator('[data-testid="component-photoresistor"] .component-state')).toContainText('RAW 2048');
  await expect(page.locator('[data-testid="component-dht"] .component-state')).toContainText('22 °C · 45 %RH');
  await expect(page.getByTestId('automation-toggle')).toContainText('Iniciar circuito');
  await page.getByTestId('automation-toggle').click();
  await expect(page.getByTestId('automation-toggle')).toContainText('Pausar circuito');
  await expect(servoSlider).toBeDisabled();
  await expect(page.locator('[data-testid="component-ultrasonic"] .component-state')).toContainText('24.5 cm');
  await page.getByTestId('automation-toggle').click();
  await expect(page.getByTestId('automation-toggle')).toContainText('Iniciar circuito');
});

test('muestra errores de sondeo sin reemplazar el formulario de pines enfocado', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Error de lectura'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  const pinPicker = page.getByTestId('mobile-pin-picker-button-signal');
  await pinPicker.focus();
  await pinPicker.evaluate((element) => {
    element.setAttribute('data-regression-target', 'true');
    (window as any).__regressionSensorErrorField = element;
  });
  await page.evaluate(() => (window as any).__aulabot.setRuntimeReadsFailing(true));
  await expect(page.getByTestId('sensor-polling-status')).toContainText('Se detuvo la lectura automática');
  expect(await page.evaluate(() => ({
    sameNode: (window as any).__regressionSensorErrorField === document.querySelector('[data-regression-target="true"]'),
    focused: document.activeElement === (window as any).__regressionSensorErrorField,
    value: (window as any).__regressionSensorErrorField.value,
  }))).toEqual({ sameNode: true, focused: true, value: '26' });
});

test('descarga diagnósticos tras un error e incluye comunicación reciente', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page, false, undefined, true);
  page.once('dialog', async (dialog) => dialog.accept('Servo con error'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await page.getByRole('button', { name: '＋ Servo SG90', exact: true }).click();
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  const servoSlider = page.getByTestId('servo-angle-servo');
  await servoSlider.evaluate((element: HTMLInputElement) => {
    element.value = '135';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByText('No se pudo mover el servo (busy).')).toBeVisible();
  await expect(page.getByTestId('download-diagnostics')).toHaveCount(0);
  await expect(
    page.getByText(/Al pulsar «Reportar error», se descargará el informe JSON y se abrirá GitHub/),
  ).toBeVisible();

  const reportPopupPromise = page.waitForEvent('popup');
  const reportDownloadPromise = page.waitForEvent('download');
  await page.context().route('https://github.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '' }),
  );
  await page.getByTestId('report-diagnostics').click();
  const reportPopup = await reportPopupPromise;
  const reportDownload = await reportDownloadPromise;
  const issueUrl = new URL(reportPopup.url());
  expect(issueUrl.pathname).toBe('/PunteriaCero/AulaBot/issues/new');
  expect(issueUrl.searchParams.get('labels')).toBe('bug');
  expect(issueUrl.searchParams.get('body')).toContain('busy');
  expect(issueUrl.searchParams.get('body')).toContain('Adjunta ese archivo');
  expect(reportDownload.suggestedFilename()).toMatch(/^aulabot-diagnostico-.*\.json$/);
  await reportPopup.close();
  await page.context().unroute('https://github.com/**');

  const downloadPath = await reportDownload.path();
  expect(downloadPath).not.toBeNull();
  const diagnostics = JSON.parse(await readFile(downloadPath!, 'utf8'));

  expect(diagnostics.format).toBe('aulabot-diagnostic-bundle');
  expect(diagnostics.browserLogs.some((entry: { message: string }) => entry.message.includes('busy'))).toBe(true);
  expect(diagnostics.communicationHistory.some((entry: { message: string }) =>
    entry.message.includes('"cmd":"set_actuator_state"'))).toBe(true);
  expect(diagnostics.communicationHistory.some((entry: { message: string }) =>
    entry.message.includes('"error":"busy"'))).toBe(true);
});

test('recupera el control del servo cuando el firmware responde busy', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page, false, undefined, false, true);
  page.once('dialog', async (dialog) => dialog.accept('Servo recuperable'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await page.getByRole('button', { name: '＋ Servo SG90', exact: true }).click();
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  await page.getByTestId('servo-angle-servo').evaluate((element: HTMLInputElement) => {
    for (const value of ['135', '150']) {
      element.value = value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByText('El circuito se pausó para recuperar el control del servo.')).toBeVisible();
  await page.getByTestId('communication-history').click();
  const history = page.getByTestId('history-dialog');
  await expect(history).toContainText('"error":"busy"');
  await expect(history).toContainText('"cmd":"safe_mode","enabled":true');
  await expect(history).toContainText('"cmd":"set_actuator_state","id":"servo","value":150');
  await expect(history).toContainText('"ok":true');
});

test('envía el ángulo final del servo al completar el arrastre', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page, false, undefined, false, false, false, 0, 350);
  page.once('dialog', async (dialog) => dialog.accept('Servo con cambios rápidos'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await page.getByRole('button', { name: '＋ Servo SG90', exact: true }).click();
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  await page.getByTestId('servo-angle-servo').evaluate((element: HTMLInputElement) => {
    for (const value of ['100', '110', '120', '150', '175']) {
      element.value = value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect.poll(
    () => page.evaluate(() => (window as any).__aulabot.getServoWriteValues()),
  ).toEqual([175]);
});

test('descarta sondeos en cola después de perder la conexión', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page, false, undefined, false, false, false, 0, 1200);
  page.once('dialog', async (dialog) => dialog.accept('Servo durante desconexión'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await page.getByRole('button', { name: '＋ Servo SG90', exact: true }).click();
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  await page.getByTestId('servo-angle-servo').evaluate((element: HTMLInputElement) => {
    element.value = '120';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    setTimeout(() => (window as any).__aulabot.unplugVirtual(), 500);
  });
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');
  await page.waitForTimeout(1300);
  await expect(page.getByTestId('diagnostic-download')).toHaveCount(0);
});

test('la cola serie sigue operativa después de una respuesta busy aislada', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page, false, undefined, false, false, true);
  page.once('dialog', async (dialog) => dialog.accept('Servo con busy aislado'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await page.getByRole('button', { name: '＋ Servo SG90', exact: true }).click();
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  const slider = page.getByTestId('servo-angle-servo');
  await slider.evaluate((element: HTMLInputElement) => {
    element.value = '135';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByText('El circuito se pausó para recuperar el control del servo.')).toBeVisible();
  await slider.evaluate((element: HTMLInputElement) => {
    element.value = '150';
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });

  await page.getByTestId('communication-history').click();
  const history = page.getByTestId('history-dialog');
  await expect(history).toContainText('"cmd":"set_actuator_state","id":"servo","value":150');
  await expect(history).toContainText('"ok":true');
});

test('permite fijar el LED con acciones explícitas cuando no hay lectura en vivo', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page, true);
  page.once('dialog', async (dialog) => dialog.accept('LED sin lectura'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();
  await expect(page.getByTestId('component-widget-led')).toContainText('Sin lectura');
  await expect(page.getByTestId('led-set-on-led')).toBeEnabled();
  await page.getByTestId('led-set-on-led').click();
  await expect(page.getByText('Estado de LED: encendido.')).toBeVisible();
  await page.getByTestId('communication-history').click();
  await expect(page.getByTestId('history-dialog')).toContainText('"cmd":"set_actuator_state"');
});

test('recupera el control del LED cuando el firmware responde busy', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page, false, undefined, false, false, false, 0, 0, true);
  page.once('dialog', async (dialog) => dialog.accept('LED recuperable'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  await page.getByTestId('led-state-switch-led').click();
  await expect(page.getByText('El circuito se pausó para recuperar el control del LED.')).toBeVisible();
  await expect(page.getByTestId('led-state-switch-led')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('communication-history').click();
  const history = page.getByTestId('history-dialog');
  await expect(history).toContainText('"error":"busy"');
  await expect(history).toContainText('"cmd":"safe_mode","enabled":true');
  await expect(history).toContainText('"cmd":"set_actuator_state","id":"led","value":true');
  await expect(history).toContainText('"ok":true');
});

test('bloquea solo el widget de la orden y libera también las respuestas rechazadas', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Widgets independientes'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  await page.getByRole('button', { name: '＋ Zumbador pasivo', exact: true }).click();
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  const ledSwitch = page.getByTestId('led-state-switch-led');
  const buzzerButton = page.getByTestId('buzzer-test-buzzer');
  await page.evaluate(() => {
    (window as any).__aulabot.setManualCommandDelay('set_actuator_state', 'led', 350);
  });
  await ledSwitch.click();
  await expect(ledSwitch).toBeDisabled();
  await expect(page.getByTestId('component-command-pending-led')).toContainText('Esperando confirmación');
  await expect(buzzerButton).toBeEnabled();
  await expect(ledSwitch).toBeEnabled();

  await page.evaluate(() => {
    (window as any).__aulabot.setManualCommandResponse(
      'set_actuator_state',
      'led',
      '{"ok":false,"error":"test_rejected"}',
    );
  });
  await ledSwitch.click();
  await expect(page.getByText('No se pudo controlar el LED (test_rejected).')).toBeVisible();
  await expect(ledSwitch).toBeEnabled();
  await expect(page.getByTestId('component-command-pending-led')).toHaveCount(0);
});

test('recupera el widget tras timeout solo con estado confirmado o reconexión', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Recuperación de orden'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('project-sync').click();
  await expect(page.getByText('Sincronizado con este ESP32')).toBeVisible();

  const ledSwitch = page.getByTestId('led-state-switch-led');
  await page.evaluate(() => {
    (window as any).__aulabot.setManualCommandResponse('set_actuator_state', 'led', null);
  });
  await ledSwitch.click();
  await expect(ledSwitch).toBeDisabled();
  await expect(page.getByText(/La orden agotó el tiempo de espera/)).toBeVisible({ timeout: 8000 });
  await expect(ledSwitch).toBeEnabled();
  await expect(page.getByTestId('component-command-pending-led')).toHaveCount(0);

  await page.evaluate(() => {
    (window as any).__aulabot.setManualCommandResponse('set_actuator_state', 'led', null);
    (window as any).__aulabot.setManualCommandResponse('get_status', '', null);
  });
  await ledSwitch.click();
  await expect(page.getByText(/Reconectá la placa para volver a probar/)).toBeVisible({ timeout: 8000 });
  await expect(ledSwitch).toBeDisabled();

  await page.evaluate(() => (window as any).__aulabot.unplugVirtual());
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Desconectado');
  await page.evaluate(async () => {
    (window as any).__aulabot.setManualCommandResponse('set_actuator_state', 'led', undefined);
    (window as any).__aulabot.setManualCommandResponse('get_status', '', undefined);
    await (window as any).__aulabot.reconnectVirtual();
  });
  await expect(page.getByTestId('component-command-pending-led')).toHaveCount(0);
});

test('recupera almacenamiento no disponible desde la pantalla Firmware', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(async () => {
    const w = window as any;
    let storageReady = false;
    let boardProfileStored = false;
    const transport = new w.__aulabot.VirtualSerialTransport(async (line: string) => {
      const request = JSON.parse(line);
      if (request.cmd === 'ping') return '{"ok":true,"pong":true}';
      if (request.cmd === 'claim_control' || request.cmd === 'heartbeat' ||
          request.cmd === 'release_control') return '{"ok":true,"leaseMs":30000}';
      if (request.cmd === 'get_status') {
        return JSON.stringify({
          ok: true,
          fw: '0.0.9',
          protocol: 2,
          schemaVersion: '1.0',
          chipFamily: 'ESP32',
          boardProfileId: 'esp32-devkitc-v4',
          boardProfileStored,
          storageReady,
          configLoaded: false,
          safeMode: true,
          uptimeMs: 1000,
        });
      }
      if (request.cmd === 'format_storage' && request.confirm === true) {
        storageReady = true;
        boardProfileStored = false;
        return '{"ok":true}';
      }
      if (request.cmd === 'set_board_profile' && storageReady && request.boardProfileId === 'esp32-devkitc-v4') {
        boardProfileStored = true;
        return JSON.stringify({ ok: true, boardProfileId: request.boardProfileId });
      }
      return '{"ok":false,"error":"unknown_cmd"}';
    });
    await w.__aulabot.useVirtual(transport);
  });
  await page.getByTestId('open-firmware').click();
  await expect(page.getByTestId('format-storage')).toBeVisible();
  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByTestId('format-storage').click();
  await expect(page.getByText('Almacenamiento inicializado y verificado. Ya podés sincronizar el proyecto.')).toBeVisible();
  await expect(page.getByTestId('format-storage')).toHaveCount(0);
});

test('incluye el manifiesto del firmware en el build web', async ({ request }) => {
  const response = await request.get('/firmware/manifest.json');
  expect(response.ok()).toBeTruthy();
  const manifest = await response.json();
  expect(manifest.firmwareVersion).toBe('0.0.9');
  expect(manifest.formatVersion).toBe(2);
  expect(manifest.eraseAll).toBe(false);
  expect(Object.keys(manifest.boards).sort()).toEqual(['ESP32', 'ESP32-C3', 'ESP32-C6', 'ESP32-S2', 'ESP32-S3']);
  for (const board of Object.values(manifest.boards) as Array<{ images: unknown[] }>) {
    expect(board.images).toHaveLength(4);
  }
});

test('muestra la actualización de firmware en una pantalla guiada', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await expect(page.getByTestId('open-firmware')).toBeVisible();
  await connectOutdatedBoard(page);
  await expect(page.getByTestId('open-firmware')).toBeVisible();
  await expect(page.getByTestId('open-firmware')).toHaveAttribute('aria-label', 'Actualizar firmware');
  await page.getByTestId('open-firmware').click();

  await expect(page.getByTestId('firmware-screen')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Firmware y modelo de placa' })).toBeVisible();
  await expect(page.getByTestId('firmware-board-profile-select')).toBeVisible();
  await expect(page.locator('.board-pinout-preview')).toBeVisible();
  await expect(page.locator('.firmware-steps')).toContainText('reutiliza el mismo puerto serie autorizado');
  await expect(page.locator('.firmware-steps')).toContainText('no abre otro selector de dispositivo');
  await expect(page.getByText(/mantené presionado BOOT/i)).toBeVisible();
  await expect(page.getByTestId('flash-firmware')).toHaveCount(0);
  await expect(page.getByTestId('firmware-screen')).toContainText('Conectá la placa por USB');
});

test('permite reintentar el flasheo tras un fallo de conexión sin volver a elegir el puerto', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    let openCount = 0;
    let requestPortCount = 0;
    let inputController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const port = {
      open: async () => {
        openCount += 1;
        if (openCount > 1) throw new Error('Failed to connect with the device');
      },
      setSignals: async () => {},
      get readable() {
        return new ReadableStream<Uint8Array>({
          start(controller) {
            inputController = controller;
            controller.enqueue(new TextEncoder().encode('E BOD: Brownout detector was triggered\n'));
          },
        });
      },
      get writable() {
        return new WritableStream<Uint8Array>({
          write(chunk) {
            const request = JSON.parse(new TextDecoder().decode(chunk)) as { cmd: string };
            const response = request.cmd === 'ping'
              ? { ok: true, pong: true }
              : {
                  ok: true,
                  fw: '0.0.1',
                  schemaVersion: '1.0',
                  storageReady: true,
                  configLoaded: false,
                  safeMode: true,
                  uptimeMs: 1000,
                  chipFamily: 'ESP32',
                  boardProfileId: 'esp32-devkitc-v4',
                  boardProfileStored: true,
                };
            inputController?.enqueue(new TextEncoder().encode(`${JSON.stringify(response)}\n`));
          },
        });
      },
      close: async () => {},
      getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
      addEventListener: () => {},
    };

    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: async () => {
          requestPortCount += 1;
          return port;
        },
      },
    });
    (window as any).__serialRetryCounts = () => ({ openCount, requestPortCount });
  });

  await page.getByTestId('connect-usb').click();
  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Firmware o esquema desactualizado/incompatible');
  await page.getByTestId('open-firmware').click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByTestId('flash-firmware').click();

  await expect(page.getByTestId('retry-flash-firmware')).toBeVisible();
  await expect(page.getByTestId('firmware-screen')).toContainText(
    'Failed to connect with the device Mantené presionado BOOT, hacé clic en reintentar y soltá BOOT cuando comience la conexión.',
  );
  await expect(page.getByTestId('firmware-screen')).toContainText(
    'La placa informó un brownout antes del flasheo; desconectá servos y motores y asegurá una alimentación estable antes de reintentar.',
  );

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByTestId('retry-flash-firmware').click();
  await expect(page.getByTestId('retry-flash-firmware')).toBeVisible();
  expect(await page.evaluate(() => (window as any).__serialRetryCounts())).toEqual({
    openCount: 3,
    requestPortCount: 1,
  });
});

test('ofrece recuperación por flasheo cuando el ping vence y conserva el puerto USB', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await page.evaluate(() => {
    let openCount = 0;
    let requestPortCount = 0;
    const port = {
      open: async () => {
        openCount += 1;
        if (openCount > 1) throw new Error('Failed to connect with the device');
      },
      setSignals: async () => {},
      get readable() {
        return new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(
              'E (490) boot: OTA app partition slot 0 is not bootable\n' +
              'E (500) boot: No bootable app partitions in the partition table\n',
            ));
          },
        });
      },
      get writable() {
        return new WritableStream<Uint8Array>({ write: () => {} });
      },
      close: async () => {},
      getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
      addEventListener: () => {},
    };

    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: async () => {
          requestPortCount += 1;
          return port;
        },
      },
    });
    (window as any).__pingRecoveryCounts = () => ({ openCount, requestPortCount });
  });

  await page.getByTestId('connect-usb').click();
  await expect(page.getByTestId('firmware-screen')).toBeVisible({ timeout: 7000 });
  await expect(page.getByTestId('retry-flash-firmware')).toBeVisible();

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByTestId('retry-flash-firmware').click();
  await expect(page.getByTestId('retry-flash-firmware')).toBeVisible();
  expect(await page.evaluate(() => (window as any).__pingRecoveryCounts())).toEqual({
    openCount: 2,
    requestPortCount: 1,
  });
});

test('marca como incompatible el firmware que no coincide con la PWA', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectOutdatedBoard(page);

  await expect(page.getByTestId('status')).toHaveAttribute('aria-label', 'Firmware o esquema desactualizado/incompatible');
  await expect(page.getByTestId('status')).toHaveClass(/outdated/);
  await expect(page.getByTestId('open-firmware')).toBeVisible();
});

test('trata un firmware sin claim_control como desactualizado y ofrece actualizarlo', async ({ page }) => {
  await page.goto('/');
  await openTool(page);
  await connectOutdatedBoard(page, undefined, false);

  await expect(page.getByTestId('status')).toHaveClass(/outdated/);
  await expect(page.getByTestId('firmware-update-alert')).toBeVisible();
  await page.getByTestId('open-firmware').click();
  await expect(page.getByTestId('flash-firmware')).toHaveCount(0);
  await expect(page.getByTestId('firmware-screen')).toContainText('Conectá la placa por USB');
});

test('guía docente permite armar, guardar y preparar para imprimir un plan anual', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('teacher-open')).toBeVisible();
  await expect(page.locator('.connection [data-testid="teacher-open"]')).toHaveCount(0);
  await expect(page.getByTestId('teacher-screen')).toHaveCount(0);
  await expect(page.getByTestId('teacher-resources')).toBeVisible();
  await page.getByTestId('teacher-open').click();

  await expect(page.getByTestId('teacher-screen')).toBeVisible();
  await expect(page.getByTestId('connect-usb')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Qué establece el marco nacional' })).toBeVisible();
  await expect(page.getByText(/no hay un único formulario nacional/i)).toBeVisible();
  await page.getByText('Leer el marco completo y sus fuentes').click();
  await expect(page.getByRole('link', { name: /NAP de Educación Digital/i })).toHaveAttribute('href', /educ\.ar/);
  await page.getByLabel('Año/ciclo y curso/división').fill('4.º año · 2.ª división');
  await page.getByLabel('Fundamentación').fill('Vincular robótica con problemas del entorno escolar.');
  await page.getByLabel('Ejercicios y actividades de robótica').first().fill('Probar el botón como entrada y el LED como salida.');
  await page.getByTestId('add-teacher-sequence').click();
  await expect(page.getByTestId('teacher-sequence')).toHaveCount(2);
  await page.getByLabel('Nombre de la unidad o secuencia').nth(1).fill('Automatizaciones');
  await page.getByLabel('Ejercicios y actividades de robótica').nth(1).fill('Diseñar y probar una regla para el LED.');
  await expect(page.getByTestId('teacher-save-status')).toContainText('Borrador guardado');

  await page.emulateMedia({ media: 'print' });
  await expect(page.getByTestId('teacher-print-document')).toBeVisible();
  await expect(page.getByTestId('teacher-print-document')).toContainText('Automatizaciones');
  await expect(page.getByTestId('teacher-plan-form')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });

  await page.evaluate(() => {
    (window as Window & { __teacherPrintCalled?: boolean }).__teacherPrintCalled = false;
    window.print = () => {
      (window as Window & { __teacherPrintCalled?: boolean }).__teacherPrintCalled = true;
    };
  });
  await page.getByTestId('print-teacher-plan').click();
  expect(await page.evaluate(() => (window as Window & { __teacherPrintCalled?: boolean }).__teacherPrintCalled)).toBe(true);

  await page.reload();
  await page.getByTestId('teacher-open').click();
  await expect(page.getByLabel('Año/ciclo y curso/división')).toHaveValue('4.º año · 2.ª división');
  await expect(page.getByLabel('Fundamentación')).toHaveValue('Vincular robótica con problemas del entorno escolar.');
  await expect(page.getByTestId('teacher-sequence')).toHaveCount(2);
});

test('docentes pueden ir directo al formulario y desplegar el marco curricular', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('teacher-open').click();

  const jumpLink = page.getByTestId('teacher-jump-to-plan');
  await expect(jumpLink).toHaveAttribute('href', '#teacher-plan-form');
  await jumpLink.click();
  await expect(page.getByTestId('teacher-plan-form')).toBeInViewport();

  const curriculumDetails = page.getByTestId('teacher-curriculum-details');
  await expect(curriculumDetails).toBeVisible();
  await expect(curriculumDetails.getByRole('link', { name: /NAP de Educación Digital/i })).toBeHidden();
  await curriculumDetails.locator('summary').click();
  await expect(curriculumDetails.getByRole('link', { name: /NAP de Educación Digital/i })).toBeVisible();
});

test('centra los controles ESP, mantiene el perfil a la derecha y adapta la cabecera a móvil', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await openTool(page);

  const connection = page.locator('.connection');
  const brandGroup = page.locator('.topbar-brand-group');
  const brand = page.getByTestId('brand-home');
  const profile = page.getByTestId('profile-menu');
  const header = page.locator('.topbar');

  const assertConnectionCentered = async (viewportWidth: number) => {
    const box = await connection.boundingBox();
    if (!box) throw new Error('No se encontró el grupo de controles ESP.');
    expect(Math.abs(box.x + box.width / 2 - viewportWidth / 2)).toBeLessThanOrEqual(1);
  };
  const assertProfileRightAligned = async () => {
    const profileBox = await profile.boundingBox();
    const headerBox = await header.boundingBox();
    if (!profileBox || !headerBox) throw new Error('No se encontró el perfil o la cabecera.');
    expect(Math.abs(profileBox.x + profileBox.width - headerBox.x - headerBox.width)).toBeLessThanOrEqual(1);
  };

  await assertConnectionCentered(1280);
  await expect(profile).toBeVisible();
  await assertProfileRightAligned();

  await page.getByTestId('open-firmware').click();
  const backButton = page.getByTestId('back-to-app');
  const desktopBackBox = await backButton.boundingBox();
  const desktopBrandBox = await brand.boundingBox();
  if (!desktopBackBox || !desktopBrandBox) throw new Error('No se encontró el botón Volver o el logo.');
  expect(desktopBackBox.x + desktopBackBox.width).toBeLessThan(desktopBrandBox.x);
  await backButton.click();

  await page.setViewportSize({ width: 390, height: 844 });
  await assertConnectionCentered(390);
  await assertProfileRightAligned();
  const mobileConnectionBox = await connection.boundingBox();
  const mobileBrandGroupBox = await brandGroup.boundingBox();
  if (!mobileConnectionBox || !mobileBrandGroupBox) throw new Error('No se encontró el grupo ESP o la marca en móvil.');
  expect(mobileConnectionBox.y).toBeGreaterThan(mobileBrandGroupBox.y + mobileBrandGroupBox.height - 1);
  await expect(page.getByTestId('connect-usb')).toBeVisible();
  await expect(page.getByTestId('communication-history')).toBeVisible();

  await page.setViewportSize({ width: 320, height: 740 });
  await assertConnectionCentered(320);
  await assertProfileRightAligned();
  const hasHorizontalOverflow = await page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);

  await page.getByTestId('open-firmware').click();
  const mobileBackBox = await backButton.boundingBox();
  const mobileBrandBox = await brand.boundingBox();
  if (!mobileBackBox || !mobileBrandBox) throw new Error('No se encontró el botón Volver o el logo en móvil.');
  expect(mobileBackBox.x + mobileBackBox.width).toBeLessThan(mobileBrandBox.x);
  await backButton.click();
  await expect(page.getByRole('heading', { name: 'Mis proyectos' })).toBeVisible();
});
