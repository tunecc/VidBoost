// Ported from Make-Bilibili-Great-Than-Ever-Before (MIT, Copyright (c) 2024 Sukka), commit a31eea9 (src/core/player/playinfo.ts).
//
// Adaptation: the userscript's `unsafeWindow` becomes the MAIN-world `window`; `onDOMContentLoaded`
// (upstream `src/utils/on-load-event.ts`, outside this work package's file list) is inlined below
// verbatim; imports come from the local `../logger`, `../types` and `../interceptor/` modules.

import { logger } from '../logger';
import type { MakeBilibiliGreatThanEverBeforeHook } from '../types';
import { getUrlFromRequest } from '../interceptor/getUrlFromRequest';
import { isObject } from '../interceptor/isObject';
import type { ReadonlyURL } from '../interceptor/readonlyUrl';
import { playinfoSourceOf } from './registry';
import type { Stats } from '../stats';

declare global {
    interface Window {
        __playinfo__?: unknown
    }
}

const playurlApiRegex = /\/\/api\.bilibili\.com\/(?:x\/player\/(?:wbi\/)?playurl|pgc\/player\/web\/(?:v2\/)?playurl|pugv\/player\/web\/playurl)(?:[#/?]|$)/;

export function isPlayurlApi(url: string | ReadonlyURL): boolean {
    return playurlApiRegex.test(url.toString());
}

/** Upstream `src/utils/on-load-event.ts` (inlined) */
function onDOMContentLoaded(callback: () => void) {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', callback, { once: true });
    } else {
        callback();
    }
}

/**
 * Catch every playinfo the page receives: the one embedded in the page (`window.__playinfo__`),
 * and every playurl API response over XHR or fetch.
 */
type IngestPlayinfo = (json: object, meta: string, sourceUrl?: string) => void;

const REFRESH_SUCCESS_COOLDOWN_MS = 60 * 1000;
const REFRESH_FAILURE_BACKOFF_MS = 30 * 1000;

let refreshImpl: ((videoKey: string) => Promise<boolean>) | null = null;

/** Ask the playinfo module to re-fetch signed addresses for a video, when it knows a source URL */
export function refreshPlayinfo(videoKey: string): Promise<boolean> {
    return refreshImpl ? refreshImpl(videoKey) : Promise.resolve(false);
}

export function initPlayinfoCapture(
    { onXhrResponse, onResponse, nativeFetch }: Pick<MakeBilibiliGreatThanEverBeforeHook, 'onXhrResponse' | 'onResponse' | 'nativeFetch'>,
    ingest: IngestPlayinfo,
    stats?: Stats
) {
    let current: unknown = window.__playinfo__;
    let lastIngested: unknown = null;

    const ingestEmbedded = (value: unknown, meta: string) => {
        if (value !== lastIngested && isObject(value)) {
            lastIngested = value;
            ingest(value, meta);
        }
    };

    ingestEmbedded(current, 'window.__playinfo__');

    const inflight = new Map<string, Promise<boolean>>();
    const nextAllowedAt = new Map<string, number>();
    refreshImpl = (videoKey: string) => {
        const source = playinfoSourceOf(videoKey);
        if (source === null) return Promise.resolve(false);
        const existing = inflight.get(videoKey);
        if (existing !== undefined) return existing;
        if ((nextAllowedAt.get(videoKey) ?? 0) > Date.now()) return Promise.resolve(false);
        const task = (async () => {
            stats?.refreshAttempt();
            try {
                const response = await nativeFetch(source, {
                    method: 'GET',
                    credentials: 'include',
                    cache: 'no-store'
                });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const json: unknown = await response.json();
                if (!isObject(json)) throw new Error('playinfo refresh returned a non-object JSON');
                ingest(json, 'playurl refresh API', source);
                nextAllowedAt.set(videoKey, Date.now() + REFRESH_SUCCESS_COOLDOWN_MS);
                stats?.refreshResult(true);
                return true;
            } catch (e) {
                logger.warn('Failed to refresh playinfo', e, { videoKey });
                nextAllowedAt.set(videoKey, Date.now() + REFRESH_FAILURE_BACKOFF_MS);
                stats?.refreshResult(false);
                return false;
            } finally {
                inflight.delete(videoKey);
            }
        })();
        inflight.set(videoKey, task);
        return task;
    };

    // The page assigns `window.__playinfo__` in an inline script, before the player loads:
    // trap the assignment instead of polling for it
    try {
        Object.defineProperty(window, '__playinfo__', {
            configurable: true,
            enumerable: true,
            get() {
                return current;
            },
            set(value: unknown) {
                current = value;
                ingestEmbedded(value, 'window.__playinfo__ (setter)');
            }
        });
    } catch (e) {
        logger.warn('Failed to trap window.__playinfo__', e);
    }

    // In case the page (re)defines the property instead of assigning it
    onDOMContentLoaded(() => {
        ingestEmbedded(window.__playinfo__, 'window.__playinfo__ (DOMContentLoaded)');
    });

    onXhrResponse((_method, url, response) => {
        if (!isPlayurlApi(url)) {
            return response;
        }
        const source = url.toString();
        if (typeof response === 'string') {
            try {
                const json: unknown = JSON.parse(response);
                if (isObject(json)) {
                    ingest(json, 'playurl XHR API', source);
                }
            } catch (e) {
                logger.error('Failed to parse playinfo XHR API JSON', e, { response });
            }
        } else if (isObject(response)) {
            // responseType: 'json'
            ingest(response, 'playurl XHR API (json)', source);
        }
        return response;
    });

    onResponse((response, fetchArgs) => {
        const url = response.url || getUrlFromRequest(fetchArgs[0]);
        if (url && isPlayurlApi(url)) {
            const source = url.toString();
            response
                .clone()
                .json()
                .then((json: unknown) => {
                    if (isObject(json)) {
                        ingest(json, 'playurl fetch API', source);
                    }
                })
                .catch((e: unknown) => logger.error('Failed to parse playinfo fetch API JSON', e, { url }));
        }
        return response;
    });
}
