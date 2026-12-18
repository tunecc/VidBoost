import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createThreadRipper } from '../engine';
import { logger } from '../logger';
import { CandidateTier } from '../player/candidates';
import type { MediaCandidate } from '../player/candidates';
import { initPlayerInterceptor, player } from '../player/interceptorIndex';
import { findFile, ingestPlayinfo, playinfoSourceOf, toMediaAddress } from '../player/registry';
import type { MediaAddress, MediaFile } from '../player/registry';
import { MediaOutcome } from '../player/hostModel';
import { RANGE_CACHE_BYTES, RANGE_CACHE_MAX_ENTRY, RangeCache } from '../player/rangeCache';
import { createStats } from '../stats';
import type { Stats } from '../stats';
import type {
    FetchArgs,
    FetchResponder,
    FetchResponseSink,
    MakeBilibiliGreatThanEverBeforeHook,
    OnBeforeFetchHook,
    OnXhrResponseHook,
    XhrResponder,
    XhrSendContext
} from '../types';

const KiB = 1024;

type ResponseHook = (response: Response, fetchArgs: FetchArgs, $fetch: typeof fetch) => Promise<Response> | Response;

let beforeFetchHooks: OnBeforeFetchHook[] = [];
let xhrResponseHooks: OnXhrResponseHook[] = [];
let responseHooks: ResponseHook[] = [];
let nativeFetchImpl: typeof fetch;

const hook: MakeBilibiliGreatThanEverBeforeHook = {
    addStyle() { /* no-op */ },
    onBeforeFetch(cb) { beforeFetchHooks.push(cb); },
    onResponse(cb) { responseHooks.push(cb); },
    onXhrOpen() { /* no-op */ },
    onXhrResponse(cb) { xhrResponseHooks.push(cb); },
    onXhrSend() { /* no-op */ },
    onlyCallOnce() { /* no-op */ },
    nativeFetch: ((...args: Parameters<typeof fetch>) => nativeFetchImpl(...args)) as typeof fetch,
    player
};

beforeAll(() => {
    (globalThis as any).window = globalThis;
    (globalThis as any).document = { readyState: 'complete' };
    (globalThis as any).location = { href: 'https://www.bilibili.com/' };
    vi.spyOn(logger, 'info').mockImplementation(() => { /* silence */ });
    vi.spyOn(logger, 'debug').mockImplementation(() => { /* silence */ });
    vi.spyOn(logger, 'warn').mockImplementation(() => { /* silence */ });
    vi.spyOn(logger, 'error').mockImplementation(() => { /* silence */ });
    initPlayerInterceptor(hook);
});

afterAll(() => {
    vi.restoreAllMocks();
});

beforeEach(() => {
    nativeFetchImpl = (() => Promise.reject(new Error('nativeFetch not stubbed'))) as typeof fetch;
});

function pattern(start: number, length: number): Uint8Array {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) out[i] = (start + i) & 0xff;
    return out;
}

function parseRangeHeaderValue(init: RequestInit | undefined): { start: number, end: number } {
    const raw = String((init?.headers as Record<string, string> | undefined)?.Range ?? '');
    const match = /^bytes=(\d+)-(\d+)$/.exec(raw);
    if (!match) throw new Error(`unexpected Range header: ${raw}`);
    return { start: Number(match[1]), end: Number(match[2]) };
}

function responseWithBytes(start: number, end: number, total: number, bytes?: Uint8Array): Response {
    const body = bytes ?? pattern(start, end - start + 1);
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(body);
            controller.close();
        }
    });
    return new Response(stream, {
        status: 206,
        headers: {
            'content-type': 'video/mp4',
            'content-range': `bytes ${start}-${end}/${total}`
        }
    });
}

function candidateOf(hostname: string, path: string, sig = 's1'): MediaCandidate {
    const key = `${path}?deadline=2000000000&upsig=${sig}`;
    return {
        href: `https://${hostname}${key}`,
        hostname,
        pathname: path,
        key,
        class: 'mirror',
        deadline: 2000000000,
        tier: CandidateTier.ListedMirror,
        p2p: false
    };
}

let fileSeq = 0;
function fileOf(overrides: Partial<MediaFile> = {}): MediaFile {
    const n = ++fileSeq;
    return {
        key: `p1-file-${n}`,
        videoKey: `p1-video-${n}`,
        kind: 'video',
        codecs: 'avc1.640032',
        bandwidth: 2000000,
        segmentBase: null,
        addresses: [],
        ...overrides
    };
}

