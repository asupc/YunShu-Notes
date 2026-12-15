import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config';
import { db } from '../db';

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, key] = stored.split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export const SESSION_TOKEN_PREFIX = 'ys_';

export interface AuthPayload {
  userId: string;
  email: string;
  sessionId?: string;
  tokenType?: 'session' | 'legacy_jwt';
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function createPersistentSession(userId: string): { sessionId: string; token: string } {
  const sessionId = crypto.randomUUID();
  const token = `${SESSION_TOKEN_PREFIX}${crypto.randomBytes(32).toString('hex')}`;
  db.prepare('INSERT INTO auth_sessions (id, user_id, token_hash) VALUES (?, ?, ?)').run(
    sessionId,
    userId,
    hashToken(token)
  );
  return { sessionId, token };
}

export function extractBearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = header.trim().match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}

export function verifyAuthToken(app: FastifyInstance, rawToken: string): AuthPayload | null {
  const token = rawToken.trim();
  if (!token) return null;

  if (token.startsWith(SESSION_TOKEN_PREFIX)) {
    const row = db
      .prepare(
        `SELECT s.id AS session_id, u.id AS user_id, u.email AS email
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.revoked_at IS NULL`
      )
      .get(hashToken(token)) as { session_id: string; user_id: string; email: string } | undefined;
    if (!row) return null;
    return {
      userId: row.user_id,
      email: row.email,
      sessionId: row.session_id,
      tokenType: 'session',
    };
  }

  try {
    const decoded = app.jwt.verify<{ userId?: unknown; email?: unknown }>(token);
    if (!decoded || typeof decoded.userId !== 'string' || !decoded.userId) return null;
    const revoked = db
      .prepare('SELECT 1 FROM revoked_legacy_tokens WHERE token_hash = ?')
      .get(hashToken(token));
    if (revoked) return null;
    const user = db
      .prepare('SELECT id, email FROM users WHERE id = ?')
      .get(decoded.userId) as { id: string; email: string } | undefined;
    if (!user) return null;
    return {
      userId: user.id,
      email: user.email,
      tokenType: 'legacy_jwt',
    };
  } catch {
    return null;
  }
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply): Promise<AuthPayload | undefined> {
  const rawToken = extractBearerToken(req);
  if (rawToken) {
    const payload = verifyAuthToken(req.server, rawToken);
    if (payload) return payload;
  }
  reply.code(401).send({ error: '未登录或登录已失效，请重新登录' });
  return undefined;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash?: string;
  created_at: string;
}

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  const registerSchema = z.object({
    email: z.string().email('请输入有效的邮箱地址'),
    password: z.string().min(6, '密码至少需要 6 位'),
    displayName: z.string().min(1).max(40).optional(),
  });

  app.post('/api/v1/auth/register', async (req, reply) => {
    if (!config.allowRegistration) {
      return reply.code(403).send({ error: '注册入口已关闭，请联系管理员开通账号' });
    }
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    }
    const { email, password, displayName } = parsed.data;
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return reply.code(409).send({ error: '该邮箱已注册' });
    }

    const id = crypto.randomUUID();
    const name = displayName ?? email.split('@')[0];
    const passwordHash = hashPassword(password);
    db.prepare('INSERT INTO users (id, email, display_name, password_hash) VALUES (?, ?, ?, ?)').run(
      id,
      email,
      name,
      passwordHash
    );
    const user = db
      .prepare('SELECT id, email, display_name, created_at FROM users WHERE id = ?')
      .get(id) as UserRow;

    const { token } = createPersistentSession(user.id);
    return {
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        createdAt: user.created_at,
      },
    };
  });

  const loginSchema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
  });

  app.post('/api/v1/auth/login', async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '请输入正确的邮箱和密码' });
    }
    const { email, password } = parsed.data;
    const user = db
      .prepare('SELECT id, email, display_name, password_hash, created_at FROM users WHERE email = ?')
      .get(email) as UserRow | undefined;

    if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) {
      return reply.code(401).send({ error: '邮箱或密码不正确' });
    }

    const { token } = createPersistentSession(user.id);
    return {
      token,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        createdAt: user.created_at,
      },
    };
  });

  app.get('/api/v1/auth/me', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    if (auth.sessionId) {
      db.prepare("UPDATE auth_sessions SET last_used_at = datetime('now') WHERE id = ?").run(auth.sessionId);
    }
    const user = db
      .prepare('SELECT id, email, display_name, created_at FROM users WHERE id = ?')
      .get(auth.userId) as UserRow | undefined;
    if (!user) return reply.code(404).send({ error: '用户不存在' });
    return {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      createdAt: user.created_at,
    };
  });

  app.post('/api/v1/auth/session/upgrade', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const rawToken = extractBearerToken(req)!;
    if (auth.tokenType === 'session') {
      return { token: rawToken, upgraded: false };
    }
    const { token } = createPersistentSession(auth.userId);
    return { token, upgraded: true };
  });

  app.post('/api/v1/auth/logout', async (req) => {
    const rawToken = extractBearerToken(req);
    if (rawToken) {
      if (rawToken.startsWith(SESSION_TOKEN_PREFIX)) {
        db.prepare("UPDATE auth_sessions SET revoked_at = datetime('now') WHERE token_hash = ? AND revoked_at IS NULL").run(
          hashToken(rawToken)
        );
      } else {
        const auth = verifyAuthToken(app, rawToken);
        if (auth && auth.tokenType === 'legacy_jwt') {
          db.prepare('INSERT OR IGNORE INTO revoked_legacy_tokens (token_hash, user_id) VALUES (?, ?)').run(
            hashToken(rawToken),
            auth.userId
          );
        }
      }
    }
    return { ok: true };
  });
}
