import { convertFileSrc } from "@tauri-apps/api/core";
import type { FileInfo } from "../types";

export const MEDIA_PROTOCOL_NAME = "petbottle-media";

export interface CachedBlobEntry {
  url: string;
  size: number;
}

const DEFAULT_MAX_ENTRIES = 10;
const DEFAULT_MAX_BYTES = 48 * 1024 * 1024; // 48 MiB

export function buildMediaCacheKey(
  path: string,
  size: number,
  modifiedMs?: number
): string {
  return `${path}::${size}::${modifiedMs ?? 0}`;
}

export function buildMediaProtocolUrl(fileInfo: Pick<FileInfo, "path" | "size" | "modified_ms">): string {
  const base = convertFileSrc(fileInfo.path, MEDIA_PROTOCOL_NAME);
  const version = `${fileInfo.size}-${fileInfo.modified_ms ?? 0}`;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}v=${version}`;
}

/**
 * Bounded LRU cache for fallback Blob URLs so switching back to recently viewed
 * media files does not re-read and re-copy bytes across IPC.
 */
export class MediaBlobCache {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly revoke: (url: string) => void;
  private readonly entries = new Map<string, CachedBlobEntry>();
  private totalBytes = 0;

  constructor(options?: {
    maxEntries?: number;
    maxBytes?: number;
    revoke?: (url: string) => void;
  }) {
    this.maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;
    this.revoke = options?.revoke ?? ((url) => URL.revokeObjectURL(url));
  }

  get(key: string): string | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.url;
  }

  set(key: string, url: string, size: number): void {
    const safeSize = Math.max(0, size);
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.size;
      if (existing.url !== url) {
        this.revoke(existing.url);
      }
      this.entries.delete(key);
    }

    this.entries.set(key, { url, size: safeSize });
    this.totalBytes += safeSize;

    // Evict least-recently-used entries while over budget (always keep the newest entry)
    while (
      this.entries.size > 1 &&
      (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes)
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined || oldestKey === key) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        this.totalBytes -= oldest.size;
        this.revoke(oldest.url);
      }
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      this.revoke(entry.url);
    }
    this.entries.clear();
    this.totalBytes = 0;
  }

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }
}

export const sharedMediaBlobCache = new MediaBlobCache();
