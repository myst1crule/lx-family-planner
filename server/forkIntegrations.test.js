// End-to-end tests for this fork's integrations (server/fork). Every outside
// service is a local mock server, so the tests run offline.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-family-fork-'));
process.env.TZ = 'Europe/Berlin';
process.env.DATABASE_FILE = path.join(testDirectory, 'test.sqlite');
process.env.BACKUP_DIRECTORY = path.join(testDirectory, 'backups');
process.env.DISABLE_LEGACY_IMPORT = 'true';
process.env.APP_SECRET = 'test-secret-only-for-fork-integration-checks';
process.env.NODE_ENV = 'test';
process.env.REGISTRATION_MODE = 'open';
process.env.APP_LANGUAGE = 'en';
process.env.FORK_ALLOW_LOOPBACK_TARGETS = 'true';
process.env.FIREBASE_SERVICE_ACCOUNT_FILE = path.join(testDirectory, 'missing.json');

const [{ createApp }, { database }, hub, net, summaryModule, googleModule, todoistModule, haModule, webhookModule] =
  await Promise.all([
    import('./app.js'),
    import('./database.js'),
    import('./fork/changeHub.js'),
    import('./fork/net.js'),
    import('./fork/familySummary.js'),
    import('./fork/googleCalendar.js'),
    import('./fork/todoist.js'),
    import('./fork/homeAssistantBridge.js'),
    import('./fork/webhooks.js')
  ]);

// ---- helpers ------------------------------------------------------------------

async function listen(handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = raw && req.headers['content-type']?.includes('json') ? JSON.parse(raw) : raw;
    } catch {
      body = raw;
    }
    const url = new URL(req.url, 'http://localhost');
    const send = (status, value) => {
      res.statusCode = status;
      if (value === undefined) return res.end();
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(value));
    };
    try {
      await handler({ req, url, body, raw, send });
    } catch (error) {
      send(500, { error: error.message });
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function waitFor(check, { timeout = 8000, label = 'condition' } = {}) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

// ---- mock: webhook receiver -----------------------------------------------------

const webhookCalls = [];
let webhookStatus = 200;
const webhookReceiver = await listen(({ req, raw, send }) => {
  webhookCalls.push({ headers: req.headers, raw, body: JSON.parse(raw) });
  send(webhookStatus, { ok: true });
});

// ---- mock: Home Assistant -------------------------------------------------------

const haStates = new Map();
const haEvents = [];
const haDeleted = [];
// To-do lists as Google Keep Sync (no descriptions) and HA's own list would show them.
const haTodo = {
  lists: {
    'todo.google_keep_einkauf': { name: 'Einkauf (Keep)', features: 1 | 2 | 4 | 8, items: [] },
    'todo.shopping_list': { name: 'Shopping List', features: 1 | 2 | 4 | 64, items: [] }
  },
  nextUid: 1
};
const haTodoState = ([entityId, list]) => ({
  entity_id: entityId,
  state: String(list.items.filter(item => item.status === 'needs_action').length),
  attributes: { friendly_name: list.name, supported_features: list.features }
});
function handleHaTodo(req, url, body, send) {
  if (req.method === 'GET' && url.pathname === '/api/states') {
    return send(200, Object.entries(haTodo.lists).map(haTodoState));
  }
  const stateMatch = /^\/api\/states\/(todo\..+)$/.exec(url.pathname);
  if (req.method === 'GET' && stateMatch) {
    const list = haTodo.lists[stateMatch[1]];
    return list ? send(200, haTodoState([stateMatch[1], list])) : send(404, { message: 'Entity not found.' });
  }
  const serviceMatch = /^\/api\/services\/todo\/(\w+)$/.exec(url.pathname);
  if (req.method !== 'POST' || !serviceMatch) return false;
  const list = haTodo.lists[body.entity_id];
  if (!list) return send(400, { message: 'unknown entity' });
  const find = ref => list.items.find(item => item.uid === ref || item.summary === ref);
  switch (serviceMatch[1]) {
    case 'get_items':
      if (!url.searchParams.has('return_response')) return send(400, { message: 'needs return_response' });
      return send(200, {
        changed_states: [],
        service_response: { [body.entity_id]: { items: list.items.map(item => ({ ...item })) } }
      });
    case 'add_item':
      list.items.push({
        uid: `uid-${haTodo.nextUid++}`,
        summary: body.item,
        status: 'needs_action',
        ...(body.description && list.features & 64 ? { description: body.description } : {})
      });
      return send(200, []);
    case 'update_item': {
      const item = find(body.item);
      if (!item) return send(400, { message: 'item not found' });
      if (body.rename !== undefined) item.summary = body.rename;
      if (body.status) item.status = body.status;
      if (body.description !== undefined && list.features & 64) item.description = body.description;
      return send(200, []);
    }
    case 'remove_item':
      list.items = list.items.filter(item => !body.item.includes(item.uid));
      return send(200, []);
    default:
      return send(400, { message: 'unknown service' });
  }
}
const homeAssistant = await listen(({ req, url, body, send }) => {
  if (req.headers.authorization !== 'Bearer ha-test-token') return send(401, { message: 'unauthorized' });
  if (req.method === 'GET' && url.pathname === '/api/') return send(200, { message: 'API running.' });
  if (handleHaTodo(req, url, body, send) !== false) return undefined;
  const stateMatch = /^\/api\/states\/(.+)$/.exec(url.pathname);
  if (stateMatch && req.method === 'POST') {
    haStates.set(stateMatch[1], body);
    return send(200, { entity_id: stateMatch[1], ...body });
  }
  if (stateMatch && req.method === 'DELETE') {
    haDeleted.push(stateMatch[1]);
    haStates.delete(stateMatch[1]);
    return send(200, { message: 'Entity removed.' });
  }
  const eventMatch = /^\/api\/events\/(.+)$/.exec(url.pathname);
  if (eventMatch && req.method === 'POST') {
    haEvents.push({ eventType: eventMatch[1], body });
    return send(200, { message: `Event ${eventMatch[1]} fired.` });
  }
  return send(404, { message: 'not found' });
});

// ---- mock: Todoist API v1 -------------------------------------------------------

const todoist = { projects: [{ id: 'p-inbox', name: 'Inbox', inbox_project: true }], tasks: new Map(), nextId: 1 };
const todoistMock = await listen(({ req, url, body, send }) => {
  if (req.headers.authorization !== 'Bearer todoist-test-token') return send(401, { error: 'Unauthorized' });
  const route = url.pathname.replace(/^\/api\/v1/, '');
  if (req.method === 'GET' && route === '/projects') return send(200, { results: todoist.projects, next_cursor: null });
  if (req.method === 'POST' && route === '/projects') {
    const project = { id: `p-${todoist.nextId++}`, name: body.name };
    todoist.projects.push(project);
    return send(200, project);
  }
  if (req.method === 'GET' && route === '/tasks') {
    const results = [...todoist.tasks.values()].filter(
      task => task.project_id === url.searchParams.get('project_id') && !task.checked && !task.is_deleted
    );
    return send(200, { results, next_cursor: null });
  }
  if (req.method === 'POST' && route === '/tasks') {
    const task = {
      id: `t-${todoist.nextId++}`,
      content: body.content,
      description: body.description || '',
      project_id: body.project_id,
      checked: false,
      is_deleted: false,
      due: body.due_datetime
        ? { date: body.due_datetime, is_recurring: false }
        : body.due_date ? { date: body.due_date, is_recurring: false } : null
    };
    todoist.tasks.set(task.id, task);
    return send(200, task);
  }
  const match = /^\/tasks\/([^/]+)(\/close|\/reopen)?$/.exec(route);
  if (match) {
    const task = todoist.tasks.get(match[1]);
    if (!task || task.is_deleted) return send(404, { error: 'Task not found' });
    if (req.method === 'GET') return send(200, task);
    if (req.method === 'DELETE') {
      task.is_deleted = true;
      return send(204);
    }
    if (match[2] === '/close') {
      task.checked = true;
      return send(204);
    }
    if (match[2] === '/reopen') {
      task.checked = false;
      return send(204);
    }
    if (body.content !== undefined) task.content = body.content;
    if (body.description !== undefined) task.description = body.description;
    if (body.due_string === 'no date') task.due = null;
    if (body.due_date) task.due = { date: body.due_date };
    if (body.due_datetime) task.due = { date: body.due_datetime };
    return send(200, task);
  }
  return send(404, { error: 'not found' });
});
process.env.FORK_TODOIST_API_BASE = `${todoistMock.base}/api/v1`;

// ---- mock: Google OAuth + Calendar API v3 ------------------------------------

const google = {
  calendars: [
    { id: 'family@group.calendar.google.com', summary: 'Family', accessRole: 'owner', backgroundColor: '#ff7043' },
    { id: 'school@group.calendar.google.com', summary: 'School', accessRole: 'reader', backgroundColor: '#3949ab' }
  ],
  events: new Map(),
  nextId: 1,
  tokenRequests: []
};
function addGoogleEvent(calendarId, event) {
  const id = event.id || `g${google.nextId++}`;
  const stored = { ...event, id, calendarId, status: 'confirmed', etag: `"${google.nextId++}"` };
  google.events.set(id, stored);
  return stored;
}
const googleMock = await listen(({ req, url, body, send }) => {
  if (url.pathname === '/token') {
    const form = new URLSearchParams(body);
    google.tokenRequests.push(Object.fromEntries(form));
    if (form.get('grant_type') === 'authorization_code' && form.get('code') === 'good-code') {
      return send(200, { access_token: 'g-access-1', refresh_token: 'g-refresh', expires_in: 3600 });
    }
    if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === 'g-refresh') {
      return send(200, { access_token: 'g-access-2', expires_in: 3600 });
    }
    return send(400, { error: 'invalid_grant' });
  }
  if (url.pathname === '/revoke') return send(200, {});
  if (!/^Bearer g-access-[12]$/.test(req.headers.authorization || '')) return send(401, { error: 'unauthorized' });
  const route = url.pathname.replace(/^\/calendar\/v3/, '');
  if (route === '/users/me/calendarList/primary') return send(200, { id: 'parent@example.test' });
  if (route === '/users/me/calendarList') return send(200, { items: google.calendars });
  const calendarMatch = /^\/calendars\/([^/]+)$/.exec(route);
  if (calendarMatch) {
    const calendar = google.calendars.find(item => item.id === decodeURIComponent(calendarMatch[1]));
    return calendar ? send(200, { id: calendar.id, summary: calendar.summary }) : send(404, { error: 'notFound' });
  }
  const eventsMatch = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(route);
  if (eventsMatch) {
    const calendarId = decodeURIComponent(eventsMatch[1]);
    const eventId = eventsMatch[2] && decodeURIComponent(eventsMatch[2]);
    if (!eventId && req.method === 'GET') {
      const filter = url.searchParams.get('privateExtendedProperty');
      const showDeleted = url.searchParams.get('showDeleted') === 'true';
      const items = [...google.events.values()]
        .filter(event => event.calendarId === calendarId)
        .filter(event => showDeleted || event.status !== 'cancelled')
        .filter(event => {
          if (!filter) return true;
          const [key, value] = filter.split('=');
          return event.extendedProperties?.private?.[key] === value;
        });
      return send(200, { items });
    }
    if (!eventId && req.method === 'POST') return send(200, addGoogleEvent(calendarId, body));
    const existing = google.events.get(eventId);
    if (!existing) return send(404, { error: 'notFound' });
    if (req.method === 'PATCH') {
      const updated = { ...existing, ...body, etag: `"${google.nextId++}"` };
      google.events.set(eventId, updated);
      return send(200, updated);
    }
    if (req.method === 'DELETE') {
      existing.status = 'cancelled';
      return send(204);
    }
  }
  return send(404, { error: 'not found' });
});
// ---- mock: Grocy ---------------------------------------------------------------------

