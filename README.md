
# BACK IN STREAM：AI 流式回复断线恢复架构

> 一个用于解决 **AI 流式回复在页面刷新、网络中断时丢失问题** 的技术方案。

项目代号：

**BACK IN STREAM**

寓意：

> AI 回复 **灵感来自AC/DC 的 BACK IN BLACK 寓意:永不中断的SSE输出 Stream I'm baaaaaack baaaaaaack**

---

# 一、问题背景

在 AI Chat 类应用中，通常使用 **流式响应（Streaming Response）** 来返回模型生成内容，例如 ChatGPT 的逐字输出效果。

典型流程如下：

```
Frontend  
   │  
   │ POST /chat  
   ▼  
Backend  
   │  
   │ 调用 LLM  
   ▼  
LLM Streaming  
   │  
   ├── token1  
   ├── token2  
   ├── token3  
   └── ...
```

前端通过 **SSE / Streaming HTTP** 持续接收生成内容并展示。

很多系统会在 **生成完成后再持久化**：

```
Frontend 接收完成  
      │  
      ▼  
POST /record  
      │  
      ▼  
保存数据库
```

---

## 存在的问题

如果用户在生成过程中：

-   刷新页面
    
-   关闭浏览器
    
-   网络中断
    

就会出现：

```
SSE连接断开  
↓  
前端未收到完整结果  
↓  
/record 未执行  
↓  
AI回复丢失
```

这会导致非常差的用户体验。

---

# 二、设计目标

系统需要满足以下目标：

### 1️⃣ AI 回复不能丢失

即使用户刷新页面：

-   已生成内容仍然存在。
    

---

### 2️⃣ 支持恢复流式生成

如果 AI 仍在生成：

用户重新进入页面可以 **继续看到生成过程**。

---

### 3️⃣ 已完成回复可直接返回

如果生成已经结束：

刷新后直接返回完整回复。

---

# 三、核心设计思想

本方案的核心原则：

> **后端成为 AI 回复的唯一真实来源（Source of Truth）**

传统逻辑：

```
LLM → Frontend → 保存
```

改进逻辑：

```
LLM → Backend 保存 → Frontend 展示
```

也就是说：

**在生成过程中就持续保存内容。**

---

# 四、整体系统架构

## MVP 架构

用于验证技术方案。

```
Frontend  
   │  
   ▼  
Backend Service  
   │  
   ├── Streaming Manager  
   ├── Message State Manager  
   └── Persistence Layer  
           │  
           ▼  
        Database
```

特点：

-   简单
    
-   实现成本低
    
-   适合技术验证
    

---

## 生产架构（演进版本）

```
┌────────────┐  
               │  Frontend  │  
               └──────┬─────┘  
                      │  
                      ▼  
               ┌────────────┐  
               │ API Service│  
               └──────┬─────┘  
                      │  
        ┌─────────────┴────────────┐  
        ▼                          ▼  
   Task Queue                 SSE Server  
        │                          │  
        ▼                          ▼  
 Generation Worker  → → → → →  Redis  
        │  
        ▼  
        LLM
```

职责：

| 组件 | 职责 |
| --- | --- |
| API | 接收请求 |
| Queue | 调度任务 |
| Worker | 调用 LLM |
| Redis | 保存运行态 |
| SSE Server | 推送流 |

---

# 五、核心数据模型

核心实体：

```
Message
```

表结构示例：

| 字段 | 说明 |
| --- | --- |
| id | messageId |
| conversation\_id | 会话ID |
| role | user / assistant |
| content | 当前生成内容 |
| status | generating / completed / failed |
| stream\_id | 当前流ID |
| created\_at | 创建时间 |
| updated\_at | 更新时间 |
| completed\_at | 完成时间 |

---

# 六、消息状态机

每条 AI 回复具有一个状态。

```
+---------+  
           | pending |  
           +---------+  
                │  
                ▼  
         +-------------+  
         | generating  |  
         +-------------+  
          │         │  
          │         │  
          ▼         ▼  
   +-----------+   +--------+  
   | completed |   | failed |  
   +-----------+   +--------+
```

状态含义：

| 状态 | 说明 |
| --- | --- |
| pending | 消息已创建 |
| generating | AI 正在生成 |
| completed | 生成完成 |
| failed | 生成失败 |

---

# 七、流式生成流程

### Step 1 用户发起提问

```
POST /chat/start
```

后端执行：

1.  保存用户消息
    
2.  创建 assistant message
    
