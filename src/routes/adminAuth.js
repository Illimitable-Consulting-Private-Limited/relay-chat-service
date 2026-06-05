'use strict';
const express   = require('express');
const jwt       = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const Operator  = require('../models/Operator');
const config    = require('../config');
const { CODES } = require('../errors');

const router = express.Router();

// 10 attempts per 15 min per IP — brute-force protection
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max:      10,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: 'Too many login attempts. Try again in 15 minutes.', code: CODES.RATE_LIMITED },
});

router.post('/login', loginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || typeof email !== 'string' || !password || typeof password !== 'string') {
      return res.status(400).json({ error: 'email and password are required.', code: CODES.VALIDATION_ERROR });
    }

    const op    = await Operator.findOne({ email: email.toLowerCase().trim() });
    const valid = op && await op.verifyPassword(password);
    if (!valid) {
      // Same response whether email exists or not — don't leak enumeration
      return res.status(401).json({ error: 'Invalid email or password.', code: 'INVALID_CREDENTIALS' });
    }

    op.lastLoginAt = new Date();
    await op.save();

    const token = jwt.sign(
      { sub: String(op._id), email: op.email, name: op.name },
      config.operatorJwtSecret,
      { expiresIn: '8h' }
    );

    res.json({ token, operator: { id: String(op._id), email: op.email, name: op.name } });
  } catch (err) {
    req.log.error({ err }, 'POST /admin/api/auth/login failed');
    res.status(500).json({ error: 'Login failed.', code: CODES.INTERNAL_ERROR });
  }
});

module.exports = router;