const grocy = {
  lists: [{ id: 1, name: 'Shopping list' }, { id: 2, name: 'Baumarkt' }],
  products: [{ id: 5, name: 'Butter' }, { id: 7, name: 'Haferflocken' }],
  items: [],
  volatile: {},
  volatileCalls: [],
  nextId: 1
};
const grocyMock = await listen(({ req, url, body, send }) => {
  if (req.headers['grocy-api-key'] !== 'grocy-test-key') return send(401, { error_message: 'Unauthorized' });
  const route = url.pathname.replace(/^\/grocy\/api/, '');
  if (req.method === 'GET' && route === '/system/info') return send(200, { grocy_version: { Version: '4.5.0' } });
  if (req.method === 'GET' && route === '/objects/shopping_lists') return send(200, grocy.lists);
  if (req.method === 'GET' && route === '/objects/products') return send(200, grocy.products);
  if (req.method === 'GET' && route === '/stock/volatile') {
    grocy.volatileCalls.push(url.searchParams.get('due_soon_days'));
    return send(200, grocy.volatile);
  }
  if (req.method === 'GET' && route === '/objects/shopping_list') return send(200, grocy.items);
  if (req.method === 'POST' && route === '/objects/shopping_list') {
    const id = grocy.nextId++;
    grocy.items.push({ id, shopping_list_id: 1, product_id: null, note: '', amount: 1, done: 0, ...body });
    return send(200, { created_object_id: id });
  }
  const itemMatch = /^\/objects\/shopping_list\/(\d+)$/.exec(route);
  const item = itemMatch && grocy.items.find(entry => String(entry.id) === itemMatch[1]);
  if (itemMatch && !item) return send(404, { error_message: 'not found' });
  if (req.method === 'PUT' && item) {
    Object.assign(item, body);
    return send(204);
  }
  if (req.method === 'DELETE' && item) {
    grocy.items = grocy.items.filter(entry => entry !== item);
    return send(204);
  }
  return send(404, { error_message: 'not found' });
});

process.env.FORK_GOOGLE_API_BASE = `${googleMock.base}/calendar/v3`;
process.env.FORK_GOOGLE_TOKEN_URL = `${googleMock.base}/token`;
process.env.FORK_GOOGLE_AUTH_URL = `${googleMock.base}/auth`;
process.env.FORK_GOOGLE_REVOKE_URL = `${googleMock.base}/revoke`;

// ---- app ------------------------------------------------------------------------------

const app = createApp();
app.locals.fork.startListeners();
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

after(async () => {
  app.locals.fork.stop();
  app.locals.stopHomeAssistantSockets?.();
  app.locals.stopNextcloudSyncDebounces?.();
  await Promise.all(
    [server, webhookReceiver.server, homeAssistant.server, todoistMock.server, googleMock.server, grocyMock.server]
      .map(item => new Promise(resolve => item.close(resolve)))
  );
  // Let queued change-hub callbacks settle before the database closes.
  await new Promise(resolve => setTimeout(resolve, 50));
  database.close();
  fs.rmSync(testDirectory, { recursive: true, force: true });
});

async function api(pathname, { method = 'GET', body, headers = {}, expect = 200 } = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  assert.equal(response.status, expect, `${method} ${pathname}: ${data?.error || response.status}`);
  return data;
}

const registration = await fetch(`${baseUrl}/api/public/register`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    familyName: 'Fork Testfamilie',
    password: 'fork-family-4711',
    members: [
      { name: 'Alex', position: 'mama', role: 'adult' },
      { name: 'Mia', position: 'kind', role: 'child' }
    ]
  })
});
assert.equal(registration.status, 201);
const registered = await registration.json();
const cookie = registration.headers.get('set-cookie').split(';')[0];
const session = { cookie };
const [parent, child] = registered.members;
const familyId = registered.family.id;
await api('/api/auth/member', { method: 'POST', headers: session, body: { memberId: parent.id } });

// ---- unit tests -------------------------------------------------------------------

test('change hub delivers committed changes with their origin and drops rolled-back ones', async () => {
  const seen = [];
  const unsubscribe = hub.onRecordChange(change => seen.push(change));
  hub.beginChangeTransaction();
  hub.emitRecordChange({ familyId: 'f', type: 'tasks', id: 'a', action: 'created' });
  hub.rollbackChangeTransaction();
  hub.runWithChangeOrigin('todoist', () => {
    hub.emitRecordChange({ familyId: 'f', type: 'tasks', id: 'b', action: 'created' });
  });
  await new Promise(resolve => setImmediate(resolve));
  unsubscribe();
  assert.deepEqual(seen.map(change => [change.id, change.origin]), [['b', 'todoist']]);
});

test('webhook address policy blocks loopback by default, metadata always, LAN on request', () => {
  const previous = process.env.FORK_ALLOW_LOOPBACK_TARGETS;
  delete process.env.FORK_ALLOW_LOOPBACK_TARGETS;
  assert.equal(net.webhookAddressBlocked('127.0.0.1'), true);
  assert.equal(net.webhookAddressBlocked('169.254.169.254'), true);
  assert.equal(net.webhookAddressBlocked('192.168.1.20'), false);
  assert.equal(net.webhookAddressBlocked('fe80::1'), true);
  process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS = 'false';
  assert.equal(net.webhookAddressBlocked('10.0.0.5'), true);
  delete process.env.WEBHOOK_ALLOW_PRIVATE_HOSTS;
  process.env.FORK_ALLOW_LOOPBACK_TARGETS = previous;
});

test('time zone conversion respects daylight saving time', () => {
  assert.equal(
    summaryModule.zonedDateTimeToUtc('2026-07-01', '18:00', 'Europe/Berlin').toISOString(),
    '2026-07-01T16:00:00.000Z'
  );
  assert.equal(
    summaryModule.zonedDateTimeToUtc('2026-12-01', '18:00', 'Europe/Berlin').toISOString(),
    '2026-12-01T17:00:00.000Z'
  );
});

test('Google mapping keeps all-day end dates exclusive and adds a default hour', () => {
  const allDay = googleModule.googleEventFromLocal(
    { id: 'e1', title: 'Camp', date: '2026-08-01', allDay: true, endDate: '2026-08-04' },
    { familyId: 'f1', timeZone: 'Europe/Berlin' }
  );
  assert.deepEqual(allDay.start, { date: '2026-08-01' });
  assert.deepEqual(allDay.end, { date: '2026-08-04' });
  const timed = googleModule.googleEventFromLocal(
    { id: 'e2', title: 'Late', date: '2026-08-01', time: '23:30', recurrenceRule: 'weekly', recurrenceUntil: '2026-09-01' },
    { familyId: 'f1', timeZone: 'Europe/Berlin' }
  );
  assert.equal(timed.end.dateTime, '2026-08-02T00:30:00');
  assert.deepEqual(timed.recurrence, ['RRULE:FREQ=WEEKLY;BYDAY=SA;UNTIL=20260901T235959Z']);
  assert.deepEqual(timed.extendedProperties.private, { lxFamilyId: 'f1', lxEventId: 'e2' });
  assert.deepEqual(
    googleModule.localFieldsFromGoogle({
      start: { dateTime: '2026-08-01T09:00:00+02:00' },
      end: { dateTime: '2026-08-01T10:15:00+02:00' }
    }),
    { date: '2026-08-01', time: '09:00', allDay: false, endDate: '', endTime: '10:15' }
  );
});

