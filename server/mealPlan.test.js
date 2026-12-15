import assert from 'node:assert/strict';
import test from 'node:test';
import { mealLabelKey, mealSlotOf, mealsOnDate } from '../shared/mealPlan.js';

test('a meal shows only on its own date, not on the same weekday of another week', () => {
  assert.deepEqual(mealSlotOf('2026-12-20'), { day: 'Sonntag', weekStart: '2026-12-14' });
  const meal = (id, name, weekStart, recipe = 'Suppe') => ({ id, day: 'Dienstag', meal: name, weekStart, recipe });
  const meals = [
    meal('dinner', 'Abendessen', '2026-12-14'),
    meal('last-week', 'Mittagessen', '2026-12-07'),
    meal('breakfast', 'Frühstück', '2026-12-14'),
    meal('empty', 'Mittagessen', '2026-12-14', '')
  ];
  assert.deepEqual(mealsOnDate(meals, '2026-12-15').map(entry => entry.id), ['breakfast', 'dinner']);
  assert.deepEqual(mealsOnDate(meals, '2026-12-08').map(entry => entry.id), ['last-week']);
  assert.deepEqual(mealsOnDate(meals, '2026-12-22'), []);
  assert.equal(mealLabelKey('Frühstück'), 'meals:planner.mealTypes.breakfast');
});
