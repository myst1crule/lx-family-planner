// Personal API tokens for automations (n8n, Node-RED, Home Assistant
// rest_command, Zapier, scripts).
//
// A token acts as one chosen profile of one family, so every upstream route it
// may reach applies its own validation, permissions and notifications. On top
// of that, a token only reaches an allowlist of API areas, and a "read" token
// only GET requests.
import { getMember } from '../database.js';
import { MCP_PATH } from './mcp.js';
import { forkMessage } from './messages.js';
import {
  createApiToken,
  deleteApiToken,
  findApiTokenBySecret,
  listApiTokens,
  touchApiToken
} from './store.js';

const READ_PATHS = [
  { path: '/api/bootstrap', exact: true },
  { path: '/api/family/version', exact: true },
  { path: '/api/live', exact: true },
  { path: '/api/resources/' },
  { path: '/api/notifications' },
  { path: '/api/calendar/subscriptions', exact: true },
  { path: '/api/fork/v1/' }
];
const WRITE_PATHS = [
  { path: '/api/resources/' },
  { path: '/api/tasks/' },
  { path: '/api/notifications/' },
  { path: '/api/fork/v1/' }
];
const READ_METHODS = new Set(['GET', 'HEAD']);
export const API_TOKEN_SCOPES = new Set(['read', 'write']);

function matches(rules, path) {
  return rules.some(rule =>
    rule.exact ? path === rule.path : path === rule.path || path.startsWith(rule.path)
  );
}

export function apiTokenMayUse(scope, method, path) {
  const upperMethod = String(method || 'GET').toUpperCase();
  // Read tokens may ask here too: each tool checks the scope again.
  if (path === MCP_PATH) return true;
  if (READ_METHODS.has(upperMethod)) return matches(READ_PATHS, path);
  if (scope !== 'write') return false;
  return matches(WRITE_PATHS, path);
}

function tokenFromRequest(req) {
  const header = String(req.headers.authorization || '');
  const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1] || '';
  const explicit = String(req.headers['x-lx-api-token'] || '');
  const candidate = explicit || bearer;
  return candidate.startsWith('lxf_') ? candidate : '';
}

export function createApiTokenMiddleware() {
  return function forkApiTokenMiddleware(req, res, next) {
    if (req.session) return next();
    const secret = tokenFromRequest(req);
    if (!secret) return next();
    const token = findApiTokenBySecret(secret);
    const member = token ? getMember(token.familyId, token.memberId) : null;
    if (!token || !member) {
      return res.status(401).json({
        success: false,
        error: forkMessage('tokenNotFound')
      });
    }
    if (!apiTokenMayUse(token.scope, req.method, req.path)) {
      const readOnly = token.scope === 'read' && !READ_METHODS.has(req.method);
      return res.status(403).json({
        success: false,
        error: forkMessage(readOnly ? 'tokenReadOnly' : 'tokenForbiddenPath')
      });
    }
    // The token stands in for a session of its profile. sessionToken stays
    // empty so no route can treat the token like a cookie session.
    req.sessionToken = null;
    req.session = {
      tokenHash: null,
      familyId: token.familyId,
      memberId: token.memberId,
      expiresAt: token.expiresAt || Date.now() + 60_000,
      apiTokenId: token.id,
      apiTokenScope: token.scope
    };
    req.apiToken = token;
    touchApiToken(token.id);
    return next();
  };
}

export function registerApiTokenRoutes(app, { requireAuth, requireAdult, cleanText }) {
  app.get('/api/fork/tokens', requireAuth, requireAdult, (req, res) => {
    res.json({ success: true, tokens: listApiTokens(req.session.familyId) });
  });

  app.post('/api/fork/tokens', requireAuth, requireAdult, (req, res) => {
    const name = cleanText(req.body?.name, '', 80);
    const scope = String(req.body?.scope || 'read');
    const memberId = cleanText(req.body?.memberId, req.session.memberId, 100);
    const expiresInDays = Number(req.body?.expiresInDays || 0);
    if (!name) {
      return res.status(400).json({ success: false, error: forkMessage('tokenNameRequired') });
    }
    if (!API_TOKEN_SCOPES.has(scope)) {
      return res.status(400).json({ success: false, error: forkMessage('tokenScopeInvalid') });
    }
    const member = getMember(req.session.familyId, memberId);
    if (!member || member.role === 'pet' || member.isManaged) {
      return res.status(400).json({ success: false, error: forkMessage('tokenMemberInvalid') });
    }
    const { token, secret } = createApiToken({
      familyId: req.session.familyId,
      memberId,
      name,
      scope,
      createdByMemberId: req.session.memberId,
      expiresAt: expiresInDays > 0
        ? Date.now() + Math.min(3650, expiresInDays) * 86_400_000
        : null
    });
    res.status(201).json({ success: true, token, secret });
  });

  app.delete('/api/fork/tokens/:id', requireAuth, requireAdult, (req, res) => {
    const removed = deleteApiToken(req.session.familyId, req.params.id);
    if (!removed) {
      return res.status(404).json({ success: false, error: forkMessage('tokenNotFound') });
    }
    res.json({ success: true });
  });
}
