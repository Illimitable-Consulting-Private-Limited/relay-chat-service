'use strict';
const mongoose = require('mongoose');
const bcrypt   = require('bcryptjs');

const OperatorSchema = new mongoose.Schema({
  email:        { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
  name:         { type: String, required: true, trim: true, maxlength: 200 },
  passwordHash: { type: String, required: true },
  lastLoginAt:  { type: Date },
}, { timestamps: { createdAt: 'createdAt', updatedAt: false } });

OperatorSchema.methods.verifyPassword = function(plaintext) {
  return bcrypt.compare(plaintext, this.passwordHash);
};

// Hashes a plaintext password and saves a new Operator document.
OperatorSchema.statics.register = async function({ email, name, password }) {
  const passwordHash = await bcrypt.hash(password, 12);
  const op = new this({ email: email.toLowerCase().trim(), name: name.trim(), passwordHash });
  return op.save();
};

module.exports = mongoose.model('Operator', OperatorSchema);
