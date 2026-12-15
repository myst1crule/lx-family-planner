// Tablet mode: what the wall-display profile may do (set by parents, enforced
// here on the server) and the check behind "leave tablet mode with a PIN".
import {
  getFamilyAuthRow,
  getIntegration,
  getMember,
  getMembers,
  getMemberAuthRow,
  saveIntegration,
  verifySecret
} from '../database.js';
import { forkMessage } from './messages.js';

export const TABLET_PROVIDER = 'fork-tablet';

// The first two match upstream's wall display; the others are new and stay off
// until a parent turns them on.
export const DEFAULT_WALL_PERMISSIONS = Object.freeze({
  checkTasks: true,
  checkShopping: true,
  addShopping: false,
  showRoutines: false
});

const ADULT_ROLES = new Set(['adult', 'senior']);
const UNLOCK_MAX_FAILURES = 5;
const UNLOCK_LOCK_MS = 60_000;

function isAdultRow(row) {
  return Boolean(
    row &&
    ADULT_ROLES.has(row.role) &&
    row.isManaged !== true &&
    Number(row.is_managed || 0) !== 1
  );
}

export function wallPermissions(familyId) {
  const stored = getIntegration(familyId, TABLET_PROVIDER)?.config?.wall || {};
  return Object.fromEntries(
    Object.entries(DEFAULT_WALL_PERMISSIONS).map(([key, fallback]) => [
      key,
      typeof stored[key] === 'boolean' ? stored[key] : fallback
    ])
  );
}

export function saveWallPermissions(familyId, input = {}) {
  const current = wallPermissions(familyId);
  const next = Object.fromEntries(
    Object.keys(DEFAULT_WALL_PERMISSIONS).map(key => [
      key,
      typeof input[key] === 'boolean' ? input[key] : current[key]
    ])
  );
  const existing = getIntegration(familyId, TABLET_PROVIDER);
  saveIntegration(
    familyId,
    TABLET_PROVIDER,
    { ...(existing?.config || {}), wall: next },
    existing?.secretEncrypted || ''
  );
  return next;
}

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/**
 * Decides a change request from a wall-display profile.
 * true = allow, false = refuse, undefined = leave it to upstream's rules.
 */
export function wallTabletDecision({ method, path, body }, permissions) {
  const verb = String(method || 'GET').toUpperCase();
  const route = String(path || '');
  const changes = plainObject(body);
  const keys = Object.keys(changes);

  if (verb === 'POST' && route === '/api/fork/tablet/unlock') return true;

  if (verb === 'POST' && /^\/api\/tasks\/[^/]+\/toggle$/.test(route)) {
    return permissions.checkTasks ? undefined : false;
  }
  // The tablet's "who did it?" chooser. Upstream shows it to the wall display
  // but then refuses the request.
  if (verb === 'POST' && /^\/api\/tasks\/[^/]+\/complete-as$/.test(route)) {
    return Boolean(permissions.checkTasks);
  }

  if (verb === 'POST' && /^\/api\/routines\/[^/]+\/toggle$/.test(route)) {
    return Boolean(permissions.showRoutines && permissions.checkTasks);
  }

  if (verb === 'PATCH' && /^\/api\/resources\/shoppingItems\/[^/]+$/.test(route)) {
    if (keys.length === 1 && typeof changes.inCart === 'boolean') {
      return permissions.checkShopping ? undefined : false;
    }
    // Putting a known item back on the list (never taking one off).
    const backOnList =
      changes.isSelected === true &&
      keys.every(key => key === 'isSelected' || key === 'inCart') &&
      (changes.inCart === undefined || changes.inCart === false);
    return permissions.addShopping && backOnList ? true : undefined;
  }
  if (verb === 'POST' && route === '/api/resources/shoppingItems') {
    return permissions.addShopping ? true : undefined;
  }
  if (verb === 'POST' && route === '/api/integrations/bring/items') {
    return permissions.addShopping ? true : undefined;
  }
  if (verb === 'POST' && route === '/api/integrations/bring/items/toggle') {
    return permissions.checkShopping ? true : undefined;
  }
  return undefined;
}

