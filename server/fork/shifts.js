// Work shifts: shift types per person, planning days, and routines that follow
// the shifts. See shared/shifts.js for the data.
import { randomUUID } from 'node:crypto';
import {
  createRecord,
  deleteRecord,
  getIntegration,
  getMember,
  listRecords,
  saveIntegration,
  updateRecord
} from '../database.js';
import {
  MAX_SHIFT_TYPES,
  isShiftDate,
  nextDateKey,
  normalizeShiftRule,
  normalizeShiftType,
  shiftDaysFor,
  shiftsOf
} from '../../shared/shifts.js';
import { dateKeyInZone } from './familySummary.js';
import { forkError, forkMessage } from './messages.js';

const PROVIDER = 'fork-shifts';
const MAX_DAYS_PER_REQUEST = 62;

function allTypes(familyId) {
  const types = getIntegration(familyId, PROVIDER)?.config?.types;
  return Array.isArray(types) ? types : [];
}

function typesOf(familyId, memberId) {
  return allTypes(familyId)
    .filter(type => type.memberId === memberId)
    .map(({ id, name, start, end }) => ({ id, name, start, end }));
}

function shiftMember(familyId, memberId) {
  const member = getMember(familyId, String(memberId || ''));
  if (!member || member.isManaged || ['pet', 'wall'].includes(member.role)) {
    throw forkError('shiftMemberInvalid');
  }
  return member;
}

/** The shift fields of a routine, for upstream's routine validation. */
export function routineShiftFields(familyId, memberId, value) {
  const shiftRule = normalizeShiftRule(value);
  return {
    shiftRule,
    shiftDays: shiftRule ? shiftDaysFor(shiftRule, shiftsOf(listRecords(familyId, 'events'), memberId)) : {}
  };
}

/** Brings every routine that follows shifts up to date. Returns the number changed. */
export function refreshShiftRoutines(familyId) {
  const routines = listRecords(familyId, 'dailyRoutines').filter(routine => routine.shiftRule);
  if (!routines.length) return 0;
  const events = listRecords(familyId, 'events');
  let changed = 0;
  for (const routine of routines) {
    const shiftDays = shiftDaysFor(routine.shiftRule, shiftsOf(events, routine.memberId));
    if (JSON.stringify(shiftDays) === JSON.stringify(routine.shiftDays || {})) continue;
    updateRecord(familyId, 'dailyRoutines', routine.id, { shiftDays });
    changed += 1;
  }
  return changed;
}

function plannedDay(day, types) {
  if (!isShiftDate(day?.date)) throw forkError('shiftDayInvalid');
  if (day.clear === true) return { date: day.date, clear: true };
  if (day.off === true) {
    return {
      date: day.date,
      event: {
        title: forkMessage('shiftOff'),
        allDay: true,
        time: '',
        endTime: '',
        endDate: '',
        shift: { type: '', off: true }
      }
    };
  }
  const type = day.type ? types.find(entry => entry.id === day.type) : null;
  if (day.type && !type) throw forkError('shiftTypeMissing');
  const valid = normalizeShiftType({
    name: type?.name || forkMessage('shiftWork'),
    start: day.start || type?.start,
    end: day.end || type?.end
  });
  if (!valid) throw forkError('shiftDayInvalid');
  return {
    date: day.date,
    event: {
      title: valid.name,
      allDay: false,
      time: valid.start,
      endTime: valid.end,
      // A night shift ends on the next day.
      endDate: valid.end < valid.start ? nextDateKey(day.date) : '',
      shift: { type: type?.id || '', off: false }
    }
  };
}

