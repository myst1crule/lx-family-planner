// Turns low-level record changes into stable, documented automation events
// for webhooks and Home Assistant events.
import { randomUUID } from 'node:crypto';
import { routineProgress } from '../../shared/routineSchedule.js';

export const ENTITY_NAMES = Object.freeze({
  events: 'event',
  tasks: 'task',
  shoppingItems: 'shopping_item',
  notes: 'note',
  meals: 'meal',
  trashEvents: 'waste_pickup',
  schoolItems: 'school_item',
  familyPolls: 'poll',
  dailyRoutines: 'routine'
});

export const AUTOMATION_EVENT_TYPES = Object.freeze([
  'event.created',
  'event.updated',
  'event.deleted',
  'task.created',
  'task.updated',
  'task.deleted',
  'task.completed',
  'task.reopened',
  'task.approval_requested',
  'shopping_item.created',
  'shopping_item.updated',
  'shopping_item.deleted',
  'shopping_item.checked',
  'shopping_item.unchecked',
  'note.created',
  'note.updated',
  'note.deleted',
  'meal.created',
  'meal.updated',
  'meal.deleted',
  'waste_pickup.created',
  'waste_pickup.updated',
  'waste_pickup.deleted',
  'school_item.created',
  'school_item.updated',
  'school_item.deleted',
  'poll.created',
  'poll.updated',
  'poll.deleted',
  'routine.created',
  'routine.updated',
  'routine.deleted',
  'routine.completed',
  'notification.created'
]);

// Message text of private chats never leaves LX through automations.
const PRIVATE_NOTIFICATION_KEYS = new Set(['directMessages', 'groupChat', 'moodUpdates', 'moodHelp']);
const BLOCKED_FIELD = /photo|image|avatar|attachment|icssource|secret|password|token|pin(hash)?$|cover/i;

function sanitizeValue(value) {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    if (value.startsWith('data:')) return undefined;
    return value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
  }
  if (Array.isArray(value)) {
    const items = value
      .filter(item => item === null || ['string', 'number', 'boolean'].includes(typeof item))
      .map(sanitizeValue)
      .filter(item => item !== undefined);
    return items.slice(0, 100);
  }
  return undefined;
}

export function sanitizeRecordForAutomation(record, membersById = new Map()) {
  if (!record || typeof record !== 'object') return null;
  const result = {};
  for (const [key, value] of Object.entries(record)) {
    if (BLOCKED_FIELD.test(key) || key === 'familyId') continue;
    const clean = sanitizeValue(value);
    if (clean !== undefined) result[key] = clean;
  }
  if (record.memberId && membersById.has(record.memberId)) {
    result.memberName = membersById.get(record.memberId).name;
  }
  if (Array.isArray(record.memberIds)) {
    result.memberNames = record.memberIds
      .map(id => membersById.get(id)?.name)
      .filter(Boolean);
  }
  return result;
}

function isSubscriptionImport(change) {
  const record = change.record || change.previous || {};
  return Boolean(
    (change.type === 'events' || change.type === 'trashEvents') &&
      record.readOnly &&
      (record.sourceId || String(record.source || '').startsWith('calendar-subscription:'))
  );
}

function semanticAction(change) {
  const { type, action, record, previous } = change;
  if (action !== 'updated' || !record || !previous) return action;
  if (type === 'tasks') {
    if (!previous.completed && record.completed) return 'completed';
    if (previous.completed && !record.completed) return 'reopened';
    if (
      previous.completionStatus !== 'pending_approval' &&
      record.completionStatus === 'pending_approval'
    ) {
      return 'approval_requested';
    }
  }
  if (type === 'shoppingItems') {
    if (!previous.inCart && record.inCart) return 'checked';
    if (previous.inCart && !record.inCart) return 'unchecked';
  }
  if (type === 'dailyRoutines') {
    const completedNow = Object.keys(record.completions || {}).some(date =>
      routineProgress(record, date).complete && !routineProgress(previous, date).complete
    );
    if (completedNow) return 'completed';
  }
  return action;
}

export function automationEventFromRecordChange(change, { family, members = [] } = {}) {
  const entity = ENTITY_NAMES[change.type];
  if (!entity || isSubscriptionImport(change)) return null;
  const record = change.record || change.previous;
  if (change.type === 'notes' && record?.visibility === 'private') return null;
  const membersById = new Map(members.map(member => [member.id, member]));
  const action = semanticAction(change);
  return {
    id: `evt_${randomUUID()}`,
    type: `${entity}.${action}`,
    occurredAt: new Date(change.at || Date.now()).toISOString(),
    origin: change.origin || 'app',
    family: family ? { id: family.id, name: family.name } : { id: change.familyId },
    data: sanitizeRecordForAutomation(change.record || change.previous, membersById),
    previous: change.action === 'updated'
      ? sanitizeRecordForAutomation(change.previous, membersById)
      : undefined
  };
}

export function automationEventFromNotification(notification, { family, members = [] } = {}) {
  const membersById = new Map(members.map(member => [member.id, member]));
  const privateText = PRIVATE_NOTIFICATION_KEYS.has(notification.eventKey);
  return {
    id: `evt_${randomUUID()}`,
    type: 'notification.created',
    occurredAt: new Date(notification.at || Date.now()).toISOString(),
    origin: notification.origin || 'app',
    family: family ? { id: family.id, name: family.name } : { id: notification.familyId },
    data: {
      category: notification.eventKey,
      title: notification.title,
      body: privateText ? '' : notification.body,
      url: notification.url,
      priority: notification.priority,
      recipients: notification.memberIds
        .map(id => membersById.get(id)?.name)
        .filter(Boolean)
    }
  };
}

// Patterns: "*", "task.*", "task.completed".
export function eventTypeMatches(patterns, type) {
  const list = Array.isArray(patterns) && patterns.length ? patterns : ['*'];
  return list.some(pattern => {
    const value = String(pattern || '').trim();
    if (!value) return false;
    if (value === '*') return true;
    if (value.endsWith('.*')) return type.startsWith(value.slice(0, -1));
    return value === type;
  });
}

export function normalizeEventPatterns(value) {
  const list = Array.isArray(value) ? value : String(value || '*').split(',');
  const allowed = new Set([
    '*',
    ...AUTOMATION_EVENT_TYPES,
    ...new Set(AUTOMATION_EVENT_TYPES.map(type => `${type.split('.')[0]}.*`))
  ]);
  const clean = [...new Set(list.map(item => String(item || '').trim()).filter(item => allowed.has(item)))];
  return clean.length ? clean.slice(0, 40) : ['*'];
}
