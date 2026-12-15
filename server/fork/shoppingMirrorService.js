// Runs one kind of shopping-list mirror (Home Assistant to-do, Grocy) for all
// families: right after LX changes (debounced), on a regular poll, and on
// "sync now". Status (last sync, last error) stays in memory, because saving
// it on every poll would make every device reload.
import { getIntegration, listIntegrationsByProvider } from '../database.js';
import { runWithChangeOrigin } from './changeHub.js';
import { forkError } from './messages.js';
import { emptyMirrorStats, mirrorShoppingList } from './shoppingMirror.js';

export function createShoppingMirrorService({
  provider,
  origin,
  idPrefix,
  label,
  notConnectedKey,
  // (familyId, integration) -> { adapter, removeTicked } ; may throw
  prepare,
  publishFamilyChange = () => {},
  debounceMs = 3_000
}) {
  const running = new Map();
  const pending = new Map();
  const quiet = new Map();
  let stopped = false;

  function integration(familyId) {
    return getIntegration(familyId, provider);
  }

  function isActive(entry) {
    return Boolean(entry?.config?.enabled) && !getIntegration(entry.familyId, 'bring');
  }

  function runStatus(familyId) {
    const info = quiet.get(familyId) || {};
    return {
      lastSyncAt: info.lastSyncAt || 0,
      lastError: info.lastError || '',
      lastStats: info.lastStats || null,
      bringConnected: Boolean(getIntegration(familyId, 'bring'))
    };
  }

  function forget(familyId) {
    quiet.delete(familyId);
    clearTimeout(pending.get(familyId));
    pending.delete(familyId);
  }

  async function runSync(familyId) {
    const entry = integration(familyId);
    if (!entry) throw forkError(notConnectedKey, 404);
    if (getIntegration(familyId, 'bring')) throw forkError('shoppingBringConflict', 409);
    const stats = emptyMirrorStats();
    try {
      const { adapter, removeTicked } = await prepare(familyId, entry);
      await runWithChangeOrigin(origin, () =>
        mirrorShoppingList({ familyId, provider, adapter, idPrefix, removeTicked, stats })
      );
      quiet.set(familyId, { lastSyncAt: Date.now(), lastError: '', lastStats: stats });
      if (stats.imported || stats.updatedLocal || stats.deletedLocal) {
        publishFamilyChange(familyId, 'shoppingItems');
      }
      return stats;
    } catch (error) {
      quiet.set(familyId, {
        ...(quiet.get(familyId) || {}),
        lastError: String(error.message || error).slice(0, 300)
      });
      throw error;
    }
  }

  // Runs of one family wait for each other instead of overlapping.
  function syncFamily(familyId) {
    const previous = running.get(familyId) || Promise.resolve();
    const run = previous.catch(() => {}).then(() => runSync(familyId));
    running.set(familyId, run);
    const clear = () => {
      if (running.get(familyId) === run) running.delete(familyId);
    };
    run.then(clear, clear);
    return run;
  }

  function scheduleSync(familyId) {
    if (stopped || pending.has(familyId)) return;
    const timer = setTimeout(() => {
      pending.delete(familyId);
      if (running.has(familyId)) {
        scheduleSync(familyId);
        return;
      }
      syncFamily(familyId).catch(error => {
        console.warn(`[fork] ${label} sync failed:`, error.message);
      });
    }, debounceMs);
    timer.unref?.();
    pending.set(familyId, timer);
  }

  function handleRecordChange(change) {
    if (change.origin === origin || change.type !== 'shoppingItems') return;
    if (isActive(integration(change.familyId))) scheduleSync(change.familyId);
  }

  async function sweep() {
    for (const entry of listIntegrationsByProvider(provider)) {
      if (stopped) return;
      if (!isActive(entry) || running.has(entry.familyId)) continue;
      await syncFamily(entry.familyId).catch(error => {
        console.warn(`[fork] ${label} sync failed:`, error.message);
      });
    }
  }

  function stop() {
    stopped = true;
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
  }

  return { integration, runStatus, forget, syncFamily, handleRecordChange, sweep, stop };
}
