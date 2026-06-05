const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');

function buildClient(cfg) {
  const opts = {
    region:      cfg.s3Region || 'us-east-1',
    credentials: {
      accessKeyId:     cfg.s3AccessKeyId,
      secretAccessKey: cfg.s3SecretAccessKey,
    },
  };
  if (cfg.s3Endpoint) {
    opts.endpoint       = cfg.s3Endpoint;
    opts.forcePathStyle = true; // required for MinIO, Cloudflare R2, etc.
  }
  return new S3Client(opts);
}

function buildPublicUrl(cfg, key) {
  if (cfg.s3PublicUrlPrefix) {
    return `${cfg.s3PublicUrlPrefix.replace(/\/$/, '')}/${key}`;
  }
  if (cfg.s3Endpoint) {
    // path-style URL: endpoint/bucket/key
    return `${cfg.s3Endpoint.replace(/\/$/, '')}/${cfg.s3Bucket}/${key}`;
  }
  // Virtual-hosted S3 URL
  return `https://${cfg.s3Bucket}.s3.${cfg.s3Region || 'us-east-1'}.amazonaws.com/${key}`;
}

/**
 * S3-compatible storage driver.
 * Works with AWS S3, MinIO, Cloudflare R2, Backblaze B2, and any S3-compatible store.
 *
 * Tenant supplies: s3Bucket, s3Region, s3Endpoint (optional), s3AccessKeyId,
 * s3SecretAccessKey, s3PublicUrlPrefix (optional — for CDN domains).
 */
async function upload({ buffer, originalname, mimetype, tenantId, size, s3Config }) {
  const ext    = path.extname(originalname).toLowerCase().slice(0, 10);
  const key    = `${tenantId}/${uuidv4()}${ext}`;
  const client = buildClient(s3Config);

  await client.send(new PutObjectCommand({
    Bucket:             s3Config.s3Bucket,
    Key:                key,
    Body:               buffer,
    ContentType:        mimetype,
    ContentLength:      size,
    ContentDisposition: `inline; filename="${path.basename(originalname).replace(/"/g, '')}"`,
  }));

  const url = buildPublicUrl(s3Config, key);
  return { url, key, name: originalname, size, mimeType: mimetype };
}

module.exports = { upload };
