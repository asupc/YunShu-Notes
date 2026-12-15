import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

// 在导入 config/db/app 前设置隔离临时目录
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yunshu-test-'));
process.env.DATA_DIR = tmpRoot;
process.env.SQLITE_PATH = path.join(tmpRoot, 'yunshu.db');
process.env.JWT_SECRET = 'yunshu-test-secret';
process.env.ALLOW_REGISTRATION = 'true';

let app: FastifyInstance;
let token: string;
let userId: string;

test.before(async () => {
  const { buildApp } = await import('../src/app');
  app = await buildApp({ logger: false });

  const regRes = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: {
      email: 'tester@yunshu.local',
      password: 'password123',
      displayName: '测试用户',
    },
  });
  assert.equal(regRes.statusCode, 200, regRes.body);
  const regJson = regRes.json() as { token: string; user: { id: string } };
  token = regJson.token;
  userId = regJson.user.id;
  assert.ok(token);
  assert.ok(userId);
});

test.after(async () => {
  if (app) {
    await app.close();
  }
  const { db } = await import('../src/db');
  db.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function authHeaders(extra?: Record<string, string>) {
  return {
    authorization: `Bearer ${token}`,
    ...(extra ?? {}),
  };
}

test('A2: /api/health 返回稳定的 instanceId 与 capabilities', async () => {
  const res1 = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(res1.statusCode, 200);
  const body1 = res1.json() as {
    status: string;
    instanceId: string;
    capabilities: string[];
  };
  assert.equal(body1.status, 'ok');
  assert.ok(body1.instanceId && body1.instanceId.length >= 8);
  assert.ok(body1.capabilities.includes('durableSyncV1'));
  assert.ok(body1.capabilities.includes('inboxV1'));
  assert.ok(body1.capabilities.includes('persistentAuthV1'));

  const res2 = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(res2.statusCode, 200);
  assert.equal(res2.json().instanceId, body1.instanceId);
});

test('A2: 节点写接口支持 Idempotency-Key 幂等重放与 409 OP_KEY_REUSED 保护', async () => {
  const opKey = '11111111-1111-4111-8111-111111111111';
  const payload = {
    nodeType: 'note',
    section: 'notes',
    title: '幂等测试笔记',
    contentHtml: '<p>初始内容</p>',
  };

  const res1 = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders({ 'idempotency-key': opKey }),
    payload,
  });
  assert.equal(res1.statusCode, 200, res1.body);
  const node1 = res1.json().node as { id: string; noteRevision: number };
  assert.ok(node1.id);
  assert.equal(node1.noteRevision, 1);

  // 同 key 同载荷重放：返回同一节点，不重复创建
  const res2 = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders({ 'idempotency-key': opKey }),
    payload,
  });
  assert.equal(res2.statusCode, 200, res2.body);
  assert.equal(res2.json().node.id, node1.id);

  // 同 key 不同载荷：返回 409 OP_KEY_REUSED
  const resConflict = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders({ 'idempotency-key': opKey }),
    payload: { ...payload, title: '被篡改的标题' },
  });
  assert.equal(resConflict.statusCode, 409, resConflict.body);
  assert.equal(resConflict.json().code, 'OP_KEY_REUSED');
});

