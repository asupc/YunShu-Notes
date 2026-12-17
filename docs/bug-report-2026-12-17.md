# 云树笔记（YunShu-Notes）全仓深度 BUG 审计报告

- **审计对象**：`D:\github\YunShu-Notes`（分支 `dev`，HEAD `7eff168`）
- **基线验证**：
  - `npm test`（`@yunshu/shared` + `@yunshu/server`）：11/11 通过
  - `npm run build`（`shared` + `server` + `web` TypeScript & Vite 构建）：全部通过
  - `cargo check`：本机未配置默认 rustup toolchain，Rust 代码通过全量逐行静态审计完成
  - 代码库状态：只读审计，工作区零修改（`git status` 干净）
- **覆盖范围**：100% 源码文件（`packages/shared`、`apps/server/src`、`apps/web/src`、`apps/tauri-app/src-tauri/src`、`apps/tauri-app/android-overrides`、`deploy/`、`scripts/`）

> [!IMPORTANT]
> 本报告仅收录**经代码直接核实、具备明确触发路径与实际影响**的缺陷，已剔除风格建议与推测性问题。

## 严重度总览

| 级别 | 数量 | 核心风险概览 |
| :--- | :---: | :--- |
| **P0 Critical** | 13 | ONLYOFFICE 保存 100% 失效、Markdown/HTML 零点击 XSS 与桌面端 RCE、Tauri 沙箱逃逸与任意文件读写、切换/并发导致的跨笔记覆写与本地磁盘数据销毁、离线同步永久死锁、Android 构建脚本 PS 5.1 必崩 |
| **P1 High** | 34 | 软删目录级联毁活跃笔记、无体 POST 400、`.json` 附件损坏为 `"[object Object]"`、纯文本同步写坏磁盘、冲突副本分区错乱、前端编辑器/预览/搜索/历史/本地目录核心功能失效、UNC 路径/注册表乱码、Office 同步契约断裂与冲突风暴、Android 分享拒收与跨账号泄露、Nginx/Docker/部署脚本故障 |
| **P2 Medium** | 7 组 | 服务端迁移与预览队列缺陷、Web 内存泄漏与竞态、编辑器交互与边界错误、UI 组件状态问题、Tauri 性能与路径边界、部署与构建健壮性 |
| **P3 Low** | 1 组 | `rankBetween` 边界反转、标签/反链匹配边界、DeepLink/FindBar/Canvas 边界、过期 SQL 迁移脚本 |

---

## P0 — Critical（安全高危 / 核心功能必败 / 数据丢失或损毁）

