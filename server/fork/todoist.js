// Two-way Todoist sync for chores (LX tasks) and the shopping list.
//
// Each linked item is tracked in upstream's integration_sync_items table:
//   localId    = LX record id
//   remoteHref = Todoist task id
//   remoteEtag = last known completion state ("open" or "done")
//   localHash  = hash of the LX fields at the last sync
//   remoteHash = hash of the Todoist fields at the last sync
// Comparing those hashes tells which side changed. When both sides changed,
// LX wins.
import { createHash, randomUUID } from 'node:crypto';
import {
  archiveRecord,
  createRecord,
  deleteIntegration,
  deleteIntegrationSyncItem,
  getIntegration,
  getMember,
  getMembers,
  listIntegrationSyncItems,
  listIntegrationsByProvider,
  listRecords,
  saveIntegration,
  saveIntegrationSyncItem,
  toggleTaskRecord,
  upsertRecord
} from '../database.js';
import { shoppingItemIcon } from '../../shared/shoppingItemIcons.js';
import { runWithChangeOrigin } from './changeHub.js';
import { dateKeyInZone, familyTimeZone, timeInZone, zonedDateTimeToUtc } from './familySummary.js';
import { forkMessage } from './messages.js';
import { RemoteApiError, jsonRequest } from './net.js';

export const TODOIST_PROVIDER = 'fork-todoist';
const ORIGIN = 'todoist';
const DEBOUNCE_MS = 5_000;
const MAX_ITEMS = 500;

function apiBase() {
  return String(process.env.FORK_TODOIST_API_BASE || 'https://api.todoist.com/api/v1').replace(/\/+$/, '');
}

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function normalizedName(value) {
  return String(value || '').trim().toLocaleLowerCase('de-DE').replace(/\s+/g, ' ');
}

export function createTodoistClient(token, fetchImpl) {
  async function call(path, { method = 'GET', body, query } = {}) {
    const url = new URL(`${apiBase()}${path}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    try {
      return await jsonRequest(url.toString(), {
        method,
        body,
        headers: { Authorization: `Bearer ${token}` },
        fetchImpl
      });
    } catch (error) {
      if (error instanceof RemoteApiError) {
        const key = error.remoteStatus === 401 || error.remoteStatus === 403
          ? 'todoistRejected'
          : 'todoistUnavailable';
        const wrapped = new Error(forkMessage(key));
        wrapped.statusCode = error.remoteStatus === 401 || error.remoteStatus === 403 ? 400 : 502;
        wrapped.remoteStatus = error.remoteStatus;
        throw wrapped;
      }
      throw error;
    }
  }

  async function paginate(path, query = {}) {
    const items = [];
    let cursor = '';
    for (let page = 0; page < 20; page += 1) {
      const data = await call(path, { query: { ...query, limit: 200, cursor } });
      const results = Array.isArray(data) ? data : data?.results || [];
      items.push(...results);
      cursor = Array.isArray(data) ? '' : data?.next_cursor || '';
      if (!cursor || items.length >= MAX_ITEMS) break;
    }
    return items.slice(0, MAX_ITEMS);
  }

  return {
    listProjects: () => paginate('/projects'),
    createProject: name => call('/projects', { method: 'POST', body: { name } }),
    listActiveTasks: projectId => paginate('/tasks', { project_id: projectId }),
    async getTask(id) {
      try {
        return await call(`/tasks/${encodeURIComponent(id)}`);
      } catch (error) {
        if (error.remoteStatus === 404) return null;
        throw error;
      }
    },
    addTask: body => call('/tasks', { method: 'POST', body }),
    updateTask: (id, body) => call(`/tasks/${encodeURIComponent(id)}`, { method: 'POST', body }),
    closeTask: id => call(`/tasks/${encodeURIComponent(id)}/close`, { method: 'POST' }),
    reopenTask: id => call(`/tasks/${encodeURIComponent(id)}/reopen`, { method: 'POST' }),
    async deleteTask(id) {
      try {
        await call(`/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
      } catch (error) {
        if (error.remoteStatus !== 404) throw error;
      }
    }
  };
}

