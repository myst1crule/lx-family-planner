// Whose events, tasks and routines a tablet shows. A choice per kind:
// null = everyone, otherwise a list of member ids.
import { eventAudienceIds } from './calendarAudience.js';
import { taskIsAvailableToMember } from './taskAssignments.js';

export const PEOPLE_KINDS = ['events', 'tasks', 'routines'];

const CONCERNS = {
  // Family-wide appointments concern everyone.
  events: (event, ids) => {
    const audience = eventAudienceIds(event);
    return !audience.length || audience.some(id => ids.includes(id));
  },
  tasks: (task, ids) =>
    !task.memberId || ids.some(id => taskIsAvailableToMember(task, id)),
  routines: (routine, ids) => ids.includes(routine.memberId)
};

export function normalizePeople(value) {
  return Object.fromEntries(
    PEOPLE_KINDS.map(kind => {
      const list = value?.[kind];
      const ids = Array.isArray(list)
        ? [...new Set(list.filter(id => id && typeof id === 'string'))].slice(0, 100)
        : [];
      return [kind, ids.length ? ids : null];
    })
  );
}

/** Profiles that can have something of this kind. */
export function peopleFor(kind, members) {
  return (members || []).filter(member =>
    member.role !== 'wall' &&
    (kind !== 'routines' || (member.role !== 'pet' && !member.isManaged))
  );
}

/** The chosen profiles that still exist, or null for everyone. */
export function chosenPeople(people, kind, members) {
  const chosen = new Set(people?.[kind] || []);
  const ids = peopleFor(kind, members).filter(member => chosen.has(member.id)).map(member => member.id);
  return ids.length ? ids : null;
}

/** Adds or removes one person. Nobody or all of them chosen means everyone. */
export function togglePerson(people, kind, memberId, members) {
  const chosen = new Set(chosenPeople(people, kind, members) || []);
  if (!chosen.delete(memberId)) chosen.add(memberId);
  const everyone = peopleFor(kind, members).every(member => chosen.has(member.id));
  return normalizePeople({ ...people, [kind]: everyone ? null : [...chosen] });
}

export function filterByPeople(kind, records, ids) {
  return ids ? (records || []).filter(record => CONCERNS[kind](record, ids)) : records;
}
