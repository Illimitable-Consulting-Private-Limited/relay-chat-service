const Redis  = require('ioredis');
const config = require('./config');
const logger = require('./logger');

let _pub = null;
let _sub = null;

function makeClient() {
  return new Redis(config.redis.url, {
    enableReadyCheck:     true,
    maxRetriesPerRequest: 3,
    lazyConnect:          true,
    // ioredis is protocol-compatible with both Redis and Valkey.
    // No extra configuration is needed — point REDIS_URL at either server.
  });
}

async function connect() {
  if (!config.redis.url) return;

  _pub = makeClient();
  _sub = makeClient();

  try {
    await Promise.all([_pub.connect(), _sub.connect()]);
    const safeUrl = config.redis.url.replace(/\/\/[^@]+@/, '//<credentials>@');
    logger.info({ url: safeUrl }, 'Redis/Valkey connected');
  } catch (err) {
    _pub = null;
    _sub = null;
    throw new Error(`Redis/Valkey connection failed: ${err.message}`);
  }
}

async function disconnect() {
  await Promise.all([_pub?.quit(), _sub?.quit()].filter(Boolean));
  _pub = null;
  _sub = null;
}

module.exports = {
  connect,
  disconnect,
  getPub:    () => _pub,
  getSub:    () => _sub,
  isEnabled: () => _pub !== null,
};
