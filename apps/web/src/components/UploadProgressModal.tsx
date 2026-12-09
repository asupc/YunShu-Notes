import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileUp,
  Loader2,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react';
import { useUploadProgressStore } from '../store/useUploadProgressStore';
import { formatBytes } from '../lib/uploadProgress';

export const UploadProgressModal: React.FC = () => {
  const open = useUploadProgressStore((s) => s.open);
  const title = useUploadProgressStore((s) => s.title);
  const minimized = useUploadProgressStore((s) => s.minimized);
  const finished = useUploadProgressStore((s) => s.finished);
  const items = useUploadProgressStore((s) => s.items);
  const setMinimized = useUploadProgressStore((s) => s.setMinimized);
  const close = useUploadProgressStore((s) => s.close);

  if (!open || items.length === 0) return null;

  const totalCount = items.length;
  const doneCount = items.filter((it) => it.status === 'done').length;
  const errorCount = items.filter((it) => it.status === 'error').length;
  const completedCount = doneCount + errorCount;
  const overallPercent =
    totalCount > 0
      ? Math.round(
          items.reduce(
            (sum, it) =>
              sum + (it.status === 'done' || it.status === 'error' ? 100 : it.progress),
            0
          ) / totalCount
        )
      : 0;

  if (minimized) {
    return (
      <div className="fixed bottom-4 right-4 z-[85] flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 shadow-2xl text-xs">
        {finished ? (
          errorCount > 0 ? (
            <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
          )
        ) : (
          <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
        )}
        <div className="min-w-[140px]">
          <div className="font-medium text-slate-800 dark:text-slate-100 flex items-center justify-between gap-2">
            <span className="truncate max-w-[140px]">
              {finished ? (errorCount > 0 ? `上传完成（${errorCount} 失败）` : '上传完成') : title}
            </span>
            <span className="font-mono text-[11px] text-slate-500">{overallPercent}%</span>
          </div>
          <div className="mt-1 h-1.5 w-full rounded-full bg-slate-100 dark:bg-neutral-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-200 ${
                errorCount > 0 ? 'bg-amber-500' : finished ? 'bg-emerald-500' : 'bg-blue-600'
              }`}
              style={{ width: `${overallPercent}%` }}
            />
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMinimized(false)}
          className="p-1 rounded hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-500"
          title="展开进度详情"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
        {finished && (
          <button
            type="button"
            onClick={close}
            className="p-1 rounded hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-500"
            title="关闭"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[85] bg-black/45 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {finished ? (
              errorCount > 0 ? (
                <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
              )
            ) : (
              <FileUp className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            )}
            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {finished
                ? errorCount > 0
                  ? `上传完成（成功 ${doneCount} / 失败 ${errorCount}）`
                  : `上传完成（共 ${doneCount} 个）`
                : title}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {!finished && (
              <button
                type="button"
                onClick={() => setMinimized(true)}
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-neutral-800"
                title="最小化到右下角"
              >
                <Minimize2 className="w-3.5 h-3.5" />
              </button>
            )}
            {finished && (
              <button
                type="button"
                onClick={close}
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-neutral-800"
                title="关闭"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Overall Progress */}
        <div className="px-4 pt-3.5 pb-2.5 bg-slate-50/70 dark:bg-neutral-900/50 border-b border-slate-200/80 dark:border-neutral-800/80">
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="text-slate-600 dark:text-slate-300">
              总进度：{completedCount} / {totalCount}
            </span>
            <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">
              {overallPercent}%
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-neutral-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-200 ${
                errorCount > 0 ? 'bg-amber-500' : finished ? 'bg-emerald-500' : 'bg-blue-600'
              }`}
              style={{ width: `${overallPercent}%` }}
            />
          </div>
        </div>

        {/* File List */}
        <div className="flex-1 overflow-y-auto px-4 py-2.5 space-y-2.5">
          {items.map((it) => (
            <div
              key={it.id}
              className="rounded-lg border border-slate-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-900/40 px-3 py-2"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 min-w-0">
                  {it.status === 'done' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  ) : it.status === 'error' ? (
                    <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                  ) : it.status === 'uploading' ? (
                    <Loader2 className="w-3.5 h-3.5 text-blue-600 animate-spin shrink-0" />
                  ) : (
                    <span className="w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-neutral-700 shrink-0" />
                  )}
                  <span className="truncate font-medium text-slate-800 dark:text-slate-100" title={it.fileName}>
                    {it.fileName}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0 text-[11px]">
                  {it.fileSize !== undefined && it.fileSize > 0 && (
                    <span className="text-slate-400">{formatBytes(it.fileSize)}</span>
                  )}
                  <span
                    className={
                      it.status === 'error'
                        ? 'text-red-500 font-medium'
                        : it.status === 'done'
                        ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                        : 'text-slate-500 dark:text-slate-400 font-mono'
                    }
                  >
                    {it.status === 'done'
                      ? '已完成'
                      : it.status === 'error'
                      ? '失败'
                      : it.stage
                      ? `${it.stage} ${it.progress}%`
                      : `${it.progress}%`}
                  </span>
                </div>
              </div>
              <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-100 dark:bg-neutral-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-150 ${
                    it.status === 'error'
                      ? 'bg-red-500'
                      : it.status === 'done'
                      ? 'bg-emerald-500'
                      : 'bg-blue-600'
                  }`}
                  style={{ width: `${it.status === 'done' ? 100 : it.progress}%` }}
                />
              </div>
              {it.error && (
                <div className="mt-1 text-[11px] text-red-500 break-all">{it.error}</div>
              )}
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2 text-xs">
          <span className="text-slate-500 dark:text-slate-400">
            {finished
              ? errorCount > 0
                ? '部分文件上传失败，请查看上方原因'
                : '所有文件已上传至云端'
              : '正在上传，请勿关闭窗口...'}
          </span>
          {finished ? (
            <button
              type="button"
              onClick={close}
              className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium"
            >
              完成
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setMinimized(true)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-neutral-700 hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-700 dark:text-slate-200"
            >
              后台运行
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
