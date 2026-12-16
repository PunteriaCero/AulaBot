import { expect, test } from '@playwright/test';

test('requires adult confirmation before loading Clarity and allows withdrawing consent', async ({ page }) => {
  await page.route('https://www.clarity.ms/tag/playwright-test-project', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: 'window.clarityTestLoaded = true;',
    }),
  );
  await page.goto('/');

  const notice = page.getByRole('region', { name: 'Privacidad y analítica' });
  const acceptButton = notice.getByRole('button', { name: 'Aceptar analítica' });
  await expect(notice).toBeVisible();
  await expect(acceptButton).toBeDisabled();
  await expect(page.locator('script[src*="clarity.ms/tag"]')).toHaveCount(0);

  const adultConfirmation = notice.getByRole('checkbox', { name: 'Confirmo que soy adulto responsable y autorizo su uso.' });
  const noticeBounds = await notice.boundingBox();
  const checkboxBounds = await adultConfirmation.boundingBox();
  const confirmationTextBounds = await notice.getByText('Confirmo que soy adulto responsable y autorizo su uso.').boundingBox();
  if (!noticeBounds || !checkboxBounds || !confirmationTextBounds) {
    throw new Error('No se pudieron medir los elementos del consentimiento adulto.');
  }
  expect(confirmationTextBounds.x).toBeGreaterThan(checkboxBounds.x);
  expect(confirmationTextBounds.x - checkboxBounds.x).toBeLessThan(40);
  expect(confirmationTextBounds.x + confirmationTextBounds.width).toBeLessThanOrEqual(noticeBounds.x + noticeBounds.width);

  await adultConfirmation.check();
  await expect(acceptButton).toBeEnabled();
  await acceptButton.click();

  await expect(page.locator('script[src*="clarity.ms/tag"]')).toHaveCount(1);
  await expect(notice).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('aulabot.clarity-consent.v1'))).toBe('accepted');

  await page.getByRole('button', { name: 'Privacidad y analítica' }).click();
  const preferences = page.getByRole('dialog', { name: 'Privacidad y analítica' });
  await expect(preferences).toBeVisible();
  await expect(preferences.getByText('Aceptaste compartir datos de uso para ayudar a mejorar AulaBot y recibir soporte técnico.')).toBeVisible();
  await preferences.getByRole('button', { name: 'Retirar consentimiento' }).click();
  expect(await page.evaluate(() => localStorage.getItem('aulabot.clarity-consent.v1'))).toBe('rejected');

  await page.getByRole('button', { name: 'Privacidad y analítica' }).click();
  await expect(preferences.getByRole('checkbox')).toBeVisible();
  await expect(preferences.getByRole('button', { name: 'Aceptar analítica' })).toBeDisabled();
});