test('A3: noteRevision 条件写、冲突 409、软删 404 与历史恢复兼容', async () => {
  const createRes = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders(),
    payload: {
      nodeType: 'note',
      section: 'notes',
      title: '冲突测试笔记',
      contentHtml: '<p>第一版</p>',
    },
  });
  assert.equal(createRes.statusCode, 200, createRes.body);
  const noteId = createRes.json().node.id as string;
  assert.equal(createRes.json().node.noteRevision, 1);

  // 正常携带 baseRevision=1 更新，revision 递增为 2
  const patchOk = await app.inject({
    method: 'PATCH',
    url: `/api/v1/nodes/${noteId}`,
    headers: authHeaders({ 'idempotency-key': '22222222-2222-4222-8222-222222222221' }),
    payload: {
      title: '冲突测试笔记-v2',
      contentHtml: '<p>第二版</p>',
      baseRevision: 1,
    },
  });
  assert.equal(patchOk.statusCode, 200, patchOk.body);
  assert.equal(patchOk.json().node.noteRevision, 2);

  // 携带过期 baseRevision=1 更新，返回 409 NOTE_REVISION_CONFLICT 并带回当前 revision
  const patchConflict = await app.inject({
    method: 'PATCH',
    url: `/api/v1/nodes/${noteId}`,
    headers: authHeaders({ 'idempotency-key': '22222222-2222-4222-8222-222222222222' }),
    payload: {
      title: '过期端提交',
      contentHtml: '<p>过期内容</p>',
      baseRevision: 1,
    },
  });
  assert.equal(patchConflict.statusCode, 409, patchConflict.body);
  const conflictBody = patchConflict.json() as {
    code: string;
    currentRevision: number;
  };
  assert.equal(conflictBody.code, 'NOTE_REVISION_CONFLICT');
  assert.equal(conflictBody.currentRevision, 2);

  // 旧客户端不传 baseRevision 仍可兼容写入，revision 递增为 3
  const legacyPatch = await app.inject({
    method: 'PATCH',
    url: `/api/v1/nodes/${noteId}`,
    headers: authHeaders(),
    payload: {
      contentHtml: '<p>第三版（旧客户端兼容）</p>',
    },
  });
  assert.equal(legacyPatch.statusCode, 200, legacyPatch.body);
  assert.equal(legacyPatch.json().node.noteRevision, 3);

  // 查询历史版本并测试恢复时 baseRevision 校验
  const versionsRes = await app.inject({
    method: 'GET',
    url: `/api/v1/nodes/${noteId}/note-versions`,
    headers: authHeaders(),
  });
  assert.equal(versionsRes.statusCode, 200, versionsRes.body);
  const versions = versionsRes.json().versions as Array<{ id: string }>;
  assert.ok(versions.length >= 1);

  const restoreConflict = await app.inject({
    method: 'POST',
    url: `/api/v1/nodes/${noteId}/note-versions/${versions[0].id}/restore`,
    headers: authHeaders(),
    payload: { baseRevision: 1 },
  });
  assert.equal(restoreConflict.statusCode, 409, restoreConflict.body);
  assert.equal(restoreConflict.json().code, 'NOTE_REVISION_CONFLICT');

  const restoreOk = await app.inject({
    method: 'POST',
    url: `/api/v1/nodes/${noteId}/note-versions/${versions[0].id}/restore`,
    headers: authHeaders(),
    payload: { baseRevision: 3 },
  });
  assert.equal(restoreOk.statusCode, 200, restoreOk.body);
  assert.equal(restoreOk.json().node.noteRevision, 4);

  // 软删后再次 PATCH 应返回 404 NODE_UNAVAILABLE
  const delRes = await app.inject({
    method: 'DELETE',
    url: `/api/v1/nodes/${noteId}`,
    headers: authHeaders({ 'idempotency-key': '22222222-2222-4222-8222-222222222223' }),
  });
  assert.equal(delRes.statusCode, 200);

  const patchDeleted = await app.inject({
    method: 'PATCH',
    url: `/api/v1/nodes/${noteId}`,
    headers: authHeaders(),
    payload: { contentHtml: '<p>已删节点写入</p>', baseRevision: 4 },
  });
  assert.equal(patchDeleted.statusCode, 404, patchDeleted.body);
  assert.equal(patchDeleted.json().code, 'NODE_UNAVAILABLE');
});

