import crypto from 'node:crypto';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { rankBetween } from '@yunshu/shared';
import { config } from '../config';
import { db } from '../db';
import { enqueuePreviewTask } from '../previewQueue';
import {
  buildSignedDownloadUrl,
  buildSignedUploadUrl,
  isValidFileStorageKey,
  readStorageFile,
  resolveStoragePath,
  storageFileExists,
  verifyStorageToken,
  writeStorageFile,
} from '../storage';
import { requireAuth } from './auth';

export async function registerFileRoutes(app: FastifyInstance): Promise<void> {
  /**
   * 按客户端实际访问的协议/主机生成签名 URL：
   * 走域名时得到 https://note.678120.cn:8888，走局域网 IP 时得到
   * http://192.168.1.71:8080，桌面端直连端口时得到对应端口地址。
   * 请求头缺失时回退到 PUBLIC_API_BASE。
   */
  function requestBase(req: FastifyRequest): string {
    const first = (value: string | string[] | undefined): string | undefined =>
      (Array.isArray(value) ? value[0] : value)?.split(',')[0]?.trim();
    const proto = first(req.headers['x-forwarded-proto']) ?? req.protocol ?? 'http';
    const host = first(req.headers['x-forwarded-host']) ?? first(req.headers.host);
    return host ? `${proto}://${host}` : config.publicApiBase;
  }

  // 允许二进制流直传至本地磁盘（最大 200 MB）
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 200 * 1024 * 1024 }, (_req, body, done) => {
    done(null, body);
  });

  // 0. 本地磁盘二进制上传与下载端点（通过 HMAC 短时签名校验，无需 MinIO/S3）
  app.put('/api/v1/files/blob', async (req, reply) => {
    const { key = '', token = '' } = req.query as { key?: string; token?: string };
    if (!key || !verifyStorageToken(key, 'put', token)) {
      return reply.code(403).send({ error: '上传签名无效或已过期' });
    }
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body ?? ''));
    await writeStorageFile(key, buf);
    return { ok: true, size: buf.length };
  });

  app.get('/api/v1/files/blob', async (req, reply) => {
    const { key = '', token = '' } = req.query as { key?: string; token?: string };
    if (!key || !verifyStorageToken(key, 'get', token)) {
      return reply.code(403).send({ error: '下载签名无效或已过期' });
    }
    try {
      const buf = await readStorageFile(key);
      const lower = key.toLowerCase();
      if (lower.endsWith('.pdf')) reply.type('application/pdf');
      else if (lower.endsWith('.xlsx')) reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      else if (lower.endsWith('.docx')) reply.type('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      else reply.type('application/octet-stream');
      return reply.send(buf);
    } catch {
      return reply.code(404).send({ error: '文件不存在' });
    }
  });

  // 0.5 笔记内嵌图片永久存储与访问端点（SHA-256 去重，不随短时签名过期）
  app.post('/api/v1/assets/image', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const contentType = String(req.headers['content-type'] ?? 'image/png').split(';')[0].trim().toLowerCase();
    const extMap: Record<string, string> = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'image/svg+xml': 'svg',
    };
    const ext = extMap[contentType];
    if (!ext) return reply.code(400).send({ error: '仅支持 PNG/JPG/WebP/GIF/SVG 图片格式' });

    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body ?? ''));
    if (buf.length === 0) return reply.code(400).send({ error: '图片内容为空' });
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    const fileName = `${hash}.${ext}`;
    await writeStorageFile(`assets/${fileName}`, buf);
    return {
      ok: true,
      fileName,
      url: `${requestBase(req)}/api/v1/assets/${fileName}`,
    };
  });

  app.get('/api/v1/assets/:fileName', async (req, reply) => {
    const { fileName } = req.params as { fileName: string };
    if (!/^[a-f0-9]{64}\.(png|jpg|webp|gif|svg)$/.test(fileName)) {
      return reply.code(400).send({ error: '非法图片文件名' });
    }
    try {
      const buf = await readStorageFile(`assets/${fileName}`);
      const ext = fileName.split('.').pop();
      const mimeMap: Record<string, string> = {
        png: 'image/png',
        jpg: 'image/jpeg',
        webp: 'image/webp',
        gif: 'image/gif',
        svg: 'image/svg+xml',
      };
      reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      reply.header('X-Content-Type-Options', 'nosniff');
      if (ext === 'svg') {
        reply.header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'");
      }
      reply.type(mimeMap[ext ?? 'png'] ?? 'image/png');
      return reply.send(buf);
    } catch {
      return reply.code(404).send({ error: '图片不存在' });
    }
  });

  // 0.6 笔记内嵌通用文件附件永久存储与下载端点（SHA-256 去重，最大 100 MB）
  app.post('/api/v1/assets/file', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;

    const query = req.query as { fileName?: string };
    const rawName = (query.fileName || String(req.headers['x-file-name'] ?? '')).trim();
    let decodedName = 'attachment.bin';
    if (rawName) {
      try {
        decodedName = decodeURIComponent(rawName);
      } catch {
        decodedName = rawName;
      }
    }
    const baseName = decodedName.split(/[\\/]/).pop() || 'attachment.bin';
    const safeName = baseName.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5 ()\[\]]/g, '_').slice(0, 180) || 'attachment.bin';
    const contentType = String(req.headers['content-type'] ?? 'application/octet-stream').split(';')[0].trim() || 'application/octet-stream';

    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(String(req.body ?? ''));
    if (buf.length === 0) return reply.code(400).send({ error: '附件内容为空' });
    if (buf.length > 100 * 1024 * 1024) return reply.code(413).send({ error: '单个笔记附件不能超过 100 MB' });

    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    await writeStorageFile(`assets/files/${sha256}/${safeName}`, buf);

    return {
      ok: true,
      sha256,
      fileName: safeName,
      size: buf.length,
      mimeType: contentType,
      url: `${requestBase(req)}/api/v1/assets/file/${sha256}/${encodeURIComponent(safeName)}`,
    };
  });

  app.get('/api/v1/assets/file/:sha256/:fileName', async (req, reply) => {
    const { sha256, fileName } = req.params as { sha256: string; fileName: string };
    const { inline } = req.query as { inline?: string };
    if (!/^[a-f0-9]{64}$/.test(sha256)) {
      return reply.code(400).send({ error: '非法附件哈希' });
    }
    if (!fileName || fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) {
      return reply.code(400).send({ error: '非法附件文件名' });
    }
    try {
      const buf = await readStorageFile(`assets/files/${sha256}/${fileName}`);
      const lower = fileName.toLowerCase();
      let mime = 'application/octet-stream';
      if (lower.endsWith('.pdf')) mime = 'application/pdf';
      else if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.log')) mime = 'text/plain; charset=utf-8';
      else if (lower.endsWith('.json')) mime = 'application/json; charset=utf-8';
      else if (lower.endsWith('.png')) mime = 'image/png';
      else if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) mime = 'image/jpeg';
      else if (lower.endsWith('.webp')) mime = 'image/webp';
      else if (lower.endsWith('.docx')) mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      else if (lower.endsWith('.xlsx')) mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      else if (lower.endsWith('.zip')) mime = 'application/zip';

      const disp = inline === '1' ? 'inline' : 'attachment';
      reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      reply.header('Content-Disposition', `${disp}; filename*=UTF-8''${encodeURIComponent(fileName)}`);
      reply.type(mime);
      return reply.send(buf);
    } catch {
      return reply.code(404).send({ error: '附件不存在' });
    }
  });

  // 1. 申请上传链接（支持 SHA-256 秒传去重）
  const presignSchema = z.object({
    nodeId: z.string().uuid(),
    fileName: z.string().min(1),
    fileSize: z.number().int().positive(),
    sha256: z.string().length(64),
    mimeType: z.string().min(1),
  });

  app.post('/api/v1/files/presign', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const parsed = presignSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '上传参数不合法' });

    const { fileName, sha256 } = parsed.data;
    const existing = db
      .prepare(
        `SELECT nf.storage_key
         FROM node_files nf
         INNER JOIN nodes n ON n.id = nf.node_id
         WHERE nf.sha256 = ? AND n.user_id = ?
         LIMIT 1`
      )
      .get(sha256, auth.userId) as { storage_key: string } | undefined;

    if (existing) {
      return {
        alreadyExists: true,
        storageKey: existing.storage_key,
        uploadUrl: null,
      };
    }

    const safeName = fileName.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_');
    const storageKey = `files/${sha256}/${safeName}`;
    const uploadUrl = buildSignedUploadUrl(storageKey, requestBase(req));
    return {
      alreadyExists: false,
      storageKey,
      uploadUrl,
    };
  });

  // 2. 提交文件新版本（乐观锁并发保护 + 自动创建冲突副本）
  const commitSchema = z.object({
    nodeId: z.string().uuid(),
    baseVersion: z.number().int().min(0),
    storageKey: z.string().min(1),
    fileName: z.string().min(1),
    mimeType: z.string().min(1),
    fileSize: z.number().int().positive(),
    sha256: z.string().length(64),
    deviceName: z.string().optional(),
    forceConflictCopy: z.boolean().optional(),
  });

  app.post('/api/v1/files/commit', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const parsed = commitSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '提交版本参数不合法' });

    const {
      nodeId,
      baseVersion,
      storageKey,
      fileName,
      mimeType,
      fileSize,
      sha256,
      deviceName = '未知设备',
      forceConflictCopy = false,
    } = parsed.data;

    if (!isValidFileStorageKey(storageKey, sha256)) {
      return reply.code(400).send({ error: '非法存储路径或文件哈希不匹配' });
    }
    if (!(await storageFileExists(storageKey))) {
      return reply.code(400).send({ error: '目标文件内容尚未上传，请重新上传后再提交' });
    }

    const commitTx = db.transaction(() => {
      const node = db
        .prepare(
          'SELECT id, parent_id, path, title, node_type, current_version, current_file_id FROM nodes WHERE id = ? AND user_id = ?'
        )
        .get(nodeId, auth.userId) as
        | {
            id: string;
            parent_id: string | null;
            path: string;
            title: string;
            node_type: string;
            current_version: number;
            current_file_id: string | null;
          }
        | undefined;

      if (!node) {
        return { kind: 'not_found' as const };
      }

      const isInitialUpload = !node.current_file_id && baseVersion === 0;
      const hasConflict = !isInitialUpload && node.current_version !== baseVersion;

      if (hasConflict && !forceConflictCopy) {
        const latestFile = db
          .prepare(
            'SELECT version, sha256, file_size, source_device, created_at FROM node_files WHERE node_id = ? ORDER BY version DESC LIMIT 1'
          )
          .get(nodeId);
        return { kind: 'conflict' as const, latestFile: latestFile ?? null };
      }

      let targetNodeId = nodeId;
      let nextVersion = isInitialUpload ? 1 : node.current_version + 1;

      if (hasConflict && forceConflictCopy) {
        const copyId = crypto.randomUUID();
        const parentPath = node.path.replace(new RegExp(`${node.id}/$`), '');
        const copyPath = `${parentPath}${copyId}/`;
        const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
        const copyTitle = `${node.title}（冲突副本 ${stamp}）`;

        db.prepare(
          `INSERT INTO nodes (id, user_id, parent_id, path, rank, title, node_type, current_version)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
        ).run(copyId, auth.userId, node.parent_id, copyPath, rankBetween(null, null), copyTitle, node.node_type);
        targetNodeId = copyId;
        nextVersion = 1;
      }

      const fileId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO node_files (id, node_id, version, file_name, mime_type, file_size, sha256, storage_key, source_device)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(fileId, targetNodeId, nextVersion, fileName, mimeType, fileSize, sha256, storageKey, deviceName);

      db.prepare(
        "UPDATE nodes SET current_file_id = ?, current_version = ?, updated_at = datetime('now') WHERE id = ?"
      ).run(fileId, nextVersion, targetNodeId);

      return {
        kind: 'ok' as const,
        targetNodeId,
        fileId,
        nextVersion,
        createdConflictCopy: hasConflict && forceConflictCopy,
      };
    });

    const outcome = commitTx();
    if (outcome.kind === 'not_found') {
      return reply.code(404).send({ error: '目标文件节点不存在' });
    }
    if (outcome.kind === 'conflict') {
      return reply.code(409).send({
        error: '检测到云端已有更新版本，请确认是否另存为冲突副本',
        conflict: true,
        remoteVersion: outcome.latestFile,
      });
    }

    // 投递进程内异步预览与纯文本抽取队列（零 Redis 依赖）
    enqueuePreviewTask({ fileId: outcome.fileId, nodeId: outcome.targetNodeId, storageKey, fileName });

    return {
      ok: true,
      nodeId: outcome.targetNodeId,
      fileId: outcome.fileId,
      version: outcome.nextVersion,
      createdConflictCopy: outcome.createdConflictCopy,
    };
  });

  // 3. 获取文件下载与 PDF 预览签名 URL
  app.get('/api/v1/nodes/:id/file-urls', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };
    const { version } = req.query as { version?: string };

    const ownerCheck = db.prepare('SELECT id FROM nodes WHERE id = ? AND user_id = ?').get(id, auth.userId);
    if (!ownerCheck) return reply.code(404).send({ error: '文件节点不存在' });

    const file = (version
      ? db
          .prepare(
            `SELECT version, file_name, mime_type, file_size, sha256, storage_key, preview_pdf_key, preview_status
             FROM node_files WHERE node_id = ? AND version = ?`
          )
          .get(id, Number(version))
      : db
          .prepare(
            `SELECT version, file_name, mime_type, file_size, sha256, storage_key, preview_pdf_key, preview_status
             FROM node_files WHERE node_id = ? ORDER BY version DESC LIMIT 1`
          )
          .get(id)) as
      | {
          version: number;
          file_name: string;
          mime_type: string;
          file_size: number;
          sha256: string;
          storage_key: string;
          preview_pdf_key: string | null;
          preview_status: string;
        }
      | undefined;

    if (!file) return reply.code(404).send({ error: '该节点尚未上传文件' });

    return {
      nodeId: id,
      version: file.version,
      fileName: file.file_name,
      mimeType: file.mime_type,
      fileSize: Number(file.file_size),
      sha256: file.sha256,
      downloadUrl: buildSignedDownloadUrl(file.storage_key, requestBase(req)),
      previewPdfUrl: file.preview_pdf_key
        ? buildSignedDownloadUrl(file.preview_pdf_key, requestBase(req))
        : null,
      previewStatus: file.preview_status,
    };
  });

  // 4. 获取文件版本历史
  app.get('/api/v1/nodes/:id/versions', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };

    const rows = db
      .prepare(
        `SELECT nf.id, nf.node_id, nf.version, nf.file_name, nf.mime_type, nf.file_size,
                nf.sha256, nf.preview_status, nf.source_device, nf.created_at
         FROM node_files nf
         INNER JOIN nodes n ON n.id = nf.node_id
         WHERE nf.node_id = ? AND n.user_id = ?
         ORDER BY nf.version DESC`
      )
      .all(id, auth.userId) as Array<{
      id: string;
      node_id: string;
      version: number;
      file_name: string;
      mime_type: string;
      file_size: number;
      sha256: string;
      preview_status: string;
      source_device: string | null;
      created_at: string;
    }>;

    return {
      versions: rows.map((r) => ({
        id: r.id,
        nodeId: r.node_id,
        version: r.version,
        fileName: r.file_name,
        mimeType: r.mime_type,
        fileSize: Number(r.file_size),
        sha256: r.sha256,
        previewStatus: r.preview_status,
        sourceDevice: r.source_device,
        createdAt: r.created_at,
      })),
    };
  });


  // 4.5 内置零依赖在线预览：无需安装 LibreOffice，直接解析 Excel (.xlsx/.xls) 多 Sheet 与 Word (.docx)
  app.get('/api/v1/nodes/:id/inline-preview', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id } = req.params as { id: string };

    const row = db
      .prepare(
        `SELECT nf.file_name, nf.storage_key
         FROM nodes n
         INNER JOIN node_files nf ON nf.id = n.current_file_id
         WHERE n.id = ? AND n.user_id = ?`
      )
      .get(id, auth.userId) as { file_name: string; storage_key: string } | undefined;

    if (!row) return reply.code(404).send({ error: '该节点暂无已上传的文件' });

    const localPath = resolveStoragePath(row.storage_key);
    const lower = row.file_name.toLowerCase();

    try {
      if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
        const wb = XLSX.readFile(localPath, { cellDates: true });
        const MAX_ROWS = 500;
        const MAX_COLS = 50;

        const sheets = wb.SheetNames.map((name) => {
          const ws = wb.Sheets[name];
          const ref = ws['!ref'];
          if (!ref) {
            return { name, rows: [], merges: [], totalRows: 0, totalCols: 0, truncated: false };
          }
          const range = XLSX.utils.decode_range(ref);
          const totalRows = range.e.r - range.s.r + 1;
          const totalCols = range.e.c - range.s.c + 1;
          const rowLimit = Math.min(totalRows, MAX_ROWS);
          const colLimit = Math.min(totalCols, MAX_COLS);
          const truncated = totalRows > MAX_ROWS || totalCols > MAX_COLS;

          const rows: string[][] = [];
          for (let r = 0; r < rowLimit; r += 1) {
            const line: string[] = [];
            for (let c = 0; c < colLimit; c += 1) {
              const addr = XLSX.utils.encode_cell({ r: range.s.r + r, c: range.s.c + c });
              const cell = ws[addr];
              if (!cell) {
                line.push('');
              } else if (typeof cell.w === 'string') {
                line.push(cell.w);
              } else if (cell.v instanceof Date) {
                line.push(cell.v.toLocaleDateString('zh-CN'));
              } else if (cell.v !== undefined && cell.v !== null) {
                line.push(String(cell.v));
              } else {
                line.push('');
              }
            }
            rows.push(line);
          }

          const merges = (ws['!merges'] ?? [])
            .map((m) => ({
              r: m.s.r - range.s.r,
              c: m.s.c - range.s.c,
              rowSpan: m.e.r - m.s.r + 1,
              colSpan: m.e.c - m.s.c + 1,
            }))
            .filter((m) => m.r >= 0 && m.c >= 0 && m.r < rowLimit && m.c < colLimit);

          return { name, rows, merges, totalRows, totalCols, truncated };
        });

        return { kind: 'excel', fileName: row.file_name, sheets };
      }

      if (lower.endsWith('.docx')) {
        const res = await mammoth.convertToHtml({ path: localPath });
        return { kind: 'docx', fileName: row.file_name, html: res.value };
      }

      return {
        kind: 'unsupported',
        fileName: row.file_name,
        reason: '该格式暂不支持内置在线预览，请点击「用本机 Office 打开」查看',
      };
    } catch (err) {
      return reply.code(500).send({
        error: err instanceof Error ? `解析在线预览失败：${err.message}` : '解析在线预览失败',
      });
    }
  });

  // 5. 恢复历史版本为最新版
  app.post('/api/v1/nodes/:id/versions/:version/restore', async (req, reply) => {
    const auth = await requireAuth(req, reply);
    if (!auth) return;
    const { id, version } = req.params as { id: string; version: string };

    const oldFile = db
      .prepare(
        `SELECT nf.file_name, nf.mime_type, nf.file_size, nf.sha256, nf.storage_key,
                nf.preview_pdf_key, nf.preview_status
         FROM node_files nf
         INNER JOIN nodes n ON n.id = nf.node_id
         WHERE nf.node_id = ? AND n.user_id = ? AND nf.version = ?`
      )
      .get(id, auth.userId, Number(version)) as
      | {
          file_name: string;
          mime_type: string;
          file_size: number;
          sha256: string;
          storage_key: string;
          preview_pdf_key: string | null;
          preview_status: string;
        }
      | undefined;

    if (!oldFile) return reply.code(404).send({ error: '目标历史版本不存在' });

    const latest = db.prepare('SELECT current_version FROM nodes WHERE id = ?').get(id) as
      | { current_version: number }
      | undefined;
    const newVersion = (latest?.current_version ?? 1) + 1;
    const newFileId = crypto.randomUUID();

    db.prepare(
      `INSERT INTO node_files (id, node_id, version, file_name, mime_type, file_size, sha256, storage_key, preview_pdf_key, preview_status, source_device)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      newFileId,
      id,
      newVersion,
      oldFile.file_name,
      oldFile.mime_type,
      oldFile.file_size,
      oldFile.sha256,
      oldFile.storage_key,
      oldFile.preview_pdf_key,
      oldFile.preview_status,
      `从 v${version} 恢复`
    );

    db.prepare(
      "UPDATE nodes SET current_file_id = ?, current_version = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(newFileId, newVersion, id);

    return { ok: true, version: newVersion };
  });
}
