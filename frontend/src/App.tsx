/**
 * App.tsx — BACK IN STREAM 前端页面
 *
 * 核心能力：
 * 1. 发送消息后，通过 SSE 实时展示 AI 流式回复
 * 2. 页面刷新后自动恢复：
 *    - 先拉取消息列表
 *    - 如果最后一条 assistant 消息在 generating，自动连接 stream
 * 3. 断线重连时，先用 snapshot 覆盖内容，再接收 delta 增量
 */
import { useState, useEffect, useRef, useCallback } from 'react';
import './App.css';

const API_BASE = 'http://localhost:3001';
const CONVERSATION_ID = 'demo-conv-1'; // MVP 固定一个会话

interface Message {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  status: string;
  stream_id: string | null;
}

function App() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  // 用 ref 跟踪当前正在接收流的 messageId，避免闭包问题
  const streamingMessageIdRef = useRef<string | null>(null);

  /** 自动滚动到底部 */
  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  /** 关闭当前 SSE 连接 */
  const closeEventSource = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, []);

  /**
   * 连接 SSE stream
   * @param streamId  要连接的 streamId
   * @param messageId 对应的 assistant messageId（用于更新 messages 状态）
   */
  const connectStream = useCallback((streamId: string, messageId: string) => {
    closeEventSource();
    streamingMessageIdRef.current = messageId;
    setIsLoading(true);

    const es = new EventSource(`${API_BASE}/api/chat/stream?streamId=${streamId}`);
    eventSourceRef.current = es;

    // snapshot 事件：覆盖当前内容（首次连接或重连时）
    es.addEventListener('snapshot', (e: MessageEvent) => {
      const data = JSON.parse(e.data);
      setMessages(prev =>
        prev.map(msg =>
          msg.id === messageId ? { ...msg, content: data.content } : msg
        )
      );
      scrollToBottom();
    });

    // delta 事件：追加增量内容
    es.addEventListener('delta', (e: MessageEvent) => {
      const data = JSON.parse(e.data);
      setMessages(prev =>
        prev.map(msg =>
          msg.id === messageId
            ? { ...msg, content: msg.content + data.chunk }
            : msg
        )
      );
      scrollToBottom();
    });

    // done 事件：生成完毕
    es.addEventListener('done', (_e: MessageEvent) => {
      setMessages(prev =>
        prev.map(msg =>
          msg.id === messageId ? { ...msg, status: 'completed' } : msg
        )
      );
      setIsLoading(false);
      streamingMessageIdRef.current = null;
      closeEventSource();
    });

    // error 事件：生成出错
    es.addEventListener('error', (_e: Event) => {
      setIsLoading(false);
      streamingMessageIdRef.current = null;
      closeEventSource();
    });
  }, [closeEventSource, scrollToBottom]);

  /**
   * 页面初始化：加载消息列表，检查是否需要恢复流
   */
  useEffect(() => {
    async function init() {
      try {
        const res = await fetch(`${API_BASE}/api/conversations/${CONVERSATION_ID}/messages`);
        const data = await res.json();
        const msgs: Message[] = data.messages || [];
        setMessages(msgs);

        // 检查最后一条 assistant 消息是否在 generating
        if (msgs.length > 0) {
          const lastMsg = msgs[msgs.length - 1];
          if (lastMsg.role === 'assistant' && lastMsg.status === 'generating' && lastMsg.stream_id) {
            console.log('[恢复] 发现正在生成的 assistant 消息，自动连接 stream:', lastMsg.stream_id);
            connectStream(lastMsg.stream_id, lastMsg.id);
          }
        }
      } catch (err) {
        console.error('[初始化] 加载消息失败:', err);
      }
    }
    init();

    // 组件卸载时关闭 SSE
    return () => closeEventSource();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** 发送消息 */
  const handleSend = async () => {
    if (!input.trim() || isLoading) return;

    const userContent = input.trim();
    setInput('');

    try {
      // 调用 /api/chat/start 创建生成任务
      const res = await fetch(`${API_BASE}/api/chat/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: CONVERSATION_ID, content: userContent }),
      });
      const data = await res.json();

      // 将 user 消息和 assistant 占位消息加入列表
      const userMsg: Message = {
        id: data.userMessageId,
        conversation_id: CONVERSATION_ID,
        role: 'user',
        content: userContent,
        status: 'completed',
        stream_id: null,
      };
      const assistantMsg: Message = {
        id: data.assistantMessageId,
        conversation_id: CONVERSATION_ID,
        role: 'assistant',
        content: '',
        status: 'generating',
        stream_id: data.streamId,
      };
      setMessages(prev => [...prev, userMsg, assistantMsg]);
      scrollToBottom();

      // 连接 SSE stream
      connectStream(data.streamId, data.assistantMessageId);
    } catch (err) {
      console.error('[发送] 失败:', err);
    }
  };

  return (
    <div className="app">
      <div className="chat-container">
        <h1>🔄 BACK IN STREAM</h1>
        <p className="subtitle">支持断线恢复的 AI 流式回复 MVP Demo</p>

        <div className="messages">
          {messages.map((msg) => (
            <div key={msg.id} className={`message ${msg.role}`}>
              <div className="message-role">
                {msg.role === 'user' ? '你' : 'AI'}
              </div>
              <div className="message-content">
                {msg.content}
                {msg.role === 'assistant' && msg.status === 'generating' && (
                  <span className="cursor">▊</span>
                )}
              </div>
            </div>
          ))}
          <div ref={messagesEndRef} />
        </div>

        <div className="input-area">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSend()}
            placeholder="输入消息... (刷新页面可测试断线恢复)"
            disabled={isLoading}
          />
          <button onClick={handleSend} disabled={isLoading || !input.trim()}>
            {isLoading ? '生成中...' : '发送'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default App;

