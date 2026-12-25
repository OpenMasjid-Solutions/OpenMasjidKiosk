// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
//
// Loaded into the server under test (see harness.ts), never in production. Stripe's address is fixed
// inside its SDK, so this sends api.stripe.com to the test's own stand-in, and REFUSES every other
// https address: a test can't reach the real Stripe, or anything else, even by mistake.
const http = require('node:http');
const https = require('node:https');

https.request = (options, cb) => {
  if (options.host !== 'api.stripe.com') throw new Error(`a test tried to reach ${options.host}`);
  const { method, path, headers } = options;
  const req = http.request({ host: '127.0.0.1', port: Number(process.env.TEST_STRIPE_PORT), method, path, headers, agent: false }, cb);
  // Stripe's SDK waits for the TLS handshake before it writes the request.
  req.on('socket', (s) => s.once('connect', () => s.emit('secureConnect')));
  return req;
};
require('node:module').syncBuiltinESMExports();

// The once-a-minute jobs, without the minute.
if (process.env.TEST_FAST_JOBS) {
  const every = globalThis.setInterval;
  globalThis.setInterval = (fn, ms, ...rest) => every(fn, ms === 60_000 ? 200 : ms, ...rest);
}
