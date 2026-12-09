import { create } from 'zustand';

export type UploadItemStatus = 'pending' | 'uploading' | 'done' | 'error';

export interface UploadProgressItem {
  id: string;
  fileName: string;
  fileSize?: number;
  progress: number;
  status: UploadItemStatus;
  stage?: string;
  error?: string;
}

interface UploadProgressState {
  open: boolean;
  title: string;
  minimized: boolean;
  finished: boolean;
  batchId: number;
  items: UploadProgressItem[];

  startBatch: (
    title: string,
    items: Array<{ id: string; fileName: string; fileSize?: number; stage?: string }>
  ) => number;
  appendItems: (
    batchId: number,
    items: Array<{ id: string; fileName: string; fileSize?: number; stage?: string }>
  ) => void;
  updateItem: (id: string, patch: Partial<UploadProgressItem>) => void;
  finishBatch: (batchId: number) => void;
  setMinimized: (minimized: boolean) => void;
  close: () => void;
}

let autoCloseTimer: ReturnType<typeof setTimeout> | null = null;
let batchSeq = 0;

function clearAutoCloseTimer() {
  if (autoCloseTimer) {
    clearTimeout(autoCloseTimer);
    autoCloseTimer = null;
  }
}

export const useUploadProgressStore = create<UploadProgressState>((set, get) => ({
  open: false,
  title: '正在上传文件',
  minimized: false,
  finished: false,
  batchId: 0,
  items: [],

  startBatch: (title, rawItems) => {
    clearAutoCloseTimer();
    const nextBatchId = ++batchSeq;
    const items: UploadProgressItem[] = rawItems.map((it) => ({
      id: it.id,
      fileName: it.fileName,
      fileSize: it.fileSize,
      progress: 0,
      status: 'pending',
      stage: it.stage ?? '等待上传',
    }));
    set({
      open: true,
      title,
      minimized: false,
      finished: false,
      batchId: nextBatchId,
      items,
    });
    return nextBatchId;
  },

  appendItems: (batchId, rawItems) => {
    if (get().batchId !== batchId) return;
    const nextItems: UploadProgressItem[] = rawItems.map((it) => ({
      id: it.id,
      fileName: it.fileName,
      fileSize: it.fileSize,
      progress: 0,
      status: 'pending',
      stage: it.stage ?? '等待上传',
    }));
    set((state) => ({
      items: [...state.items, ...nextItems],
    }));
  },

  updateItem: (id, patch) => {
    set((state) => ({
      items: state.items.map((it) =>
        it.id === id
          ? {
              ...it,
              ...patch,
              progress:
                patch.progress !== undefined
                  ? Math.max(0, Math.min(100, Math.round(patch.progress)))
                  : it.progress,
            }
          : it
      ),
    }));
  },

  finishBatch: (batchId) => {
    if (get().batchId !== batchId) return;
    set({ finished: true });
    const hasError = get().items.some((it) => it.status === 'error');
    if (!hasError) {
      clearAutoCloseTimer();
      autoCloseTimer = setTimeout(() => {
        if (get().batchId === batchId && get().finished) {
          set({ open: false, minimized: false });
        }
      }, 1800);
    }
  },

  setMinimized: (minimized) => set({ minimized }),

  close: () => {
    clearAutoCloseTimer();
    set({ open: false, minimized: false });
  },
}));
