import { expect, test } from '@playwright/test';
import { mealSlotOf } from '../shared/mealPlan.js';

test('meals: breakfast can be planned, and last week\'s meal does not come back', async ({ page }) => {
  const registration = await page.request.post('/api/public/register', { data: {
    familyName: `Meals ${Date.now()}`, password: 'MealTest!2026',
    members: [{ name: 'Alex', position: 'mama', role: 'adult' }]
  }});
  expect(registration.status()).toBe(201);
  const today = new Date().toLocaleDateString('en-CA');
  const { day, weekStart } = mealSlotOf(today);
  const lastWeek = new Date(`${weekStart}T12:00:00Z`);
  lastWeek.setUTCDate(lastWeek.getUTCDate() - 7);
  expect((await page.request.post('/api/resources/meals', { data: {
    day, meal: 'Abendessen', recipe: 'Altes Gulasch', weekStart: lastWeek.toISOString().slice(0, 10), household: 'familie'
  }})).status()).toBe(201);

  await page.setViewportSize({ width: 1237, height: 740 });
  await page.goto('/');
  await page.locator('.release-notes-confirm').click();
  await expect(page.locator('.adult-dashboard-widget.shopping')).toBeVisible();
  await expect(page.locator('.adult-dashboard-widget.meals')).toHaveCount(0);

  await page.goto('/?view=meals');
  await expect(page.getByText('Altes Gulasch')).toHaveCount(0);
  await page.getByRole('button', { name: `${day} Frühstück bearbeiten`, exact: true }).click();
  await page.locator('.modal-card input[type="text"]').fill('Pancakes');
  await page.locator('.modal-card button[type="submit"]').click();
  await expect(page.getByText('Pancakes', { exact: true })).toBeVisible();
  await page.screenshot({ path: '.codex-tmp/meal-plan.png', fullPage: true });

  await page.goto('/');
  const tile = page.locator('.adult-dashboard-widget.meals');
  await expect(tile).toContainText('Frühstück');
  await expect(tile).toContainText('Pancakes');
  await expect(tile).not.toContainText('Gulasch');
  await page.getByRole('button', { name: 'Tablet Mode' }).first().click();
  const home = page.locator('.tablet-command-center');
  await expect(home).toContainText('Pancakes');
  await expect(home).not.toContainText('Gulasch');
});
