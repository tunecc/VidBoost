import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../logger';
import { createThreadRipper } from '../engine';
import { CandidateTier } from '../player/candidates';
import type { MediaCandidate } from '../player/candidates';
import { initPlayerInterceptor, player } from '../player/interceptorIndex';
import type { MediaServePhase } from '../player/interceptorIndex';
import { findFile, ingestPlayinfo, toMediaAddress } from '../player/registry';
import type { MediaFile } from '../player/registry';
import type { FetchArgs, MakeBilibiliGreatThanEverBeforeHook, OnXhrSendHook, XhrResponder, XhrSendContext } from '../types';

const BASE_PATH = '/upgcxcode/81/05/368854081/Ed1/Ed1-1-30080.m4s';

type ResponseHook = (response: Response, fetchArgs: FetchArgs, $fetch: typeof fetch) => Promise<Response> | Response;

let storedXhrSend: OnXhrSendHook | null = null;
let storedResponses: ResponseHook[] = [];
let storedXhrOpen: unknown[] = [];
let storedBeforeFetch: unknown[] = [];
let nativeFetchImpl: typeof fetch;

const hook: MakeBilibiliGreatThanEverBeforeHook = {
    addStyle() { /* no-op */ },
    onBeforeFetch(cb) { storedBeforeFetch.push(cb); },
    onResponse(cb) { storedResponses.push(cb); },
    onXhrOpen(cb) { storedXhrOpen.push(cb); },
    onXhrResponse() { /* playinfo capture */ },
    onXhrSend(cb) { storedXhrSend = cb; },
    onlyCallOnce() { /* no-op */ },
    nativeFetch: ((...args: Parameters<typeof fetch>) => nativeFetchImpl(...args)) as typeof fetch,
    player
};

