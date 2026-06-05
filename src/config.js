require('dotenv').config();

const path = require('path');

const config = {
  port: parseInt(process.env.PORT, 10) || 3001,

  mongoUri: process.env.MONGODB_URI || 'mongodb://localhost:27017/relay',

  // Protects the /v1/tenants provisioning endpoint.
  // Only the Relay operator should know this value.
  adminKey: process.env.RELAY_ADMIN_KEY || 'dev_admin_key_replace_in_production',

  // Signs JWTs for the operator dashboard login session.
  operatorJwtSecret: process.env.OPERATOR_JWT_SECRET || 'dev_operator_jwt_secret_replace_in_production',

  corsOrigins: process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',').map((o) => o.trim())
    : ['http://localhost:3000'],

  nodeEnv: process.env.NODE_ENV || 'development',

  // Redis / Valkey — leave REDIS_URL empty to run in single-process in-memory mode.
  // ioredis is protocol-compatible with both Redis and Valkey; no other change needed.
  redis: {
    url: process.env.REDIS_URL || '',
  },

  upload: {
    maxFileSizeBytes: parseInt(process.env.UPLOAD_MAX_SIZE_BYTES, 10) || 10 * 1024 * 1024,
    localDir:         process.env.UPLOAD_LOCAL_DIR || path.join(__dirname, '..', 'uploads'),
    // Global S3 defaults — used when a tenant's backend is 's3' but has no per-tenant credentials
    s3Bucket:          process.env.S3_BUCKET           || '',
    s3Region:          process.env.S3_REGION           || 'us-east-1',
    s3Endpoint:        process.env.S3_ENDPOINT         || '',
    s3AccessKeyId:     process.env.S3_ACCESS_KEY_ID    || '',
    s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
    s3PublicUrlPrefix: process.env.S3_PUBLIC_URL       || '',
  },

  rateLimit: {
    // REST: window and max requests apply to both chat and admin limiters
    restWindowMs: parseInt(process.env.RATE_LIMIT_REST_WINDOW_MS, 10) || 15 * 60 * 1000,
    restMax:      parseInt(process.env.RATE_LIMIT_REST_MAX,       10) || 300,
    adminMax:     parseInt(process.env.RATE_LIMIT_ADMIN_MAX,      10) || 30,

    // Socket: messages per user per window
    msgWindowMs:  parseInt(process.env.RATE_LIMIT_MSG_WINDOW_MS,  10) || 60_000,
    msgMax:       parseInt(process.env.RATE_LIMIT_MSG_MAX,        10) || 60,

    // Socket: typing:start events per user per window
    typingWindowMs: parseInt(process.env.RATE_LIMIT_TYPING_WINDOW_MS, 10) || 60_000,
    typingMax:      parseInt(process.env.RATE_LIMIT_TYPING_MAX,       10) || 20,

    // Maximum concurrent socket connections per tenant
    maxConnectionsPerTenant: parseInt(process.env.RATE_LIMIT_MAX_CONNECTIONS, 10) || 1000,
  },
};

if (config.nodeEnv === 'production') {
  if (config.adminKey === 'dev_admin_key_replace_in_production') {
    console.error('[Relay] FATAL: RELAY_ADMIN_KEY must be set in production.');
    process.exit(1);
  }
  if (config.operatorJwtSecret === 'dev_operator_jwt_secret_replace_in_production') {
    console.error('[Relay] FATAL: OPERATOR_JWT_SECRET must be set in production.');
    process.exit(1);
  }
}

module.exports = config;
