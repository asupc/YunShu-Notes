import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import { config } from './config';
import { getInstanceId } from './db';
import { registerAuthRoutes } from './modules/auth';
import { registerFileRoutes } from './modules/files';
import { registerInboxRoutes } from './modules/inbox';
import { registerMigrationRoutes } from './modules/migration';
import { registerNodeRoutes } from './modules/nodes';
import { registerKnowledgeRoutes } from './modules/knowledge';
import { registerOnlyOfficeRoutes } from './modules/onlyoffice';

export async function buildApp(options?: { logger?: boolean }): Promise<FastifyInstance> {
  const app = Fastify({ logger: options?.logger ?? true });

  await app.register(cors, {
    origin: config.corsOrigins.length > 0 ? config.corsOrigins : true,
    credentials: true,
  });
  await app.register(jwt, {
    secret: config.jwtSecret,
    verify: { ignoreExpiration: true },
  });

  app.get('/api/health', async () => ({
    status: 'ok',
    service: 'yunshu-server',
    storage: 'sqlite+local-disk',
    instanceId: getInstanceId(),
    capabilities: ['durableSyncV1', 'inboxV1', 'persistentAuthV1'],
  }));

  await registerAuthRoutes(app);
  await registerNodeRoutes(app);
  await registerFileRoutes(app);
  await registerInboxRoutes(app);
  await registerMigrationRoutes(app);
  await registerOnlyOfficeRoutes(app);
  await registerKnowledgeRoutes(app);

  return app;
}
