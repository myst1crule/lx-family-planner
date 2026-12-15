// Storage for the fork's own data. Tables are created idempotently next to
// upstream's schema and are removed together with a family (ON DELETE CASCADE).
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { database } from '../database.js';

database.exec(`
  CREATE TABLE IF NOT EXISTS fork_api_tokens (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL,
    name TEXT NOT NULL,
    scope TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    token_hint TEXT NOT NULL,
    created_by_member_id TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    expires_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS fork_api_tokens_family
    ON fork_api_tokens(family_id);

  CREATE TABLE IF NOT EXISTS fork_webhook_deliveries (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL REFERENCES families(id) ON DELETE CASCADE,
    endpoint_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    status TEXT NOT NULL,
    http_status INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS fork_webhook_deliveries_family
    ON fork_webhook_deliveries(family_id, created_at);
`);

export const API_TOKEN_PREFIX = 'lxf_';

export function hashApiToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

function mapToken(row) {
  if (!row) return null;
  return {
    id: row.id,
    familyId: row.family_id,
    memberId: row.member_id,
    name: row.name,
    scope: row.scope,
    hint: row.token_hint,
    createdByMemberId: row.created_by_member_id || null,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at || null,
    expiresAt: row.expires_at || null
  };
}

export function createApiToken({
  familyId,
  memberId,
  name,
  scope,
  createdByMemberId = null,
  expiresAt = null
}) {
  const secret = `${API_TOKEN_PREFIX}${randomBytes(30).toString('base64url')}`;
  const id = `token-${randomUUID()}`;
  database
    .prepare(`
      INSERT INTO fork_api_tokens(
        id, family_id, member_id, name, scope, token_hash, token_hint,
        created_by_member_id, created_at, last_used_at, expires_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
    `)
    .run(
      id,
      familyId,
      memberId,
      name,
      scope,
      hashApiToken(secret),
      `${secret.slice(0, 8)}…${secret.slice(-4)}`,
      createdByMemberId,
      Date.now(),
      expiresAt
    );
  return { token: mapToken(getApiTokenRow(id)), secret };
}

function getApiTokenRow(id) {
  return database.prepare('SELECT * FROM fork_api_tokens WHERE id = ?').get(id);
}

export function listApiTokens(familyId) {
  return database
    .prepare(`
      SELECT * FROM fork_api_tokens
      WHERE family_id = ?
      ORDER BY created_at DESC
    `)
    .all(familyId)
    .map(mapToken);
}

export function findApiTokenBySecret(secret) {
  if (!String(secret || '').startsWith(API_TOKEN_PREFIX)) return null;
  const token = mapToken(
    database
      .prepare('SELECT * FROM fork_api_tokens WHERE token_hash = ?')
      .get(hashApiToken(secret))
  );
  if (!token) return null;
  if (token.expiresAt && token.expiresAt <= Date.now()) return null;
  return token;
}

export function touchApiToken(id) {
  database
    .prepare(`
      UPDATE fork_api_tokens SET last_used_at = ?
      WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)
    `)
    .run(Date.now(), id, Date.now() - 60_000);
}

export function deleteApiToken(familyId, id) {
  return database
    .prepare('DELETE FROM fork_api_tokens WHERE family_id = ? AND id = ?')
    .run(familyId, id).changes > 0;
}

export function deleteApiTokensForMember(familyId, memberId) {
  return database
    .prepare('DELETE FROM fork_api_tokens WHERE family_id = ? AND member_id = ?')
    .run(familyId, memberId).changes;
}

export function recordWebhookDelivery({
  id,
  familyId,
  endpointId,
  eventType,
  status,
  httpStatus = null,
  attempts = 0,
  error = ''
}) {
  const now = Date.now();
  database
    .prepare(`
      INSERT INTO fork_webhook_deliveries(
        id, family_id, endpoint_id, event_type, status, http_status,
        attempts, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        http_status = excluded.http_status,
        attempts = excluded.attempts,
        error = excluded.error,
        updated_at = excluded.updated_at
    `)
    .run(
      id,
      familyId,
      endpointId,
      eventType,
      status,
      httpStatus,
      attempts,
      String(error || '').slice(0, 300),
      now,
      now
    );
  database
    .prepare(`
      DELETE FROM fork_webhook_deliveries
      WHERE family_id = ? AND id NOT IN (
        SELECT id FROM fork_webhook_deliveries
        WHERE family_id = ?
        ORDER BY created_at DESC
        LIMIT 100
      )
    `)
    .run(familyId, familyId);
}

export function listWebhookDeliveries(familyId, limit = 30) {
  return database
    .prepare(`
      SELECT * FROM fork_webhook_deliveries
      WHERE family_id = ?
      ORDER BY updated_at DESC
      LIMIT ?
    `)
    .all(familyId, Math.max(1, Math.min(100, Number(limit) || 30)))
    .map(row => ({
      id: row.id,
      endpointId: row.endpoint_id,
      eventType: row.event_type,
      status: row.status,
      httpStatus: row.http_status,
      attempts: row.attempts,
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
}
