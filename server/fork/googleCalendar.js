// Google Calendar for LX Family (Google Calendar REST API v3).
//
// 1. Read calendars: any number of Google calendars are imported read-only,
//    expanded by Google itself (recurring series, exceptions, time zones).
//    They behave like upstream's calendar subscriptions.
// 2. Write calendar: LX's own events are written to one Google calendar and
//    kept in sync both ways. A change in LX updates Google; an edit made in
//    Google to such an event updates LX; deleting it in Google moves the LX
//    event to the recycle bin. When both sides changed, LX wins.
//    Events written by LX carry private extended properties (lxFamilyId,
//    lxEventId), so they are never imported twice.
//
// Authentication: OAuth (the family's own Google Cloud OAuth client and a
// refresh token) or a service account the calendars are shared with.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { JWT } from 'google-auth-library';
import {
  archiveRecord,
  deleteIntegration,
  deleteIntegrationSyncItem,
  getIntegration,
  getMembers,
  listIntegrationSyncItems,
  listIntegrationsByProvider,
  listRecords,
  replaceRecordsBySource,
  saveIntegration,
  saveIntegrationSyncItem,
  upsertRecord
} from '../database.js';
import { eventAudienceIds } from '../../shared/calendarAudience.js';
import { calendarRecurrenceRRule } from '../../shared/calendarRecurrence.js';
import { runWithChangeOrigin } from './changeHub.js';
import { familyTimeZone } from './familySummary.js';
import { forkMessage } from './messages.js';
import { RemoteApiError, jsonRequest } from './net.js';

export const GOOGLE_PROVIDER = 'fork-google-calendar';
export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar';
const ORIGIN = 'google';
const DEBOUNCE_MS = 5_000;
const OAUTH_STATE_TTL_MS = 20 * 60_000;
const IMPORT_SOURCE_PREFIX = 'calendar-subscription:google-';

const urls = () => ({
  api: String(process.env.FORK_GOOGLE_API_BASE || 'https://www.googleapis.com/calendar/v3').replace(/\/+$/, ''),
  token: process.env.FORK_GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
  auth: process.env.FORK_GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
  revoke: process.env.FORK_GOOGLE_REVOKE_URL || 'https://oauth2.googleapis.com/revoke'
});

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function googleImportSource(calendarId) {
  return `${IMPORT_SOURCE_PREFIX}${createHash('sha256').update(calendarId).digest('hex').slice(0, 16)}`;
}

