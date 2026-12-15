// Two-way mirror between LX's shopping list and one outside list (a Home
// Assistant to-do list, a Grocy shopping list, ...). Each outside service only
// supplies a small adapter:
//
//   list()                   -> [{ id, name, quantity, done }]
//   add({ name, quantity })  -> new remote id, or null when the service does
//                               not return one (the mirror then reads the list
//                               again and links the item by name)
//   update(id, next, prev)   -> next = { name, quantity, done }
//   remove(id)
//
// LX is the hub: several mirrors (and Todoist) can run side by side and keep
// each other in step through LX. Links live in upstream's
// integration_sync_items table with a hash of each side at the last sync, so
// the mirror can tell which side changed. When both sides changed, LX wins.
//
// On the LX side an item is "open" (on the list), "done" (ticked off, kept as
// a recent item) or "off" (taken off the list).
import { createHash, randomUUID } from 'node:crypto';
import {
  archiveRecord,
  createRecord,
  deleteIntegrationSyncItem,
  getRecord,
  listIntegrationSyncItems,
  listRecords,
  saveIntegrationSyncItem,
  upsertRecord
} from '../database.js';
import { shoppingItemIcon } from '../../shared/shoppingItemIcons.js';

// Default amounts LX and other apps write, in all of LX's languages. They
// carry no information, so they are not copied anywhere.
const TRIVIAL_QUANTITIES = new Set([
  '', '1', '1x', '1 x', 'x1', '1 pc', '1 pcs', '1 stk', '1 stk.', '1 stück',
  '1 ud.', '1 ud', '1 pièce', '1 pz', '1 st', '1 szt', '1 件', '1.0', '1,0'
]);

export function normalizedName(value) {
  return String(value || '').trim().toLocaleLowerCase('de-DE').replace(/\s+/g, ' ');
}

export function cleanQuantity(value) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  return TRIVIAL_QUANTITIES.has(text.toLocaleLowerCase('de-DE')) ? '' : text.slice(0, 60);
}

/** "Milk" + "2 l" -> "Milk (2 l)"; for lists that only hold one line of text. */
export function itemLabel(name, quantity) {
  const amount = cleanQuantity(quantity);
  const cleanName = String(name || '').trim();
  return amount ? `${cleanName} (${amount})` : cleanName;
}

/** The reverse of itemLabel. */
export function parseItemLabel(text) {
  const value = String(text || '').trim();
  const match = /^(.*\S)\s*\(([^()]{1,40})\)$/.exec(value);
  if (!match) return { name: value, quantity: '' };
  return { name: match[1].trim(), quantity: cleanQuantity(match[2]) };
}

export function localShoppingState(item) {
  if (item.inCart) return 'done';
  return item.isSelected === false ? 'off' : 'open';
}

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function localHash(item) {
  return hash([String(item.name || '').trim(), cleanQuantity(item.quantity), localShoppingState(item)]);
}

function remoteHash(remote) {
  return hash([String(remote.name || '').trim(), cleanQuantity(remote.quantity), Boolean(remote.done)]);
}

function sameRemote(remote, next) {
  return (
    String(remote.name || '').trim() === String(next.name || '').trim() &&
    cleanQuantity(remote.quantity) === cleanQuantity(next.quantity) &&
    Boolean(remote.done) === Boolean(next.done)
  );
}

export function emptyMirrorStats() {
  return { imported: 0, exported: 0, updatedLocal: 0, updatedRemote: 0, deletedLocal: 0, deletedRemote: 0, linked: 0 };
}

/**
 * Runs one sync. Call it inside runWithChangeOrigin(<origin>) so the mirror's
 * own LX changes do not schedule another run of the same mirror.
 *
 * options.removeTicked: when an item is ticked off in LX, remove it from the
 * outside list instead of ticking it off there.
 */
