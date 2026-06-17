const express   = require('express');
const http      = require('http');
const path      = require('path');
const fs        = require('fs');
const cors      = require('cors');
const mongoose  = require('mongoose');
const { Server } = require('socket.io');
const pinoHttp  = require('pino-http');

const logger  = require('./logger');
const config  = require('./config');
const redis   = require('./redis');
const { CODES } = require('./errors');
const { corsOrigin } = require('./middleware/corsOrigin');
const { authenticateHttp, authenticateAdmin, authenticateTenant } = require('./middleware/auth');
const authenticateOperator = require('./middleware/authenticateOperator');
const { chatApiLimiter, adminLimiter }        = require('./middleware/rateLimiter');
const tenantRoutes       = require('./routes/tenants');
const accountRoutes      = require('./routes/account');
const conversationRoutes = require('./routes/conversations');
const messageRoutes      = require('./routes/messages');
const groupRoutes        = require('./routes/groups');
const messageEditRoutes  = require('./routes/message-edit');
const blockRoutes        = require('./routes/blocks');
const uploadRoutes       = require('./routes/upload');
const userRoutes         = require('./routes/users');
const adminAuthRoutes    = require('./routes/adminAuth');
const adminDashboardRoutes = require('./routes/adminDashboard');
const { initSocket }     = require('./socket');
const { startWebhookWorker, stopWebhookWorker } = require('./webhooks');

// ─── Process-level error boundaries ──────────────────────────────────────────
process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'Unhandled promise rejection');
});

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception — shutting down');
  process.exit(1);
});

// ─── Express ──────────────────────────────────────────────────────────────────
const app    = express();
const server = http.createServer(app);

app.use(pinoHttp({
  logger,
  // Suppress request logs for health checks — they'd flood the log stream
  autoLogging: { ignore: (req) => req.url === '/health' },
  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  serializers: {
    req(req) {
      return { method: req.method, url: req.url, id: req.id };
    },
  },
}));

app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(express.json({ limit: '64kb' }));

// Serve locally-stored upload files.  The path is {tenantApiKey}/{uuid}{ext} so
// each tenant's files are namespaced and UUIDs make individual URLs unguessable.
const uploadsDir = config.upload.localDir;
fs.mkdirSync(uploadsDir, { recursive: true });
app.use('/uploads', express.static(uploadsDir));

// ─── API docs ─────────────────────────────────────────────────────────────────
// When running as a compiled Bun binary the build script sets this global to
// carry embedded static assets. It is always null under Node.js.
const embedded    = global.__relayEmbedded || null;
const openapiPath = path.join(__dirname, '..', 'docs', 'openapi.yaml');
const sdkPath     = path.join(__dirname, '..', 'sdk', 'relay-client.js');

app.get('/openapi.yaml', (_req, res) => {
  res.setHeader('Content-Type', 'application/yaml');
  if (embedded) return res.send(embedded.openapiYaml);
  res.sendFile(openapiPath);
});

app.get('/sdk/relay-client.js', (_req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  if (embedded) return res.send(embedded.sdkJs);
  res.sendFile(sdkPath);
});

