// Relay error code registry.
//
// REST responses:   { error: string, code: string, details?: any }
// Socket events:    { event: string, code: string, message: string }

const CODES = {
  // ── Auth ─────────────────────────────────────────────────────────────────────
  MISSING_API_KEY:   'MISSING_API_KEY',
  MISSING_TOKEN:     'MISSING_TOKEN',
  INVALID_API_KEY:   'INVALID_API_KEY',
  INVALID_TOKEN:     'INVALID_TOKEN',
  INVALID_ADMIN_KEY: 'INVALID_ADMIN_KEY',

  // ── Validation ────────────────────────────────────────────────────────────────
  VALIDATION_ERROR:  'VALIDATION_ERROR',
  INVALID_ID:        'INVALID_ID',
  INVALID_JSON:      'INVALID_JSON',
  INVALID_PAYLOAD:   'INVALID_PAYLOAD',
  INVALID_REQUEST:   'INVALID_REQUEST',

  // ── Resources ─────────────────────────────────────────────────────────────────
  NOT_FOUND:         'NOT_FOUND',
  FORBIDDEN:         'FORBIDDEN',

  // ── Rate / capacity ───────────────────────────────────────────────────────────
  RATE_LIMITED:        'RATE_LIMITED',
  CONNECTION_LIMIT:    'CONNECTION_LIMIT',
  ORIGIN_NOT_ALLOWED:  'ORIGIN_NOT_ALLOWED',

  // ── Server ────────────────────────────────────────────────────────────────────
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  INTERNAL_ERROR:    'INTERNAL_ERROR',
};

// REST error response body builder.
function restError(code, message, details) {
  const body = { error: message, code };
  if (details !== undefined) body.details = details;
  return body;
}

module.exports = { CODES, restError };
