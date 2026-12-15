// When a routine applies: a weekly pattern plus single dates that were switched
// on or off by hand. Weekdays follow Date#getDay(): 0 = Sunday … 6 = Saturday.
const ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
const STREAK_DAYS = 45;
const KEEP_OVERRIDES_DAYS = 60;
const MAX_OVERRIDES = 400;

// Routines saved before weekdays existed have no list and apply every day. An
// empty list means "no fixed weekdays, only the dates I pick".
export function normalizeRoutineWeekdays(value) {
  if (!Array.isArray(value)) return [...ALL_WEEKDAYS];
  const days = new Set(value.map(Number));
  return ALL_WEEKDAYS.filter(day => days.has(day));
}

export function routineDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** The date keys from `date` on, `count` days long. */
export function routineDateKeys(count, date = new Date()) {
  return Array.from({ length: count }, (_, index) =>
    routineDateKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() + index, 12))
  );
}

function weekdayOf(dateKey) {
  return new Date(`${dateKey}T12:00:00`).getDay();
}

/** { "2026-12-24": false } – old entries are dropped once no streak needs them. */
export function normalizeRoutineDates(value, now = new Date()) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const oldest = routineDateKey(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - KEEP_OVERRIDES_DAYS, 12)
  );
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, applies]) =>
        typeof applies === 'boolean' &&
        /^\d{4}-\d{2}-\d{2}$/.test(key) &&
        !Number.isNaN(weekdayOf(key)) &&
        key >= oldest
      )
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(0, MAX_OVERRIDES)
  );
}

export function routineAppliesOn(routine, dateKey) {
  const override = routine?.dateOverrides?.[dateKey];
  if (typeof override === 'boolean') return override;
  // Follows work shifts instead of weekdays (shared/shifts.js).
  if (routine?.shiftRule) return Object.hasOwn(routine.shiftDays || {}, dateKey);
  return normalizeRoutineWeekdays(routine?.weekdays).includes(weekdayOf(dateKey));
}

/** Flips one date and returns the new overrides. */
export function toggleRoutineDate(routine, dateKey) {
  const { [dateKey]: _previous, ...rest } = routine?.dateOverrides || {};
  const applies = !routineAppliesOn(routine, dateKey);
  const followsPattern =
    routineAppliesOn({ ...routine, dateOverrides: {} }, dateKey) === applies;
  return followsPattern ? rest : { ...rest, [dateKey]: applies };
}

export function routineProgress(routine, dateKey) {
  const done = new Set(routine?.completions?.[dateKey] || []);
  const steps = routine?.steps || [];
  const completed = steps.filter(step => done.has(step.id)).length;
  return {
    done: completed,
    total: steps.length,
    complete: steps.length > 0 && completed === steps.length
  };
}

// Days on which the routine does not apply neither extend nor break a streak.
export function routineStreak(routine, now = new Date()) {
  let streak = 0;
  const cursor = new Date(now);
  cursor.setHours(12, 0, 0, 0);
  for (let index = 0; index < STREAK_DAYS; index += 1) {
    const key = routineDateKey(cursor);
    if (routineProgress(routine, key).complete) {
      streak += 1;
    } else if (index > 0 && routineAppliesOn(routine, key)) {
      break;
    }
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}