app.get('/docs', (_req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Relay API Docs</title>
  <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  <style>
    body { margin: 0; }
    .topbar { display: none; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    SwaggerUIBundle({
      url: '/openapi.yaml',
      dom_id: '#swagger-ui',
      presets: [SwaggerUIBundle.presets.apis, SwaggerUIBundle.SwaggerUIStandalonePreset],
      layout: 'BaseLayout',
      deepLinking: true,
      defaultModelsExpandDepth: 1,
      defaultModelExpandDepth: 2,
    });
  </script>
</body>
</html>`);
});

// ─── Health ───────────────────────────────────────────────────────────────────
app.get('/health', async (_req, res) => {
  const checks = {};
  let degraded = false;

  // MongoDB ping
  const t0mongo = Date.now();
  try {
    await mongoose.connection.db.admin().ping();
    checks.mongodb = { status: 'ok', responseTimeMs: Date.now() - t0mongo };
  } catch (err) {
    checks.mongodb = { status: 'error', responseTimeMs: Date.now() - t0mongo, error: err.message };
    degraded = true;
  }

  // Redis / Valkey ping (only when enabled)
  if (redis.isEnabled()) {
    const t0redis = Date.now();
    try {
      await redis.getPub().ping();
      checks.redis = { status: 'ok', responseTimeMs: Date.now() - t0redis };
    } catch (err) {
      checks.redis = { status: 'error', responseTimeMs: Date.now() - t0redis, error: err.message };
      degraded = true;
    }
  } else {
    checks.redis = { status: 'disabled' };
  }

  res.status(degraded ? 503 : 200).json({
    status:    degraded ? 'degraded' : 'ok',
    service:   'relay',
    timestamp: new Date().toISOString(),
    checks,
  });
});

// ─── Request log enrichment ───────────────────────────────────────────────────
// Binds tenantId + userId into req.log after auth middleware sets req.tenant/req.user.
// Routes then call req.log.error({ err }, msg) and get context automatically.
function enrichReqLog(req, _res, next) {
  const ctx = {};
  if (req.tenant) ctx.tenantId = req.tenant.apiKey;
  if (req.user)   ctx.userId   = String(req.user.id);
  if (Object.keys(ctx).length) req.log = req.log.child(ctx);
  next();
}

// ─── Operator dashboard ───────────────────────────────────────────────────────
const adminDir = path.join(__dirname, '..', 'admin');
if (embedded) {
  const serveAdmin = (_, res) => res.setHeader('Content-Type', 'text/html; charset=utf-8').send(embedded.adminHtml);
  app.get('/admin',            serveAdmin);
  app.get('/admin/',           serveAdmin);
  app.get('/admin/index.html', serveAdmin);
} else if (fs.existsSync(adminDir)) {
  app.use('/admin', express.static(adminDir));
}
app.use('/admin/api/auth', adminLimiter, adminAuthRoutes);
app.use('/admin/api',      adminLimiter, authenticateOperator, adminDashboardRoutes);

// ─── Tenant management (admin only) ──────────────────────────────────────────
app.use('/v1/tenants', adminLimiter, authenticateAdmin, tenantRoutes);

// ─── Tenant self-service (apiKey + apiSecret — no admin key needed) ───────────
app.use('/v1/account', adminLimiter, authenticateTenant, accountRoutes);

// ─── Chat API (tenant + user auth required) ───────────────────────────────────
app.use('/v1/conversations', chatApiLimiter, authenticateHttp, enrichReqLog, conversationRoutes);
app.use('/v1/conversations', chatApiLimiter, authenticateHttp, enrichReqLog, messageRoutes);
app.use('/v1/groups',        chatApiLimiter, authenticateHttp, enrichReqLog, groupRoutes);
app.use('/v1/messages',      chatApiLimiter, authenticateHttp, enrichReqLog, messageEditRoutes);
app.use('/v1/blocks',        chatApiLimiter, authenticateHttp, enrichReqLog, blockRoutes);
app.use('/v1/upload',        chatApiLimiter, authenticateHttp, enrichReqLog, uploadRoutes);
app.use('/v1/users',         chatApiLimiter, authenticateHttp, enrichReqLog, userRoutes);

// ─── 404 ──────────────────────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ error: 'Not found.', code: CODES.NOT_FOUND }));

// ─── Global error handler ─────────────────────────────────────────────────────
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body too large.', code: CODES.PAYLOAD_TOO_LARGE });
  }
  if (err.status === 400 && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON in request body.', code: CODES.INVALID_JSON });
  }
  if (err.name === 'CastError') {
    return res.status(400).json({ error: 'Invalid ID format.', code: CODES.INVALID_ID });
  }
  req.log.error({ err }, 'Unhandled Express error');
  res.status(500).json({ error: 'Internal server error.', code: CODES.INTERNAL_ERROR });
});

// ─── Start ────────────────────────────────────────────────────────────────────
async function start() {
  try {
    await mongoose.connect(config.mongoUri);
    logger.info('MongoDB connected');

    await redis.connect();

    const io = new Server(server, {
      cors: { origin: corsOrigin, methods: ['GET', 'POST'], credentials: true },
    });

    if (redis.isEnabled()) {
      const { createAdapter } = require('@socket.io/redis-adapter');
      io.adapter(createAdapter(redis.getPub(), redis.getSub()));
      logger.info('Socket.io Redis/Valkey adapter configured');
    }

    await initSocket(io);

    startWebhookWorker();

    server.listen(config.port, () => {
      logger.info({ port: config.port, mode: redis.isEnabled() ? 'redis' : 'single-process' }, 'Relay started');
    });
  } catch (err) {
    logger.fatal({ err }, 'Startup failed');
    process.exit(1);
  }
}

process.on('SIGTERM', async () => {
  logger.info('SIGTERM received — shutting down');
  stopWebhookWorker();
  server.close(async () => {
    await Promise.all([mongoose.disconnect(), redis.disconnect()]);
    process.exit(0);
  });
});

if (require.main === module) {
  start();
}

module.exports = { app, server, start };
