// Fork: tablet mode that stays. While it is on, every section opens with the
// tablet layout and this dock, "home" is the tablet home screen, and leaving
// takes a deliberate step. Mounted once in App.jsx, directly inside the app
// container so it shares the app's layering (modals cover the dock).
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Home, Lock, Plus, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useFamily } from '../../context/FamilyContext';
import { canAccessAppView } from '../../constants/roles';
import { useNavigationTabs } from '../../hooks/useNavigationTabs';
import {
  TabletAddShoppingSheet,
  TabletGuardSheet,
  TabletSettingsSheet
} from './TabletSheets';
import { tabletDeniedToast } from './tabletGuards';
import {
  onTabletAction,
  refreshTabletServerState,
  tabletModeActive,
  tabletPermissions,
  tabletSections,
  updateTabletSettings,
  useTabletServerState,
  useTabletSettings
} from './tabletStore';
import './tablet.css';

const NO_MODULES = [];
const SERVER_REFRESH_MS = 2 * 60_000;

export default function ForkTabletShell() {
  const { t } = useTranslation('fork');
  const {
    activeMember,
    activeTab,
    familySettings,
    setActiveTab,
    setIsProfileModalOpen,
    showToast
  } = useFamily();
  const settings = useTabletSettings();
  const server = useTabletServerState();
  const { visibleTabs } = useNavigationTabs();
  const [sheet, setSheet] = useState(null);

  const isWall = activeMember?.role === 'wall';
  const active = tabletModeActive(settings, activeMember);
  const disabledModules = familySettings[0]?.disabledModules || NO_MODULES;
  const homeTab = canAccessAppView(activeMember, 'kitchen', disabledModules)
    ? 'kitchen'
    : 'dashboard';
  const sectionTabs = useMemo(
    () => visibleTabs.filter(tab => tab.id !== 'dashboard'),
    [visibleTabs]
  );
  const dockTabs = useMemo(
    () => tabletSections(settings, sectionTabs),
    [sectionTabs, settings]
  );
  const dockIds = dockTabs.map(tab => tab.id).join(',');
  const permissions = tabletPermissions(settings, server, activeMember);
  const canAddShopping =
    permissions.addShopping && sectionTabs.some(tab => tab.id === 'shopping');
  const memberId = activeMember?.id || '';

  const goHome = useCallback(() => {
    setActiveTab(homeTab);
    window.scrollTo({ top: 0 });
  }, [homeTab, setActiveTab]);

  const leave = useCallback(() => {
    setSheet(null);
    updateTabletSettings({ active: false });
    setActiveTab('dashboard');
  }, [setActiveTab]);

  // What parents allow the wall display to do, and whether a parent PIN exists.
  useEffect(() => {
    if (!active || !memberId) return undefined;
    void refreshTabletServerState();
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refreshTabletServerState();
    };
    const timer = window.setInterval(refreshWhenVisible, SERVER_REFRESH_MS);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [active, memberId]);

  // Requests from the header button and the tablet home screen.
  useEffect(() => onTabletAction(kind => {
    if (kind === 'addShopping') {
      if (active && !canAddShopping) {
        tabletDeniedToast(showToast, 'addShopping');
        return;
      }
      setSheet({ kind: 'addShopping' });
      return;
    }
    if (kind === 'exit') {
      if (!active) {
        setActiveTab('dashboard');
      } else if (isWall) {
        setIsProfileModalOpen(true);
      } else if (settings.exitGuard === 'none') {
        leave();
      } else {
        setSheet({ kind: 'guard', purpose: 'exit' });
      }
    }
  }), [
    active,
    canAddShopping,
    isWall,
    leave,
    setActiveTab,
    setIsProfileModalOpen,
    settings.exitGuard,
    showToast
  ]);

  // Stay in tablet mode: "home" is the tablet home screen, and sections that
  // are not on this tablet lead back there.
  useEffect(() => {
    if (!active) return;
    if (activeTab === 'dashboard') {
      if (homeTab !== 'dashboard') setActiveTab(homeTab, { recordHistory: false });
      return;
    }
    if (activeTab !== homeTab && !dockIds.split(',').includes(activeTab)) {
      setActiveTab(homeTab, { recordHistory: false });
    }
  }, [active, activeTab, dockIds, homeTab, setActiveTab]);

  // Text and button size of the sections.
  useEffect(() => {
    const root = document.documentElement;
    if (active && settings.scale !== 100) {
      root.style.setProperty('--fork-tablet-scale', String(settings.scale / 100));
    } else {
      root.style.removeProperty('--fork-tablet-scale');
    }
    return () => root.style.removeProperty('--fork-tablet-scale');
  }, [active, settings.scale]);

  // Keep the screen on (needs HTTPS; the browser drops the lock when the tab
  // is hidden, so ask again when it comes back).
  useEffect(() => {
    if (!active || !settings.keepAwake || !('wakeLock' in navigator)) return undefined;
    let lock = null;
    let stopped = false;
    const acquire = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (stopped) void next.release().catch(() => {});
        else lock = next;
      } catch {
        // Battery saver or missing permission: the tablet simply sleeps as usual.
      }
    };
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release().catch(() => {});
    };
  }, [active, settings.keepAwake]);

  // Back to the home screen when nobody has touched the tablet for a while.
  useEffect(() => {
    if (!active || !settings.idleMinutes) return undefined;
    let timer = 0;
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setSheet(null);
        setActiveTab(homeTab, { recordHistory: false });
        window.scrollTo({ top: 0 });
      }, settings.idleMinutes * 60_000);
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
    events.forEach(name => window.addEventListener(name, restart, { passive: true }));
    restart();
    return () => {
      window.clearTimeout(timer);
      events.forEach(name => window.removeEventListener(name, restart));
    };
  }, [active, homeTab, setActiveTab, settings.idleMinutes]);

  const openSettings = () => {
    if (settings.exitGuard === 'none') setSheet({ kind: 'settings' });
    else setSheet({ kind: 'guard', purpose: 'settings' });
  };

  const sheets = (
    <>
      {sheet?.kind === 'guard' && (
        <TabletGuardSheet
          guard={settings.exitGuard}
          purpose={sheet.purpose}
          onClose={() => setSheet(null)}
          onPass={() => {
            if (sheet.purpose === 'exit') leave();
            else setSheet({ kind: 'settings' });
          }}
        />
      )}
      {sheet?.kind === 'settings' && (
        <TabletSettingsSheet
          tabs={sectionTabs}
          isWall={isWall}
          onClose={() => setSheet(null)}
          onLeave={leave}
          onSwitchProfile={() => {
            setSheet(null);
            setIsProfileModalOpen(true);
          }}
        />
      )}
      {sheet?.kind === 'addShopping' && (
        <TabletAddShoppingSheet onClose={() => setSheet(null)} />
      )}
    </>
  );

  if (!activeMember) return null;
  if (!active) return sheets;

  return (
    <>
      <nav className="fork-tablet-dock" aria-label={t('tablet.dock.aria')}>
        <div className="fork-tablet-dock-sections">
          <button
            type="button"
            className={activeTab === homeTab ? 'is-active' : ''}
            aria-current={activeTab === homeTab ? 'page' : undefined}
            onClick={goHome}
          >
            <Home size={24} />
            <span>{t('tablet.dock.home')}</span>
          </button>
          {dockTabs.map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                type="button"
                key={tab.id}
                className={isActive ? 'is-active' : ''}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => {
                  setActiveTab(tab.id);
                  window.scrollTo({ top: 0 });
                }}
              >
                <Icon size={24} />
                <span>{tab.label}</span>
                {tab.badge && <em>{tab.badge}</em>}
              </button>
            );
          })}
        </div>
        <div className="fork-tablet-dock-actions">
          {canAddShopping && (
            <button
              type="button"
              className="fork-tablet-dock-add"
              onClick={() => setSheet({ kind: 'addShopping' })}
            >
              <Plus size={24} />
              <span>{t('tablet.dock.addShopping')}</span>
            </button>
          )}
          <button
            type="button"
            className="fork-tablet-dock-lock"
            onClick={openSettings}
            title={t('tablet.dock.tabletTitle')}
          >
            {settings.exitGuard === 'none' ? <Settings2 size={24} /> : <Lock size={24} />}
            <span>{t('tablet.dock.tablet')}</span>
          </button>
        </div>
      </nav>
      {sheets}
    </>
  );
}
