// Entry point for this fork's integrations. upstream's server/app.js only
// calls createForkIntegrations(), adds one middleware, registers the routes
// and starts the background jobs, so upstream updates merge cleanly.
import { getBootstrap, getFamily, getMember, getMembers } from '../database.js';
import { createApiTokenMiddleware, registerApiTokenRoutes } from './apiTokens.js';
import { onNotificationCreated, onRecordChange } from './changeHub.js';
import { buildFamilySummary } from './familySummary.js';
import { createGoogleCalendarSync, registerGoogleCalendarRoutes } from './googleCalendar.js';
import {
  HA_PERIODIC_PUSH_MS,
  createHomeAssistantBridge,
  registerHomeAssistantBridgeRoutes
} from './homeAssistantBridge.js';
import { registerMcpRoutes } from './mcp.js';
import { forkMessage } from './messages.js';
import { createShiftService } from './shifts.js';
import { createTabletService } from './tablet.js';
import { createGrocySync, registerGrocyRoutes } from './grocy.js';
import { createHomeAssistantTodoSync, registerHomeAssistantTodoRoutes } from './haTodo.js';
import { createTodoistSync, registerTodoistRoutes } from './todoist.js';
import { createWebhookService, registerWebhookRoutes } from './webhooks.js';

const NOTIFY_CATEGORIES = new Set([
  'events',
  'taskAssigned',
  'taskApproval',
  'taskCompleted',
  'familyPolls',
  'familyMissions',
  'schoolItems',
  'encouragements'
]);

function intervalFromEnv(name, fallbackMinutes, minimumMinutes = 1) {
  const value = Number(process.env[name]);
  const minutes = Number.isFinite(value) && value > 0 ? value : fallbackMinutes;
  return Math.max(minimumMinutes, minutes) * 60_000;
}

function secondsFromEnv(name, fallbackSeconds, minimumSeconds = 10) {
  const value = Number(process.env[name]);
  const seconds = Number.isFinite(value) && value > 0 ? value : fallbackSeconds;
  return Math.max(minimumSeconds, seconds) * 1000;
}

