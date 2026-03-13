**支持断线恢复的 AI 流式回复 MVP Demo**

## 项目简介

验证"流式生成中断后可恢复"的核心能力：
1. 前端发送消息后，后端创建 assistant 占位消息（status=generating）
2. 后端通过 SSE 持续输出 AI 回复（mock 模拟，每 300ms 一个 chunk）
3. 后端在生成过程中**持续保存**内容到 SQLite，而非等前端上报
4. 生成任务**独立于 SSE 连接**，前端断开后后端继续生成
5. 前端刷新后自动恢复：先获取 snapshot，再继续接收 delta

## 技术栈

| 层级 | 技术 |
|------|------|
| 后端 | Node.js + Express + TypeScript |
| 前端 | React + Vite + TypeScript |
| 数据库 | SQLite (sql.js, 纯 WASM 实现) |
| 缓存 | 进程内 Map |
| 流式协议 | SSE (Server-Sent Events) |

## 项目结构

```
├── README.md
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts          # Express 服务器入口
│       ├── database.ts       # SQLite 数据库初始化与操作
│       ├── streamManager.ts  # 内存态流管理器（核心）
│       ├── mockGenerator.ts  # Mock AI 生成器
│       └── routes.ts         # API 路由
└── frontend/
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    ├── index.html
    └── src/
        ├── main.tsx
        ├── App.tsx           # 聊天页面（含断线恢复逻辑）
        ├── App.css
        └── index.css
```

## 快速启动

### 1. 安装依赖

```bash
# 后端
cd backend
npm install

# 前端
cd ../frontend
npm install
```

### 2. 启动后端

```bash
cd backend
npm run dev
# 服务运行在 http://localhost:3001
```

### 3. 启动前端

```bash
cd frontend
npm run dev
# 页面运行在 http://localhost:3000
```

## API 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/chat/start` | 发送消息，创建生成任务 |
| GET | `/api/chat/stream?streamId=xxx` | SSE 流式连接 |
| GET | `/api/chat/result?messageId=xxx` | 查询消息状态与内容 |
| GET | `/api/conversations/:id/messages` | 获取会话消息列表 |

## SSE 事件类型

| 事件 | 说明 |
|------|------|
| `snapshot` | 当前完整内容快照（连接时立即发送） |
| `delta` | 新增 chunk（增量内容） |
| `done` | 生成完成 |
| `error` | 生成失败 |

## 验收场景

1. ✅ 发送消息后，assistant 开始流式输出
2. ✅ 输出到一半时刷新页面，页面恢复并继续显示后续流式内容
3. ✅ 等待生成结束后再刷新，页面显示完整 assistant 消息
4. ✅ 不依赖前端调用 /record 保存消息，后端自主持久化

## 核心设计

```
┌─────────┐     POST /chat/start     ┌──────────┐
│ Frontend │ ──────────────────────── │  Backend  │
│  (React) │                          │ (Express) │
│          │ ◄── SSE /chat/stream ──  │           │
│          │   snapshot → delta → done│           │
└─────────┘                          └──────────┘
                                           │
                                    ┌──────┴──────┐
                                    │ StreamManager │ ← 内存 Map
                                    │   (独立运行)   │
                                    └──────┬──────┘
                                           │
                                    ┌──────┴──────┐
                                    │   SQLite DB   │ ← 持续写入
                                    └─────────────┘
```

---

## 一、当前 MVP 的已知限制

### 1.1 单进程 = 单点故障

所有状态都在一个 Node.js 进程的内存 `Map` 里（`streamManager.ts:36`）。进程崩溃或重启后：
- 内存中所有 `StreamTask` 丢失
- 正在 generating 的任务变成"僵尸消息"——SQLite 里 `status` 永远停在 `generating`，再无人推进
- 没有任何恢复机制把这些僵尸消息标记为 `failed` 或重新发起生成

### 1.2 SQLite 高频写入瓶颈

`database.ts` 中每个 chunk 都同步调用 `saveToDisk()`（第 96 行），即 `db.export()` + `fs.writeFileSync()`。这意味着：
- 每 300ms 做一次 **全量导出**（sql.js 的 export 是把整个数据库序列化为 Uint8Array）
- 对于 10 个并发生成任务，就是 ~33 次/秒的全量磁盘写入
- sql.js 是 WASM 实现，性能远低于原生 better-sqlite3

### 1.3 无多用户隔离

- 前端硬编码 `CONVERSATION_ID = 'demo-conv-1'`（`App.tsx:15`）
- 没有用户身份概念，所有人共享同一个会话
- 没有鉴权中间件，任何人可以调用所有 API

