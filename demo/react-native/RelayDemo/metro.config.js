const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
// Three directories up lands at the relay-chat-service repo root,
// which contains sdk/relay-client.js that the app imports directly.
const repoRoot = path.resolve(projectRoot, '../../..');

const config = getDefaultConfig(projectRoot);

// Allow Metro to bundle files from outside the project directory.
config.watchFolders = [...(config.watchFolders || []), repoRoot];

module.exports = config;
