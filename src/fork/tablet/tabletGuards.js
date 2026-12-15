// Fork: applies this tablet's "what may be changed here" options to the
// family actions, so they hold in every section and not only on the tablet
// home screen. Wired into FamilyContext with a single line.
import { useCallback, useMemo } from 'react';
import i18next from 'i18next';
import { chosenPeople, filterByPeople } from '../../../shared/tabletPeople.js';
import {
  tabletModeActive,
  tabletPermissions,
  useTabletServerState,
  useTabletSettings
} from './tabletStore';

// permission -> the context actions it switches off
const GUARDED_ACTIONS = {
  checkTasks: ['toggleTask', 'completeTaskAs', 'toggleRoutineStep'],
  checkShopping: ['toggleShoppingInCart'],
  addShopping: ['addShoppingItem', 'toggleShoppingSelected', 'addMealIngredientsToShopping'],
  addEvents: ['addEvent']
};

// Profiles with a dashboard of their own always see their own things.
const PERSONAL_ROLES = new Set(['child', 'teen', 'pet']);

/** The family data limited to the people this tablet shows. */
function useTabletPeople(value, active, people) {
  const { activeMember, members, events, tasks, dailyRoutines } = value;
  const idsFor = kind => {
    const ids = active ? chosenPeople(people, kind, members) : null;
    if (!ids) return '';
    return (PERSONAL_ROLES.has(activeMember?.role) ? [...ids, activeMember.id] : ids).join(',');
  };
  const eventIds = idsFor('events');
  const taskIds = idsFor('tasks');
  const routineIds = idsFor('routines');
  const list = ids => (ids ? ids.split(',') : null);
  const shownEvents = useMemo(() => filterByPeople('events', events, list(eventIds)), [events, eventIds]);
  const shownTasks = useMemo(() => filterByPeople('tasks', tasks, list(taskIds)), [tasks, taskIds]);
  const shownRoutines = useMemo(
    () => filterByPeople('routines', dailyRoutines, list(routineIds)),
    [dailyRoutines, routineIds]
  );
  return eventIds || taskIds || routineIds
    ? { ...value, events: shownEvents, tasks: shownTasks, dailyRoutines: shownRoutines }
    : value;
}

export function tabletDeniedToast(showToast, permission) {
  showToast(
    i18next.t('fork:tablet.denied.title'),
    i18next.t(`fork:tablet.denied.${permission}`),
    'info'
  );
}

export function useForkTabletGuards(familyValue) {
  const settings = useTabletSettings();
  const server = useTabletServerState();
  const { activeMember, showToast } = familyValue;
  const active = tabletModeActive(settings, activeMember);
  const value = useTabletPeople(familyValue, active, settings.people);
  const permissions = tabletPermissions(settings, server, activeMember);
  const blocked = Object.keys(GUARDED_ACTIONS)
    .filter(permission => active && !permissions[permission])
    .join(',');

  const deny = useCallback(
    permission => (...args) => {
      // Some actions receive the click event; keep it from opening the row.
      args.forEach(arg => arg?.stopPropagation?.());
      tabletDeniedToast(showToast, permission);
      return null;
    },
    [showToast]
  );

  const overrides = useMemo(() => {
    const next = {};
    blocked.split(',').filter(Boolean).forEach(permission => {
      GUARDED_ACTIONS[permission].forEach(action => {
        next[action] = deny(permission);
      });
    });
    return next;
  }, [blocked, deny]);

  // forkUnguarded: for the tablet's own "add to the list" sheet.
  return blocked ? { ...value, ...overrides, forkUnguarded: value } : value;
}