### 1.4 SSE 连接数天花板

- `EventSource` 不支持自定义 Header（无法带 token）
- 浏览器对同源 SSE 有 6 连接限制（HTTP/1.1）
- 没有 heartbeat 保活，中间代理/负载均衡器可能因空闲超时断开连接

### 1.5 断线恢复的边界场景未覆盖

| 场景 | 当前行为 |
|------|---------|
| 后端进程重启后，前端尝试重连 stream | `/api/chat/stream` 返回 404（内存 Map 已清空），前端无法恢复 |
| 生成完成后 5 分钟内刷新 | 能从内存取到 task，正常走 snapshot→done |
| 生成完成 5 分钟后刷新 | task 已从内存删除（`setTimeout` 清理），stream 404；但消息列表能从 SQLite 正常加载，只是 status=completed 不会再触发重连 |
| 生成途中后端 OOM 崩溃 | SQLite 里 status 永远是 generating，前端加载后尝试连 stream → 404，卡死 |
| 同时发送多条消息 | 前端 `isLoading` 互斥锁阻止了这种情况，但后端并没有做任何并发控制 |

### 1.6 数据完整性

- 没有事务保护：`createStream` 中先插 user 再插 assistant，如果第二条失败，user 消息已入库但没有对应 assistant
- `saveToDisk()` 用 `writeFileSync` 非原子写入，断电可能写出损坏文件
- 没有消息分页，`getMessagesByConversation` 全量返回

---

## 二、从方案 A 演进到 Redis 版本的改造清单

### 2.1 架构变化总览

```
方案 A（当前）                          方案 B（Redis 版）
─────────────                          ──────────────
进程内 Map                    →         Redis Hash + Pub/Sub
SQLite 每 chunk 全量写盘       →         Redis 热写 + 异步批量落 DB
单进程绑定                    →         任意节点可接管 SSE
```

### 2.2 逐模块改造点

#### `streamManager.ts` — 改动最大

| 当前实现 | Redis 版改造 |
|---------|-------------|
| `const streams = new Map<string, StreamTask>()` （第 36 行） | 替换为 Redis Hash：`HSET stream:{streamId} status/content/seq/messageId` |
| `task.subscribers` 数组存 `Response` 引用（第 31 行） | 本地仍保留 subscribers 数组（SSE 连接是 TCP 长连接，无法序列化到 Redis），但用 Redis Pub/Sub 做跨节点广播 |
| `broadcast()` 直接遍历 `subscribers`（第 48 行） | 改为 `redis.publish('stream:{streamId}', delta)`，每个节点的 subscriber manager 订阅对应 channel，收到消息后推送给本地的 SSE 连接 |
| `task.currentContent += chunk`（第 112 行）| `HSET stream:{streamId} content <full_content>` 或 `APPEND stream:{streamId}:content <chunk>`  |
| `setTimeout(() => streams.delete(streamId), 5min)`（第 134 行） | `EXPIRE stream:{streamId} 300`，Redis 自动过期 |

#### `database.ts` — 中度改动

| 当前实现 | Redis 版改造 |
|---------|-------------|
| 每个 chunk 调用 `saveToDisk()`（第 88/96/106 行） | 去掉逐 chunk 写盘。改为：① 热数据存 Redis；② 用定时任务（如每 5 秒）或生成完成时批量落库 |
| sql.js + `db.export()` 全量序列化 | 换回 better-sqlite3 或 PostgreSQL（生产级需要真正的数据库） |
| 同步查询 `getMessage()` / `getMessagesByConversation()` | 加一层 Redis 缓存：先查 Redis，miss 再查 DB |

#### `mockGenerator.ts` — 不需要改

生成器本身是纯逻辑，不依赖存储方式。仅需确保 `onChunk` 回调内部改为写 Redis 而非直接写本地 Map。

#### `routes.ts` — 小改动

| 当前实现 | Redis 版改造 |
|---------|-------------|
| `subscribeStream()` 直接查本地 Map（第 52 行） | 先查 Redis 确认 stream 是否存在及状态，再决定是 subscribe 还是直接返回 |
| stream 404 时无回退 | 如果 Redis 中 stream 不存在但 DB 中消息是 completed，可以直接返回完整内容而不是 404 |

#### `App.tsx` — 基本不改

前端协议（snapshot/delta/done）不变，对 Redis 无感知。唯一可能的改动：
- 加上 `Last-Event-ID` 支持（SSE 原生断线重连机制）
- 加上 heartbeat 事件的处理