function makePlayer(opts: { rate?: number, ttfb?: number, refreshPlayinfo?: (videoKey: string) => Promise<boolean>, stats?: Stats } = {}) {
    const rate = opts.rate ?? 1000;
    const ttfb = opts.ttfb ?? 100;
    const stats = opts.stats ?? createStats();
    const refreshPlayinfo = vi.fn(opts.refreshPlayinfo ?? (() => Promise.resolve(false)));
    const playerMock = {
        hosts: {
            typicalSpeed: () => ({ ttfb, rate }),
            estimate: (_hostname: string, _file: MediaFile, bytes: number) => ({
                ttfb,
                rate,
                eta: ttfb + bytes / rate,
                measured: true,
                gap: null
            }),
            lastProbedAt: () => -Infinity,
            noteProbe: () => { /* no-op */ },
            noteBytes: () => { /* no-op */ },
            recordOutcome: () => { /* no-op */ },
            recordSpeed: () => { /* no-op */ },
            isCoolingDown: () => false
        },
        candidates: () => [],
        isCandidateUsable: () => true,
        filesOf: () => [],
        refreshPlayinfo,
        stats
    };
    return { player: playerMock, stats, refreshPlayinfo };
}

function fakeXhrSink() {
    const controller = new AbortController();
    const events = {
        headers: null as null | { status: number, headers: Array<[string, string]>, statusText: string },
        done: null as Uint8Array | null,
        error: 0,
        progress: [] as Array<[number, number]>
    };
    const sink = {
        inFlight: true,
        ended: false,
        signal: controller.signal,
        controller,
        events,
        headersReceived(status: number, headers: Array<[string, string]>, statusText = '') {
            events.headers = { status, headers, statusText };
        },
        progress(loaded: number, total: number) {
            events.progress.push([loaded, total]);
        },
        done(body: ArrayBuffer) {
            events.done = new Uint8Array(body);
            sink.inFlight = false;
            sink.ended = true;
        },
        error() {
            events.error++;
            sink.inFlight = false;
            sink.ended = true;
        }
    };
    return sink;
}

