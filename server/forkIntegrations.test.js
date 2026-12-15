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
const homeAssistant = await listen(({ req, url, body, send }) => {
  if (req.headers.authorization !== 'Bearer ha-test-token') return send(401, { message: 'unauthorized' });
  if (req.method === 'GET' && url.pathname === '/api/') return send(200, { message: 'API running.' });
  if (req.method === 'GET' && url.pathname === '/api/states') return send(200, []);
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
    [server, webhookReceiver.server, homeAssistant.server, todoistMock.server, googleMock.server]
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
  assert.deepEqual(before.wall, { checkTasks: true, checkShopping: true, addShopping: false });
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
  assert.deepEqual(allowed.wall, { checkTasks: true, checkShopping: true, addShopping: true });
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
