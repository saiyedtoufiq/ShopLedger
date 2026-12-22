'use strict';
const crypto = require('node:crypto');
const upi = require('../lib/upi');

function respond(work, res) {
  work.then(value => res.json(value || { ok: true })).catch(err =>
    res.status(err.status || 502).json({ error: err.status ? err.message : 'Payment status unavailable' }));
}

exports.sync = (req, res) => respond(upi.sync(req.params.id, req.body?.retry), res);
exports.webhook = (req, res) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const signature = req.get('X-Razorpay-Signature');
  if (!secret || !Buffer.isBuffer(req.body) || !/^[a-f0-9]{64}$/.test(signature) ||
      !crypto.timingSafeEqual(Buffer.from(signature, 'hex'),
        crypto.createHmac('sha256', secret).update(req.body).digest())) return res.sendStatus(401);
  let event;
  try { event = JSON.parse(req.body); } catch { return res.sendStatus(400); }
  respond(upi.notify(event), res);
};
