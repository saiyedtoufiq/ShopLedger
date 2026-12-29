'use strict';
const crypto = require('node:crypto');
const staff = require('../lib/staff');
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
    if (account && account.salt === session.salt && account.role === session.role) req.staff = session;
    if (req.staff && req.get('X-Desk-User') && req.get('X-Desk-User') !== session.name) {
      return res.status(401).json({ error: 'The active staff account changed. Sign in again.' });
    }
  }
  next();
}
router.use((req, res, next) => identify(req, res, next).catch(next));

async function describe(req, res) {
  const { name, role, expiresAt } = req.staff;
  const sandbox = require('../lib/razorpay').available(await require('../lib/store').read([]));
  res.json({ name, role, expiresAt, sandbox });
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
    req.staff = { name: user.name, role: user.role, salt: user.salt, expiresAt: Date.now() + lifetime };
    sessions.set(token, req.staff);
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

exports.allow = (...roles) => (req, res, next) => {
  if (!roles.includes(req.staff.role)) return res.status(403).json({ error: 'Insufficient staff permissions' });
  next();
};

router.get('/api/staff', exports.allow('admin'), async (req, res, next) => {
  try {
    const accounts = await staff.directory();
    res.json({ accounts });
  } catch (err) { next(err); }
});

exports.router = router;
