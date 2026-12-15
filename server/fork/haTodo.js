// Two-way sync between LX's shopping list and a Home Assistant to-do list.
//
// Any integration that gives Home Assistant a to-do list works: HA's own
// Shopping list and Local to-do, Google Keep (through the "Google Keep Sync"
// add-on from HACS), Todoist, Microsoft To Do, Mealie, CalDAV and more. It
// uses the Home Assistant connection the family already set up in the Parent
// Hub, and the standard todo.* actions over the REST API (needs Home
// Assistant 2024.8 or newer for actions that return data).
import { deleteIntegration, getIntegration, saveIntegration } from '../database.js';
import { forkError } from './messages.js';
import { jsonRequest } from './net.js';
import { cleanQuantity, itemLabel, parseItemLabel } from './shoppingMirror.js';
import { createShoppingMirrorService } from './shoppingMirrorService.js';

export const HA_TODO_PROVIDER = 'fork-ha-todo';
// TodoListEntityFeature.SET_DESCRIPTION
const SUPPORTS_DESCRIPTION = 64;

function haConnection(familyId, decryptJson) {
  const entry = getIntegration(familyId, 'home-assistant');
  if (!entry?.config?.baseUrl) return null;
  try {
    return {
      baseUrl: entry.config.baseUrl.replace(/\/+$/, ''),
      token: decryptJson(entry.secretEncrypted).token
    };
  } catch {
    return null;
  }
}

export function createHomeAssistantTodoClient(conn, fetchImpl) {
  const call = (path, { method = 'POST', body } = {}) =>
    jsonRequest(`${conn.baseUrl}${path}`, {
      method,
      body,
      headers: { Authorization: `Bearer ${conn.token}` },
      timeoutMs: 15_000,
      fetchImpl
    });

  return {
    async listEntities() {
      const states = await call('/api/states', { method: 'GET' });
      return (Array.isArray(states) ? states : [])
        .filter(state => String(state.entity_id || '').startsWith('todo.'))
        .map(state => ({
          entityId: state.entity_id,
          name: state.attributes?.friendly_name || state.entity_id,
          openItems: Number.isFinite(Number(state.state)) ? Number(state.state) : null,
          features: Number(state.attributes?.supported_features || 0)
        }))
        .sort((left, right) => left.name.localeCompare(right.name));
    },
    async entity(entityId) {
      const state = await call(`/api/states/${encodeURIComponent(entityId)}`, { method: 'GET' });
      return { features: Number(state?.attributes?.supported_features || 0) };
    },
    async items(entityId) {
      const data = await call('/api/services/todo/get_items?return_response', {
        body: { entity_id: entityId, status: ['needs_action', 'completed'] }
      });
      const items = data?.service_response?.[entityId]?.items;
      if (!Array.isArray(items)) throw new Error('Home Assistant returned no to-do items');
      return items;
    },
    add(entityId, item) {
      return call('/api/services/todo/add_item', { body: { entity_id: entityId, ...item } });
    },
    update(entityId, item) {
      return call('/api/services/todo/update_item', { body: { entity_id: entityId, ...item } });
    },
    remove(entityId, uid) {
      return call('/api/services/todo/remove_item', { body: { entity_id: entityId, item: [uid] } });
    }
  };
}

/** Maps a Home Assistant to-do list to the shopping mirror's adapter. */
export function homeAssistantTodoAdapter(client, entityId, features) {
  const withDescription = Boolean(features & SUPPORTS_DESCRIPTION);
  const read = item => {
    if (withDescription) {
      const parsed = parseItemLabel(item.summary);
      return {
        id: item.uid,
        name: parsed.name,
        quantity: cleanQuantity(item.description) || parsed.quantity,
        done: item.status === 'completed'
      };
    }
    return { id: item.uid, ...parseItemLabel(item.summary), done: item.status === 'completed' };
  };
  const text = next => (withDescription ? next.name : itemLabel(next.name, next.quantity));
  return {
    async list() {
      return (await client.items(entityId)).filter(item => item.uid).map(read);
    },
    async add(next) {
      await client.add(entityId, {
        item: text(next),
        ...(withDescription && next.quantity ? { description: next.quantity } : {})
      });
      return null;
    },
    async update(id, next) {
      await client.update(entityId, {
        item: id,
        rename: text(next),
        status: next.done ? 'completed' : 'needs_action',
        ...(withDescription ? { description: next.quantity || '' } : {})
      });
    },
    async remove(id) {
      await client.remove(entityId, id);
    }
  };
}

