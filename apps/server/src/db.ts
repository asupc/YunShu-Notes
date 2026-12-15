import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config';

fs.mkdirSync(path.dirname(config.sqlitePath), { recursive: true });
fs.mkdirSync(config.filesDir, { recursive: true });
fs.mkdirSync(config.previewsDir, { recursive: true });

export const db: Database.Database = new Database(config.sqlitePath);

// 开启 WAL 模式与外键约束，提升多端并发读写性能
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

const INIT_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  display_name  TEXT NOT NULL DEFAULT '默认用户',
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sync_devices (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name   TEXT NOT NULL,
  platform      TEXT NOT NULL CHECK (platform IN ('web','windows','macos','linux','android')),
  last_seen_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS nodes (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id       TEXT REFERENCES nodes(id) ON DELETE CASCADE,
  path            TEXT NOT NULL,
  rank            TEXT NOT NULL,
  title           TEXT NOT NULL,
  node_type       TEXT NOT NULL CHECK (node_type IN ('folder','note','markdown','docx','xlsx','pdf')),
  section         TEXT NOT NULL DEFAULT 'notes' CHECK (section IN ('notes','docs')),
  icon            TEXT,
  yjs_state       BLOB,
  content_html    TEXT NOT NULL DEFAULT '',
  current_file_id TEXT,
  current_version INTEGER NOT NULL DEFAULT 1,
  plain_text      TEXT NOT NULL DEFAULT '',
  is_pinned       INTEGER NOT NULL DEFAULT 0,
  is_deleted      INTEGER NOT NULL DEFAULT 0,
  deleted_at      TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_nodes_user_path ON nodes (user_id, path);
CREATE INDEX IF NOT EXISTS idx_nodes_parent_rank ON nodes (user_id, parent_id, rank) WHERE is_deleted = 0;
CREATE INDEX IF NOT EXISTS idx_nodes_updated ON nodes (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS node_files (
  id              TEXT PRIMARY KEY,
  node_id         TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  file_name       TEXT NOT NULL,
  mime_type       TEXT NOT NULL,
  file_size       INTEGER NOT NULL,
  sha256          TEXT NOT NULL,
  storage_key     TEXT NOT NULL,
  preview_pdf_key TEXT,
  preview_status  TEXT NOT NULL DEFAULT 'pending' CHECK (preview_status IN ('pending','ready','failed')),
  source_device   TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (node_id, version)
);

CREATE INDEX IF NOT EXISTS idx_node_files_sha256 ON node_files (sha256);
CREATE INDEX IF NOT EXISTS idx_node_files_node_ver ON node_files (node_id, version DESC);

CREATE TABLE IF NOT EXISTS note_versions (
  id             TEXT PRIMARY KEY,
  node_id        TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version        INTEGER NOT NULL,
  title          TEXT NOT NULL,
  content_html   TEXT NOT NULL,
  plain_text     TEXT NOT NULL,
  change_source  TEXT NOT NULL DEFAULT 'auto' CHECK (change_source IN ('auto','manual','before_restore')),
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_note_versions_node_created ON note_versions (node_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_note_versions_node_ver ON note_versions (node_id, version DESC);

CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS operation_receipts (
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  op_id         TEXT NOT NULL,
  method        TEXT NOT NULL,
  target_id     TEXT,
  payload_hash  TEXT NOT NULL,
  status_code   INTEGER NOT NULL,
  response_json TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, op_id)
);

CREATE INDEX IF NOT EXISTS idx_operation_receipts_created ON operation_receipts (created_at DESC);

CREATE TABLE IF NOT EXISTS inbox_items (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  capture_id       TEXT NOT NULL,
  text             TEXT NOT NULL,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  archived_at      TEXT,
  archived_node_id TEXT,
  UNIQUE (user_id, capture_id)
);

CREATE INDEX IF NOT EXISTS idx_inbox_items_list ON inbox_items (user_id, archived_at, created_at DESC, id DESC);


CREATE TABLE IF NOT EXISTS import_jobs (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_type     TEXT NOT NULL CHECK (source_type IN ('graph_api','onepkg_local')),
  target_node_id  TEXT REFERENCES nodes(id) ON DELETE SET NULL,
  status          TEXT NOT NULL CHECK (status IN ('queued','running','paused','done','failed')),
  total_pages     INTEGER NOT NULL DEFAULT 0,
  imported_pages  INTEGER NOT NULL DEFAULT 0,
  failed_pages    INTEGER NOT NULL DEFAULT 0,
  cursor_state    TEXT NOT NULL DEFAULT '{}',
  error_log       TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

db.exec(INIT_SQL);

// 平滑迁移：为已有数据库补充 section 列，并将历史 Office/PDF 文档及纯文档目录自动归入 'docs'
const nodeCols = db.prepare('PRAGMA table_info(nodes)').all() as Array<{ name: string }>;
if (!nodeCols.some((c) => c.name === 'section')) {
  db.exec(`ALTER TABLE nodes ADD COLUMN section TEXT NOT NULL DEFAULT 'notes'`);
  db.exec(`UPDATE nodes SET section = 'docs' WHERE node_type IN ('docx','xlsx','pdf')`);
  // 若旧目录子树下仅包含文档而不包含任何笔记，则同步归入 docs
  db.exec(`
    UPDATE nodes
    SET section = 'docs'
    WHERE node_type = 'folder'
      AND EXISTS (
        SELECT 1 FROM nodes AS child
        WHERE child.user_id = nodes.user_id
          AND child.path LIKE nodes.path || '%'
          AND child.node_type IN ('docx','xlsx','pdf')
      )
      AND NOT EXISTS (
        SELECT 1 FROM nodes AS child
        WHERE child.user_id = nodes.user_id
          AND child.path LIKE nodes.path || '%'
          AND child.node_type IN ('note','markdown')
      )
  `);
}

// 平滑迁移：为 nodes 补充 note_revision 并发控制列（仅 note/markdown 使用）
const nodeColsRev = db.prepare('PRAGMA table_info(nodes)').all() as Array<{ name: string }>;
if (!nodeColsRev.some((c) => c.name === 'note_revision')) {
  db.exec(`ALTER TABLE nodes ADD COLUMN note_revision INTEGER NOT NULL DEFAULT 0`);
  db.exec(`UPDATE nodes SET note_revision = 1 WHERE node_type IN ('note','markdown') AND length(trim(content_html)) > 0`);
}

// 初始化并持久化服务端实例 ID（用于客户端工作区作用域隔离）
export function getInstanceId(): string {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'instance_id'").get() as { value: string } | undefined;
  if (row?.value) return row.value;
  const newId = crypto.randomUUID();
  db.prepare("INSERT OR IGNORE INTO app_meta (key, value) VALUES ('instance_id', ?)").run(newId);
  const finalRow = db.prepare("SELECT value FROM app_meta WHERE key = 'instance_id'").get() as { value: string };
  return finalRow.value;
}

getInstanceId();

// 初始化 SQLite FTS5 全文检索虚拟表与自动同步触发器
export let fts5Available = false;
try {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
      node_id UNINDEXED,
      user_id UNINDEXED,
      title,
      plain_text,
      tokenize='unicode61'
    );

    CREATE TRIGGER IF NOT EXISTS trg_nodes_fts_insert
    AFTER INSERT ON nodes
    WHEN NEW.is_deleted = 0
    BEGIN
      INSERT INTO nodes_fts(node_id, user_id, title, plain_text)
      VALUES (NEW.id, NEW.user_id, NEW.title, NEW.plain_text);
    END;

    CREATE TRIGGER IF NOT EXISTS trg_nodes_fts_update
    AFTER UPDATE OF title, plain_text, is_deleted ON nodes
    BEGIN
      DELETE FROM nodes_fts WHERE node_id = OLD.id;
      INSERT INTO nodes_fts(node_id, user_id, title, plain_text)
      SELECT NEW.id, NEW.user_id, NEW.title, NEW.plain_text
      WHERE NEW.is_deleted = 0;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_nodes_fts_delete
    AFTER DELETE ON nodes
    BEGIN
      DELETE FROM nodes_fts WHERE node_id = OLD.id;
    END;
  `);

  const ftsCount = (db.prepare('SELECT COUNT(1) AS c FROM nodes_fts').get() as { c: number }).c;
  const activeCount = (db.prepare('SELECT COUNT(1) AS c FROM nodes WHERE is_deleted = 0').get() as { c: number }).c;
  if (ftsCount === 0 && activeCount > 0) {
    db.exec(`
      INSERT INTO nodes_fts(node_id, user_id, title, plain_text)
      SELECT id, user_id, title, plain_text FROM nodes WHERE is_deleted = 0
    `);
  }
  fts5Available = true;
} catch {
  fts5Available = false;
}

const ALLOWED_TRASH_RETENTION = new Set([0, 7, 30, 90]);

export function getTrashRetentionDays(userId: string): number {
  const key = `trash_retention_days:${userId}`;
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as { value: string } | undefined;
  const parsed = row ? Number(row.value) : 30;
  return ALLOWED_TRASH_RETENTION.has(parsed) ? parsed : 30;
}

export function setTrashRetentionDays(userId: string, days: number): number {
  const safeDays = ALLOWED_TRASH_RETENTION.has(days) ? days : 30;
  const key = `trash_retention_days:${userId}`;
  db.prepare(
    'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(safeDays));
  return safeDays;
}

export function purgeExpiredTrash(userId: string): number {
  const days = getTrashRetentionDays(userId);
  if (days <= 0) return 0;
  const info = db
    .prepare(
      `DELETE FROM nodes
       WHERE user_id = ?
         AND is_deleted = 1
         AND deleted_at IS NOT NULL
         AND datetime(deleted_at) <= datetime('now', '-' || ? || ' days')`
    )
    .run(userId, days);
  return info.changes;
}

db.exec(`
CREATE TABLE IF NOT EXISTS node_tags (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  tag     TEXT NOT NULL,
  PRIMARY KEY (user_id, node_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_node_tags_user_tag ON node_tags (user_id, tag);

CREATE TABLE IF NOT EXISTS note_templates (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  node_type    TEXT NOT NULL CHECK (node_type IN ('note','markdown')),
  content_html TEXT NOT NULL DEFAULT '',
  plain_text   TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_note_templates_user ON note_templates (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS reading_progress (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  node_id      TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  page         INTEGER,
  total_pages  INTEGER,
  scroll_ratio REAL,
  heading_text TEXT,
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, node_id)
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT UNIQUE NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions (user_id, revoked_at);

CREATE TABLE IF NOT EXISTS revoked_legacy_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revoked_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