test('Todoist due dates round-trip through UTC', () => {
  const due = todoistModule.todoistDueFromTask({ dueDate: '2026-12-15', dueTime: '18:00' }, 'Europe/Berlin');
  assert.equal(due.due_datetime, '2026-12-15T17:00:00.000Z');
  assert.deepEqual(
    todoistModule.localDueFromTodoist({ date: due.due_datetime }, 'Europe/Berlin'),
    { dueDate: '2026-12-15', dueTime: '18:00' }
  );
  assert.deepEqual(todoistModule.localDueFromTodoist({ date: '2026-12-16' }), { dueDate: '2026-12-16', dueTime: '' });
});

test('Home Assistant entity names are stable slugs', () => {
  assert.equal(haModule.haSlug('Jérôme-Pascal Groß'), 'jerome_pascal_gross');
  assert.equal(haModule.haSlug('!!!'), 'member');
});

// ---- integration tests -------------------------------------------------------------

test('API tokens act as their profile and only reach allowed areas', async () => {
  const readToken = await api('/api/fork/tokens', {
    method: 'POST',
    headers: session,
    body: { name: 'Dashboard', scope: 'read', memberId: parent.id },
    expect: 201
  });
  assert.match(readToken.secret, /^lxf_/);
  const bearer = secret => ({ authorization: `Bearer ${secret}` });

  const bootstrap = await api('/api/bootstrap', { headers: bearer(readToken.secret) });
  assert.equal(bootstrap.family.id, familyId);
  await api('/api/resources/shoppingItems', {
    method: 'POST',
    headers: bearer(readToken.secret),
    body: { name: 'Milch' },
    expect: 403
  });
  await api('/api/fork/tokens', { headers: bearer(readToken.secret), expect: 403 });
  await api('/api/integrations', { headers: bearer(readToken.secret), expect: 403 });

  const writeToken = await api('/api/fork/tokens', {
    method: 'POST',
    headers: session,
    body: { name: 'n8n', scope: 'write', memberId: parent.id },
    expect: 201
  });
  const created = await api('/api/resources/shoppingItems', {
    method: 'POST',
    headers: bearer(writeToken.secret),
    body: { name: 'Brot', quantity: '1', isSelected: true, inCart: false, household: 'familie' },
    expect: 201
  });
  assert.equal(created.record.name, 'Brot');
  await api('/api/auth/logout', { method: 'POST', headers: bearer(writeToken.secret), expect: 403 });

  const summary = await api('/api/fork/v1/summary', { headers: bearer(readToken.secret) });
  assert.ok(summary.summary.shopping.some(item => item.name === 'Brot'));

  const notified = await api('/api/fork/v1/notify', {
    method: 'POST',
    headers: bearer(writeToken.secret),
    body: { title: 'Waschmaschine fertig', message: 'Bitte ausräumen' },
    expect: 201
  });
  assert.ok(notified.delivered >= 1);

  const list = await api('/api/fork/tokens', { headers: session });
  assert.equal(list.tokens.length, 2);
  assert.ok(list.tokens.every(token => !('secret' in token)));
  await api(`/api/fork/tokens/${readToken.token.id}`, { method: 'DELETE', headers: session });
  await api('/api/bootstrap', { headers: bearer(readToken.secret), expect: 401 });
});

test('webhooks deliver signed events, including semantic task completion', async () => {
  const created = await api('/api/fork/webhooks', {
    method: 'POST',
    headers: session,
    body: { name: 'Receiver', url: `${webhookReceiver.base}/hook`, events: ['task.*', 'event.created', 'notification.created'] },
    expect: 201
  });
  const secret = created.secret;
  await api('/api/fork/webhooks', {
    method: 'POST',
    headers: session,
    body: { name: 'Metadata', url: 'http://169.254.169.254/latest' },
    expect: 400
  });

  await api('/api/resources/events', {
    method: 'POST',
    headers: session,
    body: { title: 'Elternabend', date: '2026-12-20', time: '19:00', memberIds: [] },
    expect: 201
  });
  const task = await api('/api/resources/tasks', {
    method: 'POST',
    headers: session,
    body: { title: 'Müll rausbringen', memberId: child.id, stars: 5, dueDate: '2026-12-15' },
    expect: 201
  });
  await api(`/api/tasks/${task.record.id}/toggle`, { method: 'POST', headers: session });

  const completed = await waitFor(
    () => webhookCalls.find(call => call.body.type === 'task.completed'),
    { label: 'task.completed webhook' }
  );
  assert.ok(webhookCalls.some(call => call.body.type === 'event.created' && call.body.data.title === 'Elternabend'));
  assert.equal(completed.body.data.title, 'Müll rausbringen');
  assert.equal(completed.body.data.memberName, 'Mia');
  assert.equal(completed.body.family.id, familyId);
  const [, timestamp, signature] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(completed.headers['x-lx-signature']);
  assert.equal(
    signature,
    createHmac('sha256', secret).update(`${timestamp}.${completed.raw}`).digest('hex')
  );
  assert.equal(webhookModule.signWebhookBody(secret, timestamp, completed.raw), signature);
  assert.ok(!webhookCalls.some(call => call.body.type.startsWith('shopping_item')), 'filters apply');

  const testResult = await api(`/api/fork/webhooks/${created.endpoint.id}/test`, { method: 'POST', headers: session });
  assert.equal(testResult.ok, true);
  const status = await api('/api/fork/webhooks', { headers: session });
  assert.equal(status.endpoints.length, 1);
  assert.match(status.endpoints[0].lastStatus, /^ok 200/);
  assert.ok(status.deliveries.some(delivery => delivery.eventType === 'task.completed' && delivery.status === 'delivered'));

  webhookStatus = 500;
  const failing = await api(`/api/fork/webhooks/${created.endpoint.id}/test`, { method: 'POST', headers: session });
  assert.equal(failing.ok, false);
  webhookStatus = 200;
});

test('Home Assistant receives sensors and events from LX', async () => {
  await api('/api/fork/home-assistant', { method: 'PUT', headers: session, body: { enabled: true }, expect: 400 });
  await api('/api/integrations/home-assistant/setup', {
    method: 'POST',
    headers: session,
    body: { baseUrl: homeAssistant.base, token: 'ha-test-token' },
    expect: 201
  });
  const enabled = await api('/api/fork/home-assistant', {
    method: 'PUT',
    headers: session,
    body: { enabled: true, entityPrefix: 'Familie Test', eventTypes: ['shopping_item.*'] }
  });
  assert.equal(enabled.bridge.enabled, true);
  assert.equal(enabled.bridge.entityPrefix, 'familie_test');
  assert.ok(enabled.bridge.lastPushAt > 0, 'the response reports the push it just made');
  assert.equal(enabled.bridge.lastError, '');
  assert.ok(haStates.has('sensor.familie_test_events_today'));
  assert.ok(haStates.has('sensor.familie_test_shopping_list'));
  assert.ok(haStates.has('sensor.familie_test_mia_stars'));
  assert.equal(haStates.get('sensor.familie_test_mia_stars').state, '5');
  assert.equal(haStates.get('sensor.familie_test_next_waste_pickup').attributes.device_class, 'date');

  await api('/api/resources/shoppingItems', {
    method: 'POST',
    headers: session,
    body: { name: 'Äpfel', isSelected: true, inCart: false, household: 'familie' },
    expect: 201
  });
  const fired = await waitFor(
    () => haEvents.find(event => event.body.type === 'shopping_item.created' && event.body.data.name === 'Äpfel'),
    { label: 'HA event' }
  );
  assert.equal(fired.eventType, 'lx_family_event');
  await waitFor(
    () => haStates.get('sensor.familie_test_shopping_list')?.attributes.items.includes('Äpfel'),
    { label: 'debounced sensor push' }
  );
  assert.ok(!haEvents.some(event => event.body.type.startsWith('task.')), 'event filter applies');

  await api('/api/fork/home-assistant', { method: 'DELETE', headers: session });
  assert.ok(haDeleted.includes('sensor.familie_test_events_today'));
});