test('C1: 收件箱入库幂等、64 KiB 限制、HTML 转义、游标分页与事务归档', async () => {
  const cap1 = '33333333-3333-4333-8333-333333333331';
  const rawText = '第一行 <script>alert(1)</script>\r\n第二行 & "引号"';

  const create1 = await app.inject({
    method: 'POST',
    url: '/api/v1/inbox/items',
    headers: authHeaders(),
    payload: { captureId: cap1, text: rawText },
  });
  assert.equal(create1.statusCode, 200, create1.body);
  const item1 = create1.json().item as {
    id: string;
    text: string;
    archivedAt: string | null;
    archivedNodeId: string | null;
  };
  assert.equal(item1.archivedAt, null);
  assert.equal(item1.archivedNodeId, null);
  assert.equal(item1.text, '第一行 <script>alert(1)</script>\n第二行 & "引号"');

  // 相同 captureId + 相同文本幂等返回同一条
  const replay1 = await app.inject({
    method: 'POST',
    url: '/api/v1/inbox/items',
    headers: authHeaders(),
    payload: { captureId: cap1, text: rawText },
  });
  assert.equal(replay1.statusCode, 200, replay1.body);
  assert.equal(replay1.json().item.id, item1.id);

  // 相同 captureId + 不同文本返回 409 CAPTURE_ID_REUSED
  const reuseConflict = await app.inject({
    method: 'POST',
    url: '/api/v1/inbox/items',
    headers: authHeaders(),
    payload: { captureId: cap1, text: '不同内容' },
  });
  assert.equal(reuseConflict.statusCode, 409, reuseConflict.body);
  assert.equal(reuseConflict.json().code, 'CAPTURE_ID_REUSED');

  // 超过 64 KiB 拒绝
  const tooLarge = await app.inject({
    method: 'POST',
    url: '/api/v1/inbox/items',
    headers: authHeaders(),
    payload: {
      captureId: '33333333-3333-4333-8333-333333333332',
      text: 'a'.repeat(65 * 1024),
    },
  });
  assert.equal(tooLarge.statusCode, 400);

  // 再插入两条以测试游标分页
  for (const [idx, capId] of [
    '33333333-3333-4333-8333-333333333333',
    '33333333-3333-4333-8333-333333333334',
  ].entries()) {
    const r = await app.inject({
      method: 'POST',
      url: '/api/v1/inbox/items',
      headers: authHeaders(),
      payload: { captureId: capId, text: `分页条目 ${idx + 2}` },
    });
    assert.equal(r.statusCode, 200);
  }

  const page1 = await app.inject({
    method: 'GET',
    url: '/api/v1/inbox/items?status=pending&limit=2',
    headers: authHeaders(),
  });
  assert.equal(page1.statusCode, 200);
  const p1Json = page1.json() as { items: Array<{ id: string }>; nextCursor: string | null };
  assert.equal(p1Json.items.length, 2);
  assert.ok(p1Json.nextCursor);

  const page2 = await app.inject({
    method: 'GET',
    url: `/api/v1/inbox/items?status=pending&limit=2&cursor=${encodeURIComponent(p1Json.nextCursor!)}`,
    headers: authHeaders(),
  });
  assert.equal(page2.statusCode, 200);
  const p2Json = page2.json() as { items: Array<{ id: string }>; nextCursor: string | null };
  assert.equal(p2Json.items.length, 1);
  assert.equal(p2Json.nextCursor, null);
  assert.ok(!p1Json.items.some((x) => x.id === p2Json.items[0].id));

  // 创建文档区目录，验证归档到 docs 目录返回 409 INVALID_ARCHIVE_TARGET
  const docsFolderRes = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders(),
    payload: { nodeType: 'folder', section: 'docs', title: '文档目录' },
  });
  assert.equal(docsFolderRes.statusCode, 200, docsFolderRes.body);
  const docsFolderId = docsFolderRes.json().node.id as string;

  const invalidArchive = await app.inject({
    method: 'POST',
    url: `/api/v1/inbox/items/${item1.id}/archive`,
    headers: authHeaders(),
    payload: { parentId: docsFolderId },
  });
  assert.equal(invalidArchive.statusCode, 409, invalidArchive.body);
  assert.equal(invalidArchive.json().code, 'INVALID_ARCHIVE_TARGET');

  // 正常归档到笔记区根目录
  const archiveOk = await app.inject({
    method: 'POST',
    url: `/api/v1/inbox/items/${item1.id}/archive`,
    headers: authHeaders(),
    payload: { parentId: null },
  });
  assert.equal(archiveOk.statusCode, 200, archiveOk.body);
  const archivedJson = archiveOk.json() as {
    archivedNodeId: string;
    nodeAvailable: boolean;
  };
  assert.ok(archivedJson.archivedNodeId);
  assert.equal(archivedJson.nodeAvailable, true);

  // 读取归档后笔记详情，确认 HTML 已安全转义
  const noteDetailRes = await app.inject({
    method: 'GET',
    url: `/api/v1/nodes/${archivedJson.archivedNodeId}`,
    headers: authHeaders(),
  });
  assert.equal(noteDetailRes.statusCode, 200, noteDetailRes.body);
  const contentHtml = (noteDetailRes.json().contentHtml ?? noteDetailRes.json().node?.contentHtml) as string;
  assert.ok(contentHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!contentHtml.includes('<script>'));

  // 重复归档同一条目幂等返回同一节点
  const archiveReplay = await app.inject({
    method: 'POST',
    url: `/api/v1/inbox/items/${item1.id}/archive`,
    headers: authHeaders(),
    payload: { parentId: null },
  });
  assert.equal(archiveReplay.statusCode, 200, archiveReplay.body);
  assert.equal(archiveReplay.json().archivedNodeId, archivedJson.archivedNodeId);
  assert.equal(archiveReplay.json().nodeAvailable, true);

  // 删除归档生成的笔记后，再次归档同一条目返回 nodeAvailable: false 且不复活原笔记
  const delArchived = await app.inject({
    method: 'DELETE',
    url: `/api/v1/nodes/${archivedJson.archivedNodeId}`,
    headers: authHeaders(),
  });
  assert.equal(delArchived.statusCode, 200);

  const archiveAfterDelete = await app.inject({
    method: 'POST',
    url: `/api/v1/inbox/items/${item1.id}/archive`,
    headers: authHeaders(),
    payload: { parentId: null },
  });
  assert.equal(archiveAfterDelete.statusCode, 200, archiveAfterDelete.body);
  assert.equal(archiveAfterDelete.json().archivedNodeId, archivedJson.archivedNodeId);
  assert.equal(archiveAfterDelete.json().nodeAvailable, false);
});

