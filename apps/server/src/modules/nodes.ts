import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type NodeMeta, type NodeType, type WorkspaceSection, type NoteVersionChangeSource, type NoteVersionDetail, type NoteVersionSummary, rankBetween } from '@yunshu/shared';
import { db, fts5Available, getTrashRetentionDays, purgeExpiredTrash, setTrashRetentionDays } from '../db';
import { requireAuth } from './auth';

interface NodeRow {
  id: string;
  parent_id: string | null;
  path: string;
  rank: string;
  title: string;
  node_type: NodeType;
  section?: WorkspaceSection;
  icon: string | null;
  current_file_id: string | null;
  current_version: number;
  note_revision?: number;
  is_pinned: number;
  is_deleted: number;
  deleted_at?: string | null;
  created_at: string;
  updated_at: string;
  content_html?: string;
  plain_text?: string;
}

function mapNode(row: NodeRow): NodeMeta {
  return {
    id: row.id,
    parentId: row.parent_id,
    path: row.path,
    rank: row.rank,
    title: row.title,
    nodeType: row.node_type,
    section: row.section === 'docs' ? 'docs' : 'notes',
    icon: row.icon,
    currentFileId: row.current_file_id,
    currentVersion: row.current_version,
    noteRevision: row.note_revision ?? 0,
    isPinned: Boolean(row.is_pinned),
    isDeleted: Boolean(row.is_deleted),
    deletedAt: row.deleted_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}


function readIdempotencyKey(req: { headers: Record<string, unknown> }): string | null {
  const raw = req.headers['idempotency-key'] ?? req.headers['Idempotency-Key'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : null;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
}

function hashPayload(method: string, targetId: string | null, payload: unknown): string {
  return crypto
    .createHash('sha256')
    .update(`${method}:${targetId ?? ''}:${stableStringify(payload)}`)
    .digest('hex');
}

interface ReceiptLookup {
  hit: boolean;
  conflict?: boolean;
  statusCode?: number;
  response?: unknown;
}

function lookupOperationReceipt(
  userId: string,
  opId: string | null,
  method: string,
  targetId: string | null,
  payloadHash: string
): ReceiptLookup {
  if (!opId) return { hit: false };
  const row = db
    .prepare(
      `SELECT method, target_id, payload_hash, status_code, response_json
       FROM operation_receipts
       WHERE user_id = ? AND op_id = ?`
    )
    .get(userId, opId) as
    | {
        method: string;
        target_id: string | null;
        payload_hash: string;
        status_code: number;
        response_json: string;
      }
    | undefined;
  if (!row) return { hit: false };
  if (row.method !== method || (row.target_id ?? null) !== (targetId ?? null) || row.payload_hash !== payloadHash) {
    return { hit: true, conflict: true };
  }
  return {
    hit: true,
    statusCode: row.status_code,
    response: JSON.parse(row.response_json),
  };
}

function saveOperationReceipt(
  userId: string,
  opId: string | null,
  method: string,
  targetId: string | null,
  payloadHash: string,
  statusCode: number,
  responseBody: unknown
): void {
  if (!opId) return;
  db.prepare(
    `INSERT OR IGNORE INTO operation_receipts (user_id, op_id, method, target_id, payload_hash, status_code, response_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(userId, opId, method, targetId, payloadHash, statusCode, JSON.stringify(responseBody));
}

interface NoteVersionRow {
  id: string;
  node_id: string;
  version: number;
  title: string;
  content_html: string;
  plain_text: string;
  change_source: NoteVersionChangeSource;
  created_at: string;
}

function mapNoteVersionSummary(row: NoteVersionRow): NoteVersionSummary {
  const cleaned = (row.plain_text || '').replace(/\s+/g, ' ').trim();
  return {
    id: row.id,
    nodeId: row.node_id,
    version: row.version,
    title: row.title,
    plainTextPreview: cleaned.slice(0, 120),
    charCount: (row.plain_text || '').replace(/\s+/g, '').length,
    changeSource: row.change_source,
    createdAt: row.created_at,
  };
}

function mapNoteVersionDetail(row: NoteVersionRow): NoteVersionDetail {
  return {
    ...mapNoteVersionSummary(row),
    contentHtml: row.content_html ?? '',
    plainText: row.plain_text ?? '',
  };
}

function extractNoteContentSignature(html: string): string {
  const trimmed = (html || '').trim();
  if (!trimmed) return '';
  // 剥离画布文本块的坐标、宽高与层级属性，仅比较实际文本/图片/表格内容
  if (trimmed.includes('data-yunshu-canvas="1"')) {
    const blocks: string[] = [];
    const regex = /<section\b[^>]*data-canvas-block="1"[^>]*>([\s\S]*?)<\/section>/gi;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(trimmed)) !== null) {
      const inner = (m[1] || '').trim();
      const hasMedia = /<img\b|<table\b/i.test(inner);
      const plain = inner.replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, '').trim();
      if (hasMedia || plain.length > 0) {
        blocks.push(inner);
      }
    }
    return blocks.join('\n---\n');
  }
  return trimmed;
}

function pruneExpiredNoteVersions(userId: string): void {
  db.prepare(
    `DELETE FROM note_versions
     WHERE user_id = ? AND created_at < datetime('now', '-30 days')`
  ).run(userId);
}

function recordNoteVersion(
  nodeId: string,
  userId: string,
  title: string,
  contentHtml: string,
  plainText: string,
  changeSource: NoteVersionChangeSource
): number | null {
  pruneExpiredNoteVersions(userId);

  const latest = db
    .prepare(
      `SELECT id, version, title, content_html, change_source,
              (strftime('%s', 'now') - strftime('%s', created_at)) AS age_sec
       FROM note_versions
       WHERE node_id = ? AND user_id = ?
       ORDER BY version DESC
       LIMIT 1`
    )
    .get(nodeId, userId) as
    | {
        id: string;
        version: number;
        title: string;
        content_html: string;
        change_source: NoteVersionChangeSource;
        age_sec: number;
      }
    | undefined;

  if (
    changeSource !== 'before_restore' &&
    latest &&
    latest.title === title &&
    (latest.content_html === contentHtml ||
      extractNoteContentSignature(latest.content_html) === extractNoteContentSignature(contentHtml))
  ) {
    // 仅文本框位置/大小变化而内容未变时，不生成新版本，仅原地刷新最新布局
    if (latest.content_html !== contentHtml) {
      db.prepare('UPDATE note_versions SET content_html = ?, plain_text = ? WHERE id = ?').run(
        contentHtml,
        plainText,
        latest.id
      );
    }
    return latest.version;
  }

  // 自动同步 60 秒内连续保存合并到同一版本快照，避免碎片刷屏
  if (
    changeSource === 'auto' &&
    latest &&
    latest.change_source === 'auto' &&
    typeof latest.age_sec === 'number' &&
    latest.age_sec >= 0 &&
    latest.age_sec < 60
  ) {
    db.prepare(
      `UPDATE note_versions
       SET title = ?, content_html = ?, plain_text = ?, created_at = datetime('now')
       WHERE id = ?`
    ).run(title, contentHtml, plainText, latest.id);
    return latest.version;
  }

  const maxRow = db
    .prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM note_versions WHERE node_id = ? AND user_id = ?')
    .get(nodeId, userId) as { max_ver: number };
  const nextVersion = (maxRow?.max_ver ?? 0) + 1;

  db.prepare(
    `INSERT INTO note_versions (id, node_id, user_id, version, title, content_html, plain_text, change_source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(crypto.randomUUID(), nodeId, userId, nextVersion, title, contentHtml, plainText, changeSource);

  db.prepare('UPDATE nodes SET current_version = ? WHERE id = ? AND user_id = ?').run(nextVersion, nodeId, userId);
  return nextVersion;
}


export async function registerNodeRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/v1/nodes/tree', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { deleted } = req.query as { deleted?: string };
    const isDeleted = deleted === 'true' ? 1 : 0;
    if (isDeleted === 1) purgeExpiredTrash(auth.userId);
    const orderSql = isDeleted ? 'ORDER BY deleted_at DESC, updated_at DESC' : 'ORDER BY rank ASC';
    const rows = db
      .prepare(
        `SELECT id, parent_id, path, rank, title, node_type, section, icon,
                current_file_id, current_version, note_revision, is_pinned, is_deleted, deleted_at, created_at, updated_at
         FROM nodes
         WHERE user_id = ? AND is_deleted = ?
         ${orderSql}`
      )
      .all(auth.userId, isDeleted) as NodeRow[];
    return {
      nodes: rows.map(mapNode),
      serverTime: new Date().toISOString(),
    };
  });

  const createSchema = z.object({
    parentId: z.string().uuid().nullable().optional(),
    title: z.string().min(1, '标题不能为空').max(200),
    nodeType: z.enum(['folder', 'note', 'markdown', 'docx', 'xlsx', 'pdf']),
    section: z.enum(['notes', 'docs']).optional(),
    prevRank: z.string().nullable().optional(),
    nextRank: z.string().nullable().optional(),
    contentHtml: z.string().optional(),
    plainText: z.string().optional(),
  });

  app.post('/api/v1/nodes', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    }
    const { parentId = null, title, nodeType, section: reqSection, prevRank, nextRank, contentHtml = '', plainText = '' } = parsed.data;
    const opId = readIdempotencyKey(req);
    const pHash = hashPayload('POST', parentId, parsed.data);

    const existingReceipt = lookupOperationReceipt(auth.userId, opId, 'POST', parentId, pHash);
    if (existingReceipt.hit) {
      if (existingReceipt.conflict) {
        return reply.code(409).send({ code: 'OP_KEY_REUSED', error: 'Idempotency-Key 已被用于不同请求' });
      }
      return reply.code(existingReceipt.statusCode ?? 200).send(existingReceipt.response);
    }

    let parentPath = '/root/';
    let resolvedSection: WorkspaceSection =
      reqSection ?? (nodeType === 'docx' || nodeType === 'xlsx' || nodeType === 'pdf' ? 'docs' : 'notes');
    if (parentId) {
      const parent = db
        .prepare('SELECT path, section, is_deleted FROM nodes WHERE id = ? AND user_id = ?')
        .get(parentId, auth.userId) as { path: string; section: WorkspaceSection; is_deleted: number } | undefined;
      if (!parent || parent.is_deleted !== 0) {
        return reply.code(404).send({ code: 'NODE_UNAVAILABLE', error: '父节点不存在或已移入回收站' });
      }
      parentPath = parent.path;
      resolvedSection = reqSection ?? (parent.section === 'docs' ? 'docs' : 'notes');
    }

    const initialRevision = nodeType === 'note' || nodeType === 'markdown' ? (contentHtml.trim() ? 1 : 0) : 0;
    const newId = crypto.randomUUID();
    const newPath = `${parentPath}${newId}/`;

    const responseBody = db.transaction(() => {
      let rank: string;
      if (prevRank !== undefined || nextRank !== undefined) {
        rank = rankBetween(prevRank, nextRank);
      } else {
        const lastSibling = (parentId
          ? db
              .prepare(
                'SELECT rank FROM nodes WHERE user_id = ? AND parent_id = ? AND is_deleted = 0 ORDER BY rank DESC LIMIT 1'
              )
              .get(auth.userId, parentId)
          : db
              .prepare(
                'SELECT rank FROM nodes WHERE user_id = ? AND parent_id IS NULL AND is_deleted = 0 ORDER BY rank DESC LIMIT 1'
              )
              .get(auth.userId)) as { rank: string } | undefined;
        rank = rankBetween(lastSibling?.rank ?? null, null);
      }

      db.prepare(
        `INSERT INTO nodes (id, user_id, parent_id, path, rank, title, node_type, section, content_html, plain_text, note_revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(newId, auth.userId, parentId, newPath, rank, title, nodeType, resolvedSection, contentHtml, plainText, initialRevision);

      const created = db
        .prepare(
          `SELECT id, parent_id, path, rank, title, node_type, section, icon,
                  current_file_id, current_version, note_revision, is_pinned, is_deleted, created_at, updated_at
           FROM nodes WHERE id = ?`
        )
        .get(newId) as NodeRow;

      const body = {
        node: mapNode(created),
        noteRevision: created.note_revision ?? initialRevision,
        ...(opId ? { opId } : {}),
      };
      saveOperationReceipt(auth.userId, opId, 'POST', parentId, pHash, 200, body);
      return body;
    })();

    return responseBody;
  });

  app.get('/api/v1/nodes/:id', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const row = db
      .prepare(
        `SELECT id, parent_id, path, rank, title, node_type, section, icon,
                current_file_id, current_version, note_revision, is_pinned, is_deleted,
                content_html, plain_text, created_at, updated_at
         FROM nodes WHERE id = ? AND user_id = ?`
      )
      .get(id, auth.userId) as NodeRow | undefined;
    if (!row) return reply.code(404).send({ error: '节点不存在' });
    return {
      node: mapNode(row),
      contentHtml: row.content_html ?? '',
      plainText: row.plain_text ?? '',
    };
  });

  const updateSchema = z.object({
    title: z.string().min(1).max(200).optional(),
    contentHtml: z.string().optional(),
    plainText: z.string().optional(),
    isPinned: z.boolean().optional(),
    saveVersion: z.enum(['auto', 'manual']).optional(),
    baseRevision: z.number().int().min(0).optional(),
  });

  app.patch('/api/v1/nodes/:id', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '更新参数错误' });

    const { title, contentHtml, plainText, isPinned, saveVersion, baseRevision } = parsed.data;
    const opId = readIdempotencyKey(req);
    const pHash = hashPayload('PATCH', id, parsed.data);

    const existingReceipt = lookupOperationReceipt(auth.userId, opId, 'PATCH', id, pHash);
    if (existingReceipt.hit) {
      if (existingReceipt.conflict) {
        return reply.code(409).send({ code: 'OP_KEY_REUSED', error: 'Idempotency-Key 已被用于不同请求' });
      }
      return reply.code(existingReceipt.statusCode ?? 200).send(existingReceipt.response);
    }

    const existing = db
      .prepare(
        `SELECT id, title, node_type, content_html, plain_text, note_revision, is_deleted
         FROM nodes WHERE id = ? AND user_id = ?`
      )
      .get(id, auth.userId) as
      | {
          id: string;
          title: string;
          node_type: NodeType;
          content_html: string;
          plain_text: string;
          note_revision: number;
          is_deleted: number;
        }
      | undefined;

    if (!existing || existing.is_deleted !== 0) {
      return reply.code(404).send({ code: 'NODE_UNAVAILABLE', error: '节点不存在或已移入回收站' });
    }

    const nextTitle = title ?? existing.title;
    const nextHtml = contentHtml ?? existing.content_html;
    const nextPlain = plainText ?? existing.plain_text;
    const isNoteNode = existing.node_type === 'note' || existing.node_type === 'markdown';
    const isContentMutation = isNoteNode && (title !== undefined || contentHtml !== undefined || plainText !== undefined);

    if (isContentMutation && baseRevision !== undefined && baseRevision !== existing.note_revision) {
      return reply.code(409).send({
        code: 'NOTE_REVISION_CONFLICT',
        currentRevision: existing.note_revision,
        error: '云端已存在更新的笔记版本，请处理冲突后再同步',
      });
    }

    const nextRevision = isContentMutation ? existing.note_revision + 1 : existing.note_revision;

    const responseBody = db.transaction(() => {
      if (isNoteNode && (contentHtml !== undefined || saveVersion !== undefined)) {
        const verCount = db
          .prepare('SELECT COUNT(1) AS cnt FROM note_versions WHERE node_id = ? AND user_id = ?')
          .get(id, auth.userId) as { cnt: number };
        if (
          verCount.cnt === 0 &&
          existing.content_html.trim() !== '' &&
          (existing.content_html !== nextHtml || existing.title !== nextTitle)
        ) {
          recordNoteVersion(id, auth.userId, existing.title, existing.content_html, existing.plain_text, 'auto');
        }
      }

      db.prepare(
        `UPDATE nodes
         SET title = COALESCE(?, title),
             content_html = COALESCE(?, content_html),
             plain_text = COALESCE(?, plain_text),
             is_pinned = COALESCE(?, is_pinned),
             note_revision = ?,
             updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`
      ).run(
        title ?? null,
        contentHtml ?? null,
        plainText ?? null,
        isPinned === undefined ? null : isPinned ? 1 : 0,
        nextRevision,
        id,
        auth.userId
      );

      if (isNoteNode && (contentHtml !== undefined || saveVersion !== undefined)) {
        recordNoteVersion(id, auth.userId, nextTitle, nextHtml, nextPlain, saveVersion ?? 'auto');
      }

      const updated = db
        .prepare(
          `SELECT id, parent_id, path, rank, title, node_type, section, icon,
                  current_file_id, current_version, note_revision, is_pinned, is_deleted, created_at, updated_at
           FROM nodes WHERE id = ?`
        )
        .get(id) as NodeRow;

      const body = {
        node: mapNode(updated),
        ...(isContentMutation ? { noteRevision: updated.note_revision ?? nextRevision } : {}),
        ...(opId ? { opId } : {}),
      };
      saveOperationReceipt(auth.userId, opId, 'PATCH', id, pHash, 200, body);
      return body;
    })();

    return responseBody;
  });

  // 笔记历史版本列表（仅保留最近 30 天）
  app.get('/api/v1/nodes/:id/note-versions', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const node = db
      .prepare('SELECT id FROM nodes WHERE id = ? AND user_id = ?')
      .get(id, auth.userId) as { id: string } | undefined;
    if (!node) return reply.code(404).send({ error: '节点不存在' });

    pruneExpiredNoteVersions(auth.userId);
    const rows = db
      .prepare(
        `SELECT id, node_id, version, title, content_html, plain_text, change_source, created_at
         FROM note_versions
         WHERE node_id = ? AND user_id = ? AND created_at >= datetime('now', '-30 days')
         ORDER BY version DESC`
      )
      .all(id, auth.userId) as NoteVersionRow[];

    return {
      retentionDays: 30,
      versions: rows.map(mapNoteVersionSummary),
    };
  });

  // 查看单个历史版本完整内容
  app.get('/api/v1/nodes/:id/note-versions/:versionId', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id, versionId } = req.params as { id: string; versionId: string };
    const row = db
      .prepare(
        `SELECT id, node_id, version, title, content_html, plain_text, change_source, created_at
         FROM note_versions
         WHERE id = ? AND node_id = ? AND user_id = ? AND created_at >= datetime('now', '-30 days')`
      )
      .get(versionId, id, auth.userId) as NoteVersionRow | undefined;
    if (!row) return reply.code(404).send({ error: '历史版本不存在或已超过30天保留期' });
    return { version: mapNoteVersionDetail(row) };
  });

  // 恢复到指定历史版本（恢复前自动备份当前内容）
  app.post('/api/v1/nodes/:id/note-versions/:versionId/restore', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id, versionId } = req.params as { id: string; versionId: string };
    const reqBody = (req.body ?? {}) as { baseRevision?: unknown };
    const baseRevision =
      typeof reqBody.baseRevision === 'number' && Number.isInteger(reqBody.baseRevision) && reqBody.baseRevision >= 0
        ? reqBody.baseRevision
        : undefined;

    const target = db
      .prepare(
        `SELECT id, node_id, version, title, content_html, plain_text, change_source, created_at
         FROM note_versions
         WHERE id = ? AND node_id = ? AND user_id = ? AND created_at >= datetime('now', '-30 days')`
      )
      .get(versionId, id, auth.userId) as NoteVersionRow | undefined;
    if (!target) return reply.code(404).send({ error: '历史版本不存在或已超过30天保留期' });

    const current = db
      .prepare('SELECT id, title, content_html, plain_text, note_revision, is_deleted FROM nodes WHERE id = ? AND user_id = ?')
      .get(id, auth.userId) as
      | { id: string; title: string; content_html: string; plain_text: string; note_revision: number; is_deleted: number }
      | undefined;
    if (!current || current.is_deleted !== 0) {
      return reply.code(404).send({ code: 'NODE_UNAVAILABLE', error: '节点不存在或已移入回收站' });
    }

    if (baseRevision !== undefined && baseRevision !== current.note_revision) {
      return reply.code(409).send({
        code: 'NOTE_REVISION_CONFLICT',
        currentRevision: current.note_revision,
        error: '云端已存在更新的笔记版本，无法直接恢复历史版本',
      });
    }

    const nextRevision = current.note_revision + 1;
    db.transaction(() => {
      if (current.content_html !== target.content_html || current.title !== target.title) {
        recordNoteVersion(id, auth.userId, current.title, current.content_html, current.plain_text, 'before_restore');
      }
      db.prepare(
        `UPDATE nodes
         SET title = ?, content_html = ?, plain_text = ?, note_revision = ?, updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`
      ).run(target.title, target.content_html, target.plain_text, nextRevision, id, auth.userId);

      recordNoteVersion(id, auth.userId, target.title, target.content_html, target.plain_text, 'manual');
    })();

    const updated = db
      .prepare(
        `SELECT id, parent_id, path, rank, title, node_type, section, icon,
                current_file_id, current_version, note_revision, is_pinned, is_deleted, created_at, updated_at
         FROM nodes WHERE id = ?`
      )
      .get(id) as NodeRow;

    return {
      node: mapNode(updated),
      noteRevision: updated.note_revision ?? nextRevision,
      contentHtml: target.content_html,
      plainText: target.plain_text,
      restoredFromVersion: target.version,
    };
  });

  const moveSchema = z.object({
    newParentId: z.string().min(1).nullable(),
    prevRank: z.string().nullable().optional(),
    nextRank: z.string().nullable().optional(),
  });

  // SQLite 事务原子移动整棵子树（物化路径前缀替换 + 防循环引用）
  app.patch('/api/v1/nodes/:id/move', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const parsed = moveSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '移动参数错误' });

    const { newParentId, prevRank, nextRank } = parsed.data;
    const opId = readIdempotencyKey(req);
    const pHash = hashPayload('MOVE', id, parsed.data);
    const existingReceipt = lookupOperationReceipt(auth.userId, opId, 'MOVE', id, pHash);
    if (existingReceipt.hit) {
      if (existingReceipt.conflict) {
        return reply.code(409).send({ code: 'OP_KEY_REUSED', error: 'Idempotency-Key 已被用于不同请求' });
      }
      return reply.code(existingReceipt.statusCode ?? 200).send(existingReceipt.response);
    }
    const newRank = rankBetween(prevRank ?? null, nextRank ?? null);

    try {
      const tx = db.transaction(() => {
        const cur = db
          .prepare('SELECT path FROM nodes WHERE id = ? AND user_id = ?')
          .get(id, auth.userId) as { path: string } | undefined;
        if (!cur) throw new Error('NOT_FOUND');

        let newParentPath = '/root/';
        if (newParentId) {
          const target = db
            .prepare('SELECT path FROM nodes WHERE id = ? AND user_id = ?')
            .get(newParentId, auth.userId) as { path: string } | undefined;
          if (!target) throw new Error('PARENT_NOT_FOUND');
          if (target.path.startsWith(cur.path)) throw new Error('CYCLE');
          newParentPath = target.path;
        }

        const newPrefix = `${newParentPath}${id}/`;
        const oldPath = cur.path;
        const oldLen = oldPath.length;

        db.prepare(
          `UPDATE nodes
           SET path = ? || substr(path, ?),
               parent_id = CASE WHEN id = ? THEN ? ELSE parent_id END,
               rank = CASE WHEN id = ? THEN ? ELSE rank END,
               updated_at = datetime('now')
           WHERE user_id = ? AND path LIKE ?`
        ).run(newPrefix, oldLen + 1, id, newParentId, id, newRank, auth.userId, `${oldPath}%`);
      });

      tx();
      const body = { ok: true, rank: newRank, ...(opId ? { opId } : {}) };
      saveOperationReceipt(auth.userId, opId, 'MOVE', id, pHash, 200, body);
      return body;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'NOT_FOUND') return reply.code(404).send({ error: '待移动节点不存在' });
      if (msg === 'PARENT_NOT_FOUND') return reply.code(404).send({ error: '目标父节点不存在' });
      if (msg === 'CYCLE') return reply.code(400).send({ error: '不能将目录移动到自身或子目录下' });
      return reply.code(500).send({ error: '移动节点失败' });
    }
  });

  app.delete('/api/v1/nodes/:id', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const opId = readIdempotencyKey(req);
    const pHash = hashPayload('DELETE', id, {});
    const existingReceipt = lookupOperationReceipt(auth.userId, opId, 'DELETE', id, pHash);
    if (existingReceipt.hit) {
      if (existingReceipt.conflict) {
        return reply.code(409).send({ code: 'OP_KEY_REUSED', error: 'Idempotency-Key 已被用于不同请求' });
      }
      return reply.code(existingReceipt.statusCode ?? 200).send(existingReceipt.response);
    }

    const cur = db
      .prepare('SELECT path FROM nodes WHERE id = ? AND user_id = ?')
      .get(id, auth.userId) as { path: string } | undefined;
    if (!cur) return reply.code(404).send({ code: 'NODE_UNAVAILABLE', error: '节点不存在' });

    const body = db.transaction(() => {
      db.prepare(
        `UPDATE nodes SET is_deleted = 1, deleted_at = datetime('now'), updated_at = datetime('now')
         WHERE user_id = ? AND path LIKE ?`
      ).run(auth.userId, `${cur.path}%`);
      const resBody = { ok: true, ...(opId ? { opId } : {}) };
      saveOperationReceipt(auth.userId, opId, 'DELETE', id, pHash, 200, resBody);
      return resBody;
    })();

    return body;
  });

  app.post('/api/v1/nodes/:id/restore', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const cur = db
      .prepare('SELECT id, parent_id, path FROM nodes WHERE id = ? AND user_id = ?')
      .get(id, auth.userId) as { id: string; parent_id: string | null; path: string } | undefined;
    if (!cur) return reply.code(404).send({ error: '节点不存在' });

    let movedToRoot = false;
    db.transaction(() => {
      let needMoveToRoot = false;
      if (cur.parent_id) {
        const parent = db
          .prepare('SELECT is_deleted FROM nodes WHERE id = ? AND user_id = ?')
          .get(cur.parent_id, auth.userId) as { is_deleted: number } | undefined;
        if (!parent || parent.is_deleted === 1) {
          needMoveToRoot = true;
        }
      }

      if (needMoveToRoot) {
        movedToRoot = true;
        const newPrefix = `/root/${cur.id}/`;
        const oldLen = cur.path.length;
        db.prepare(
          `UPDATE nodes
           SET path = ? || substr(path, ?),
               parent_id = CASE WHEN id = ? THEN NULL ELSE parent_id END,
               is_deleted = 0,
               deleted_at = NULL,
               updated_at = datetime('now')
           WHERE user_id = ? AND path LIKE ?`
        ).run(newPrefix, oldLen + 1, cur.id, auth.userId, `${cur.path}%`);
      } else {
        db.prepare(
          `UPDATE nodes SET is_deleted = 0, deleted_at = NULL, updated_at = datetime('now')
           WHERE user_id = ? AND path LIKE ?`
        ).run(auth.userId, `${cur.path}%`);
      }
    })();

    return { ok: true, movedToRoot };
  });

  // 永久删除单个回收站节点及其子树
  app.delete('/api/v1/nodes/:id/permanent', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const cur = db
      .prepare('SELECT path FROM nodes WHERE id = ? AND user_id = ? AND is_deleted = 1')
      .get(id, auth.userId) as { path: string } | undefined;
    if (!cur) return reply.code(404).send({ error: '回收站中未找到该节点' });

    const info = db
      .prepare('DELETE FROM nodes WHERE user_id = ? AND is_deleted = 1 AND path LIKE ?')
      .run(auth.userId, `${cur.path}%`);
    return { ok: true, deletedCount: info.changes };
  });

  // 回收站自动清理周期设置
  app.get('/api/v1/trash/settings', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const purgedCount = purgeExpiredTrash(auth.userId);
    return {
      retentionDays: getTrashRetentionDays(auth.userId),
      purgedCount,
    };
  });

  app.patch('/api/v1/trash/settings', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const body = (req.body || {}) as { retentionDays?: number };
    const days = Number(body.retentionDays);
    if (![0, 7, 30, 90].includes(days)) {
      return reply.code(400).send({ error: 'retentionDays 仅支持 0、7、30 或 90' });
    }
    const retentionDays = setTrashRetentionDays(auth.userId, days);
    const purgedCount = purgeExpiredTrash(auth.userId);
    return { ok: true, retentionDays, purgedCount };
  });

  // 一键清空回收站
  app.delete('/api/v1/trash', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const info = db
      .prepare('DELETE FROM nodes WHERE user_id = ? AND is_deleted = 1')
      .run(auth.userId);
    return { ok: true, deletedCount: info.changes };
  });

  function escapeRegexStr(raw: string): string {
    return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildSearchRegExp(
    rawQuery: string,
    opts: { caseSensitive: boolean; wholeWord: boolean; regex: boolean }
  ): { re: RegExp | null; error?: string } {
    if (!rawQuery) return { re: null };
    let source = opts.regex ? rawQuery : escapeRegexStr(rawQuery);
    if (opts.wholeWord) {
      source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
    }
    const flags = opts.caseSensitive ? 'gu' : 'giu';
    if (opts.regex) {
      if (source.length > 200) {
        return { re: null, error: '正则表达式过长（最多 200 字符）' };
      }
      // 拦截常见嵌套量词回溯（如 (a+)+、(a*)*、(a+){2,}），防止 ReDoS 阻塞事件循环
      if (/\([^()]*([+*?]|\{\d+,\d*\})[^()]*\)\s*([+*?]|\{\d+,\d*\})/.test(source)) {
        return { re: null, error: '正则表达式包含嵌套量词，存在回溯性能风险，请简化表达式' };
      }
    }
    try {
      return { re: new RegExp(source, flags) };
    } catch (err) {
      return { re: null, error: err instanceof Error ? err.message : '正则表达式语法错误' };
    }
  }

  function matchFilterList(fullPath: string, rawList: string): boolean {
    const tokens = rawList
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (tokens.length === 0) return false;
    const lowerPath = fullPath.toLowerCase();
    for (const token of tokens) {
      if (token.includes('*') || token.includes('?')) {
        const globRe = new RegExp(
          '^' +
            token
              .toLowerCase()
              .replace(/[.+^${}()|[\]\\]/g, '\\$&')
              .replace(/\*/g, '.*')
              .replace(/\?/g, '.') +
            '$'
        );
        const fileName = lowerPath.split('/').pop() || lowerPath;
        if (globRe.test(lowerPath) || globRe.test(fileName)) return true;
      } else if (lowerPath.includes(token.toLowerCase())) {
        return true;
      }
    }
    return false;
  }

  function extractLineMatches(
    text: string,
    re: RegExp,
    maxPerFile = 25
  ): { matches: Array<{ line: number; text: string; matchStart: number; matchEnd: number }>; total: number } {
    const matches: Array<{ line: number; text: string; matchStart: number; matchEnd: number }> = [];
    let total = 0;
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i];
      if (!lineText) continue;
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(lineText)) !== null) {
        const matchedStr = m[0];
        if (matchedStr.length === 0) {
          re.lastIndex += 1;
          if (re.lastIndex > lineText.length) break;
          continue;
        }
        total += 1;
        if (matches.length < maxPerFile) {
          const rawStart = m.index;
          const rawEnd = m.index + matchedStr.length;
          const winStart = Math.max(0, rawStart - 36);
          const winEnd = Math.min(lineText.length, rawEnd + 72);
          const prefix = winStart > 0 ? '…' : '';
          const suffix = winEnd < lineText.length ? '…' : '';
          const sliced = prefix + lineText.slice(winStart, winEnd) + suffix;
          const offsetDelta = prefix.length - winStart;
          matches.push({
            line: i + 1,
            text: sliced,
            matchStart: rawStart + offsetDelta,
            matchEnd: rawEnd + offsetDelta,
          });
        }
      }
    }
    return { matches, total };
  }

  // 全文检索（VS Code 风格：支持 FTS5 + 区分大小写/全词匹配/正则/包含排除路径过滤 + 按行展开精确命中）
  app.get('/api/v1/search', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const {
      q = '',
      types,
      caseSensitive: csRaw,
      wholeWord: wwRaw,
      regex: rxRaw,
      include = '',
      exclude = '',
    } = req.query as {
      q?: string;
      types?: string;
      caseSensitive?: string;
      wholeWord?: string;
      regex?: string;
      include?: string;
      exclude?: string;
    };
    const keyword = q;
    if (!keyword.trim()) return { hits: [], totalMatches: 0, totalFiles: 0 };

    const caseSensitive = csRaw === '1' || csRaw === 'true';
    const wholeWord = wwRaw === '1' || wwRaw === 'true';
    const useRegex = rxRaw === '1' || rxRaw === 'true';

    const { re: compiledRe, error: regexError } = buildSearchRegExp(keyword, {
      caseSensitive,
      wholeWord,
      regex: useRegex,
    });
    if (!compiledRe) {
      return { hits: [], totalMatches: 0, totalFiles: 0, regexError: regexError || '无效的搜索表达式' };
    }

    const typeList = types
      ? types.split(',').filter((t) => ['folder', 'note', 'markdown', 'docx', 'xlsx', 'pdf'].includes(t))
      : [];

    const typeClause =
      typeList.length > 0 ? `AND n.node_type IN (${typeList.map(() => '?').join(',')})` : '';

    type SearchRow = {
      id: string;
      path: string;
      title: string;
      node_type: NodeType;
      plain_text: string;
      updated_at: string;
    };

    const mergedMap = new Map<string, SearchRow>();

    if (useRegex) {
      // 正则模式直接拉取用户未删除文档做精确正则扫描（最多 500 篇）
      const allRows = db
        .prepare(
          `SELECT n.id, n.path, n.title, n.node_type, n.plain_text, n.updated_at
           FROM nodes n
           WHERE n.user_id = ? AND n.is_deleted = 0
             ${typeClause}
           ORDER BY n.updated_at DESC
           LIMIT 500`
        )
        .all(auth.userId, ...typeList) as SearchRow[];
      for (const r of allRows) mergedMap.set(r.id, r);
    } else {
      const trimmed = keyword.trim();
      if (fts5Available) {
        const ftsTokens = trimmed
          .split(/\s+/)
          .map((t) => t.replace(/["'*^():-]/g, '').trim())
          .filter(Boolean);
        if (ftsTokens.length > 0) {
          const ftsMatch = ftsTokens.map((t) => `"${t}"*`).join(' AND ');
          try {
            const ftsRows = db
              .prepare(
                `SELECT n.id, n.path, n.title, n.node_type, n.plain_text, n.updated_at
                 FROM nodes_fts f
                 JOIN nodes n ON n.id = f.node_id
                 WHERE f.user_id = ? AND n.user_id = ? AND n.is_deleted = 0
                   AND nodes_fts MATCH ?
                   ${typeClause}
                 ORDER BY bm25(nodes_fts, 4.0, 1.0), n.updated_at DESC
                 LIMIT 80`
              )
              .all(auth.userId, auth.userId, ftsMatch, ...typeList) as SearchRow[];
            for (const r of ftsRows) mergedMap.set(r.id, r);
          } catch {
            // FTS5 语法异常时自动回退至 LIKE
          }
        }
      }

      if (mergedMap.size < 80) {
        const pattern = `%${trimmed}%`;
        const likeRows = db
          .prepare(
            `SELECT n.id, n.path, n.title, n.node_type, n.plain_text, n.updated_at
             FROM nodes n
             WHERE n.user_id = ? AND n.is_deleted = 0
               AND (n.title LIKE ? OR n.plain_text LIKE ?)
               ${typeClause}
             ORDER BY (CASE WHEN n.title LIKE ? THEN 0 ELSE 1 END), n.updated_at DESC
             LIMIT 80`
          )
          .all(auth.userId, pattern, pattern, ...typeList, pattern) as SearchRow[];
        for (const r of likeRows) {
          if (!mergedMap.has(r.id)) mergedMap.set(r.id, r);
        }
      }
    }

    const candidateRows = Array.from(mergedMap.values());

    // 收集候选路径祖先标题，供面包屑与 include/exclude 过滤使用
    const ancestorIds = new Set<string>();
    for (const r of candidateRows) {
      const parts = r.path.split('/').filter((seg) => seg && seg !== 'root' && seg !== r.id);
      for (const pid of parts) ancestorIds.add(pid);
    }

    const titleMap = new Map<string, string>();
    if (ancestorIds.size > 0) {
      const ids = Array.from(ancestorIds);
      const ancRows = db
        .prepare(`SELECT id, title FROM nodes WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`)
        .all(auth.userId, ...ids) as Array<{ id: string; title: string }>;
      for (const a of ancRows) titleMap.set(a.id, a.title);
    }

    const hasInclude = include.trim().length > 0;
    const hasExclude = exclude.trim().length > 0;

    const hits: Array<{
      id: string;
      title: string;
      nodeType: NodeType;
      breadcrumb: string[];
      snippet: string;
      updatedAt: string;
      matchCount: number;
      matches: Array<{ line: number; text: string; matchStart: number; matchEnd: number }>;
    }> = [];

    let totalMatches = 0;
    const scanDeadline = Date.now() + 1500;

    for (const r of candidateRows) {
      if (Date.now() > scanDeadline) break;
      const breadcrumb = r.path
        .split('/')
        .filter((seg) => seg && seg !== 'root' && seg !== r.id)
        .map((pid) => titleMap.get(pid))
        .filter((t): t is string => Boolean(t));
      const fullPath = [...breadcrumb, r.title].join('/');

      if (hasInclude && !matchFilterList(fullPath, include)) continue;
      if (hasExclude && matchFilterList(fullPath, exclude)) continue;

      compiledRe.lastIndex = 0;
      const titleMatched = compiledRe.test(r.title);
      const { matches, total: bodyCount } = extractLineMatches(r.plain_text || '', compiledRe, 20);

      if (!titleMatched && bodyCount === 0) continue;

      const matchCount = bodyCount + (titleMatched && bodyCount === 0 ? 1 : 0);
      totalMatches += matchCount;

      const snippet =
        matches.length > 0
          ? matches[0].text
          : (r.plain_text || '').slice(0, 80).replace(/\s+/g, ' ');

      hits.push({
        id: r.id,
        title: r.title,
        nodeType: r.node_type,
        breadcrumb,
        snippet,
        updatedAt: r.updated_at,
        matchCount,
        matches,
      });

      if (hits.length >= 60) break;
    }

    return { hits, totalMatches, totalFiles: hits.length };
  });

  // 跨文档批量查找替换（VS Code Ctrl+Shift+H 风格，仅作用于 note / markdown 文本类节点）
  app.post('/api/v1/search/replace', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const body = (req.body || {}) as {
      query?: string;
      replaceWith?: string;
      caseSensitive?: boolean;
      wholeWord?: boolean;
      regex?: boolean;
      nodeIds?: string[];
    };

    const query = typeof body.query === 'string' ? body.query : '';
    const replaceWith = typeof body.replaceWith === 'string' ? body.replaceWith : '';
    const nodeIds = Array.isArray(body.nodeIds)
      ? Array.from(new Set(body.nodeIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))).slice(0, 100)
      : [];

    if (!query) {
      return reply.code(400).send({ error: '查找内容不能为空' });
    }
    if (nodeIds.length === 0) {
      return reply.code(400).send({ error: '请至少选择一个需要替换的文档' });
    }

    const { re, error } = buildSearchRegExp(query, {
      caseSensitive: Boolean(body.caseSensitive),
      wholeWord: Boolean(body.wholeWord),
      regex: Boolean(body.regex),
    });
    if (!re) {
      return reply.code(400).send({ error: error || '无效的正则表达式' });
    }

    const placeholders = nodeIds.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT id, title, node_type, content_html, plain_text, note_revision
         FROM nodes
         WHERE user_id = ? AND is_deleted = 0 AND node_type IN ('markdown', 'note')
           AND id IN (${placeholders})`
      )
      .all(auth.userId, ...nodeIds) as Array<{
      id: string;
      title: string;
      node_type: NodeType;
      content_html: string;
      plain_text: string;
      note_revision: number;
    }>;

    const now = new Date().toISOString();
    const updatedNodeIds: string[] = [];
    let replacedCount = 0;

    const escapeHtmlText = (raw: string): string =>
      raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const replaceHtmlTextNodes = (html: string, pattern: RegExp, rep: string): string => {
      // 仅替换 HTML 标签外部的纯文本片段，并对替换文本进行 HTML 转义，防止破坏结构或注入标签
      const safeRep = escapeHtmlText(rep);
      return html.replace(/(^|>)([^<]+)(?=<|$)/g, (_full, gt: string, segment: string) => {
        pattern.lastIndex = 0;
        const nextSeg = body.regex ? segment.replace(pattern, safeRep) : segment.replace(pattern, () => safeRep);
        return `${gt}${nextSeg}`;
      });
    };

    const updateStmt = db.prepare(
      `UPDATE nodes
       SET content_html = ?, plain_text = ?, note_revision = note_revision + 1, updated_at = ?
       WHERE id = ? AND user_id = ?`
    );

    const tx = db.transaction(() => {
      for (const row of rows) {
        const srcPlain = row.plain_text || '';
        re.lastIndex = 0;
        let fileCount = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(srcPlain)) !== null) {
          if (m[0].length === 0) {
            re.lastIndex += 1;
            if (re.lastIndex > srcPlain.length) break;
            continue;
          }
          fileCount += 1;
        }
        if (fileCount === 0) continue;

        re.lastIndex = 0;
        const nextPlain = body.regex
          ? srcPlain.replace(re, replaceWith)
          : srcPlain.replace(re, () => replaceWith);

        let nextHtml = row.content_html || '';
        if (row.node_type === 'note') {
          nextHtml = replaceHtmlTextNodes(nextHtml, re, replaceWith);
        } else {
          // Markdown 节点前端优先读 plainText 原文，contentHtml 同步更新为转义后安全文本
          nextHtml = `<pre><code>${nextPlain
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')}</code></pre>`;
        }

        updateStmt.run(nextHtml, nextPlain, now, row.id, auth.userId);
        updatedNodeIds.push(row.id);
        replacedCount += fileCount;
      }
    });
    tx();

    return {
      ok: true,
      replacedFiles: updatedNodeIds.length,
      replacedCount,
      updatedNodeIds,
    };
  });
}