export function createTabletService() {
  const failures = new Map();

  function attemptKey(req) {
    return `${req.session.familyId}:${req.ip || ''}`;
  }

  function lockedFor(key, now = Date.now()) {
    const entry = failures.get(key);
    if (!entry) return 0;
    if (entry.lockedUntil > now) return entry.lockedUntil - now;
    if (entry.lockedUntil && entry.lockedUntil <= now) failures.delete(key);
    return 0;
  }

  function noteFailure(key, now = Date.now()) {
    const entry = failures.get(key) || { count: 0, lockedUntil: 0 };
    entry.count += 1;
    if (entry.count >= UNLOCK_MAX_FAILURES) {
      entry.count = 0;
      entry.lockedUntil = now + UNLOCK_LOCK_MS;
    }
    failures.set(key, entry);
    if (failures.size > 2000) failures.delete(failures.keys().next().value);
  }

  /** A parent's PIN or the family password. */
  function secretMatches(familyId, secret) {
    const value = String(secret || '');
    if (!value) return false;
    const adults = getMembers(familyId).filter(isAdultRow);
    for (const adult of adults) {
      const row = getMemberAuthRow(familyId, adult.id);
      if (row?.pin_hash && verifySecret(value, row.pin_hash)) return true;
    }
    return verifySecret(value, getFamilyAuthRow(familyId)?.password_hash);
  }

  function parentPinExists(familyId) {
    return getMembers(familyId)
      .filter(isAdultRow)
      .some(adult => Boolean(getMemberAuthRow(familyId, adult.id)?.pin_hash));
  }

  function wallDisplayDecision(req) {
    return wallTabletDecision(req, wallPermissions(req.session.familyId));
  }

  /**
   * For POST /api/tasks/:id/complete-as: a wall display may use the "who did
   * it?" chooser when parents allow checking off tasks. Everyone else goes
   * through upstream's adult check.
   */
  function allowWallTaskCompletion(requireAdult) {
    return (req, res, next) => {
      const member = req.session?.memberId
        ? getMember(req.session.familyId, req.session.memberId)
        : null;
      if (member?.role === 'wall' && wallPermissions(req.session.familyId).checkTasks) {
        req.activeMember = member;
        return next();
      }
      return requireAdult(req, res, next);
    };
  }

  function registerRoutes(app, { requireAuth, requireAdult, cleanText }) {
    app.get('/api/fork/tablet', requireAuth, (req, res) => {
      res.set('Cache-Control', 'no-store');
      res.json({
        success: true,
        wall: wallPermissions(req.session.familyId),
        parentPinSet: parentPinExists(req.session.familyId)
      });
    });

    app.put('/api/fork/tablet', requireAuth, requireAdult, (req, res) => {
      const wall = saveWallPermissions(req.session.familyId, plainObject(req.body?.wall));
      res.json({
        success: true,
        wall,
        parentPinSet: parentPinExists(req.session.familyId)
      });
    });

    app.post('/api/fork/tablet/unlock', requireAuth, (req, res) => {
      res.set('Cache-Control', 'no-store');
      const key = attemptKey(req);
      const waitMs = lockedFor(key);
      if (waitMs > 0) {
        return res.status(429).json({
          success: false,
          retryAfterSeconds: Math.ceil(waitMs / 1000),
          error: forkMessage('tabletUnlockLocked')
        });
      }
      const secret = cleanText(req.body?.secret, '', 100);
      if (!secretMatches(req.session.familyId, secret)) {
        noteFailure(key);
        return res.status(401).json({
          success: false,
          error: forkMessage('tabletUnlockWrong')
        });
      }
      failures.delete(key);
      return res.json({ success: true });
    });
  }

  return { registerRoutes, wallDisplayDecision, allowWallTaskCompletion, wallPermissions };
}