export async function mirrorShoppingList({
  familyId,
  provider,
  adapter,
  idPrefix,
  removeTicked = false,
  stats = emptyMirrorStats()
}) {
  const locals = listRecords(familyId, 'shoppingItems').filter(
    item => (item.household || 'familie') === 'familie' && item.source !== 'bring'
  );
  const localById = new Map(locals.map(item => [item.id, item]));
  let remotes = await adapter.list();
  const remoteById = new Map(remotes.map(remote => [String(remote.id), remote]));
  const mappings = listIntegrationSyncItems(familyId, provider, 'shopping');
  const mappedLocal = new Set();
  const mappedRemote = new Set();

  const save = (local, remote) => {
    saveIntegrationSyncItem(familyId, provider, 'shopping', {
      localId: local.id,
      remoteHref: String(remote.id),
      remoteEtag: remote.done ? 'done' : 'open',
      localHash: localHash(local),
      remoteHash: remoteHash(remote)
    });
  };
  const drop = localId => deleteIntegrationSyncItem(familyId, provider, 'shopping', localId);
  // Re-read before writing: another sync may have changed the item meanwhile.
  const updateLocal = (local, changes) => {
    const fresh = getRecord(familyId, 'shoppingItems', local.id) || local;
    return upsertRecord(familyId, 'shoppingItems', { ...fresh, ...changes, updatedAt: Date.now() });
  };
  const nextFor = local => ({
    name: String(local.name || '').trim(),
    quantity: cleanQuantity(local.quantity),
    done: localShoppingState(local) === 'done'
  });

  // 1. Items that are already linked.
  for (const mapping of mappings) {
    const local = localById.get(mapping.localId);
    const remote = remoteById.get(String(mapping.remoteHref));
    if (local) mappedLocal.add(local.id);
    if (remote) mappedRemote.add(String(remote.id));

    if (!local) {
      // Deleted in LX.
      if (remote) {
        await adapter.remove(remote.id);
        stats.deletedRemote += 1;
      }
      drop(mapping.localId);
      continue;
    }
    const state = localShoppingState(local);
    if (!remote) {
      // Removed from the outside list. An open item leaves the LX list too;
      // a ticked one stays in LX as a recent item.
      if (state === 'open') {
        archiveRecord(familyId, 'shoppingItems', local.id);
        stats.deletedLocal += 1;
      }
      drop(local.id);
      continue;
    }
    if (state === 'off' || (state === 'done' && removeTicked)) {
      await adapter.remove(remote.id);
      stats.deletedRemote += 1;
      drop(local.id);
      continue;
    }

    const localChanged = localHash(local) !== mapping.localHash;
    const remoteChanged = remoteHash(remote) !== mapping.remoteHash;
    if (localChanged) {
      const next = nextFor(local);
      if (!sameRemote(remote, next)) {
        await adapter.update(remote.id, next, remote);
        stats.updatedRemote += 1;
      }
      save(local, { ...remote, ...next });
    } else if (remoteChanged) {
      const changes = {};
      const remoteName = String(remote.name || '').trim();
      if (remoteName && remoteName !== String(local.name || '').trim()) {
        changes.name = remoteName.slice(0, 160);
      }
      if (cleanQuantity(remote.quantity) !== cleanQuantity(local.quantity)) {
        changes.quantity = cleanQuantity(remote.quantity);
      }
      if (Boolean(remote.done) !== (state === 'done')) {
        changes.inCart = Boolean(remote.done);
        changes.isSelected = true;
      }
      if (Object.keys(changes).length) {
        const updated = updateLocal(local, changes);
        stats.updatedLocal += 1;
        if (remote.done && removeTicked) {
          await adapter.remove(remote.id);
          stats.deletedRemote += 1;
          drop(local.id);
          continue;
        }
        save(updated, remote);
      } else {
        save(local, remote);
      }
    }
  }

  // 2. LX items that are on the list but not linked yet.
  const unlinked = () => remotes.filter(remote => !mappedRemote.has(String(remote.id)));
  const waitingForId = [];
  for (const local of locals) {
    if (mappedLocal.has(local.id) || !local.name || localShoppingState(local) !== 'open') continue;
    const candidates = unlinked().filter(remote => normalizedName(remote.name) === normalizedName(local.name));
    const match = candidates.find(remote => !remote.done) || candidates[0];
    mappedLocal.add(local.id);
    if (match) {
      mappedRemote.add(String(match.id));
      let linkedLocal = local;
      let linked = match;
      const localAmount = cleanQuantity(local.quantity);
      const remoteAmount = cleanQuantity(match.quantity);
      if (!localAmount && remoteAmount) {
        // Only the other side knows how much: take it.
        linkedLocal = updateLocal(local, { quantity: remoteAmount });
        stats.updatedLocal += 1;
      }
      const next = nextFor(linkedLocal);
      // Ticked off out there but on the list in LX, or a different amount:
      // LX wins.
      if (!sameRemote(match, next)) {
        await adapter.update(match.id, next, match);
        linked = { ...match, ...next };
        stats.updatedRemote += 1;
      }
      save(linkedLocal, linked);
      stats.linked += 1;
      continue;
    }
    const next = nextFor(local);
    const id = await adapter.add({ name: next.name, quantity: next.quantity });
    stats.exported += 1;
    if (id === null || id === undefined || id === '') {
      waitingForId.push(local);
    } else {
      mappedRemote.add(String(id));
      save(local, { id, ...next });
    }
  }
  if (waitingForId.length) {
    remotes = await adapter.list();
    for (const local of waitingForId) {
      const match = unlinked().find(
        remote => !remote.done && normalizedName(remote.name) === normalizedName(local.name)
      );
      if (!match) continue;
      mappedRemote.add(String(match.id));
      save(local, match);
    }
  }

  // 3. Outside items that are not linked yet. Ticked-off ones are history and
  //    stay out there.
  for (const remote of unlinked()) {
    if (remote.done || !String(remote.name || '').trim()) continue;
    mappedRemote.add(String(remote.id));
    const quantity = cleanQuantity(remote.quantity);
    // Put a known item back on the list instead of adding it twice.
    const known = locals.find(
      local => !mappedLocal.has(local.id) && normalizedName(local.name) === normalizedName(remote.name)
    );
    if (known) {
      mappedLocal.add(known.id);
      const updated = updateLocal(known, {
        isSelected: true,
        inCart: false,
        ...(quantity ? { quantity } : {})
      });
      save(updated, remote);
      stats.imported += 1;
      continue;
    }
    const name = String(remote.name).trim().slice(0, 160);
    const created = createRecord(familyId, 'shoppingItems', {
      id: `${idPrefix}-${randomUUID()}`,
      name,
      quantity,
      icon: shoppingItemIcon(name),
      category: 'Vorräte',
      isSelected: true,
      inCart: false,
      household: 'familie',
      sortOrder: locals.length + stats.imported,
      updatedAt: Date.now()
    });
    mappedLocal.add(created.id);
    save(created, remote);
    stats.imported += 1;
  }
  return stats;
}