export function createShiftService({ publishFamilyChange = () => {}, queueCalendarSync = () => {} }) {
  function changed(familyId) {
    refreshShiftRoutines(familyId);
    publishFamilyChange(familyId, 'events');
    queueCalendarSync(familyId);
  }

  function planDays(familyId, memberId, days) {
    if (!Array.isArray(days) || !days.length || days.length > MAX_DAYS_PER_REQUEST) {
      throw forkError('shiftDayInvalid');
    }
    const types = typesOf(familyId, memberId);
    // Check everything before changing anything.
    const planned = days.map(day => plannedDay(day, types));
    const events = listRecords(familyId, 'events');
    for (const { date, clear, event } of planned) {
      const existing = shiftsOf(events, memberId).filter(shift => shift.date === date);
      const [first, ...others] = existing;
      for (const shift of clear ? existing : others) deleteRecord(familyId, 'events', shift.id);
      if (clear) continue;
      if (first) {
        updateRecord(familyId, 'events', first.id, event);
      } else {
        events.push(createRecord(familyId, 'events', {
          id: `shift-${randomUUID()}`,
          ...event,
          date,
          memberId,
          memberIds: [memberId],
          household: 'familie',
          category: forkMessage('shiftWork'),
          location: '',
          notes: '',
          reminders: []
        }));
      }
    }
    changed(familyId);
  }

  function saveTypes(familyId, memberId, input) {
    if (!Array.isArray(input) || input.length > MAX_SHIFT_TYPES) throw forkError('shiftTypeInvalid');
    const previous = typesOf(familyId, memberId);
    const types = input.map(value => {
      const type = normalizeShiftType(value);
      if (!type) throw forkError('shiftTypeInvalid');
      return { ...type, id: previous.some(entry => entry.id === type.id) ? type.id : `type-${randomUUID()}` };
    });
    saveIntegration(
      familyId,
      PROVIDER,
      { types: [...allTypes(familyId).filter(type => type.memberId !== memberId), ...types.map(type => ({ ...type, memberId }))] },
      ''
    );
    // Days still to come follow the change, unless they were adjusted by hand.
    const today = dateKeyInZone();
    let moved = 0;
    for (const type of types) {
      const old = previous.find(entry => entry.id === type.id);
      if (!old || (old.name === type.name && old.start === type.start && old.end === type.end)) continue;
      for (const shift of shiftsOf(listRecords(familyId, 'events'), memberId)) {
        if (shift.type !== type.id || shift.date < today) continue;
        if (shift.start !== old.start || shift.end !== old.end || shift.title !== old.name) continue;
        updateRecord(familyId, 'events', shift.id, plannedDay({ date: shift.date, type: type.id }, types).event);
        moved += 1;
      }
    }
    if (moved) changed(familyId);
    else publishFamilyChange(familyId, 'shifts');
    return types;
  }

  function registerRoutes(app, { requireAuth, requireAdult }) {
    const view = (familyId, memberId) => ({
      success: true,
      types: typesOf(familyId, memberId),
      shifts: shiftsOf(listRecords(familyId, 'events'), memberId)
    });
    app.get('/api/fork/v1/shifts', requireAuth, requireAdult, (req, res) => {
      const member = shiftMember(req.session.familyId, req.query.memberId);
      res.json(view(req.session.familyId, member.id));
    });
    app.post('/api/fork/v1/shifts', requireAuth, requireAdult, (req, res) => {
      const member = shiftMember(req.session.familyId, req.body?.memberId);
      planDays(req.session.familyId, member.id, req.body?.days);
      res.json(view(req.session.familyId, member.id));
    });
    app.put('/api/fork/v1/shifts/types', requireAuth, requireAdult, (req, res) => {
      const member = shiftMember(req.session.familyId, req.body?.memberId);
      saveTypes(req.session.familyId, member.id, req.body?.types);
      res.json(view(req.session.familyId, member.id));
    });
  }

  // Shifts are also edited or deleted in the calendar or in Google.
  function handleRecordChange({ familyId, type, record, previous }) {
    if (type !== 'events' || !(record?.shift || previous?.shift)) return;
    if (refreshShiftRoutines(familyId)) publishFamilyChange(familyId, 'dailyRoutines');
  }

  return { registerRoutes, handleRecordChange };
}
