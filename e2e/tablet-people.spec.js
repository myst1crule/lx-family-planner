import { expect, test } from '@playwright/test';

test('a tablet shows only the chosen people, separately for events, tasks and routines', async ({ page }) => {
  const registration = await page.request.post('/api/public/register', { data: {
    familyName: `People ${Date.now()}`, password: 'PeopleTest!2026',
    members: [{ name: 'Alex', position: 'mama', role: 'adult' }, { name: 'Mia', position: 'kind', role: 'child' }]
  }});
  expect(registration.status()).toBe(201);
  const [alex, mia] = (await registration.json()).members;
  const today = new Date().toLocaleDateString('en-CA');
  const create = async (type, data) =>
    expect((await page.request.post(`/api/resources/${type}`, { data })).status()).toBe(201);
  await create('events', { title: 'Zahnarzt', date: today, memberId: alex.id });
  await create('events', { title: 'Turnen', date: today, memberId: mia.id });
  await create('events', { title: 'Familienessen', date: today, memberId: 'all' });
  await create('tasks', { title: 'Steuer', memberId: alex.id, stars: 0 });
  await create('tasks', { title: 'Zimmer', memberId: mia.id, stars: 0 });
  await create('dailyRoutines', { title: 'Frühschicht', memberId: alex.id, steps: [{ id: 'a', title: 'Kaffee' }] });
  await create('dailyRoutines', { title: 'Schulstart', memberId: mia.id, steps: [{ id: 'b', title: 'Ranzen' }] });

  await page.setViewportSize({ width: 1237, height: 740 });
  await page.goto('/');
  await page.locator('.release-notes-confirm').click();
  await page.getByRole('button', { name: 'Tablet Mode' }).first().click();
  const home = page.locator('.tablet-command-center');
  for (const text of ['Zahnarzt', 'Turnen', 'Steuer', 'Zimmer', 'Frühschicht', 'Schulstart']) {
    await expect(home).toContainText(text);
  }
  await expect(page.locator('.fork-tablet-people-note')).toHaveCount(0);

  // Open the settings through the 3-second lock.
  await page.locator('.fork-tablet-dock-lock').click();
  const hold = page.locator('.fork-tablet-hold');
  await hold.hover();
  await page.mouse.down();
  const sheet = page.locator('.fork-tablet-settings');
  await expect(sheet).toBeVisible();
  await page.mouse.up();
  const chips = name => sheet.getByRole('group', { name, exact: true });
  await chips('Termine').getByRole('button', { name: 'Mia' }).click();
  await chips('Aufgaben').getByRole('button', { name: 'Mia' }).click();
  await chips('Routinen').getByRole('button', { name: 'Alex' }).click();
  await sheet.locator('.fork-tablet-people').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: '.codex-tmp/tablet-people-settings.png' });
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();

  const check = async () => {
    for (const text of ['Turnen', 'Familienessen', 'Zimmer', 'Frühschicht']) await expect(home).toContainText(text);
    for (const text of ['Zahnarzt', 'Steuer', 'Schulstart']) await expect(home).not.toContainText(text);
    await expect(page.locator('.fork-tablet-people-note')).toContainText('Termine: Mia · Aufgaben: Mia · Routinen: Alex');
  };
  await check();
  await page.reload();
  await check();
  await page.screenshot({ path: '.codex-tmp/tablet-people-home.png', fullPage: true });

  // The sections follow the choice and say so.
  await page.locator('.fork-tablet-dock').getByRole('button', { name: /^Aufgaben/ }).click();
  await expect(page.locator('.fork-tablet-people-note')).toContainText('Aufgaben: Mia');
  await expect(page.getByText('Zimmer', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Steuer', { exact: true })).toHaveCount(0);
});