### 2.3 新增组件

```
新增 redis.ts            — Redis 连接管理、Pub/Sub 封装
新增 subscriberManager.ts — 管理本节点的 SSE 连接，监听 Redis channel
修改 streamManager.ts     — 状态读写改为 Redis Hash
新增 dbSyncWorker.ts      — 定时把 Redis 中的热数据批量落库
```

---

## 三、哪些模块后续适合拆成 Worker

### 3.1 AI 生成任务 → 独立 Worker 进程

**对应文件：** `mockGenerator.ts` + `streamManager.ts` 中 `startMockGeneration()` 的调用（第 108 行）

**为什么要拆：**
- 当前生成任务跑在 Express 主线程的 `setInterval` 里，和 HTTP 请求处理共享事件循环
- 真实 AI API 调用（如 OpenAI / 豆包）涉及长时间网络 I/O，大量并发时会阻塞主线程
- 拆出后可独立扩缩容（一个 API 节点 + N 个 Worker 节点）

**怎么拆：**
```
                  POST /chat/start
                       │
                  API Server ──→ Redis Queue (BullMQ)
                                    │
                        ┌───────────┼───────────┐
                    Worker 1    Worker 2    Worker 3
                      │           │           │
                    Redis Pub/Sub → 广播 delta 给所有 API Server
```

- API Server 只负责：接收请求 → 写 DB 占位 → 发任务到队列 → 返回 streamId
- Worker 进程：从队列取任务 → 调 AI API → 逐 chunk 写 Redis + 发 Pub/Sub
- API Server 的 SSE handler：订阅 Redis channel → 推送给客户端

### 3.2 数据库持久化 → 异步落盘 Worker

**对应文件：** `database.ts` 中的 `updateMessageContent()`（第 91 行），当前每 300ms 同步写盘

**为什么要拆：**
- 逐 chunk 写盘是最大的性能瓶颈
- 生成过程中只需要 Redis 保证可读性，磁盘持久化可以延迟

**怎么拆：**
- 方案一：`setInterval` 定时批量落库（每 5 秒 flush 一次）
- 方案二：只在 `onDone` / `onError` 时落库（最终一致性）
- 方案三：独立的 DB Sync Worker，消费 Redis Stream / List 异步写入

### 3.3 SSE 连接管理 → 可考虑但优先级低

**对应文件：** `streamManager.ts` 中的 `subscribers` 数组和 `broadcast()`

当前架构下 SSE 连接必须绑定在处理该 HTTP 请求的进程上（TCP 连接不可迁移）。拆 Worker 的意义不大，但可以通过 Redis Pub/Sub 做**跨进程广播**——这不是拆 Worker，而是多实例协调。

### 拆分优先级排序

```
优先级      模块                      收益
──────    ──────────                ──────
P0        AI 生成任务               解除主线程阻塞，可独立扩容
P1        DB 持久化                 消除逐 chunk 写盘瓶颈
P2        SSE 连接管理（多实例）      水平扩展 SSE 承载量
```

---

## 四、Demo 写法 vs 生产级加强对照

### 4.1 数据库层（`database.ts`）

| 行号 | Demo 写法 | 生产级加强 |
|-----|----------|-----------|
| L17-21 | `saveToDisk()` 每次 `db.export()` + `writeFileSync()` 全量写盘 | 换用 better-sqlite3 / PostgreSQL；如果保留 sql.js，至少改为批量定时落盘 |
| L83-88 | `insertMessage` 无事务保护 | 用数据库事务包裹 user + assistant 两条插入，保证原子性 |
| L17-21 | `writeFileSync` 非原子写入 | 使用 write-to-temp + rename 模式保证原子性；或直接用支持 WAL 的原生 SQLite |
| L110 | `db.exec()` 查询无分页 | 对 `getMessagesByConversation` 加 `LIMIT/OFFSET` 或游标分页 |
| 全局 | 没有连接池 | sql.js 单实例无此问题，但换 PostgreSQL 后需要连接池（如 pg-pool） |

### 4.2 流管理器（`streamManager.ts`）

