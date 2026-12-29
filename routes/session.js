'use strict';
const crypto = require('node:crypto');
const staff = require('../lib/staff');
const store = require('../lib/store');
const permissions = require('../lib/permissions');
const { isDeepStrictEqual: equal } = require('node:util');
const transaction = require('./transaction');
const router = require('express').Router();
const sessions = new Map();
const attempts = new Map();
const lifetime = 8 * 3600000;
const cookie = { httpOnly: true, sameSite: 'strict', secure: process.env.SHOPLEDGER_HTTPS === '1', path: '/' };
const jar = 'shopledger_sid';

async function identify(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (req.method === 'POST' && (!req.is('application/json') ||
      (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin'))) {
    return res.status(403).json({ error: 'Use same-origin JSON requests' });
  }
  const match = /(?:^|;\s*)shopledger_sid=([a-f0-9]{64})(?:;|$)/.exec(req.get('cookie') || '');
  req.sid = match && match[1];
  const session = sessions.get(req.sid);
  if (session && session.expiresAt > Date.now()) {
    const account = await staff.lookup(session.name);
    if (account && account.salt === session.salt && account.role === session.role) {
      req.staff = await withPermissions(session);
    }
    if (req.staff && req.get('X-Desk-User') && req.get('X-Desk-User') !== session.name) {
      return res.status(401).json({ error: 'The active staff account changed. Sign in again.' });
    }
  }
  next();
}
router.use(['/api', '/orders'], (req, res, next) => identify(req, res, next).catch(next));

async function withPermissions(session) {
  const saved = session.role === 'manager' ? await store.managerPermissions() : undefined;
  return { ...session, permissions: permissions.forRole(session.role, saved) };
}

async function describe(req, res) {
  const { name, role, expiresAt, permissions } = req.staff;
  const sandbox = require('../lib/razorpay').available(await store.read([]));
  res.json({ name, role, expiresAt, sandbox, permissions });
}

router.post('/api/login', async (req, res, next) => {
  try {
    const now = Date.now();
    for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
    for (const [key, value] of sessions) if (value.expiresAt <= now) sessions.delete(key);
    const limit = attempts.get(req.ip) || { count: 0, until: now + 60000 };
    if (++limit.count > 10) return res.status(429).json({ error: 'Too many attempts. Wait one minute.' });
    attempts.set(req.ip, limit);
    const { name, password } = req.body;
    const user = typeof name === 'string' && typeof password === 'string' && password.length <= 256 &&
      await staff.authenticate(name, password);
    if (!user) return res.status(401).json({ error: 'Invalid username or password' });
    attempts.delete(req.ip);
    sessions.delete(req.sid);
    const token = crypto.randomBytes(32).toString('hex');
    const session = { name: user.name, role: user.role, salt: user.salt, expiresAt: Date.now() + lifetime };
    req.staff = await withPermissions(session);
    sessions.set(token, session);
    res.cookie(jar, token, { ...cookie, maxAge: lifetime });
    await describe(req, res);
  } catch (err) { next(err); }
});

router.post('/api/logout', (req, res) => {
  sessions.delete(req.sid);
  res.clearCookie(jar, cookie).json({ ok: true });
});

router.use(['/api', '/orders'], (req, res, next) => {
  if (!req.staff) return res.status(401).json({ error: 'Staff sign-in required' });
  next();
});
router.get('/api/session', (req, res, next) => describe(req, res).catch(next));

exports.can = (req, grant) => req.staff?.permissions.includes(grant) === true;

exports.requirePermission = grant => (req, res, next) => {
  if (!exports.can(req, grant)) return res.status(403).json({
    error: 'Insufficient staff permissions', code: 'permission_denied'
  });
  next();
};

router.get('/api/staff', exports.requirePermission('admin'), async (req, res, next) => {
  try {
    const accounts = await staff.directory();
    res.json({ accounts });
  } catch (err) { next(err); }
});

router.post('/api/staff', exports.requirePermission('admin'), async (req, res, next) => {
  try {
    const { name, role, password } = req.body || {};
    const result = await staff.createAccount(name, role, password, req.staff.name);
    res.status(result.status).json(result.body);
  } catch (err) { next(err); }
});

router.get('/api/staff/permissions', exports.requirePermission('admin'), async (req, res, next) => {
  try {
    res.json({ manager: permissions.managerGrants(await store.managerPermissions()), options: permissions.managerOptions });
  } catch (err) { next(err); }
});

router.post('/api/staff/permissions', exports.requirePermission('admin'), transaction.route(['auditLog'], (req, db) => {
  const manager = permissions.normalizeManagerGrants(req.body?.manager);
  const expected = permissions.normalizeManagerGrants(req.body?.expected);
  if (!manager || !expected) return { status: 400, body: { error: 'Choose valid manager permissions.' } };
  const previous = permissions.managerGrants(db.managerPermissions);
  if (!equal(manager, previous) && !equal(expected, previous)) {
    return { status: 409, body: { error: 'Manager permissions changed. Reload them before saving again.' } };
  }
  if (!equal(manager, previous)) {
    db.managerPermissions = manager;
    const added = manager.filter(key => !previous.includes(key));
    const removed = previous.filter(key => !manager.includes(key));
    store.appendAudit(db, 'ROLE_PERMISSIONS_UPDATED',
      'Granted: ' + (added.join(', ') || 'none') + ' / Removed: ' + (removed.join(', ') || 'none'),
      req.staff.name, 'Manager role');
  }
  return { body: { manager } };
}));

exports.router = router;
