# ── Stage 1: install production dependencies ──────────────────────────────────
FROM node:18-alpine AS deps

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ── Stage 2: runtime image ────────────────────────────────────────────────────
FROM node:18-alpine

# Non-root user
RUN addgroup -S relay && adduser -S relay -G relay

WORKDIR /app

# Production deps from stage 1
COPY --from=deps /app/node_modules ./node_modules

# Application source
COPY src/        ./src/
COPY sdk/        ./sdk/
COPY admin/      ./admin/
COPY scripts/    ./scripts/
COPY package.json ./

# Uploads directory — override location with UPLOAD_LOCAL_DIR if needed
RUN mkdir -p uploads && chown -R relay:relay /app

USER relay

EXPOSE 3001

# wget is available on alpine without extra packages
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://localhost:3001/health || exit 1

CMD ["node", "src/server.js"]
