const config      = require('../config');
const localDriver = require('./local');

/**
 * Returns the appropriate storage driver for a tenant.
 *
 * Resolution order for S3 config values:
 *   1. Tenant-specific value (set via POST /v1/account/storage)
 *   2. Global env-var default (S3_BUCKET, S3_REGION, etc.)
 *
 * This lets operators pre-configure a shared S3 bucket for all tenants while
 * still allowing tenants to bring their own bucket.
 */
function getDriver(tenant) {
  const backend = tenant?.storage?.backend || 'local';

  if (backend === 's3') {
    const s3Config = {
      s3Bucket:          tenant.storage.s3Bucket          || config.upload.s3Bucket,
      s3Region:          tenant.storage.s3Region          || config.upload.s3Region,
      s3Endpoint:        tenant.storage.s3Endpoint        || config.upload.s3Endpoint,
      s3AccessKeyId:     tenant.storage.s3AccessKeyId     || config.upload.s3AccessKeyId,
      s3SecretAccessKey: tenant.storage.s3SecretAccessKey || config.upload.s3SecretAccessKey,
      s3PublicUrlPrefix: tenant.storage.s3PublicUrlPrefix || config.upload.s3PublicUrlPrefix,
    };

    if (!s3Config.s3Bucket || !s3Config.s3AccessKeyId || !s3Config.s3SecretAccessKey) {
      throw new Error('S3 storage is configured but s3Bucket, s3AccessKeyId, or s3SecretAccessKey is missing.');
    }

    const s3Driver = require('./s3');
    return {
      upload: (opts) => s3Driver.upload({ ...opts, s3Config }),
    };
  }

  return localDriver;
}

module.exports = { getDriver };
