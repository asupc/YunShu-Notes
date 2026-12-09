/**
 * 使用 XMLHttpRequest 上传二进制文件到预签名 URL，实时上报字节级上传进度
 */
export function putFileWithProgress(
  url: string,
  file: Blob,
  contentType: string,
  onProgress?: (loaded: number, total: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);
    if (contentType) {
      xhr.setRequestHeader('Content-Type', contentType);
    }

    xhr.upload.onprogress = (ev) => {
      const total = ev.lengthComputable && ev.total > 0 ? ev.total : file.size;
      if (total > 0 && onProgress) {
        onProgress(Math.min(ev.loaded, total), total);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        if (onProgress && file.size > 0) {
          onProgress(file.size, file.size);
        }
        resolve();
      } else {
        reject(new Error(`上传失败（HTTP ${xhr.status}）`));
      }
    };

    xhr.onerror = () => {
      reject(new Error('网络错误，文件上传中断'));
    };

    xhr.onabort = () => {
      reject(new Error('文件上传已取消'));
    };

    xhr.send(file);
  });
}

export function formatBytes(bytes?: number): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