3.  status = generating
    
4.  生成 streamId
    
5.  开始调用 LLM
    

---

### Step 2 LLM 返回流式 token

LLM 返回：

```
你好  
，  
我来  
解释  
这个方案
```

---

### Step 3 后端处理每个 token

后端对每个 token 执行：

1️⃣ 累加 content

```
你好  
你好，  
你好，我来  
...
```

2️⃣ 更新数据库

```
UPDATE message.content
```

3️⃣ 推送 SSE

```
event: delta
```

---

# 八、刷新恢复机制

如果用户刷新页面：

```
SSE连接断开  
↓  
Backend继续生成  
↓  
Frontend刷新  
↓  
查询当前状态  
↓  
恢复生成
```

---

# 九、重新续流机制

恢复流程如下。

---

## Step 1 查询当前消息状态

前端请求：

```
GET /chat/result?messageId=xxx
```

返回：

```
JSON

{  
  "messageId": "a1002",  
  "streamId": "s789",  
  "status": "generating",  
  "content": "你好，目前已经生成..."  
}
```

---

## Step 2 前端恢复 UI

页面立即展示：

```
你好，目前已经生成...
```

避免用户看到空白。

---

## Step 3 建立新的 SSE 连接

如果状态是：

```
generating
```

前端连接：

```
GET /chat/stream?streamId=s789
```

---

## Step 4 服务端发送 snapshot

新的 SSE 连接建立后：

```
event: snapshot
```

返回当前完整内容：

```
你好，目前已经生成...
```

作用：

**同步状态。**

---

## Step 5 继续发送 delta

后续 token：

```
event: delta
```

```
delta: "接下来继续解释..."
```

前端追加内容。

---

## Step 6 生成完成

```
event: done
```

```
complete: true
```

前端结束流。

---

# 十、两种刷新场景

## 场景 1：生成中刷新

```
生成中  
↓  
用户刷新  
↓  
查询状态 generating  
↓  
恢复内容  
↓  
继续流
```

用户体验：

**看起来像没有中断。**

---

## 场景 2：生成完成刷新

```
生成完成  
↓  
刷新页面  
↓  
查询状态 completed  
↓  
直接返回完整回复
```

无需 SSE。

---

# 十一、技术演进阶段

系统采用 **渐进式架构升级**。

---

# Phase 0 — MVP

目标：

验证恢复机制。

架构：

```
Frontend  
   │  
   ▼  
Backend  
   │  
   ├ SSE  
   ├ 内存状态  
   └ Database
```

特点：

-   实现简单
    
-   快速上线验证
    

---

# Phase 1 — 生产优化

优化点：

### Redis运行态

替换：

```
Memory Map
```

为：

```
Redis
```

保存：

```
streamId  
content  
status  
seq
```

---

### 数据库写入节流

避免：

```
每token写DB
```

改为：

```
每1秒或20 token
```

---

### 状态修复任务

定时扫描：

```
status = generating
```

但长时间未更新的记录。

自动标记：

```
failed
```

---

### 监控指标

| 指标 | 说明 |
| --- | --- |
| 生成请求数 | AI请求 |
| 生成耗时 | 平均时间 |
| SSE断开率 | 网络稳定性 |
| 恢复成功率 | 恢复质量 |
| 生成失败率 | 模型问题 |

---

# Phase 2 — 执行解耦

目标：

解耦 API 与 AI 执行。

架构：

```
API  
 │  
 ▼  
Queue  
 │  
 ▼  
Worker  
 │  
 ▼  
LLM
```

好处：

-   可扩展
    
-   稳定性更高
    

---

# Phase 3 — 高可用架构

增加能力：

### 任务恢复

Worker 崩溃：

任务重新执行。

---

### 断点续流

客户端携带：

```
lastSeq
```

服务器补发：

```
seq > lastSeq
```

---

### chunk回放

保存：

```
message\_chunk
```

支持：

-   debug
    
-   replay
    

---

# 十二、核心总结

系统通过：

```
边生成 → 边保存  
刷新 → 查状态  
生成中 → 续流  
完成 → 返回
```

解决 AI Chat 中的核心问题：

> 流式回复在刷新情况下丢失。

用户体验：

**流看起来从未断过。**

---

# 一、开发总体工期评估