function playinfoOf(baseUrl: string) {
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

let fileSeq = 0;
function ingest(baseUrl: string): MediaFile {
    ingestPlayinfo(playinfoOf(baseUrl), `redirect test ${++fileSeq}`);
    const address = toMediaAddress(new URL(baseUrl));
    const file = findFile(address);
    expect(file).not.toBeNull();
    return file!;
}

function fakeResponse(overrides: Partial<Pick<Response, 'type' | 'status' | 'statusText' | 'redirected' | 'url'>> & {
    headers?: Headers,
    body?: { cancel: () => Promise<void> } | { getReader: () => { read: () => Promise<{ done: boolean, value?: Uint8Array }>, releaseLock: () => void } } | null
}): Response {
    return {
        type: 'basic',
        status: 206,
        statusText: 'Partial Content',
        redirected: false,
        url: '',
        headers: new Headers({ 'content-type': 'video/mp4', 'content-length': '3' }),
        body: null,
        ...overrides
    } as unknown as Response;
}

function redirectResponse(url = 'https://29e749o.edge.mountaintoys.cn/v1/resource?x=1') {
    const cancel = vi.fn(() => Promise.resolve());
    return {
        response: fakeResponse({ type: 'opaqueredirect', status: 0, redirected: false, url, body: { cancel } }),
        cancel
    };
}

function successResponse(bytes: Uint8Array) {
    const headers = new Headers({ 'content-type': 'video/mp4', 'content-length': String(bytes.byteLength) });
    const body = {
        getReader() {
            let sent = false;
            return {
                async read() {
                    if (sent) return { done: true };
                    sent = true;
                    return { done: false, value: bytes };
                },
                releaseLock() { /* no-op */ }
            };
        }
    };
    return fakeResponse({ status: 206, headers, body });
}

function fakeSink() {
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

async function waitFor(condition: () => boolean, timeoutMs = 1500): Promise<void> {
    const start = Date.now();
    while (!condition()) {
        if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
        await new Promise(resolve => setTimeout(resolve, 5));
    }
}

beforeAll(async () => {
    (globalThis as any).window = globalThis;
    (globalThis as any).document = { readyState: 'complete' };
    (globalThis as any).location = { href: 'https://www.bilibili.com/' };
    class FakeProgressEvent extends Event {
        lengthComputable = false;
        loaded = 0;
        total = 0;
        constructor(type: string, init?: { lengthComputable?: boolean, loaded?: number, total?: number }) {
            super(type);
            Object.assign(this, init);
        }
    }
    (globalThis as any).ProgressEvent = FakeProgressEvent;
    class FakeHTMLMediaElement {
        src = '';
    }
    Object.defineProperty(FakeHTMLMediaElement.prototype, 'src', {
        configurable: true,
        enumerable: true,
        get(this: { _src?: string }) { return this._src ?? ''; },
        set(this: { _src?: string }, value: string) { this._src = value; }
    });
    (globalThis as any).HTMLMediaElement = FakeHTMLMediaElement;
    class FakeXMLHttpRequest extends EventTarget {
        timeout = 0;
    }
    (globalThis as any).XMLHttpRequest = FakeXMLHttpRequest;

    vi.spyOn(logger, 'info').mockImplementation(() => { /* silence */ });
    vi.spyOn(logger, 'debug').mockImplementation(() => { /* silence */ });
    vi.spyOn(logger, 'warn').mockImplementation(() => { /* silence */ });
    vi.spyOn(logger, 'error').mockImplementation(() => { /* silence */ });

    initPlayerInterceptor(hook);
    player.registerPhase({ type: 'policy', name: 'test-policy', filter: candidates => candidates });
});

afterAll(() => {
    vi.restoreAllMocks();
});

beforeEach(() => {
    nativeFetchImpl = (() => Promise.reject(new Error('nativeFetch not stubbed'))) as typeof fetch;
});

function redirectOnResponse(): ResponseHook {
    const callback = storedResponses[storedResponses.length - 1];
    expect(callback).toBeDefined();
    return callback;
}

function mediaXhrContext(url: string): XhrSendContext {
    return {
        method: 'GET',
        url,
        async: true,
        hasUrlCredentials: false,
        headers: [['range', 'bytes=0-2']],
        body: null,
        responseType: 'arraybuffer',
        withCredentials: false
    };
}

describe('thread-ripper serveDirect XHR redirect retry', () => {
    it('fetches a non-Akamai candidate with redirect: manual and retries on another host after a P2P redirect', async () => {
        const listed = `https://upos-sz-mirrorali.bilivideo.com${BASE_PATH}?deadline=2000000000&upsig=xhr1&os=aliob`;
        ingest(listed);

        const redirect = redirectResponse();
        const ok = successResponse(new Uint8Array([1, 2, 3]));
        const calls: Array<{ url: string, init: RequestInit | undefined }> = [];
        nativeFetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            calls.push({ url: String(input), init });
            return calls.length === 1 ? redirect.response : ok;
        }) as typeof fetch;

        const responder = storedXhrSend!(mediaXhrContext(listed));
        expect(responder).not.toBeNull();
        const sink = fakeSink();
        responder!(sink as any);
        await waitFor(() => sink.ended);

        expect(calls.length).toBe(2);
        expect(new URL(calls[0].url).hostname).toBe('upos-sz-mirrorali.bilivideo.com');
        expect(calls[0].init?.redirect).toBe('manual');
        expect(new URL(calls[1].url).hostname).not.toBe('upos-sz-mirrorali.bilivideo.com');
        expect(calls[1].init?.redirect).toBe('manual');
        expect(redirect.cancel).toHaveBeenCalledTimes(1);
        expect(sink.events.headers?.status).toBe(206);
        expect(sink.events.done).toEqual(new Uint8Array([1, 2, 3]));
        expect(sink.events.error).toBe(0);
    });

    it('uses redirect: follow for an Akamai candidate', async () => {
        const akamai = `https://upos-hz-mirrorakam.akamaized.net${BASE_PATH}?deadline=2000000000&hdnts=exp=2000000000~hmac=abc`;
        ingest(akamai);

        const calls: Array<RequestInit | undefined> = [];
        nativeFetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
            calls.push(init);
            return successResponse(new Uint8Array([9, 8]));
        }) as typeof fetch;

        const responder = storedXhrSend!(mediaXhrContext(akamai));
        expect(responder).not.toBeNull();
        const sink = fakeSink();
        responder!(sink as any);
        await waitFor(() => sink.ended);

        expect(calls.length).toBe(1);
        expect(calls[0]?.redirect).toBe('follow');
        expect(sink.events.done).toEqual(new Uint8Array([9, 8]));
    });

    it('fails the XHR after five P2P redirects in a row (initial attempt + 4 retries)', async () => {
        const listed = `https://upos-sz-mirrorali.bilivideo.com${BASE_PATH}?deadline=2000000000&upsig=xhr2&os=aliob`;
        ingest(listed);

        const calls: string[] = [];
        nativeFetchImpl = vi.fn(async (input: RequestInfo | URL) => {
            calls.push(String(input));
            return redirectResponse().response;
        }) as typeof fetch;

        const responder = storedXhrSend!(mediaXhrContext(listed));
        expect(responder).not.toBeNull();
        const sink = fakeSink();
        responder!(sink as any);
        await waitFor(() => sink.ended);

        expect(calls.length).toBe(5);
        expect(new Set(calls.map(url => new URL(url).hostname)).size).toBe(5);
        expect(sink.events.error).toBe(1);
        expect(sink.events.done).toBeNull();
    });
});

