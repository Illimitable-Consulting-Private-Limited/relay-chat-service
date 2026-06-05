#!/usr/bin/env node
'use strict';

/**
 * Relay Demo — Token Server
 *
 * A minimal stand-in for the "tenant backend" that mints user JWTs.
 * Run alongside Relay before starting the mobile app.
 *
 * Usage:
 *   RELAY_API_SECRET=<your-tenant-secret> node demo/token-server.js
 *
 * The app calls POST /token { userId } to obtain a signed JWT.
 *
 * Why a separate server?
 *   In production the tenant backend mints tokens and keeps apiSecret
 *   server-side. This server demonstrates that same pattern without
 *   embedding the secret in the mobile app.
 */

const express = require('express');
const jwt     = require('jsonwebtoken');

const SECRET = process.env.RELAY_API_SECRET;
const PORT   = Number(process.env.PORT) || 4000;

if (!SECRET) {
  console.error('Error: RELAY_API_SECRET is required.');
  console.error('Usage: RELAY_API_SECRET=<tenant-api-secret> node demo/token-server.js');
  process.exit(1);
}

const DEMO_USERS = {
  'u-alice': { id: 'u-alice', name: 'Alice' },
  'u-bob':   { id: 'u-bob',   name: 'Bob'   },
  'u-carol': { id: 'u-carol', name: 'Carol'  },
};

const app = express();
app.use(express.json());
app.use((_req, res, next) => { res.setHeader('Access-Control-Allow-Origin', '*'); next(); });

app.post('/token', (req, res) => {
  const user = DEMO_USERS[req.body?.userId];
  if (!user) {
    return res.status(400).json({
      error: `Unknown user. Valid IDs: ${Object.keys(DEMO_USERS).join(', ')}`,
    });
  }
  const token = jwt.sign(user, SECRET, { expiresIn: '8h' });
  res.json({ token, user });
});

app.get('/users', (_req, res) => res.json({ users: Object.values(DEMO_USERS) }));

app.listen(PORT, () => {
  console.log(`\nRelay demo token server → http://localhost:${PORT}`);
  console.log('Demo users: u-alice  u-bob  u-carol\n');
});
