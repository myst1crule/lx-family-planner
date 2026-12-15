import { expect, test } from '@playwright/test';

async function registerFamily(page) {
  const registration = await page.request.post('/api/public/register', { data: {
    familyName: `Routines ${Date.now()}`, password: 'RoutineTest!2026',
    members: [{ name: 'Parent', position: 'mama', role: 'adult' }, { name: 'Child', position: 'kind', role: 'child' }]
  }});
  expect(registration.status()).toBe(201);
  return (await registration.json()).members;
}

test('a custom theme can be previewed and saved', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await registerFamily(page);
  await page.goto('/');
  await page.locator('.release-notes-confirm').click();
  await page.locator('.theme-picker-wrap > button').click();
  await page.locator('.custom-theme-launch').click();
  const editor = page.locator('.custom-theme-editor');
  const primary = () => page.evaluate(() =>
    document.documentElement.style.getPropertyValue('--primary').trim());
  await editor.locator('.custom-theme-code button').click();
  await editor.getByRole('button', { name: 'Vorschau', exact: true }).click();
  await expect.poll(primary).toBe('#365f55');
  await editor.locator('.is-save').click();
  await expect(editor.getByRole('status')).toBeVisible();
  await page.reload();
  await expect.poll(primary).toBe('#365f55');
  expect(errors).toEqual([]);
});

test('adults can have routines on chosen weekdays', async ({ page }) => {
  const members = await registerFamily(page);
  const parent = members.find(member => member.role === 'adult');
  const child = members.find(member => member.role === 'child');
  const today = new Date().getDay();
  const dayName = new Intl.DateTimeFormat('de-DE', { weekday: 'long' }).format(new Date());
  const routines = async () =>
    (await (await page.request.get('/api/resources/dailyRoutines')).json()).records;

  await page.goto('/?view=family-life');
  await page.locator('.release-notes-confirm').click();
  await page.getByRole('button', { name: 'Routinen', exact: true }).click();
  await page.getByLabel('Ansicht für').selectOption(parent.id);
  const form = page.locator('.routine-form');
  await form.locator('input').first().fill('Frühschicht');
  await form.locator('textarea').fill('Kaffee');
  await form.getByRole('button', { name: dayName, exact: true }).click();
  await form.locator('.family-life-primary').click();

  const card = page.locator('.routine-card').filter({ hasText: 'Frühschicht' });
  await expect(card).toHaveClass(/is-off-today/);
  expect((await routines())[0].memberId).toBe(parent.id);
  expect((await routines())[0].weekdays).not.toContain(today);

  // The days stay editable, also when tapped in quick succession.
  const dayButtons = card.locator('.routine-weekdays button');
  await card.getByRole('button', { name: dayName, exact: true }).click();
  await expect(card).not.toHaveClass(/is-off-today/);
  await expect.poll(async () => (await routines())[0].weekdays.length).toBe(7);
  await dayButtons.nth(0).click();
  await dayButtons.nth(1).click();
  await expect.poll(async () => (await routines())[0].weekdays).toEqual([0, 3, 4, 5, 6]);

  await card.locator('.routine-steps button').click();
  await expect(card.locator('.routine-steps button')).toHaveClass(/done/);
  await page.screenshot({ path: '.codex-tmp/adult-routines.png', fullPage: true });

  // The other sections still follow the selected child.
  await page.locator('.family-life-nav button').first().click();
  await expect(page.getByLabel('Ansicht für')).toHaveValue(child.id);
});
