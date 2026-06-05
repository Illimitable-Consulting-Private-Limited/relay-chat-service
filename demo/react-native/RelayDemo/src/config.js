// ── Relay Demo Configuration ───────────────────────────────────────────────────
//
// Set the three constants below before running the app.
//
// Target              RELAY_URL / TOKEN_SERVER_URL
// ──────────────────  ──────────────────────────────────────────────────────────
// iOS Simulator       http://localhost:3000  /  http://localhost:4000
// Android Emulator    http://10.0.2.2:3000   /  http://10.0.2.2:4000
//                     (Android maps 10.0.2.2 → host machine; localhost won't work)
// Physical device     Use ngrok HTTPS URLs — see README for ngrok setup.
//                     ngrok start --all  (with both relay and token-server tunnels)
//
// RELAY_API_KEY: copy apiKey from your Relay tenant record.
// Token server must be running: RELAY_API_SECRET=<secret> node demo/token-server.js

export const RELAY_URL        = 'http://localhost:3000';
export const RELAY_API_KEY    = 'your-tenant-api-key';
export const TOKEN_SERVER_URL = 'http://localhost:4000';

export const DEMO_USERS = [
  { id: 'u-alice', name: 'Alice' },
  { id: 'u-bob',   name: 'Bob'   },
  { id: 'u-carol', name: 'Carol'  },
];

export function userDisplayName(userId) {
  return DEMO_USERS.find((u) => u.id === userId)?.name ?? userId;
}
