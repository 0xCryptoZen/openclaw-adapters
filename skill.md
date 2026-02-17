# OpenClaw Adapters - Skill 使用指南

## 概述

通过 WebSocket 远程控制本地 AI CLI（Claude / Codex / Gemini / OpenCode）。

## 端口分配

| Provider  | WebSocket            | Dashboard               |
|-----------|----------------------|-------------------------|
| claude    | ws://127.0.0.1:8080  | http://localhost:10080  |
| opencode  | ws://127.0.0.1:8081  | http://localhost:10081  |
| codex     | ws://127.0.0.1:8082  | http://localhost:10082  |
| gemini    | ws://127.0.0.1:8083  | http://localhost:10083  |

## 启动服务

```bash
# 启动全部（推荐）
pm2 start ecosystem.config.js

# 启动单个
pm2 start ecosystem.config.js --only claude-adapter

# 查看状态
pm2 status
```

## WebSocket 协议

### 客户端 → 服务端

```jsonc
// 创建 session
{ "type": "session.create", "id": "req1", "params": { "workingDirectory": "/path/to/project" } }

// 列出 sessions
{ "type": "session.list", "id": "req2" }

// 发送输入
{ "type": "input", "sessionId": "<sid>", "data": "你的指令" }

// 停止 session
{ "type": "session.stop", "id": "req3", "sessionId": "<sid>" }

// 批准操作
{ "type": "approve", "sessionId": "<sid>" }

// 拒绝操作
{ "type": "deny", "sessionId": "<sid>" }
```

### 服务端 → 客户端

```jsonc
// RPC 响应
{ "id": "req1", "result": { "sessionId": "<sid>" } }

// Session 事件（广播给所有连接的客户端）
{ "event": { "type": "output_delta", "sessionId": "<sid>", "data": "..." } }
{ "event": { "type": "session_state", "sessionId": "<sid>", "state": "RUNNING" } }
{ "event": { "type": "approval_request", "sessionId": "<sid>", "message": "..." } }
```

## OpenClaw 集成示例

```javascript
const WebSocket = require('ws');
const ws = new WebSocket('ws://127.0.0.1:8080');

ws.on('open', () => {
  // 1. 创建 session
  ws.send(JSON.stringify({
    type: 'session.create',
    id: 'create1',
    params: { workingDirectory: '/home/user/project' }
  }));
});

ws.on('message', (data) => {
  const msg = JSON.parse(data);

  // 收到 sessionId 后发送任务
  if (msg.result?.sessionId) {
    const sid = msg.result.sessionId;
    ws.send(JSON.stringify({
      type: 'input',
      sessionId: sid,
      data: '帮我更新 GitHub profile 里的项目描述'
    }));
  }

  // 接收输出
  if (msg.event?.type === 'output_delta') {
    process.stdout.write(msg.event.data);
  }
});
```

## 注意事项

- 不再需要单独发送 `subscribe` 消息，所有输出自动广播给所有连接的客户端
- Claude adapter 以 `--dangerously-skip-permissions` 启动，无需手动确认操作
- 兼容旧版 `{ method, params, id }` RPC 格式