// ---- field mapping --------------------------------------------------------

export function todoistDueFromTask(task, timeZone = familyTimeZone()) {
  if (!task?.dueDate) return {};
  if (task.dueTime) {
    return { due_datetime: zonedDateTimeToUtc(task.dueDate, task.dueTime, timeZone).toISOString() };
  }
  return { due_date: String(task.dueDate).slice(0, 10) };
}

export function localDueFromTodoist(due, timeZone = familyTimeZone()) {
  const raw = String(due?.datetime || due?.date || '');
  if (!raw) return { dueDate: '', dueTime: '' };
  if (raw.length <= 10) return { dueDate: raw.slice(0, 10), dueTime: '' };
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw)) {
    const instant = new Date(raw);
    if (!Number.isNaN(instant.getTime())) {
      return { dueDate: dateKeyInZone(instant, timeZone), dueTime: timeInZone(instant, timeZone) };
    }
  }
  return { dueDate: raw.slice(0, 10), dueTime: raw.slice(11, 16) };
}

function taskDescription(task, memberName) {
  const meta = [
    memberName ? `👤 ${memberName}` : '',
    Number(task.stars || 0) > 0 ? `⭐ ${Number(task.stars)}` : '',
    task.completionStatus === 'pending_approval' ? '⏳ wartet auf Freigabe / awaiting approval' : ''
  ].filter(Boolean).join(' · ');
  return [meta, task.description || ''].filter(Boolean).join('\n\n').slice(0, 15_000);
}

const localTaskHash = (task, memberName) => hash({
  title: task.title || '',
  description: taskDescription(task, memberName),
  dueDate: task.dueDate || '',
  dueTime: task.dueTime || ''
});
const remoteTaskHash = remote => hash({
  content: remote.content || '',
  due: localDueFromTodoist(remote.due)
});
const localShoppingHash = item => hash({ name: item.name || '', quantity: item.quantity || '' });
const remoteShoppingHash = remote => hash({ name: remote.content || '', quantity: remote.description || '' });

// ---- service ----------------------------------------------------------------

