const mongoose = require('mongoose');

/**
 * WebhookDelivery
 * Persistent job queue for outbound webhook HTTP calls.
 * One document per delivery attempt batch (retries update the same document).
 *
 * Status lifecycle:
 *   pending → processing → delivered (success)
 *                        → pending   (retry scheduled)
 *                        → failed    (max attempts exhausted)
 *
 * The worker atomically claims pending deliveries via findOneAndUpdate to
 * prevent duplicate delivery across multiple Relay processes.
 */
const WebhookDeliverySchema = new mongoose.Schema({
  tenantId:      { type: String, required: true },
  webhookUrl:    { type: String, required: true },
  webhookSecret: { type: String, required: true },
  event:         { type: String, required: true },
  payload:       { type: mongoose.Schema.Types.Mixed, required: true },
  status: {
    type:    String,
    enum:    ['pending', 'processing', 'delivered', 'failed'],
    default: 'pending',
  },
  attempts:      { type: Number, default: 0 },
  maxAttempts:   { type: Number, default: 5 },
  nextAttemptAt: { type: Date,   default: Date.now },
  lastError:     { type: String, default: null },
  deliveredAt:   { type: Date,   default: null },
}, { timestamps: true });

// Worker poll: find the next due delivery
WebhookDeliverySchema.index({ status: 1, nextAttemptAt: 1 });

// Admin/tenant query: see failed deliveries for a tenant
WebhookDeliverySchema.index({ tenantId: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('WebhookDelivery', WebhookDeliverySchema);
