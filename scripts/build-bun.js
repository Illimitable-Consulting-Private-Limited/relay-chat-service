#!/usr/bin/env node
'use strict';

/**
 * Build a self-contained Relay binary using Bun's compile feature.
 *
 * Usage:
 *   node scripts/build-bun.js                # current platform
 *   node scripts/build-bun.js linux-x64      # cross-compile
 *   node scripts/build-bun.js linux-arm64
 *   node scripts/build-bun.js darwin-arm64
 *   node scripts/build-bun.js darwin-x64
 *   node scripts/build-bun.js windows-x64
 *
 * The binary is written to dist/relay (or dist/relay-<platform>).
 * It embeds admin/index.html and docs/openapi.yaml so no source files
 * need to be shipped alongside it.
 *
 * Runtime requirements for the binary user:
 *   - MongoDB (MONGODB_URI)
 *   - RELAY_ADMIN_KEY, OPERATOR_JWT_SECRET (required in production)
 *   - Redis is optional (leave REDIS_URL unset for single-process mode)
 *   - Uploads default to ./uploads/ next to the binary; override with UPLOAD_LOCAL_DIR
 *   - A .env file in the working directory is loaded automatically if present
 */

const fs           = require('fs');
const path         = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');

// ── Validate prerequisites ────────────────────────────────────────────────────

try {
  execSync('bun --version', { stdio: 'pipe' });
} catch {
  console.error('Error: bun is not installed or not on PATH.');
  console.error('Install it from https://bun.sh and try again.');
  process.exit(1);
}

// ── Read static assets to embed ───────────────────────────────────────────────

const adminHtml   = fs.readFileSync(path.join(root, 'admin', 'index.html'),      'utf8');
const openapiYaml = fs.readFileSync(path.join(root, 'docs',  'openapi.yaml'),     'utf8');
const sdkJs       = fs.readFileSync(path.join(root, 'sdk',   'relay-client.js'),  'utf8');

// ── Resolve output path ───────────────────────────────────────────────────────

const platform = process.argv[2] || null;
const outName  = platform ? `relay-${platform}` : 'relay';
const outfile  = path.join(root, 'dist', outName);
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });

// ── Generate ephemeral Bun entry point ────────────────────────────────────────
//
// JSON.stringify produces a valid JS string literal — no manual escaping needed.
// This file is deleted after the build whether it succeeds or fails.

const entryPath = path.join(root, 'src', '_bun_entry.js');

const entry = `'use strict';
const path = require('path');

// Default upload directory to ./uploads/ next to the binary.
// Users can override by setting UPLOAD_LOCAL_DIR in their environment or .env.
if (!process.env.UPLOAD_LOCAL_DIR) {
  process.env.UPLOAD_LOCAL_DIR = path.join(path.dirname(process.execPath), 'uploads');
}

// Embed static assets that are served from the filesystem in normal Node.js mode.
// server.js checks global.__relayEmbedded and skips all fs-based static serving
// when this is set.
global.__relayEmbedded = {
  adminHtml:   ${JSON.stringify(adminHtml)},
  openapiYaml: ${JSON.stringify(openapiYaml)},
  sdkJs:       ${JSON.stringify(sdkJs)},
};

const { start } = require('./server.js');
start();
`;

fs.writeFileSync(entryPath, entry, 'utf8');
console.log('Generated src/_bun_entry.js');

// ── Compile ───────────────────────────────────────────────────────────────────

const targetFlag = platform ? `--target=bun-${platform}` : '';
const cmd = ['bun', 'build', '--compile', targetFlag, entryPath, '--outfile', outfile]
  .filter(Boolean)
  .join(' ');

console.log(`Running: ${cmd}\n`);

let exitCode = 0;
try {
  execSync(cmd, { stdio: 'inherit', cwd: root });

  const sizeMb = (fs.statSync(outfile).size / 1024 / 1024).toFixed(1);
  console.log(`\nBinary: ${outfile} (${sizeMb} MB)`);
  console.log('\nQuick start:');
  console.log(`  MONGODB_URI=mongodb://localhost:27017/relay \\`);
  console.log(`  RELAY_ADMIN_KEY=changeme \\`);
  console.log(`  OPERATOR_JWT_SECRET=changeme \\`);
  console.log(`  ${outfile}`);
} catch {
  console.error('\nBuild failed.');
  exitCode = 1;
} finally {
  fs.unlinkSync(entryPath);
  console.log('\nCleaned up src/_bun_entry.js');
}

process.exit(exitCode);
