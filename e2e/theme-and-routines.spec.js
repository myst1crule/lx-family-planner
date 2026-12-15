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

  // No fixed weekdays at all: only the dates tapped in the two-week strip.
  for (const index of [2, 3, 4, 5, 6]) await dayButtons.nth(index).click();
  await expect.poll(async () => (await routines())[0].weekdays).toEqual([]);
  await expect(card).toHaveClass(/is-off-today/);
  const dates = card.locator('.routine-dates button');
  await expect(dates).toHaveCount(14);
  await dates.nth(0).click();
  await dates.nth(3).click();
  await expect.poll(async () => Object.values((await routines())[0].dateOverrides)).toEqual([true, true]);
  await expect(card).not.toHaveClass(/is-off-today/);
  await card.locator('input[type=time]').fill('06:30');
  await card.locator('input[type=time]').blur();
  await expect.poll(async () => (await routines())[0].reminderTime).toBe('06:30');
  await page.screenshot({ path: '.codex-tmp/routine-plan.png', fullPage: true });

  // The other sections still follow the selected child.
  await page.locator('.family-life-nav button').first().click();
  await expect(page.getByLabel('Ansicht für')).toHaveValue(child.id);
});

test('routines and food to use soon appear on the dashboard and the tablet', async ({ page }) => {
  const members = await registerFamily(page);
  const parent = members.find(member => member.role === 'adult');
  const dateIn = days => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return date.toLocaleDateString('en-CA');
  };
  await page.route('**/api/fork/grocy/use-soon', route => route.fulfill({ json: {
    success: true,
    connected: true,
    items: [
      { id: '1', name: 'Joghurt', date: dateIn(-2), amount: '1', recipes: [] },
      { id: '2', name: 'Tomaten', date: dateIn(2), amount: '4', recipes: [{ id: 'r', title: 'Tomatensuppe' }] }
    ]
  } }));
  expect((await page.request.post('/api/resources/dailyRoutines', { data: {
    memberId: parent.id, title: 'Frühschicht', icon: '☀️',
    steps: [{ id: 'coffee', title: 'Kaffee' }, { id: 'keys', title: 'Schlüssel' }]
  } })).ok()).toBe(true);

  await page.goto('/');
  await page.locator('.release-notes-confirm').click();
  const coffee = page.locator('.routine-tile').getByRole('button', { name: 'Kaffee' });
  await coffee.click();
  await expect(coffee).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.routine-tile header')).toContainText('1/2');
  await expect(page.locator('.use-soon-tile li')).toHaveCount(2);
  await expect(page.locator('.use-soon-tile li').first()).toHaveClass(/is-overdue/);
  await page.screenshot({ path: '.codex-tmp/dashboard-tiles.png', fullPage: true });

  await page.getByRole('button', { name: 'Tablet Mode' }).first().click();
  const tile = page.locator('.tablet-command-card.routines');
  await expect(tile).toContainText('Parent');
  await tile.getByRole('button', { name: 'Schlüssel' }).click();
  await expect(tile.locator('header')).toContainText('2/2');
  await page.setViewportSize({ width: 1237, height: 740 });
  await page.screenshot({ path: '.codex-tmp/tablet-tiles.png', fullPage: true });
  await page.locator('.use-soon-tile button').click();
  await expect(page.locator('.tablet-command-center')).toHaveCount(0);
});
