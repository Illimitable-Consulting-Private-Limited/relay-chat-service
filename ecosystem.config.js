// PM2 process configuration for Relay.
//
//   pm2 start ecosystem.config.js
//
// This is primarily an operational safety net for long-lived deployments.
// Even with no application-level leaks, a long-running process can accumulate
// RSS that the runtime never returns to the OS (glibc malloc-arena
// fragmentation on Node; JavaScriptCore's lazy reclaim when running the Bun
// binary). `max_memory_restart` caps that by restarting the process if RSS
// crosses the threshold — a graceful backstop, not a substitute for fixing
// real leaks.

module.exports = {
  apps: [
    {
      name:   'relay',
      script: 'src/server.js',

      // Restart if resident memory crosses this threshold. Tune to your host;
      // 800M suits a small/medium single-tenant deployment.
      max_memory_restart: '800M',

      // Single instance by default. Relay is horizontally scalable across
      // processes ONLY when REDIS_URL is set (Socket.IO Redis adapter). To run
      // a cluster, set REDIS_URL and change to instances: 'max', exec_mode: 'cluster'.
      instances: 1,
      exec_mode: 'fork',

      env: {
        NODE_ENV: 'production',
        // Cap glibc malloc arenas to reduce RSS fragmentation on Node.
        // (No effect on the Bun binary, which uses JavaScriptCore.)
        MALLOC_ARENA_MAX: '2',
      },
    },
  ],
};
