import { expect, test } from '@playwright/test';

test('mantiene la música al navegar y espera una acción tras recargar', async ({ page }) => {
  await page.goto('/');

  const audioToggle = page.getByTestId('audio-toggle');
  await expect(audioToggle).toHaveAttribute('aria-pressed', 'false');

  await audioToggle.click();
  await expect(audioToggle).toHaveAttribute('aria-pressed', 'true');

  await page.getByTestId('landing-open-tool').click();
  await expect(audioToggle).toHaveAttribute('aria-pressed', 'true');

  await audioToggle.click();
  await expect(audioToggle).toHaveAttribute('aria-pressed', 'false');

  await page.reload();
  await expect(audioToggle).toHaveAttribute('aria-pressed', 'false');
});
