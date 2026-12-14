import { expect, test, type Page } from '@playwright/test';

async function connectTestBoard(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as any;
    const device = w.__aulabot.createVirtualDevice();
    w.__aulabot.setButtonPressed = device.setButtonPressed;
    const transport = new w.__aulabot.VirtualSerialTransport(device);
    await w.__aulabot.useVirtual(transport);
  });
}

async function addButtonAndLed(page: Page): Promise<void> {
  await page.getByRole('button', { name: '＋ Botón' }).click();
  await page.getByRole('button', { name: '＋ LED' }).click();
}

test('usa un transporte virtual solo en tests y responde ping', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('status')).toHaveText('Desconectado');
  await expect(page.getByRole('button', { name: 'Placa simulada' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Simulador' })).toHaveCount(0);
  await connectTestBoard(page);
  await expect(page.getByTestId('status')).toHaveText('Conectado');
  await page.getByTestId('ping').click();
  await expect(page.getByTestId('log')).toContainText('"pong":true');
});

test('muestra mensaje amigable al desenchufar el cable', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const w = window as any;
    const t = new w.__aulabot.VirtualSerialTransport();
    w.__unplug = () => t.unplug();
    return w.__aulabot.useVirtual(t);
  });
  await expect(page.getByTestId('status')).toHaveText('Conectado');
  await page.evaluate(() => (window as any).__unplug());
  await expect(page.getByTestId('status')).toContainText('Se desconectó el cable');
});

test('explica cómo resolver un ping sin respuesta del firmware', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const w = window as any;
    const silentBoard = new w.__aulabot.VirtualSerialTransport(() => null);
    await w.__aulabot.useVirtual(silentBoard);
  });
  await page.getByTestId('ping').click();
  await expect(page.getByTestId('log')).toContainText(
    'Verificá que seleccionaste el puerto del ESP32 y que tiene cargado el firmware AulaBot',
  );
});

test('guarda un proyecto y conserva sus cambios al recargar', async ({ page }) => {
  await page.goto('/');
  page.once('dialog', async (dialog) => dialog.accept('Botón y LED'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();

  await expect(page.getByLabel('Nombre del proyecto')).toHaveValue('Botón y LED');
  await addButtonAndLed(page);
  await page.getByRole('button', { name: '2 · Regla' }).click();
  await page.getByRole('button', { name: 'Crear esta regla' }).click();
  await page.getByRole('button', { name: 'Probar proyecto →' }).click();

  await expect(page.getByRole('heading', { name: 'Probá el proyecto con tu ESP32' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Simulador' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Placa simulada' })).toHaveCount(0);

  await page.getByRole('button', { name: '← Biblioteca' }).last().click();
  await expect(page.getByRole('heading', { name: 'Botón y LED' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Botón y LED' })).toBeVisible();
});

test('permite arrastrar componentes al tablero y conserva su ubicación', async ({ page }) => {
  await page.goto('/');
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

  await page.getByRole('button', { name: 'Biblioteca' }).last().click();
  await page.reload();
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.locator('[data-circuit-component="button"]')).toHaveAttribute('transform', movedPosition!);
});

test('sincroniza un proyecto con el dispositivo de prueba y separa enviar de iniciar', async ({ page }) => {
  await page.goto('/');
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Prueba de placa'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
  await page.getByRole('button', { name: '2 · Regla' }).click();
  await page.getByRole('button', { name: 'Crear esta regla' }).click();
  await page.getByRole('button', { name: 'Probar proyecto →' }).click();
  await expect(page.getByText('Firmware AulaBot 0.0.2 · esquema 1.0')).toBeVisible();

  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Enviar proyecto' }).click();
  await expect(page.getByText('Sincronizada')).toBeVisible();
  await expect(page.getByText(/La automatización quedó pausada/)).toBeVisible();

  await page.getByRole('button', { name: 'Iniciar' }).click();
  await expect(page.getByText('Automatización iniciada en la placa.')).toBeVisible();
  await page.getByRole('button', { name: '1 · Circuito' }).click();
  await page.evaluate(() => (window as any).__aulabot.setButtonPressed(true));
  await expect(page.locator('[data-testid="component-button"]')).toHaveAttribute('data-pressed', 'true');
  await expect(page.locator('[data-testid="component-led"]')).toHaveAttribute('data-on', 'true');
  await page.evaluate(() => (window as any).__aulabot.setButtonPressed(false));
  await expect(page.locator('[data-testid="component-button"]')).toHaveAttribute('data-pressed', 'false');
  await page.getByRole('button', { name: '3 · Probar' }).click();
  await page.getByRole('button', { name: 'Pausar' }).click();
  await expect(page.getByText('Automatización pausada.')).toBeVisible();
});

test('permite preparar y probar el circuito antes de crear una regla', async ({ page }) => {
  await page.goto('/');
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Prueba individual'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await addButtonAndLed(page);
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
  await page.getByRole('button', { name: '3 · Probar' }).click();

  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Preparar placa para pruebas' }).click();
  await expect(page.getByText('Sincronizada')).toBeVisible();
  await page.getByRole('button', { name: 'Leer botón' }).click();
  await page.getByRole('button', { name: 'Probar LED (apagado)' }).click();
  await expect(page.getByRole('button', { name: 'Probar LED (encendido)' })).toBeVisible();
  await expect(page.getByTestId('runtime-led')).toHaveAttribute('data-on', 'true');
});

test('incluye el manifiesto del firmware en el build web', async ({ request }) => {
  const response = await request.get('/firmware/manifest.json');
  expect(response.ok()).toBeTruthy();
  const manifest = await response.json();
  expect(manifest.firmwareVersion).toBe('0.0.2');
  expect(manifest.eraseAll).toBe(false);
  expect(manifest.images).toHaveLength(4);
});
