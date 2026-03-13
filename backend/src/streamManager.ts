/**
 * streamManager.ts — 内存态流管理器
 *
 * 核心职责：
 * 1. 管理所有正在进行的生成任务（独立于 SSE 连接生命周期）
 * 2. 维护每个 stream 的当前内容、序号、订阅者列表
 * 3. 启动 mock 生成并持续同步到 SQLite
 * 4. 支持多个 SSE 订阅者（同一个 streamId 可被多次订阅，如断线重连）
 */
import { Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { startMockGeneration, MockGeneratorHandle } from './mockGenerator';
import { insertMessage, updateMessageContent, updateMessageStatus } from './database';

// ========== 类型定义 ==========

/** 单个 SSE 订阅者 */
interface Subscriber {
  id: string;
  res: Response;
}

/** 一个生成任务的完整运行态 */
interface StreamTask {
  streamId: string;
  messageId: string;
  conversationId: string;
  status: 'generating' | 'completed' | 'failed';
  currentContent: string;
  seq: number; // 已发出的 chunk 序号，用于增量追踪
  subscribers: Subscriber[];
  generatorHandle: MockGeneratorHandle | null;
}

// ========== 全局 Stream Map ==========
const streams = new Map<string, StreamTask>();

// ========== 工具函数：向单个 SSE 订阅者发送事件 ==========
function sendSSE(res: Response, event: string, data: unknown): void {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    // 连接已断开，静默忽略
  }
}

/** 向 stream 的所有订阅者广播事件 */
function broadcast(task: StreamTask, event: string, data: unknown): void {
  // 清理已断开的订阅者
  task.subscribers = task.subscribers.filter((sub) => {
    try {
      sendSSE(sub.res, event, data);
      return true;
    } catch {
      return false;
    }
  });
}

// ========== 核心对外接口 ==========

/**
 * 创建新的生成任务
 * 1. 插入 user 消息到 DB
 * 2. 插入 assistant 占位消息到 DB（status=generating）
 * 3. 启动 mock 生成器
 * 4. 返回 streamId 等标识
 */
export function createStream(conversationId: string, userContent: string) {
  const userMessageId = uuidv4();
  const assistantMessageId = uuidv4();
  const streamId = uuidv4();

  // 1. 将用户消息写入数据库
  insertMessage({
    id: userMessageId,
    conversation_id: conversationId,
    role: 'user',
    content: userContent,
    status: 'completed',
    stream_id: null,
  });

  // 2. 创建 assistant 占位消息（status=generating）
  insertMessage({
    id: assistantMessageId,
    conversation_id: conversationId,
    role: 'assistant',
    content: '',
    status: 'generating',
    stream_id: streamId,
  });

  // 3. 初始化内存态 task
  const task: StreamTask = {
    streamId,
    messageId: assistantMessageId,
    conversationId,
    status: 'generating',
    currentContent: '',
    seq: 0,
    subscribers: [],
    generatorHandle: null,
  };
  streams.set(streamId, task);

  // 4. 启动 mock 生成器（生成任务独立于 SSE 连接）
  task.generatorHandle = startMockGeneration(
    userContent,
    // onChunk: 每产出一个 chunk
    (chunk: string) => {
      task.currentContent += chunk;
      task.seq++;

      // 持续更新数据库中的 content
      updateMessageContent(task.messageId, task.currentContent);

      // 向所有订阅者广播 delta
      broadcast(task, 'delta', { chunk, seq: task.seq });
    },
    // onDone: 生成完毕
    () => {
      task.status = 'completed';
      updateMessageStatus(task.messageId, 'completed');
      broadcast(task, 'done', { content: task.currentContent });

      // 关闭所有订阅者的连接
      task.subscribers.forEach((sub) => {
        try { sub.res.end(); } catch { /* ignore */ }
      });
      task.subscribers = [];

      // 5 分钟后从内存中清理（已完成的任务可以通过 DB 查询）
      setTimeout(() => { streams.delete(streamId); }, 5 * 60 * 1000);
    },
    // onError: 生成出错
    (err: Error) => {
      console.error(`[StreamManager] 生成出错 streamId=${streamId}:`, err.message);
      task.status = 'failed';
      updateMessageStatus(task.messageId, 'failed');
      broadcast(task, 'error', { message: err.message });

      task.subscribers.forEach((sub) => {
        try { sub.res.end(); } catch { /* ignore */ }
      });
      task.subscribers = [];
      setTimeout(() => { streams.delete(streamId); }, 5 * 60 * 1000);
    },
  );

  return {
    conversationId,
    userMessageId,
    assistantMessageId,
    streamId,
    status: 'generating' as const,
  };
}

/**
 * 订阅一个 stream（SSE 连接）
 *
 * 关键逻辑：
 * - 如果 task 仍在 generating：先发 snapshot，然后注册为订阅者继续接收 delta
 * - 如果 task 已 completed：直接发 snapshot + done，然后关闭连接
 * - 如果 task 已 failed 或不存在：发 error，然后关闭连接
 */
export function subscribeStream(streamId: string, res: Response): boolean {
  const task = streams.get(streamId);

  if (!task) {
    // stream 不在内存中（可能已完成并被清理，或者无效 streamId）
    return false;
  }

  // 设置 SSE 响应头
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  if (task.status === 'completed') {
    // 任务已完成：发送 snapshot + done，然后关闭
    sendSSE(res, 'snapshot', { content: task.currentContent, seq: task.seq });
    sendSSE(res, 'done', { content: task.currentContent });
    res.end();
    return true;
  }

  if (task.status === 'failed') {
    // 任务已失败
    sendSSE(res, 'snapshot', { content: task.currentContent, seq: task.seq });
    sendSSE(res, 'error', { message: 'Generation failed' });
    res.end();
    return true;
  }

  // 任务仍在 generating：
  // 1. 先发送当前完整内容快照
  sendSSE(res, 'snapshot', { content: task.currentContent, seq: task.seq });

  // 2. 注册为订阅者，后续增量通过 broadcast 推送
  const subscriberId = uuidv4();
  task.subscribers.push({ id: subscriberId, res });

  // 3. 当客户端断开时，从订阅者列表移除
  res.on('close', () => {
    task.subscribers = task.subscribers.filter((s) => s.id !== subscriberId);
    console.log(`[StreamManager] 订阅者断开 subscriberId=${subscriberId}, streamId=${streamId}, 剩余订阅者: ${task.subscribers.length}`);
  });

  return true;
}

/**
 * 获取 stream task 信息（用于判断是否需要重连）
 */
export function getStreamTask(streamId: string) {
  return streams.get(streamId) || null;
}