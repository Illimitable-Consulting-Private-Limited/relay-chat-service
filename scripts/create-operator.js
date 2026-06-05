#!/usr/bin/env node
'use strict';
/**
 * Usage: node scripts/create-operator.js <email> <name> <password>
 *
 * Seeds the first (or any subsequent) Relay operator account.
 * Run this once after deployment to create your initial login.
 *
 * Example:
 *   node scripts/create-operator.js admin@example.com "Alice Admin" "s3cr3tP@ss!"
 */

require('dotenv').config();
const mongoose = require('mongoose');
const Operator = require('../src/models/Operator');

const [,, email, name, password] = process.argv;

if (!email || !name || !password) {
  console.error('Usage: node scripts/create-operator.js <email> <name> <password>');
  process.exit(1);
}

if (password.length < 12) {
  console.error('Password must be at least 12 characters.');
  process.exit(1);
}

const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/relay';

(async () => {
  try {
    await mongoose.connect(mongoUri);

    const existing = await Operator.findOne({ email: email.toLowerCase().trim() });
    if (existing) {
      console.error(`Operator with email "${email}" already exists.`);
      process.exit(1);
    }

    const op = await Operator.register({ email, name, password });
    console.log(`Operator created successfully.`);
    console.log(`  ID:    ${op._id}`);
    console.log(`  Email: ${op.email}`);
    console.log(`  Name:  ${op.name}`);
  } catch (err) {
    console.error('Failed to create operator:', err.message);
    process.exit(1);
  } finally {
    await mongoose.disconnect();
  }
})();
