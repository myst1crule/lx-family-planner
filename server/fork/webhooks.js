// Outgoing webhooks: every family change of interest is POSTed as signed JSON
// to the endpoints a family's adults configured.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  deleteIntegration,
  getFamily,
  getIntegration,
  getMembers,
  saveIntegration
} from '../database.js';
import {
  AUTOMATION_EVENT_TYPES,
  automationEventFromNotification,
  automationEventFromRecordChange,
  eventTypeMatches,
  normalizeEventPatterns
} from './automationEvents.js';
import { forkMessage } from './messages.js';
import { normalizeHttpUrl, postToUserTarget, webhookAddressBlocked } from './net.js';
import { listWebhookDeliveries, recordWebhookDelivery } from './store.js';

export const WEBHOOK_PROVIDER = 'fork-webhooks';
const MAX_ENDPOINTS = 10;
const RETRY_DELAYS_MS = [0, 10_000, 60_000, 5 * 60_000];
const FAMILY_EVENTS_PER_MINUTE = 120;

export function signWebhookBody(secret, timestamp, body) {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function createWebhookService({ encryptJson, decryptJson, appVersion = '1' }) {
  const rateWindows = new Map();
  const timers = new Set();
  let stopped = false;

  function readState(familyId) {
    const integration = getIntegration(familyId, WEBHOOK_PROVIDER);
    if (!integration) return { endpoints: [], secrets: {} };
    let secrets = {};
    try {
      secrets = decryptJson(integration.secretEncrypted)?.endpoints || {};
    } catch {
      secrets = {};
    }
    return {
      endpoints: Array.isArray(integration.config?.endpoints) ? integration.config.endpoints : [],
      secrets
    };
  }

  function writeState(familyId, endpoints, secrets) {
    if (!endpoints.length) {
      deleteIntegration(familyId, WEBHOOK_PROVIDER);
      return;
    }
    saveIntegration(
      familyId,
      WEBHOOK_PROVIDER,
      { endpoints },
      encryptJson({ endpoints: secrets })
    );
  }

  function publicEndpoint(endpoint, secrets) {
    return {
      ...endpoint,
      url: secrets[endpoint.id]?.url || '',
      secretHint: secrets[endpoint.id]?.secret
        ? `${secrets[endpoint.id].secret.slice(0, 6)}…`
        : ''
    };
  }

  function status(familyId) {
    const { endpoints, secrets } = readState(familyId);
    const deliveries = listWebhookDeliveries(familyId);
    return {
      endpoints: endpoints.map(endpoint => {
        // The delivery log, not the settings record, holds the last result,
        // so a delivery never bumps the family version (which reloads clients).
        const last = deliveries.find(delivery => delivery.endpointId === endpoint.id);
        return {
          ...publicEndpoint(endpoint, secrets),
          lastDeliveryAt: last?.updatedAt || 0,
          lastStatus: last
            ? last.status === 'delivered' ? `ok ${last.httpStatus}` : last.error || last.status
            : ''
        };
      }),
      deliveries,
      eventTypes: AUTOMATION_EVENT_TYPES
    };
  }

  async function validateUrl(rawUrl) {
    const url = normalizeHttpUrl(rawUrl);
    if (!url) {
      const error = new Error(forkMessage('webhookUrlInvalid'));
      error.statusCode = 400;
      throw error;
    }
    const { isIP } = await import('node:net');
    const literal = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(literal) && webhookAddressBlocked(literal)) {
      const error = new Error(forkMessage('webhookTargetBlocked'));
      error.statusCode = 400;
      throw error;
    }
    return url;
  }

  async function createEndpoint(familyId, { name, url, events }) {
    const { endpoints, secrets } = readState(familyId);
    if (endpoints.length >= MAX_ENDPOINTS) {
      const error = new Error(forkMessage('webhookLimit'));
      error.statusCode = 400;
      throw error;
    }
    const target = await validateUrl(url);
    const id = `webhook-${randomUUID()}`;
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    const endpoint = {
      id,
      name: String(name || target.host).slice(0, 80),
      host: target.host,
      events: normalizeEventPatterns(events),
      enabled: true,
      createdAt: Date.now()
    };
    writeState(familyId, [...endpoints, endpoint], {
      ...secrets,
      [id]: { url: target.toString(), secret }
    });
    return { endpoint: publicEndpoint(endpoint, { [id]: { url: target.toString(), secret } }), secret };
  }

  async function updateEndpoint(familyId, id, changes) {
    const { endpoints, secrets } = readState(familyId);
    const index = endpoints.findIndex(endpoint => endpoint.id === id);
    if (index < 0) {
      const error = new Error(forkMessage('webhookNotFound'));
      error.statusCode = 404;
      throw error;
    }
    const next = { ...endpoints[index] };
    const nextSecrets = { ...secrets, [id]: { ...secrets[id] } };
    if (changes.name !== undefined) next.name = String(changes.name || next.host).slice(0, 80);
    if (changes.events !== undefined) next.events = normalizeEventPatterns(changes.events);
    if (changes.enabled !== undefined) next.enabled = Boolean(changes.enabled);
    if (changes.url !== undefined) {
      const target = await validateUrl(changes.url);
      next.host = target.host;
      nextSecrets[id].url = target.toString();
    }
    let secret;
    if (changes.rotateSecret) {
      secret = `whsec_${randomBytes(24).toString('base64url')}`;
      nextSecrets[id].secret = secret;
    }
    const nextEndpoints = endpoints.map(endpoint => (endpoint.id === id ? next : endpoint));
    writeState(familyId, nextEndpoints, nextSecrets);
    return { endpoint: publicEndpoint(next, nextSecrets), secret };
  }

  function deleteEndpoint(familyId, id) {
    const { endpoints, secrets } = readState(familyId);
    if (!endpoints.some(endpoint => endpoint.id === id)) return false;
    const { [id]: _removed, ...rest } = secrets;
    writeState(familyId, endpoints.filter(endpoint => endpoint.id !== id), rest);
    return true;
  }

  async function deliverOnce(familyId, endpoint, target, event) {
    const body = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000);
    const result = await postToUserTarget(target.url, {
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `LX-Family-Fork-Webhooks/${appVersion}`,
        'X-LX-Event': event.type,
        'X-LX-Delivery': event.id,
        'X-LX-Signature': `t=${timestamp},v1=${signWebhookBody(target.secret, timestamp, body)}`
      },
      body
    });
    return result.status;
  }

  function schedule(fn, delay) {
    if (stopped) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, delay);
    timer.unref?.();
    timers.add(timer);
  }

  function queueDelivery(familyId, endpoint, event, attempt = 0) {
    schedule(async () => {
      const { secrets } = readState(familyId);
      const target = secrets[endpoint.id];
      if (!target?.url) return;
      const deliveryId = `${event.id}:${endpoint.id}`;
      let httpStatus = null;
      let error = '';
      try {
        httpStatus = await deliverOnce(familyId, endpoint, target, event);
      } catch (caught) {
        error = caught?.code === 'PINNED_TARGET_BLOCKED'
          ? forkMessage('webhookTargetBlocked')
          : String(caught?.message || caught);
      }
      const ok = httpStatus !== null && httpStatus >= 200 && httpStatus < 300;
      const finalAttempt = attempt + 1 >= RETRY_DELAYS_MS.length || httpStatus === 410;
      const state = ok ? 'delivered' : finalAttempt ? 'failed' : 'retrying';
      try {
        recordWebhookDelivery({
          id: deliveryId,
          familyId,
          endpointId: endpoint.id,
          eventType: event.type,
          status: state,
          httpStatus,
          attempts: attempt + 1,
          error: error || (ok ? '' : `HTTP ${httpStatus}`)
        });
      } catch (caught) {
        if (!/database is not open/i.test(String(caught?.message))) throw caught;
        return;
      }
      if (!ok && !finalAttempt) {
        queueDelivery(familyId, endpoint, event, attempt + 1);
      }
    }, RETRY_DELAYS_MS[attempt] || 0);
  }

  function withinRateLimit(familyId) {
    const now = Date.now();
    const window = rateWindows.get(familyId);
    if (!window || now - window.startedAt > 60_000) {
      rateWindows.set(familyId, { startedAt: now, count: 1, dropped: 0 });
      return true;
    }
    window.count += 1;
    if (window.count <= FAMILY_EVENTS_PER_MINUTE) return true;
    window.dropped += 1;
    return false;
  }

  function dispatch(familyId, event) {
    if (!event) return 0;
    const { endpoints } = readState(familyId);
    const targets = endpoints.filter(
      endpoint => endpoint.enabled && eventTypeMatches(endpoint.events, event.type)
    );
    if (!targets.length || !withinRateLimit(familyId)) return 0;
    for (const endpoint of targets) queueDelivery(familyId, endpoint, event);
    return targets.length;
  }

  function context(familyId) {
    return { family: getFamily(familyId), members: getMembers(familyId) };
  }

  function handleRecordChange(change) {
    if (!getIntegration(change.familyId, WEBHOOK_PROVIDER)) return;
    dispatch(change.familyId, automationEventFromRecordChange(change, context(change.familyId)));
  }

  function handleNotification(notification) {
    if (!getIntegration(notification.familyId, WEBHOOK_PROVIDER)) return;
    dispatch(notification.familyId, automationEventFromNotification(notification, context(notification.familyId)));
  }

  async function sendTest(familyId, endpointId) {
    const { endpoints, secrets } = readState(familyId);
    const endpoint = endpoints.find(item => item.id === endpointId);
    if (!endpoint || !secrets[endpointId]) {
      const error = new Error(forkMessage('webhookNotFound'));
      error.statusCode = 404;
      throw error;
    }
    const { family } = context(familyId);
    const event = {
      id: `evt_${randomUUID()}`,
      type: 'webhook.test',
      occurredAt: new Date().toISOString(),
      origin: 'test',
      family: { id: family.id, name: family.name },
      data: { message: 'Test delivery from LX Family' }
    };
    let httpStatus = null;
    let error = '';
    try {
      httpStatus = await deliverOnce(familyId, endpoint, secrets[endpointId], event);
    } catch (caught) {
      error = caught?.code === 'PINNED_TARGET_BLOCKED'
        ? forkMessage('webhookTargetBlocked')
        : String(caught?.message || caught);
    }
    const ok = httpStatus !== null && httpStatus >= 200 && httpStatus < 300;
    recordWebhookDelivery({
      id: `${event.id}:${endpointId}`,
      familyId,
      endpointId,
      eventType: event.type,
      status: ok ? 'delivered' : 'failed',
      httpStatus,
      attempts: 1,
      error: error || (ok ? '' : `HTTP ${httpStatus}`)
    });
    return { ok, httpStatus, error };
  }

  function stop() {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  return {
    status,
    createEndpoint,
    updateEndpoint,
    deleteEndpoint,
    sendTest,
    handleRecordChange,
    handleNotification,
    dispatch,
    stop
  };
}

