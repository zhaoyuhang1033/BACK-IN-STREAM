/**
 * index.ts — 后端入口
 * BACK IN STREAM - 支持断线恢复的 AI 流式回复 MVP
 */
import express from 'express';
import cors from 'cors';
import { initDatabase } from './database';
import router from './routes';

const app = express();
const PORT = 3001;

// 中间件
app.use(cors());
app.use(express.json());

// 注册路由
app.use(router);

// 先初始化数据库，再启动服务器
initDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log('='.repeat(50));
      console.log('  BACK IN STREAM - MVP Demo');
      console.log(`  后端服务运行在 http://localhost:${PORT}`);
      console.log('='.repeat(50));
    });
  })
  .catch((err) => {
    console.error('数据库初始化失败:', err);
    process.exit(1);
  });