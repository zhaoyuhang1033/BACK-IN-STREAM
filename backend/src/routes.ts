/**
 * routes.ts — API 路由定义
 *
 * 接口：
 * 1. POST /api/chat/start       — 发送消息，创建生成任务
 * 2. GET  /api/chat/stream      — SSE 流式连接
 * 3. GET  /api/chat/result      — 查询消息状态与内容
 * 4. GET  /api/conversations/:conversationId/messages — 获取会话消息列表
 */
import { Router, Request, Response } from 'express';
import { createStream, subscribeStream } from './streamManager';
import { getMessage, getMessagesByConversation } from './database';

const router = Router();

/**
 * POST /api/chat/start
 * 请求体: { conversationId: string, content: string }
 * 返回: { conversationId, userMessageId, assistantMessageId, streamId, status }
 */
router.post('/api/chat/start', (req: Request, res: Response) => {
  const { conversationId, content } = req.body;

  if (!conversationId || !content) {
    return res.status(400).json({ error: 'conversationId 和 content 为必填项' });
  }

  try {
    const result = createStream(conversationId, content);
    console.log(`[API] 创建生成任务: streamId=${result.streamId}`);
    return res.json(result);
  } catch (err) {
    console.error('[API] 创建生成任务失败:', err);
    return res.status(500).json({ error: '创建生成任务失败' });
  }
});

/**
 * GET /api/chat/stream?streamId=xxx
 * SSE 接口
 * - 新连接建立后，先发送 snapshot 事件
 * - 如果任务还没完成，继续发送 delta
 * - 如果任务已完成，直接发送 done
 */
router.get('/api/chat/stream', (req: Request, res: Response) => {
  const streamId = req.query.streamId as string;

  if (!streamId) {
    return res.status(400).json({ error: 'streamId 为必填参数' });
  }

  const success = subscribeStream(streamId, res);

  if (!success) {
    // stream 不在内存中，返回 404
    return res.status(404).json({ error: 'Stream 不存在或已过期' });
  }

  // subscribeStream 内部已经处理了 SSE 响应，这里不再 end
});

/**
 * GET /api/chat/result?messageId=xxx
 * 返回 assistant 消息当前状态和内容
 */
router.get('/api/chat/result', (req: Request, res: Response) => {
  const messageId = req.query.messageId as string;

  if (!messageId) {
    return res.status(400).json({ error: 'messageId 为必填参数' });
  }

  const msg = getMessage(messageId);
  if (!msg) {
    return res.status(404).json({ error: '消息不存在' });
  }

  return res.json({
    messageId: msg.id,
    status: msg.status,
    content: msg.content,
  });
});

/**
 * GET /api/conversations/:conversationId/messages
 * 返回该会话下全部消息，按创建顺序排序
 */
router.get('/api/conversations/:conversationId/messages', (req: Request, res: Response) => {
  const { conversationId } = req.params;
  const messages = getMessagesByConversation(conversationId);
  return res.json({ conversationId, messages });
});

export default router;