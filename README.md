# OpenClaw Adapters

统一的多提供商适配器，支持通过 WebSocket 远程控制本地 AI CLI 会话。

## 支持的提供商

| 提供商 | CLI 命令 | 默认 WS 端口 | 默认 Dashboard 端口 |
|--------|----------|-------------|---------------------|
| Claude | `claude` | 8080 | 10080 |
| OpenCode | `opencode` | 8081 | 10081 |
| Codex | `codex` | 8082 | 10082 |
| Gemini | `gemini` | 8083 | 10083 |

## 架构

```
openclaw-adapters/
├── src/
│   ├── index.ts                 # 主入口 (OpenClawAdapter + 工厂函数)
│   ├── types/index.ts           # 共享类型定义
│   ├── adapters/
│   │   ├── claude-adapter.ts    # Claude CLI (PTY + 思考状态 fd3)
│   │   ├── codex-adapter.ts     # OpenAI Codex CLI
│   │   ├── gemini-adapter.ts    # Google Gemini CLI
│   │   └── opencode-adapter.ts  # OpenCode CLI (--continue 标志)
│   ├── core/
│   │   ├── session-manager.ts   # 多会话状态机
│   │   ├── approval-detector.ts # 审批请求模式匹配
│   │   └── provider-registry.ts # 多提供商注册表
│   ├── network/
│   │   └── ws-gateway.ts        # WebSocket 服务端
│   ├── security/
│   │   └── security.ts          # 加密、ACL、审计日志
│   └── observability/
│       ├── activity-tracker.ts  # 会话活动追踪
│       ├── dashboard-server.ts  # HTTP Dashboard 服务
│       └── index.ts
├── server.js                    # 启动脚本
├── package.json
└── tsconfig.json
```

## 快速开始

### 安装依赖

```bash
npm install
```

### 构建

```bash
npm run build
```

### 启动 (选择提供商)

```bash
# Claude
PROVIDER=claude node server.js

# OpenCode
PROVIDER=opencode node server.js

# Codex
PROVIDER=codex node server.js

# Gemini
PROVIDER=gemini node server.js
```

### 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `PROVIDER` | 提供商名称 | `claude` |
| `WS_PORT` | WebSocket 端口 | 根据提供商自动选择 |
| `WS_HOST` | WebSocket 绑定地址 | `127.0.0.1` |
| `WORKING_DIR` | 工作目录 | `process.cwd()` |
| `AUDIT_LOG_PATH` | 审计日志路径 | `./audit-logs` |
| `MAX_SESSIONS` | 最大会话数 | `10` |

## 作为库使用

```typescript
import { createAdapter } from 'openclaw-adapters';

// 创建 Claude 适配器
const adapter = createAdapter({ provider: 'claude', wsPort: 8080 });
await adapter.start();

// 创建 Gemini 适配器
const geminiAdapter = createAdapter({ provider: 'gemini', wsPort: 8083 });
await geminiAdapter.start();
```

## WebSocket 协议

连接到 `ws://localhost:<PORT>` 后，发送 JSON 消息：

```json
// 创建会话
{ "type": "session.create", "id": "1", "params": { "workingDirectory": "/your/project" } }

// 发送输入
{ "type": "input", "sessionId": "<SESSION_ID>", "data": "请帮我分析这段代码" }

// 列出会话
{ "type": "session.list", "id": "2" }

// 停止会话
{ "type": "session.stop", "id": "3", "sessionId": "<SESSION_ID>" }
```

## 会话状态机

```
INIT → AUTH_CHECK → RUNNING → WAITING_APPROVAL → RUNNING
                 ↘ IDLE ↗
                 ↘ EXITED
                 ↘ ERROR
```

## Dashboard

启动后访问 `http://localhost:<DASHBOARD_PORT>` 查看实时活动监控。

---

**作者**: 0xCryptoZen
**版本**: 1.0.0
**许可**: MIT