| 行号 | Demo 写法 | 生产级加强 |
|-----|----------|-----------|
| L36 | `const streams = new Map()` 进程内存 | Redis Hash，支持多实例共享、进程重启后恢复 |
| L39-45 | `sendSSE` 的 catch 静默吞掉所有异常 | 区分异常类型：连接已关闭（正常）vs 序列化错误（需告警）；加结构化日志 |
| L48-57 | `broadcast` 每次过滤清理断开的订阅者 | 改为 `res.on('close')` 主动移除（当前第 208 行已做），broadcast 中的 filter 可去掉避免重复检查 |
| L112-116 | 每个 chunk 同步写 DB | 只写内存/Redis，异步批量落库 |
| L134 | `setTimeout 5分钟` 清理，硬编码 | 可配置的 TTL；或用 Redis EXPIRE |
| L128-131 | `onDone` 里手动 `res.end()` 逐个关闭 | 加 try-catch 保护，记录关闭失败的连接 |
| 无 | 没有 heartbeat | 每 15-30 秒发送 `event: heartbeat\ndata: {}\n\n`，防止代理超时断连 |
| 无 | 没有生成超时保护 | 加 maxGenerationTime（如 5 分钟），超时自动 cancel + 标记 failed |
| 无 | 进程重启后不恢复僵尸任务 | 启动时扫描 DB 中 status=generating 的消息，标记为 failed 或重新入队 |

### 4.3 Mock 生成器（`mockGenerator.ts`）

| 行号 | Demo 写法 | 生产级加强 |
|-----|----------|-----------|
| L9-26 | 固定模板文本 | 对接真实 AI API（OpenAI / Claude / 豆包），处理流式响应 |
| L37 | `Math.random()` 随机切分 chunk | 按 AI API 返回的自然 token 边界切分 |
| L68-87 | `setInterval(300ms)` 模拟延迟 | 真实 API 的 token 间隔由网络决定，不需要人为延迟 |
| 无 | 没有重试机制 | AI API 返回 429/500 时指数退避重试 |
| 无 | 没有 token 用量统计 | 记录 prompt_tokens / completion_tokens，用于计费和限流 |

### 4.4 路由层（`routes.ts`）

| 行号 | Demo 写法 | 生产级加强 |
|-----|----------|-----------|
| L21-36 | 没有请求校验库 | 使用 zod / joi 做请求体校验 |
| L21 | 没有鉴权 | JWT / API Key 中间件 |
| L45 | `streamId` 直接从 query 取，无验证 | 校验格式（UUID）+ 权限检查（该用户是否有权限访问该 stream） |
| L52 | `subscribeStream` 返回 false 后直接 404 | 区分"不存在"和"已过期"：过期时可以从 DB 加载完整内容返回 |
| 全局 | 没有限流 | express-rate-limit，按 IP / 用户限制请求频率 |
| 全局 | 没有请求日志 | morgan / pino 结构化日志 |
| 全局 | 错误直接 console.error | 统一错误处理中间件 + Sentry / 日志平台上报 |

### 4.5 前端（`App.tsx`）

| 行号 | Demo 写法 | 生产级加强 |
|-----|----------|-----------|
| L14 | `API_BASE` 硬编码 localhost | 从环境变量 `import.meta.env.VITE_API_BASE` 读取 |
| L15 | `CONVERSATION_ID` 硬编码固定值 | 动态创建/选择会话，支持多会话切换 |
| L58 | `new EventSource(url)` 无错误重连策略 | EventSource 自带重连，但需要处理：① 最大重试次数；② 重连间隔递增；③ 网络状态提示 |
| L62-70 | snapshot 直接覆盖，无校验 | 校验 snapshot 的 seq 是否合理，防止乱序 |
| L98-102 | error 事件只关闭连接，无提示 | 区分错误类型，给用户 Toast 提示 |
| L167 | `setMessages(prev => [...prev, ...])` 直接追加 | 消息量大时需要虚拟滚动（react-window） |
| 无 | 没有 Markdown 渲染 | AI 回复通常含 Markdown，需 react-markdown |
| 无 | 没有 loading skeleton | 生成前显示骨架屏或 typing indicator |
| 无 | 没有离线检测 | `navigator.onLine` + 网络恢复后自动重连 |

### 4.6 工程化

| 项目 | Demo 写法 | 生产级加强 |
|-----|----------|-----------|
| 配置管理 | 端口硬编码 `3001` / `3000` | dotenv / config 文件，区分 dev/staging/prod |
| 部署 | `npm run dev`（tsx watch） | Docker 容器化 + PM2 cluster 模式 |
| 监控 | `console.log` | Prometheus metrics + Grafana 看板 |
| 测试 | 无 | Jest 单测（streamManager 状态机）+ Supertest 集成测试 + Playwright E2E |
| CI/CD | 无 | GitHub Actions：lint → test → build → deploy |
| 安全 | 无 | Helmet 中间件 + CORS 白名单 + 输入 XSS 过滤 |