function fakeFetchSink() {
    const controller = new AbortController();
    const events = {
        headers: null as null | { status: number, headers: Array<[string, string]>, statusText: string },
        chunks: [] as Uint8Array[],
        done: 0,
        error: 0
    };
    const sink: FetchResponseSink & { events: typeof events, controller: AbortController, ended: boolean } = {
        signal: controller.signal,
        controller,
        ended: false,
        events,
        headersReceived(status, headers, statusText = '') {
            events.headers = { status, headers: headers.map(([name, value]) => [name, value] as [string, string]), statusText };
        },
        chunk(bytes: Uint8Array) {
            events.chunks.push(new Uint8Array(bytes));
        },
        done() {
            events.done++;
            sink.ended = true;
        },
        error() {
            events.error++;
            sink.ended = true;
        }
    };
    return sink;
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

function serveXhr(phase: ReturnType<typeof createThreadRipper>, file: MediaFile, candidates: MediaCandidate[], range: { start: number, end: number }) {
    const requested = candidates[0];
    const responder = phase.serve({
        ctx: { url: requested.href } as XhrSendContext,
        range,
        file,
        candidates,
        requested
    });
    expect(responder).not.toBeNull();
    const sink = fakeXhrSink();
    responder!(sink as any);
    return sink;
}

function serveFetch(phase: ReturnType<typeof createThreadRipper>, file: MediaFile, candidates: MediaCandidate[], range: { start: number, end: number }) {
    const requested = candidates[0];
    const responder = (phase.serveFetch as ((request: any) => FetchResponder | null))({
        url: requested.href,
        range,
        file,
        candidates,
        requested,
        headers: [['range', `bytes=${range.start}-${range.end}`]],
        signal: undefined
    });
    expect(responder).not.toBeNull();
    const sink = fakeFetchSink();
    responder!(sink);
    return sink;
}

async function runBeforeFetch(args: FetchArgs): Promise<FetchArgs | Response | null> {
    let current: FetchArgs = args;
    for (const onBeforeFetch of beforeFetchHooks) {
        // eslint-disable-next-line no-await-in-loop -- same order as the page's fetch wrapper
        const result = await onBeforeFetch(current);
        if (result === null) return null;
        if ('body' in result) return result as Response;
        current = result;
    }
    return current;
}

let playinfoSeq = 0;
function mediaPath(seq: number): string {
    return `/upgcxcode/77/01/${1000000 + seq}/V/V-${seq}.m4s`;
}

function playinfoJson(baseUrl: string) {
    return {
        code: 0,
        data: {
            dash: {
                video: [{
                    id: 80,
                    baseUrl,
                    bandwidth: 2000000,
                    mimeType: 'video/mp4',
                    codecs: 'avc1.640032'
                }],
                audio: []
            }
        }
    };
}

function playurlSource(seq: number): string {
    return `https://api.bilibili.com/x/player/playurl?bvid=BV1p1test${seq}&cid=${seq}&fnval=4048`;
}

function emitPlayurlXhr(url: string, json: unknown): void {
    for (const cb of xhrResponseHooks) {
        cb('GET', url, JSON.stringify(json), null as unknown as XMLHttpRequest);
    }
}

function ingestWithSource(seq: number, deadline: number, upsig: string): { file: MediaFile, oldUrl: string, source: string } {
    const path = mediaPath(seq);
    const oldUrl = `https://upos-sz-mirrorali.bilivideo.com${path}?deadline=${deadline}&upsig=${upsig}`;
    const source = playurlSource(seq);
    emitPlayurlXhr(source, playinfoJson(oldUrl));
    const file = findFile(toMediaAddress(new URL(oldUrl)));
    expect(file).not.toBeNull();
    return { file: file!, oldUrl, source };
}

describe('P1 fetch media interception', () => {
    it('returns a synthetic 206 Response streaming ordered chunks for a qualifying media fetch', async () => {
        const seq = ++playinfoSeq;
        const path = mediaPath(seq);
        const url = `https://upos-sz-mirrorali.bilivideo.com${path}?deadline=2000000000&upsig=fetchp1`;
        ingestPlayinfo(playinfoJson(url), 'p1 fetch test');

        let captured: any = null;
        player.registerPhase({
            type: 'serve',
            name: 'p1-fetch-mock',
            serve: () => null,
            serveFetch(request) {
                captured = request;
                return (sink) => {
                    sink.headersReceived(206, [
                        ['content-type', 'video/mp4'],
                        ['content-length', '3'],
                        ['content-range', 'bytes 0-2/100']
                    ], 'Partial Content');
                    sink.chunk(new Uint8Array([1, 2]));
                    sink.chunk(new Uint8Array([3]));
                    sink.done();
                };
            }
        });

        const result = await runBeforeFetch([url, { method: 'GET', headers: { Range: 'bytes=0-2' } }]);
        expect(result).toBeInstanceOf(Response);
        const response = result as Response;
        expect(response.status).toBe(206);
        expect(response.headers.get('content-range')).toBe('bytes 0-2/100');
        expect(response.headers.get('content-length')).toBe('3');
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));

        expect(captured).not.toBeNull();
        expect(captured.url).toBe(url);
        expect(captured.range).toEqual({ start: 0, end: 2 });
        expect(captured.file).not.toBeNull();
        expect(captured.candidates.length).toBeGreaterThan(0);
        expect(captured.requested).not.toBeNull();
        expect(captured.headers).toContainEqual(['range', 'bytes=0-2']);
    });

    it('leaves non-qualifying fetches and serveFetch null/errors to the browser', async () => {
        const seq = ++playinfoSeq;
        const path = mediaPath(seq);
        const url = `https://upos-sz-mirrorali.bilivideo.com${path}?deadline=2000000000&upsig=passp1`;
        ingestPlayinfo(playinfoJson(url), 'p1 fetch passthrough');

        const serveFetch = vi.fn(() => null);
        player.registerPhase({ type: 'serve', name: 'p1-fetch-null', serve: () => null, serveFetch });

        const baseArgs: FetchArgs = [url, { method: 'GET', headers: { Range: 'bytes=0-9' } }];
        const cases: FetchArgs[] = [
            [url, { method: 'POST', headers: { Range: 'bytes=0-9' } }],
            [url, { method: 'GET', headers: { Range: 'bytes=0-9' }, body: 'x' }],
            [url, { method: 'GET', headers: { Range: 'bytes=0-9' }, credentials: 'include' }],
            [url, { method: 'GET', headers: { Range: 'bytes=0-9', 'X-Other': '1' } }],
            [url, { method: 'GET', headers: { Range: 'bytes=0-9, bytes=0-4' } }],
            [url, { method: 'GET' }],
            ['https://api.bilibili.com/x/player/playurl?bvid=BV1', { method: 'GET', headers: { Range: 'bytes=0-9' } }]
        ];
        for (const args of cases) {
            // eslint-disable-next-line no-await-in-loop -- table-driven assertions
            const result = await runBeforeFetch(args);
            expect(result).toBe(args);
        }
        expect(serveFetch).not.toHaveBeenCalled();

        const passthrough = await runBeforeFetch(baseArgs);
        expect(passthrough).toBe(baseArgs);
        expect(serveFetch).toHaveBeenCalledTimes(1);

        player.registerPhase({
            type: 'serve',
            name: 'p1-fetch-throws',
            serve: () => null,
            serveFetch() {
                throw new Error('serve failed');
            }
        });
        expect(await runBeforeFetch(baseArgs)).toBe(baseArgs);
    });

    it('aborts the responder and errors the stream when the request signal aborts', async () => {
        const seq = ++playinfoSeq;
        const path = mediaPath(seq);
        const url = `https://upos-sz-mirrorali.bilivideo.com${path}?deadline=2000000000&upsig=abortp1`;
        ingestPlayinfo(playinfoJson(url), 'p1 fetch abort');

        let responderSignal: AbortSignal | undefined;
        player.registerPhase({
            type: 'serve',
            name: 'p1-fetch-abort',
            serve: () => null,
            serveFetch() {
                return (sink) => {
                    responderSignal = sink.signal;
                    sink.headersReceived(206, [['content-type', 'video/mp4'], ['content-range', 'bytes 0-9/100']]);
                    sink.signal?.addEventListener('abort', () => sink.error(), { once: true });
                };
            }
        });

        const controller = new AbortController();
        const result = await runBeforeFetch([url, { method: 'GET', headers: { Range: 'bytes=0-9' }, signal: controller.signal }]);
        expect(result).toBeInstanceOf(Response);
        expect(responderSignal?.aborted).toBe(false);
        controller.abort();
        expect(responderSignal?.aborted).toBe(true);
        await expect((result as Response).arrayBuffer()).rejects.toThrow();
    });
    it('strips signed query strings from fetch responder failure logs', async () => {
        const seq = ++playinfoSeq;
        const path = mediaPath(seq);
        const url = `https://upos-sz-mirrorali.bilivideo.com${path}?deadline=2000000000&upsig=logsecret`;
        ingestPlayinfo(playinfoJson(url), 'p1 fetch log');
        const errorSpy = logger.error as unknown as { mockClear: () => void, mock: { calls: unknown[][] } };
        errorSpy.mockClear();
        player.registerPhase({
            type: 'serve',
            name: 'p1-fetch-log-throws',
            serve: () => null,
            serveFetch() {
                return () => {
                    throw new Error('responder failed');
                };
            }
        });
        await expect(runBeforeFetch([url, { method: 'GET', headers: { Range: 'bytes=0-9' } }])).rejects.toThrow();
        const serialized = JSON.stringify(errorSpy.mock.calls);
        expect(serialized).toContain('fetch responder failed');
        expect(serialized).not.toContain('logsecret');
        expect(serialized).not.toContain('upsig');
    });
});