export function createTodoistSync({ encryptJson, decryptJson, publishFamilyChange = () => {}, fetchImpl }) {
  const running = new Map();
  const pending = new Map();
  let stopped = false;

  function integration(familyId) {
    return getIntegration(familyId, TODOIST_PROVIDER);
  }

  function clientFor(familyId) {
    const current = integration(familyId);
    if (!current) {
      const error = new Error(forkMessage('todoistNotConnected'));
      error.statusCode = 404;
      throw error;
    }
    return createTodoistClient(decryptJson(current.secretEncrypted).token, fetchImpl);
  }

  function bringManagesShopping(familyId) {
    return Boolean(getIntegration(familyId, 'bring'));
  }

  function status(familyId) {
    const current = integration(familyId);
    if (!current) return { connected: false, bringConnected: bringManagesShopping(familyId) };
    const config = current.config || {};
    return {
      connected: true,
      bringConnected: bringManagesShopping(familyId),
      syncTasks: Boolean(config.syncTasks),
      tasksProjectId: config.tasksProjectId || '',
      tasksProjectName: config.tasksProjectName || '',
      taskMemberIds: config.taskMemberIds || [],
      defaultMemberId: config.defaultMemberId || config.actorMemberId || '',
      syncShopping: Boolean(config.syncShopping),
      shoppingProjectId: config.shoppingProjectId || '',
      shoppingProjectName: config.shoppingProjectName || '',
      lastSyncAt: config.lastSyncAt || 0,
      lastError: config.lastError || '',
      lastStats: config.lastStats || null
    };
  }

  function updateConfig(familyId, changes) {
    const current = integration(familyId);
    if (!current) return;
    saveIntegration(familyId, TODOIST_PROVIDER, { ...current.config, ...changes }, current.secretEncrypted);
  }

  async function connect(familyId, memberId, token) {
    const clean = String(token || '').trim();
    if (!clean) {
      const error = new Error(forkMessage('todoistTokenRequired'));
      error.statusCode = 400;
      throw error;
    }
    const client = createTodoistClient(clean, fetchImpl);
    const projects = await client.listProjects();
    const existing = integration(familyId)?.config || {};
    saveIntegration(
      familyId,
      TODOIST_PROVIDER,
      {
        syncTasks: false,
        syncShopping: false,
        taskMemberIds: [],
        ...existing,
        actorMemberId: memberId,
        connectedAt: Date.now(),
        lastError: ''
      },
      encryptJson({ token: clean })
    );
    return { status: status(familyId), projects: projects.map(publicProject) };
  }

  function publicProject(project) {
    return { id: String(project.id), name: project.name || '', color: project.color || '', isInbox: Boolean(project.inbox_project || project.is_inbox_project) };
  }

  async function projects(familyId) {
    return (await clientFor(familyId).listProjects()).map(publicProject);
  }

  async function ensureProject(client, projectId, fallbackName) {
    if (projectId) return { id: String(projectId), created: false };
    const project = await client.createProject(fallbackName);
    return { id: String(project.id), name: project.name, created: true };
  }

  async function configure(familyId, settings = {}) {
    const current = integration(familyId);
    if (!current) {
      const error = new Error(forkMessage('todoistNotConnected'));
      error.statusCode = 404;
      throw error;
    }
    const client = clientFor(familyId);
    const config = { ...current.config };
    const allProjects = await client.listProjects();
    const projectName = id => allProjects.find(project => String(project.id) === String(id))?.name || '';
    const memberIds = new Set(getMembers(familyId).map(member => member.id));

    if (settings.syncShopping && bringManagesShopping(familyId)) {
      const error = new Error(forkMessage('todoistBringConflict'));
      error.statusCode = 409;
      throw error;
    }
    config.syncTasks = Boolean(settings.syncTasks);
    config.syncShopping = Boolean(settings.syncShopping);
    config.taskMemberIds = Array.isArray(settings.taskMemberIds)
      ? settings.taskMemberIds.filter(id => memberIds.has(id))
      : config.taskMemberIds || [];
    if (settings.defaultMemberId && memberIds.has(settings.defaultMemberId)) {
      config.defaultMemberId = settings.defaultMemberId;
    }
    if (config.syncTasks) {
      const project = await ensureProject(client, settings.tasksProjectId, forkMessage('todoistTasksProject'));
      if (String(project.id) !== String(config.tasksProjectId || '')) {
        clearMappings(familyId, 'tasks');
      }
      config.tasksProjectId = project.id;
      config.tasksProjectName = project.name || projectName(project.id);
    }
    if (config.syncShopping) {
      const project = await ensureProject(client, settings.shoppingProjectId, forkMessage('todoistShoppingProject'));
      if (String(project.id) !== String(config.shoppingProjectId || '')) {
        clearMappings(familyId, 'shopping');
      }
      config.shoppingProjectId = project.id;
      config.shoppingProjectName = project.name || projectName(project.id);
    }
    saveIntegration(familyId, TODOIST_PROVIDER, config, current.secretEncrypted);
    return status(familyId);
  }

  function clearMappings(familyId, itemType) {
    for (const mapping of listIntegrationSyncItems(familyId, TODOIST_PROVIDER, itemType)) {
      deleteIntegrationSyncItem(familyId, TODOIST_PROVIDER, itemType, mapping.localId);
    }
  }

  function disconnect(familyId) {
    return deleteIntegration(familyId, TODOIST_PROVIDER);
  }

  // ---- shopping -------------------------------------------------------------

  async function syncShopping(familyId, client, config, stats) {
    const projectId = config.shoppingProjectId;
    const locals = listRecords(familyId, 'shoppingItems').filter(
      item => (item.household || 'familie') === 'familie' && item.source !== 'bring'
    );
    const localById = new Map(locals.map(item => [item.id, item]));
    const remotes = await client.listActiveTasks(projectId);
    const remoteById = new Map(remotes.map(task => [String(task.id), task]));
    const mappings = listIntegrationSyncItems(familyId, TODOIST_PROVIDER, 'shopping');
    const mappedLocal = new Set();
    const mappedRemote = new Set();
    const save = (item, remote, state) => {
      saveIntegrationSyncItem(familyId, TODOIST_PROVIDER, 'shopping', {
        localId: item.id,
        remoteHref: String(remote.id ?? remote),
        remoteEtag: state,
        localHash: localShoppingHash(item),
        remoteHash: typeof remote === 'object' ? remoteShoppingHash(remote) : remoteShoppingHash({ content: item.name, description: item.quantity })
      });
    };
    const drop = localId => deleteIntegrationSyncItem(familyId, TODOIST_PROVIDER, 'shopping', localId);

    for (const mapping of mappings) {
      const local = localById.get(mapping.localId);
      const remote = remoteById.get(mapping.remoteHref);
      mappedLocal.add(mapping.localId);
      mappedRemote.add(mapping.remoteHref);
      const lastState = mapping.remoteEtag || 'open';
      if (!local) {
        if (remote) {
          await client.deleteTask(remote.id);
          stats.deletedRemote += 1;
        }
        drop(mapping.localId);
        continue;
      }
      if (local.isSelected === false && !local.inCart) {
        // Taken off the LX list.
        if (remote) {
          await client.deleteTask(remote.id);
          stats.deletedRemote += 1;
        }
        drop(mapping.localId);
        continue;
      }
      if (!remote) {
        if (lastState === 'done') {
          if (!local.inCart) {
            await client.reopenTask(mapping.remoteHref);
            stats.updatedRemote += 1;
            save(local, mapping.remoteHref, 'open');
          }
          continue;
        }
        const fetched = await client.getTask(mapping.remoteHref);
        if (fetched && fetched.checked && !fetched.is_deleted) {
          if (!local.inCart) {
            const updated = upsertRecord(familyId, 'shoppingItems', { ...local, inCart: true, updatedAt: Date.now() });
            stats.updatedLocal += 1;
            save(updated, fetched, 'done');
          } else {
            save(local, fetched, 'done');
          }
        } else {
          archiveRecord(familyId, 'shoppingItems', local.id);
          stats.deletedLocal += 1;
          drop(mapping.localId);
        }
        continue;
      }
      if (lastState === 'done') {
        // Reopened in Todoist.
        const updated = local.inCart
          ? upsertRecord(familyId, 'shoppingItems', { ...local, inCart: false, updatedAt: Date.now() })
          : local;
        if (local.inCart) stats.updatedLocal += 1;
        save(updated, remote, 'open');
        continue;
      }
      if (local.inCart) {
        await client.closeTask(remote.id);
        stats.updatedRemote += 1;
        save(local, remote, 'done');
        continue;
      }
      const localChanged = localShoppingHash(local) !== mapping.localHash;
      const remoteChanged = remoteShoppingHash(remote) !== mapping.remoteHash;
      if (localChanged) {
        const updatedRemote = await client.updateTask(remote.id, {
          content: local.name || '',
          description: local.quantity || ''
        });
        stats.updatedRemote += 1;
        save(local, updatedRemote || { ...remote, content: local.name, description: local.quantity }, 'open');
      } else if (remoteChanged) {
        const updated = upsertRecord(familyId, 'shoppingItems', {
          ...local,
          name: String(remote.content || local.name).slice(0, 160),
          quantity: String(remote.description || '').slice(0, 160),
          updatedAt: Date.now()
        });
        stats.updatedLocal += 1;
        save(updated, remote, 'open');
      }
    }

    const unmappedRemote = remotes.filter(task => !mappedRemote.has(String(task.id)));
    const remoteByName = new Map(unmappedRemote.map(task => [normalizedName(task.content), task]));
    for (const local of locals) {
      if (mappedLocal.has(local.id) || local.inCart || local.isSelected === false || !local.name) continue;
      const match = remoteByName.get(normalizedName(local.name));
      if (match) {
        remoteByName.delete(normalizedName(local.name));
        mappedRemote.add(String(match.id));
        save(local, match, 'open');
        stats.linked += 1;
        continue;
      }
      const created = await client.addTask({
        content: local.name,
        description: local.quantity || '',
        project_id: projectId
      });
      save(local, created, 'open');
      mappedRemote.add(String(created.id));
      stats.exported += 1;
    }
    let sortOrder = locals.length;
    for (const remote of unmappedRemote) {
      if (mappedRemote.has(String(remote.id))) continue;
      const item = createRecord(familyId, 'shoppingItems', {
        id: `shopping-todoist-${randomUUID()}`,
        name: String(remote.content || '').slice(0, 160),
        quantity: String(remote.description || '').slice(0, 160),
        icon: shoppingItemIcon(remote.content || ''),
        category: 'Todoist',
        isSelected: true,
        inCart: false,
        household: 'familie',
        sortOrder: sortOrder++,
        updatedAt: Date.now()
      });
      save(item, remote, 'open');
      stats.imported += 1;
    }
  }

  // ---- chores -----------------------------------------------------------------

  async function syncTasks(familyId, client, config, stats) {
    const projectId = config.tasksProjectId;
    const members = getMembers(familyId);
    const memberName = id => members.find(member => member.id === id)?.name || '';
    const filter = new Set(config.taskMemberIds || []);
    const eligible = task => !filter.size || filter.has(task.memberId) ||
      (Array.isArray(task.eligibleMemberIds) && task.eligibleMemberIds.some(id => filter.has(id)));
    const locals = listRecords(familyId, 'tasks').filter(eligible);
    const localById = new Map(locals.map(task => [task.id, task]));
    const remotes = await client.listActiveTasks(projectId);
    const remoteById = new Map(remotes.map(task => [String(task.id), task]));
    const mappings = listIntegrationSyncItems(familyId, TODOIST_PROVIDER, 'tasks');
    const actorMemberId = config.actorMemberId || '';
    const mappedLocal = new Set();
    const mappedRemote = new Set();
    const remoteFields = task => ({
      content: task.title || '',
      description: taskDescription(task, memberName(task.memberId)),
      ...todoistDueFromTask(task)
    });
    const save = (task, remote, state) => {
      saveIntegrationSyncItem(familyId, TODOIST_PROVIDER, 'tasks', {
        localId: task.id,
        remoteHref: String(remote.id),
        remoteEtag: state,
        localHash: localTaskHash(task, memberName(task.memberId)),
        remoteHash: remoteTaskHash(remote)
      });
    };
    const drop = localId => deleteIntegrationSyncItem(familyId, TODOIST_PROVIDER, 'tasks', localId);
    const setCompleted = (task, completed) => {
      if (Boolean(task.completed) === completed) return task;
      const result = toggleTaskRecord(familyId, task.id, actorMemberId, task.memberId);
      stats.updatedLocal += 1;
      return result?.task || task;
    };

    for (const mapping of mappings) {
      let local = localById.get(mapping.localId);
      const remote = remoteById.get(mapping.remoteHref);
      mappedLocal.add(mapping.localId);
      mappedRemote.add(mapping.remoteHref);
      const lastState = mapping.remoteEtag || 'open';
      if (!local) {
        if (remote) {
          await client.deleteTask(remote.id);
          stats.deletedRemote += 1;
        }
        drop(mapping.localId);
        continue;
      }
      if (!remote) {
        if (lastState === 'done') {
          if (!local.completed) {
            await client.reopenTask(mapping.remoteHref);
            stats.updatedRemote += 1;
            const reopened = await client.getTask(mapping.remoteHref);
            if (reopened) save(local, reopened, 'open');
            else drop(mapping.localId);
          }
          continue;
        }
        const fetched = await client.getTask(mapping.remoteHref);
        if (fetched && fetched.checked && !fetched.is_deleted) {
          local = setCompleted(local, true);
          save(local, fetched, 'done');
        } else {
          archiveRecord(familyId, 'tasks', local.id);
          stats.deletedLocal += 1;
          drop(mapping.localId);
        }
        continue;
      }
      if (lastState === 'done') {
        local = setCompleted(local, false);
        save(local, remote, 'open');
        continue;
      }
      if (local.completed) {
        await client.closeTask(remote.id);
        stats.updatedRemote += 1;
        save(local, remote, 'done');
        continue;
      }
      const localChanged = localTaskHash(local, memberName(local.memberId)) !== mapping.localHash;
      const remoteChanged = remoteTaskHash(remote) !== mapping.remoteHash;
      if (localChanged) {
        const fields = remoteFields(local);
        if (!local.dueDate) fields.due_string = 'no date';
        const updated = await client.updateTask(remote.id, fields);
        stats.updatedRemote += 1;
        save(local, updated || remote, 'open');
      } else if (remoteChanged) {
        const due = localDueFromTodoist(remote.due);
        local = upsertRecord(familyId, 'tasks', {
          ...local,
          title: String(remote.content || local.title).slice(0, 200),
          dueDate: due.dueDate,
          dueTime: due.dueTime
        });
        stats.updatedLocal += 1;
        save(local, remote, 'open');
      }
    }

    const unmappedRemote = remotes.filter(task => !mappedRemote.has(String(task.id)));
    const remoteByName = new Map(unmappedRemote.map(task => [normalizedName(task.content), task]));
    for (const local of locals) {
      if (mappedLocal.has(local.id) || local.completed || !local.title) continue;
      const match = remoteByName.get(normalizedName(local.title));
      if (match) {
        remoteByName.delete(normalizedName(local.title));
        mappedRemote.add(String(match.id));
        save(local, match, 'open');
        stats.linked += 1;
        continue;
      }
      const created = await client.addTask({ ...remoteFields(local), project_id: projectId });
      save(local, created, 'open');
      mappedRemote.add(String(created.id));
      stats.exported += 1;
    }

    const defaultMember = getMember(familyId, config.defaultMemberId || actorMemberId);
    if (!defaultMember) return;
    for (const remote of unmappedRemote) {
      if (mappedRemote.has(String(remote.id))) continue;
      const due = localDueFromTodoist(remote.due);
      const actor = getMember(familyId, actorMemberId);
      const task = createRecord(familyId, 'tasks', {
        id: `task-todoist-${randomUUID()}`,
        title: String(remote.content || 'Todoist').slice(0, 200),
        description: String(remote.description || '').slice(0, 2000),
        icon: '',
        memberId: defaultMember.id,
        assignmentMode: 'single',
        eligibleMemberIds: [defaultMember.id],
        rotationMemberIds: [],
        rotationIndex: 0,
        category: 'Todoist',
        dueDate: due.dueDate,
        dueTime: due.dueTime,
        repeatRule: 'none',
        stars: 0,
        completed: false,
        completionStatus: 'open',
        createdByMemberId: actor?.id || null,
        createdByName: actor?.name || 'Todoist',
        createdAt: Date.now()
      });
      save(task, remote, 'open');
      stats.imported += 1;
    }
  }

  async function runSync(familyId) {
    const current = integration(familyId);
    if (!current) {
      const error = new Error(forkMessage('todoistNotConnected'));
      error.statusCode = 404;
      throw error;
    }
    const stats = { exported: 0, imported: 0, linked: 0, updatedLocal: 0, updatedRemote: 0, deletedLocal: 0, deletedRemote: 0 };
    try {
      const config = current.config || {};
      const client = clientFor(familyId);
      await runWithChangeOrigin(ORIGIN, async () => {
        if (config.syncTasks && config.tasksProjectId) await syncTasks(familyId, client, config, stats);
        if (config.syncShopping && config.shoppingProjectId && !bringManagesShopping(familyId)) {
          await syncShopping(familyId, client, config, stats);
        }
      });
      updateConfig(familyId, { lastSyncAt: Date.now(), lastError: '', lastStats: stats });
      if (stats.imported || stats.updatedLocal || stats.deletedLocal) {
        publishFamilyChange(familyId, 'tasks');
        publishFamilyChange(familyId, 'shoppingItems');
      }
      return { stats, status: status(familyId) };
    } catch (error) {
      updateConfig(familyId, { lastError: String(error.message || error).slice(0, 300) });
      throw error;
    }
  }

  // Syncs of one family run one after another: a manual "sync now" waits for a
  // background sync instead of failing or running in parallel.
  function syncFamily(familyId) {
    const previous = running.get(familyId) || Promise.resolve();
    const run = previous.catch(() => {}).then(() => runSync(familyId));
    running.set(familyId, run);
    run.then(
      () => { if (running.get(familyId) === run) running.delete(familyId); },
      () => { if (running.get(familyId) === run) running.delete(familyId); }
    );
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
        console.warn('[fork] Todoist sync failed:', error.message);
      });
    }, DEBOUNCE_MS);
    timer.unref?.();
    pending.set(familyId, timer);
  }

  function handleRecordChange(change) {
    if (change.origin === ORIGIN) return;
    if (change.type !== 'tasks' && change.type !== 'shoppingItems') return;
    const config = integration(change.familyId)?.config;
    if (!config) return;
    if ((change.type === 'tasks' && config.syncTasks) || (change.type === 'shoppingItems' && config.syncShopping)) {
      scheduleSync(change.familyId);
    }
  }

  async function sweep() {
    for (const entry of listIntegrationsByProvider(TODOIST_PROVIDER)) {
      if (!entry.config?.syncTasks && !entry.config?.syncShopping) continue;
      if (running.has(entry.familyId)) continue;
      await syncFamily(entry.familyId).catch(error => {
        console.warn('[fork] Todoist sync failed:', error.message);
      });
    }
  }

  function stop() {
    stopped = true;
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
  }

  return { status, connect, projects, configure, disconnect, syncFamily, handleRecordChange, sweep, stop };
}

