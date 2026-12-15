// Weekdays follow Date#getDay(): 0 = Sunday … 6 = Saturday.
const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

// Routines saved before weekdays existed have none, so "none" means every day.
export function normalizeRoutineWeekdays(value) {
  const days = new Set((Array.isArray(value) ? value : []).map(Number));
  const valid = ALL_WEEKDAYS.filter(day => days.has(day));
  return valid.length ? valid : [...ALL_WEEKDAYS];
}

export function routineAppliesOn(routine, dateKey) {
  const weekday = new Date(`${dateKey}T12:00:00`).getDay();
  return normalizeRoutineWeekdays(routine?.weekdays).includes(weekday);
}

function localDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Days on which the routine does not apply neither extend nor break a streak.
export function routineStreak(routine, now = new Date()) {
  let streak = 0;
  const cursor = new Date(now);
  cursor.setHours(12, 0, 0, 0);
  for (let index = 0; index < 45; index += 1) {
    const key = localDateKey(cursor);
    const completed = new Set(routine.completions?.[key] || []);
    if (routine.steps?.length && completed.size === routine.steps.length) {
      streak += 1;
    } else if (index > 0 && routineAppliesOn(routine, key)) {
      break;
    }
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}
