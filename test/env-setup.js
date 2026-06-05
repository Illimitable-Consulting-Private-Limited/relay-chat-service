// Set env vars before any module is loaded so config.js picks them up.
process.env.MONGODB_URI              = 'mongodb://localhost:27017/relay_test';
process.env.NODE_ENV                 = 'test';
process.env.RELAY_ADMIN_KEY          = 'test_admin_key';
process.env.OPERATOR_JWT_SECRET      = 'test_operator_jwt_secret';
// Blow out rate limits so tests don't trip them
process.env.RATE_LIMIT_REST_MAX      = '99999';
process.env.RATE_LIMIT_ADMIN_MAX     = '99999';
process.env.RATE_LIMIT_MSG_MAX       = '99999';
process.env.RATE_LIMIT_TYPING_MAX    = '99999';
process.env.RATE_LIMIT_MAX_CONNECTIONS = '99999';