function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function addMinutesWallClock(dateKey, time, minutes) {
  const value = new Date(`${dateKey}T${time}:00Z`);
  value.setUTCMinutes(value.getUTCMinutes() + minutes);
  const iso = value.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

function stripHtml(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

// ---- mapping -----------------------------------------------------------------

function importedRecurrenceLines(icsSource) {
  const text = String(icsSource || '').replace(/\r?\n[ \t]/g, '');
  const master = text.split(/BEGIN:VEVENT/i).slice(1).find(block => !/^RECURRENCE-ID/im.test(block));
  if (!master) return [];
  return master
    .split(/\r?\n/)
    .filter(line => /^(RRULE|EXDATE|RDATE)[;:]/i.test(line))
    .slice(0, 20);
}

export function googleRecurrence(event) {
  if (event.icsSource) return importedRecurrenceLines(event.icsSource);
  const rule = calendarRecurrenceRRule(event);
  if (!rule) return [];
  const allDay = event.allDay || !event.time;
  return [`RRULE:${rule.replace(/UNTIL=(\d{8})T235959/, allDay ? 'UNTIL=$1' : 'UNTIL=$1T235959Z')}`];
}

export function googleEventFromLocal(event, { familyId, timeZone = familyTimeZone() }) {
  const allDay = Boolean(event.allDay || !event.time);
  let start;
  let end;
  if (allDay) {
    start = { date: event.date };
    end = { date: event.endDate && event.endDate > event.date ? event.endDate : addDays(event.date, 1) };
  } else {
    start = { dateTime: `${event.date}T${event.time}:00`, timeZone };
    let endDate = event.endDate || event.date;
    let endTime = event.endTime;
    if (!endTime || (endDate === event.date && endTime <= event.time)) {
      ({ date: endDate, time: endTime } = addMinutesWallClock(event.date, event.time, 60));
    }
    end = { dateTime: `${endDate}T${endTime}:00`, timeZone };
  }
  const body = {
    summary: event.title || '',
    description: event.notes || '',
    location: event.location || '',
    start,
    end,
    extendedProperties: { private: { lxFamilyId: familyId, lxEventId: event.id } }
  };
  const recurrence = googleRecurrence(event);
  if (recurrence.length) body.recurrence = recurrence;
  return body;
}

// Google returns date-times in the time zone requested with ?timeZone=, so the
// wall-clock date and time can be read straight from the string.
export function localFieldsFromGoogle(remote) {
  const startDate = remote.start?.date;
  if (startDate) {
    const endDate = remote.end?.date && remote.end.date > addDays(startDate, 1) ? remote.end.date : '';
    return { date: startDate, time: '', allDay: true, endDate, endTime: '' };
  }
  const start = String(remote.start?.dateTime || '');
  const end = String(remote.end?.dateTime || '');
  const date = start.slice(0, 10);
  const time = start.slice(11, 16);
  const endDateRaw = end.slice(0, 10);
  const endTimeRaw = end.slice(11, 16);
  const endDate = endDateRaw && endDateRaw !== date ? endDateRaw : '';
  const endTime = endTimeRaw && (endDate || endTimeRaw > time) ? endTimeRaw : '';
  return { date, time, allDay: false, endDate, endTime };
}

const localEventHash = event => hash({
  title: event.title || '',
  date: event.date || '',
  time: event.allDay ? '' : event.time || '',
  allDay: Boolean(event.allDay || !event.time),
  endDate: event.endDate || '',
  endTime: event.allDay ? '' : event.endTime || '',
  location: event.location || '',
  notes: event.notes || '',
  recurrence: googleRecurrence(event)
});

const remoteEventHash = remote => hash({
  summary: remote.summary || '',
  description: remote.description || '',
  location: remote.location || '',
  ...localFieldsFromGoogle(remote)
});

function importedEventRecord(calendar, remote) {
  const fields = localFieldsFromGoogle(remote);
  const memberIds = Array.isArray(calendar.memberIds) ? calendar.memberIds : [];
  return {
    id: `gcal-${createHash('sha256').update(`${calendar.id}|${remote.id}`).digest('hex').slice(0, 28)}`,
    externalUid: remote.iCalUID || remote.id,
    externalOccurrence: remote.originalStartTime?.dateTime || remote.originalStartTime?.date || '',
    title: String(remote.summary || '(Google)').slice(0, 300),
    ...fields,
    location: String(remote.location || '').slice(0, 500),
    notes: stripHtml(remote.description).slice(0, 4000),
    category: calendar.name || 'Google',
    memberId: memberIds[0] || 'all',
    memberIds,
    household: 'familie',
    readOnly: true,
    sourceId: googleImportSource(calendar.id).slice('calendar-subscription:'.length),
    sourceName: calendar.name || 'Google',
    sourceColor: calendar.color || '#4285f4'
  };
}

// ---- service -----------------------------------------------------------------

export function createGoogleCalendarSync({
  encryptJson,
  decryptJson,
  publishFamilyChange = () => {},
  publicAppUrl = '',
  fetchImpl,
  serviceAccountTokenProvider
}) {
  const accessTokens = new Map();
  const oauthStates = new Map();
  const running = new Map();
  const pending = new Map();
  const stateKey = createHash('sha256').update(`fork-google-state:${process.env.APP_SECRET || ''}`).digest();
  let stopped = false;

  const integration = familyId => getIntegration(familyId, GOOGLE_PROVIDER);

  function fail(key, statusCode = 400) {
    const error = new Error(forkMessage(key));
    error.statusCode = statusCode;
    return error;
  }

  function wrapRemote(error) {
    if (error instanceof RemoteApiError) {
      const wrapped = fail(
        [400, 401, 403, 404].includes(error.remoteStatus) ? 'googleRejected' : 'googleUnavailable',
        [400, 401, 403, 404].includes(error.remoteStatus) ? 400 : 502
      );
      wrapped.remoteStatus = error.remoteStatus;
      wrapped.detail = error.responseText;
      return wrapped;
    }
    return error;
  }

  async function serviceAccountToken(key) {
    if (serviceAccountTokenProvider) return serviceAccountTokenProvider(key);
    const client = new JWT({ email: key.client_email, key: key.private_key, scopes: [GOOGLE_SCOPE] });
    const credentials = await client.authorize();
    return { accessToken: credentials.access_token, expiresAt: credentials.expiry_date || Date.now() + 3_000_000 };
  }

  async function oauthToken(config, secret) {
    const data = await jsonRequest(urls().token, {
      method: 'POST',
      form: {
        client_id: config.clientId,
        client_secret: secret.clientSecret,
        refresh_token: secret.refreshToken,
        grant_type: 'refresh_token'
      },
      fetchImpl
    });
    return { accessToken: data.access_token, expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000 };
  }

  async function accessToken(familyId, { config, secret } = {}) {
    const cached = accessTokens.get(familyId);
    if (!config && cached && cached.expiresAt - 60_000 > Date.now()) return cached.accessToken;
    const current = config ? { config, secret } : (() => {
      const stored = integration(familyId);
      if (!stored) throw fail('googleNotConnected', 404);
      return { config: stored.config, secret: decryptJson(stored.secretEncrypted) };
    })();
    let token;
    try {
      token = current.config.authMode === 'serviceAccount'
        ? await serviceAccountToken(current.secret.serviceAccount)
        : await oauthToken(current.config, current.secret);
    } catch (error) {
      throw wrapRemote(error);
    }
    if (!config) accessTokens.set(familyId, token);
    return token.accessToken;
  }

  async function api(familyId, path, { method = 'GET', query, body, credentials } = {}) {
    const url = new URL(`${urls().api}${path}`);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    const token = await accessToken(familyId, credentials);
    try {
      return await jsonRequest(url.toString(), {
        method,
        body,
        headers: { Authorization: `Bearer ${token}` },
        fetchImpl
      });
    } catch (error) {
      if (error.remoteStatus === 401) accessTokens.delete(familyId);
      throw wrapRemote(error);
    }
  }

  async function listAll(familyId, path, query, limit = 3000) {
    const items = [];
    let pageToken = '';
    for (let page = 0; page < 30; page += 1) {
      const data = await api(familyId, path, { query: { ...query, pageToken } });
      items.push(...(data?.items || []));
      pageToken = data?.nextPageToken || '';
      if (!pageToken || items.length >= limit) break;
    }
    return items.slice(0, limit);
  }

  // ---- connection ----------------------------------------------------------

  function signState(payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const signature = createHmac('sha256', stateKey).update(body).digest('base64url');
    return `${body}.${signature}`;
  }

  function verifyState(value) {
    const [body, signature] = String(value || '').split('.');
    if (!body || !signature) return null;
    const expected = createHmac('sha256', stateKey).update(body).digest('base64url');
    if (expected !== signature) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      return payload.expiresAt > Date.now() ? payload : null;
    } catch {
      return null;
    }
  }

  function defaultRedirectUri(requestOrigin) {
    const base = publicAppUrl || requestOrigin || '';
    return base ? `${base.replace(/\/+$/, '')}/api/fork/google/oauth/callback` : '';
  }

  function startOAuth(familyId, memberId, { clientId, clientSecret, redirectUri, requestOrigin }) {
    const id = String(clientId || '').trim();
    const secretValue = String(clientSecret || '').trim();
    if (!id || !secretValue) throw fail('googleClientRequired');
    const redirect = String(redirectUri || '').trim() || defaultRedirectUri(requestOrigin);
    const nonce = randomBytes(16).toString('base64url');
    oauthStates.set(nonce, {
      familyId,
      memberId,
      clientId: id,
      clientSecret: secretValue,
      redirectUri: redirect,
      expiresAt: Date.now() + OAUTH_STATE_TTL_MS
    });
    for (const [key, value] of oauthStates) if (value.expiresAt < Date.now()) oauthStates.delete(key);
    const state = signState({ nonce, familyId, expiresAt: Date.now() + OAUTH_STATE_TTL_MS });
    const url = new URL(urls().auth);
    url.search = new URLSearchParams({
      client_id: id,
      redirect_uri: redirect,
      response_type: 'code',
      scope: GOOGLE_SCOPE,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state
    }).toString();
    return { authUrl: url.toString(), redirectUri: redirect };
  }

  async function finishOAuth({ code, state, expectedFamilyId = '' }) {
    const payload = verifyState(state);
    const pendingState = payload && oauthStates.get(payload.nonce);
    if (!payload || !pendingState || pendingState.familyId !== payload.familyId ||
        (expectedFamilyId && expectedFamilyId !== payload.familyId)) {
      throw fail('googleStateInvalid');
    }
    if (!code) throw fail('googleCodeMissing');
    oauthStates.delete(payload.nonce);
    let tokens;
    try {
      tokens = await jsonRequest(urls().token, {
        method: 'POST',
        form: {
          code,
          client_id: pendingState.clientId,
          client_secret: pendingState.clientSecret,
          redirect_uri: pendingState.redirectUri,
          grant_type: 'authorization_code'
        },
        fetchImpl
      });
    } catch (error) {
      throw wrapRemote(error);
    }
    if (!tokens?.refresh_token) throw fail('googleNoRefreshToken');
    const familyId = pendingState.familyId;
    const config = {
      authMode: 'oauth',
      clientId: pendingState.clientId,
      redirectUri: pendingState.redirectUri,
      connectedAt: Date.now(),
      connectedByMemberId: pendingState.memberId,
      readCalendars: [],
      writeCalendarId: '',
      writeCalendarName: '',
      pushMemberIds: []
    };
    const secret = { clientSecret: pendingState.clientSecret, refreshToken: tokens.refresh_token };
    accessTokens.set(familyId, {
      accessToken: tokens.access_token,
      expiresAt: Date.now() + Number(tokens.expires_in || 3600) * 1000
    });
    saveIntegration(familyId, GOOGLE_PROVIDER, config, encryptJson(secret));
    try {
      const primary = await api(familyId, '/users/me/calendarList/primary');
      updateConfig(familyId, { accountEmail: primary?.id || '' });
    } catch {
      // The account email is only informational.
    }
    return { familyId, status: status(familyId) };
  }

  function completeOAuthFromUrl(familyId, pastedUrl) {
    let url;
    try {
      url = new URL(String(pastedUrl || '').trim());
    } catch {
      throw fail('googleCodeMissing');
    }
    return finishOAuth({
      code: url.searchParams.get('code'),
      state: url.searchParams.get('state'),
      expectedFamilyId: familyId
    });
  }

  async function connectServiceAccount(familyId, memberId, rawKey) {
    let key = rawKey;
    try {
      if (typeof rawKey === 'string') key = JSON.parse(rawKey);
    } catch {
      key = null;
    }
    if (!key || key.type !== 'service_account' || !key.client_email || !key.private_key) {
      throw fail('googleServiceAccountInvalid');
    }
    const serviceAccount = {
      type: 'service_account',
      client_email: String(key.client_email),
      private_key: String(key.private_key),
      project_id: String(key.project_id || '')
    };
    const config = {
      authMode: 'serviceAccount',
      accountEmail: serviceAccount.client_email,
      connectedAt: Date.now(),
      connectedByMemberId: memberId,
      readCalendars: [],
      writeCalendarId: '',
      writeCalendarName: '',
      pushMemberIds: []
    };
    const secret = { serviceAccount };
    await accessToken(familyId, { config, secret });
    accessTokens.delete(familyId);
    saveIntegration(familyId, GOOGLE_PROVIDER, config, encryptJson(secret));
    return status(familyId);
  }

  function status(familyId) {
    const current = integration(familyId);
    if (!current) return { connected: false, defaultRedirectUri: defaultRedirectUri('') };
    const config = current.config || {};
    return {
      connected: true,
      authMode: config.authMode,
      accountEmail: config.accountEmail || '',
      redirectUri: config.redirectUri || '',
      readCalendars: config.readCalendars || [],
      writeCalendarId: config.writeCalendarId || '',
      writeCalendarName: config.writeCalendarName || '',
      pushMemberIds: config.pushMemberIds || [],
      lastSyncAt: config.lastSyncAt || 0,
      lastError: config.lastError || '',
      lastStats: config.lastStats || null
    };
  }

  function updateConfig(familyId, changes) {
    const current = integration(familyId);
    if (!current) return;
    saveIntegration(familyId, GOOGLE_PROVIDER, { ...current.config, ...changes }, current.secretEncrypted);
  }

  async function calendars(familyId) {
    const items = await listAll(familyId, '/users/me/calendarList', { minAccessRole: 'reader' }, 250);
    return items.map(item => ({
      id: item.id,
      name: item.summaryOverride || item.summary || item.id,
      color: item.backgroundColor || '',
      accessRole: item.accessRole || '',
      primary: Boolean(item.primary)
    }));
  }

  async function calendarInfo(familyId, calendarId) {
    const data = await api(familyId, `/calendars/${encodeURIComponent(calendarId)}`);
    return { id: data.id || calendarId, name: data.summary || calendarId };
  }

  async function configure(familyId, settings = {}) {
    const current = integration(familyId);
    if (!current) throw fail('googleNotConnected', 404);
    const memberIds = new Set(getMembers(familyId).map(member => member.id));
    const cleanMembers = list => (Array.isArray(list) ? list : []).filter(id => memberIds.has(id)).slice(0, 20);
    const readCalendars = [];
    for (const entry of (Array.isArray(settings.readCalendars) ? settings.readCalendars : []).slice(0, 20)) {
      const id = String(entry?.id || '').trim();
      if (!id || readCalendars.some(calendar => calendar.id === id)) continue;
      const info = await calendarInfo(familyId, id);
      readCalendars.push({
        id,
        name: String(entry.name || info.name).slice(0, 120),
        color: /^#[0-9a-f]{6}$/i.test(entry.color || '') ? entry.color : '',
        memberIds: cleanMembers(entry.memberIds)
      });
    }
    const writeCalendarId = String(settings.writeCalendarId || '').trim();
    let writeCalendarName = '';
    if (writeCalendarId) writeCalendarName = (await calendarInfo(familyId, writeCalendarId)).name;
    if (!readCalendars.length && !writeCalendarId) throw fail('googleCalendarRequired');

    const previous = current.config || {};
    const removed = (previous.readCalendars || []).filter(calendar => !readCalendars.some(item => item.id === calendar.id));
    runWithChangeOrigin(ORIGIN, () => {
      for (const calendar of removed) replaceRecordsBySource(familyId, 'events', googleImportSource(calendar.id), []);
    });
    if (previous.writeCalendarId && previous.writeCalendarId !== writeCalendarId) {
      for (const mapping of listIntegrationSyncItems(familyId, GOOGLE_PROVIDER, 'events')) {
        deleteIntegrationSyncItem(familyId, GOOGLE_PROVIDER, 'events', mapping.localId);
      }
    }
    updateConfig(familyId, {
      readCalendars,
      writeCalendarId,
      writeCalendarName,
      pushMemberIds: cleanMembers(settings.pushMemberIds)
    });
    return status(familyId);
  }

  async function disconnect(familyId) {
    const current = integration(familyId);
    if (!current) return status(familyId);
    runWithChangeOrigin(ORIGIN, () => {
      for (const calendar of current.config?.readCalendars || []) {
        replaceRecordsBySource(familyId, 'events', googleImportSource(calendar.id), []);
      }
    });
    if (current.config?.authMode === 'oauth') {
      try {
        const secret = decryptJson(current.secretEncrypted);
        await jsonRequest(urls().revoke, { method: 'POST', form: { token: secret.refreshToken }, fetchImpl, timeoutMs: 5_000 });
      } catch {
        // Revoking is best effort; the token is deleted locally either way.
      }
    }
    accessTokens.delete(familyId);
    deleteIntegration(familyId, GOOGLE_PROVIDER);
    publishFamilyChange(familyId, 'events');
    return status(familyId);
  }

  // ---- sync ------------------------------------------------------------------

  async function importReadCalendars(familyId, config, stats) {
    const timeZone = familyTimeZone();
    const now = Date.now();
    for (const calendar of config.readCalendars || []) {
      const items = await listAll(familyId, `/calendars/${encodeURIComponent(calendar.id)}/events`, {
        singleEvents: 'true',
        orderBy: 'startTime',
        timeMin: new Date(now - 45 * 86_400_000).toISOString(),
        timeMax: new Date(now + 730 * 86_400_000).toISOString(),
        timeZone,
        maxResults: 2500
      });
      const records = items
        .filter(item => item.status !== 'cancelled' && (item.start?.date || item.start?.dateTime))
        .filter(item => !item.extendedProperties?.private?.lxFamilyId)
        .map(item => importedEventRecord(calendar, item));
      const unique = [...new Map(records.map(record => [record.id, record])).values()];
      replaceRecordsBySource(familyId, 'events', googleImportSource(calendar.id), unique);
      stats.imported += unique.length;
    }
  }

  function eligibleLocalEvent(event, pushMemberIds) {
    if (!event?.id || !event.title || !event.date) return false;
    if (event.readOnly || event.sharedEventId || event.sharedOwnerFamilyId) return false;
    if (event.syncExcluded === true) return false;
    if (String(event.source || '').startsWith('calendar-subscription:')) return false;
    if ((event.household || 'familie') !== 'familie') return false;
    if (!pushMemberIds.length) return true;
    const audience = eventAudienceIds(event);
    return !audience.length || audience.some(id => pushMemberIds.includes(id));
  }

  async function syncWriteCalendar(familyId, config, stats) {
    const calendarId = config.writeCalendarId;
    const timeZone = familyTimeZone();
    const pushMemberIds = config.pushMemberIds || [];
    const calendarPath = `/calendars/${encodeURIComponent(calendarId)}/events`;
    const locals = listRecords(familyId, 'events').filter(event => eligibleLocalEvent(event, pushMemberIds));
    const localById = new Map(locals.map(event => [event.id, event]));
    const remotes = await listAll(familyId, calendarPath, {
      privateExtendedProperty: `lxFamilyId=${familyId}`,
      showDeleted: 'true',
      timeZone,
      maxResults: 2500
    });
    const remoteById = new Map(
      remotes.filter(item => item.status !== 'cancelled').map(item => [item.id, item])
    );
    const mappings = listIntegrationSyncItems(familyId, GOOGLE_PROVIDER, 'events');
    const mappedRemote = new Set();
    const save = (event, remote) => saveIntegrationSyncItem(familyId, GOOGLE_PROVIDER, 'events', {
      localId: event.id,
      remoteHref: remote.id,
      remoteEtag: remote.etag || '',
      localHash: localEventHash(event),
      remoteHash: remoteEventHash(remote)
    });
    const drop = localId => deleteIntegrationSyncItem(familyId, GOOGLE_PROVIDER, 'events', localId);
    const insert = event => api(familyId, calendarPath, {
      method: 'POST',
      body: googleEventFromLocal(event, { familyId, timeZone })
    });

    for (const mapping of mappings) {
      const local = localById.get(mapping.localId);
      const remote = remoteById.get(mapping.remoteHref);
      mappedRemote.add(mapping.remoteHref);
      if (!local) {
        if (remote) {
          await api(familyId, `${calendarPath}/${encodeURIComponent(remote.id)}`, { method: 'DELETE' })
            .catch(error => { if (error.remoteStatus !== 404 && error.remoteStatus !== 410) throw error; });
          stats.deletedRemote += 1;
        }
        drop(mapping.localId);
        continue;
      }
      if (!remote) {
        if (localEventHash(local) === mapping.localHash) {
          archiveRecord(familyId, 'events', local.id);
          stats.deletedLocal += 1;
          drop(mapping.localId);
        } else {
          const created = await insert(local);
          save(local, created);
          mappedRemote.add(created.id);
          stats.exported += 1;
        }
        continue;
      }
      const localChanged = localEventHash(local) !== mapping.localHash;
      const remoteChanged = remoteEventHash(remote) !== mapping.remoteHash;
      if (localChanged) {
        const body = googleEventFromLocal(local, { familyId, timeZone });
        if (!body.recurrence && remote.recurrence?.length) body.recurrence = [];
        const updated = await api(familyId, `${calendarPath}/${encodeURIComponent(remote.id)}`, {
          method: 'PATCH',
          body
        });
        save(local, updated || remote);
        stats.updatedRemote += 1;
      } else if (remoteChanged) {
        const updated = upsertRecord(familyId, 'events', {
          ...local,
          title: String(remote.summary || local.title).slice(0, 240),
          notes: stripHtml(remote.description).slice(0, 2000),
          location: String(remote.location || '').slice(0, 300),
          ...localFieldsFromGoogle(remote)
        });
        save(updated, remote);
        stats.updatedLocal += 1;
      } else if ((remote.etag || '') !== mapping.remoteEtag) {
        save(local, remote);
      }
    }

    for (const remote of remoteById.values()) {
      if (mappedRemote.has(remote.id)) continue;
      const localId = remote.extendedProperties?.private?.lxEventId;
      const local = localId && localById.get(localId);
      if (local && !mappings.some(mapping => mapping.localId === localId)) {
        save(local, remote);
        mappedRemote.add(remote.id);
        stats.linked += 1;
      } else if (!local) {
        await api(familyId, `${calendarPath}/${encodeURIComponent(remote.id)}`, { method: 'DELETE' })
          .catch(error => { if (error.remoteStatus !== 404 && error.remoteStatus !== 410) throw error; });
        stats.deletedRemote += 1;
      }
    }

    const mappedLocal = new Set(listIntegrationSyncItems(familyId, GOOGLE_PROVIDER, 'events').map(item => item.localId));
    for (const local of locals) {
      if (mappedLocal.has(local.id)) continue;
      const created = await insert(local);
      save(local, created);
      stats.exported += 1;
    }
  }

  async function runSync(familyId) {
    const current = integration(familyId);
    if (!current) throw fail('googleNotConnected', 404);
    const stats = { imported: 0, exported: 0, linked: 0, updatedLocal: 0, updatedRemote: 0, deletedLocal: 0, deletedRemote: 0 };
    try {
      const config = current.config || {};
      await runWithChangeOrigin(ORIGIN, async () => {
        if (config.writeCalendarId) await syncWriteCalendar(familyId, config, stats);
        await importReadCalendars(familyId, config, stats);
      });
      updateConfig(familyId, { lastSyncAt: Date.now(), lastError: '', lastStats: stats });
      publishFamilyChange(familyId, 'events');
      return { stats, status: status(familyId) };
    } catch (error) {
      const detail = error.detail ? ` (${String(error.detail).slice(0, 160)})` : '';
      updateConfig(familyId, { lastError: `${error.message}${detail}`.slice(0, 300) });
      throw error;
    }
  }

  // Syncs of one family run one after another: a manual "sync now" waits for a
  // background sync instead of failing or running in parallel.
  function syncFamily(familyId) {
    const previous = running.get(familyId) || Promise.resolve();
    const run = previous.catch(() => {}).then(() => runSync(familyId));
    running.set(familyId, run);
    run.then(
      () => { if (running.get(familyId) === run) running.delete(familyId); },
      () => { if (running.get(familyId) === run) running.delete(familyId); }
    );
    return run;
  }

  function scheduleSync(familyId) {
    if (stopped || pending.has(familyId)) return;
    const timer = setTimeout(() => {
      pending.delete(familyId);
      if (running.has(familyId)) {
        scheduleSync(familyId);
        return;
      }
      syncFamily(familyId).catch(error => console.warn('[fork] Google Calendar sync failed:', error.message));
    }, DEBOUNCE_MS);
    timer.unref?.();
    pending.set(familyId, timer);
  }

  function handleRecordChange(change) {
    if (change.origin === ORIGIN || change.type !== 'events') return;
    const config = integration(change.familyId)?.config;
    if (config?.writeCalendarId) scheduleSync(change.familyId);
  }

  async function sweep() {
    for (const entry of listIntegrationsByProvider(GOOGLE_PROVIDER)) {
      const config = entry.config || {};
      if (!config.writeCalendarId && !(config.readCalendars || []).length) continue;
      if (running.has(entry.familyId)) continue;
      await syncFamily(entry.familyId).catch(error => console.warn('[fork] Google Calendar sync failed:', error.message));
    }
  }

  function stop() {
    stopped = true;
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
  }

  return {
    status,
    startOAuth,
    finishOAuth,
    completeOAuthFromUrl,
    connectServiceAccount,
    calendars,
    configure,
    disconnect,
    syncFamily,
    handleRecordChange,
    sweep,
    stop
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

export function registerGoogleCalendarRoutes(app, { requireAuth, requireAdult, google }) {
  const handle = work => async (req, res) => {
    try {
      await work(req, res);
    } catch (error) {
      res.status(error.statusCode || 500).json({
        success: false,
        error: error.message,
        google: req.session ? google.status(req.session.familyId) : undefined
      });
    }
  };
  const requestOrigin = req => `${req.protocol}://${req.get('host')}`;

  app.get('/api/fork/google', requireAuth, requireAdult, (req, res) => {
    res.json({
      success: true,
      google: { ...google.status(req.session.familyId), suggestedRedirectUri: `${requestOrigin(req)}/api/fork/google/oauth/callback` }
    });
  });
  app.post('/api/fork/google/oauth/start', requireAuth, requireAdult, handle(async (req, res) => {
    res.json({
      success: true,
      ...google.startOAuth(req.session.familyId, req.session.memberId, {
        ...(req.body || {}),
        requestOrigin: requestOrigin(req)
      })
    });
  }));
  app.post('/api/fork/google/oauth/complete', requireAuth, requireAdult, handle(async (req, res) => {
    const result = await google.completeOAuthFromUrl(req.session.familyId, req.body?.url);
    res.json({ success: true, google: result.status });
  }));
  // Google redirects the browser here. The signed, single-use state value
  // identifies the family, so this route does not need the session cookie.
  app.get('/api/fork/google/oauth/callback', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    let message;
    try {
      if (req.query.error) throw new Error(String(req.query.error));
      await google.finishOAuth({ code: String(req.query.code || ''), state: String(req.query.state || '') });
      message = 'Google Calendar is connected. You can close this tab and choose your calendars in LX Family. / Google Kalender ist verbunden. Du kannst diesen Tab schließen und in LX Family die Kalender auswählen.';
    } catch (error) {
      res.status(400);
      message = `Google Calendar could not be connected: ${error.message}`;
    }
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LX Family · Google Calendar</title></head><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.3rem">LX Family · Google Calendar</h1><p>${escapeHtml(message)}</p><p><a href="/">LX Family</a></p></body></html>`);
  });
  app.post('/api/fork/google/service-account', requireAuth, requireAdult, handle(async (req, res) => {
    const status = await google.connectServiceAccount(req.session.familyId, req.session.memberId, req.body?.key);
    res.json({ success: true, google: status });
  }));
  app.get('/api/fork/google/calendars', requireAuth, requireAdult, handle(async (req, res) => {
    res.json({ success: true, calendars: await google.calendars(req.session.familyId) });
  }));
  app.put('/api/fork/google', requireAuth, requireAdult, handle(async (req, res) => {
    await google.configure(req.session.familyId, req.body || {});
    const result = await google.syncFamily(req.session.familyId);
    res.json({ success: true, google: result.status, stats: result.stats });
  }));
  app.post('/api/fork/google/sync', requireAuth, requireAdult, handle(async (req, res) => {
    const result = await google.syncFamily(req.session.familyId);
    res.json({ success: true, google: result.status, stats: result.stats });
  }));
  app.delete('/api/fork/google', requireAuth, requireAdult, handle(async (req, res) => {
    res.json({ success: true, google: await google.disconnect(req.session.familyId) });
  }));
}
