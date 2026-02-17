/**
 * Dashboard Server - 轻量级 HTTP 服务器提供可观测面板
 */

import { createServer, IncomingMessage, ServerResponse, Server } from 'http';
import { ActivityTracker, AdapterInfo } from './activity-tracker';

export class DashboardServer {
  private server: Server;
  private tracker: ActivityTracker;
  private getInfo: () => AdapterInfo;

  constructor(tracker: ActivityTracker, getInfo: () => AdapterInfo) {
    this.tracker = tracker;
    this.getInfo = getInfo;
    this.server = createServer((req, res) => this.handleRequest(req, res));
  }

  async start(port: number, host = '0.0.0.0'): Promise<void> {
    return new Promise((resolve) => {
      this.server.listen(port, host, () => {
        console.log(`Dashboard: http://localhost:${port}`);
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private handleRequest(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

    res.setHeader('Access-Control-Allow-Origin', '*');

    if (url.pathname === '/api/records') {
      const limit = parseInt(url.searchParams.get('limit') || '50');
      const sessionId = url.searchParams.get('sessionId') || undefined;
      const records = sessionId
        ? this.tracker.getBySession(sessionId)
        : this.tracker.getRecords(limit);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ records }));
    } else if (url.pathname === '/api/stats') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(this.tracker.getStats()));
    } else if (url.pathname === '/api/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(this.getInfo()));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DASHBOARD_HTML);
    }
  }
}

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>OpenClaw Adapter Dashboard</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: 'Courier New', 'Monaco', monospace;
    background: #0d1117; color: #c9d1d9;
    min-height: 100vh; padding: 20px;
  }
  .header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 16px 20px; background: #161b22;
    border: 1px solid #30363d; border-radius: 8px;
    margin-bottom: 16px;
  }
  .header h1 { font-size: 18px; color: #58a6ff; }
  .header-meta { display: flex; gap: 20px; font-size: 13px; color: #8b949e; }
  .header-meta span { display: flex; align-items: center; gap: 4px; }
  .status-dot {
    width: 8px; height: 8px; border-radius: 50%; display: inline-block;
  }
  .status-dot.online { background: #3fb950; }
  .status-dot.offline { background: #f85149; }

  .cards {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 12px; margin-bottom: 16px;
  }
  .card {
    background: #161b22; border: 1px solid #30363d;
    border-radius: 8px; padding: 14px 16px; text-align: center;
  }
  .card-value { font-size: 28px; font-weight: bold; color: #58a6ff; }
  .card-label { font-size: 11px; color: #8b949e; margin-top: 4px; text-transform: uppercase; }
  .card.sessions .card-value { color: #3fb950; }
  .card.errors .card-value { color: #f85149; }
  .card.inputs .card-value { color: #79c0ff; }
  .card.outputs .card-value { color: #8b949e; }

  .table-container {
    background: #161b22; border: 1px solid #30363d;
    border-radius: 8px; overflow: hidden;
  }
  .table-header {
    display: flex; justify-content: space-between; align-items: center;
    padding: 12px 16px; border-bottom: 1px solid #30363d;
  }
  .table-header h2 { font-size: 14px; color: #c9d1d9; }
  .table-header .refresh-info { font-size: 11px; color: #8b949e; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th {
    text-align: left; padding: 8px 12px;
    border-bottom: 1px solid #30363d;
    color: #8b949e; font-size: 11px; text-transform: uppercase;
    position: sticky; top: 0; background: #161b22;
  }
  td { padding: 8px 12px; border-bottom: 1px solid #21262d; }
  tr:hover td { background: #1c2129; }

  .action-badge {
    display: inline-block; padding: 2px 8px; border-radius: 12px;
    font-size: 11px; font-weight: bold;
  }
  .action-session_create { background: #1f3a5f; color: #58a6ff; }
  .action-input { background: #0d3044; color: #79c0ff; }
  .action-output { background: #1c2128; color: #8b949e; }
  .action-session_end { background: #3d2504; color: #d29922; }
  .action-error { background: #3d1014; color: #f85149; }
  .action-approval { background: #3b2e00; color: #e3b341; }

  .status-ok { color: #3fb950; }
  .status-error { color: #f85149; }
  .status-pending { color: #d29922; }

  .snippet {
    max-width: 400px; overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; color: #8b949e; font-size: 12px;
  }
  .session-id {
    font-family: monospace; color: #7ee787; font-size: 12px;
    cursor: help;
  }
  .time { color: #8b949e; font-size: 12px; white-space: nowrap; }

  .footer {
    display: flex; justify-content: space-between; align-items: center;
    padding: 12px 16px; font-size: 11px; color: #484f58;
    border-top: 1px solid #30363d;
  }
  .empty-state {
    text-align: center; padding: 40px; color: #484f58;
  }
  .empty-state p { margin-top: 8px; font-size: 13px; }

  .scroll-body { max-height: 600px; overflow-y: auto; }
  .scroll-body::-webkit-scrollbar { width: 6px; }
  .scroll-body::-webkit-scrollbar-track { background: #161b22; }
  .scroll-body::-webkit-scrollbar-thumb { background: #30363d; border-radius: 3px; }

  tr.data-row { cursor: pointer; }
  tr.data-row:hover td { background: #1c2129; }
  tr.data-row td:first-child::before {
    content: '▶'; font-size: 9px; color: #484f58; margin-right: 6px;
    display: inline-block; transition: transform 0.15s;
  }
  tr.data-row.expanded td:first-child::before { transform: rotate(90deg); color: #58a6ff; }
  tr.detail-row { display: none; }
  tr.detail-row.visible { display: table-row; }
  tr.detail-row td { padding: 0; border-bottom: 1px solid #30363d; }
  .detail-panel {
    background: #0d1117; padding: 12px 16px 14px 32px;
    border-top: 1px solid #21262d;
    display: grid; grid-template-columns: 140px 1fr; gap: 6px 12px;
    font-size: 12px;
  }
  .detail-key { color: #8b949e; font-size: 11px; text-transform: uppercase; padding-top: 1px; }
  .detail-val { color: #c9d1d9; word-break: break-all; font-family: monospace; }
  .detail-val.full-text {
    white-space: pre-wrap; max-height: 200px; overflow-y: auto;
    background: #161b22; border: 1px solid #30363d; border-radius: 4px;
    padding: 6px 8px; color: #e6edf3;
  }
  .detail-val.full-text::-webkit-scrollbar { width: 4px; }
  .detail-val.full-text::-webkit-scrollbar-thumb { background: #30363d; border-radius: 2px; }
</style>
</head>
<body>

<div class="header">
  <h1 id="adapterName">OpenClaw Adapter Dashboard</h1>
  <div class="header-meta">
    <span><span class="status-dot online" id="statusDot"></span> <span id="statusText">Online</span></span>
    <span>WS: <strong id="wsPort">-</strong></span>
    <span>Uptime: <strong id="uptime">-</strong></span>
    <span>Version: <strong id="version">-</strong></span>
  </div>
</div>

<div class="cards">
  <div class="card sessions">
    <div class="card-value" id="activeSessions">0</div>
    <div class="card-label">Active Sessions</div>
  </div>
  <div class="card">
    <div class="card-value" id="totalActions">0</div>
    <div class="card-label">Total Actions</div>
  </div>
  <div class="card inputs">
    <div class="card-value" id="inputCount">0</div>
    <div class="card-label">Inputs</div>
  </div>
  <div class="card outputs">
    <div class="card-value" id="outputCount">0</div>
    <div class="card-label">Outputs</div>
  </div>
  <div class="card errors">
    <div class="card-value" id="errorCount">0</div>
    <div class="card-label">Errors</div>
  </div>
</div>

<div class="table-container">
  <div class="table-header">
    <h2>Activity Log</h2>
    <div class="refresh-info">Auto-refresh: 5s | Last: <span id="lastUpdate">-</span></div>
  </div>
  <div class="scroll-body">
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>Time</th>
          <th>Session</th>
          <th>Action</th>
          <th>Detail</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody id="recordsBody">
        <tr><td colspan="6" class="empty-state">
          <p>Waiting for activity...</p>
          <p>Create a session via WebSocket to see records here</p>
        </td></tr>
      </tbody>
    </table>
  </div>
  <div class="footer">
    <span>OpenClaw Observability Dashboard</span>
    <span>Showing last <strong id="recordCount">0</strong> records</span>
  </div>
</div>

<script>
function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

function formatUptime(startedAt) {
  const s = Math.floor((Date.now() - startedAt) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return h + 'h ' + m + 'm';
  if (m > 0) return m + 'm ' + sec + 's';
  return sec + 's';
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function renderInfo(info) {
  document.getElementById('adapterName').textContent = info.name + ' Dashboard';
  document.title = info.name + ' Dashboard';
  document.getElementById('wsPort').textContent = info.wsPort;
  document.getElementById('version').textContent = info.version;
  document.getElementById('uptime').textContent = formatUptime(info.startedAt);
  document.getElementById('activeSessions').textContent = info.activeSessions;
}

function renderStats(stats) {
  document.getElementById('totalActions').textContent = stats.total;
  document.getElementById('inputCount').textContent = stats.byAction.input || 0;
  document.getElementById('outputCount').textContent = stats.byAction.output || 0;
  document.getElementById('errorCount').textContent = stats.byAction.error || 0;
}

function renderRecords(records) {
  const tbody = document.getElementById('recordsBody');
  document.getElementById('recordCount').textContent = records.length;

  if (records.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-state">' +
      '<p>Waiting for activity...</p>' +
      '<p>Create a session via WebSocket to see records here</p>' +
      '</td></tr>';
    return;
  }

  tbody.innerHTML = records.map(function(r) {
    var detail = r.inputSnippet || r.outputSnippet || (r.metadata ? JSON.stringify(r.metadata) : '-');
    var detailShort = detail.length > 80 ? detail.substring(0, 80) + '...' : detail;
    var sessionShort = r.sessionId ? r.sessionId.substring(0, 8) : '-';
    var rowId = 'row-' + r.id;
    var detailId = 'detail-' + r.id;
    var fullText = r.inputSnippet || r.outputSnippet || '';
    var metaStr = r.metadata ? JSON.stringify(r.metadata, null, 2) : '';

    var dataRow = '<tr class="data-row" id="' + rowId + '" onclick="toggleDetail(\'' + r.id + '\')">' +
      '<td style="color:#484f58">' + escapeHtml(r.id) + '</td>' +
      '<td class="time">' + formatTime(r.timestamp) + '</td>' +
      '<td><span class="session-id" title="' + escapeHtml(r.sessionId) + '">' + escapeHtml(sessionShort) + '</span></td>' +
      '<td><span class="action-badge action-' + r.action + '">' + r.action + '</span></td>' +
      '<td class="snippet">' + escapeHtml(detailShort) + '</td>' +
      '<td class="status-' + r.status + '">' + r.status + '</td>' +
      '</tr>';

    var detailPanel = '<div class="detail-panel">' +
      '<span class="detail-key">Session ID</span><span class="detail-val">' + escapeHtml(r.sessionId || '-') + '</span>' +
      '<span class="detail-key">Time</span><span class="detail-val">' + new Date(r.timestamp).toLocaleString('zh-CN') + '</span>' +
      '<span class="detail-key">Action</span><span class="detail-val">' + escapeHtml(r.action) + '</span>' +
      '<span class="detail-key">Status</span><span class="detail-val status-' + r.status + '">' + r.status + '</span>' +
      (fullText ? '<span class="detail-key">Detail</span><span class="detail-val full-text">' + escapeHtml(fullText) + '</span>' : '') +
      (metaStr ? '<span class="detail-key">Metadata</span><span class="detail-val full-text">' + escapeHtml(metaStr) + '</span>' : '') +
      '</div>';

    var detailRow = '<tr class="detail-row" id="' + detailId + '">' +
      '<td colspan="6">' + detailPanel + '</td>' +
      '</tr>';

    return dataRow + detailRow;
  }).join('');
}

function toggleDetail(id) {
  var row = document.getElementById('row-' + id);
  var detail = document.getElementById('detail-' + id);
  if (!row || !detail) return;
  var expanded = row.classList.toggle('expanded');
  detail.classList.toggle('visible', expanded);
}

async function refresh() {
  try {
    var results = await Promise.all([
      fetch('/api/records?limit=50'),
      fetch('/api/stats'),
      fetch('/api/info')
    ]);
    var records = await results[0].json();
    var stats = await results[1].json();
    var info = await results[2].json();
    renderInfo(info);
    renderStats(stats);
    renderRecords(records.records);
    document.getElementById('lastUpdate').textContent = formatTime(Date.now());
    document.getElementById('statusDot').className = 'status-dot online';
    document.getElementById('statusText').textContent = 'Online';
  } catch (e) {
    document.getElementById('statusDot').className = 'status-dot offline';
    document.getElementById('statusText').textContent = 'Offline';
  }
}

setInterval(refresh, 5000);
refresh();
</script>
</body>
</html>`;
