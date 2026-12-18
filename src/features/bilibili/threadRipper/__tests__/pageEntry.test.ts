import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const CONFIG_KEY = '__vb_bb_thread_ripper_config__';
const CONTENT_SOURCE = 'vb:bb-thread-ripper:content';
const BRIDGE_CHANNEL = 'vb:bb-thread-ripper';
const GLOBAL_KEY = '__VB_BB_THREAD_RIPPER__';
const DEBUG_KEY = '__BB_THREAD_RIPPER_DEBUG__';

let storage = new Map<string, string>();
let messageListeners: Array<(event: { source: unknown, data: unknown }) => void> = [];

class FakeProgressEvent extends Event {
    lengthComputable = false;
    loaded = 0;
    total = 0;
    constructor(type: string, init?: { lengthComputable?: boolean, loaded?: number, total?: number }) {
        super(type);
        Object.assign(this, init);
    }
}

class FakeXMLHttpRequest extends EventTarget {
    timeout = 0;
}

class FakeHTMLMediaElement {
    src = '';
}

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

function setConfig(threadRipper: boolean, noP2p: boolean, region = 'auto') {
    storage.set(CONFIG_KEY, JSON.stringify({ threadRipper: { enabled: threadRipper, region }, noP2p: { enabled: noP2p } }));
}

beforeAll(() => {
    (globalThis as any).window = globalThis;
    (globalThis as any).document = { readyState: 'complete' };
    (globalThis as any).location = {
        host: 'www.bilibili.com',
        href: 'https://www.bilibili.com/video/BV1test',
        origin: 'https://www.bilibili.com'
    };
    (globalThis as any).ProgressEvent = FakeProgressEvent;
    (globalThis as any).HTMLMediaElement = FakeHTMLMediaElement;
    Object.defineProperty(FakeHTMLMediaElement.prototype, 'src', {
        configurable: true,
        enumerable: true,
        get(this: { _src?: string }) { return this._src ?? ''; },
        set(this: { _src?: string }, value: string) { this._src = value; }
    });
    (globalThis as any).XMLHttpRequest = FakeXMLHttpRequest;
    (globalThis as any).localStorage = {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, String(value)); },
        removeItem: (key: string) => { storage.delete(key); }
    };
    (globalThis as any).addEventListener = (type: string, listener: (event: any) => void) => {
        if (type === 'message') messageListeners.push(listener);
    };
    (globalThis as any).removeEventListener = () => { /* no-op */ };
    (globalThis as any).postMessage = () => { /* no-op */ };
});

afterAll(() => {
    vi.restoreAllMocks();
});

beforeEach(() => {
    storage = new Map();
    messageListeners = [];
    delete (globalThis as any)[GLOBAL_KEY];
    delete (globalThis as any)[DEBUG_KEY];
    (globalThis as any).location.host = 'www.bilibili.com';
    (globalThis as any).location.href = 'https://www.bilibili.com/video/BV1test';
    (globalThis as any).XMLHttpRequest = FakeXMLHttpRequest;
    vi.resetModules();
});

async function loadPage() {
    await import('../bilibiliThreadRipper.page');
}

