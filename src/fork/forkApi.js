// Fork: small helpers shared by the fork's settings panels.
import { getStoredServerUrl, plannerApiRequest } from '../utils/apiConfig';

export function forkRequest(path, { method = 'GET', body } = {}) {
  return plannerApiRequest(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

/** The address other programs (Home Assistant, n8n, curl) use for this server. */
export function serverOrigin() {
  const stored = getStoredServerUrl();
  if (stored) return stored.replace(/\/+$/, '');
  return typeof window === 'undefined' ? '' : window.location.origin;
}

export function formatDateTime(value, language) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(language || undefined, {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// Entity groups for webhook and Home Assistant event filters. Each group
// maps to a server-side pattern such as "task.*".
export const EVENT_GROUPS = [
  'event',
  'task',
  'shopping_item',
  'note',
  'meal',
  'waste_pickup',
  'school_item',
  'poll',
  'routine',
  'notification'
];

export function groupPattern(group) {
  return group === 'notification' ? 'notification.created' : `${group}.*`;
}

/** Members a token or sync can act for: no pets, no managed profiles. */
export function actingMembers(members) {
  return (members || []).filter(member => member.role !== 'pet' && !member.isManaged);
}
