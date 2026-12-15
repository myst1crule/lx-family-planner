// Fork: tablet mode is a setting of this device (browser), so a kitchen
// tablet stays a kitchen tablet across reloads, profile switches and sign-ins.
// Nothing here is a security boundary: for a tablet that must not change
// things, use a wall-display profile, whose limits the server enforces.
import { useSyncExternalStore } from 'react';
import { normalizePeople } from '../../../shared/tabletPeople.js';
import { forkRequest } from '../forkApi';

const STORAGE_KEY = 'lx_fork_tablet_v1';

export const EXIT_GUARDS = ['hold', 'pin', 'none'];
export const IDLE_MINUTES = [0, 1, 2, 5, 10];
export const SCALE_STEPS = [100, 115, 130, 150];
// Sections that stay off a shared tablet until someone ticks them.
const PRIVATE_SECTIONS = new Set(['admin', 'cloud', 'mail']);

export const DEFAULT_TABLET_SETTINGS = Object.freeze({
  active: false,
  exitGuard: 'hold',
  // null = every section the profile may open, except the private ones.
  sections: null,
  // Whose events, tasks and routines are shown (shared/tabletPeople.js).
  people: Object.freeze(normalizePeople(null)),
  checkTasks: true,
  checkShopping: true,
  addShopping: true,
  addEvents: true,
  keepAwake: true,
  idleMinutes: 0,
  scale: 100
});

const DEFAULT_WALL = Object.freeze({
  checkTasks: true,
  checkShopping: true,
  addShopping: false,
  showRoutines: false
});

function normalize(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const flag = key =>
    typeof value[key] === 'boolean' ? value[key] : DEFAULT_TABLET_SETTINGS[key];
  return {
    active: flag('active'),
    exitGuard: EXIT_GUARDS.includes(value.exitGuard) ? value.exitGuard : 'hold',
    sections: Array.isArray(value.sections)
      ? value.sections.filter(entry => typeof entry === 'string').slice(0, 40)
      : null,
    people: normalizePeople(value.people),
    checkTasks: flag('checkTasks'),
    checkShopping: flag('checkShopping'),
    addShopping: flag('addShopping'),
    addEvents: flag('addEvents'),
    keepAwake: flag('keepAwake'),
    idleMinutes: IDLE_MINUTES.includes(value.idleMinutes) ? value.idleMinutes : 0,
    scale: SCALE_STEPS.includes(value.scale) ? value.scale : 100
  };
}

function readStored() {
  try {
    return normalize(JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null'));
  } catch {
    return normalize(null);
  }
}

let settings = typeof window === 'undefined' ? normalize(null) : readStored();
const settingsListeners = new Set();

function emitSettings() {
  settingsListeners.forEach(listener => listener());
}

function subscribeSettings(listener) {
  settingsListeners.add(listener);
  return () => settingsListeners.delete(listener);
}

if (typeof window !== 'undefined') {
  // Another tab of the same browser changed the setting.
  window.addEventListener('storage', event => {
    if (event.key !== STORAGE_KEY) return;
    settings = readStored();
    emitSettings();
  });
}

export function getTabletSettings() {
  return settings;
}

export function updateTabletSettings(changes) {
  settings = normalize({ ...settings, ...changes });
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private browsing: the setting then lasts until the page is closed.
  }
  emitSettings();
  return settings;
}

export function useTabletSettings() {
  return useSyncExternalStore(subscribeSettings, getTabletSettings, getTabletSettings);
}

// --- What parents allow the wall display to do (from the server) -----------

let serverState = { loaded: false, wall: DEFAULT_WALL, parentPinSet: false };
const serverListeners = new Set();

function subscribeServer(listener) {
  serverListeners.add(listener);
  return () => serverListeners.delete(listener);
}

function getServerState() {
  return serverState;
}

export function setTabletServerState(data) {
  serverState = {
    loaded: true,
    wall: { ...DEFAULT_WALL, ...(data?.wall || {}) },
    parentPinSet: Boolean(data?.parentPinSet)
  };
  serverListeners.forEach(listener => listener());
  return serverState;
}

let pendingRefresh = null;

export function refreshTabletServerState() {
  if (!pendingRefresh) {
    pendingRefresh = forkRequest('/api/fork/tablet')
      .then(setTabletServerState)
      .catch(() => serverState)
      .finally(() => {
        pendingRefresh = null;
      });
  }
  return pendingRefresh;
}

export function useTabletServerState() {
  return useSyncExternalStore(subscribeServer, getServerState, getServerState);
}

// --- Derived state ---------------------------------------------------------

/** A wall display is always a tablet; other profiles follow the device setting. */
export function tabletModeActive(current, member) {
  return Boolean(member) && (member.role === 'wall' || current.active);
}

/** What may be changed from this tablet with the current profile. */
export function tabletPermissions(current, server, member) {
  if (member?.role === 'wall') {
    return {
      checkTasks: server.wall.checkTasks,
      checkShopping: server.wall.checkShopping,
      addShopping: server.wall.addShopping,
      addEvents: false
    };
  }
  return {
    checkTasks: current.checkTasks,
    checkShopping: current.checkShopping,
    addShopping: current.addShopping,
    addEvents: current.addEvents
  };
}

/** Sections shown in the dock, in navigation order. `tabs` excludes "home". */
export function tabletSections(current, tabs) {
  if (Array.isArray(current.sections)) {
    const chosen = new Set(current.sections);
    return tabs.filter(tab => chosen.has(tab.id));
  }
  return tabs.filter(tab => !PRIVATE_SECTIONS.has(tab.id));
}

// --- Requests from other parts of the app to the tablet shell ---------------

const requestListeners = new Set();

/** kind: 'exit' | 'settings' | 'addShopping' */
export function requestTabletAction(kind) {
  requestListeners.forEach(listener => listener(kind));
}

export function onTabletAction(listener) {
  requestListeners.add(listener);
  return () => requestListeners.delete(listener);
}
