import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeRoutineWeekdays,
  routineAppliesOn,
  routineStreak
} from '../shared/routineSchedule.js';

test('routines without valid weekdays apply every day', () => {
  const everyDay = [0, 1, 2, 3, 4, 5, 6];
  assert.deepEqual(normalizeRoutineWeekdays(undefined), everyDay);
  assert.deepEqual(normalizeRoutineWeekdays([]), everyDay);
  assert.deepEqual(normalizeRoutineWeekdays([9, 'x']), everyDay);
  assert.deepEqual(normalizeRoutineWeekdays(['5', 1, 1]), [1, 5]);
  assert.equal(routineAppliesOn({}, '2026-12-15'), true);
});

test('routines apply only on their weekdays', () => {
  const routine = { weekdays: [1, 3] };
  assert.equal(routineAppliesOn(routine, '2026-12-14'), true); // Monday
  assert.equal(routineAppliesOn(routine, '2026-12-15'), false); // Tuesday
});

test('days off do not break a streak, but missed days do', () => {
  const now = new Date(2026, 11, 16, 9); // Wednesday, not done yet
  const routine = {
    weekdays: [1, 3],
    steps: [{ id: 'a' }],
    completions: {
      '2026-12-14': ['a'],
      '2026-12-09': ['a'],
      '2026-12-02': ['a']
    }
  };
  // Mon 14 and Wed 9 count; Mon 7 was missed.
  assert.equal(routineStreak(routine, now), 2);
  assert.equal(routineStreak({ ...routine, weekdays: undefined }, now), 0);
});
