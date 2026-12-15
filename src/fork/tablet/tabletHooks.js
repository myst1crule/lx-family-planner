// Fork: the few hooks upstream components call to take part in tablet mode.
import { useCallback, useMemo } from 'react';
import { useFamily } from '../../context/FamilyContext';
import { tabletDeniedToast } from './tabletGuards';
import {
  requestTabletAction,
  tabletModeActive,
  tabletPermissions,
  updateTabletSettings,
  useTabletServerState,
  useTabletSettings
} from './tabletStore';

const EVERYTHING_ALLOWED = Object.freeze({
  checkTasks: true,
  checkShopping: true,
  addShopping: true,
  addEvents: true
});

/** Extra classes for the app container (App.jsx). */
export function useForkTabletClass(member) {
  const settings = useTabletSettings();
  if (!tabletModeActive(settings, member)) return '';
  const locked = settings.exitGuard !== 'none';
  return `tablet-mode-active fork-tablet-on${locked ? ' fork-tablet-locked' : ''}`;
}

/** The tablet button in the header and in the phone menu (Header.jsx). */
export function useForkTabletHeader() {
  const { activeMember, activeTab, setActiveTab } = useFamily();
  const settings = useTabletSettings();
  const active = tabletModeActive(settings, activeMember);
  const toggle = useCallback(() => {
    if (active) {
      requestTabletAction('exit');
      return;
    }
    updateTabletSettings({ active: true });
    setActiveTab('kitchen');
  }, [active, setActiveTab]);
  return { active: active || activeTab === 'kitchen', toggle };
}

/** The tablet home screen (KitchenTabletView.jsx). */
export function useForkTabletView() {
  const { activeMember, showToast } = useFamily();
  const settings = useTabletSettings();
  const server = useTabletServerState();
  const active = tabletModeActive(settings, activeMember);
  const { checkTasks, checkShopping, addShopping, addEvents } = active
    ? tabletPermissions(settings, server, activeMember)
    : EVERYTHING_ALLOWED;

  return useMemo(() => {
    const can = { checkTasks, checkShopping, addShopping, addEvents };
    return {
      can,
      /** True (and tells the person why) when this tablet may not do it. */
      blocked(permission) {
        if (can[permission]) return false;
        tabletDeniedToast(showToast, permission);
        return true;
      },
      addShopping: () => requestTabletAction('addShopping'),
      exit: () => requestTabletAction('exit')
    };
  }, [addEvents, addShopping, checkShopping, checkTasks, showToast]);
}