test('笔记附件上传（SHA-256 去重）与安全下载', async () => {
  const sampleBuf = Buffer.from('Hello YunShu Attachment 附件内容', 'utf8');
  const uploadRes = await app.inject({
    method: 'POST',
    url: `/api/v1/assets/file?fileName=${encodeURIComponent('设计方案 v1.txt')}`,
    headers: authHeaders({ 'content-type': 'text/plain' }),
    payload: sampleBuf,
  });
  assert.equal(uploadRes.statusCode, 200, uploadRes.body);
  const upJson = uploadRes.json() as {
    ok: boolean;
    sha256: string;
    fileName: string;
    size: number;
    url: string;
  };
  assert.equal(upJson.ok, true);
  assert.equal(upJson.size, sampleBuf.length);
  assert.equal(upJson.fileName, '设计方案 v1.txt');
  assert.ok(upJson.url.includes(`/api/v1/assets/file/${upJson.sha256}/`));

  const dlRes = await app.inject({
    method: 'GET',
    url: `/api/v1/assets/file/${upJson.sha256}/${encodeURIComponent(upJson.fileName)}`,
  });
  assert.equal(dlRes.statusCode, 200);
  assert.equal(dlRes.body, 'Hello YunShu Attachment 附件内容');
  assert.ok(String(dlRes.headers['content-disposition']).includes('attachment;'));

  const badRes = await app.inject({
    method: 'GET',
    url: `/api/v1/assets/file/invalidhash/test.txt`,
  });
  assert.equal(badRes.statusCode, 400);
});

test('P0: FTS5 全文检索与回收站自动清理设置', async () => {
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders(),
    payload: {
      title: '量子检索架构笔记',
      nodeType: 'markdown',
      section: 'notes',
      contentHtml: '<p>SQLite FTS5 全文检索引擎测试</p>',
      plainText: 'SQLite FTS5 全文检索引擎测试 #架构',
    },
  });
  assert.equal(created.statusCode, 200, created.body);
  const createdId = created.json().node.id as string;

  const searchRes = await app.inject({
    method: 'GET',
    url: '/api/v1/search?q=FTS5&types=markdown',
    headers: authHeaders(),
  });
  assert.equal(searchRes.statusCode, 200, searchRes.body);
  const hits = searchRes.json().hits as Array<{ id: string }>;
  assert.ok(hits.some((h) => h.id === createdId));

  const patchTrash = await app.inject({
    method: 'PATCH',
    url: '/api/v1/trash/settings',
    headers: authHeaders(),
    payload: { retentionDays: 7 },
  });
  assert.equal(patchTrash.statusCode, 200, patchTrash.body);
  assert.equal(patchTrash.json().retentionDays, 7);

  const getTrash = await app.inject({
    method: 'GET',
    url: '/api/v1/trash/settings',
    headers: authHeaders(),
  });
  assert.equal(getTrash.statusCode, 200);
  assert.equal(getTrash.json().retentionDays, 7);
});