test('Todoist syncs chores and shopping in both directions', async () => {
  await api('/api/fork/todoist/connect', { method: 'POST', headers: session, body: { token: 'wrong' }, expect: 400 });
  const connected = await api('/api/fork/todoist/connect', {
    method: 'POST',
    headers: session,
    body: { token: 'todoist-test-token' }
  });
  assert.equal(connected.todoist.connected, true);
  assert.equal(connected.projects[0].name, 'Inbox');

  const localTask = await api('/api/resources/tasks', {
    method: 'POST',
    headers: session,
    body: { title: 'Zimmer aufräumen', memberId: child.id, stars: 3, dueDate: '2026-12-18', dueTime: '17:30' },
    expect: 201
  });
  const configured = await api('/api/fork/todoist', {
    method: 'PUT',
    headers: session,
    body: { syncTasks: true, syncShopping: true }
  });
  assert.equal(configured.todoist.tasksProjectName, 'LX Family – Tasks');
  const tasksProject = configured.todoist.tasksProjectId;
  const shoppingProject = configured.todoist.shoppingProjectId;
  const remoteTask = [...todoist.tasks.values()].find(task => task.content === 'Zimmer aufräumen');
  assert.ok(remoteTask, 'chore exported');
  assert.equal(remoteTask.project_id, tasksProject);
  assert.equal(remoteTask.due.date, '2026-12-18T16:30:00.000Z');
  assert.match(remoteTask.description, /Mia/);
  assert.ok(
    [...todoist.tasks.values()].some(task => task.project_id === shoppingProject && task.content === 'Brot'),
    'shopping exported'
  );
  assert.ok(
    ![...todoist.tasks.values()].some(task => task.content === 'Müll rausbringen'),
    'completed chores are not exported'
  );

  // Completed in Todoist → completed in LX, with stars for the child.
  remoteTask.checked = true;
  await api('/api/fork/todoist/sync', { method: 'POST', headers: session });
  let bootstrap = await api('/api/bootstrap', { headers: session });
  const syncedTask = bootstrap.resources.tasks.find(task => task.id === localTask.record.id);
  assert.equal(syncedTask.completed, true);
  assert.equal(bootstrap.members.find(member => member.id === child.id).stars, 5 + 3);

  // Created in Todoist → imported into LX.
  todoist.tasks.set('t-remote', {
    id: 't-remote', content: 'Fahrrad reparieren', description: '', project_id: tasksProject,
    checked: false, is_deleted: false, due: { date: '2026-12-19' }
  });
  todoist.tasks.set('t-milk', {
    id: 't-milk', content: 'Hafermilch', description: '2 Liter', project_id: shoppingProject,
    checked: false, is_deleted: false, due: null
  });
  const imported = await api('/api/fork/todoist/sync', { method: 'POST', headers: session });
  assert.equal(imported.stats.imported, 2);
  bootstrap = await api('/api/bootstrap', { headers: session });
  const importedTask = bootstrap.resources.tasks.find(task => task.title === 'Fahrrad reparieren');
  assert.equal(importedTask.memberId, parent.id);
  assert.equal(importedTask.dueDate, '2026-12-19');
  const oatMilk = bootstrap.resources.shoppingItems.find(item => item.name === 'Hafermilch');
  assert.equal(oatMilk.quantity, '2 Liter');

  // Checked off in LX → closed in Todoist; renamed in Todoist → renamed in LX.
  await api(`/api/resources/shoppingItems/${oatMilk.id}`, {
    method: 'PATCH',
    headers: session,
    body: { inCart: true }
  });
  todoist.tasks.get('t-remote').content = 'Fahrrad reparieren lassen';
  await api('/api/fork/todoist/sync', { method: 'POST', headers: session });
  assert.equal(todoist.tasks.get('t-milk').checked, true);
  bootstrap = await api('/api/bootstrap', { headers: session });
  assert.ok(bootstrap.resources.tasks.some(task => task.title === 'Fahrrad reparieren lassen'));

  // Deleted in LX → deleted in Todoist.
  await api(`/api/resources/tasks/${importedTask.id}`, { method: 'DELETE', headers: session });
  await api('/api/fork/todoist/sync', { method: 'POST', headers: session });
  assert.equal(todoist.tasks.get('t-remote').is_deleted, true);

  const status = await api('/api/fork/todoist', { headers: session });
  assert.equal(status.todoist.lastError, '');
  await api('/api/fork/todoist', { method: 'DELETE', headers: session });
});

test('Google Calendar connects with OAuth, imports read-only and syncs LX events both ways', async () => {
  const started = await api('/api/fork/google/oauth/start', {
    method: 'POST',
    headers: session,
    body: { clientId: 'client-123.apps.googleusercontent.com', clientSecret: 'client-secret' }
  });
  const authUrl = new URL(started.authUrl);
  assert.equal(authUrl.searchParams.get('access_type'), 'offline');
  assert.equal(authUrl.searchParams.get('scope'), googleModule.GOOGLE_SCOPE);
  assert.equal(started.redirectUri, `${baseUrl}/api/fork/google/oauth/callback`);

  // Desktop-style flow: the user pastes the address Google redirected to.
  const pasted = `http://127.0.0.1/?state=${encodeURIComponent(authUrl.searchParams.get('state'))}&code=good-code`;
  await api('/api/fork/google/oauth/complete', { method: 'POST', headers: session, body: { url: 'http://127.0.0.1/?code=x&state=forged' }, expect: 400 });
  const connected = await api('/api/fork/google/oauth/complete', { method: 'POST', headers: session, body: { url: pasted } });
  assert.equal(connected.google.connected, true);
  assert.equal(connected.google.accountEmail, 'parent@example.test');
  assert.equal(google.tokenRequests.at(-1).client_secret, 'client-secret');

  const calendars = await api('/api/fork/google/calendars', { headers: session });
  assert.deepEqual(calendars.calendars.map(calendar => calendar.name), ['Family', 'School']);

  addGoogleEvent('school@group.calendar.google.com', {
    summary: 'Schulfest',
    description: '<b>Bitte</b> Kuchen mitbringen',
    start: { date: '2026-12-21' },
    end: { date: '2026-12-22' }
  });
  const localEvent = await api('/api/resources/events', {
    method: 'POST',
    headers: session,
    body: { title: 'Zahnarzt', date: '2026-12-22', time: '09:30', endTime: '10:00', memberIds: [child.id] },
    expect: 201
  });

  const configured = await api('/api/fork/google', {
    method: 'PUT',
    headers: session,
    body: {
      readCalendars: [{ id: 'school@group.calendar.google.com', memberIds: [child.id] }, { id: 'family@group.calendar.google.com' }],
      writeCalendarId: 'family@group.calendar.google.com'
    }
  });
  assert.equal(configured.google.writeCalendarName, 'Family');

  let bootstrap = await api('/api/bootstrap', { headers: session });
  const schoolFest = bootstrap.resources.events.find(event => event.title === 'Schulfest');
  assert.equal(schoolFest.readOnly, true);
  assert.equal(schoolFest.allDay, true);
  assert.equal(schoolFest.notes, 'Bitte Kuchen mitbringen');
  assert.deepEqual(schoolFest.memberIds, [child.id]);
  assert.match(schoolFest.source, /^calendar-subscription:google-/);
  await api(`/api/resources/events/${schoolFest.id}`, {
    method: 'PATCH', headers: session, body: { title: 'Geändert' }, expect: 409
  });

  const pushed = [...google.events.values()].find(event => event.summary === 'Zahnarzt');
  assert.ok(pushed, 'LX event exported');
  assert.equal(pushed.calendarId, 'family@group.calendar.google.com');
  assert.deepEqual(pushed.start, { dateTime: '2026-12-22T09:30:00', timeZone: 'Europe/Berlin' });
  assert.equal(pushed.extendedProperties.private.lxEventId, localEvent.record.id);
  assert.ok(
    !bootstrap.resources.events.some(event => event.readOnly && event.title === 'Zahnarzt'),
    'own events are not imported a second time'
  );

  // Edited in Google → updated in LX.
  google.events.set(pushed.id, {
    ...pushed,
    summary: 'Zahnarzt (verschoben)',
    start: { dateTime: '2026-12-23T11:00:00+01:00' },
    end: { dateTime: '2026-12-23T11:30:00+01:00' },
    etag: '"changed"'
  });
  const remoteEdit = await api('/api/fork/google/sync', { method: 'POST', headers: session });
  assert.equal(remoteEdit.stats.updatedLocal, 1);
  bootstrap = await api('/api/bootstrap', { headers: session });
  let dentist = bootstrap.resources.events.find(event => event.id === localEvent.record.id);
  assert.equal(dentist.title, 'Zahnarzt (verschoben)');
  assert.equal(dentist.date, '2026-12-23');
  assert.equal(dentist.time, '11:00');

  // Edited in LX → updated in Google.
  await api(`/api/resources/events/${localEvent.record.id}`, {
    method: 'PATCH', headers: session, body: { location: 'Praxis Dr. Weiß' }
  });
  await api('/api/fork/google/sync', { method: 'POST', headers: session });
  assert.equal(google.events.get(pushed.id).location, 'Praxis Dr. Weiß');

  // Deleted in Google → moved to the LX recycle bin.
  google.events.get(pushed.id).status = 'cancelled';
  const remoteDelete = await api('/api/fork/google/sync', { method: 'POST', headers: session });
  assert.equal(remoteDelete.stats.deletedLocal, 1);
  bootstrap = await api('/api/bootstrap', { headers: session });
  dentist = bootstrap.resources.events.find(event => event.id === localEvent.record.id);
  assert.equal(dentist, undefined);
  const recycleBin = await api('/api/recycle-bin', { headers: session });
  assert.ok(JSON.stringify(recycleBin).includes('Zahnarzt'));

  // Deleted in LX → deleted in Google.
  const second = await api('/api/resources/events', {
    method: 'POST', headers: session, body: { title: 'Kino', date: '2026-12-27', allDay: true }, expect: 201
  });
  await api('/api/fork/google/sync', { method: 'POST', headers: session });
  const cinema = [...google.events.values()].find(event => event.summary === 'Kino');
  assert.deepEqual(cinema.start, { date: '2026-12-27' });
  await api(`/api/resources/events/${second.record.id}`, { method: 'DELETE', headers: session });
  await api('/api/fork/google/sync', { method: 'POST', headers: session });
  assert.equal(google.events.get(cinema.id).status, 'cancelled');

  await api('/api/fork/google', { method: 'DELETE', headers: session });
  bootstrap = await api('/api/bootstrap', { headers: session });
  assert.ok(!bootstrap.resources.events.some(event => event.title === 'Schulfest'), 'imports removed on disconnect');
});

test('Google OAuth callback rejects a forged state without a session', async () => {
  const response = await fetch(`${baseUrl}/api/fork/google/oauth/callback?code=good-code&state=forged.value`);
  assert.equal(response.status, 400);
  assert.match(await response.text(), /expired/);
});

