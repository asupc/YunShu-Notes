import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Cloud,
  FileCode2,
  FolderOpen,
  HardDrive,
  Keyboard,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Settings,
  Sun,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { api, getApiBase, isTauriRuntime, tauriInvoke } from '../lib/api';
import {
  FILE_TYPE_GROUPS,
  getRegisteredAssociationExtensions,
  loadAppSettings,
  saveAppSettings,
  shouldUploadExtToCloud,
  type YunShuAppSettings,
} from '../lib/appSettings';
import {
  listLocalMarkdownLinks,
  removeLocalMarkdownLink,
  revealLocalMarkdownInExplorer,
  type LocalMarkdownLink,
} from '../lib/localMdSync';
import { useAppStore } from '../store/useAppStore';

interface Props {
  open: boolean;
  onClose: () => void;
}

type SettingsTab = 'appearance' | 'file_assoc' | 'sync_trash' | 'shortcuts';

const SHORTCUTS = [
  { keys: 'Ctrl + K / Ctrl + Shift + F', desc: '全局全文搜索与命令面板' },
  { keys: 'Ctrl + F', desc: '聚焦当前文档固定搜索框' },
  { keys: 'Ctrl + H', desc: '展开文内查找与替换' },
  { keys: 'Ctrl + S', desc: '立即保存并同步当前笔记/本地文件' },
  { keys: 'Ctrl + Tab / Ctrl + Shift + Tab', desc: '在已打开的多文档标签间快速切换' },
  { keys: 'Ctrl + \\', desc: '折叠或展开左侧目录树' },
  { keys: '[[文档名]]', desc: '在 Markdown 源码中输入 [[ 唤起双链联想补全' },
  { keys: '#标签名', desc: '正文自动识别标签，或在底栏手动增删标签' },
];