export function registerTodoistRoutes(app, { requireAuth, requireAdult, todoist }) {
  const handle = work => async (req, res) => {
    try {
      await work(req, res);
    } catch (error) {
      res.status(error.statusCode || 500).json({
        success: false,
        error: error.message,
        todoist: todoist.status(req.session.familyId)
      });
    }
  };
  app.get('/api/fork/todoist', requireAuth, requireAdult, (req, res) => {
    res.json({ success: true, todoist: todoist.status(req.session.familyId) });
  });
  app.post('/api/fork/todoist/connect', requireAuth, requireAdult, handle(async (req, res) => {
    const result = await todoist.connect(req.session.familyId, req.session.memberId, req.body?.token);
    res.json({ success: true, todoist: result.status, projects: result.projects });
  }));
  app.get('/api/fork/todoist/projects', requireAuth, requireAdult, handle(async (req, res) => {
    res.json({ success: true, projects: await todoist.projects(req.session.familyId) });
  }));
  app.put('/api/fork/todoist', requireAuth, requireAdult, handle(async (req, res) => {
    const status = await todoist.configure(req.session.familyId, req.body || {});
    const result = status.syncTasks || status.syncShopping
      ? await todoist.syncFamily(req.session.familyId)
      : { status };
    res.json({ success: true, todoist: result.status, stats: result.stats || null });
  }));
  app.post('/api/fork/todoist/sync', requireAuth, requireAdult, handle(async (req, res) => {
    const result = await todoist.syncFamily(req.session.familyId);
    res.json({ success: true, todoist: result.status, stats: result.stats });
  }));
  app.delete('/api/fork/todoist', requireAuth, requireAdult, (req, res) => {
    todoist.disconnect(req.session.familyId);
    res.json({ success: true, todoist: todoist.status(req.session.familyId) });
  });
}