test('shopping catalog and stored German categories follow the device language', async () => {
  const english = await api('/api/integrations/bring/catalog', { headers: { ...session, 'x-lx-language': 'en' } });
  assert.match(english.catalog.locale, /^en/);
  const german = await api('/api/integrations/bring/catalog', { headers: { ...session, 'x-lx-language': 'de' } });
  assert.match(german.catalog.locale, /^de/);

  const [{ default: i18next }, { resources }, labels] = await Promise.all([
    import('i18next'),
    import('../src/i18n/resources.js'),
    import('../src/fork/categoryLabels.js')
  ]);
  await i18next.init({ resources, lng: 'en', fallbackLng: 'en', interpolation: { escapeValue: false } });
  assert.equal(labels.taskCategoryLabel('Haushalt'), 'Household');
  assert.equal(labels.taskCategoryLabel('Küche'), 'Kitchen');
  assert.equal(labels.taskCategoryLabel('Garage'), 'Garage');
  assert.equal(labels.shoppingCategoryLabel('Obst & Gemüse'), 'Fruit & vegetables');
  assert.equal(labels.shoppingCategoryLabel('Vorräte'), 'Pantry');
  assert.equal(labels.shoppingCategoryLabel('Eigene Artikel'), 'Own items');
  assert.equal(labels.shoppingCategoryLabel('Fruits & Vegetables'), 'Fruits & Vegetables');
  await i18next.changeLanguage('de');
  assert.equal(labels.taskCategoryLabel('Haushalt'), 'Haushalt');
  assert.equal(labels.shoppingCategoryLabel('Obst & Gemüse'), 'Obst & Gemüse');
});

test('tablet: parents decide what the wall display may change, and the lock checks a parent', async () => {
  const tabletModule = await import('./fork/tablet.js');
  const defaults = tabletModule.DEFAULT_WALL_PERMISSIONS;
  const decide = (request, permissions = defaults) =>
    tabletModule.wallTabletDecision(request, permissions);
  const adding = { ...defaults, addShopping: true };
  const itemPath = '/api/resources/shoppingItems/a';
  assert.equal(decide({ method: 'POST', path: '/api/resources/shoppingItems' }), undefined);
  assert.equal(decide({ method: 'POST', path: '/api/resources/shoppingItems' }, adding), true);
  assert.equal(decide({ method: 'POST', path: '/api/resources/events' }, adding), undefined);
  assert.equal(decide({ method: 'DELETE', path: itemPath }, adding), undefined);
  assert.equal(decide({ method: 'PATCH', path: itemPath, body: { isSelected: true, inCart: false } }, adding), true);
  assert.equal(decide({ method: 'PATCH', path: itemPath, body: { isSelected: false, inCart: false } }, adding), undefined);
  assert.equal(decide({ method: 'PATCH', path: itemPath, body: { isSelected: true, name: 'x' } }, adding), undefined);
  assert.equal(decide({ method: 'PATCH', path: itemPath, body: { inCart: true } }), undefined);
  assert.equal(decide({ method: 'PATCH', path: itemPath, body: { inCart: true } }, { ...defaults, checkShopping: false }), false);
  assert.equal(decide({ method: 'POST', path: '/api/tasks/t/toggle' }, { ...defaults, checkTasks: false }), false);
  assert.equal(decide({ method: 'POST', path: '/api/tasks/t/complete-as' }), true);

  const wall = (await api('/api/members', {
    method: 'POST',
    headers: session,
    body: { name: 'Kitchen tablet', role: 'wall', position: 'wanddisplay' },
    expect: 201
  })).member;
  const before = await api('/api/fork/tablet', { headers: session });
  assert.deepEqual(before.wall, { checkTasks: true, checkShopping: true, addShopping: false, showRoutines: false });
  assert.equal(before.parentPinSet, false);
  await api('/api/members', {
    method: 'POST',
    headers: session,
    body: { name: 'Sam', role: 'adult', position: 'papa', pin: '4321' },
    expect: 201
  });

  const login = await fetch(`${baseUrl}/api/auth/family`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ familyId, password: 'fork-family-4711' })
  });
  assert.equal(login.status, 200);
  const wallSession = { cookie: login.headers.get('set-cookie').split(';')[0] };
  await api('/api/auth/member', { method: 'POST', headers: wallSession, body: { memberId: wall.id } });
  assert.equal((await api('/api/fork/tablet', { headers: wallSession })).parentPinSet, true);

  // Adding to the shopping list is off until a parent allows it.
  const butter = { id: 'shop-wall-butter', name: 'Butter', isSelected: true, inCart: false, household: 'familie' };
  const refused = await api('/api/resources/shoppingItems', {
    method: 'POST', headers: wallSession, body: butter, expect: 403
  });
  assert.equal(refused.wallDisplayReadOnly, true);
  await api('/api/fork/tablet', {
    method: 'PUT', headers: wallSession, body: { wall: { addShopping: true } }, expect: 403
  });
  const allowed = await api('/api/fork/tablet', {
    method: 'PUT', headers: session, body: { wall: { addShopping: true } }
  });
  assert.deepEqual(allowed.wall, { checkTasks: true, checkShopping: true, addShopping: true, showRoutines: false });
  const created = await api('/api/resources/shoppingItems', {
    method: 'POST', headers: wallSession, body: butter, expect: 201
  });
  assert.equal(created.record.name, 'Butter');
  // It may put an item back on the list, but not rename, remove or delete one.
  await api(`/api/resources/shoppingItems/${created.record.id}`, {
    method: 'PATCH', headers: wallSession, body: { isSelected: true, inCart: false }
  });
  await api(`/api/resources/shoppingItems/${created.record.id}`, {
    method: 'PATCH', headers: wallSession, body: { name: 'Margarine' }, expect: 403
  });
  await api(`/api/resources/shoppingItems/${created.record.id}`, {
    method: 'PATCH', headers: wallSession, body: { isSelected: false, inCart: false }, expect: 403
  });
  await api(`/api/resources/shoppingItems/${created.record.id}`, {
    method: 'DELETE', headers: wallSession, expect: 403
  });
  await api('/api/resources/events', {
    method: 'POST', headers: wallSession, body: { title: 'Party', date: '2026-12-20' }, expect: 403
  });

  // The "who did it?" chooser works for the wall display ...
  const chore = await api('/api/resources/tasks', {
    method: 'POST',
    headers: session,
    body: { title: 'Spülmaschine ausräumen', memberId: parent.id, stars: 3, dueDate: '2026-12-15' },
    expect: 201
  });
  const done = await api(`/api/tasks/${chore.record.id}/complete-as`, {
    method: 'POST', headers: wallSession, body: { memberId: parent.id }
  });
  assert.equal(done.task.completed, true);
  // ... a child's task still waits for a parent ...
  const childChore = await api('/api/resources/tasks', {
    method: 'POST',
    headers: session,
    body: { title: 'Zimmer aufräumen', memberId: child.id, stars: 3, dueDate: '2026-12-15' },
    expect: 201
  });
  const requested = await api(`/api/tasks/${childChore.record.id}/complete-as`, {
    method: 'POST', headers: wallSession, body: { memberId: child.id }
  });
  assert.equal(requested.task.completed, false);
  assert.equal(requested.task.completionStatus, 'pending_approval');
  // ... a child profile still cannot complete for someone else ...
  const childLogin = await fetch(`${baseUrl}/api/auth/family`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ familyId, password: 'fork-family-4711' })
  });
  const childSession = { cookie: childLogin.headers.get('set-cookie').split(';')[0] };
  await api('/api/auth/member', { method: 'POST', headers: childSession, body: { memberId: child.id } });
  const another = await api('/api/resources/tasks', {
    method: 'POST',
    headers: session,
    body: { title: 'Blumen gießen', memberId: parent.id, stars: 2, dueDate: '2026-12-15' },
    expect: 201
  });
  await api(`/api/tasks/${another.record.id}/complete-as`, {
    method: 'POST', headers: childSession, body: { memberId: parent.id }, expect: 403
  });
  // ... and parents can switch task ticking off for the wall display.
  await api('/api/fork/tablet', { method: 'PUT', headers: session, body: { wall: { checkTasks: false } } });
  await api(`/api/tasks/${another.record.id}/complete-as`, {
    method: 'POST', headers: wallSession, body: { memberId: parent.id }, expect: 403
  });
  await api(`/api/tasks/${another.record.id}/toggle`, {
    method: 'POST', headers: wallSession, expect: 403
  });

  // The PIN lock accepts a parent's PIN or the family password, from any profile.
  await api('/api/fork/tablet/unlock', { method: 'POST', headers: wallSession, body: { secret: '4321' } });
  await api('/api/fork/tablet/unlock', { method: 'POST', headers: childSession, body: { secret: 'fork-family-4711' } });
  await api('/api/fork/tablet/unlock', { method: 'POST', headers: wallSession, body: { secret: '' }, expect: 401 });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await api('/api/fork/tablet/unlock', { method: 'POST', headers: wallSession, body: { secret: '0000' }, expect: 401 });
  }
  const locked = await api('/api/fork/tablet/unlock', {
    method: 'POST', headers: wallSession, body: { secret: '4321' }, expect: 429
  });
  assert.ok(locked.retryAfterSeconds > 0);
  // API tokens cannot reach the lock at all.
  const token = await api('/api/fork/tokens', {
    method: 'POST', headers: session, body: { name: 'lock probe', scope: 'write', memberId: parent.id }, expect: 201
  });
  await api('/api/fork/tablet/unlock', {
    method: 'POST',
    headers: { authorization: `Bearer ${token.secret}` },
    body: { secret: '4321' },
    expect: 403
  });
});

