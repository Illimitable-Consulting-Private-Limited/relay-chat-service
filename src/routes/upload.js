const express = require('express');
const multer  = require('multer');
const { getDriver } = require('../storage');
const config  = require('../config');
const { CODES } = require('../errors');

const router = express.Router();

// Allowed MIME types — images and common document formats
const ALLOWED_MIME = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml', 'image/avif',
  'application/pdf',
  'text/plain',
  'application/zip',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: config.upload.maxFileSizeBytes, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME.has(file.mimetype)) {
      cb(null, true);
    } else {
      const err = new Error(`Unsupported file type "${file.mimetype}". Allowed: images, PDF, plain text, ZIP, Word, Excel.`);
      err.code = 'UNSUPPORTED_TYPE';
      cb(err);
    }
  },
});

/**
 * POST /v1/upload
 * Upload a file attachment.
 * Body: multipart/form-data with a single field named "file".
 *
 * Returns: { attachment: { url, key, name, size, mimeType } }
 *
 * The returned url is ready to embed in a message:send payload.
 */
router.post('/', (req, res, next) => {
  upload.single('file')(req, res, async (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        const mb = Math.round(config.upload.maxFileSizeBytes / 1024 / 1024);
        return res.status(413).json({
          error: `File too large. Maximum allowed size is ${mb} MB.`,
          code:  CODES.PAYLOAD_TOO_LARGE,
        });
      }
      if (err.code === 'UNSUPPORTED_TYPE') {
        return res.status(400).json({ error: err.message, code: CODES.VALIDATION_ERROR });
      }
      return next(err);
    }

    if (!req.file) {
      return res.status(400).json({
        error: 'No file provided. Send a multipart/form-data request with a "file" field.',
        code:  CODES.VALIDATION_ERROR,
      });
    }

    let driver;
    try {
      driver = getDriver(req.tenant);
    } catch (cfgErr) {
      return res.status(500).json({ error: cfgErr.message, code: CODES.INTERNAL_ERROR });
    }

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    try {
      const attachment = await driver.upload({
        buffer:       req.file.buffer,
        originalname: req.file.originalname,
        mimetype:     req.file.mimetype,
        tenantId:     req.tenant.apiKey,
        size:         req.file.size,
        baseUrl,
      });
      res.status(201).json({ attachment });
    } catch (uploadErr) {
      req.log.error({ err: uploadErr }, 'POST /upload failed');
      res.status(500).json({ error: 'Upload failed.', code: CODES.INTERNAL_ERROR });
    }
  });
});

module.exports = router;
