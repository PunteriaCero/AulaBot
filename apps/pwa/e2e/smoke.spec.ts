import { expect, test } from '@playwright/test';

test('conecta una placa simulada y responde ping', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('status')).toHaveText('Desconectado');
  await page.getByTestId('connect-virtual').click();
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
