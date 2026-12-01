import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type InboxItem, rankBetween } from '@yunshu/shared';
import { db } from '../db';
import { requireAuth } from './auth';

const MAX_TEXT_BYTES = 64 * 1024; // 64 KiB UTF-8

interface InboxRow {
  id: string;
  user_id: string;
  capture_id: string;
  text: string;
  created_at: string;
  archived_at: string | null;
  archived_node_id: string | null;
}

function mapInboxItem(row: InboxRow): InboxItem {
  return {
    id: row.id,
    captureId: row.capture_id,
    text: row.text,
    createdAt: row.created_at,
    archivedAt: row.archived_at,
    archivedNodeId: row.archived_node_id,
  };
}

function normalizeLineEndings(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function plainTextToSafeHtml(text: string): string {
  const lines = text.split('\n');
  return lines
    .map((line) => (line.length > 0 ? `<p>${escapeHtml(line)}</p>` : '<p><br></p>'))
    .join('');
}

function deriveNoteTitle(text: string): string {
  const firstNonEmpty = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstNonEmpty) return '分享摘录';
  return firstNonEmpty.slice(0, 120);
}

function encodeCursor(createdAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt, id }), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): { createdAt: string; id: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      createdAt?: unknown;
      id?: unknown;
    };
    if (typeof parsed.createdAt === 'string' && typeof parsed.id === 'string') {
      return { createdAt: parsed.createdAt, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

export async function registerInboxRoutes(app: FastifyInstance): Promise<void> {
  const createItemSchema = z.object({
    captureId: z.string().uuid('captureId 必须为合法 UUID'),
    text: z.string(),
  });

  // 1. 投递收件箱条目（幂等：同 user_id + capture_id 同文本返回原条目，不同文本返回 409）
  app.post('/api/v1/inbox/items', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;

    const parsed = createItemSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '收件参数错误' });
    }

    const captureId = parsed.data.captureId;
    const normalizedText = normalizeLineEndings(parsed.data.text);
    if (normalizedText.trim().length === 0) {
      return reply.code(400).send({ error: '分享内容不能为空' });
    }
    if (Buffer.byteLength(normalizedText, 'utf8') > MAX_TEXT_BYTES) {
      return reply.code(400).send({ error: '分享内容超过 64 KiB 上限' });
    }

    const existing = db
      .prepare(
        `SELECT id, user_id, capture_id, text, created_at, archived_at, archived_node_id
         FROM inbox_items
         WHERE user_id = ? AND capture_id = ?`
      )
      .get(auth.userId, captureId) as InboxRow | undefined;

    if (existing) {
      if (existing.text === normalizedText) {
        return { item: mapInboxItem(existing) };
      }
      return reply.code(409).send({
        code: 'CAPTURE_ID_REUSED',
        error: '相同的 captureId 已被用于不同内容',
      });
    }

    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO inbox_items (id, user_id, capture_id, text)
       VALUES (?, ?, ?, ?)`
    ).run(id, auth.userId, captureId, normalizedText);

    const created = db
      .prepare(
        `SELECT id, user_id, capture_id, text, created_at, archived_at, archived_node_id
         FROM inbox_items WHERE id = ?`
      )
      .get(id) as InboxRow;

    return { item: mapInboxItem(created) };
  });

  // 2. 分页查询收件箱条目（pending / archived，稳定按 created_at DESC, id DESC 排序）
  app.get('/api/v1/inbox/items', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;

    const query = req.query as { state?: string; limit?: string; cursor?: string };
    const state = query.state === 'archived' ? 'archived' : 'pending';
    const rawLimit = Number.parseInt(query.limit ?? '30', 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 30;
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && !cursor) {
      return reply.code(400).send({ error: '分页游标无效' });
    }

    const stateClause = state === 'archived' ? 'archived_at IS NOT NULL' : 'archived_at IS NULL';
    const rows = (cursor
      ? db
          .prepare(
            `SELECT id, user_id, capture_id, text, created_at, archived_at, archived_node_id
             FROM inbox_items
             WHERE user_id = ? AND ${stateClause}
               AND (created_at < ? OR (created_at = ? AND id < ?))
             ORDER BY created_at DESC, id DESC
             LIMIT ?`
          )
          .all(auth.userId, cursor.createdAt, cursor.createdAt, cursor.id, limit + 1)
      : db
          .prepare(
            `SELECT id, user_id, capture_id, text, created_at, archived_at, archived_node_id
             FROM inbox_items
             WHERE user_id = ? AND ${stateClause}
             ORDER BY created_at DESC, id DESC
             LIMIT ?`
          )
          .all(auth.userId, limit + 1)) as InboxRow[];

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const nextCursor = hasMore && last ? encodeCursor(last.created_at, last.id) : null;

    return {
      items: page.map(mapInboxItem),
      nextCursor,
    };
  });

  const archiveSchema = z.object({
    parentId: z.string().uuid().nullable(),
  });

  // 3. 事务幂等归档为普通笔记（不复活已删除笔记，非法目标返回 409 INVALID_ARCHIVE_TARGET）
  app.post('/api/v1/inbox/items/:id/archive', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;

    const { id } = req.params as { id: string };
    const parsed = archiveSchema.safeParse(req.body ?? { parentId: null });
    if (!parsed.success) {
      return reply.code(400).send({ error: '归档目标参数错误' });
    }
    const { parentId } = parsed.data;

    try {
      const result = db.transaction(() => {
        const item = db
          .prepare(
            `SELECT id, user_id, capture_id, text, created_at, archived_at, archived_node_id
             FROM inbox_items
             WHERE id = ? AND user_id = ?`
          )
          .get(id, auth.userId) as InboxRow | undefined;

        if (!item) {
          return { errorStatus: 404 as const, body: { error: '收件箱条目不存在' } };
        }

        // 幂等：已有归档记录时直接返回原 ID，并探测原笔记是否仍活跃可用（绝不复活或重复创建）
        if (item.archived_at && item.archived_node_id) {
          const existingNode = db
            .prepare('SELECT id FROM nodes WHERE id = ? AND user_id = ? AND is_deleted = 0')
            .get(item.archived_node_id, auth.userId) as { id: string } | undefined;
          return {
            errorStatus: null,
            body: {
              archivedNodeId: item.archived_node_id,
              nodeAvailable: Boolean(existingNode),
            },
          };
        }

        let parentPath = '/root/';
        if (parentId !== null) {
          const parent = db
            .prepare(
              `SELECT id, path, node_type, section, is_deleted
               FROM nodes
               WHERE id = ? AND user_id = ?`
            )
            .get(parentId, auth.userId) as
            | { id: string; path: string; node_type: string; section: string; is_deleted: number }
            | undefined;

          if (!parent || parent.is_deleted !== 0 || parent.node_type !== 'folder' || parent.section !== 'notes') {
            return {
              errorStatus: 409 as const,
              body: {
                code: 'INVALID_ARCHIVE_TARGET',
                error: '归档目标必须是当前账号下有效的「笔记」目录',
              },
            };
          }
          parentPath = parent.path;
        }

        const lastSibling = (parentId
          ? db
              .prepare(
                "SELECT rank FROM nodes WHERE user_id = ? AND parent_id = ? AND section = 'notes' AND is_deleted = 0 ORDER BY rank DESC LIMIT 1"
              )
              .get(auth.userId, parentId)
          : db
              .prepare(
                "SELECT rank FROM nodes WHERE user_id = ? AND parent_id IS NULL AND section = 'notes' AND is_deleted = 0 ORDER BY rank DESC LIMIT 1"
              )
              .get(auth.userId)) as { rank: string } | undefined;

        const newNoteId = crypto.randomUUID();
        const newPath = `${parentPath}${newNoteId}/`;
        const rank = rankBetween(lastSibling?.rank ?? null, null);
        const title = deriveNoteTitle(item.text);
        const contentHtml = plainTextToSafeHtml(item.text);

        db.prepare(
          `INSERT INTO nodes (id, user_id, parent_id, path, rank, title, node_type, section, content_html, plain_text, note_revision)
           VALUES (?, ?, ?, ?, ?, ?, 'note', 'notes', ?, ?, 1)`
        ).run(newNoteId, auth.userId, parentId, newPath, rank, title, contentHtml, item.text);

        db.prepare(
          `UPDATE inbox_items
           SET archived_at = datetime('now'), archived_node_id = ?
           WHERE id = ? AND user_id = ?`
        ).run(newNoteId, item.id, auth.userId);

        return {
          errorStatus: null,
          body: {
            archivedNodeId: newNoteId,
            nodeAvailable: true,
          },
        };
      })();

      if (result.errorStatus) {
        return reply.code(result.errorStatus).send(result.body);
      }
      return result.body;
    } catch (err) {
      app.log.error({ err }, '[Inbox] 归档失败');
      return reply.code(500).send({ error: '归档收件箱条目失败' });
    }
  });
}