export const SettingsModal: React.FC<Props> = ({ open, onClose }) => {
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const user = useAppStore((s) => s.user);
  const isOffline = useAppStore((s) => s.isOffline);
  const workspaceKey = useAppStore((s) => s.workspaceKey);
  const nodes = useAppStore((s) => s.nodes);
  const showTip = useAppStore((s) => s.showTip);

  const [tab, setTab] = useState<SettingsTab>('file_assoc');
  const [settings, setSettings] = useState<YunShuAppSettings>(() => loadAppSettings());
  const [expandedGroupId, setExpandedGroupId] = useState<string | null>('code_backend');
  const [applyingAssoc, setApplyingAssoc] = useState(false);
  const [retentionDays, setRetentionDays] = useState<number>(30);
  const [savingRetention, setSavingRetention] = useState(false);
  const [localLinks, setLocalLinks] = useState<LocalMarkdownLink[]>([]);

  useEffect(() => {
    if (!open) return;
    setSettings(loadAppSettings());
    setLocalLinks(listLocalMarkdownLinks(workspaceKey));
    if (!isOffline) {
      void api
        .getTrashSettings()
        .then((res) => setRetentionDays(res.retentionDays))
        .catch(() => {});
    }
  }, [open, workspaceKey, isOffline]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const updateSettings = (updater: (prev: YunShuAppSettings) => YunShuAppSettings) => {
    setSettings((prev) => {
      const next = updater(prev);
      return saveAppSettings(next);
    });
  };

  const handleApplyWindowsAssoc = async () => {
    if (!isTauriRuntime()) {
      showTip('请在 Windows 桌面客户端中使用系统默认打开方式注册', 'error');
      return;
    }
    setApplyingAssoc(true);
    try {
      const exts = getRegisteredAssociationExtensions(settings);
      const count = await tauriInvoke<number>('apply_windows_file_associations', { extensions: exts });
      showTip(`已为 Windows 当前用户注册 ${count} 种文件扩展名的打开方式（可在系统「默认应用」中设为默认）`);
    } catch (err) {
      showTip(err instanceof Error ? err.message : '注册文件关联失败', 'error');
    } finally {
      setApplyingAssoc(false);
    }
  };

  const handleResetLayoutWidths = () => {
    localStorage.setItem('yunshu_sidebar_width', '268');
    localStorage.setItem('yunshu_md_toc_width', '248');
    showTip('已恢复默认侧边栏与 Markdown 目录宽度，刷新或重开文档生效');
  };

  const nodeTitleMap = new Map(nodes.map((n) => [n.id, n.title]));

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-[84vh] bg-white dark:bg-neutral-950 rounded-xl shadow-2xl border border-slate-200 dark:border-neutral-800 flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between bg-slate-50/80 dark:bg-black shrink-0">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-blue-600" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">云树笔记 · 系统设置</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-neutral-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 主体：左侧分类导航 + 右侧配置项 */}
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row overflow-hidden">
          <nav className="sm:w-52 shrink-0 border-b sm:border-b-0 sm:border-r border-slate-200 dark:border-neutral-800 bg-slate-50/50 dark:bg-neutral-950 p-2 flex sm:flex-col gap-1 overflow-x-auto no-scrollbar">
            {(
              [
                ['file_assoc', '文件关联与云同步', FileCode2],
                ['appearance', '外观与编辑器', Palette],
                ['sync_trash', '同步与回收站', RefreshCw],
                ['shortcuts', '快捷键速查', Keyboard],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  tab === key
                    ? 'bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-neutral-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </nav>

          <div className={`flex-1 min-w-0 p-4 sm:p-6 ${tab === 'sync_trash' ? 'flex flex-col overflow-hidden' : 'overflow-y-auto space-y-5'}`}>
            {tab === 'file_assoc' && (
              <>
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      默认打开方式与按类型云端同步策略
                    </h3>
                    <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                      可为不同文件类型（含 txt、java、cs、cpp、cshtml、html、json 等）单独设置：通过系统打开或拖入后，是否自动上传云端并开启与 Markdown 一致的「本地 + 云端」双向同步；关闭上传则仅在本地编辑存盘。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={applyingAssoc}
                    onClick={() => void handleApplyWindowsAssoc()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40 shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${applyingAssoc ? 'animate-spin' : ''}`} />
                    <span>{applyingAssoc ? '正在注册...' : '应用到 Windows 打开方式'}</span>
                  </button>
                </div>

                <div className="space-y-2.5">
                  {FILE_TYPE_GROUPS.map((group) => {
                    const rule = settings.groupRules[group.id] ?? {
                      uploadToCloud: group.defaultUploadToCloud,
                      registerAssoc: group.defaultRegisterAssoc,
                    };
                    const isExpanded = expandedGroupId === group.id;
                    return (
                      <div
                        key={group.id}
                        className="rounded-xl border border-slate-200 dark:border-neutral-800 bg-slate-50/50 dark:bg-neutral-900/40 overflow-hidden"
                      >
                        <div className="px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setExpandedGroupId(isExpanded ? null : group.id)}
                            className="flex items-center gap-2 text-left min-w-0 flex-1"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                            ) : (
                              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                                <span>{group.label}</span>
                                <span className="text-[10px] font-normal text-slate-400">
                                  ({group.extensions.length} 种后缀)
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-500 truncate mt-0.5">{group.description}</div>
                            </div>
                          </button>

                          <div className="flex items-center gap-3 shrink-0 text-[11px]">
                            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-slate-600 dark:text-slate-300">
                              <input
                                type="checkbox"
                                checked={rule.registerAssoc}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  updateSettings((prev) => ({
                                    ...prev,
                                    groupRules: {
                                      ...prev.groupRules,
                                      [group.id]: { ...rule, registerAssoc: checked },
                                    },
                                  }));
                                }}
                                className="rounded accent-blue-600"
                              />
                              <span>系统打开方式</span>
                            </label>

                            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none font-medium text-slate-700 dark:text-slate-200">
                              <input
                                type="checkbox"
                                checked={rule.uploadToCloud}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  updateSettings((prev) => {
                                    const nextOverrides = { ...prev.extUploadOverrides };
                                    for (const ext of group.extensions) delete nextOverrides[ext];
                                    return {
                                      ...prev,
                                      groupRules: {
                                        ...prev.groupRules,
                                        [group.id]: { ...rule, uploadToCloud: checked },
                                      },
                                      extUploadOverrides: nextOverrides,
                                    };
                                  });
                                }}
                                className="rounded accent-emerald-600"
                              />
                              <span>{group.supportsTwoWayTextSync ? '上传并双向同步' : '打开后上传云端'}</span>
                            </label>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="px-4 pb-3 pt-2 border-t border-slate-200/70 dark:border-neutral-800 bg-white dark:bg-black/40">
                            <div className="text-[11px] text-slate-400 mb-2">
                              点击下方单个扩展名可独立切换策略（蓝色 = 上传并云同步，灰色 = 仅本地打开）：
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {group.extensions.map((ext) => {
                                const upload = shouldUploadExtToCloud(ext, settings);
                                return (
                                  <button
                                    key={ext}
                                    type="button"
                                    onClick={() => {
                                      updateSettings((prev) => ({
                                        ...prev,
                                        extUploadOverrides: {
                                          ...prev.extUploadOverrides,
                                          [ext]: !upload,
                                        },
                                      }));
                                    }}
                                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-mono border transition-colors ${
                                      upload
                                        ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                                        : 'bg-slate-100 dark:bg-neutral-900 border-slate-200 dark:border-neutral-800 text-slate-500 dark:text-slate-400'
                                    }`}
                                    title={upload ? `.${ext}：打开后上传云端并同步（点击切换为仅本地）` : `.${ext}：仅本地打开不上传（点击切换为上传云端）`}
                                  >
                                    {upload ? <Cloud className="w-3 h-3" /> : <HardDrive className="w-3 h-3" />}
                                    <span>.{ext}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {tab === 'appearance' && (
              <div className="space-y-5">
                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100">界面主题</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">在浅色与深色护眼模式之间切换</div>
                  </div>
                  <div className="flex items-center gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-neutral-900">
                    <button
                      type="button"
                      onClick={() => setTheme('light')}
                      className={`inline-flex items-center gap-1 px-3 py-1 rounded-md text-xs font-medium ${
                        theme === 'light' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      <Sun className="w-3.5 h-3.5" />
                      浅色
                    </button>
                    <button
                      type="button"
                      onClick={() => setTheme('dark')}
                      className={`inline-flex items-center gap-1 px-3 py-1 rounded-md text-xs font-medium ${
                        theme === 'dark' ? 'bg-black text-blue-400 shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      <Moon className="w-3.5 h-3.5" />
                      深色
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 flex items-center justify-between gap-4 flex-wrap">
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100">Markdown 默认视图模式</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      打开 Markdown 文档时的默认布局（纯代码文件会自动优先使用纯文本模式）
                    </div>
                  </div>
                  <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-neutral-900 text-xs">
                    {(
                      [
                        ['edit', '纯文本'],
                        ['split', '分屏'],
                        ['preview', '纯预览'],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() =>
                          updateSettings((prev) => ({
                            ...prev,
                            defaultMarkdownViewMode: m,
                          }))
                        }
                        className={`px-3 py-1 rounded-md font-medium ${
                          settings.defaultMarkdownViewMode === m
                            ? 'bg-white dark:bg-black text-blue-600 dark:text-blue-400 shadow-sm'
                            : 'text-slate-500'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100">界面布局尺寸</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">恢复左侧目录树（268px）与 Markdown 大纲（248px）默认宽度</div>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetLayoutWidths}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-neutral-800 hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-700 dark:text-slate-200"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    恢复默认宽度
                  </button>
                </div>
              </div>
            )}

            {tab === 'sync_trash' && (
              <div className="flex-1 min-h-0 flex flex-col gap-4">
                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 space-y-2 text-xs">
                  <div className="font-bold text-slate-900 dark:text-slate-100">账号与云端服务器</div>
                  <div className="text-slate-500">当前账号：{user?.displayName}（{user?.email}）</div>
                  <div className="text-slate-500">服务端地址：{getApiBase() || window.location.origin}</div>
                  <div className="text-slate-500">连接状态：{isOffline ? '离线模式（本地耐久队列缓存）' : '在线已连接'}</div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-neutral-800 p-4 flex items-center justify-between gap-4">
                  <div className="flex items-start gap-2.5">
                    <Trash2 className="w-4 h-4 text-red-500 mt-0.5 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-slate-900 dark:text-slate-100">回收站自动清理周期</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">超过保留天数的已删除文档将被自动永久清理</div>
                    </div>
                  </div>
                  <select
                    disabled={isOffline || savingRetention}
                    value={retentionDays}
                    onChange={async (e) => {
                      const next = Number(e.target.value);
                      setSavingRetention(true);
                      try {
                        const res = await api.updateTrashSettings(next);
                        setRetentionDays(res.retentionDays);
                        showTip(res.retentionDays === 0 ? '已关闭回收站自动清理' : `已设为 ${res.retentionDays} 天自动清理`);
                      } catch (err) {
                        showTip(err instanceof Error ? err.message : '保存失败', 'error');
                      } finally {
                        setSavingRetention(false);
                      }
                    }}
                    className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-800 dark:text-slate-100"
                  >
                    <option value={0}>不自动清理</option>
                    <option value={7}>7 天后自动清理</option>
                    <option value={30}>30 天后自动清理</option>
                    <option value={90}>90 天后自动清理</option>
                  </select>
                </div>

                <div className="flex-1 min-h-0 flex flex-col rounded-xl border border-slate-200 dark:border-neutral-800 p-4 gap-2.5 overflow-hidden">
                  <div className="flex items-center justify-between shrink-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      本机已绑定双向同步文件（{localLinks.length}）
                    </div>
                    <span className="text-[11px] text-slate-400">支持 Markdown 及全部开启云同步的文本/代码文件</span>
                  </div>
                  {localLinks.length === 0 ? (
                    <div className="text-xs text-slate-400 py-3">当前设备尚未绑定任何本地双向同步文件</div>
                  ) : (
                    <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-0.5">
                      {localLinks.map((link) => (
                        <div
                          key={link.nodeId}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 dark:bg-neutral-900 border border-slate-200/70 dark:border-neutral-800 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-slate-800 dark:text-slate-100 truncate">
                              {nodeTitleMap.get(link.nodeId) || '已删除节点'}
                            </div>
                            <div className="text-[11px] text-slate-400 truncate font-mono">{link.localPath}</div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => void revealLocalMarkdownInExplorer(link.localPath)}
                              className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-neutral-800 text-slate-500"
                              title="打开所在本地目录"
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (!workspaceKey) return;
                                removeLocalMarkdownLink(workspaceKey, link.nodeId);
                                setLocalLinks(listLocalMarkdownLinks(workspaceKey));
                                showTip('已解除该文件的本地双向绑定');
                              }}
                              className="p-1.5 rounded hover:bg-red-50 dark:hover:bg-red-950/60 text-slate-400 hover:text-red-500"
                              title="解除绑定"
                            >
                              <Unlink className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'shortcuts' && (
              <div className="space-y-2">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mb-3">常用快捷键与效率语法</h3>
                {SHORTCUTS.map((sc) => (
                  <div
                    key={sc.keys}
                    className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-lg border border-slate-200/80 dark:border-neutral-800 bg-slate-50/50 dark:bg-neutral-900/40 text-xs"
                  >
                    <span className="text-slate-700 dark:text-slate-200">{sc.desc}</span>
                    <kbd className="px-2 py-0.5 rounded bg-white dark:bg-black border border-slate-200 dark:border-neutral-700 font-mono text-[11px] text-slate-600 dark:text-slate-300 shrink-0">
                      {sc.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