test('P1/P2: 反向链接、标签聚合与 PDF/Word 断点续读', async () => {
  const target = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders(),
    payload: { title: '核心设计文档', nodeType: 'markdown', section: 'notes', plainText: '目标内容' },
  });
  assert.equal(target.statusCode, 200);
  const targetId = target.json().node.id as string;

  const source = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders(),
    payload: {
      title: '评审记录',
      nodeType: 'markdown',
      section: 'notes',
      plainText: '参考 [[核心设计文档]] 进行评审 #评审',
    },
  });
  assert.equal(source.statusCode, 200);
  const sourceId = source.json().node.id as string;

  const blRes = await app.inject({
    method: 'GET',
    url: `/api/v1/nodes/${targetId}/backlinks`,
    headers: authHeaders(),
  });
  assert.equal(blRes.statusCode, 200);
  assert.ok((blRes.json().backlinks as Array<{ sourceId: string }>).some((b) => b.sourceId === sourceId));

  const setTags = await app.inject({
    method: 'PUT',
    url: `/api/v1/nodes/${targetId}/tags`,
    headers: authHeaders(),
    payload: { tags: ['核心', '架构'] },
  });
  assert.equal(setTags.statusCode, 200);

  const allTags = await app.inject({ method: 'GET', url: '/api/v1/tags', headers: authHeaders() });
  assert.equal(allTags.statusCode, 200);
  assert.ok((allTags.json().tags as Array<{ tag: string }>).some((t) => t.tag === '核心'));

  const saveProg = await app.inject({
    method: 'PUT',
    url: `/api/v1/nodes/${targetId}/reading-progress`,
    headers: authHeaders(),
    payload: { page: 12, scrollRatio: 0.45, headingText: '第三章' },
  });
  assert.equal(saveProg.statusCode, 200);

  const getProg = await app.inject({
    method: 'GET',
    url: `/api/v1/nodes/${targetId}/reading-progress`,
    headers: authHeaders(),
  });
  assert.equal(getProg.statusCode, 200);
  assert.equal(getProg.json().progress.page, 12);
  assert.equal(getProg.json().progress.headingText, '第三章');
});


test('VS Code 风格高级搜索（Aa/全词/正则/包含排除/按行匹配）与跨文档替换', async () => {
  const folderRes = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders(),
    payload: { title: 'Frontend', nodeType: 'folder', section: 'notes' },
  });
  assert.equal(folderRes.statusCode, 200);
  const folderId = folderRes.json().node.id as string;

  const docA = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders(),
    payload: {
      parentId: folderId,
      title: 'api-client.md',
      nodeType: 'markdown',
      section: 'notes',
      plainText: 'line1: fetchUser\nline2: fetchUserList\nline3: FetchUser TODO-42',
    },
  });
  assert.equal(docA.statusCode, 200);
  const docAId = docA.json().node.id as string;

  const exactRes = await app.inject({
    method: 'GET',
    url: '/api/v1/search?q=fetchUser&caseSensitive=1&wholeWord=1&include=Frontend',
    headers: authHeaders(),
  });
  assert.equal(exactRes.statusCode, 200, exactRes.body);
  const exactJson = exactRes.json() as {
    hits: Array<{ id: string; matchCount: number; matches: Array<{ line: number }> }>;
  };
  const hitA = exactJson.hits.find((h) => h.id === docAId);
  assert.ok(hitA, '应命中 api-client.md');
  assert.equal(hitA!.matchCount, 1);
  assert.equal(hitA!.matches[0].line, 1);

  const regexRes = await app.inject({
    method: 'GET',
    url: `/api/v1/search?q=${encodeURIComponent('TODO-\\d+')}&regex=1`,
    headers: authHeaders(),
  });
  assert.equal(regexRes.statusCode, 200, regexRes.body);
  const rxHit = (regexRes.json().hits as Array<{ id: string; matches: Array<{ line: number }> }>).find(
    (h) => h.id === docAId
  );
  assert.ok(rxHit, '正则应命中 TODO-42');
  assert.equal(rxHit!.matches[0].line, 3);

  const excludedRes = await app.inject({
    method: 'GET',
    url: '/api/v1/search?q=fetchUser&exclude=Frontend',
    headers: authHeaders(),
  });
  assert.equal(excludedRes.statusCode, 200);
  assert.ok(!(excludedRes.json().hits as Array<{ id: string }>).some((h) => h.id === docAId));

  const repRes = await app.inject({
    method: 'POST',
    url: '/api/v1/search/replace',
    headers: authHeaders(),
    payload: {
      query: 'fetchUser',
      replaceWith: 'loadUser',
      caseSensitive: true,
      wholeWord: true,
      regex: false,
      nodeIds: [docAId],
    },
  });
  assert.equal(repRes.statusCode, 200, repRes.body);
  assert.equal(repRes.json().replacedFiles, 1);
  assert.equal(repRes.json().replacedCount, 1);

  const afterNode = await app.inject({
    method: 'GET',
    url: `/api/v1/nodes/${docAId}`,
    headers: authHeaders(),
  });
  assert.equal(afterNode.statusCode, 200);
  const plainAfter = afterNode.json().plainText as string;
  assert.ok(plainAfter.includes('line1: loadUser'));
  assert.ok(plainAfter.includes('line2: fetchUserList'));
  assert.ok(plainAfter.includes('line3: FetchUser'));
});

