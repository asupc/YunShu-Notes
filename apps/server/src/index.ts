import { buildApp } from './app';
import { config } from './config';
import { verifyAuthToken } from './modules/auth';
import { startHocuspocusServer } from './ws/hocuspocus';

async function bootstrap(): Promise<void> {
  const app = await buildApp({ logger: true });

  startHocuspocusServer((token) => verifyAuthToken(app, token));

  await app.listen({ port: config.port, host: '0.0.0.0' });
  app.log.info(`云树笔记 SQLite 服务端已启动：http://0.0.0.0:${config.port}（数据库：${config.sqlitePath}）`);
}

void bootstrap();
