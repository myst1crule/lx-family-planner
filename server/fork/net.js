// Outbound HTTP helpers for the fork's integrations.
import { isIP } from 'node:net';
import {
  closePinnedResponse,
  fetchPinnedTarget,
  resolvePinnedTarget
} from '../pinnedFetch.js';

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

function envFlag(name, fallback) {
  const value = String(process.env[name] ?? '').trim().toLowerCase();
  if (!value) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value);
}

// Webhook targets are chosen by a family's adults. LAN targets such as n8n,
// Node-RED or Home Assistant are the normal case, so private ranges are
// allowed unless WEBHOOK_ALLOW_PRIVATE_HOSTS=false. Loopback, link-local
// (including cloud metadata at 169.254.169.254), multicast and unspecified
// addresses are always blocked, except loopback when FORK_ALLOW_LOOPBACK_TARGETS=true.
export function webhookAddressBlocked(address) {
  const allowPrivate = envFlag('WEBHOOK_ALLOW_PRIVATE_HOSTS', true);
  const allowLoopback = envFlag('FORK_ALLOW_LOOPBACK_TARGETS', false);
  const normalized = String(address || '').toLowerCase();
  const mapped = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized;
  if (isIP(mapped) === 4) {
    const [first, second] = mapped.split('.').map(Number);
    if (first === 127) return !allowLoopback;
    if (first === 0 || first >= 224 || (first === 169 && second === 254)) return true;
    const isPrivate =
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 100 && second >= 64 && second <= 127);
    return isPrivate && !allowPrivate;
  }
  if (isIP(normalized) === 6) {
    if (normalized === '::1') return !allowLoopback;
    if (
      normalized === '::' ||
      /^fe[89ab]/.test(normalized) ||
      normalized.startsWith('ff')
    ) {
      return true;
    }
    if (/^f[cd]/.test(normalized)) return !allowPrivate;
  }
  return false;
}

export function normalizeHttpUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (url.username || url.password) return null;
  url.hash = '';
  return url;
}

export async function assertWebhookTarget(url) {
  return resolvePinnedTarget(url, { isBlocked: webhookAddressBlocked });
}

async function readLimitedText(response) {
  const reader = response.body?.getReader?.();
  if (!reader) return '';
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error('Response too large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

// POSTs to a user-chosen address, pinned to the resolved IP so a DNS change
// between the check and the connection cannot redirect the request.
export async function postToUserTarget(url, { headers = {}, body, timeoutMs = 10_000 }) {
  const target = await assertWebhookTarget(url);
  let request;
  try {
    request = await fetchPinnedTarget(target, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers,
      body
    });
    const text = await readLimitedText(request.response).catch(() => '');
    return { status: request.response.status, text };
  } finally {
    await closePinnedResponse(request);
  }
}

export class RemoteApiError extends Error {
  constructor(message, { status = 0, body = '' } = {}) {
    super(message);
    this.remoteStatus = status;
    this.responseText = String(body || '').slice(0, 1000);
  }
}

// JSON requests to fixed, well-known service hosts (Todoist, Google).
export async function jsonRequest(url, {
  method = 'GET',
  headers = {},
  body,
  form,
  timeoutMs = 20_000,
  fetchImpl = globalThis.fetch
} = {}) {
  const requestHeaders = { Accept: 'application/json', ...headers };
  let requestBody;
  if (form) {
    requestHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
    requestBody = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    requestHeaders['Content-Type'] = 'application/json';
    requestBody = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: requestHeaders,
      body: requestBody,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    throw new RemoteApiError(`Network error: ${error.message}`, { status: 0 });
  }
  const text = response.status === 204 ? '' : await readLimitedText(response);
  if (!response.ok) {
    throw new RemoteApiError(`HTTP ${response.status}`, {
      status: response.status,
      body: text
    });
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new RemoteApiError('Invalid JSON response', { status: response.status, body: text });
  }
}
