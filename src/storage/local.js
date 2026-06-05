const path = require('path');
const fs   = require('fs');
const { v4: uuidv4 } = require('uuid');
const config = require('../config');

/**
 * Local filesystem storage driver.
 *
 * Files are stored at:   {localDir}/{tenantId}/{uuid}{ext}
 * Served publicly via:   {baseUrl}/uploads/{tenantId}/{uuid}{ext}
 *
 * The UUID (122 bits of entropy) makes URLs unguessable even though the
 * tenantId (apiKey) prefix appears in the path.
 */
async function upload({ buffer, originalname, mimetype, tenantId, size, baseUrl }) {
  const ext  = path.extname(originalname).toLowerCase().slice(0, 10);
  const key  = `${tenantId}/${uuidv4()}${ext}`;
  const dest = path.join(config.upload.localDir, key);

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buffer);

  const url = `${baseUrl}/uploads/${key}`;
  return { url, key, name: originalname, size, mimeType: mimetype };
}

module.exports = { upload };