test('对抗式安全回归：禁止 files/commit 篡改 storageKey 读取 yunshu.db 或穿越路径', async () => {
  const createRes = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders(),
    payload: { nodeType: 'pdf', section: 'docs', title: '安全测试文档.pdf' },
  });
  assert.equal(createRes.statusCode, 200, createRes.body);
  const nodeId = (createRes.json() as { node: { id: string } }).node.id;

  const badKeys = [
    'yunshu.db',
    '../yunshu.db',
    'files/' + 'a'.repeat(64) + '/../../yunshu.db',
    'files/' + 'b'.repeat(64) + '/mismatch.pdf',
  ];
  for (const storageKey of badKeys) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/files/commit',
      headers: authHeaders(),
      payload: {
        nodeId,
        baseVersion: 0,
        storageKey,
        fileName: 'evil.pdf',
        mimeType: 'application/pdf',
        fileSize: 128,
        sha256: 'a'.repeat(64),
      },
    });
    assert.equal(res.statusCode, 400, `Expected 400 for storageKey=${storageKey}, got ${res.statusCode}: ${res.body}`);
  }

  const { resolveStoragePath } = await import('../src/storage');
  assert.throws(() => resolveStoragePath('yunshu.db'));
  assert.throws(() => resolveStoragePath('../yunshu-other/secret.txt'));
  assert.throws(() => resolveStoragePath('files/../../etc/passwd'));
});