### BUG-01：ONLYOFFICE 在线编辑保存 100% 失败（`blobs/` 前缀被安全白名单拦截）
- **模块**：服务端后端
- **位置**：[onlyoffice.ts](../apps/server/src/modules/onlyoffice.ts#L340-L341)、[storage.ts](../apps/server/src/storage.ts#L9-L18)
- **成因**：保存回调将文件写入 `const storageKey = \`blobs/${sha256.slice(0, 2)}/${sha256}${ext}\``，但 `storage.ts` 中 `ALLOWED_STORAGE_PREFIXES = ['files/', 'previews/', 'assets/']` 禁止了 `blobs/` 前缀，`resolveStoragePath` 必然抛出 `Error('非法存储路径：禁止访问受限目录')`。
- **触发与影响**：用户在 ONLYOFFICE 在线编辑任意 Word/Excel 并保存（`status=2` 或 `6`）时，服务端必然抛错返回 `{ error: 1 }`，**所有在线编辑修改均无法保存**；历史已存为 `blobs/` 的旧版本也无法被读取或预览。
- **修复建议**：将 `onlyoffice.ts:340` 改为与其他上传一致的 `files/${sha256}/${safeName}`（并在 `storage.ts` 中若需兼容历史数据再评估只读迁移策略）。

### BUG-02：Markdown 预览零点击 XSS（桌面端可升级为 Tauri WebView RCE）
- **模块**：Web 核心 / 预览安全
- **位置**：[markdown.ts](../apps/web/src/lib/markdown.ts#L136-L143)、[markdown.ts](../apps/web/src/lib/markdown.ts#L240-L284)、[markdown.ts](../apps/web/src/lib/markdown.ts#L403-L419)、[MarkdownPreviewPane.tsx](../apps/web/src/components/MarkdownPreviewPane.tsx#L394)
- **成因**：`renderMathAndWikilinks` 与 `markdownToPreviewHtml` 直接对已渲染 HTML 字符串做全局正则替换，将 `<pre>...</pre>` 替换为 `@@YUNSHU_CODE_0@@` 并在末尾还原，替换范围包含 HTML 属性值（如 `title="..."`）。且 `MarkdownPreviewPane` 未经 `sanitizeHtml` 直接 `dangerouslySetInnerHTML`。
- **触发与影响**：打开包含如下内容的 Markdown 文档即零点击执行脚本：
  ````markdown
  ```a onerror=alert(1) b
  ```
  ![a](x "@@YUNSHU_CODE_0@@")
  ````
  还原后 `<pre data-code-info="a onerror=alert(1) b">` 中的双引号闭合 `img` 的 `title` 属性并注入 `onerror` 事件。在 Tauri 桌面端（且 `"csp": null`）可直接调用 `window.__TAURI_INTERNALS__.invoke` 读写任意本地文件或执行命令。
- **修复建议**：占位符使用每轮随机不可预测 token 且禁止在 HTML 标签属性内做文本替换，渲染前统一过严格的 DOM 净化或仅在文本节点做数学/双链/脚注替换。

### BUG-03：`sanitizeHtml.ts` 存在 mXSS 绕过（未屏蔽 `<noscript>`）
- **模块**：Web 核心 / 预览安全
- **位置**：[sanitizeHtml.ts](../apps/web/src/lib/sanitizeHtml.ts#L5-L19)、[sanitizeHtml.ts](../apps/web/src/lib/sanitizeHtml.ts#L46-L73)
- **成因**：`BLOCKED_TAGS` 漏掉了 `noscript`。`DOMParser().parseFromString(..., 'text/html')` 在脚本禁用模式下解析 `<noscript>` 子元素，允许 `<noscript><p title="</noscript><img src=x onerror=alert(1)>">` 通过净化并原样序列化；注入真实 DOM（脚本启用）后浏览器按 RAWTEXT 在 `</noscript>` 处提前闭合，触发 `<img onerror>` 执行。
- **触发与影响**：打开恶意富文本笔记、历史版本或 `.docx` 在线预览即触发任意 JS 执行。
- **修复建议**：将 `noscript`（以及 `xmp`、`noembed`、`noframes`、`title`、`textarea`、`plaintext`）加入 `BLOCKED_TAGS`，或改用成熟库如 DOMPurify。

### BUG-04：Tauri 工作区沙箱大面积绕过——多个未鉴权 IPC 命令支持任意文件读写
- **模块**：Tauri 桌面端（Rust）
- **位置**：[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L266-L292)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L392-L416)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L479-L597)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L1071-L1139)、[onepkg.rs](../apps/tauri-app/src-tauri/src/onepkg.rs#L24-L72)、[tauri.conf.json](../apps/tauri-app/src-tauri/tauri.conf.json#L25)
- **成因**：虽然代码设计了 `WORKSPACE_ROOTS`、`PendingOpenFiles`、`AllowedDropPaths` 做沙箱限制，但以下 IPC 命令完全未做路径授权校验：
  1. `read_local_open_file`：可读取磁盘任意位置的 `.env`/`.json`/`.conf`/`.ps1` 等文件，且可通过无限制的 `set_custom_file_formats` 任意追加 `pem`/`key`/`db`/`id_rsa` 等扩展名读取任意文件（上限 100 MB）。
  2. `write_local_markdown_file` / `backup_local_markdown_conflict`：可向磁盘任意路径写入 20 MB 并自动 `create_dir_all`，且 `TEXT_SYNC_EXTS` 已包含 `.ps1`/`.sh`/`.py`/`.js` 等脚本扩展名。
  3. `read_local_relative_asset`：不校验 `md_path` 授权，且显式允许 `rel_path` 为绝对路径或 `../` 穿越。
  4. `parse_onepkg_file`：可读取磁盘任意路径的 ZIP 文件并提取内容。
- **触发与影响**：配合 `"csp": null` 及 BUG-02/03 的 XSS，或仅靠 Markdown 图片相对/绝对路径引用，即可窃取本机敏感凭据或覆写 PowerShell/Shell 启动脚本实现持久化控机。
- **修复建议**：对所有文件读写命令强制校验 `WORKSPACE_ROOTS` / `PendingOpenFiles` / `AllowedDropPaths` / 已登记链接白名单；`read_local_relative_asset` 禁止绝对路径与 `..` 越界出父目录。

### BUG-05：Tauri 任意代码执行（RCE）——`open_office_node` 与 `open_local_file_with_system_default` 未过滤可执行文件
- **模块**：Tauri 桌面端（Rust）
- **位置**：[office_sync.rs](../apps/tauri-app/src-tauri/src/office_sync.rs#L70-L125)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L1530-L1560)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L1609-L1620)
- **成因**：`open_office_node` 接受任意 `file_name` 与 `download_url`，下载落盘后不做任何扩展名白名单/黑名单校验即调用 `app.opener().open_path(...)`（Windows 下为 `ShellExecuteW`）；`open_local_file_with_system_default` 也未拦截 `BLOCKED_EXEC_EXTS`（`.exe`/`.bat`/`.cmd`/`.vbs`/`.msi`/`.ps1`/`.reg`/`.lnk` 等），且 `write_local_workspace_text_file` 允许写入可执行扩展名。
- **触发与影响**：在本地目录树中点击 `.exe`/`.bat`/`.vbs` 等文件直接静默执行；恶意文档节点或前端 XSS 可直接远程下载并执行任意可执行程序。
- **修复建议**：`open_office_node` 严格限制白名单扩展名（仅 Office/PDF）并校验 URL 来源；`open_local_file_with_system_default` 拒绝 `BLOCKED_EXEC_EXTS` 并对高危类型增加显式确认。

### BUG-06：Windows 盘符前缀逃逸——`create_local_workspace_entry` 未拦截冒号 `:`
- **模块**：Tauri 桌面端（Rust / Windows）
- **位置**：[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L1564-L1591)
- **成因**：仅过滤了 `/`、`\`、`.`、`..`，未像 `rename_local_workspace_entry` 那样过滤 `:`，且 `parent.join(clean_name)` 后未对 `target` 再次调用 `ensure_path_in_workspace`。在 Windows 上 `PathBuf::from("D:\\ws").join("C:escaped.txt")` 会丢弃 `D:\ws` 直接解析为 `C:escaped.txt`（亦可创建 NTFS 备用数据流）。
- **触发与影响**：可在授权工作区之外的盘符或路径创建任意文件/目录。
- **修复建议**：拦截 `:` 及 Windows 非法文件名字符，并对 `target` 执行 `ensure_path_in_workspace(&target, true)`。

### BUG-07：切换笔记加载中编辑标题失焦，导致上一篇笔记正文永久覆盖当前笔记
- **模块**：Web 编辑器
- **位置**：[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L278-L286)、[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L801-L810)、[NoteEditor.tsx](../apps/web/src/components/NoteEditor.tsx#L317-L335)、[NoteEditor.tsx](../apps/web/src/components/NoteEditor.tsx#L759-L764)、[App.tsx](../apps/web/src/App.tsx#L1046-L1048)
- **成因**：`App.tsx` 未给 `<MarkdownEditor>` / `<NoteEditor>` 传 `key={activeNode.id}`；切换节点时两编辑器仅置 `loadedNodeId = null`，未清空 `latestMarkdownRef.current` / `latestBlocksRef.current`。而标题框仍可交互，且 `handleTitleBlur` 未检查 `loadedNodeId === node.id`。
- **触发与影响**：从笔记 A 切到笔记 B，在 `api.getNode(B)` 返回前修改 B 的标题并失焦，`handleTitleBlur` 会用 B 的 `node.id` 与 `baseRevision` 把 **A 的完整正文**提交保存并推送上云，**永久覆写笔记 B**。
- **修复建议**：为编辑器加 `key={activeNode.id}`，且在 `handleTitleBlur` 及所有持久化入口强校验 `loadedNodeId === node.id`。

### BUG-08：异步上传 / 磁盘同步期间切换笔记或继续输入，导致跨笔记覆写与编辑静默丢失
- **模块**：Web 编辑器
- **位置**：[NoteEditor.tsx](../apps/web/src/components/NoteEditor.tsx#L693-L727)、[NoteEditor.tsx](../apps/web/src/components/NoteEditor.tsx#L869-L903)、[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L524-L566)、[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L814-L926)
- **成因**：
  1. `NoteEditor.handleCanvasDrop` 在 `await` 上传完成后调用旧闭包 `addBlockAt`，`setBlocks(prev => ...)` 读到的是笔记 B 的 `prev`，却触发笔记 A 的 `scheduleSave(next)`，将笔记 B 的正文+标题写回笔记 A。
  2. `MarkdownEditor.insertSnippet` 使用陈旧的 React 状态 `markdown` 而非 `latestMarkdownRef.current`，且 `uploadAndInsertFiles` / `handleUploadLocalImagesToCloud` 均无切文档与并发编辑守卫。
  3. `MarkdownEditor` 监听 `watchedLocalPath` 的 `syncFromExternalDisk` 无 `cancelled` 标志，切笔记后异步返回会覆盖目标笔记状态并以错误标题/版本号保存。
- **触发与影响**：拖入/粘贴图片或一键上传本地图片期间继续打字，新输入内容会被直接抹掉；若期间切换笔记，会造成跨笔记污染与覆盖。
- **修复建议**：所有异步回调均使用 `latest*Ref` 并绑定 `cancelled` / `activeNodeIdRef.current === capturedNodeId` 校验。

### BUG-09：`LocalTextEditor` 保存本地文件后切走再切回，界面回滚为旧内容并在下次保存时销毁磁盘修改
- **模块**：Web 编辑器
- **位置**：[LocalTextEditor.tsx](../apps/web/src/components/LocalTextEditor.tsx#L135-L162)、[LocalTextEditor.tsx](../apps/web/src/components/LocalTextEditor.tsx#L179-L198)、[App.tsx](../apps/web/src/App.tsx#L266-L280)、[App.tsx](../apps/web/src/App.tsx#L389-L397)
- **成因**：`handleSaveLocal` 与全局 `flusher` 写盘后从未更新 `App.tsx` 中 `localSessionMap[tabId].content`，而 `App.tsx:392`（`if (localSessionMap[activeNodeId]) return;`）在切回已开标签时不再重读磁盘。`LocalTextEditor:158` 随之用旧的 `session.content` 重置编辑器。
- **触发与影响**：打开本地文件（内容 `v1`）→ 编辑为 `v2` 并保存/切换标签 → 切回该标签，编辑器显示旧内容 `v1` → 再次编辑保存为 `v3` 后，磁盘上原本已保存的 `v2` 被永久销毁。
- **修复建议**：每次落盘成功后同步更新 `localSessionMap[tabId].content`（或在切回标签时重新读取磁盘校验哈希）。

### BUG-10：`CodeMirrorEditor` 切换文件后按 `Ctrl+Z` 会将当前文件整体替换为上一个文件的内容
- **模块**：Web 编辑器
- **位置**：[CodeMirrorEditor.tsx](../apps/web/src/components/CodeMirrorEditor.tsx#L464-L478)、[LocalTextEditor.tsx](../apps/web/src/components/LocalTextEditor.tsx#L491)、[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L1731)
- **成因**：`CodeMirrorEditor` 未按文件/节点加 `key`，切换文件时通过 `view.dispatch({ changes: { from: 0, to: cur.length, insert: value } })` 全量替换文本，既未传 `Transaction.addToHistory.of(false)` 也未重建 `EditorState`。
- **触发与影响**：从 `A.ts` 切到 `B.ts` 后按 `Ctrl+Z`，CodeMirror 会撤销切文件替换事务，把 `B.ts` 全文变成 `A.ts` 并触发 `onChange` 自动存草稿或覆写磁盘。
- **修复建议**：按文件/节点路径为 `CodeMirrorEditor` 绑定 `key`，或在外部同步时附加 `Transaction.addToHistory.of(false)` 并重置 history 状态。

### BUG-11：乐观锁并发冲突检测（`noteRevision`）被静默绕过，后台拉树后直接覆盖他端修改
- **模块**：Web 编辑器 / 离线同步
- **位置**：[NoteEditor.tsx](../apps/web/src/components/NoteEditor.tsx#L192-L198)、[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L259-L265)、[syncDb.ts](../apps/web/src/lib/syncDb.ts#L243-L246)、[syncDb.ts](../apps/web/src/lib/syncDb.ts#L318-L323)
- **成因**：两编辑器在 `useEffect([node.noteRevision])` 中无条件把 `baseRevisionRef.current` 推进到更大的 `node.noteRevision`，未检查当前节点是否存在未同步修改（`dirtyRef.current` 或待发队列）。一旦 `loadTree()` 拉回他端新版本号 `N+1`，本地再敲一个字就会通过 `Math.max(N, N+1)` 把待发操作的 `baseRevision` 伪装成 `N+1`。
- **触发与影响**：设备 1 在 30 秒节流窗口内编辑笔记（基于 v5），设备 2 提交 v6，设备 1 触发一次 `loadTree()` 后继续编辑并同步，服务端不再返回 409 冲突，**静默覆盖设备 2 的修改**。
- **修复建议**：仅当当前节点无脏状态且无待发/冲突 `durableOps` 时才随 `node.noteRevision` 推进 `baseRevisionRef`（且仅应由本机 ACK 推进草稿基线）。

### BUG-12：离线发件箱 `OP_KEY_REUSED` 永久同步死锁
- **模块**：Web 核心 / 离线同步
- **位置**：[syncDb.ts](../apps/web/src/lib/syncDb.ts#L264-L281)、[syncDb.ts](../apps/web/src/lib/syncDb.ts#L303-L328)、[syncDb.ts](../apps/web/src/lib/syncDb.ts#L533-L544)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L1106-L1111)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L1242-L1269)
- **成因**：请求超时、网络抖动、401 或崩溃重启后，已发送到服务端的操作会被回退为 `status: 'pending'`（此时 `attempts >= 1`）。但 `saveDraftAndEnqueueUpdate` 合并新编辑时只判断 `o.status === 'pending'` 而不判断 `o.attempts === 0`，直接原地改写 `payload` 并复用原 `opId`（`Idempotency-Key`）。
- **触发与影响**：若第一次请求实际已在服务端提交并记录了幂等回执（响应丢包/超时），用户追加编辑后重试会触发服务端 `409 OP_KEY_REUSED`，该操作永久失败且点重试永远失败，只能放弃操作丢失新编辑。
- **修复建议**：仅允许合并 `o.status === 'pending' && o.attempts === 0` 的操作；`attempts > 0` 时应追加新 `opId` 的操作。

### BUG-13：`scripts/build-android-apk.ps1` 在 Windows PowerShell 5.1 常规构建直接崩溃
- **模块**：构建脚本
- **位置**：[build-android-apk.ps1](../scripts/build-android-apk.ps1#L1)、[build-android-apk.ps1](../scripts/build-android-apk.ps1#L118)、[build-android-apk.ps1](../scripts/build-android-apk.ps1#L179)、[build-android-apk.ps1](../scripts/build-android-apk.ps1#L196)、[build-android-apk.ps1](../scripts/build-android-apk.ps1#L316)
- **成因**：脚本声明 `#Requires -Version 5.1` 且设置 `$ErrorActionPreference = 'Stop'`，随后对预期可能写 stderr 的原生命令使用 `2>&1` / `*> $null`（如 `docker rm -f yunshu-android-build 2>&1 | Out-Null`）。在 Windows PowerShell 5.1 中，原生命令的 stderr 经重定向后会转为 `ErrorRecord` 并在 `Stop` 模式下立即终止脚本。
- **触发与影响**：无残留容器的常规构建执行到第 196 行立即报错退出；Docker 未启动（第 179 行）或 `-RefreshDeps` 删除不存在卷（第 316 行）同样直接抛出原始 `RemoteException` 中断。
- **修复建议**：调用预期可能失败的原生命令前临时切换 `$ErrorActionPreference = 'Continue'`，或改用 `cmd /c "... 2>nul"` 吞掉 stderr 后检查 `$LASTEXITCODE`。

---

## P1 — High（严重数据错乱 / 核心功能不可用 / 安全与跨端高危缺陷）

### BUG-14：服务端节点移动未校验目标是否已软删，清空回收站将级联永久销毁活跃笔记
- **模块**：服务端后端
- **位置**：[nodes.ts](../apps/server/src/modules/nodes.ts#L666-L694)、[db.ts](../apps/server/src/db.ts#L39)
- **成因**：`PATCH /api/v1/nodes/:id/move` 查询源节点与目标父节点 `target` 均未校验 `is_deleted = 0`（也未校验/同步 `section`）。而 `nodes.parent_id` 定义了 `ON DELETE CASCADE`。
- **触发与影响**：设备 A 删除目录 X，离线设备 B 将活跃笔记 Y 移入目录 X 后重连回放，服务端成功把活跃笔记 Y 挂在软删目录 X 下；日后清空回收站或到期自动清理 X 时，SQLite 外键级联会**直接永久删除活跃笔记 Y**。

### BUG-15：无请求体的 `POST` 带 `Content-Type: application/json` 必报 Fastify 400（文档版本恢复与迁移暂停完全失效）
- **模块**：Web 核心 / API 契约
- **位置**：[api.ts](../apps/web/src/lib/api.ts#L139-L142)、[api.ts](../apps/web/src/lib/api.ts#L431-L434)、[api.ts](../apps/web/src/lib/api.ts#L528-L529)、[OfficePreview.tsx](../apps/web/src/components/OfficePreview.tsx#L717)
- **成因**：`request()` 默认附加 `Content-Type: application/json`，但 `restoreVersion` 与 `pauseMigrationJob` 未传 `body: JSON.stringify({})`。Fastify 4 对空体 JSON 请求必然拒绝返回 `400 FST_ERR_CTP_EMPTY_JSON_BODY`。
- **触发与影响**：在 Office/PDF 历史版本抽屉点击「恢复此版本」或暂停 OneNote Graph 迁移任务 100% 失败。

### BUG-16：`.json` 笔记附件上传被静默损坏为 `"[object Object]"`，大体积/非 UTF-8 `.txt` 失败或乱码
- **模块**：服务端后端 / Web API
- **位置**：[api.ts](../apps/web/src/lib/api.ts#L471-L490)、[files.ts](../apps/server/src/modules/files.ts#L38-L40)、[files.ts](../apps/server/src/modules/files.ts#L145)
- **成因**：客户端直接以 `file.type` 作为 `Content-Type` 发送二进制流；服务端 `addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 200MB })` 不会覆盖 Fastify 内置的 `application/json` 和 `text/plain` 解析器（默认限额 1 MiB）。上传 `.json` 时 `req.body` 被解析为 JS 对象，经 `Buffer.from(String(req.body))` 落盘为 15 字节的 `"[object Object]"`。
- **触发与影响**：所有 `.json` 附件静默损坏；超过 1 MiB 的 `.txt`/`.json` 附件直接 413 失败；GBK 等非 UTF-8 文本附件上传即乱码。

### BUG-17：纯文本/代码文件（`.txt`/`.csv`/`.log`/`.json`）上云同步后被包裹三反引号并写坏磁盘原文件
- **模块**：Web 核心 / 本地同步
- **位置**：[markdown.ts](../apps/web/src/lib/markdown.ts#L632-L656)、[localFileOpen.ts](../apps/web/src/lib/localFileOpen.ts#L226-L269)、[localMdSync.ts](../apps/web/src/lib/localMdSync.ts#L333-L343)、[localMdSync.ts](../apps/web/src/lib/localMdSync.ts#L441-L445)
- **成因**：此类文件导入为 `nodeType: 'markdown'` 且 `contentHtml` 为 `<pre><code>...</code></pre>`。同步/打开时 `resolveMarkdownSource` 因正文无 Markdown 语法而 `<pre>` 命中 `hasRichHtmlStructure`，遂调用 `htmlToMarkdown` 将全文包上 ```` ```\n...\n``` ````；随后哈希比对判定“云端变更”，直接覆盖写回本地磁盘。
- **触发与影响**：桌面端打开或拖入 `.txt`/`.csv`/`.log`/`.json`（默认开启上云）会导致本机原始文件被自动加上围栏代码块标记从而损坏。

### BUG-18：`reconcileLinkedLocalMarkdown` 过早持久化 `lastSyncedHash`，失败后本地修改丢失并被云端覆盖
- **模块**：Web 核心 / 本地同步
- **位置**：[localMdSync.ts](../apps/web/src/lib/localMdSync.ts#L346-L355)、[localMdSync.ts](../apps/web/src/lib/localMdSync.ts#L442-L473)、[localMdSync.ts](../apps/web/src/lib/localMdSync.ts#L559-L584)
- **成因**：检测到本地有修改时，尚未调用 `api.updateNode` 或写草稿即先把 `lastSyncedHash` 更新为新磁盘哈希；若随后上云失败（网络异常/409/401 被 `catch {}` 吞掉），后续同步认为本地未变，一旦他端更新云端便会静默覆盖本地磁盘文件。
- **触发与影响**：外部编辑器修改已关联的本地 `.md` 文件后遇到瞬时网络错误，修改不再重试上云，并可能在下次云端变更时被无警告覆写丢失。

### BUG-19：文件名含连续点号 `..`（如 `report..v2.pdf`）在文档提交和附件下载时必报 400
- **模块**：服务端后端
- **位置**：[files.ts](../apps/server/src/modules/files.ts#L142)、[files.ts](../apps/server/src/modules/files.ts#L168)、[files.ts](../apps/server/src/modules/files.ts#L229)、[storage.ts](../apps/server/src/storage.ts#L32)
- **成因**：上传侧 `safeName` 清洗正则允许多个 `.`，成功落盘 `report..v2.pdf`；但 `isValidFileStorageKey` 与附件下载路由都用 `!fileName.includes('..')` 子串检查，导致上传成功却提交/下载失败。
- **触发与影响**：上传任意名称含 `..` 的 Office/PDF 文件在 `commit` 阶段必报 400；上传同名笔记附件成功后点击下载必报 400。

### BUG-20：文件冲突副本创建遗漏 `section` 字段，Office/PDF 冲突副本错入「笔记」区
- **模块**：服务端后端
- **位置**：[files.ts](../apps/server/src/modules/files.ts#L320-L323)
- **成因**：`INSERT INTO nodes` 省略了 `section` 列，默认值 `'notes'` 覆盖了原文档的 `node.section`（`'docs'`）。
- **触发与影响**：Word/Excel/PDF 产生冲突副本后，在「文档」分区树中不可见，反而错误落入「笔记」分区（且父节点属于 `docs`）。

### BUG-21：跨文档批量替换破坏富文本 HTML 实体、不留历史版本且混用 ISO 时间格式破坏排序
- **模块**：服务端后端
- **位置**：[nodes.ts](../apps/server/src/modules/nodes.ts#L1181)、[nodes.ts](../apps/server/src/modules/nodes.ts#L1193-L1244)
- **成因**：
  1. `replaceHtmlTextNodes` 直接在未解码的 HTML 文本段上跑正则，替换 `amp`/`nbsp`/`lt`/`gt`/`quot` 会将 `&amp;`/`&nbsp;` 改成 `&XYZ;` 破坏文档，且含 `&` 或跨标签的匹配使 `plain_text` 与 `content_html` 永久分叉。
  2. 替换操作未调用 `recordNoteVersion`，用户无法通过历史版本撤销误替换。
  3. 第 1181 行写入 `new Date().toISOString()`（含 `T`），而其他接口均使用 SQLite `datetime('now')`（含空格）；因 ASCII `'T' > ' '`，同日较早批量替换的笔记会永远排在同日较晚正常编辑的笔记之前。

### BUG-22：`markdown.ts` 链接/图片协议过滤可被控制字符与 Tab 绕过（点击触发 XSS）
- **模块**：Web 核心 / 预览安全
- **位置**：[markdown.ts](../apps/web/src/lib/markdown.ts#L20-L50)、[MarkdownPreviewPane.tsx](../apps/web/src/components/MarkdownPreviewPane.tsx#L348-L382)
- **成因**：`sanitizeHref` / `sanitizeImageSrc` 未清除 `\t`/`\r`/`\n` 及 C0 控制字符，形如 `[点我](<java	script:alert(1)>)` 或 `[点我](java&#x09;script:alert(1))` 可绕过检查，且点击时不命中 `MarkdownPreviewPane` 的任何 `preventDefault` 分支，浏览器按 WHATWG 规范剥离 Tab 后直接执行 `javascript:`。

### BUG-23：`api.ts` 传入 `init.signal` 导致 12 秒超时失效（同步锁永久卡死）且存在空指针崩溃
- **模块**：Web 核心 / 离线同步
- **位置**：[api.ts](../apps/web/src/lib/api.ts#L146-L154)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L1037)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L1106-L1111)
- **成因**：`request()` 写了 `signal: init?.signal ?? controller.signal`，当 `replayDurableQueue` 传入 `activeAbortController.signal` 时，内部的 12 秒超时 `controller` 完全不起作用；此外 `activeAbortController.signal` 在多次 `await` 后、内部 `try/catch` 外直接解引用，若期间登出置空会抛 `TypeError` 并将操作卡死在 `sending` 状态。
- **触发与影响**：弱网/黑洞 TCP 连接会使 `replayInFlight` 与跨标签页 `navigator.locks` 永久死锁直至刷新页面。

### BUG-24：登录时双拉树竞态（`workspaceKey=null` 覆盖状态）与 `loadTree` 缺少并发/会话保护
- **模块**：Web 核心 / 认证与状态
- **位置**：[AuthScreen.tsx](../apps/web/src/components/AuthScreen.tsx#L63-L65)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L783-L792)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L889-L1011)
- **成因**：`setUser()` 已异步启动 `initAuth()`（内含 `/api/health`、`workspaceKey` 初始化、重放队列及 `loadTree()`），但 `AuthScreen` 紧接着在 `workspaceKey === null` 时再次直接调用 `loadTree()`，且 `loadTree` 无请求序号守卫；后返回者若为 `workspaceKey=null` 的那次，将清空 `durableOps`/`pendingCount`/`openTabIds` 并丢弃未同步覆层。另 `loadTree` 还会用旧 `homeVisible` 覆盖用户刚点击的首页态，异步 `.then()` 也未检查 `sessionGeneration`。

### BUG-25：固定标签页从未恢复、超限时优先被淘汰，且登出未清空多处会话态
- **模块**：Web 核心 / 状态管理
- **位置**：[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L120-L129)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L859-L886)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L1710-L1715)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L1985-L1999)
- **成因**：`getScopedPinnedTabs` 从未被调用（刷新后固定标签全丢）；固定标签排在 `openTabIds` 头部，而超上限裁剪用 `.slice(-maxOpenTabs)` 从头部切掉，**第一个被淘汰的恰恰是固定标签**；`logout()` 与切换本地模式未清理 `pinnedTabIds`、`splitNodeId`、`localMdConflicts`、`officeSyncMap` 等状态，切换账号时产生跨账号残留。

### BUG-26：`SearchModal` 离线搜正文读死缓存永远 0 命中；在线搜索无竞态保护导致全局替换误伤错误文档
- **模块**：Web UI 组件
- **位置**：[SearchModal.tsx](../apps/web/src/components/SearchModal.tsx#L30)、[SearchModal.tsx](../apps/web/src/components/SearchModal.tsx#L430-L580)、[SearchModal.tsx](../apps/web/src/components/SearchModal.tsx#L677-L712)
- **成因**：离线搜索调用的是早已无人写入的 `localStorage` 旧缓存 `loadCachedNoteContent` 而非 IndexedDB `syncDb.loadDraft`；在线 `api.search` 无序号/取消控制且报错不清空旧 `hits`，慢请求后返会覆盖新结果，进而使全局替换（`Ctrl+Shift+H`）把新关键词替换进旧结果列表的错误文档中。

### BUG-27：`NoteHistoryDrawer` 重渲染自关、恢复失败静默卡死，且丢弃 `plainText` 损坏 Markdown/代码文件
- **模块**：Web UI 组件 / 编辑器
- **位置**：[NoteHistoryDrawer.tsx](../apps/web/src/components/NoteHistoryDrawer.tsx#L16)、[NoteHistoryDrawer.tsx](../apps/web/src/components/NoteHistoryDrawer.tsx#L151-L194)、[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L1156-L1167)
- **成因**：
  1. 父组件传入内联 `onClose={() => setHistoryOpen(false)}`，`popstate` 的 `useEffect` 依赖 `[open, onClose]`，任意重渲染（如 toast 消失、后台同步）都会触发 `history.back()`，异步 `popstate` 随即把抽屉自己关掉。
  2. `handleConfirmRestore` 无 `try/catch`，遇到 409 冲突或断网时产生未捕获 Promise 拒绝且弹窗无报错卡死。
  3. 恢复回调丢弃了服务端返回的 `res.plainText`，迫使 `MarkdownEditor` 走 `htmlToMarkdown(contentHtml)`，导致 KaTeX 公式、双链、Frontmatter、脚注及云端代码/纯文本文件恢复即严重损坏。

### BUG-28：`NoteEditor` 页内查找替换不更新 Tiptap 编辑器（一敲键即回滚），且永远只替换第一处
- **模块**：Web 编辑器
- **位置**：[NoteEditor.tsx](../apps/web/src/components/NoteEditor.tsx#L1512-L1585)、[CanvasBlockEditor.tsx](../apps/web/src/components/CanvasBlockEditor.tsx#L193-L206)
- **成因**：`onReplaceCurrent` / `onReplaceAll` 调用 `setBlocks(nextBlocks)` 但未递增 `externalSyncToken`，导致 `CanvasBlockEditor` 跳过 `editor.commands.setContent`；界面看似成功提示实则未变，只要键入一个字符 Tiptap 就会把未替换的旧 HTML 覆盖回去。且 `onReplaceCurrent` 忽略 `_activeIndex` 始终替换第 1 个匹配，`contentKey` 不含正文变化导致高亮陈旧。

### BUG-29：`NoteEditor` 多文本框下清空副文本框内容瞬间销毁该文本框
- **模块**：Web 编辑器
- **位置**：[NoteEditor.tsx](../apps/web/src/components/NoteEditor.tsx#L234-L244)、[NoteEditor.tsx](../apps/web/src/components/NoteEditor.tsx#L623-L652)
- **成因**：每次按键触发同步落盘，`persistBlocks` 立即过滤掉 `isBlockHtmlEmpty(b.html)` 的文本框并调用 `setBlocks(cleanedBlocks)`（且在 `setBlocks` updater 内部直接执行持久化副作用）。
- **触发与影响**：用户在第 2 个文本框全选按退格准备重写时，文本框当场消失，焦点与撤销栈一并丢失。

### BUG-30：`CodeMirrorEditor` 手动语言切换器 100% 不可用
- **模块**：Web 编辑器
- **位置**：[CodeMirrorEditor.tsx](../apps/web/src/components/CodeMirrorEditor.tsx#L522-L539)
- **成因**：重置 `useEffect` 错误地把 `manualLang` 写进了依赖数组（`useEffect(() => { setManualLang('auto'); }, [fileName, manualLang])`），而加载语言的 `useEffect` 反而漏了 `manualLang` 依赖。选择任意语言后瞬间弹回「自动」且永不加载对应语言包。

### BUG-31：`MarkdownPreviewPane` 切换明暗主题后 Mermaid 与 Shiki 代码块卡死在旧主题
- **模块**：Web 预览
- **位置**：[MarkdownPreviewPane.tsx](../apps/web/src/components/MarkdownPreviewPane.tsx#L58-L159)、[MarkdownPreviewPane.tsx](../apps/web/src/components/MarkdownPreviewPane.tsx#L265-L289)
- **成因**：首次渲染通过 `pre.replaceWith(...)` 原地替换了 DOM 中的 `<pre>`。切换 `theme` 时 `renderedHtml` 未变，React 不重置 `innerHTML`，副作用重新运行后 `querySelectorAll('pre')` 为空，导致深色模式下保留浅色黑字代码与浅色 Mermaid 线条，几乎不可读。

### BUG-32：`MarkdownEditor` 纯文本（`edit`）模式下导出 HTML/PDF 产出空白文档
- **模块**：Web 编辑器
- **位置**：[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L518-L521)、[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L1039-L1094)
- **成因**：`edit` 模式下 `renderedHtml` 返回 `''` 且预览区未挂载，`buildStandaloneExportHtml` 取到空正文却提示导出成功，产出仅有标题的空白文件。

### BUG-33：`OfficePreview` 切文档残留旧页码/滚动/标题、反链跳转被提前消费、退出定时器串文档、Excel 合并单元格未裁剪可致卡死
- **模块**：Web 预览 / 服务端
- **位置**：[OfficePreview.tsx](../apps/web/src/components/OfficePreview.tsx#L80-L95)、[OfficePreview.tsx](../apps/web/src/components/OfficePreview.tsx#L174-L184)、[OfficePreview.tsx](../apps/web/src/components/OfficePreview.tsx#L274-L308)、[OfficePreview.tsx](../apps/web/src/components/OfficePreview.tsx#L496-L569)、[files.ts](../apps/server/src/modules/files.ts#L528-L535)
- **成因**：
  1. 切文档未重置 `pdfPage`/`docxScrollRatio`/`docxHeading`/`selectionPopover`/`fileInfo`，导致新开 PDF 跳到旧文档页码、摘录写入错误文档位置。
  2. 跳转 `useEffect` 声明在拉取 `useEffect` 之前，切文档时 `loading` 仍为 `false`，直接消费并删掉了 `sessionStorage` 中的跳转目标。
  3. 退出 ONLYOFFICE 设定的 600ms 定时器未清理，600ms 内切去文档 B 会被文档 A 的回调数据覆盖。
  4. 服务端与前端均未将合并单元格 `rowSpan`/`colSpan` 裁剪到 500×50 预览窗口内，遇到整列合并（如 `A1:A1048576`）前端循环插入百万级 `skipSet` 导致页面卡死或 OOM。

### BUG-34：Tauri 符号链接沙箱逃逸（`scan_dir_recursive` 与 `ensure_path_in_workspace`）
- **模块**：Tauri 桌面端（Rust）
- **位置**：[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L138-L157)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L1141-L1226)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L1530-L1554)
- **成因**：`scan_dir_recursive` 跟随符号链接且先按软链名校验 `.md` 扩展名，再 `canonicalize` 解析到任意目标文件并写入 `AllowedDropPaths`（`read_local_drop_file` 不再检查扩展名）；`ensure_path_in_workspace(..., true)` 用会跟随软链的 `target.exists()` 判断，对指向工作区外的悬空软链误判为不存在而放行，在 `write_local_workspace_text_file` 触发 `rename` 失败回退 `fs::write` 时可穿透写出工作区。

### BUG-35：Windows UNC / SMB 网络共享路径被 `normalize_local_path` 破坏为非法相对路径
- **模块**：Tauri 桌面端（Rust / Windows）
- **位置**：[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L420-L427)
- **成因**：`canonicalize(r"\\192.168.1.71\code\a.md")` 返回 `\\?\UNC\192.168.1.71\code\a.md`，代码直接 `strip_prefix(r"\\?\")` 得到非法相对路径 `UNC\192.168.1.71\code\a.md`，导致所有 NAS/SMB 共享盘上的打开、工作区挂载、读写、搜索全部失效。

### BUG-36：Windows `reg query` OEM 编码与 UTF-8 错配，导致中文安装路径每次启动重写 100+ 注册表项且右键检测恒失败
- **模块**：Tauri 桌面端（Rust / Windows）
- **位置**：[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L683-L703)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L812-L855)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L1692-L1727)、[tauri.conf.json](../apps/tauri-app/src-tauri/tauri.conf.json#L3)
- **成因**：默认产品名为中文 `"云树笔记"`，`reg.exe query` 输出为系统 OEM 代码页（如 GBK），但 Rust 用 `String::from_utf8_lossy` 解码后与 UTF-8 `exe_str` 比较必然不匹配。每次启动均重复执行上百次 `reg add` 并触发 `SHChangeNotify` 闪烁桌面图标，设置中「右键菜单状态检查」即使刚修复完也恒报路径不一致。

### BUG-37：本机 Office 自动同步 IPC 契约断裂 + 409 冲突风暴 + 线程/句柄/旧 Token 永久泄漏
- **模块**：Tauri 桌面端（Rust） / Web 预览
- **位置**：[office_sync.rs](../apps/tauri-app/src-tauri/src/office_sync.rs#L113-L166)、[office_sync.rs](../apps/tauri-app/src-tauri/src/office_sync.rs#L226-L350)、[OfficePreview.tsx](../apps/web/src/components/OfficePreview.tsx#L622-L654)
- **成因**：
  1. Rust 持续 `emit("office:status", ...)`，但整个 `apps/web/src` 无任何监听代码，前端状态永远停在 `editing_local`，用户看不到上传成功、报错或冲突通知。
  2. 收到 409 后发起冲突副本 POST 却用 `let _ = ...` 丢弃错误仍回报“已创建冲突副本”；且不更新 `last_synced_hash`/`current_version`，之后每次按 `Ctrl+S` 都会再造一个重复冲突副本。
  3. 每个打开的文档永久泄漏 1 条 OS 线程 + `notify` 句柄 + `reqwest::Client`（登出不停止，仍持旧账号 Token）；`Client::new()` 无超时配置，卡死后线程永不响应 `stop_rx`；重开同文档时在 `fs::write` 与 `open_path` **之后**才停旧线程，易误触发旧版本回传与假冲突。

### BUG-38：本地/纯本地模式拖入工作区外文件必然被安全策略拒绝
- **模块**：Tauri 桌面端 / Web
- **位置**：[lib.rs](../apps/tauri-app/src-tauri/src/lib.rs#L73-L93)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L1497-L1502)、[localFileOpen.ts](../apps/web/src/lib/localFileOpen.ts#L508-L538)
- **成因**：原生拖放仅将路径写入 `AllowedDropPaths`，而本地/纯本地模式却调用只认 `WORKSPACE_ROOTS` 的 `read_local_workspace_text_file`，导致从桌面/下载目录拖入 `.md`/`.txt`/代码文件直接报“不在已授权工作区内”失败。

### BUG-39：Android `ShareReceiverActivity` 误拒 Chrome 分享、缺 `onNewIntent`、`BadParcelableException` 崩溃与隐藏主应用
- **模块**：Android 原生
- **位置**：[ShareReceiverActivity.kt](../apps/tauri-app/android-overrides/ShareReceiverActivity.kt#L13-L30)、[ShareReceiverActivity.kt](../apps/tauri-app/android-overrides/ShareReceiverActivity.kt#L51-L71)、[ShareReceiverActivity.kt](../apps/tauri-app/android-overrides/ShareReceiverActivity.kt#L106-L116)、[build-android-apk.ps1](../scripts/build-android-apk.ps1#L1108-L1114)
- **成因**：
  1. Android 10+ Chrome/浏览器分享纯文本链接时会在 `clipData` 附带预览缩略图 URI，57–67 行见 `item.uri != null` 一律拒收。
  2. Manifest 配置 `launchMode="singleTask"` 却未重写 `onNewIntent`，二次分享被静默丢弃。
  3. 导出 Activity 直接读取 Intent extras 未包 `try/catch`，第三方/OEM 自定义 Parcelable 会抛 `BadParcelableException` 闪退。
  4. `excludeFromRecents="true"` 与 `MainActivity` 共享默认 `taskAffinity`，冷启动经分享拉起后主应用从多任务列表消失。

### BUG-40：Android `YunShuShareBridge` 跨账号泄露待传分享与密钥、JNI 空参崩溃与 `FileProvider` 过度暴露
- **模块**：Android 原生
- **位置**：[YunShuShareBridge.kt](../apps/tauri-app/android-overrides/YunShuShareBridge.kt#L7-L36)、[ShareCaptureDb.kt](../apps/tauri-app/android-overrides/ShareCaptureDb.kt#L106-L143)、[build-android-apk.ps1](../scripts/build-android-apk.ps1#L945-L985)
- **成因**：`listPendingShareCaptures()` 返回数据库中所有账号的待传文本及 `boundWorkspaceKey`（仅靠前端 `.filter()` 过滤），拿到他人的 `boundWorkspaceKey` 后甚至可调用 `ackShareCapture` 删除他人队列；桥接方法参数为非空 Kotlin `String`，JS 传 `null`/`undefined` 在进入 `try` 前即抛未捕获 NPE；`FileProvider` 暴露整个 `filesDir` 与 `cacheDir` 且无目录限制。

### BUG-41：底部知识栏 `#tag` 点击无任何效果，且误用 `tmp_` 前缀匹配 `local_` 临时节点
- **模块**：Web UI 组件
- **位置**：[KnowledgeFooterBar.tsx](../apps/web/src/components/KnowledgeFooterBar.tsx#L33)、[KnowledgeFooterBar.tsx](../apps/web/src/components/KnowledgeFooterBar.tsx#L101-L108)
- **成因**：点击标签派发的 `yunshu-filter-tag` 事件全仓无任何监听者；临时节点前缀实际是 `local_` 而非 `tmp_`，导致未同步新建节点持续发 404 请求；切节点无取消守卫，快切时旧节点标签回填到新节点并在编辑标签时误写回服务端。

### BUG-42：同步中心冲突处理硬编码 `nodeType: 'note'`，损坏冲突的 Markdown 笔记
- **模块**：Web UI 组件
- **位置**：[SyncCenterDrawer.tsx](../apps/web/src/components/SyncCenterDrawer.tsx#L93-L135)
- **成因**：另存冲突副本固定创建 `nodeType: 'note'`，导出草稿固定走画布 `parseCanvasHtml` 导出，导致冲突的 Markdown 笔记副本变成富文本画布节点、导出的草稿源码被破坏。

### BUG-43：`LocalFolderExplorer` 对隐藏/已移除选中项按 `F2` 后永久锁死重命名功能
- **模块**：Web UI 组件
- **位置**：[LocalFolderExplorer.tsx](../apps/web/src/components/LocalFolderExplorer.tsx#L482-L528)、[LocalFolderExplorer.tsx](../apps/web/src/components/LocalFolderExplorer.tsx#L733-L758)
- **成因**：全部折叠、移除父目录或搜索过滤时未清除被隐藏节点的 `selectedFilePath`/`selectedDir`，按 `F2` 设置 `renamingTarget` 后因行未渲染无法触发 `onBlur`/`Escape` 取消，且第 485 行 `if (renamingTarget) return;` 导致整个会话期间 `F2` 重命名永久失效。

### BUG-44：Nginx `location /api/` 缺 `^~` 修饰符，`.html` 附件下载被劫持返回 404
- **模块**：部署配置（Nginx）
- **位置**：[nginx-note.678120.cn.conf](../deploy/nas/nginx-note.678120.cn.conf#L58)、[nginx-note.678120.cn.conf](../deploy/nas/nginx-note.678120.cn.conf#L92)
- **成因**：正则 `location ~* \.html$` 优先级高于普通前缀 `location /api/`，访问 `/api/v1/assets/file/<sha256>/report.html` 会被 Nginx 当作静态站点文件查找并返回 404。

### BUG-45：`deploy/docker-compose.yml` 缺 `ONLYOFFICE_INTERNAL_URL` 致保存回调 `ECONNREFUSED` 且默认弱密钥
- **模块**：部署配置（Docker）
- **位置**：[docker-compose.yml](../deploy/docker-compose.yml#L14-L21)、[docker-compose.yml](../deploy/docker-compose.yml#L37)
- **成因**：未配置 `ONLYOFFICE_INTERNAL_URL: http://yunshu-onlyoffice`，回调 `http://localhost:8088/cache/...` 无法重写，容器内回连自身 `localhost:8088` 必报 `ECONNREFUSED`；另默认 `JWT_SECRET` 为公开字符串且未被 `config.ts:10` 拦截自动随机生成。

### BUG-46：`scripts/deploy-fnos.sh` 未指定服务名，每次部署强行唤醒休眠的 `yunshu-onlyoffice`
- **模块**：部署脚本
- **位置**：[deploy-fnos.sh](../scripts/deploy-fnos.sh#L125)、[docker-compose.yml](../deploy/nas/docker-compose.yml#L51-L55)
- **成因**：执行 `docker compose -f "$compose" up -d` 而非 `up -d "$app"`，破坏了 ONLYOFFICE 0 内存按需休眠策略，并在无镜像时尝试拉取镜像拖慢/阻断发布。

### BUG-47：`scripts/start-windows.bat` 将 `.env` 建在仓库根目录，但服务端在 `apps/server` 下运行完全读不到
- **模块**：启动脚本
- **位置**：[start-windows.bat](../scripts/start-windows.bat#L6-L26)、[config.ts](../apps/server/src/config.ts#L1-L6)
- **成因**：`npm run dev --workspace=@yunshu/server` 的工作目录是 `apps/server`，`import 'dotenv/config'` 只读取 `apps/server/.env`，导致根目录 `.env` 全部失效且数据库写入 `apps/server/data/` 而非提示中的 `data/`。

---

## P2 — Medium（中等缺陷 / 边界故障 / 资源泄漏 / 健壮性问题）

### BUG-48：服务端 OneNote 迁移模块多重缺陷
- **位置**：[migration.ts](../apps/server/src/modules/migration.ts#L8-L21)、[migration.ts](../apps/server/src/modules/migration.ts#L61-L76)、[migration.ts](../apps/server/src/modules/migration.ts#L111-L128)、[migration.ts](../apps/server/src/modules/migration.ts#L199-L207)、[migration.ts](../apps/server/src/modules/migration.ts#L301-L311)
- **问题汇总**：
  1. `targetNodeId` 不存在或属他人账号时未拒绝，仍写入 `parent_id = targetNodeId`，造成外键 500 或跨租户级联删除隐患。
  2. `onepkg-batch` 的 `levelStack` 在跨目录（`folderPath` 变更）时未清空，子页会被错误挂到前一个目录的页面下。
  3. Graph API 导入未跟踪 `@odata.nextLink` 分页，每个分区静默截断仅导入前 20 页，且全部页面 `rank` 相同。
  4. `POST /api/v1/migrations/:jobId/pause` 先 `activePausedJobs.add(jobId)` 再按 `user_id` 更新 DB，存在越权暂停他人任务。
  5. `sanitizeOneNoteHtml` 正则缺陷：`(?:javascript|vbscript|data:text\/html):` 对 `data:text/html,` 尾部多了冒号导致完全漏防；未防无引号 `href=javascript:...` 及 `<img/onerror=...>`。

### BUG-49：服务端预览队列、ONLYOFFICE 管理、存储回收与认证边界缺陷
- **位置**：[onlyofficeManager.ts](../apps/server/src/modules/onlyofficeManager.ts#L85)、[onlyoffice.ts](../apps/server/src/modules/onlyoffice.ts#L266-L368)、[previewQueue.ts](../apps/server/src/previewQueue.ts#L48-L78)、[nodes.ts](../apps/server/src/modules/nodes.ts#L787-L834)、[db.ts](../apps/server/src/db.ts#L258-L271)、[auth.ts](../apps/server/src/modules/auth.ts#L130-L173)、[files.ts](../apps/server/src/modules/files.ts#L561-L616)
- **问题汇总**：
  1. `onlyofficeManager.checkHealth()` 含 `|| res.status === 200`，使得返回 HTTP 200 的 `"false"` 或 SPA `index.html` 均被误判为就绪。
  2. `onlyoffice.ts` 回调验签了 `baseVersion` 却完全未做冲突比对，会静默覆盖并发本机 Office 修改。
  3. `previewQueue.ts` 在 Windows 上构造 `-env:UserInstallation=file://C:/...` 缺少第三条斜杠（标准应为 `file:///C:/...`）；清空文档内容时 `if (text)` 跳过更新导致搜索残留旧文本。
  4. 永久删除节点、清空回收站、到期自动清理均只删 SQLite 记录，从不清理磁盘上无引用的 `data/files/` 与 `data/previews/` 物理文件，长期运行磁盘空间持续泄漏。
  5. 文件版本恢复（`POST /nodes/:id/versions/:version/restore`）不重新抽取 `plain_text`，全文检索仍命中旧版本内容；`files/commit` 不校验实际上传文件哈希/大小，`presign` 秒传不校验磁盘文件仍存在。
  6. `auth.ts` 注册与登录邮箱未做小写标准化，大小写差异导致登录失败或重复注册。

### BUG-50：Web 核心存储泄漏、截断、启动竞态、Windows 路径正则与 Shiki OOM
- **位置**：[App.tsx](../apps/web/src/App.tsx#L266-L280)、[App.tsx](../apps/web/src/App.tsx#L637)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L82-L118)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L1434-L1471)、[useAppStore.ts](../apps/web/src/store/useAppStore.ts#L1538-L1572)、[localFileOpen.ts](../apps/web/src/lib/localFileOpen.ts#L181-L273)、[appSettings.ts](../apps/web/src/lib/appSettings.ts#L186)、[shikiHighlight.ts](../apps/web/src/lib/shikiHighlight.ts#L99-L161)
- **问题汇总**：
  1. `localSessionMap` 在关闭标签/登出时永不移除条目且不调用 `URL.revokeObjectURL()`，大 PDF/Office `Blob` 与 `rawBytes` 永久泄漏。
  2. `saveLocalOpenedFiles` 按时间升序排列后取 `.slice(0, 60)`，打开超过 60 个本地文件后所有新开文件在重启时均被截断丢失。
  3. `createNodeDurable` 在两次 IndexedDB `await` 之前捕获 `curNodes` 并在之后写回，并发树更新被旧快照覆写。
  4. 启动时 `consumePendingLocalOpenFiles` 在 `loadTree()` 完成前执行（`nodes === []`），双击已关联的本地文件启动会误建重复云笔记。
  5. `tryReconnect` 从 `legacy-server` 升级到真实 `instanceId` 后直接切换 `workspaceKey`，未迁移旧键下的离线操作与草稿。
  6. `appSettings.ts:186`、`App.tsx:637`、`localFileOpen.ts:181, 520` 四处正则误写 `/[\/]/`（缺少 `\\`），Windows 路径格式识别与标题/Toast 截取失效。
  7. `shikiHighlight.ts` `parseHighlightLinesSpec` 对 `{1-99999999}` 无范围上限导致 tab 卡死/OOM；`getHighlighter()` 失败后未清除 `highlighterPromise` 导致整个会话代码高亮永久失效。

### BUG-51：编辑器与预览交互、同步、缓存与监听泄漏问题
- **位置**：[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L777-L799)、[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L884-L909)、[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L1096-L1232)、[MarkdownEditor.tsx](../apps/web/src/components/MarkdownEditor.tsx#L1730-L1743)、[MarkdownPreviewPane.tsx](../apps/web/src/components/MarkdownPreviewPane.tsx#L340-L356)、[OfficePreview.tsx](../apps/web/src/components/OfficePreview.tsx#L38-L60)、[OfficePreview.tsx](../apps/web/src/components/OfficePreview.tsx#L670-L720)、[LocalTextEditor.tsx](../apps/web/src/components/LocalTextEditor.tsx#L200-L268)、[SplitPreviewPane.tsx](../apps/web/src/components/SplitPreviewPane.tsx#L54-L63)、[FileAttachmentExtension.tsx](../apps/web/src/components/FileAttachmentExtension.tsx#L23-L135)、[CanvasBlockEditor.tsx](../apps/web/src/components/CanvasBlockEditor.tsx#L217-L300)、[ResizableImageExtension.tsx](../apps/web/src/components/ResizableImageExtension.tsx#L88-L116)、[MediaLightbox.tsx](../apps/web/src/components/MediaLightbox.tsx#L120-L143)
- **问题汇总**：
  1. `MarkdownEditor`：分屏/预览模式下查找索引基于渲染 DOM 而替换基于源码导致错位；等长替换因 `contentKey` 用 `.length` 不刷新高亮；云端代码文件 `Ctrl+F`/`Ctrl+H` 与 CodeMirror 冲突且 `Ctrl+S` 传 `triggerReplayNow=false` 不触发即时上云；`onCustomClick` 恒返 `true` 拦截了所有 `#md-fn-*` 脚注跳转（且 `querySelector` 遇 `[^1.2]` 抛 `DOMException`）；本地图片一键上云对带 title 的图片 `![a](./a.png "t")` 无法替换且误伤正文中其他 `(${rel})` 文本。
  2. `OfficePreview`：SDK `onload` 未挂载 `DocsAPI` 时未清缓存导致永久卡死；上传新版本 `PUT` 未检查 `res.ok`；版本恢复无 `try/catch`。
  3. `LocalTextEditor`：`keydown` `useEffect` 缺依赖数组且与 CodeMirror `Mod-s` 叠加导致每次 `Ctrl+S` 并发双写磁盘；脏工作区文本文件转存上云误调受限的 `writeLocalMarkdownDisk`。
  4. `SplitPreviewPane` 读取已废弃的 `localStorage` 旧缓存，离线或新建草稿分屏预览为空。
  5. `CanvasBlockEditor`、`MarkdownTocSidebar`、`MarkdownEditor` 分割条、`ResizableImageExtension`、`MediaLightbox` 五处拖拽均未在卸载时移除全局 `window` 指针监听与恢复 `document.body.style`，拖拽中切页会永久锁死页面选中态与光标。
  6. `FileAttachmentExtension` 未校验 `href` 协议，可持久化并触发 `javascript:`/`data:text/html`。

### BUG-52：UI 组件状态、拖拽与边界问题
- **位置**：[SidebarTree.tsx](../apps/web/src/components/SidebarTree.tsx#L651-L794)、[SidebarTree.tsx](../apps/web/src/components/SidebarTree.tsx#L1138-L1480)、[FolderGridView.tsx](../apps/web/src/components/FolderGridView.tsx#L205-L252)、[LocalFolderExplorer.tsx](../apps/web/src/components/LocalFolderExplorer.tsx#L601-L901)、[SearchModal.tsx](../apps/web/src/components/SearchModal.tsx#L451-L712)、[SettingsModal.tsx](../apps/web/src/components/SettingsModal.tsx#L355-L522)、[InboxDrawer.tsx](../apps/web/src/components/InboxDrawer.tsx#L72-L129)、[TrashDrawer.tsx](../apps/web/src/components/TrashDrawer.tsx#L77-L144)
- **问题汇总**：
  1. `SidebarTree`：右键菜单允许在 PDF/Word/笔记下新建子目录或上传文档（此类子目录在「移动到」弹窗不可达）；在「本地」标签或纯本地模式下拖入文件仍触发云端上传；`SidebarTree` 与 `FolderGridView` 上传 0 字节文件或中途失败时遗留无法打开的空壳文档节点。
  2. `LocalFolderExplorer`：关闭目录不清理 `childrenMap`/`autoLoadedDirsRef`，导致回退搜索命中已关闭目录文件；重命名回车未判断中文输入法 `isComposing`。
  3. `SearchModal`：`local_md` 模式及纯空格查询可触发未预览的全局替换；多处忽略 `flushCurrentEditor()` 返回值，保存失败仍继续替换/刷新导致编辑丢失。
  4. `SettingsModal`：纯本地模式仍请求 `/api/v1/trash/settings`；点「登录云端账号」退出本地模式未 flush 编辑器；按 `Escape` 穿透二级确认框且拖拽中关闭泄漏 body 样式。
  5. `InboxDrawer`：切换 `pending`/`archived` 存在请求竞态与按钮错配；后台切回自动投递后不刷新未读角标；打开已归档节点未 flush。
  6. `TrashDrawer`：离线打开仍发请求弹红错，恢复跳转前未 flush。

### BUG-53：Tauri 桌面端性能、路径编码与监控健壮性问题
- **位置**：[office_sync.rs](../apps/tauri-app/src-tauri/src/office_sync.rs#L44-L292)、[onepkg.rs](../apps/tauri-app/src-tauri/src/onepkg.rs#L24-L72)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L392-L620)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L953-L1636)、[file_assoc.rs](../apps/tauri-app/src-tauri/src/file_assoc.rs#L2038-L2062)、[lib.rs](../apps/tauri-app/src-tauri/src/lib.rs#L17-L46)
- **问题汇总**：
  1. `office_sync.rs`：首次打开未判断文件是否存在即重试 4 次 `sleep(500ms)` 阻塞 Tokio 2 秒；Windows 监控文件名区分大小写易漏同步；缺 `.pptx`/`.ppt` MIME；`api_base` 带尾部 `/` 拼出 `//api/v1/...`；上次上传失败后重开直接用云端覆盖未同步本地修改。
  2. `onepkg.rs`：解压无体积上限存在 ZIP 炸弹 OOM 风险（且 `panic="abort"`）；`async fn` 中同步阻塞 IO；扩展名区分大小写且吞掉非 UTF-8 编码错误。
  3. `build_search_snippet`：对 Unicode 大小写长度膨胀字符（如 `İ`）做 `end - start` 减法存在无符号下溢 panic（debug 崩溃 / release 摘要截空）。
  4. 单实例转发丢弃 `_cwd`，终端用相对路径唤起已运行实例失败。
  5. `pick_local_folder`、`apply_windows_file_associations`、`read_local_open_file` 为非 `async` 命令阻塞主 UI 线程，且 `Vec<u8>` 经 JSON 数组序列化放大 ~3.6×，打开 50–100 MB 文件极易卡死或 OOM。
  6. 写本地文件固定使用 `.{name}.yunshu-tmp`，并发写竞态且双失败路径泄漏临时文件。
  7. `read_local_relative_asset` 未做百分号解码（`%20`、中文 URL 编码）与 `file:///` 剥离，Typora/VS Code 常见图片路径加载失败。
  8. `watch_local_markdown_files` 监控删除事件时因文件已不存在导致 `canonicalize` 失败匹配不到 `target_map` 且吞掉 `watcher.watch` 错误；Windows `explorer /select,` 参数引号与正斜杠处理有误，含空格/逗号路径无法定位文件。

### BUG-54：部署与构建脚本健壮性缺陷
- **位置**：[nginx-note.678120.cn.conf](../deploy/nas/nginx-note.678120.cn.conf#L18-L84)、[Dockerfile](../apps/server/Dockerfile#L16-L24)、[build-android-apk.ps1](../scripts/build-android-apk.ps1#L189-L192)、[build-android-apk.ps1](../scripts/build-android-apk.ps1#L278-L282)、[build-android-apk.ps1](../scripts/build-android-apk.ps1#L629-L753)
- **问题汇总**：
  1. Nginx `/api/` 缺少 `proxy_request_buffering off`，500 MB 大文件上传先整包落盘缓冲导致进度条卡在 100%；`/onlyoffice/` 硬编码 `Connection "upgrade"`；`/assets/` 声明 `add_header` 覆盖了 server 级安全头。
  2. 服务端 `Dockerfile` 未复制 `package-lock.json`（依赖漂移）且 `CMD` 以 `npm` 为 PID 1，容器停止时 `SIGTERM` 无法可靠透传给 Node，SQLite WAL 易遭 `SIGKILL`。
  3. `build-android-apk.ps1`：`-DebugBuild` 分支漏传 `GRADLE_ROOT_FILE`/`MAVEN_MIRROR`；`keystore.properties` 仅设 `storePassword` 时 Gradle 脚本强转 `password as String` 抛 NPE；命名互斥锁未捕获 `AbandonedMutexException` 且未释放。

---

## P3 — Low（低危边界缺陷与架构漂移）

### BUG-55：共享库、后端与前端低危边界问题汇总
- **`rankBetween` 边界反转**：[packages/shared/src/index.ts](../packages/shared/src/index.ts#L168-L189) — 当 `next` 为 `'0'` 或以 `'0'` 结尾且 `prev` 为其前缀时，`rankBetween(null, '0')` 返回 `'0V'`，字典序大于 `'0'`（插到前面反而排到后面）。
- **知识库标签与反链边界**：[knowledge.ts](../apps/server/src/modules/knowledge.ts#L13-L46) — 十六进制色值排除正则误杀 `#add`/`#bad`/`#cafe`/`#face` 等合法英文标签；反链查询 `LIKE '%[[title]]%'` 未转义标题中的 `%` 与 `_`。
- **DeepLink 边界**：[deepLink.ts](../apps/web/src/lib/deepLink.ts#L42-L85) — `decodeURIComponent` 未包 `try/catch` 遇 `%` 抛 `URIError`；无 `scroll` 参数时 `Number(null) === 0` 误设 `scrollRatio: 0`；先存跳转再 `flushCurrentEditor`，flush 失败会残留跳转。
- **画布排序比较器非传递**：[canvasFormat.ts](../apps/web/src/lib/canvasFormat.ts#L93-L99) — `Math.abs(a.y - b.y) > 28 ? a.y - b.y : a.x - b.x` 违反严格弱序，导出纯文本/Markdown 块序可能错乱。
- **Markdown 辅助边界**：[markdownLinkNav.ts](../apps/web/src/lib/markdownLinkNav.ts#L147-L154) 对 `[[README.md]]` 无条件追加 `.md` 得到 `README.md.md`；[localMdSync.ts](../apps/web/src/lib/localMdSync.ts#L75-L123) `relativeAssetCache` 无上限不淘汰且不随磁盘变更失效；[NoteEditor.tsx](../apps/web/src/components/NoteEditor.tsx#L888) 拖入图片 `alt` 未转义且上传后缺 `targetEditor.isDestroyed` 守卫；[MarkdownPreviewPane.tsx](../apps/web/src/components/MarkdownPreviewPane.tsx#L359) / [CanvasBlockEditor.tsx](../apps/web/src/components/CanvasBlockEditor.tsx#L375) 锚点 `decodeURIComponent` 未捕获 `URIError`；[DocumentFindBar.tsx](../apps/web/src/components/DocumentFindBar.tsx#L201-L314) 同词不同行跳转无响应。
- **迁移脚本滞后**：[deploy/migrations/001_init.sql](../deploy/migrations/001_init.sql#L1-L82) 仅含早期 5 张表，缺少 `section`/`note_revision`/`note_versions`/`operation_receipts`/`inbox_items`/`nodes_fts`/`auth_sessions` 等后续全部表结构。