export function createHomeAssistantTodoSync({ decryptJson, publishFamilyChange, fetchImpl }) {
  function clientFor(familyId) {
    const conn = haConnection(familyId, decryptJson);
    if (!conn) throw forkError('homeAssistantMissing', 409);
    return createHomeAssistantTodoClient(conn, fetchImpl);
  }

  const service = createShoppingMirrorService({
    provider: HA_TODO_PROVIDER,
    origin: 'ha-todo',
    idPrefix: 'shopping-ha',
    label: 'Home Assistant to-do',
    notConnectedKey: 'haTodoNotSetUp',
    publishFamilyChange,
    async prepare(familyId, entry) {
      const config = entry.config || {};
      if (!config.entityId) throw forkError('haTodoNotSetUp', 409);
      const client = clientFor(familyId);
      const { features } = await client.entity(config.entityId);
      return {
        adapter: homeAssistantTodoAdapter(client, config.entityId, features),
        removeTicked: Boolean(config.removeTicked)
      };
    }
  });

  function status(familyId) {
    const config = service.integration(familyId)?.config || null;
    const conn = haConnection(familyId, decryptJson);
    return {
      homeAssistantConnected: Boolean(conn),
      homeAssistantHost: conn ? new URL(conn.baseUrl).host : '',
      configured: Boolean(config?.entityId),
      enabled: Boolean(config?.enabled),
      entityId: config?.entityId || '',
      entityName: config?.entityName || '',
      removeTicked: Boolean(config?.removeTicked),
      ...service.runStatus(familyId)
    };
  }

  async function entities(familyId) {
    return clientFor(familyId).listEntities();
  }

  async function configure(familyId, input = {}) {
    if (getIntegration(familyId, 'bring') && input.enabled !== false) {
      throw forkError('shoppingBringConflict', 409);
    }
    const current = service.integration(familyId)?.config || {};
    const entityId = String(input.entityId ?? current.entityId ?? '').trim();
    if (!/^todo\.[a-z0-9_]+$/.test(entityId)) throw forkError('haTodoEntityRequired', 400);
    const list = (await entities(familyId)).find(entity => entity.entityId === entityId);
    if (!list) throw forkError('haTodoEntityMissing', 404);
    if (entityId !== current.entityId) {
      // A different list: forget the old links, then link by name.
      deleteIntegration(familyId, HA_TODO_PROVIDER);
      service.forget(familyId);
    }
    saveIntegration(
      familyId,
      HA_TODO_PROVIDER,
      {
        entityId,
        entityName: list.name,
        enabled: input.enabled !== false,
        removeTicked: typeof input.removeTicked === 'boolean' ? input.removeTicked : Boolean(current.removeTicked)
      },
      'none'
    );
    return status(familyId);
  }

  function disconnect(familyId) {
    deleteIntegration(familyId, HA_TODO_PROVIDER);
    service.forget(familyId);
    return status(familyId);
  }

  return {
    status,
    entities,
    configure,
    disconnect,
    syncFamily: service.syncFamily,
    handleRecordChange: service.handleRecordChange,
    sweep: service.sweep,
    stop: service.stop
  };
}

export function registerHomeAssistantTodoRoutes(app, { requireAuth, requireAdult, haTodo }) {
  const handle = work => async (req, res) => {
    try {
      await work(req, res);
    } catch (error) {
      res.status(error.statusCode || 502).json({
        success: false,
        error: error.message,
        haTodo: haTodo.status(req.session.familyId)
      });
    }
  };
  app.get('/api/fork/ha-todo', requireAuth, requireAdult, (req, res) => {
    res.json({ success: true, haTodo: haTodo.status(req.session.familyId) });
  });
  app.get('/api/fork/ha-todo/lists', requireAuth, requireAdult, handle(async (req, res) => {
    res.json({ success: true, lists: await haTodo.entities(req.session.familyId) });
  }));
  app.put('/api/fork/ha-todo', requireAuth, requireAdult, handle(async (req, res) => {
    const status = await haTodo.configure(req.session.familyId, req.body || {});
    const stats = status.enabled ? await haTodo.syncFamily(req.session.familyId) : null;
    res.json({ success: true, haTodo: haTodo.status(req.session.familyId), stats });
  }));
  app.post('/api/fork/ha-todo/sync', requireAuth, requireAdult, handle(async (req, res) => {
    const stats = await haTodo.syncFamily(req.session.familyId);
    res.json({ success: true, haTodo: haTodo.status(req.session.familyId), stats });
  }));
  app.delete('/api/fork/ha-todo', requireAuth, requireAdult, (req, res) => {
    res.json({ success: true, haTodo: haTodo.disconnect(req.session.familyId) });
  });
}