| Phase | 阶段 | 内容 | 工期 |
| --- | --- | --- | --- |
| Phase 0 | MVP验证 | 基础恢复机制 | **7 ~ 10 天** |
| Phase 1 | 生产优化 | Redis + 稳定性 | **2 ~ 3 周** |
| Phase 2 | 架构解耦 | Queue + Worker | **3 ~ 4 周** |
| Phase 3 | 高可用增强 | 断点续流 + replay | **2 ~ 3 周** |

整体周期：

**6 ~ 10 周**

但实际上：

> **Phase0 + Phase1 就已经可以上线生产。**

后面的阶段是架构升级。

---

# 二、Phase 0 — MVP验证

目标：

实现：

-   流式回复持久化
    
-   刷新恢复
    
-   snapshot + delta
    

---

## 1\. 技术设计

内容：

-   API设计
    
-   数据模型
    
-   streaming流程
    
-   状态机
    

工作量：

**0.5 ~ 1 天**

---

## 2\. 数据库结构调整

新增字段：

```
status  
stream\_id  
updated\_at  
completed\_at
```

工作量：

**0.5 天**

---

## 3\. Chat API 重构

新增接口：

```
POST /chat/start  
GET /chat/result  
GET /chat/stream
```

逻辑：

-   创建assistant message
    
-   status=generating
    
-   生成streamId
    

工作量：

**1.5 天**

---

## 4\. Streaming Manager 实现

核心逻辑：

```
onToken():  
   append content  
   save DB  
   broadcast SSE
```

工作量：

**2 天**

---

## 5\. 重新续流逻辑

实现：

-   snapshot
    
-   delta
    
-   done
    

工作量：

**1.5 天**

---

## 6\. 前端恢复逻辑

流程：

```
刷新  
↓  
查询状态  
↓  
恢复内容  
↓  
继续SSE
```

工作量：

**1 天**

---

## 7\. 联调测试

测试场景：

-   刷新恢复
    
-   网络断开
    
-   完成刷新
    

工作量：

**1 ~ 2 天**

---

## Phase 0 工期

**7 ~ 10 天**

---

# 三、Phase 1 — 生产优化

目标：

让系统可以 **稳定运行在线上**。

---

## 1\. Redis运行态

替换：

```
Memory Map
```

为：

```
Redis
```

存储：

```
streamId  
content  
status  
seq
```

工作量：

**3 天**

原因：

-   需要重构 streaming manager
    
-   需要 redis key 设计
    

---

## 2\. DB写入优化

避免：

```
每token写DB
```

改为：

```
定时批量写
```

策略：

-   每1秒
    
-   每20 token
    

工作量：

**2 天**

---

## 3\. SSE连接管理

解决：

-   多连接
    
-   断线清理
    
-   reconnect
    

工作量：

**2 天**

---

## 4\. 状态修复任务

实现：

定时扫描：

```
generating
```

若：

```
长时间未更新
```

标记：

```
failed
```

工作量：

**1.5 天**

---

## 5\. 监控指标

增加：

-   streaming latency
    
-   reconnect success
    
-   error rate
    

工作量：

**2 天**

---

## Phase 1 工期

**2 ~ 3 周**

---

# 四、Phase 2 — 架构解耦

目标：

把 **LLM调用从 API 中拆出来**。

---

## 1\. 引入任务队列

推荐：

```
Redis + BullMQ
```

或：

```
RabbitMQ
```

工作量：

**3 天**

---

## 2\. Worker服务

职责：

-   调用 LLM
    
-   生成 token
    
-   更新 Redis
    

工作量：

**4 ~ 5 天**

---

## 3\. API重构

API只负责：

```
start  
status  
stream
```

工作量：

**3 天**

---

## 4\. SSE订阅Redis

使用：

```
Redis PubSub
```

推送 delta。

工作量：

**3 天**

---

## 5\. 压测和容错测试

测试：

-   worker crash
    
-   queue delay
    

工作量：

**3 天**

---

## Phase 2 工期

**3 ~ 4 周**

---

# 五、Phase 3 — 高可用增强

目标：

支持更复杂场景。

---

## 1\. 断点续流

实现：

```
lastSeq
```

逻辑：

```
客户端 → lastSeq  
服务端 → seq补发
```

工作量：

**4 天**

---

## 2\. chunk回放

新增表：

```
message\_chunks
```

存储：

```
seq  
delta
```

工作量：

**3 天**

---

## 3\. 限流机制

限制：

-   用户并发
    
-   SSE连接数
    

工作量：

**2 天**

---

## 4\. 任务恢复

Worker crash：

```
重新执行
```

工作量：

**3 天**

---

## Phase 3 工期

**2 ~ 3 周**

---


