import {vi} from 'vitest';

export interface Download {
  name: string;
  blob: Blob;
}

/**
 * Capture files the app offers for download. jsdom has no object URLs and
 * would not download a link it is told to click.
 */
export function captureDownloads(): Download[] {
  const downloads: Download[] = [];
  const blobs = new Map<string, Blob>();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: (blob: Blob) => {
      const url = `blob:test/${blobs.size}`;
      blobs.set(url, blob);
      return url;
    },
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: (url: string) => blobs.delete(url),
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    const blob = blobs.get(this.href);
    if (blob !== undefined) {
      downloads.push({name: this.download, blob});
    }
  });
  return downloads;
}

/** Restore the global `URL` methods patched by `captureDownloads`. */
export function cleanupDownloads(): void {
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
}
