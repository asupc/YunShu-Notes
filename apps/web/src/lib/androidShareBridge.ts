export interface NativeShareCapture {
  captureId: string;
  text: string;
  createdAt: string;
  boundWorkspaceKey: string | null;
}

declare global {
  interface Window {
    YunShuShareBridge?: {
      listPendingShareCaptures: () => string;
      bindShareCapture: (captureId: string, workspaceKey: string) => string;
      ackShareCapture: (captureId: string, workspaceKey: string) => string;
    };
  }
}

export function hasAndroidShareBridge(): boolean {
  return typeof window !== 'undefined' && Boolean(window.YunShuShareBridge?.listPendingShareCaptures);
}

export function listNativeShareCaptures(): NativeShareCapture[] {
  if (!hasAndroidShareBridge()) return [];
  try {
    const raw = window.YunShuShareBridge!.listPendingShareCaptures();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as NativeShareCapture[]) : [];
  } catch {
    return [];
  }
}

export function bindNativeShareCapture(captureId: string, workspaceKey: string): { ok: boolean; error?: string } {
  if (!hasAndroidShareBridge()) return { ok: false, error: '当前平台不支持原生分享队列' };
  try {
    const raw = window.YunShuShareBridge!.bindShareCapture(captureId, workspaceKey);
    const parsed = JSON.parse(raw) as { ok?: boolean; error?: string };
    return { ok: Boolean(parsed.ok), error: parsed.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '绑定分享归属失败' };
  }
}

export function ackNativeShareCapture(captureId: string, workspaceKey: string): { ok: boolean; error?: string } {
  if (!hasAndroidShareBridge()) return { ok: false, error: '当前平台不支持原生分享队列' };
  try {
    const raw = window.YunShuShareBridge!.ackShareCapture(captureId, workspaceKey);
    const parsed = JSON.parse(raw) as { ok?: boolean; error?: string };
    return { ok: Boolean(parsed.ok), error: parsed.error };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '确认原生分享回执失败' };
  }
}
