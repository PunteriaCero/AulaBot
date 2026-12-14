import { expect, test, type Page } from '@playwright/test';

async function connectTestBoard(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as any;
    const transport = new w.__aulabot.VirtualSerialTransport(w.__aulabot.createVirtualDevice());
    await w.__aulabot.useVirtual(transport);
  });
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
  await page.getByRole('button', { name: '＋ Agregar botón y LED' }).click();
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

test('sincroniza un proyecto con el dispositivo de prueba y separa enviar de iniciar', async ({ page }) => {
  await page.goto('/');
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Prueba de placa'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await page.getByRole('button', { name: '＋ Agregar botón y LED' }).click();
  await page.getByRole('button', { name: '2 · Regla' }).click();
  await page.getByRole('button', { name: 'Crear esta regla' }).click();
  await page.getByRole('button', { name: 'Probar proyecto →' }).click();
  await expect(page.getByText('Firmware AulaBot 0.0.1 · esquema 1.0')).toBeVisible();

  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Enviar proyecto' }).click();
  await expect(page.getByText('Sincronizada')).toBeVisible();
  await expect(page.getByText(/La automatización quedó pausada/)).toBeVisible();

  await page.getByRole('button', { name: 'Iniciar' }).click();
  await expect(page.getByText('Automatización iniciada en la placa.')).toBeVisible();
  await page.getByRole('button', { name: 'Pausar' }).click();
  await expect(page.getByText('Automatización pausada.')).toBeVisible();
});

test('permite preparar y probar el circuito antes de crear una regla', async ({ page }) => {
  await page.goto('/');
  await connectTestBoard(page);
  page.once('dialog', async (dialog) => dialog.accept('Prueba individual'));
  await page.getByRole('button', { name: /Crear proyecto/ }).click();
  await expect(page.locator('[data-field="new-button-pin"]')).toHaveValue('0');
  await expect(page.locator('[data-field="new-led-pin"]')).toHaveValue('2');
  await expect(page.getByText('Uno de estos GPIO es un pin de arranque especial. Elegí otro si no tenés experiencia.')).toBeVisible();
  await page.getByRole('button', { name: '＋ Agregar botón y LED' }).click();
  await expect(page.locator('[data-field="button-pin"]')).toHaveValue('0');
  await expect(page.locator('[data-field="led-pin"]')).toHaveValue('2');
  await page.getByRole('button', { name: '3 · Probar' }).click();

  page.once('dialog', async (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Preparar placa para pruebas' }).click();
  await expect(page.getByText('Sincronizada')).toBeVisible();
  await page.getByRole('button', { name: 'Leer botón' }).click();
  await page.getByRole('button', { name: 'Probar LED (apagado)' }).click();
  await expect(page.getByRole('button', { name: 'Probar LED (encendido)' })).toBeVisible();
});

test('incluye el manifiesto del firmware en el build web', async ({ request }) => {
  const response = await request.get('/firmware/manifest.json');
  expect(response.ok()).toBeTruthy();
  const manifest = await response.json();
  expect(manifest.firmwareVersion).toBe('0.0.1');
  expect(manifest.eraseAll).toBe(false);
  expect(manifest.images).toHaveLength(4);
});