test('对抗式安全回归：SVG 资产强制 sandbox CSP、ReDoS 正则拦截、富文本替换转义与 OneNote XSS 净化', async () => {
  // 1. SVG 上传与 CSP sandbox 防护
  const svgPayload = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>';
  const upSvg = await app.inject({
    method: 'POST',
    url: '/api/v1/assets/image',
    headers: authHeaders({ 'content-type': 'image/svg+xml' }),
    payload: Buffer.from(svgPayload, 'utf8'),
  });
  assert.equal(upSvg.statusCode, 200, upSvg.body);
  const svgFile = (upSvg.json() as { fileName: string }).fileName;
  const getSvg = await app.inject({ method: 'GET', url: `/api/v1/assets/${svgFile}` });
  assert.equal(getSvg.statusCode, 200);
  assert.match(String(getSvg.headers['content-security-policy'] ?? ''), /sandbox/i);
  assert.equal(getSvg.headers['x-content-type-options'], 'nosniff');

  // 2. ReDoS 嵌套量词正则拦截
  const redosRes = await app.inject({
    method: 'GET',
    url: `/api/v1/search?q=${encodeURIComponent('(a+)+$')}&regex=1`,
    headers: authHeaders(),
  });
  assert.equal(redosRes.statusCode, 200);
  const redosJson = redosRes.json() as { hits: unknown[]; regexError?: string };
  assert.equal(redosJson.hits.length, 0);
  assert.ok(redosJson.regexError && redosJson.regexError.includes('嵌套量词'));

  // 3. 跨文档替换对 note 节点的 HTML 实体转义
  const noteRes = await app.inject({
    method: 'POST',
    url: '/api/v1/nodes',
    headers: authHeaders(),
    payload: {
      nodeType: 'note',
      section: 'notes',
      title: '替换转义测试',
      contentHtml: '<p>Hello TARGET_TOKEN world</p>',
      plainText: 'Hello TARGET_TOKEN world',
    },
  });
  assert.equal(noteRes.statusCode, 200);
  const noteId = (noteRes.json() as { node: { id: string } }).node.id;

  const repRes = await app.inject({
    method: 'POST',
    url: '/api/v1/search/replace',
    headers: authHeaders(),
    payload: {
      query: 'TARGET_TOKEN',
      replaceWith: '<img src=x onerror=alert(1)>',
      nodeIds: [noteId],
    },
  });
  assert.equal(repRes.statusCode, 200, repRes.body);
  const detailRes = await app.inject({
    method: 'GET',
    url: `/api/v1/nodes/${noteId}`,
    headers: authHeaders(),
  });
  const detailHtml = (detailRes.json() as { contentHtml: string }).contentHtml;
  assert.ok(!detailHtml.includes('<img src=x onerror=alert(1)>'), `Unescaped HTML injected: ${detailHtml}`);
  assert.ok(detailHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));

  // 4. OneNote 导入 XSS 净化
  const impRes = await app.inject({
    method: 'POST',
    url: '/api/v1/migrations/onepkg-batch',
    headers: authHeaders(),
    payload: {
      rootTitle: '安全导入测试',
      pages: [
        {
          title: '恶意页面',
          folderPath: [],
          level: 0,
          htmlContent: '<p onclick="alert(1)">正文</p><iframe src="https://evil.test"></iframe><a href="javascript:alert(2)">点我</a>',
        },
      ],
    },
  });
  assert.equal(impRes.statusCode, 200, impRes.body);
  const treeRes = await app.inject({ method: 'GET', url: '/api/v1/nodes/tree', headers: authHeaders() });
  const nodes = (treeRes.json() as { nodes: Array<{ id: string; title: string }> }).nodes;
  const evilNode = nodes.find((n) => n.title === '恶意页面');
  assert.ok(evilNode);
  const evilDetail = await app.inject({ method: 'GET', url: `/api/v1/nodes/${evilNode.id}`, headers: authHeaders() });
  const sanitized = (evilDetail.json() as { contentHtml: string }).contentHtml;
  assert.ok(!/onclick|javascript:|<iframe/i.test(sanitized), `Sanitization failed: ${sanitized}`);
});