test('shopping mirror helpers keep names and amounts intact', async () => {
  const mirror = await import('./fork/shoppingMirror.js');
  const grocyModule = await import('./fork/grocy.js');
  assert.equal(mirror.itemLabel('Milch', '2 l'), 'Milch (2 l)');
  assert.equal(mirror.itemLabel('Milch', '1 Stk'), 'Milch');
  assert.equal(mirror.itemLabel('Milch', '1 pc'), 'Milch');
  assert.deepEqual(mirror.parseItemLabel('Milch (2 l)'), { name: 'Milch', quantity: '2 l' });
  assert.deepEqual(mirror.parseItemLabel('Eier'), { name: 'Eier', quantity: '' });
  assert.deepEqual(mirror.parseItemLabel('Kekse (Schoko) extra'), { name: 'Kekse (Schoko) extra', quantity: '' });
  assert.equal(grocyModule.plainAmount('3'), 3);
  assert.equal(grocyModule.plainAmount('2x'), 2);
  assert.equal(grocyModule.plainAmount('1,5'), 1.5);
  assert.equal(grocyModule.plainAmount('2 l'), null);
  assert.equal(grocyModule.grocyBaseUrl('http://grocy.local:9283/shoppinglist?list=1'), 'http://grocy.local:9283');
  assert.equal(grocyModule.grocyBaseUrl('https://home.example/grocy/api/'), 'https://home.example/grocy');
  assert.equal(grocyModule.grocyBaseUrl('ftp://x'), null);
});

test('Home Assistant to-do list (e.g. Google Keep) syncs the shopping list both ways', async () => {
  const keep = haTodo.lists['todo.google_keep_einkauf'];
  keep.items.push(
    { uid: 'keep-1', summary: 'Hafermilch (2 l)', status: 'needs_action' },
    { uid: 'keep-2', summary: 'Alte Batterien', status: 'completed' }
  );
  const lxItem = async name => (await api('/api/bootstrap', { headers: session })).resources.shoppingItems
    .find(item => item.name === name);
  await api('/api/resources/shoppingItems', {
    method: 'POST',
    headers: session,
    body: { id: 'shop-kaffee', name: 'Kaffeebohnen', quantity: '500 g', isSelected: true, inCart: false, household: 'familie' },
    expect: 201
  });

  const lists = await api('/api/fork/ha-todo/lists', { headers: session });
  assert.deepEqual(lists.lists.map(list => list.entityId), ['todo.google_keep_einkauf', 'todo.shopping_list']);
  await api('/api/fork/ha-todo', { method: 'PUT', headers: session, body: { entityId: 'todo.nope' }, expect: 404 });

  const enabled = await api('/api/fork/ha-todo', {
    method: 'PUT', headers: session, body: { entityId: 'todo.google_keep_einkauf' }
  });
  assert.equal(enabled.haTodo.enabled, true);
  assert.equal(enabled.haTodo.entityName, 'Einkauf (Keep)');
  assert.equal(enabled.haTodo.lastError, '');
  // LX -> Keep, with the amount in the text because Keep items are one line.
  assert.ok(keep.items.some(item => item.summary === 'Kaffeebohnen (500 g)' && item.status === 'needs_action'));
  // Keep -> LX, open items only.
  const oatMilk = await lxItem('Hafermilch');
  assert.equal(oatMilk.quantity, '2 l');
  assert.equal(oatMilk.isSelected, true);
  assert.equal(await lxItem('Alte Batterien'), undefined);
  const exportedCount = keep.items.length;

  // A second run changes nothing.
  const again = await api('/api/fork/ha-todo/sync', { method: 'POST', headers: session });
  assert.deepEqual(
    Object.values(again.stats).reduce((sum, value) => sum + value, 0),
    0,
    `nothing to do: ${JSON.stringify(again.stats)}`
  );
  assert.equal(keep.items.length, exportedCount);

  // Ticked off in Keep -> ticked off in LX.
  keep.items.find(item => item.uid === 'keep-1').status = 'completed';
  await api('/api/fork/ha-todo/sync', { method: 'POST', headers: session });
  assert.equal((await lxItem('Hafermilch')).inCart, true);

  // Ticked off and renamed in LX -> in Keep (after the debounce).
  await api('/api/resources/shoppingItems/shop-kaffee', {
    method: 'PATCH', headers: session, body: { inCart: true }
  });
  await waitFor(
    () => keep.items.find(item => item.summary === 'Kaffeebohnen (500 g)')?.status === 'completed',
    { label: 'tick-off reaches Home Assistant' }
  );
  await api('/api/resources/shoppingItems/shop-kaffee', {
    method: 'PATCH', headers: session, body: { inCart: false, quantity: '1 kg' }
  });
  await waitFor(
    () => keep.items.some(item => item.summary === 'Kaffeebohnen (1 kg)' && item.status === 'needs_action'),
    { label: 'new amount reaches Home Assistant' }
  );

  // Said to Google: "add toothpaste" -> appears in Keep -> LX.
  keep.items.push({ uid: 'keep-3', summary: 'Zahnpasta', status: 'needs_action' });
  await api('/api/fork/ha-todo/sync', { method: 'POST', headers: session });
  assert.equal((await lxItem('Zahnpasta')).isSelected, true);

  // Removed in Keep -> off the LX list; deleted in LX -> gone from Keep.
  keep.items = keep.items.filter(item => item.uid !== 'keep-3');
  await api('/api/fork/ha-todo/sync', { method: 'POST', headers: session });
  assert.equal(await lxItem('Zahnpasta'), undefined);
  await api('/api/resources/shoppingItems/shop-kaffee', { method: 'DELETE', headers: session });
  await waitFor(
    () => !keep.items.some(item => item.summary.startsWith('Kaffeebohnen')),
    { label: 'deletion reaches Home Assistant' }
  );
});

test('Grocy shopping list syncs both ways and links Grocy products', async () => {
  await api('/api/fork/grocy/connect', {
    method: 'POST', headers: session, body: { url: `${grocyMock.base}/grocy`, apiKey: 'wrong' }, expect: 401
  });
  grocy.items.push(
    { id: 101, shopping_list_id: 1, product_id: null, note: 'Eier (10 Stück)', amount: 1, done: 0 },
    { id: 102, shopping_list_id: 1, product_id: 5, note: '', amount: 2, done: 0 },
    { id: 103, shopping_list_id: 2, product_id: null, note: 'Schrauben', amount: 1, done: 0 }
  );
  const connected = await api('/api/fork/grocy/connect', {
    method: 'POST',
    headers: session,
    body: { url: `${grocyMock.base}/grocy/shoppinglist`, apiKey: 'grocy-test-key' }
  });
  assert.equal(connected.grocy.baseUrl, `${grocyMock.base}/grocy`);
  assert.equal(connected.grocy.grocyVersion, '4.5.0');
  assert.deepEqual(connected.lists.map(list => list.name), ['Shopping list', 'Baumarkt']);
  assert.equal(connected.grocy.enabled, false);

  await api('/api/resources/shoppingItems', {
    method: 'POST',
    headers: session,
    body: { id: 'shop-hafer', name: 'Haferflocken', quantity: '3', isSelected: true, inCart: false, household: 'familie' },
    expect: 201
  });
  const enabled = await api('/api/fork/grocy', {
    method: 'PUT', headers: session, body: { enabled: true, shoppingListId: 1 }
  });
  assert.equal(enabled.grocy.enabled, true);
  assert.equal(enabled.grocy.lastError, '');
  const lxItems = async () => (await api('/api/bootstrap', { headers: session })).resources.shoppingItems;
  const byName = async name => (await lxItems()).find(item => item.name === name);

  // Grocy -> LX: free text and product items; the other Grocy list stays out.
  assert.equal((await byName('Eier')).quantity, '10 Stück');
  assert.equal((await byName('Butter')).quantity, '2');
  assert.equal(await byName('Schrauben'), undefined);
  // LX -> Grocy: a known product is added as that product, with its amount.
  const oats = grocy.items.find(item => item.product_id === 7);
  assert.ok(oats, 'Haferflocken linked to the Grocy product');
  assert.equal(oats.amount, 3);
  // LX -> Grocy: other items as free text.
  assert.ok(!grocy.items.some(item => item.note === 'Hafermilch (2 l)'), 'ticked-off LX items are not sent');

  // Ticked off in Grocy -> in LX.
  grocy.items.find(item => item.id === 101).done = 1;
  await api('/api/fork/grocy/sync', { method: 'POST', headers: session });
  assert.equal((await byName('Eier')).inCart, true);

  // Changed in LX -> in Grocy.
  const butter = await byName('Butter');
  await api(`/api/resources/shoppingItems/${butter.id}`, {
    method: 'PATCH', headers: session, body: { quantity: '4' }
  });
  await waitFor(() => grocy.items.find(item => item.id === 102)?.amount === 4, { label: 'amount reaches Grocy' });

  // Home Assistant and Grocy at the same time: LX keeps them in step.
  const keep = haTodo.lists['todo.google_keep_einkauf'];
  keep.items.push({ uid: 'keep-9', summary: 'Spülmittel', status: 'needs_action' });
  await api('/api/fork/ha-todo/sync', { method: 'POST', headers: session });
  await waitFor(() => grocy.items.some(item => item.note === 'Spülmittel'), { label: 'Keep item reaches Grocy' });
  await waitFor(
    () => keep.items.some(item => item.summary === 'Butter (4)'),
    { label: 'Grocy item reaches Keep' }
  );

  const status = await api('/api/fork/status', { headers: session });
  assert.equal(status.grocy.enabled, true);
  assert.equal(status.haTodo.enabled, true);

  await api('/api/fork/grocy', { method: 'DELETE', headers: session });
  await api('/api/fork/ha-todo', { method: 'DELETE', headers: session });
  assert.equal((await api('/api/fork/grocy', { headers: session })).grocy.connected, false);
  assert.equal((await api('/api/fork/ha-todo', { headers: session })).haTodo.configured, false);
});

