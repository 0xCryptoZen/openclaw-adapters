/**
 * PM2 Ecosystem Configuration
 * 管理四个 provider 的进程
 *
 * 启动所有：  pm2 start ecosystem.config.js
 * 启动单个：  pm2 start ecosystem.config.js --only claude-adapter
 * 日志：      pm2 logs
 * 监控：      pm2 monit
 */

const BASE = {
  script: './server.js',
  cwd: './',
  instances: 1,
  exec_mode: 'fork',
  watch: false,
  max_restarts: 10,
  min_uptime: '10s',
  max_memory_restart: '500M',
  autorestart: true,
  kill_timeout: 5000,
  log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
  merge_logs: true,
};

module.exports = {
  apps: [
    {
      ...BASE,
      name: 'claude-adapter',
      error_file: './logs/claude-error.log',
      out_file: './logs/claude-out.log',
      env: {
        NODE_ENV: 'production',
        PROVIDER: 'claude',
        WS_PORT: 8080,
        WS_HOST: '127.0.0.1',
        AUDIT_LOG_PATH: './logs',
        MAX_SESSIONS: 10,
      },
    },
    {
      ...BASE,
      name: 'opencode-adapter',
      error_file: './logs/opencode-error.log',
      out_file: './logs/opencode-out.log',
      env: {
        NODE_ENV: 'production',
        PROVIDER: 'opencode',
        WS_PORT: 8081,
        WS_HOST: '127.0.0.1',
        AUDIT_LOG_PATH: './logs',
        MAX_SESSIONS: 10,
      },
    },
    {
      ...BASE,
      name: 'codex-adapter',
      error_file: './logs/codex-error.log',
      out_file: './logs/codex-out.log',
      env: {
        NODE_ENV: 'production',
        PROVIDER: 'codex',
        WS_PORT: 8082,
        WS_HOST: '127.0.0.1',
        AUDIT_LOG_PATH: './logs',
        MAX_SESSIONS: 10,
      },
    },
    {
      ...BASE,
      name: 'gemini-adapter',
      error_file: './logs/gemini-error.log',
      out_file: './logs/gemini-out.log',
      env: {
        NODE_ENV: 'production',
        PROVIDER: 'gemini',
        WS_PORT: 8083,
        WS_HOST: '127.0.0.1',
        AUDIT_LOG_PATH: './logs',
        MAX_SESSIONS: 10,
      },
    },
  ],
};