export function registerWebhookRoutes(app, { requireAuth, requireAdult, webhooks }) {
  const handle = work => async (req, res) => {
    try {
      await work(req, res);
    } catch (error) {
      res.status(error.statusCode || 500).json({
        success: false,
        error: error.statusCode ? error.message : String(error.message || error)
      });
    }
  };

  app.get('/api/fork/webhooks', requireAuth, requireAdult, (req, res) => {
    res.json({ success: true, ...webhooks.status(req.session.familyId) });
  });

  app.post('/api/fork/webhooks', requireAuth, requireAdult, handle(async (req, res) => {
    const result = await webhooks.createEndpoint(req.session.familyId, req.body || {});
    res.status(201).json({ success: true, ...result });
  }));

  app.patch('/api/fork/webhooks/:id', requireAuth, requireAdult, handle(async (req, res) => {
    const result = await webhooks.updateEndpoint(req.session.familyId, req.params.id, req.body || {});
    res.json({ success: true, ...result });
  }));

  app.delete('/api/fork/webhooks/:id', requireAuth, requireAdult, (req, res) => {
    if (!webhooks.deleteEndpoint(req.session.familyId, req.params.id)) {
      return res.status(404).json({ success: false, error: forkMessage('webhookNotFound') });
    }
    res.json({ success: true });
  });

  app.post('/api/fork/webhooks/:id/test', requireAuth, requireAdult, handle(async (req, res) => {
    const result = await webhooks.sendTest(req.session.familyId, req.params.id);
    res.json({ success: true, ...result });
  }));
}
