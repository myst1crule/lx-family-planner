// Fork-only change hub.
//
// Upstream LX writes family data through a handful of functions in
// server/database.js. Those functions call into this hub so the fork's
// integrations (webhooks, Home Assistant sensors, Todoist, Google Calendar)
// learn about every change without touching the many route handlers.
//
// Design rules:
// - The hub never imports the database, so database.js can import it freely.
// - Changes made inside a transaction are buffered and only delivered after
//   COMMIT; a ROLLBACK discards them.
// - Listeners always run asynchronously and can never break a write.
// - Sync engines tag their own writes with an origin so they can ignore their
//   own echoes (runWithChangeOrigin('todoist', () => ...)).
import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';

const emitter = new EventEmitter();
emitter.setMaxListeners(50);
const originStorage = new AsyncLocalStorage();
let transactionBuffer = null;
let suppressDepth = 0;

export function changeListenersActive() {
  return (
    emitter.listenerCount('record') > 0 ||
    emitter.listenerCount('notification') > 0
  );
}

export function currentChangeOrigin() {
  return originStorage.getStore()?.origin || 'app';
}

export function runWithChangeOrigin(origin, work) {
  return originStorage.run({ origin: String(origin || 'app') }, work);
}

// Lets a database function do its own diffing (for example a bulk replace)
// without the lower-level writes emitting duplicate changes.
export function withoutChangeEvents(work) {
  suppressDepth += 1;
  try {
    return work();
  } finally {
    suppressDepth -= 1;
  }
}

function deliver(kind, payload) {
  setImmediate(() => {
    for (const listener of emitter.listeners(kind)) {
      try {
        const result = listener(payload);
        if (result && typeof result.catch === 'function') {
          result.catch(error => reportListenerError(kind, error));
        }
      } catch (error) {
        reportListenerError(kind, error);
      }
    }
  });
}

function reportListenerError(kind, error) {
  // A closed database during shutdown or at the end of a test is expected.
  if (/database is not open/i.test(String(error?.message || ''))) return;
  console.warn(`[fork] ${kind} listener failed:`, error?.message || error);
}

function queue(kind, payload) {
  if (transactionBuffer) {
    transactionBuffer.push([kind, payload]);
    return;
  }
  deliver(kind, payload);
}

export function beginChangeTransaction() {
  transactionBuffer = [];
}

export function commitChangeTransaction() {
  const pending = transactionBuffer || [];
  transactionBuffer = null;
  for (const [kind, payload] of pending) deliver(kind, payload);
}

export function rollbackChangeTransaction() {
  transactionBuffer = null;
}

export function emitRecordChange({
  familyId,
  type,
  id,
  action,
  record = null,
  previous = null
}) {
  if (suppressDepth > 0 || !emitter.listenerCount('record')) return;
  if (!familyId || !type || !id || !action) return;
  queue('record', {
    familyId,
    type,
    id,
    action,
    record,
    previous,
    origin: currentChangeOrigin(),
    at: Date.now()
  });
}

export function emitNotificationCreated({
  familyId,
  eventKey,
  title,
  body,
  url,
  priority,
  memberIds
}) {
  if (!emitter.listenerCount('notification')) return;
  queue('notification', {
    familyId,
    eventKey: String(eventKey || 'update'),
    title: String(title || ''),
    body: String(body || ''),
    url: String(url || '/'),
    priority: String(priority || 'normal'),
    memberIds: [...new Set(memberIds || [])],
    origin: currentChangeOrigin(),
    at: Date.now()
  });
}

export function onRecordChange(listener) {
  emitter.on('record', listener);
  return () => emitter.off('record', listener);
}

export function onNotificationCreated(listener) {
  emitter.on('notification', listener);
  return () => emitter.off('notification', listener);
}
