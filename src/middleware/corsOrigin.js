const CACHE_TTL_MS = 5 * 60 * 1000;

// origin -> { allowed: boolean, expiresAt: number }
const cache = new Map();

function bustOrigins(origins = []) {
  for (const o of origins) cache.delete(o);
}

function clearCache() {
  cache.clear();
}

/**
 * Normalise and validate an array of origin strings.
 * Each entry is parsed with URL() and reduced to scheme://host[:port].
 * Returns { normalized: string[], error: null } on success,
 * or { normalized: null, error: string } on the first invalid entry.
 */
function normalizeOrigins(origins) {
  const normalized = [];
  for (let i = 0; i < origins.length; i++) {
    try {
      const u = new URL(String(origins[i]).trim());
      if (!['http:', 'https:'].includes(u.protocol)) {
        return { normalized: null, error: `allowedOrigins[${i}] must be an http or https URL.` };
      }
      normalized.push(u.origin); // scheme://host[:port], no path
    } catch {
      return { normalized: null, error: `allowedOrigins[${i}] is not a valid URL.` };
    }
  }
  return { normalized: [...new Set(normalized)], error: null };
}

async function isOriginAllowed(origin) {
  // Static list from CORS_ORIGINS env var always wins (backwards compat)
  const { corsOrigins } = require('../config');
  if (corsOrigins.includes(origin)) return true;

  // Cache hit
  const cached = cache.get(origin);
  if (cached && cached.expiresAt > Date.now()) return cached.allowed;

  // DB lookup — any active tenant that registered this origin
  const Tenant = require('../models/Tenant');
  const exists = await Tenant.exists({ active: true, allowedOrigins: origin });
  const allowed = Boolean(exists);
  cache.set(origin, { allowed, expiresAt: Date.now() + CACHE_TTL_MS });
  return allowed;
}

/**
 * cors-package–compatible origin callback.
 * Passes true (allow) or false (block) to the callback.
 * null/undefined origin = non-browser request → always allowed.
 */
function corsOrigin(origin, callback) {
  if (!origin) return callback(null, true);
  isOriginAllowed(origin)
    .then((allowed) => callback(null, allowed))
    .catch(() => callback(null, false));
}

module.exports = { corsOrigin, bustOrigins, normalizeOrigins, clearCache };
