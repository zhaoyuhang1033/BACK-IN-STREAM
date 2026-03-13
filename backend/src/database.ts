/**
 * database.ts — SQLite 数据库初始化与操作
 * 使用 sql.js（纯 WASM 实现，无需 C++ 编译环境）
 * sql.js 初始化是异步的，但之后所有操作都是同步的
 */
import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import fs from 'fs';
import path from 'path';

// 数据库文件路径
const DB_PATH = path.join(__dirname, '..', 'data.sqlite');

// 全局数据库实例（初始化后赋值）
let db: SqlJsDatabase;

/** 将当前数据库内容持久化到磁盘 */
function saveToDisk(): void {
  const data = db.export();
  const buffer = Buffer.from(data);
  fs.writeFileSync(DB_PATH, buffer);
}

/**
 * 初始化数据库（必须在服务启动前调用）
 */
export async function initDatabase(): Promise<void> {
  const SQL = await initSqlJs();

  // 如果已有数据库文件，则加载
  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  // 建表
  db.run(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
      content TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'generating', 'completed', 'failed')),
      stream_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT
    )
  `);

  // 创建索引（忽略已存在的错误）
  try { db.run(`CREATE INDEX idx_messages_conversation_id ON messages(conversation_id)`); } catch { /* already exists */ }
  try { db.run(`CREATE INDEX idx_messages_stream_id ON messages(stream_id)`); } catch { /* already exists */ }

  saveToDisk();
  console.log('[DB] SQLite 数据库初始化完成:', DB_PATH);
}

// ========== 消息类型 ==========
export interface MessageRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  status: 'pending' | 'generating' | 'completed' | 'failed';
  stream_id: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

// ========== 导出数据库操作函数 ==========

export function insertMessage(msg: {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  status: string;
  stream_id: string | null;
}): void {
  db.run(
    `INSERT INTO messages (id, conversation_id, role, content, status, stream_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [msg.id, msg.conversation_id, msg.role, msg.content, msg.status, msg.stream_id]
  );
  saveToDisk();
}

export function updateMessageContent(id: string, content: string): void {
  db.run(
    `UPDATE messages SET content = ?, updated_at = datetime('now') WHERE id = ?`,
    [content, id]
  );
  saveToDisk();
}

export function updateMessageStatus(id: string, status: string): void {
  db.run(
    `UPDATE messages SET status = ?, updated_at = datetime('now'),
       completed_at = CASE WHEN ? IN ('completed', 'failed') THEN datetime('now') ELSE completed_at END
     WHERE id = ?`,
    [status, status, id]
  );
  saveToDisk();
}

export function getMessage(id: string): MessageRow | undefined {
  const results = db.exec(`SELECT * FROM messages WHERE id = ?`, [id]);
  if (results.length === 0 || results[0].values.length === 0) return undefined;
  return rowToMessage(results[0].columns, results[0].values[0]);
}

export function getMessagesByConversation(conversationId: string): MessageRow[] {
  const results = db.exec(
    `SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC`,
    [conversationId]
  );
  if (results.length === 0) return [];
  return results[0].values.map((row: unknown[]) => rowToMessage(results[0].columns, row));
}

/** 将 sql.js 的列名+值数组转换为 MessageRow 对象 */
function rowToMessage(columns: string[], values: unknown[]): MessageRow {
  const obj: Record<string, unknown> = {};
  columns.forEach((col, i) => { obj[col] = values[i]; });
  return obj as unknown as MessageRow;
}