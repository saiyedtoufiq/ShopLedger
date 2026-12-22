'use strict';

// Test keys are accepted only against a store explicitly marked as a sandbox.
exports.available = db => db.sandbox === true && /^rzp_test_[a-zA-Z0-9]+$/.test(process.env.RAZORPAY_KEY_ID || '') &&
  Boolean(process.env.RAZORPAY_KEY_SECRET);

exports.request = async function (path, body, key) {
  const credentials = process.env.RAZORPAY_KEY_ID + ':' + process.env.RAZORPAY_KEY_SECRET;
  const headers = { Authorization: 'Basic ' + Buffer.from(credentials).toString('base64') };
  if (body) {
    headers['Content-Type'] = 'application/json';
    if (key) headers['X-Refund-Idempotency'] = key;
  }
  const response = await fetch('https://api.razorpay.com/v1/' + path, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers, redirect: 'error', signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw Error('Provider request unsuccessful');
  return response.json();
};
