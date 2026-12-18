import type { ByteRange } from './range';
import { byteRangeLength } from './range';

export const RANGE_CACHE_BYTES = 32 * 1024 * 1024;
export const RANGE_CACHE_MAX_ENTRY = 16 * 1024 * 1024;

export interface RangeCacheOptions {
    maxBytes?: number,
    maxEntryBytes?: number
}

export interface RangeCacheEntry {
    readonly fileKey: string,
    readonly start: number,
    readonly end: number,
    readonly bytes: Uint8Array,
    readonly total: number | null,
    readonly contentType: string
}

export interface RangeCacheHit {
    readonly bytes: Uint8Array,
    readonly total: number | null,
    readonly contentType: string
}

interface StoredEntry extends RangeCacheEntry {
    readonly key: string
}

/**
 * Byte-bounded LRU cache of validated media ranges, keyed by the file's stable registry key.
 * Entries of one file can be combined to answer a subrange request.
 */
export class RangeCache {
    readonly maxBytes: number;
    readonly maxEntryBytes: number;
    private readonly entries = new Map<string, StoredEntry>();
    private bytes = 0;
    private hits = 0;
    private misses = 0;

    constructor(options: RangeCacheOptions = {}) {
        this.maxBytes = Math.max(0, Math.trunc(options.maxBytes ?? RANGE_CACHE_BYTES));
        this.maxEntryBytes = Math.max(0, Math.trunc(options.maxEntryBytes ?? RANGE_CACHE_MAX_ENTRY));
    }

    put(fileKey: string, range: ByteRange, bytes: Uint8Array, total: number | null, contentType: string): boolean {
        const length = byteRangeLength(range);
        if (length <= 0 || bytes.byteLength !== length || length > this.maxEntryBytes || length > this.maxBytes) {
            return false;
        }
        const key = `${fileKey}:${range.start}-${range.end}`;
        const previous = this.entries.get(key);
        if (previous !== undefined) {
            this.entries.delete(key);
            this.bytes -= previous.bytes.byteLength;
        }
        // Copy: the caller's job buffer may be handed to the page and must not be aliased by the cache.
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const entry: StoredEntry = {
            key,
            fileKey,
            start: range.start,
            end: range.end,
            bytes: copy,
            total,
            contentType
        };
        this.entries.set(key, entry);
        this.bytes += copy.byteLength;
        this.evict();
        return true;
    }

    get(fileKey: string, range: ByteRange): RangeCacheHit | null {
        const length = byteRangeLength(range);
        if (length <= 0) {
            this.misses++;
            return null;
        }
        const matching: StoredEntry[] = [];
        for (const entry of this.entries.values()) {
            if (entry.fileKey !== fileKey) continue;
            if (entry.end < range.start || entry.start > range.end) continue;
            matching.push(entry);
        }
        matching.sort((a, b) => a.start - b.start);
        let cursor = range.start;
        let total: number | null = null;
        let contentType = '';
        const pieces: Uint8Array[] = [];
        for (const entry of matching) {
            if (entry.start > cursor) break;
            if (entry.end < cursor) continue;
            const from = cursor - entry.start;
            const to = Math.min(entry.end, range.end) - entry.start + 1;
            if (to > from) {
                pieces.push(entry.bytes.subarray(from, to));
                cursor = entry.start + to;
                if (total === null) total = entry.total;
                if (contentType === '') contentType = entry.contentType;
            }
            if (cursor > range.end) break;
        }
        if (cursor <= range.end) {
            this.misses++;
            return null;
        }
        const out = new Uint8Array(length);
        let offset = 0;
        for (const piece of pieces) {
            out.set(piece, offset);
            offset += piece.byteLength;
        }
        // Touch the entries that answered the request so LRU keeps them.
        for (const entry of matching) {
            if (this.entries.delete(entry.key)) {
                this.entries.set(entry.key, entry);
            }
        }
        this.hits++;
        return { bytes: out, total, contentType };
    }

    stats() {
        return { hits: this.hits, misses: this.misses, bytes: this.bytes, entries: this.entries.size };
    }

    clear(): void {
        this.entries.clear();
        this.bytes = 0;
        this.hits = 0;
        this.misses = 0;
    }

    private evict(): void {
        while (this.bytes > this.maxBytes) {
            const oldest = this.entries.keys().next().value as string | undefined;
            if (oldest === undefined) break;
            const entry = this.entries.get(oldest);
            if (entry === undefined) break;
            this.entries.delete(oldest);
            this.bytes -= entry.bytes.byteLength;
        }
    }
}
