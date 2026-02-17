/**
 * OpenClaw Adapters - Server entry point
 * Usage:
 *   PROVIDER=claude node server.js
 *   PROVIDER=codex node server.js
 *   PROVIDER=gemini node server.js
 *   PROVIDER=opencode node server.js
 */

const { createAdapter } = require('./dist/index.js');

const PROVIDER = process.env.PROVIDER || 'claude';

const PORT_MAP = {
  claude: 8080,
  opencode: 8081,
  codex: 8082,
  gemini: 8083,
};

const wsPort = parseInt(process.env.WS_PORT || '') || PORT_MAP[PROVIDER] || 8080;

const adapter = createAdapter({
  provider: PROVIDER,
  wsPort,
  wsHost: process.env.WS_HOST || '127.0.0.1',
  workingDirectory: process.env.WORKING_DIR || process.cwd(),
  auditLogPath: process.env.AUDIT_LOG_PATH || './audit-logs',
  maxSessions: parseInt(process.env.MAX_SESSIONS || '10'),
});

adapter.start().then(() => {
  console.log(`
╔═══════════════════════════════════════════╗
║     OpenClaw Adapters v1.0.0             ║
╠═══════════════════════════════════════════╣
║  Provider:   ${PROVIDER.padEnd(27)}║
║  WebSocket:  ws://localhost:${String(wsPort).padEnd(14)}║
║  Dashboard:  http://localhost:${String(wsPort + 2000).padEnd(12)}║
╚═══════════════════════════════════════════╝
  `);
}).catch((err) => {
  console.error('Failed to start adapter:', err);
  process.exit(1);
});

process.on('SIGINT', async () => {
  console.log('\nShutting down...');
  await adapter.stop();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await adapter.stop();
  process.exit(0);
});