describe('page entry P1 compatibility', () => {
    it('stays native while disabled, then bootstraps lazily on a bridge config message and exposes debug stats', async () => {
        const nativeFetch = vi.fn(async () => new Response('native')) as unknown as typeof fetch;
        (globalThis as any).fetch = nativeFetch;
        setConfig(false, false);

        await loadPage();
        expect((globalThis as any).fetch).toBe(nativeFetch);
        expect((globalThis as any)[DEBUG_KEY]).toBeUndefined();
        expect(messageListeners.length).toBe(1);

        messageListeners[0]({
            source: globalThis,
            data: {
                source: CONTENT_SOURCE,
                channel: BRIDGE_CHANNEL,
                type: 'initial',
                config: { threadRipper: { enabled: true, region: 'auto' }, noP2p: { enabled: false } }
            }
        });

        const patchedFetch = (globalThis as any).fetch as typeof fetch;
        expect(patchedFetch).not.toBe(nativeFetch);
        expect(String(patchedFetch)).toContain('[native code]');
        const debug = (globalThis as any)[DEBUG_KEY];
        expect(debug).toBeDefined();
        expect(debug.stats()).toMatchObject({ jobsStarted: 0, cacheHits: 0 });
        const diagnostics = debug.diagnostics();
        expect(diagnostics.stats).toEqual(debug.stats());
        expect(Array.isArray(diagnostics.events)).toBe(true);
    });

    it('bootstraps enabled thread-ripper immediately, awaits async fetch interception, and streams a synthetic Response', async () => {
        const nativeFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
            const range = parseRangeHeaderValue(init);
            const bytes = pattern(range.start, range.end - range.start + 1);
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(bytes);
                    controller.close();
                }
            });
            return Promise.resolve(new Response(stream, {
                status: 206,
                headers: {
                    'content-type': 'video/mp4',
                    'content-range': `bytes ${range.start}-${range.end}/2048`
                }
            }));
        }) as unknown as typeof fetch;
        (globalThis as any).fetch = nativeFetch;
        setConfig(true, false);

        await loadPage();
        expect((globalThis as any).fetch).not.toBe(nativeFetch);
        expect((globalThis as any)[DEBUG_KEY]).toBeDefined();

        const { player } = await import('../player/interceptorIndex');
        const { ingestPlayinfo, toMediaAddress, findFile } = await import('../player/registry');
        const path = '/upgcxcode/88/01/7654321/V/V-7654321.m4s';
        const mediaUrl = `https://upos-sz-mirrorali.bilivideo.com${path}?deadline=2000000000&upsig=pagetest`;
        ingestPlayinfo({
            code: 0,
            data: {
                dash: {
                    video: [{ id: 80, baseUrl: mediaUrl, bandwidth: 2000000, mimeType: 'video/mp4', codecs: 'avc1.640032' }],
                    audio: []
                }
            }
        }, 'page entry test');
        expect(findFile(toMediaAddress(new URL(mediaUrl)))).not.toBeNull();

        const response = await (globalThis as any).fetch(mediaUrl, {
            method: 'GET',
            headers: { Range: 'bytes=0-1023' }
        }) as Response;
        expect(response).toBeInstanceOf(Response);
        expect(response.status).toBe(206);
        expect(response.headers.get('content-range')).toBe('bytes 0-1023/2048');
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(pattern(0, 1024));
        expect(player.getStats().jobsCompleted).toBeGreaterThanOrEqual(1);
        expect(player.getDiagnostics().events.some(event => event.type === 'job-complete')).toBe(true);
    });

    it('skips live pages and supports the no-p2p-only configuration', async () => {
        const liveFetch = vi.fn(async () => new Response('native')) as unknown as typeof fetch;
        (globalThis as any).fetch = liveFetch;
        (globalThis as any).location.host = 'live.bilibili.com';
        setConfig(true, true);

        await loadPage();
        expect((globalThis as any).fetch).toBe(liveFetch);
        expect((globalThis as any)[DEBUG_KEY]).toBeUndefined();

        delete (globalThis as any)[GLOBAL_KEY];
        delete (globalThis as any)[DEBUG_KEY];
        (globalThis as any).location.host = 'www.bilibili.com';
        const nativeFetch = vi.fn(async () => new Response('native')) as unknown as typeof fetch;
        (globalThis as any).fetch = nativeFetch;
        (globalThis as any).XMLHttpRequest = FakeXMLHttpRequest;
        setConfig(false, true);
        vi.resetModules();
        await loadPage();
        expect((globalThis as any).fetch).not.toBe(nativeFetch);
        expect(String((globalThis as any).fetch)).toContain('[native code]');
        expect((globalThis as any)[DEBUG_KEY]).toBeDefined();
    });
});
