// LX → Home Assistant: publishes family state as sensor entities and fires HA
// events for changes, using the Home Assistant connection the family already
// set up in upstream's Parent center (base URL + long-lived access token).
import {
  deleteIntegration,
  getBootstrap,
  getFamily,
  getIntegration,
  getMembers,
  listIntegrationsByProvider,
  saveIntegration
} from '../database.js';
import {
  automationEventFromNotification,
  automationEventFromRecordChange,
  eventTypeMatches,
  normalizeEventPatterns
} from './automationEvents.js';
import { buildFamilySummary } from './familySummary.js';
import { forkMessage } from './messages.js';
import { jsonRequest } from './net.js';

export const HA_BRIDGE_PROVIDER = 'fork-ha-bridge';
const SENSOR_TYPES = new Set(['events', 'tasks', 'shoppingItems', 'trashEvents', 'meals', 'dailyRoutines']);
const PUSH_DEBOUNCE_MS = 3_000;
export const HA_PERIODIC_PUSH_MS = 5 * 60_000;

export function haSlug(value, fallback = 'member') {
  const slug = String(value || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

function stateText(value) {
  const text = String(value ?? '');
  return text.length > 255 ? `${text.slice(0, 254)}…` : text;
}

// Builds the entity list. Pure function, so it is easy to test.
export function buildHomeAssistantStates(summary, { prefix = 'lx_family', familyLabel = 'LX Family' } = {}) {
  const p = haSlug(prefix, 'lx_family');
  const label = familyLabel || 'LX Family';
  const states = [];
  const add = (suffix, state, attributes) => {
    states.push({
      entityId: `sensor.${p}_${suffix}`,
      state: stateText(state),
      attributes: { ...attributes, attribution: 'LX Family', lx_generated_at: summary.generatedAt }
    });
  };
  const next = summary.events.next;
  add('events_today', summary.events.today.length, {
    friendly_name: `${label} events today`,
    icon: 'mdi:calendar-today',
    unit_of_measurement: 'events',
    state_class: 'measurement',
    events: summary.events.today
  });
  add('next_event', next ? next.title : 'none', {
    friendly_name: `${label} next event`,
    icon: 'mdi:calendar-clock',
    date: next?.date || null,
    time: next?.time || null,
    all_day: next ? next.allDay : null,
    location: next?.location || null,
    members: next?.members || []
  });
  add('next_event_start', next?.start || 'unknown', {
    friendly_name: `${label} next event start`,
    icon: 'mdi:clock-start',
    device_class: 'timestamp',
    title: next?.title || null
  });
  add('open_tasks', summary.tasks.due.length, {
    friendly_name: `${label} chores due`,
    icon: 'mdi:clipboard-check-outline',
    unit_of_measurement: 'tasks',
    state_class: 'measurement',
    overdue: summary.tasks.due.filter(task => task.overdue).length,
    tasks: summary.tasks.due.slice(0, 50)
  });
  add('pending_approvals', summary.tasks.pendingApproval.length, {
    friendly_name: `${label} chores awaiting approval`,
    icon: 'mdi:account-check-outline',
    unit_of_measurement: 'tasks',
    state_class: 'measurement',
    tasks: summary.tasks.pendingApproval.slice(0, 50)
  });
  add('shopping_list', summary.shopping.length, {
    friendly_name: `${label} shopping list`,
    icon: 'mdi:cart-outline',
    unit_of_measurement: 'items',
    state_class: 'measurement',
    items: summary.shopping.slice(0, 100).map(item =>
      item.quantity ? `${item.name} (${item.quantity})` : item.name
    )
  });
  add('next_waste_pickup', summary.waste?.date || 'unknown', {
    friendly_name: `${label} next waste pickup`,
    icon: 'mdi:trash-can-outline',
    device_class: 'date',
    days_until: summary.waste ? summary.waste.daysUntil : null,
    types: summary.waste?.types || [],
    titles: summary.waste?.titles || []
  });
  add('meals_today', summary.meals.map(meal => meal.recipe).filter(Boolean).join(' · ') || 'none', {
    friendly_name: `${label} meals today`,
    icon: 'mdi:silverware-fork-knife',
    meals: summary.meals
  });
  add('open_routines', summary.routines.filter(routine => !routine.completed).length, {
    friendly_name: `${label} open routines`,
    icon: 'mdi:playlist-check',
    unit_of_measurement: 'routines',
    state_class: 'measurement',
    routines: summary.routines.slice(0, 50).map(routine => ({
      title: routine.title,
      member: routine.member,
      time_of_day: routine.timeOfDay,
      steps_done: routine.done,
      steps_total: routine.total,
      completed: routine.completed
    }))
  });
  const usedSlugs = new Set();
  for (const member of summary.members) {
    let slug = haSlug(member.name);
    if (usedSlugs.has(slug)) slug = `${slug}_${haSlug(member.id).slice(-6)}`;
    usedSlugs.add(slug);
    add(`${slug}_stars`, member.stars, {
      friendly_name: `${member.name} stars`,
      icon: 'mdi:star-circle-outline',
      unit_of_measurement: 'stars',
      state_class: 'measurement',
      role: member.role,
      open_tasks: member.openTasks,
      lx_member_id: member.id
    });
  }
  return states;
}

export function createHomeAssistantBridge({ decryptJson, fetchImpl }) {
  const pending = new Map();
  const running = new Set();
  const publishedEntities = new Map();
  let stopped = false;

  function config(familyId) {
    return getIntegration(familyId, HA_BRIDGE_PROVIDER)?.config || null;
  }

  function connection(familyId) {
    const integration = getIntegration(familyId, 'home-assistant');
    if (!integration?.config?.baseUrl) return null;
    try {
      return {
        baseUrl: integration.config.baseUrl.replace(/\/+$/, ''),
        token: decryptJson(integration.secretEncrypted).token
      };
    } catch {
      return null;
    }
  }

  async function haRequest(conn, path, { method = 'POST', body } = {}) {
    return jsonRequest(`${conn.baseUrl}${path}`, {
      method,
      body,
      headers: { Authorization: `Bearer ${conn.token}` },
      timeoutMs: 10_000,
      fetchImpl
    });
  }

  function saveConfig(familyId, changes) {
    const current = config(familyId) || {};
    // The bridge stores no secret of its own; upstream requires a value.
    const integration = getIntegration(familyId, HA_BRIDGE_PROVIDER);
    saveIntegration(
      familyId,
      HA_BRIDGE_PROVIDER,
      { ...current, ...changes },
      integration?.secretEncrypted || 'none'
    );
  }

  // Status bookkeeping (last push, last error) stays in memory, because
  // saving it would bump the family version on every push.
  const quietStatus = new Map();

  function status(familyId) {
    const current = config(familyId);
    const conn = connection(familyId);
    const quiet = quietStatus.get(familyId) || {};
    return {
      homeAssistantConnected: Boolean(conn),
      homeAssistantHost: conn ? new URL(conn.baseUrl).host : '',
      enabled: Boolean(current?.enabled),
      entityPrefix: current?.entityPrefix || 'lx_family',
      publishSensors: current?.publishSensors !== false,
      fireEvents: current?.fireEvents !== false,
      eventTypes: current?.eventTypes || ['*'],
      lastPushAt: quiet.lastPushAt || current?.lastPushAt || 0,
      lastError: quiet.lastError ?? current?.lastError ?? '',
      entities: publishedEntities.get(familyId) || []
    };
  }

  async function pushSensors(familyId) {
    const current = config(familyId);
    const conn = connection(familyId);
    if (!current?.enabled || current.publishSensors === false || !conn) return { pushed: 0 };
    const family = getFamily(familyId);
    const summary = buildFamilySummary({
      family,
      members: getMembers(familyId),
      resources: getBootstrap(familyId).resources
    });
    const states = buildHomeAssistantStates(summary, {
      prefix: current.entityPrefix || 'lx_family',
      familyLabel: family?.name ? `LX ${family.name}` : 'LX Family'
    });
    const previous = new Set(publishedEntities.get(familyId) || []);
    for (const entry of states) {
      await haRequest(conn, `/api/states/${entry.entityId}`, {
        body: { state: entry.state, attributes: entry.attributes }
      });
      previous.delete(entry.entityId);
    }
    // Members that were removed since the last push.
    for (const entityId of previous) {
      await haRequest(conn, `/api/states/${entityId}`, { method: 'DELETE' }).catch(() => {});
    }
    publishedEntities.set(familyId, states.map(entry => entry.entityId));
    return { pushed: states.length };
  }

  async function runPush(familyId) {
    if (running.has(familyId)) {
      schedulePush(familyId);
      return { pushed: 0, skipped: true };
    }
    running.add(familyId);
    try {
      const result = await pushSensors(familyId);
      if (config(familyId)?.enabled) {
        saveConfigQuietly(familyId, { lastPushAt: Date.now(), lastError: '' });
      }
      return result;
    } catch (error) {
      const message = error.remoteStatus === 401 || error.remoteStatus === 403
        ? 'Home Assistant rejected the access token (an administrator token is required to publish states).'
        : String(error.message || error);
      saveConfigQuietly(familyId, { lastError: message.slice(0, 300) });
      throw error;
    } finally {
      running.delete(familyId);
    }
  }

  function saveConfigQuietly(familyId, changes) {
    quietStatus.set(familyId, { ...(quietStatus.get(familyId) || {}), ...changes });
  }

  function schedulePush(familyId) {
    if (stopped || pending.has(familyId)) return;
    const timer = setTimeout(() => {
      pending.delete(familyId);
      runPush(familyId).catch(() => {});
    }, PUSH_DEBOUNCE_MS);
    timer.unref?.();
    pending.set(familyId, timer);
  }

  async function fireEvent(familyId, event) {
    const current = config(familyId);
    const conn = connection(familyId);
    if (!event || !current?.enabled || current.fireEvents === false || !conn) return false;
    if (!eventTypeMatches(current.eventTypes, event.type)) return false;
    await haRequest(conn, '/api/events/lx_family_event', {
      body: {
        type: event.type,
        family: event.family,
        origin: event.origin,
        occurred_at: event.occurredAt,
        data: event.data
      }
    });
    return true;
  }

  function context(familyId) {
    return { family: getFamily(familyId), members: getMembers(familyId) };
  }

  function handleRecordChange(change) {
    const current = config(change.familyId);
    if (!current?.enabled) return;
    if (SENSOR_TYPES.has(change.type)) schedulePush(change.familyId);
    fireEvent(change.familyId, automationEventFromRecordChange(change, context(change.familyId)))
      .catch(error => saveConfigQuietly(change.familyId, { lastError: String(error.message).slice(0, 300) }));
  }

  function handleNotification(notification) {
    if (!config(notification.familyId)?.enabled) return;
    fireEvent(notification.familyId, automationEventFromNotification(notification, context(notification.familyId)))
      .catch(() => {});
  }

  async function enable(familyId, settings = {}) {
    if (!connection(familyId)) {
      const error = new Error(forkMessage('homeAssistantMissing'));
      error.statusCode = 400;
      throw error;
    }
    saveConfig(familyId, {
      enabled: settings.enabled !== false,
      entityPrefix: haSlug(settings.entityPrefix || config(familyId)?.entityPrefix || 'lx_family', 'lx_family'),
      publishSensors: settings.publishSensors !== false,
      fireEvents: settings.fireEvents !== false,
      eventTypes: normalizeEventPatterns(settings.eventTypes)
    });
    if (settings.enabled === false) return status(familyId);
    await runPush(familyId);
    return status(familyId);
  }

  async function disable(familyId) {
    const conn = connection(familyId);
    const entities = publishedEntities.get(familyId) || [];
    if (conn) {
      for (const entityId of entities) {
        await haRequest(conn, `/api/states/${entityId}`, { method: 'DELETE' }).catch(() => {});
      }
    }
    publishedEntities.delete(familyId);
    quietStatus.delete(familyId);
    deleteIntegration(familyId, HA_BRIDGE_PROVIDER);
    return status(familyId);
  }

  async function sweep() {
    for (const integration of listIntegrationsByProvider(HA_BRIDGE_PROVIDER)) {
      if (!integration.config?.enabled) continue;
      await runPush(integration.familyId).catch(error => {
        console.warn('[fork] Home Assistant sensor push failed:', error.message);
      });
    }
  }

  function stop() {
    stopped = true;
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
  }

  return {
    status,
    enable,
    disable,
    runPush,
    sweep,
    fireEvent,
    handleRecordChange,
    handleNotification,
    stop
  };
}

export function registerHomeAssistantBridgeRoutes(app, { requireAuth, requireAdult, bridge }) {
  app.get('/api/fork/home-assistant', requireAuth, requireAdult, (req, res) => {
    res.json({ success: true, bridge: bridge.status(req.session.familyId) });
  });

  app.put('/api/fork/home-assistant', requireAuth, requireAdult, async (req, res) => {
    try {
      const status = await bridge.enable(req.session.familyId, req.body || {});
      res.json({ success: true, bridge: status });
    } catch (error) {
      res.status(error.statusCode || 502).json({
        success: false,
        error: error.statusCode ? error.message : `Home Assistant: ${error.message}`,
        bridge: bridge.status(req.session.familyId)
      });
    }
  });

  app.post('/api/fork/home-assistant/push', requireAuth, requireAdult, async (req, res) => {
    try {
      const result = await bridge.runPush(req.session.familyId);
      res.json({ success: true, ...result, bridge: bridge.status(req.session.familyId) });
    } catch (error) {
      res.status(502).json({
        success: false,
        error: `Home Assistant: ${error.message}`,
        bridge: bridge.status(req.session.familyId)
      });
    }
  });

  app.delete('/api/fork/home-assistant', requireAuth, requireAdult, async (req, res) => {
    res.json({ success: true, bridge: await bridge.disable(req.session.familyId) });
  });
}
