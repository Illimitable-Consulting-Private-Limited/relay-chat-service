const { Types } = require('mongoose');
const { CODES }  = require('../errors');

// ─── Text sanitisation ────────────────────────────────────────────────────────
// Strips null bytes and C0/C1 control characters.
// Preserves \t (0x09), \n (0x0A), \r (0x0D) — legitimate message whitespace.
function sanitizeText(str) {
  if (typeof str !== 'string') return str;
  // eslint-disable-next-line no-control-regex
  return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\x80-\x9F]/g, '');
}

// ─── Schema validation core ───────────────────────────────────────────────────
// Rule shape per field:
//   type:         'string' | 'boolean' | 'array' | 'numeric' | 'isoDate'
//   required:     boolean
//   notBlank:     boolean  (string: non-empty after trim)
//   minLength:    number   (string)
//   maxLength:    number   (string)
//   min / max:    number   (numeric)
//   minItems:     number   (array)
//   maxItems:     number   (array)
//   itemType:     'string' (array element type)
//   maxItemLength:number   (array string element max length)

function checkFields(data, schema) {
  const errors = [];

  for (const [field, rules] of Object.entries(schema)) {
    const value  = data[field];
    const absent = value === undefined || value === null;

    if (rules.required && absent) { errors.push(`${field} is required.`); continue; }
    if (absent) continue;

    switch (rules.type) {
      case 'string': {
        if (typeof value !== 'string') { errors.push(`${field} must be a string.`); break; }
        if (rules.notBlank && !value.trim()) { errors.push(`${field} must not be blank.`); break; }
        if (rules.minLength !== undefined && value.length < rules.minLength)
          errors.push(`${field} must be at least ${rules.minLength} characters.`);
        if (rules.maxLength !== undefined && value.length > rules.maxLength)
          errors.push(`${field} must not exceed ${rules.maxLength} characters.`);
        break;
      }
      case 'boolean': {
        if (typeof value !== 'boolean') errors.push(`${field} must be a boolean.`);
        break;
      }
      case 'array': {
        if (!Array.isArray(value)) { errors.push(`${field} must be an array.`); break; }
        if (rules.minItems !== undefined && value.length < rules.minItems)
          errors.push(`${field} must have at least ${rules.minItems} item(s).`);
        if (rules.maxItems !== undefined && value.length > rules.maxItems)
          errors.push(`${field} must have at most ${rules.maxItems} items.`);
        if (rules.itemType === 'string') {
          // Only check first 10 items to avoid O(n) abuse via giant arrays
          for (let i = 0; i < Math.min(value.length, 10); i++) {
            if (typeof value[i] !== 'string') {
              errors.push(`${field}[${i}] must be a string.`);
            } else if (rules.maxItemLength !== undefined && value[i].length > rules.maxItemLength) {
              errors.push(`${field}[${i}] must not exceed ${rules.maxItemLength} characters.`);
            }
          }
        }
        break;
      }
      case 'numeric': {
        const num = Number(value);
        if (!Number.isFinite(num) || !Number.isInteger(num)) {
          errors.push(`${field} must be an integer.`); break;
        }
        if (rules.min !== undefined && num < rules.min)
          errors.push(`${field} must be at least ${rules.min}.`);
        if (rules.max !== undefined && num > rules.max)
          errors.push(`${field} must be at most ${rules.max}.`);
        break;
      }
      case 'isoDate': {
        if (isNaN(Date.parse(String(value)))) errors.push(`${field} must be a valid ISO date.`);
        break;
      }
    }

    if (errors.length >= 5) break; // cap early to resist error-flooding abuse
  }

  return errors;
}

// ─── Express middleware ───────────────────────────────────────────────────────

// validate(bodySchema[, querySchema])
// Validates req.body against bodySchema and optionally req.query against querySchema.
function validate(bodySchema, querySchema) {
  return (req, res, next) => {
    const errors = [
      ...checkFields(req.body  || {}, bodySchema  || {}),
      ...(querySchema ? checkFields(req.query || {}, querySchema) : []),
    ];
    if (errors.length > 0) {
      return res.status(400).json({ error: errors[0], code: CODES.VALIDATION_ERROR, details: errors });
    }
    next();
  };
}

// validateObjectId([param])
// Rejects requests where req.params[param] is not a valid MongoDB ObjectId.
function validateObjectId(param = 'id') {
  return (req, res, next) => {
    if (!Types.ObjectId.isValid(req.params[param])) {
      return res.status(400).json({ error: 'Invalid ID format.', code: CODES.INVALID_ID });
    }
    next();
  };
}

// ─── Socket.io helper ─────────────────────────────────────────────────────────

// Returns { valid: boolean, error: string | null }
function validatePayload(payload, schema) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { valid: false, error: 'Payload must be an object.' };
  }
  const errors = checkFields(payload, schema);
  return errors.length > 0
    ? { valid: false, error: errors[0] }
    : { valid: true,  error: null };
}

module.exports = { sanitizeText, validate, validateObjectId, validatePayload };
