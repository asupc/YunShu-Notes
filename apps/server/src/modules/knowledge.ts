import type { FastifyInstance } from 'fastify';
import type { BacklinkItem, NodeType, ReadingProgress, TagSummary } from '@yunshu/shared';
import { db } from '../db';
import { requireAuth } from './auth';

function extractInlineTags(text: string): string[] {
  if (!text) return [];
  // 匹配空白或行首后的 #标签（排除 Markdown 标题 ## 与纯数字如 #123 或颜色 #fff）
  const matches = text.matchAll(/(?:^|[\s，。；、])#([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9_-]{0,29})/g);
  const set = new Set<string>();
  for (const m of matches) {
    const tag = (m[1] || '').trim();
    if (!tag || /^[0-9a-fA-F]{3,8}$/.test(tag)) continue;
    set.add(tag);
  }
  return Array.from(set);
}

export async function registerKnowledgeRoutes(app: FastifyInstance) {
  // 1. 反向链接查询：查找所有引用了 [[当前标题]] 或 yunshu://node/<id> 的文档
  app.get('/api/v1/nodes/:id/backlinks', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };

    const target = db
      .prepare('SELECT id, title FROM nodes WHERE id = ? AND user_id = ? AND is_deleted = 0')
      .get(id, auth.userId) as { id: string; title: string } | undefined;
    if (!target) return reply.code(404).send({ error: '节点不存在' });

    const wikiPattern = `%[[${target.title}]]%`;
    const uriPattern = `%yunshu://node/${target.id}%`;

    const rows = db
      .prepare(
        `SELECT id, title, node_type, plain_text, content_html, updated_at
         FROM nodes
         WHERE user_id = ? AND is_deleted = 0 AND id != ?
           AND (
             plain_text LIKE ? OR content_html LIKE ?
             OR plain_text LIKE ? OR content_html LIKE ?
           )
         ORDER BY updated_at DESC
         LIMIT 50`
      )
      .all(auth.userId, id, wikiPattern, wikiPattern, uriPattern, uriPattern) as Array<{
      id: string;
      title: string;
      node_type: NodeType;
      plain_text: string;
      content_html: string;
      updated_at: string;
    }>;

    const wikiNeedle = `[[${target.title}]]`.toLowerCase();
    const uriNeedle = `yunshu://node/${target.id}`.toLowerCase();

    const backlinks: BacklinkItem[] = rows.map((r) => {
      const plain = r.plain_text || '';
      const lower = plain.toLowerCase();
      let idx = lower.indexOf(wikiNeedle);
      if (idx < 0) idx = lower.indexOf(uriNeedle);
      const snippet =
        idx >= 0
          ? plain.slice(Math.max(0, idx - 24), idx + 84).replace(/\s+/g, ' ').trim()
          : plain.slice(0, 96).replace(/\s+/g, ' ').trim();
      return {
        sourceId: r.id,
        sourceTitle: r.title,
        sourceType: r.node_type,
        snippet,
        updatedAt: r.updated_at,
      };
    });

    return { backlinks };
  });

  // 2. 全工作区标签聚合（融合手动标签 node_tags + 正文内联 #标签）
  app.get('/api/v1/tags', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;

    const tagMap = new Map<string, Set<string>>();
    const addTag = (tag: string, nodeId: string) => {
      const clean = tag.trim().replace(/^#+/, '');
      if (!clean) return;
      let s = tagMap.get(clean);
      if (!s) {
        s = new Set<string>();
        tagMap.set(clean, s);
      }
      s.add(nodeId);
    };

    const manualRows = db
      .prepare(
        `SELECT t.node_id, t.tag
         FROM node_tags t
         JOIN nodes n ON n.id = t.node_id
         WHERE t.user_id = ? AND n.is_deleted = 0`
      )
      .all(auth.userId) as Array<{ node_id: string; tag: string }>;
    for (const r of manualRows) addTag(r.tag, r.node_id);

    const textRows = db
      .prepare(
        `SELECT id, plain_text FROM nodes
         WHERE user_id = ? AND is_deleted = 0 AND node_type IN ('note','markdown') AND plain_text LIKE '%#%'`
      )
      .all(auth.userId) as Array<{ id: string; plain_text: string }>;
    for (const r of textRows) {
      for (const t of extractInlineTags(r.plain_text)) {
        addTag(t, r.id);
      }
    }

    const tags: TagSummary[] = Array.from(tagMap.entries())
      .map(([tag, set]) => ({
        tag,
        count: set.size,
        nodeIds: Array.from(set),
      }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));

    return { tags };
  });

  // 获取单节点标签（手动 + 内联去重）
  app.get('/api/v1/nodes/:id/tags', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const node = db
      .prepare('SELECT id, plain_text FROM nodes WHERE id = ? AND user_id = ? AND is_deleted = 0')
      .get(id, auth.userId) as { id: string; plain_text: string } | undefined;
    if (!node) return reply.code(404).send({ error: '节点不存在' });

    const manual = (
      db
        .prepare('SELECT tag FROM node_tags WHERE user_id = ? AND node_id = ? ORDER BY tag ASC')
        .all(auth.userId, id) as Array<{ tag: string }>
    ).map((r) => r.tag);
    const inline = extractInlineTags(node.plain_text);
    return {
      manualTags: manual,
      inlineTags: inline,
      tags: Array.from(new Set([...manual, ...inline])),
    };
  });

  // 设置单节点手动标签
  app.put('/api/v1/nodes/:id/tags', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const body = (req.body || {}) as { tags?: string[] };
    const exists = db
      .prepare('SELECT id FROM nodes WHERE id = ? AND user_id = ? AND is_deleted = 0')
      .get(id, auth.userId);
    if (!exists) return reply.code(404).send({ error: '节点不存在' });

    const cleanTags = Array.from(
      new Set(
        (Array.isArray(body.tags) ? body.tags : [])
          .map((t) => String(t).trim().replace(/^#+/, '').slice(0, 32))
          .filter(Boolean)
      )
    ).slice(0, 30);

    db.transaction(() => {
      db.prepare('DELETE FROM node_tags WHERE user_id = ? AND node_id = ?').run(auth.userId, id);
      const ins = db.prepare('INSERT OR IGNORE INTO node_tags (user_id, node_id, tag) VALUES (?, ?, ?)');
      for (const tag of cleanTags) {
        ins.run(auth.userId, id, tag);
      }
    })();

    return { ok: true, manualTags: cleanTags };
  });

  // 4. PDF & Word 断点续读进度持久化（跨端同步）
  app.get('/api/v1/nodes/:id/reading-progress', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const row = db
      .prepare(
        `SELECT node_id, page, total_pages, scroll_ratio, heading_text, updated_at
         FROM reading_progress
         WHERE user_id = ? AND node_id = ?`
      )
      .get(auth.userId, id) as
      | {
          node_id: string;
          page: number | null;
          total_pages: number | null;
          scroll_ratio: number | null;
          heading_text: string | null;
          updated_at: string;
        }
      | undefined;

    if (!row) return { progress: null };
    const progress: ReadingProgress = {
      nodeId: row.node_id,
      page: row.page ?? undefined,
      totalPages: row.total_pages ?? undefined,
      scrollRatio: row.scroll_ratio ?? undefined,
      headingText: row.heading_text ?? undefined,
      updatedAt: row.updated_at,
    };
    return { progress };
  });

  app.put('/api/v1/nodes/:id/reading-progress', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const body = (req.body || {}) as {
      page?: number;
      totalPages?: number;
      scrollRatio?: number;
      headingText?: string;
    };
    const exists = db
      .prepare('SELECT id FROM nodes WHERE id = ? AND user_id = ? AND is_deleted = 0')
      .get(id, auth.userId);
    if (!exists) return reply.code(404).send({ error: '节点不存在' });

    const page = typeof body.page === 'number' && Number.isFinite(body.page) && body.page >= 1 ? Math.floor(body.page) : null;
    const totalPages =
      typeof body.totalPages === 'number' && Number.isFinite(body.totalPages) && body.totalPages >= 1
        ? Math.floor(body.totalPages)
        : null;
    const scrollRatio =
      typeof body.scrollRatio === 'number' && Number.isFinite(body.scrollRatio)
        ? Math.min(1, Math.max(0, body.scrollRatio))
        : null;
    const headingText = typeof body.headingText === 'string' ? body.headingText.trim().slice(0, 160) : null;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO reading_progress (user_id, node_id, page, total_pages, scroll_ratio, heading_text, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, node_id) DO UPDATE SET
         page = COALESCE(excluded.page, reading_progress.page),
         total_pages = COALESCE(excluded.total_pages, reading_progress.total_pages),
         scroll_ratio = COALESCE(excluded.scroll_ratio, reading_progress.scroll_ratio),
         heading_text = COALESCE(excluded.heading_text, reading_progress.heading_text),
         updated_at = excluded.updated_at`
    ).run(auth.userId, id, page, totalPages, scrollRatio, headingText, now);

    return {
      ok: true,
      progress: {
        nodeId: id,
        page: page ?? undefined,
        totalPages: totalPages ?? undefined,
        scrollRatio: scrollRatio ?? undefined,
        headingText: headingText ?? undefined,
        updatedAt: now,
      } satisfies ReadingProgress,
    };
  });
}
