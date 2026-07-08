'use strict';
const jwt    = require('jsonwebtoken');
const config = require('../config');

module.exports = function authenticateOperator(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required.', code: 'UNAUTHORIZED' });
  }
  try {
    req.operator = jwt.verify(auth.slice(7), config.operatorJwtSecret, { algorithms: ['HS256'] });
    next();
  } catch (e) {
    const expired = e.name === 'TokenExpiredError';
    res.status(401).json({
      error: expired ? 'Session expired. Please sign in again.' : 'Invalid session token.',
      code:  expired ? 'SESSION_EXPIRED' : 'UNAUTHORIZED',
    });
  }
};