describe('thread-ripper onResponse fetch redirect retry', () => {
    it('retries a followed redirect that lands on a P2P domain on another candidate', async () => {
        const listed = `https://upos-sz-mirrorali.bilivideo.com${BASE_PATH}?deadline=2000000000&upsig=fetch1&os=aliob`;
        ingest(listed);

        const redirect = redirectResponse('https://29e749o.edge.mountaintoys.cn/v1/resource?x=1');
        redirect.response = { ...redirect.response, redirected: true } as Response;
        const ok = successResponse(new Uint8Array([4, 5]));
        const calls: string[] = [];
        const $fetch = vi.fn(async (input: RequestInfo | URL) => {
            calls.push(String(input));
            return ok;
        }) as unknown as typeof fetch;

        const result = await redirectOnResponse()(redirect.response, [listed, undefined], $fetch);

        expect(result).toBe(ok);
        expect(calls.length).toBe(1);
        expect(new URL(calls[0]).hostname).not.toBe('upos-sz-mirrorali.bilivideo.com');
        expect(redirect.cancel).toHaveBeenCalledTimes(1);
    });

    it('throws TypeError after four redirect retries that all land on P2P domains', async () => {
        const listed = `https://upos-sz-mirrorali.bilivideo.com${BASE_PATH}?deadline=2000000000&upsig=fetch2&os=aliob`;
        ingest(listed);

        const calls: string[] = [];
        const $fetch = vi.fn(async (input: RequestInfo | URL) => {
            calls.push(String(input));
            const redirect = redirectResponse();
            return { ...redirect.response, redirected: true } as Response;
        }) as unknown as typeof fetch;
        const initial = redirectResponse();
        initial.response = { ...initial.response, redirected: true } as Response;

        await expect(redirectOnResponse()(initial.response, [listed, undefined], $fetch)).rejects.toThrow(TypeError);
        expect(calls.length).toBe(4);
        expect(new Set(calls.map(url => new URL(url).hostname)).size).toBe(4);
        expect(initial.cancel).toHaveBeenCalledTimes(1);
    });

    it('returns a followed redirect landing on a non-P2P host untouched', async () => {
        const listed = `https://upos-sz-mirrorali.bilivideo.com${BASE_PATH}?deadline=2000000000&upsig=fetch3&os=aliob`;
        ingest(listed);

        const redirect = redirectResponse('https://upos-sz-mirrorali.bilivideo.com/upgcxcode/other.m4s?x=1');
        redirect.response = { ...redirect.response, redirected: true, type: 'cors', status: 200 } as Response;
        const $fetch = vi.fn() as unknown as typeof fetch;

        const result = await redirectOnResponse()(redirect.response, [listed, undefined], $fetch);

        expect(result).toBe(redirect.response);
        expect($fetch).not.toHaveBeenCalled();
        expect(redirect.cancel).not.toHaveBeenCalled();
    });

    it('leaves non-media and non-redirected responses alone', async () => {
        const $fetch = vi.fn() as unknown as typeof fetch;
        const plain = successResponse(new Uint8Array([1]));
        expect(await redirectOnResponse()(plain, ['https://upos-sz-mirrorali.bilivideo.com/upgcxcode/a.m4s?x=1', undefined], $fetch)).toBe(plain);

        const redirect = redirectResponse();
        redirect.response = { ...redirect.response, redirected: true } as Response;
        expect(await redirectOnResponse()(redirect.response, ['https://api.bilibili.com/x/player/playurl', undefined], $fetch)).toBe(redirect.response);
        expect($fetch).not.toHaveBeenCalled();
    });
});