export function createForkIntegrations({
  requireAuth,
  requireAdult,
  cleanText,
  encryptJson,
  decryptJson,
  publishFamilyChange = () => {},
  queueNotificationChannels,
  appVersion = '1',
  publicAppUrl = '',
  queueCalendarSync = () => {},
  fetchImpl
}) {
  const webhooks = createWebhookService({ encryptJson, decryptJson, appVersion });
  const homeAssistant = createHomeAssistantBridge({ decryptJson, fetchImpl });
  const todoist = createTodoistSync({ encryptJson, decryptJson, publishFamilyChange, fetchImpl });
  const google = createGoogleCalendarSync({
    encryptJson,
    decryptJson,
    publishFamilyChange,
    publicAppUrl,
    fetchImpl
  });
  const haTodo = createHomeAssistantTodoSync({ decryptJson, publishFamilyChange, fetchImpl });
  const grocy = createGrocySync({ encryptJson, decryptJson, publishFamilyChange, fetchImpl });
  const apiTokenMiddleware = createApiTokenMiddleware();
  const tablet = createTabletService();
  const shifts = createShiftService({ publishFamilyChange, queueCalendarSync });
  const unsubscribers = [];
  const timers = [];

  function startListeners() {
    if (unsubscribers.length) return;
    unsubscribers.push(
      onRecordChange(change => {
        shifts.handleRecordChange(change);
        webhooks.handleRecordChange(change);
        homeAssistant.handleRecordChange(change);
        todoist.handleRecordChange(change);
        google.handleRecordChange(change);
        haTodo.handleRecordChange(change);
        grocy.handleRecordChange(change);
      }),
      onNotificationCreated(notification => {
        webhooks.handleNotification(notification);
        homeAssistant.handleNotification(notification);
      })
    );
  }

  function registerRoutes(app) {
    const deps = { requireAuth, requireAdult, cleanText };
    registerApiTokenRoutes(app, deps);
    registerWebhookRoutes(app, { ...deps, webhooks });
    registerHomeAssistantBridgeRoutes(app, { ...deps, bridge: homeAssistant });
    registerTodoistRoutes(app, { ...deps, todoist });
    registerGoogleCalendarRoutes(app, { ...deps, google });
    tablet.registerRoutes(app, deps);
    registerHomeAssistantTodoRoutes(app, { ...deps, haTodo });
    registerGrocyRoutes(app, { ...deps, grocy });
    shifts.registerRoutes(app, deps);
    registerMcpRoutes(app, { appVersion });

    app.get('/api/fork/v1/summary', requireAuth, (req, res) => {
      const { resources } = getBootstrap(req.session.familyId);
      // Like everywhere in LX: only adults see other people's routines.
      const member = getMember(req.session.familyId, req.session.memberId);
      const adult = ['adult', 'senior'].includes(member?.role) && !member.isManaged;
      const wall = member?.role === 'wall' && tablet.wallPermissions(req.session.familyId).showRoutines;
      if (!adult && !wall) {
        resources.dailyRoutines = (resources.dailyRoutines || []).filter(
          routine => routine.memberId === member?.id
        );
      }
      res.json({
        success: true,
        summary: buildFamilySummary({
          family: getFamily(req.session.familyId),
          members: getMembers(req.session.familyId),
          resources
        })
      });
    });

    // Lets an automation (Home Assistant, n8n, ...) notify the family through
    // LX's own channels: inbox, browser/Android push, Gotify and ntfy.
    app.post('/api/fork/v1/notify', requireAuth, requireAdult, (req, res) => {
      const title = cleanText(req.body?.title, '', 120);
      if (!title) {
        return res.status(400).json({ success: false, error: forkMessage('notifyTitleRequired') });
      }
      const message = cleanText(req.body?.message, '', 1000);
      const category = NOTIFY_CATEGORIES.has(req.body?.category) ? req.body.category : 'events';
      const priority = ['low', 'normal', 'high'].includes(req.body?.priority) ? req.body.priority : 'normal';
      const recipientMemberIds = Array.isArray(req.body?.memberIds)
        ? req.body.memberIds
            .map(id => cleanText(id, '', 100))
            .filter(id => getMember(req.session.familyId, id))
        : null;
      const notifications = queueNotificationChannels(
        req.session.familyId,
        category,
        {
          title,
          body: message,
          url: cleanText(req.body?.url, '/', 300).startsWith('/') ? cleanText(req.body?.url, '/', 300) : '/',
          priority,
          tag: `fork-notify-${Date.now()}`,
          ...(recipientMemberIds?.length ? { recipientMemberIds } : {})
        },
        { title, message, privateMessage: message, priority: priority === 'high' ? 8 : 5 }
      );
      publishFamilyChange(req.session.familyId, 'notifications');
      res.status(201).json({ success: true, delivered: notifications.length });
    });

    app.get('/api/fork/status', requireAuth, requireAdult, (req, res) => {
      const familyId = req.session.familyId;
      res.json({
        success: true,
        webhooks: webhooks.status(familyId),
        homeAssistant: homeAssistant.status(familyId),
        todoist: todoist.status(familyId),
        google: google.status(familyId),
        haTodo: haTodo.status(familyId),
        grocy: grocy.status(familyId)
      });
    });
  }

  function startBackgroundJobs() {
    startListeners();
    const every = (ms, fn, initialDelay) => {
      const timer = setInterval(() => void fn().catch(() => {}), ms);
      timer.unref?.();
      timers.push(timer);
      const first = setTimeout(() => void fn().catch(() => {}), initialDelay);
      first.unref?.();
      timers.push(first);
    };
    every(HA_PERIODIC_PUSH_MS, () => homeAssistant.sweep(), 25_000);
    every(intervalFromEnv('TODOIST_SYNC_INTERVAL_MINUTES', 5), () => todoist.sweep(), 45_000);
    every(intervalFromEnv('GOOGLE_CALENDAR_SYNC_INTERVAL_MINUTES', 10), () => google.sweep(), 50_000);
    every(secondsFromEnv('HA_TODO_SYNC_INTERVAL_SECONDS', 30), () => haTodo.sweep(), 30_000);
    every(secondsFromEnv('GROCY_SYNC_INTERVAL_SECONDS', 60), () => grocy.sweep(), 35_000);
  }

  function stop() {
    unsubscribers.splice(0).forEach(unsubscribe => unsubscribe());
    timers.splice(0).forEach(timer => clearTimeout(timer));
    webhooks.stop();
    homeAssistant.stop();
    todoist.stop();
    google.stop();
    haTodo.stop();
    grocy.stop();
  }

  return {
    apiTokenMiddleware,
    registerRoutes,
    startListeners,
    startBackgroundJobs,
    stop,
    webhooks,
    homeAssistant,
    todoist,
    google,
    tablet,
    haTodo,
    grocy
  };
}
