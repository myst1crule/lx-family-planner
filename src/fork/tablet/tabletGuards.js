// Fork: applies this tablet's "what may be changed here" options to the
// family actions, so they hold in every section and not only on the tablet
// home screen. Wired into FamilyContext with a single line.
import { useCallback, useMemo } from 'react';
import i18next from 'i18next';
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

export function tabletDeniedToast(showToast, permission) {
  showToast(
    i18next.t('fork:tablet.denied.title'),
    i18next.t(`fork:tablet.denied.${permission}`),
    'info'
  );
}

export function useForkTabletGuards(value) {
  const settings = useTabletSettings();
  const server = useTabletServerState();
  const { activeMember, showToast } = value;
  const active = tabletModeActive(settings, activeMember);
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
