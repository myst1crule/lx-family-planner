import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeRoutineDates,
  normalizeRoutineWeekdays,
  routineAppliesOn,
  routineDateKeys,
  routineProgress,
  routineStreak,
  toggleRoutineDate
} from '../shared/routineSchedule.js';
import { nextTaskDueDate } from '../shared/taskRecurrence.js';

test('routines without a weekday list apply every day, an empty list on none', () => {
  assert.deepEqual(normalizeRoutineWeekdays(undefined), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(normalizeRoutineWeekdays([]), []);
  assert.deepEqual(normalizeRoutineWeekdays([9, 'x', '5', 1, 1]), [1, 5]);
  assert.equal(routineAppliesOn({}, '2026-12-15'), true);
  assert.equal(routineAppliesOn({ weekdays: [] }, '2026-12-15'), false);
});

test('single dates win over the weekdays', () => {
  const routine = { weekdays: [1, 3], dateOverrides: { '2026-12-14': false, '2026-12-15': true } };
  assert.equal(routineAppliesOn(routine, '2026-12-14'), false); // Monday, switched off
  assert.equal(routineAppliesOn(routine, '2026-12-15'), true); // Tuesday, switched on
  assert.equal(routineAppliesOn(routine, '2026-12-16'), true); // Wednesday
  assert.equal(routineAppliesOn(routine, '2026-12-17'), false);
});

test('tapping a date twice leaves no override behind', () => {
  const routine = { weekdays: [1] };
  const on = toggleRoutineDate(routine, '2026-12-15');
  assert.deepEqual(on, { '2026-12-15': true });
  assert.deepEqual(toggleRoutineDate({ ...routine, dateOverrides: on }, '2026-12-15'), {});
});

test('date overrides are validated and old ones dropped', () => {
  const now = new Date(2026, 11, 15, 9);
  assert.deepEqual(
    normalizeRoutineDates({
      '2026-12-20': true,
      '2026-12-21': 'yes',
      '2026-99-99': true,
      'x': true,
      '2026-01-01': true
    }, now),
    { '2026-12-20': true }
  );
  assert.deepEqual(normalizeRoutineDates([true], now), {});
  assert.deepEqual(routineDateKeys(3, new Date(2026, 11, 30)), ['2026-12-30', '2026-12-31', '2027-01-01']);
});

test('days off do not break a streak, but missed days do', () => {
  const now = new Date(2026, 11, 16, 9); // Wednesday, not done yet
  const routine = {
    weekdays: [1, 3],
    steps: [{ id: 'a' }],
    completions: { '2026-12-14': ['a'], '2026-12-09': ['a'], '2026-12-02': ['a'] }
  };
  // Mon 14 and Wed 9 count; Mon 7 was missed.
  assert.equal(routineStreak(routine, now), 2);
  assert.equal(routineStreak({ ...routine, dateOverrides: { '2026-12-07': false } }, now), 3);
  assert.equal(routineStreak({ ...routine, weekdays: undefined }, now), 0);
});

test('progress ignores steps that no longer exist', () => {
  const routine = { steps: [{ id: 'a' }, { id: 'b' }], completions: { '2026-12-14': ['a', 'gone'] } };
  assert.deepEqual(routineProgress(routine, '2026-12-14'), { done: 1, total: 2, complete: false });
});

test('chores can repeat every quarter and every year', () => {
  assert.equal(nextTaskDueDate('2026-11-30', 'quarterly', 30), '2027-02-28');
  assert.equal(nextTaskDueDate('2027-02-28', 'quarterly', 30), '2027-05-30');
  assert.equal(nextTaskDueDate('2028-02-29', 'yearly', 29), '2029-02-28');
  assert.equal(nextTaskDueDate('2026-12-15', 'yearly'), '2027-12-15');
});
