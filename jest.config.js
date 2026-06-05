module.exports = {
  testEnvironment: 'node',
  testTimeout:     15000,
  setupFiles:      ['./test/env-setup.js'],
  forceExit:       true,
  testMatch:       ['**/test/**/*.test.js'],
  verbose:         true,
};
