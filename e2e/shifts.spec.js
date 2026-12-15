import { expect, test } from '@playwright/test';

test('irregular shifts are entered by tapping days, and a routine follows them', async ({ page }) => {
  const registration = await page.request.post('/api/public/register', { data: {
    familyName: `Shifts ${Date.now()}`, password: 'ShiftTest!2026',
    members: [{ name: 'Alex', position: 'mama', role: 'adult' }, { name: 'Mia', position: 'kind', role: 'child' }]
  }});
  expect(registration.status()).toBe(201);
  const [alex] = (await registration.json()).members;
  const key = offset => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return date.toLocaleDateString('en-CA');
  };
  const events = async () => (await (await page.request.get('/api/resources/events')).json()).records
    .map(event => `${event.date} ${event.title} ${event.time}`).sort();

  await page.setViewportSize({ width: 1237, height: 740 });
  await page.goto('/?view=family-life');
  await page.locator('.release-notes-confirm').click();
  await page.locator('.family-life-nav').getByRole('button', { name: 'Routinen' }).click();
  await page.getByLabel('Ansicht für').selectOption(alex.id);
  const planner = page.locator('.shift-planner');
  await planner.locator('summary').click();
  await planner.getByRole('button', { name: 'Neue Schichtart' }).click();
  await planner.getByLabel('Name', { exact: true }).fill('Früh');
  await planner.getByRole('button', { name: 'Speichern', exact: true }).click();
  await planner.getByRole('button', { name: 'Früh 06:00–14:00' }).click();
  const day = offset => planner.locator(`[data-date="${key(offset)}"]`);
  await day(0).click();
  await day(1).click();
  await planner.getByRole('button', { name: 'Andere Zeiten' }).click();
  await day(2).click();
  await planner.getByRole('button', { name: 'Frei', exact: true }).click();
  await day(3).click();
  await day(1).click(); // Früh becomes a day off …
  await expect(day(1)).toContainText('Frei');
  await day(1).click(); // … and a second tap clears it
  await expect(day(1)).not.toHaveClass(/is-/);
  await expect.poll(events).toEqual([
    `${key(0)} Früh 06:00`, `${key(2)} Arbeit 09:00`, `${key(3)} Frei `
  ]);

  const form = page.locator('form', { has: page.locator('textarea') });
  await form.getByText('Nach Schichten statt nach Wochentagen').click();
  await form.getByRole('button', { name: 'Jeder Arbeitstag' }).click();
  await form.getByRole('button', { name: 'Früh', exact: true }).click();
  await form.getByLabel('Erinnerung vor der Schicht').selectOption('60');
  await form.locator('input').first().fill('Frühschicht');
  await form.getByRole('button', { name: 'Routine speichern' }).click();
  const card = page.locator('.routine-card', { hasText: 'Frühschicht' });
  await expect(card).not.toHaveClass(/is-off-today/);
  await page.screenshot({ path: '.codex-tmp/shifts.png', fullPage: true });

  await day(0).click(); // today off: the routine no longer applies
  await expect(card).toHaveClass(/is-off-today/);
  const routines = (await (await page.request.get('/api/resources/dailyRoutines')).json()).records;
  expect(routines[0].memberId).toBe(alex.id);
  expect(routines[0].shiftDays).toEqual({});
});
