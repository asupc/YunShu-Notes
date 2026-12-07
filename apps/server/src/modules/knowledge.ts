import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { BacklinkItem, NodeType, NoteTemplateItem, ReadingProgress, TagSummary } from '@yunshu/shared';
import { db } from '../db';
import { requireAuth } from './auth';

const BUILTIN_TEMPLATES: NoteTemplateItem[] = [
  {
    id: 'builtin-weekly',
    title: '工作周报',
    nodeType: 'markdown',
    isBuiltin: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    contentHtml: '',
    plainText: `# {{title}}（{{date}}）\n\n## 本周完成\n- [x] \n- [ ] \n\n## 关键指标与进展\n| 事项 | 当前状态 | 说明 |\n| :--- | :--- | :--- |\n|  | 进行中 |  |\n\n## 风险与阻塞\n- \n\n## 下周计划\n1. \n2. \n\n#周报\n`,
  },
  {
    id: 'builtin-meeting',
    title: '会议纪要',
    nodeType: 'markdown',
    isBuiltin: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    contentHtml: '',
    plainText: `# {{title}}\n\n- **时间**：{{datetime}}（{{weekday}}）\n- **参会人**：\n- **主题**：\n\n## 讨论要点\n1. \n\n## 决议与待办（Action Items）\n- [ ] 负责人：｜截止时间：\n\n#会议纪要\n`,
  },
  {
    id: 'builtin-rfc',
    title: '技术架构设计',
    nodeType: 'markdown',
    isBuiltin: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    contentHtml: '',
    plainText: `# {{title}}\n\n> 日期：{{date}}\n\n## 1. 背景与目标\n- \n\n## 2. 总体架构\n\`\`\`mermaid\ngraph LR\n  Client[客户端] --> API[网关/服务端]\n  API --> DB[(数据库)]\n\`\`\`\n\n## 3. 核心数据结构与接口\n- \n\n## 4. 风险评估与回滚方案\n- \n\n#架构设计\n`,
  },
  {
    id: 'builtin-postmortem',
    title: '故障复盘报告',
    nodeType: 'markdown',
    isBuiltin: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    contentHtml: '',
    plainText: `# {{title}}（{{date}}）\n\n## 影响范围与持续时间\n- **影响模块**：\n- **故障时长**：\n\n## 时间线\n- \`HH:MM\` 告警触发\n- \`HH:MM\` 定位原因并恢复\n\n## 根因分析（5 Whys）\n1. \n\n## 改进措施\n- [ ] 短期止血：\n- [ ] 长期防呆：\n\n#故障复盘\n`,
  },
];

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

  // 3. 文档模板库（内置模板 + 用户自定义模板）
  app.get('/api/v1/templates', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const rows = db
      .prepare(
        `SELECT id, title, node_type, content_html, plain_text, created_at
         FROM note_templates
         WHERE user_id = ?
         ORDER BY created_at DESC`
      )
      .all(auth.userId) as Array<{
      id: string;
      title: string;
      node_type: 'note' | 'markdown';
      content_html: string;
      plain_text: string;
      created_at: string;
    }>;

    const custom: NoteTemplateItem[] = rows.map((r) => ({
      id: r.id,
      title: r.title,
      nodeType: r.node_type,
      contentHtml: r.content_html,
      plainText: r.plain_text,
      isBuiltin: false,
      createdAt: r.created_at,
    }));

    return { templates: [...custom, ...BUILTIN_TEMPLATES] };
  });

  app.post('/api/v1/templates', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const body = (req.body || {}) as {
      title?: string;
      nodeType?: 'note' | 'markdown';
      contentHtml?: string;
      plainText?: string;
    };
    const title = (body.title || '').trim().slice(0, 80);
    if (!title) return reply.code(400).send({ error: '模板名称不能为空' });
    const nodeType = body.nodeType === 'note' ? 'note' : 'markdown';
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO note_templates (id, user_id, title, node_type, content_html, plain_text, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, auth.userId, title, nodeType, body.contentHtml ?? '', body.plainText ?? '', now);

    const template: NoteTemplateItem = {
      id,
      title,
      nodeType,
      contentHtml: body.contentHtml ?? '',
      plainText: body.plainText ?? '',
      isBuiltin: false,
      createdAt: now,
    };
    return reply.code(201).send({ template });
  });

  app.delete('/api/v1/templates/:id', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const info = db
      .prepare('DELETE FROM note_templates WHERE id = ? AND user_id = ?')
      .run(id, auth.userId);
    if (info.changes === 0) return reply.code(404).send({ error: '自定义模板不存在' });
    return { ok: true };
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