describe('thread-ripper engine fetch redirect mode', () => {
    const candidateOf = (hostname: string): MediaCandidate => {
        const href = `https://${hostname}/upgcxcode/81/05/368854081/Ed1/Ed1-1-30080.m4s?deadline=2000000000&upsig=e1`;
        return {
            href,
            hostname,
            pathname: '/upgcxcode/81/05/368854081/Ed1/Ed1-1-30080.m4s',
            key: '/upgcxcode/81/05/368854081/Ed1/Ed1-1-30080.m4s?deadline=2000000000&upsig=e1',
            class: 'mirror',
            deadline: 2000000000,
            tier: CandidateTier.ListedMirror,
            p2p: false
        };
    };

    const fileOf = (n: number): MediaFile => ({
        key: `engine-file-${n}`,
        videoKey: `engine-video-${n}`,
        kind: 'video',
        codecs: 'avc1.640032',
        bandwidth: 2000000,
        segmentBase: null,
        addresses: []
    });

    function fakePlayer(overrides: Partial<{ cooling: () => boolean, noteProbe: (hostname: string, file: MediaFile, now: number) => void }> = {}) {
        return {
            hosts: {
                typicalSpeed: () => ({ ttfb: 100, rate: 1000 }),
                estimate: (_hostname: string, _file: MediaFile, bytes: number) => ({
                    ttfb: 100,
                    rate: 1000,
                    eta: 100 + bytes / 1000,
                    measured: false,
                    gap: null
                }),
                lastProbedAt: () => -Infinity,
                noteProbe: overrides.noteProbe ?? (() => { /* no-op */ }),
                noteBytes: () => { /* no-op */ },
                recordOutcome: () => { /* no-op */ },
                recordSpeed: () => { /* no-op */ },
                isCoolingDown: overrides.cooling ?? (() => false)
            },
            candidates: () => [],
            isCandidateUsable: () => true,
            filesOf: () => []
        };
    }

    function serveRequest(file: MediaFile, candidate: MediaCandidate) {
        return {
            ctx: { url: candidate.href } as XhrSendContext,
            range: { start: 0, end: 3 },
            file,
            candidates: [candidate],
            requested: candidate
        };
    }

    function hangingFetch(onCall: (url: string, init: RequestInit | undefined) => void): typeof fetch {
        return vi.fn((input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            onCall(String(input), init);
            init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('Aborted', 'AbortError'));
            }, { once: true });
        })) as typeof fetch;
    }

    it('fetches a non-Akamai host with redirect: manual', async () => {
        const calls: Array<{ url: string, init: RequestInit | undefined }> = [];
        const phase = createThreadRipper(fakePlayer() as any, hangingFetch((url, init) => calls.push({ url, init })));
        const candidate = candidateOf('upos-sz-mirrorali.bilivideo.com');
        const responder = phase.serve(serveRequest(fileOf(1), candidate));
        expect(responder).not.toBeNull();
        const sink = fakeSink();
        responder!(sink as any);
        await waitFor(() => calls.length > 0);
        expect(calls[0].init?.redirect).toBe('manual');
        sink.controller.abort();
        await new Promise(resolve => setTimeout(resolve, 80));
    });

    it('fetches an Akamai host with redirect: follow', async () => {
        const calls: Array<{ url: string, init: RequestInit | undefined }> = [];
        const phase = createThreadRipper(fakePlayer() as any, hangingFetch((url, init) => calls.push({ url, init })));
        const candidate = candidateOf('upos-hz-mirrorakam.akamaized.net');
        const responder = phase.serve(serveRequest(fileOf(2), candidate));
        expect(responder).not.toBeNull();
        const sink = fakeSink();
        responder!(sink as any);
        await waitFor(() => calls.length > 0);
        expect(calls[0].init?.redirect).toBe('follow');
        sink.controller.abort();
        await new Promise(resolve => setTimeout(resolve, 80));
    });

    it('records a probe when a piece is at least FULL_SAMPLE bytes', async () => {
        const probes: Array<{ hostname: string, file: MediaFile }> = [];
        const phase = createThreadRipper(
            fakePlayer({ noteProbe: (hostname, file) => probes.push({ hostname, file }) }) as any,
            hangingFetch(() => { /* hang */ })
        );
        const candidate = candidateOf('upos-sz-mirrorali.bilivideo.com');
        const file = fileOf(3);
        const responder = phase.serve({
            ctx: { url: candidate.href } as XhrSendContext,
            range: { start: 0, end: 64 * 1024 - 1 },
            file,
            candidates: [candidate],
            requested: candidate
        });
        expect(responder).not.toBeNull();
        const sink = fakeSink();
        responder!(sink as any);
        await waitFor(() => probes.length > 0);
        expect(probes[0].hostname).toBe('upos-sz-mirrorali.bilivideo.com');
        expect(probes[0].file).toBe(file);
        sink.controller.abort();
        await new Promise(resolve => setTimeout(resolve, 80));
    });

    it('gives up after NO_HOST_MS when every host cools down, and lets the player retry go to the browser', async () => {
        let cooling = false;
        const errorSpy = vi.spyOn(logger, 'error');
        const nativeFetch = vi.fn(() => Promise.reject(new Error('should not be called'))) as unknown as typeof fetch;
        const phase: MediaServePhase = createThreadRipper(fakePlayer({ cooling: () => cooling }) as any, nativeFetch);
        const candidate = candidateOf('upos-sz-mirrorali.bilivideo.com');
        const file = fileOf(4);
        const request = serveRequest(file, candidate);
        const responder = phase.serve(request);
        expect(responder).not.toBeNull();

        // Serve's own usability check ran; from now on every host is cooling down
        cooling = true;
        const sink = fakeSink();
        responder!(sink as any);
        await waitFor(() => sink.ended, 2500);

        expect(sink.events.error).toBe(1);
        expect(nativeFetch).not.toHaveBeenCalled();
        expect(errorSpy.mock.calls.some(call => String(call[0]).includes('no host left to take it'))).toBe(true);

        // the player's retry of the same range is left to the browser
        expect(phase.serve(request)).toBeNull();
    });
});

describe('thread-ripper XHR sink sync', () => {
    it('constructs SyntheticXhrSink with (xhr, state) and no longer exposes fallbackToNative', async () => {
        const { SyntheticXhrSink } = await import('../interceptor/xhrOverride');
        expect('fallbackToNative' in SyntheticXhrSink.prototype).toBe(false);

        const xhr = new (globalThis as any).XMLHttpRequest() as XMLHttpRequest;
        const sink = new SyntheticXhrSink(xhr, { url: 'https://example.com' } as never);
        const responder: XhrResponder = (target) => {
            target.headersReceived(200, [['content-type', 'video/mp4']], 'OK');
            target.done(new ArrayBuffer(2));
        };
        sink.start(responder);
        await waitFor(() => sink.ended);
        expect(sink.status).toBe(200);
        expect(sink.body?.byteLength).toBe(2);
    });
});