test('持久身份认证：不退出永不过期、服务端更新/换密钥兼容、旧版过期 JWT 兼容与静默升级、单端退出隔离', async () => {
  const { SESSION_TOKEN_PREFIX, registerAuthRoutes, verifyAuthToken } = await import('../src/modules/auth');
  const { buildApp } = await import('../src/app');
  const Fastify = (await import('fastify')).default;
  const jwt = (await import('@fastify/jwt')).default;

  // 1. 注册与登录颁发 ys_ 前缀持久会话令牌
  assert.ok(token.startsWith(SESSION_TOKEN_PREFIX));
  const loginA = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: 'tester@yunshu.local', password: 'password123' },
  });
  assert.equal(loginA.statusCode, 200, loginA.body);
  const sessionA = (loginA.json() as { token: string }).token;
  assert.ok(sessionA.startsWith(SESSION_TOKEN_PREFIX));

  const loginB = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email: 'tester@yunshu.local', password: 'password123' },
  });
  assert.equal(loginB.statusCode, 200, loginB.body);
  const sessionB = (loginB.json() as { token: string }).token;
  assert.ok(sessionB.startsWith(SESSION_TOKEN_PREFIX));
  assert.notEqual(sessionA, sessionB);

  const meRes = await app.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: { authorization: `Bearer ${sessionA}` },
  });
  assert.equal(meRes.statusCode, 200, meRes.body);
  assert.equal((meRes.json() as { id: string }).id, userId);

  // 2. 服务端重启（新建 Fastify 实例）与 JWT_SECRET 变更后，持久会话仍有效
  const restartedApp = await buildApp({ logger: false });
  const rotatedSecretApp = Fastify({ logger: false });
  try {
    const meRestarted = await restartedApp.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${sessionA}` },
    });
    assert.equal(meRestarted.statusCode, 200, meRestarted.body);

    await rotatedSecretApp.register(jwt, {
      secret: 'rotated-secret-after-server-upgrade',
      verify: { ignoreExpiration: true },
    });
    await registerAuthRoutes(rotatedSecretApp);

    const meRotated = await rotatedSecretApp.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${sessionA}` },
    });
    assert.equal(meRotated.statusCode, 200, meRotated.body);

    // 3. 向后兼容旧版 7d JWT（含已过期 JWT），同时拦截篡改签名
    const expiredLegacyJwt = app.jwt.sign({
      userId,
      email: 'tester@yunshu.local',
      exp: Math.floor(Date.now() / 1000) - 3600,
    });
    const legacyMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${expiredLegacyJwt}` },
    });
    assert.equal(legacyMe.statusCode, 200, legacyMe.body);

    const tamperedJwt = `${expiredLegacyJwt.slice(0, -4)}xxxx`;
    const tamperedMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${tamperedJwt}` },
    });
    assert.equal(tamperedMe.statusCode, 401);

    // 4. 静默升级旧版 JWT 为持久会话令牌（幂等）
    const upgradeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/session/upgrade',
      headers: { authorization: `Bearer ${expiredLegacyJwt}` },
      payload: {},
    });
    assert.equal(upgradeRes.statusCode, 200, upgradeRes.body);
    const upgradeJson = upgradeRes.json() as { token: string; upgraded: boolean };
    assert.equal(upgradeJson.upgraded, true);
    assert.ok(upgradeJson.token.startsWith(SESSION_TOKEN_PREFIX));

    const upgradeAgain = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/session/upgrade',
      headers: { authorization: `Bearer ${upgradeJson.token}` },
      payload: {},
    });
    assert.equal(upgradeAgain.statusCode, 200, upgradeAgain.body);
    const upgradeAgainJson = upgradeAgain.json() as { token: string; upgraded: boolean };
    assert.equal(upgradeAgainJson.upgraded, false);
    assert.equal(upgradeAgainJson.token, upgradeJson.token);

    const meUpgradedRotated = await rotatedSecretApp.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${upgradeJson.token}` },
    });
    assert.equal(meUpgradedRotated.statusCode, 200, meUpgradedRotated.body);

    // 5. 显式退出仅吊销当前会话（HTTP 与 WebSocket verifyAuthToken 同步失效），不影响同账号其他设备
    const logoutARes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${sessionA}` },
      payload: {},
    });
    assert.equal(logoutARes.statusCode, 200);
    assert.deepEqual(logoutARes.json(), { ok: true });

    const meAfterLogoutA = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${sessionA}` },
    });
    assert.equal(meAfterLogoutA.statusCode, 401);
    assert.equal(verifyAuthToken(app, sessionA), null);

    const meBStillAlive = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${sessionB}` },
    });
    assert.equal(meBStillAlive.statusCode, 200, meBStillAlive.body);
    const wsPayloadB = verifyAuthToken(app, sessionB);
    assert.ok(wsPayloadB);
    assert.equal(wsPayloadB.userId, userId);

    // 退出旧版 JWT 会话也仅吊销该旧版 JWT
    const logoutLegacyRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${expiredLegacyJwt}` },
      payload: {},
    });
    assert.equal(logoutLegacyRes.statusCode, 200);

    const legacyAfterLogout = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${expiredLegacyJwt}` },
    });
    assert.equal(legacyAfterLogout.statusCode, 401);

    const meBStillAlive2 = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${sessionB}` },
    });
    assert.equal(meBStillAlive2.statusCode, 200, meBStillAlive2.body);
  } finally {
    await rotatedSecretApp.close();
    await restartedApp.close();
  }
});
