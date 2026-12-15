// A compact "what matters today" view of one family. Used by the Home
// Assistant sensors and by GET /api/fork/v1/summary.
import { expandCalendarEventSeries } from '../../shared/calendarRecurrence.js';
import { eventAudienceIds } from '../../shared/calendarAudience.js';
import { routineAppliesOn, routineProgress } from '../../shared/routineSchedule.js';
import { taskIsVisibleOnDate } from '../../shared/taskVisibility.js';

const MEAL_DAYS = [
  'Montag',
  'Dienstag',
  'Mittwoch',
  'Donnerstag',
  'Freitag',
  'Samstag',
  'Sonntag'
];

export function familyTimeZone() {
  return process.env.TZ || 'Europe/Berlin';
}

export function dateKeyInZone(date = new Date(), timeZone = familyTimeZone()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

export function timeInZone(date = new Date(), timeZone = familyTimeZone()) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).format(date);
}

export function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Converts a wall-clock date and time in a time zone to a UTC Date.
export function zonedDateTimeToUtc(dateKey, time = '00:00', timeZone = familyTimeZone()) {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  const [hour, minute] = String(time || '00:00').split(':').map(Number);
  const guess = Date.UTC(year, month - 1, day, hour || 0, minute || 0);
  const offsetAt = instant => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
        .formatToParts(new Date(instant))
        .filter(part => part.type !== 'literal')
        .map(part => [part.type, Number(part.value)])
    );
    const asUtc = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second
    );
    return asUtc - instant;
  };
  let result = guess - offsetAt(guess);
  // A second pass settles instants close to a daylight-saving switch.
  result = guess - offsetAt(result);
  return new Date(result);
}

function memberNames(event, membersById) {
  return eventAudienceIds(event)
    .map(id => membersById.get(id)?.name)
    .filter(Boolean);
}

function publicEvent(event, membersById) {
  return {
    id: event.id,
    title: event.title || '',
    date: event.date,
    time: event.allDay ? '' : event.time || '',
    endDate: event.endDate || '',
    endTime: event.allDay ? '' : event.endTime || '',
    allDay: Boolean(event.allDay || !event.time),
    location: event.location || '',
    category: event.category || '',
    members: memberNames(event, membersById)
  };
}

function eventSortKey(event) {
  return `${event.date}T${event.allDay || !event.time ? '00:00' : event.time}`;
}

function eventCoversDate(event, dateKey) {
  if (event.date === dateKey) return true;
  if (!event.endDate || event.endDate <= event.date) return false;
  // All-day end dates are exclusive (iCalendar style); timed ones inclusive.
  return event.allDay || !event.time
    ? event.date < dateKey && dateKey < event.endDate
    : event.date < dateKey && dateKey <= event.endDate;
}

function eventVisibleToFamily(event) {
  return (event.household || 'familie') === 'familie';
}

export function buildFamilySummary({
  family,
  members,
  resources,
  now = new Date(),
  timeZone = familyTimeZone()
}) {
  const today = dateKeyInZone(now, timeZone);
  const nowTime = timeInZone(now, timeZone);
  const membersById = new Map(members.map(member => [member.id, member]));
  const events = expandCalendarEventSeries(
    (resources.events || []).filter(eventVisibleToFamily),
    { rangeStart: addDays(today, -7), rangeEnd: addDays(today, 60), maxOccurrences: 4000 }
  ).sort((left, right) => eventSortKey(left).localeCompare(eventSortKey(right)));

  const todayEvents = events
    .filter(event => eventCoversDate(event, today))
    .map(event => publicEvent(event, membersById));
  const upcoming = events.filter(event => {
    if (event.date > today) return true;
    if (event.date < today) return false;
    return !event.allDay && event.time && event.time >= nowTime;
  });
  const nextEvent = upcoming[0] ? publicEvent(upcoming[0], membersById) : null;
  if (nextEvent && !nextEvent.allDay) {
    nextEvent.start = zonedDateTimeToUtc(nextEvent.date, nextEvent.time, timeZone).toISOString();
  }

  const tasks = (resources.tasks || []).filter(task => !task.completed);
  const visibleTasks = tasks.filter(task => taskIsVisibleOnDate(task, today));
  const openTasks = visibleTasks.filter(
    task => task.completionStatus !== 'pending_approval'
  );
  const dueTasks = openTasks.filter(
    task => !task.dueDate || String(task.dueDate) <= today
  );
  const pendingApproval = tasks.filter(
    task => task.completionStatus === 'pending_approval'
  );
  const taskView = task => ({
    id: task.id,
    title: task.title || '',
    member: membersById.get(task.memberId)?.name || '',
    memberId: task.memberId || '',
    dueDate: task.dueDate || '',
    dueTime: task.dueTime || '',
    stars: Number(task.stars || 0),
    overdue: Boolean(task.dueDate && String(task.dueDate) < today)
  });

  const shopping = (resources.shoppingItems || [])
    .filter(item => !item.inCart && item.isSelected !== false)
    .filter(item => (item.household || 'familie') === 'familie')
    .sort((left, right) => Number(left.sortOrder || 0) - Number(right.sortOrder || 0))
    .map(item => ({
      id: item.id,
      name: item.name || '',
      quantity: item.quantity || '',
      category: item.category || ''
    }));

  const waste = (resources.trashEvents || [])
    .filter(item => item.date && item.date >= today)
    .sort((left, right) => left.date.localeCompare(right.date));
  const nextWasteDate = waste[0]?.date || '';
  const nextWaste = nextWasteDate
    ? {
        date: nextWasteDate,
        daysUntil: Math.round(
          (Date.parse(`${nextWasteDate}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) /
            86_400_000
        ),
        types: [...new Set(waste.filter(item => item.date === nextWasteDate).map(item => item.type || 'rest'))],
        titles: waste.filter(item => item.date === nextWasteDate).map(item => item.title || '')
      }
    : null;

  const weekdayIndex = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const weekStart = addDays(today, -weekdayIndex);
  const meals = (resources.meals || [])
    .filter(meal => meal.day === MEAL_DAYS[weekdayIndex])
    .filter(meal => !meal.weekStart || meal.weekStart === weekStart)
    .filter(meal => (meal.household || 'familie') === 'familie')
    .map(meal => ({ meal: meal.meal || '', recipe: meal.recipe || '' }));

  const routines = (resources.dailyRoutines || [])
    .filter(routine =>
      routine.active !== false &&
      membersById.has(routine.memberId) &&
      routineAppliesOn(routine, today)
    )
    .map(routine => {
      const { done, total, complete } = routineProgress(routine, today);
      return {
        id: routine.id,
        title: routine.title || '',
        member: membersById.get(routine.memberId).name,
        memberId: routine.memberId,
        timeOfDay: routine.timeOfDay || 'morning',
        done,
        total,
        completed: complete
      };
    });

  const people = members
    .filter(member => member.role !== 'pet' && !member.isManaged)
    .map(member => ({
      id: member.id,
      name: member.name,
      role: member.role,
      stars: Number(member.stars || 0),
      openTasks: openTasks.filter(task => task.memberId === member.id).length
    }));

  return {
    family: { id: family.id, name: family.name },
    generatedAt: now.toISOString(),
    timeZone,
    today,
    events: { today: todayEvents, next: nextEvent },
    tasks: {
      open: openTasks.map(taskView),
      due: dueTasks.map(taskView),
      pendingApproval: pendingApproval.map(taskView)
    },
    shopping,
    waste: nextWaste,
    meals,
    routines,
    members: people
  };
}
