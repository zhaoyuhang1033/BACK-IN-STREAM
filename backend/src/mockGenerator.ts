/**
 * mockGenerator.ts — Mock AI 生成器
 * 模拟 AI 流式输出，每 300ms 产出一个 chunk
 */

/**
 * 根据用户输入生成一段较长的回复文本，用于模拟 AI 输出
 */
function generateMockText(userInput: string): string {
  return `你好！你刚才问了关于「${userInput}」的问题，这是一个很棒的问题。让我来详细回答你：

首先，我需要说明一下背景知识。在现代软件开发中，流式处理（Streaming）是一种非常重要的技术模式。它允许服务端在生成内容的同时，将已有的部分逐步发送给客户端，而不需要等待全部内容生成完毕后再一次性返回。

这种方式有几个显著的优点：
1. **更低的首字节延迟（TTFB）**：用户可以更快地看到响应的开始部分。
2. **更好的用户体验**：逐字逐句的展示方式，让用户有一种"AI 正在思考和输出"的感觉。
3. **断线恢复能力**：如果网络中断，客户端可以在重新连接时获取已生成的内容，并继续接收后续输出。

具体到本 Demo 的实现方案——BACK IN STREAM，我们采用了以下核心设计：
- 后端在接收到用户消息后，立即创建 assistant 占位消息，状态设为 generating。
- 生成任务独立于 SSE 连接生命周期运行，即使客户端断开，生成仍会继续。
- 生成过程中，后端持续将当前内容写入 SQLite 数据库。
- 客户端重新连接时，先通过 snapshot 事件获取完整已生成内容，再通过 delta 事件接收后续增量。

这就是"BACK IN STREAM"方案的核心思想。希望这个回答对你有帮助！如有更多疑问，欢迎继续提问。`;
}

/**
 * 将文本切分为大小适中的 chunk 数组
 * 每个 chunk 大约是一个标点符号或几个字符
 */
function splitIntoChunks(text: string): string[] {
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    // 每个 chunk 取 2~6 个字符
    const size = Math.min(2 + Math.floor(Math.random() * 5), text.length - i);
    chunks.push(text.substring(i, i + size));
    i += size;
  }
  return chunks;
}

export interface MockGeneratorHandle {
  /** 取消生成（不常用，但预留） */
  cancel: () => void;
}

/**
 * 启动 Mock 生成任务
 * @param userInput  用户输入
 * @param onChunk    每产出一个 chunk 的回调
 * @param onDone     全部生成完毕的回调
 * @param onError    出错回调
 * @returns 生成句柄，可用于取消
 */
export function startMockGeneration(
  userInput: string,
  onChunk: (chunk: string) => void,
  onDone: () => void,
  onError: (err: Error) => void,
): MockGeneratorHandle {
  const text = generateMockText(userInput);
  const chunks = splitIntoChunks(text);
  let index = 0;
  let cancelled = false;

  const timer = setInterval(() => {
    if (cancelled) {
      clearInterval(timer);
      return;
    }

    if (index >= chunks.length) {
      clearInterval(timer);
      onDone();
      return;
    }

    try {
      onChunk(chunks[index]);
      index++;
    } catch (err) {
      clearInterval(timer);
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  }, 300); // 每 300ms 输出一个 chunk

  return {
    cancel: () => {
      cancelled = true;
      clearInterval(timer);
    },
  };
}