describe('P1 playinfo refresh', () => {
    it('records the playurl source and refreshes signed addresses with single-flight and cooldown', async () => {
        const seq = ++playinfoSeq;
        const { file, oldUrl, source } = ingestWithSource(seq, 2000000000, 'old');
        expect(playinfoSourceOf(file.videoKey)).toBe(source);

        const path = mediaPath(seq);
        const freshUrl = `https://upos-sz-mirrorali.bilivideo.com${path}?deadline=2000000100&upsig=fresh`;
        let resolveRefresh: ((response: Response) => void) | null = null;
        nativeFetchImpl = vi.fn(() => new Promise<Response>(resolve => {
            resolveRefresh = resolve;
        })) as unknown as typeof fetch;
        const before = player.getStats().refreshes;

        const first = player.refreshPlayinfo(file.videoKey);
        const second = player.refreshPlayinfo(file.videoKey);
        expect(second).toBe(first);
        expect(nativeFetchImpl).toHaveBeenCalledTimes(1);
        const [calledUrl, calledInit] = (nativeFetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
        expect(calledUrl).toBe(source);
        expect(calledInit?.credentials).toBe('include');
        expect(calledInit?.cache).toBe('no-store');

        resolveRefresh!(new Response(JSON.stringify(playinfoJson(freshUrl)), { status: 200, headers: { 'content-type': 'application/json' } }));
        await expect(first).resolves.toBe(true);
        await expect(second).resolves.toBe(true);

        const fresh = findFile(toMediaAddress(new URL(freshUrl)));
        expect(fresh).not.toBeNull();
        expect(fresh!.key).toBe(file.key);
        expect(fresh!.videoKey).toBe(file.videoKey);
        expect(fresh!.addresses[0].deadline).toBe(2000000100);
        expect(fresh!.addresses[0].key).not.toBe(toMediaAddress(new URL(oldUrl)).key);

        const after = player.getStats().refreshes;
        expect(after.attempts).toBe(before.attempts + 1);
        expect(after.successes).toBe(before.successes + 1);

        // 60s success cooldown: no new request
        await expect(player.refreshPlayinfo(file.videoKey)).resolves.toBe(false);
        expect(nativeFetchImpl).toHaveBeenCalledTimes(1);
    });

    it('backs off after a failed refresh and does not request when no source URL is known', async () => {
        const seq = ++playinfoSeq;
        const { file } = ingestWithSource(seq, 2000000000, 'failold');
        nativeFetchImpl = vi.fn(async () => new Response('error', { status: 500 })) as unknown as typeof fetch;
        const before = player.getStats().refreshes;
        await expect(player.refreshPlayinfo(file.videoKey)).resolves.toBe(false);
        await expect(player.refreshPlayinfo(file.videoKey)).resolves.toBe(false);
        expect(nativeFetchImpl).toHaveBeenCalledTimes(1);
        const after = player.getStats().refreshes;
        expect(after.attempts).toBe(before.attempts + 1);
        expect(after.failures).toBe(before.failures + 1);

        const embeddedSeq = ++playinfoSeq;
        const path = mediaPath(embeddedSeq);
        const embeddedUrl = `https://upos-sz-mirrorali.bilivideo.com${path}?deadline=2000000000&upsig=embed`;
        ingestPlayinfo(playinfoJson(embeddedUrl), 'embedded playinfo without source');
        const embedded = findFile(toMediaAddress(new URL(embeddedUrl)))!;
        expect(playinfoSourceOf(embedded.videoKey)).toBeNull();
        const calls = (nativeFetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
        await expect(player.refreshPlayinfo(embedded.videoKey)).resolves.toBe(false);
        expect((nativeFetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls);
    });

    it('engine triggers refresh once near expiry, tolerates failure, and skips far deadlines', async () => {
        const nowSec = Math.floor(Date.now() / 1000);
        const path = mediaPath(++playinfoSeq);
        const candidate = candidateOf('upos-sz-mirrorali.bilivideo.com', path, 'engrefresh');
        const nearFile = fileOf({
            addresses: [{ ...candidate, deadline: nowSec + 60 } as unknown as MediaAddress]
        });
        const farFile = fileOf({
            addresses: [{ ...candidate, deadline: nowSec + 3600 } as unknown as MediaAddress]
        });

        let resolveRefresh: ((value: boolean) => void) | null = null;
        const refresh = vi.fn(() => new Promise<boolean>(resolve => { resolveRefresh = resolve; }));
        const { player: playerMock, stats } = makePlayer({ refreshPlayinfo: refresh });
        const nativeFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        })) as unknown as typeof fetch;
        const phase = createThreadRipper(playerMock as any, nativeFetch, { stats, playback: null, now: () => 0 });

        const sink = serveXhr(phase, nearFile, [candidate], { start: 0, end: 1023 });
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(refresh).toHaveBeenCalledWith(nearFile.videoKey);
        await new Promise(resolve => setTimeout(resolve, 120));
        expect(refresh).toHaveBeenCalledTimes(1);
        resolveRefresh!(false);
        await new Promise(resolve => setTimeout(resolve, 120));
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(stats.diagnostics().events.some(event => event.type === 'refresh-end' && event.outcome === 'failed')).toBe(true);
        sink.controller.abort();
        await new Promise(resolve => setTimeout(resolve, 80));

        const farRefresh = vi.fn(() => Promise.resolve(true));
        const farPlayer = makePlayer({ refreshPlayinfo: farRefresh });
        const immediateFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
            const range = parseRangeHeaderValue(init);
            return Promise.resolve(responseWithBytes(range.start, range.end, 2048));
        }) as unknown as typeof fetch;
        const farPhase = createThreadRipper(farPlayer.player as any, immediateFetch, { stats: farPlayer.stats, playback: null, now: () => 0 });
        const farSink = serveXhr(farPhase, farFile, [candidate], { start: 0, end: 1023 });
        await waitFor(() => farSink.ended);
        expect(farRefresh).not.toHaveBeenCalled();
        expect(farSink.events.done).toEqual(pattern(0, 1024));
    });
    it('does not re-trigger refresh after success when the newest playinfo has a later deadline', async () => {
        const nowSec = Math.floor(Date.now() / 1000);
        const path = mediaPath(++playinfoSeq);
        const candidate = candidateOf('upos-sz-mirrorali.bilivideo.com', path, 'engrefreshsuccess');
        const nearFile = fileOf({
            addresses: [{ ...candidate, deadline: nowSec + 60 } as unknown as MediaAddress]
        });
        const farFile: MediaFile = {
            ...nearFile,
            addresses: [{ ...candidate, deadline: nowSec + 3600 } as unknown as MediaAddress]
        };
        let latestFiles: MediaFile[] = [nearFile];
        let refreshCalls = 0;
        const { player: playerMock, stats } = makePlayer({
            refreshPlayinfo: async () => {
                refreshCalls++;
                latestFiles = [farFile];
                return true;
            }
        });
        (playerMock as any).filesOf = () => latestFiles;
        let now = 0;
        const nativeFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        })) as unknown as typeof fetch;
        const phase = createThreadRipper(playerMock as any, nativeFetch, { stats, playback: null, now: () => now });

        const sink = serveXhr(phase, nearFile, [candidate], { start: 0, end: 1023 });
        expect(refreshCalls).toBe(1);
        await new Promise(resolve => setTimeout(resolve, 10));
        now = 61_000;
        await new Promise(resolve => setTimeout(resolve, 120));
        expect(refreshCalls).toBe(1);
        sink.controller.abort();
        await new Promise(resolve => setTimeout(resolve, 80));
    });
});

