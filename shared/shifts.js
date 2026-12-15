// Work shifts. A shift is an ordinary calendar appointment of one person with
// a `shift` field: { type: '<shift type id>' | '', off: boolean }. Routines can
// follow a person's shifts instead of weekdays (`shiftRule`); the server keeps
// the matching dates in `shiftDays`, so every view can use them.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const KEEP_DAYS = 60;
const MAX_DAYS = 400;
export const MAX_SHIFT_TYPES = 20;

const time = value => (TIME.test(String(value || '')) ? String(value) : '');

export function isShiftDate(value) {
  const date = new Date(`${value}T12:00:00Z`);
  return DATE.test(String(value)) && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

export function nextDateKey(dateKey) {
  const date = new Date(`${dateKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/** A saved shift type, or null when name or times are missing. */
export function normalizeShiftType(value) {
  const name = String(value?.name || '').trim().slice(0, 40);
  const start = time(value?.start);
  const end = time(value?.end);
  return name && start && end && start !== end
    ? { id: String(value.id || '').slice(0, 60), name, start, end }
    : null;
}

/** The shifts of one person, oldest first. */
export function shiftsOf(events, memberId) {
  return (events || [])
    .filter(event => event.shift && event.date && (event.memberIds || []).includes(memberId))
    .map(event => ({
      id: event.id,
      date: event.date,
      type: event.shift.type || '',
      off: Boolean(event.shift.off),
      title: event.title || '',
      start: event.shift.off ? '' : event.time || '',
      end: event.shift.off ? '' : event.endTime || ''
    }))
    .sort((left, right) => `${left.date}${left.start}`.localeCompare(`${right.date}${right.start}`));
}

/**
 * When a routine follows shifts: `on` lists 'work' (any shift), 'off' or shift
 * type ids; `from`/`until` limit the start time; `lead` reminds that many
 * minutes before the start. null = the routine does not follow shifts.
 */
export function normalizeShiftRule(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const on = Array.isArray(value.on) ? value.on : [];
  const lead = Math.round(Number(value.lead));
  return {
    on: [...new Set(on.filter(entry => entry && typeof entry === 'string').map(entry => entry.slice(0, 60)))]
      .slice(0, MAX_SHIFT_TYPES + 2),
    from: time(value.from),
    until: time(value.until),
    lead: lead > 0 ? Math.min(720, lead) : 0
  };
}

function shiftMatches(rule, shift) {
  if (shift.off) return rule.on.includes('off');
  if (!rule.on.includes('work') && !rule.on.includes(shift.type)) return false;
  if (rule.from && !(shift.start >= rule.from)) return false;
  return !rule.until || Boolean(shift.start && shift.start <= rule.until);
}

/** { "2026-12-18": "06:00", "2026-12-19": "" } – start times, '' for days off. */
export function shiftDaysFor(rule, shifts, now = new Date()) {
  if (!rule) return {};
  const oldest = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  const days = {};
  for (const shift of shifts) {
    if (Object.keys(days).length >= MAX_DAYS) break;
    if (shift.date >= oldest && !Object.hasOwn(days, shift.date) && shiftMatches(rule, shift)) {
      days[shift.date] = shift.start;
    }
  }
  return days;
}

/** When to remind on this date: before the shift, or at the fixed time. */
export function routineReminderTime(routine, dateKey) {
  const start = routine?.shiftRule?.lead ? routine.shiftDays?.[dateKey] : '';
  if (!start) return routine?.reminderTime || '';
  const [hours, minutes] = start.split(':').map(Number);
  // A shift just after midnight: remind at 00:00, not on the day before.
  const total = Math.max(0, hours * 60 + minutes - routine.shiftRule.lead);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}