test('Grocy: food to use soon, with matching recipes', async () => {
  const grocyModule = await import('./fork/grocy.js');
  const { recipesUsing } = await import('./fork/recipeMatch.js');
  assert.deepEqual(grocyModule.useSoonItems(null), []);
  const recipes = [
    { id: 'r1', title: 'Omelette', ingredients: ['3 eggs', '50 ml milk'] },
    { id: 'r2', title: 'Pancakes', ingredients: ['200 ml buttermilk', 'flour'] }
  ];
  assert.deepEqual(recipesUsing('Egg', recipes).map(recipe => recipe.id), ['r1']);
  assert.deepEqual(recipesUsing('Milk 1L', recipes).map(recipe => recipe.id), ['r1']);
  assert.deepEqual(recipesUsing('12', recipes), []);

  assert.deepEqual(
    (({ connected, items }) => ({ connected, items }))(
      await api('/api/fork/grocy/use-soon', { headers: session })
    ),
    { connected: false, items: [] }
  );
  await api('/api/resources/savedRecipes', {
    method: 'POST',
    headers: session,
    body: { title: 'Tomatensuppe', ingredients: ['500 g Tomaten', 'Salz'], instructions: [] },
    expect: 201
  });
  grocy.volatile = {
    due_products: [
      { product_id: 1, amount: 2, best_before_date: '2026-12-18', product: { name: 'Tomate' } },
      { product_id: 2, amount: 1, best_before_date: '2999-12-31', product: { name: 'Salz' } }
    ],
    overdue_products: [{ product_id: 3, amount: '1', best_before_date: '2026-12-12', product: { name: 'Joghurt' } }],
    expired_products: [],
    missing_products: [{ id: 9, name: 'Reis' }]
  };
  await api('/api/fork/grocy/connect', {
    method: 'POST', headers: session, body: { url: `${grocyMock.base}/grocy`, apiKey: 'grocy-test-key' }
  });
  const soon = await api('/api/fork/grocy/use-soon', { headers: session });
  assert.equal(soon.connected, true);
  assert.deepEqual(
    soon.items.map(item => [item.name, item.date, item.amount, item.recipes.map(recipe => recipe.title)]),
    [['Joghurt', '2026-12-12', '1', []], ['Tomate', '2026-12-18', '2', ['Tomatensuppe']]]
  );
  await api('/api/fork/grocy/use-soon', { headers: session });
  assert.deepEqual(grocy.volatileCalls, ['5'], 'the answer is cached');
  await api('/api/fork/grocy', { method: 'DELETE', headers: session });
  assert.equal((await api('/api/fork/grocy/use-soon', { headers: session })).connected, false);
});

test('routines: dates, reminders, wall display, sensors and events', async () => {
  const today = new Date().toLocaleDateString('en-CA');
  const create = body => api('/api/resources/dailyRoutines', {
    method: 'POST', headers: session, body, expect: 201
  });
  const mine = (await create({
    memberId: parent.id,
    title: 'Early shift',
    weekdays: [],
    dateOverrides: { [today]: true, nonsense: true },
    reminderTime: '06:30',
    steps: [{ id: 'coffee', title: 'Coffee' }, { id: 'keys', title: 'Keys' }]
  })).record;
  assert.deepEqual(mine.weekdays, []);
  assert.deepEqual(mine.dateOverrides, { [today]: true });
  const off = (await create({
    memberId: parent.id, title: 'Late shift', weekdays: [], reminderTime: '06:30', steps: [{ id: 'a', title: 'A' }]
  })).record;
  await create({ memberId: child.id, title: 'School', steps: [{ id: 'bag', title: 'Bag' }] });

  // Reminder: at its time, once, only for its owner and only on days it applies.
  const reminders = async () =>
    (await api('/api/notifications', { headers: session })).notifications.filter(
      entry => /Early shift|Late shift/.test(entry.title)
    );
  const at = time => new Date(`${today}T${time}:00`).getTime();
  await app.locals.runEventReminderSweep(at('06:29'));
  assert.equal((await reminders()).length, 0);
  await app.locals.runEventReminderSweep(at('06:30'));
  await app.locals.runEventReminderSweep(at('06:31'));
  const sent = await reminders();
  assert.equal(sent.length, 1);
  assert.match(sent[0].title, /Early shift/);
  assert.match(sent[0].body, /2 of 2/);

  // The wall display sees and ticks routines only when parents allow it.
  const { members } = await api('/api/bootstrap', { headers: session });
  const wall = members.find(member => member.role === 'wall');
  const signIn = async memberId => {
    const login = await fetch(`${baseUrl}/api/auth/family`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ familyId, password: 'fork-family-4711' })
    });
    const headers = { cookie: login.headers.get('set-cookie').split(';')[0] };
    await api('/api/auth/member', { method: 'POST', headers, body: { memberId } });
    return headers;
  };
  const wallSession = await signIn(wall.id);
  const childSession = await signIn(child.id);
  const visible = async headers =>
    (await api('/api/bootstrap', { headers })).resources.dailyRoutines.map(routine => routine.title).sort();
  const tick = (headers, stepId, expect = 200) => api(`/api/routines/${mine.id}/toggle`, {
    method: 'POST', headers, body: { stepId, date: today }, expect
  });
  await api('/api/fork/tablet', {
    method: 'PUT', headers: session, body: { wall: { showRoutines: false, checkTasks: true } }
  });
  assert.deepEqual(await visible(wallSession), []);
  await tick(wallSession, 'coffee', 403);
  await api('/api/fork/tablet', { method: 'PUT', headers: session, body: { wall: { showRoutines: true } } });
  assert.deepEqual(await visible(wallSession), ['Early shift', 'Late shift', 'School']);
  assert.equal(
    (await api('/api/resources/dailyRoutines', { headers: wallSession })).records.length, 3
  );
  await tick(wallSession, 'coffee');
  await api('/api/fork/tablet', { method: 'PUT', headers: session, body: { wall: { checkTasks: false } } });
  await tick(wallSession, 'keys', 403);
  await api(`/api/resources/dailyRoutines/${mine.id}`, {
    method: 'PATCH', headers: wallSession, body: { title: 'x' }, expect: 403
  });
  // Children keep seeing only their own, also in the summary.
  assert.deepEqual(await visible(childSession), ['School']);
  await tick(childSession, 'keys', 403);
  const summaryFor = async headers => (await api('/api/fork/v1/summary', { headers })).summary;
  assert.deepEqual((await summaryFor(childSession)).routines.map(routine => routine.title), ['School']);

  // Home Assistant: a sensor, and an event once the last step is done.
  const summary = await summaryFor(session);
  assert.deepEqual(
    summary.routines.map(routine => [routine.title, routine.member, routine.done, routine.total]),
    [['Early shift', 'Alex', 1, 2], ['School', 'Mia', 0, 1]]
  );
  const sensor = haModule
    .buildHomeAssistantStates(summary, { prefix: 'lx_family', familyLabel: 'LX' })
    .find(entry => entry.entityId === 'sensor.lx_family_open_routines');
  assert.equal(String(sensor.state), '2');
  assert.equal(sensor.attributes.routines[0].steps_done, 1);
  const changes = [];
  const stop = hub.onRecordChange(change => changes.push(change));
  await tick(session, 'keys');
  await waitFor(() => changes.length, { label: 'routine change' });
  stop();
  const { automationEventFromRecordChange } = await import('./fork/automationEvents.js');
  const event = automationEventFromRecordChange(changes[0], { members });
  assert.equal(event.type, 'routine.completed');
  assert.equal(event.data.memberName, 'Alex');

  // Done routines are not mentioned again, even at a new reminder time.
  await api(`/api/resources/dailyRoutines/${mine.id}`, {
    method: 'PATCH', headers: session, body: { reminderTime: '07:00' }
  });
  await app.locals.runEventReminderSweep(at('07:00'));
  assert.equal((await reminders()).length, 1);
  assert.ok(off.id);
});