describe('P1 in-memory range cache', () => {
    it('stores, combines contiguous entries for subranges, and evicts LRU entries by byte budget', () => {
        const cache = new RangeCache({ maxBytes: 8, maxEntryBytes: 4 });
        expect(cache.put('f1', { start: 0, end: 3 }, pattern(0, 4), 100, 'video/mp4')).toBe(true);
        expect(cache.put('f1', { start: 4, end: 7 }, pattern(4, 4), 100, 'video/mp4')).toBe(true);
        const combined = cache.get('f1', { start: 2, end: 5 });
        expect(combined?.bytes).toEqual(pattern(2, 4));
        expect(combined?.total).toBe(100);
        expect(combined?.contentType).toBe('video/mp4');

        // Budget 8 is full: a new entry evicts the least recently used (f1's 0-3, touched earlier)
        expect(cache.put('f2', { start: 0, end: 3 }, pattern(9, 4), 200, 'audio/mp4')).toBe(true);
        expect(cache.get('f1', { start: 0, end: 3 })).toBeNull();
        expect(cache.get('f1', { start: 4, end: 7 })?.bytes).toEqual(pattern(4, 4));
        expect(cache.get('f2', { start: 0, end: 3 })?.bytes).toEqual(pattern(9, 4));

        // Rejections: wrong length, too large for one entry, cross-file keys
        expect(cache.put('f3', { start: 0, end: 3 }, pattern(0, 3), 100, 'video/mp4')).toBe(false);
        expect(cache.put('f3', { start: 0, end: 4 }, pattern(0, 5), 100, 'video/mp4')).toBe(false);
        expect(cache.get('other', { start: 4, end: 7 })).toBeNull();

        const stats = cache.stats();
        expect(stats.entries).toBe(2);
        expect(stats.bytes).toBe(8);
        expect(stats.hits).toBe(3);
        expect(stats.misses).toBe(2);
        expect(RANGE_CACHE_BYTES).toBe(32 * 1024 * 1024);
        expect(RANGE_CACHE_MAX_ENTRY).toBe(16 * 1024 * 1024);
    });

    it('serves XHR and fetch requests from cache without network and does not cache failed jobs', async () => {
        const { player: playerMock, stats } = makePlayer();
        const file = fileOf();
        const candidate = candidateOf('upos-sz-mirrorali.bilivideo.com', '/upgcxcode/cache.m4s', 'cache');
        let calls = 0;
        const nativeFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
            calls++;
            const range = parseRangeHeaderValue(init);
            return Promise.resolve(responseWithBytes(range.start, range.end, 2048));
        }) as unknown as typeof fetch;
        const cache = new RangeCache();
        const phase = createThreadRipper(playerMock as any, nativeFetch, { stats, rangeCache: cache, playback: null, now: () => 0 });

        const first = serveXhr(phase, file, [candidate], { start: 0, end: 1023 });
        await waitFor(() => first.ended);
        expect(calls).toBe(1);
        expect(first.events.done).toEqual(pattern(0, 1024));

        const second = serveXhr(phase, file, [candidate], { start: 0, end: 1023 });
        expect(second.ended).toBe(true);
        expect(calls).toBe(1);
        expect(second.events.headers?.status).toBe(206);
        expect(second.events.headers?.headers).toContainEqual(['content-range', 'bytes 0-1023/2048']);
        expect(second.events.headers?.headers).toContainEqual(['content-length', '1024']);
        expect(second.events.headers?.headers).toContainEqual(['content-type', 'video/mp4']);
        expect(second.events.done).toEqual(pattern(0, 1024));

        const subrange = serveFetch(phase, file, [candidate], { start: 100, end: 199 });
        expect(subrange.ended).toBe(true);
        expect(calls).toBe(1);
        expect(subrange.events.headers?.status).toBe(206);
        expect(subrange.events.chunks).toEqual([pattern(100, 100)]);
        expect(subrange.events.done).toBe(1);

        const otherFile = fileOf();
        const other = serveXhr(phase, otherFile, [candidate], { start: 0, end: 1023 });
        await waitFor(() => other.ended);
        expect(calls).toBe(2);
        expect(other.events.done).toEqual(pattern(0, 1024));

        const snapshot = stats.snapshot();
        expect(snapshot.cacheHits).toBe(2);
        expect(snapshot.cacheMisses).toBe(2);

        // A failed job is never cached
        const failingFile = fileOf();
        let failCalls = 0;
        const failingFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            failCalls++;
            if (failCalls === 1) {
                return Promise.resolve(new Response(null, { status: 416 }));
            }
            const range = parseRangeHeaderValue(init);
            return Promise.resolve(responseWithBytes(range.start, range.end, 2048));
        }) as unknown as typeof fetch;
        const failCache = new RangeCache();
        const failStats = createStats();
        const failPhase = createThreadRipper(playerMock as any, failingFetch, { stats: failStats, rangeCache: failCache, playback: null, now: () => 0 });
        const failed = serveXhr(failPhase, failingFile, [candidate], { start: 0, end: 1023 });
        await waitFor(() => failed.ended);
        expect(failed.events.error).toBe(1);
        expect(failCache.stats().entries).toBe(0);
        const retry = serveXhr(failPhase, failingFile, [candidate], { start: 0, end: 511 });
        await waitFor(() => retry.ended);
        expect(retry.events.done).toEqual(pattern(0, 512));
        expect(failCalls).toBe(2);
    });
});

describe('P1 stats and diagnostics', () => {
    it('tracks counters, sanitizes events, bounds the ring, and returns copies', () => {
        const stats = createStats(3);
        stats.jobStarted();
        stats.jobCompleted(100);
        stats.jobFailed('boom');
        stats.attemptStarted('h1.example');
        stats.attemptEnded('h1.example', MediaOutcome.Ok, 100);
        stats.attemptEnded('h1.example', MediaOutcome.Missing, 0);
        stats.cacheHit();
        stats.cacheMiss();
        stats.refreshAttempt();
        stats.refreshResult(true);
        stats.refreshResult(false);
        stats.startupProbe();
        stats.deadlineHedge();
        stats.event({ type: 'custom-1' });
        stats.event({ type: 'custom-2' });
        stats.event({ type: 'custom-3' });
        stats.event({ type: 'custom-4', reason: 'GET https://example.com/a.m3u8?deadline=1&upsig=secret failed' });

        const snapshot = stats.snapshot();
        expect(snapshot).toMatchObject({
            jobsStarted: 1,
            jobsCompleted: 1,
            jobsFailed: 1,
            bytesDelivered: 100,
            cacheHits: 1,
            cacheMisses: 1,
            attemptsStarted: 1,
            attemptsEnded: 2,
            outcomes: { ok: 1, missing: 1 },
            hosts: { 'h1.example': { attempts: 1, bytes: 100, failures: 1 } },
            refreshes: { attempts: 1, successes: 1, failures: 1 },
            startupProbes: 1,
            deadlineHedges: 1
        });

        const diagnostics = stats.diagnostics();
        expect(diagnostics.events.length).toBe(3);
        expect(diagnostics.events.map(event => event.type)).toEqual(['custom-2', 'custom-3', 'custom-4']);
        const reason = diagnostics.events[2].reason ?? '';
        expect(reason).toContain('https://example.com/a.m3u8');
        expect(reason).not.toContain('upsig');
        expect(reason).not.toContain('deadline=1');

        snapshot.outcomes.ok = 99;
        snapshot.hosts['h1.example'].attempts = 99;
        diagnostics.events[0].type = 'mutated';
        expect(stats.snapshot().outcomes.ok).toBe(1);
        expect(stats.snapshot().hosts['h1.example'].attempts).toBe(1);
        expect(stats.diagnostics().events[0].type).toBe('custom-2');

        stats.reset();
        expect(stats.snapshot().jobsStarted).toBe(0);
        expect(stats.diagnostics().events).toEqual([]);
    });

    it('exposes real engine stats and sanitized diagnostics through the interceptor player', async () => {
        const seq = ++playinfoSeq;
        const path = mediaPath(seq);
        const url = `https://upos-sz-mirrorali.bilivideo.com${path}?deadline=2000000000&upsig=statsecret`;
        ingestPlayinfo(playinfoJson(url), 'p1 engine stats');

        let fetchCalls = 0;
        const engineFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
            fetchCalls++;
            const range = parseRangeHeaderValue(init);
            return Promise.resolve(responseWithBytes(range.start, range.end, 2048));
        }) as unknown as typeof fetch;
        const engine = createThreadRipper(player, engineFetch, { playback: null });
        player.registerPhase({
            type: 'serve',
            name: 'p1-engine',
            serve: request => engine.serve(request),
            serveFetch: request => engine.serveFetch?.(request) ?? null
        });

        const before = player.getStats();
        const result = await runBeforeFetch([url, { method: 'GET', headers: { Range: 'bytes=0-1023' } }]);
        expect(result).toBeInstanceOf(Response);
        const response = result as Response;
        expect(response.status).toBe(206);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(pattern(0, 1024));

        const after = player.getStats();
        expect(after.jobsCompleted).toBe(before.jobsCompleted + 1);
        expect(after.bytesDelivered).toBe(before.bytesDelivered + 1024);
        expect(after.attemptsStarted).toBeGreaterThan(before.attemptsStarted);
        expect(after.attemptsEnded).toBeGreaterThan(before.attemptsEnded);
        expect((after.outcomes.ok ?? 0)).toBeGreaterThan((before.outcomes.ok ?? 0));
        expect(Object.values(after.hosts).some(host => host.bytes >= 1024)).toBe(true);

        const diagnostics = player.getDiagnostics();
        expect(diagnostics.stats).toEqual(after);
        expect(diagnostics.events.some(event => event.type === 'job-complete')).toBe(true);
        expect(JSON.stringify(diagnostics)).not.toContain('statsecret');
        expect(JSON.stringify(diagnostics)).not.toContain('upsig');

        // Second request hits the in-memory range cache: no new upstream fetch
        const callsBeforeHit = fetchCalls;
        const hit = await runBeforeFetch([url, { method: 'GET', headers: { Range: 'bytes=0-1023' } }]);
        expect(hit).toBeInstanceOf(Response);
        expect(new Uint8Array(await (hit as Response).arrayBuffer())).toEqual(pattern(0, 1024));
        expect(fetchCalls).toBe(callsBeforeHit);
        expect(player.getStats().cacheHits).toBe(after.cacheHits + 1);
    });
});