test('Claude connector: tools follow the token and LX\'s own rules', async () => {
  const makeToken = async (scope, memberId = parent.id) =>
    (await api('/api/fork/tokens', {
      method: 'POST', headers: session, body: { name: `Claude ${scope}`, scope, memberId }, expect: 201
    })).secret;
  const write = await makeToken('write');
  const read = await makeToken('read');
  let nextId = 1;
  const rpc = async (token, method, params) =>
    (await api('/api/fork/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: { jsonrpc: '2.0', id: nextId++, method, params }
    }));
  const tool = async (token, name, args = {}) => {
    const { result } = await rpc(token, 'tools/call', { name, arguments: args });
    const value = result.content[0].text;
    return result.isError ? { error: value } : JSON.parse(value);
  };

  // Sign-in, handshake and what is refused.
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  await api('/api/fork/mcp', { method: 'POST', body: ping, expect: 401 });
  await api('/api/fork/mcp', { method: 'POST', headers: session, body: ping, expect: 401 });
  await api('/api/fork/mcp', { method: 'POST', headers: { authorization: 'Bearer lxf_wrong' }, body: ping, expect: 401 });
  await api('/api/fork/mcp', { headers: { authorization: `Bearer ${read}` }, expect: 405 });
  await api('/api/fork/mcp', {
    method: 'POST', headers: { authorization: `Bearer ${read}` },
    body: { jsonrpc: '2.0', method: 'notifications/initialized' }, expect: 202
  });
  const hello = await rpc(read, 'initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assert.equal(hello.result.protocolVersion, '2025-06-18');
  assert.equal((await rpc(read, 'initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25');
  assert.equal((await rpc(read, 'nope')).error.code, -32601);
  assert.equal((await rpc(read, 'tools/call', { name: 'constructor' })).error.code, -32602);

  const names = async token => (await rpc(token, 'tools/list')).result.tools;
  assert.ok((await names(read)).every(entry => entry.annotations.readOnlyHint));
  assert.ok((await names(write)).some(entry => entry.name === 'add_event' && !entry.annotations.readOnlyHint));
  assert.match((await tool(read, 'add_shopping_items', { items: [{ name: 'Kaffee' }] })).error, /read-only/);

  // Appointments: all-day end dates are exclusive inside LX only.
  const trip = await tool(write, 'add_event', { title: 'Ausflug', date: '2030-05-04', last_day: '2030-05-05', people: ['mia'] });
  assert.equal(trip.added.lastDay, '2030-05-05');
  assert.deepEqual(trip.added.people, ['Mia']);
  const range = (from, to, person) => tool(read, 'list_events', { from, to, ...(person ? { person } : {}) });
  assert.equal((await range('2030-05-05', '2030-05-05')).events[0].title, 'Ausflug');
  assert.equal((await range('2030-05-06', '2030-05-06')).total, 0);
  assert.equal((await range('2030-05-04', '2030-05-04', 'Alex')).total, 0);
  assert.match((await tool(write, 'add_event', { title: 'X', date: 'morgen' })).error, /wrong format/);
  assert.match((await tool(write, 'add_event', { title: 'X', date: '2030-05-04', people: ['Bob'] })).error, /Alex, Mia/);

  // A child's chore waits for a parent, and a second call does not undo it.
  const chore = (await tool(write, 'add_task', { title: 'Tisch decken', person: 'Mia' })).added;
  assert.equal(chore.stars, 0);
  assert.ok((await tool(read, 'list_tasks', { person: 'Mia' })).tasks.some(task => task.id === chore.id));
  assert.equal((await tool(write, 'complete_task', { id: chore.id })).updated.status, 'waiting for approval');
  assert.equal((await tool(write, 'complete_task', { id: chore.id })).unchanged.status, 'waiting for approval');

  const items = { items: [{ name: 'Kaffeebohnen', quantity: '1 kg' }, { name: 'kaffeebohnen' }] };
  assert.deepEqual(await tool(write, 'add_shopping_items', items), { added: ['Kaffeebohnen'], alreadyListed: ['Kaffeebohnen'] });

  const dinner = { date: '2030-05-08', meal: 'dinner', dish: 'Suppe' };
  await tool(write, 'plan_meal', dinner);
  assert.match((await tool(write, 'plan_meal', { ...dinner, dish: 'Pizza' })).error, /already planned/);
  await tool(write, 'plan_meal', { ...dinner, dish: 'Pizza', replace: true });
  assert.deepEqual((await tool(read, 'list_meals', { week_of: '2030-05-06' })).meals, [
    { date: '2030-05-08', meal: 'dinner', dish: 'Pizza' }
  ]);

  assert.ok((await tool(write, 'notify_family', { title: 'Hallo', people: ['Alex'] })).delivered >= 1);
  assert.ok((await tool(read, 'get_overview')).shopping.some(item => item.name === 'Kaffeebohnen'));

  // A child's token stays within a child's rights.
  const childToken = await makeToken('write', child.id);
  assert.ok((await tool(childToken, 'add_task', { title: 'Nein', person: 'Alex' })).error);
  assert.ok((await tool(childToken, 'notify_family', { title: 'Nein' })).error);
});

test('a meal saved without a week stays in the week it was saved in', async () => {
  const { record } = await api('/api/resources/meals', {
    method: 'POST', headers: session, expect: 201,
    body: { day: 'Montag', meal: 'Frühstück', recipe: 'Müsli', household: 'familie' }
  });
  const savedAt = Date.parse('2026-03-04T10:00:00Z');
  database.prepare('UPDATE family_records SET updated_at = ? WHERE id = ?').run(savedAt, record.id);
  const { resources } = await api('/api/bootstrap', { headers: session });
  assert.equal(resources.meals.find(meal => meal.id === record.id).weekStart, '2026-03-02');
});

test('work shifts: plan days, follow calendar edits, drive routines and reminders', async () => {
  const shiftsModule = await import('../shared/shifts.js');
  const today = summaryModule.dateKeyInZone();
  const day = offset => summaryModule.addDays(today, offset);
  const plan = (days, expect = 200, headers = session) => api('/api/fork/v1/shifts', {
    method: 'POST', headers, body: { memberId: parent.id, days }, expect
  });
  const saveTypes = types => api('/api/fork/v1/shifts/types', {
    method: 'PUT', headers: session, body: { memberId: parent.id, types }
  });
  const [early, night] = (await saveTypes([
    { name: 'Frueh', start: '06:00', end: '14:00' },
    { name: 'Nacht', start: '22:00', end: '06:00' }
  ])).types;

  // Wrong input changes nothing, also not the valid days before it.
  await plan([{ date: day(1), type: early.id }, { date: '2026-02-31', off: true }], 400);
  await plan([{ date: day(1), type: 'gone' }], 400);
  await plan([{ date: day(1), start: '08:00' }], 400);
  assert.equal((await api(`/api/fork/v1/shifts?memberId=${parent.id}`, { headers: session })).shifts.length, 0);

  const planned = (await plan([
    { date: today, type: early.id },
    { date: day(1), type: night.id },
    { date: day(2), off: true },
    { date: day(3), start: '11:15', end: '19:00' }
  ])).shifts;
  assert.deepEqual(planned.map(shift => [shift.title, shift.start]), [
    ['Frueh', '06:00'], ['Nacht', '22:00'], ['Day off', ''], ['Work', '11:15']
  ]);
  const event = async id => (await api('/api/resources/events', { headers: session })).records.find(entry => entry.id === id);
  assert.equal((await event(planned[1].id)).endDate, day(2));
  assert.deepEqual((await event(planned[0].id)).memberIds, [parent.id]);

  // A routine for early shifts, and one for every start from 10:00 on.
  const routine = async (title, shiftRule) => (await api('/api/resources/dailyRoutines', {
    method: 'POST', headers: session, expect: 201,
    body: { memberId: parent.id, title, shiftRule, steps: [{ id: 'a', title: 'A' }] }
  })).record;
  const forEarly = await routine('Schicht frueh', { on: [early.id], lead: 90 });
  const forLate = await routine('Schicht spaet', { on: ['work'], from: '10:00' });
  assert.deepEqual(forEarly.shiftDays, { [today]: '06:00' });
  assert.deepEqual(Object.keys(forLate.shiftDays), [day(1), day(3)]);

  // Reminder 90 minutes before the start.
  const at = time => new Date(`${today}T${time}:00`).getTime();
  const reminded = async () => (await api('/api/notifications', { headers: session }))
    .notifications.filter(entry => /Schicht frueh/.test(entry.title)).length;
  await app.locals.runEventReminderSweep(at('04:29'));
  assert.equal(await reminded(), 0);
  await app.locals.runEventReminderSweep(at('04:30'));
  assert.equal(await reminded(), 1);
  assert.equal(shiftsModule.routineReminderTime({ shiftRule: { lead: 90 }, shiftDays: { x: '00:30' } }, 'x'), '00:00');

  // Planning a day again replaces it; a calendar edit or deletion counts too.
  const daysOf = async id => (await api('/api/bootstrap', { headers: session }))
    .resources.dailyRoutines.find(entry => entry.id === id).shiftDays;
  const replaced = (await plan([{ date: day(2), type: early.id }])).shifts;
  assert.equal(replaced.length, 4);
  assert.deepEqual(Object.keys(await daysOf(forEarly.id)), [today, day(2)]);
  await api(`/api/resources/events/${planned[3].id}`, { method: 'PATCH', headers: session, body: { time: '09:00' } });
  await waitFor(async () => Object.keys(await daysOf(forLate.id)).length === 1, { label: 'edited shift' });
  await api(`/api/resources/events/${planned[1].id}`, { method: 'DELETE', headers: session });
  await waitFor(async () => Object.keys(await daysOf(forLate.id)).length === 0, { label: 'deleted shift' });

  // A changed type moves its days, and keeps its id.
  const changed = await saveTypes([{ ...early, start: '05:30' }]);
  assert.equal(changed.types[0].id, early.id);
  assert.deepEqual(await daysOf(forEarly.id), { [today]: '05:30', [day(2)]: '05:30' });

  // Claude enters a schedule; children cannot.
  const token = async memberId => (await api('/api/fork/tokens', {
    method: 'POST', headers: session, body: { name: 'Shifts', scope: 'write', memberId }, expect: 201
  })).secret;
  const tool = async (secret, name, args) => (await api('/api/fork/mcp', {
    method: 'POST', headers: { authorization: `Bearer ${secret}` },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
  })).result;
  const entered = await tool(await token(parent.id), 'plan_shifts', {
    person: 'Alex', days: [{ date: day(5), shift: 'frueh' }, { date: day(6), off: true }]
  });
  assert.deepEqual(JSON.parse(entered.content[0].text).planned, [
    { date: day(5), title: 'Frueh', start: '05:30', end: '14:00' }, { date: day(6), off: true }
  ]);
  assert.ok((await tool(await token(child.id), 'list_shifts', { person: 'Alex' })).isError);

  const left = await plan([0, 2, 3, 5, 6].map(offset => ({ date: day(offset), clear: true })));
  assert.deepEqual(left.shifts, []);
  assert.deepEqual(await daysOf(forEarly.id), {});
});
