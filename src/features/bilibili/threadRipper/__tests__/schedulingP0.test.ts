import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { adaptivePieceSize, createThreadRipper } from '../engine';
import type { ThreadRipperOptions } from '../engine';
import { logger } from '../logger';
import { CandidateTier } from '../player/candidates';
import type { MediaCandidate } from '../player/candidates';
import { createPlaybackClock } from '../player/playbackClock';
import { RangeCache } from '../player/rangeCache';
import type { PlaybackClock, PlaybackState } from '../player/playbackClock';
import type { MediaFile } from '../player/registry';
import { createStats } from '../stats';
import type { Stats } from '../stats';
import type { FetchResponder, FetchResponseSink, XhrResponder, XhrSendContext } from '../types';

const KiB = 1024;
const MiB = 1024 * KiB;

beforeAll(() => {
    (globalThis as any).window = globalThis;
    (globalThis as any).document = { readyState: 'complete' };
    (globalThis as any).location = { href: 'https://www.bilibili.com/' };
    vi.spyOn(logger, 'info').mockImplementation(() => { /* silence */ });
    vi.spyOn(logger, 'debug').mockImplementation(() => { /* silence */ });
    vi.spyOn(logger, 'warn').mockImplementation(() => { /* silence */ });
    vi.spyOn(logger, 'error').mockImplementation(() => { /* silence */ });
});

afterAll(() => {
    vi.restoreAllMocks();
});

function candidateOf(hostname: string, path = '/upgcxcode/01/02/3/v.m4s', sig = 's1'): MediaCandidate {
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
        key: `p0-file-${n}`,
        videoKey: `p0-video-${n}`,
        kind: 'video',
        codecs: 'avc1.640032',
        bandwidth: 2000000,
        segmentBase: null,
        addresses: [],
        ...overrides
    };
}

interface PlayerOptions {
    measured?: boolean,
    rate?: number,
    ttfb?: number,
    onRecordSpeed?: (sample: { ttfb: number | null, rate: number | null, partial: boolean, gap: number | null }) => void,
    stats?: Stats
}

function makePlayer(opts: PlayerOptions = {}) {
    let measured = opts.measured ?? false;
    let rate = opts.rate ?? 1000;
    const ttfb = opts.ttfb ?? 100;
    const stats = opts.stats ?? createStats();
    const player = {
        hosts: {
            typicalSpeed: () => ({ ttfb, rate }),
            estimate: (_hostname: string, _file: MediaFile, bytes: number) => ({
                ttfb,
                rate,
                eta: ttfb + bytes / rate,
                measured,
                gap: null
            }),
            lastProbedAt: () => -Infinity,
            noteProbe: () => { /* no-op */ },
            noteBytes: () => { /* no-op */ },
            recordOutcome: () => { /* no-op */ },
            recordSpeed: (_hostname: string, _file: MediaFile, sample: { ttfb: number | null, rate: number | null, partial: boolean, gap: number | null }) => {
                opts.onRecordSpeed?.(sample);
                if (opts.onRecordSpeed === undefined && sample.rate !== null) {
                    measured = true;
                    rate = sample.rate;
                }
            },
            isCoolingDown: () => false
        },
        candidates: () => [],
        isCandidateUsable: () => true,
        filesOf: () => [],
        refreshPlayinfo: () => Promise.resolve(false),
        stats
    };
    return { player, stats };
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

function responseWithBytes(start: number, end: number, total: number, chunks?: Uint8Array[]): Response {
    const body = chunks ?? [pattern(start, end - start + 1)];
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            for (const chunk of body) controller.enqueue(chunk);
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

function concat(chunks: Uint8Array[]): Uint8Array {
    const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const out = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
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

describe('P0 prefix resume', () => {
    it('resumes from the confirmed frontier after a mid-body failure and assembles the full range', async () => {
        const { player, stats } = makePlayer({ measured: false });
        const file = fileOf();
        const candidates = [candidateOf('upos-sz-mirrorali.bilivideo.com')];
        const total = 2048;
        const calls: string[] = [];
        const nativeFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const range = parseRangeHeaderValue(init);
            calls.push(`bytes=${range.start}-${range.end}`);
            if (calls.length === 1) {
                let sent = false;
                const stream = new ReadableStream<Uint8Array>({
                    pull(controller) {
                        if (!sent) {
                            sent = true;
                            controller.enqueue(pattern(0, 256));
                        } else {
                            controller.error(new Error('connection reset'));
                        }
                    }
                });
                return Promise.resolve(new Response(stream, {
                    status: 206,
                    headers: {
                        'content-type': 'video/mp4',
                        'content-range': `bytes 0-1023/${total}`
                    }
                }));
            }
            return Promise.resolve(responseWithBytes(range.start, range.end, total));
        }) as unknown as typeof fetch;

        const phase = createThreadRipper(player as any, nativeFetch, { stats, playback: null, now: () => 0 });
        const sink = serveXhr(phase, file, candidates, { start: 0, end: 1023 });
        await waitFor(() => sink.ended);

        expect(calls).toEqual(['bytes=0-1023', 'bytes=256-1023']);
        expect(sink.events.error).toBe(0);
        expect(sink.events.done).toEqual(pattern(0, 1024));
        expect(stats.snapshot().jobsCompleted).toBe(1);
    });
});

describe('P0 streaming ordered delivery', () => {
    it('delivers completed leading pieces in order before later pieces finish (fetch stream)', async () => {
        const { player, stats } = makePlayer({ measured: true, rate: 1000, ttfb: 100 });
        const file = fileOf();
        const candidates = [candidateOf('upos-sz-mirrorali.bilivideo.com')];
        const length = 256 * KiB;
        let releaseSecond: ((response: Response) => void) | null = null;
        const ranges: string[] = [];
        const nativeFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
            const range = parseRangeHeaderValue(init);
            ranges.push(`bytes=${range.start}-${range.end}`);
            if (ranges.length === 1) {
                return Promise.resolve(responseWithBytes(range.start, range.end, length));
            }
            return new Promise<Response>(resolve => {
                releaseSecond = resolve;
            });
        }) as unknown as typeof fetch;

        const phase = createThreadRipper(player as any, nativeFetch, { stats, playback: null, now: () => 0 });
        const sink = serveFetch(phase, file, candidates, { start: 0, end: length - 1 });

        await waitFor(() => sink.events.chunks.length > 0);
        expect(sink.events.chunks.length).toBe(1);
        expect(sink.events.chunks[0].byteLength).toBe(length / 2);
        expect(sink.events.done).toBe(0);
        expect(sink.events.headers?.status).toBe(206);
        expect(sink.events.headers?.headers).toContainEqual(['content-length', String(length)]);
        expect(sink.events.headers?.headers).toContainEqual(['content-range', `bytes 0-${length - 1}/${length}`]);

        releaseSecond!(responseWithBytes(length / 2, length - 1, length));
        await waitFor(() => sink.ended);

        expect(sink.events.done).toBe(1);
        expect(sink.events.error).toBe(0);
        expect(concat(sink.events.chunks)).toEqual(pattern(0, length));
    });
});

describe('P0 adaptive piece sizing', () => {
    it('clamps target piece size to [MIN_PIECE, MAX_PIECE] and spreads across hosts', () => {
        const MIN = 192 * KiB;
        const MAX = 4 * MiB;
        expect(adaptivePieceSize(0.1, 4, 8 * MiB)).toBe(MIN);
        expect(adaptivePieceSize(10000, 4, 100 * MiB)).toBe(MAX);
        // target = 1 MiB/s * 1000 * 0.6 = 600 KiB, but spread over 8 hosts caps at 1 MiB/8 = 128 KiB -> MIN
        expect(adaptivePieceSize(1024, 8, 1 * MiB)).toBe(MIN);
        // enough length for the target to win
        expect(adaptivePieceSize(1024, 8, 16 * MiB)).toBe(600 * KiB);
    });

    it('uses measured speed to choose piece count (low speed splits to the cap, high speed uses fewer pieces)', async () => {
        const length = 8 * MiB;
        const run = async (rate: number) => {
            const { player } = makePlayer({ measured: true, rate, ttfb: 100 });
            const file = fileOf();
            const candidates = [
                candidateOf('upos-sz-mirrorali.bilivideo.com', '/upgcxcode/a.m4s', 'a'),
                candidateOf('upos-sz-mirrorbos.bilivideo.com', '/upgcxcode/b.m4s', 'b'),
                candidateOf('upos-sz-mirrorcos.bilivideo.com', '/upgcxcode/c.m4s', 'c'),
                candidateOf('upos-sz-mirrorhw.bilivideo.com', '/upgcxcode/d.m4s', 'd')
            ];
            let calls = 0;
            const nativeFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
                calls++;
                const range = parseRangeHeaderValue(init);
                return Promise.resolve(responseWithBytes(range.start, range.end, length));
            }) as unknown as typeof fetch;
            const phase = createThreadRipper(player as any, nativeFetch, { playback: null, now: () => 0 });
            const sink = serveXhr(phase, file, candidates, { start: 0, end: length - 1 });
            await waitFor(() => sink.ended, 5000);
            expect(sink.events.done).not.toBeNull();
            return calls;
        };

        expect(await run(0.1)).toBe(16);
        expect(await run(10000)).toBe(4);
    });
});

describe('P0 playback clock and deadline scheduling', () => {
    it('computes playing state, buffer ahead and deadline from the video element', () => {
        const makeVideo = (overrides: Partial<{ paused: boolean, ended: boolean, readyState: number, currentTime: number, playbackRate: number, ranges: Array<[number, number]> }>) => ({
            paused: false,
            ended: false,
            readyState: 4,
            currentTime: 10,
            playbackRate: 2,
            buffered: {
                length: overrides.ranges?.length ?? 0,
                start: (i: number) => (overrides.ranges ?? [])[i][0],
                end: (i: number) => (overrides.ranges ?? [])[i][1]
            },
            ...overrides
        });

        const playing = createPlaybackClock(() => makeVideo({ ranges: [[0, 20]] }) as unknown as HTMLVideoElement)();
        expect(playing).toEqual({ playing: true, currentTime: 10, playbackRate: 2, bufferAheadSeconds: 10, deadlineMs: 5000 });

        const paused = createPlaybackClock(() => makeVideo({ paused: true, ranges: [[0, 20]] }) as unknown as HTMLVideoElement)();
        expect(paused?.playing).toBe(false);
        expect(paused?.deadlineMs).toBeNull();

        const badRate = createPlaybackClock(() => makeVideo({ playbackRate: 0, ranges: [[8, 25]] }) as unknown as HTMLVideoElement)();
        expect(badRate?.playbackRate).toBe(1);
        expect(badRate?.bufferAheadSeconds).toBe(15);
        expect(badRate?.deadlineMs).toBe(15000);

        const gap = createPlaybackClock(() => makeVideo({ ranges: [[0, 8], [12, 30]] }) as unknown as HTMLVideoElement)();
        expect(gap?.bufferAheadSeconds).toBe(0);
        expect(gap?.deadlineMs).toBe(0);

        expect(createPlaybackClock(() => { throw new Error('no dom'); })()).toBeNull();
    });

    it('triggers a hedge copy early when projected completion misses the playback deadline', async () => {
        const { player, stats } = makePlayer({ measured: true, rate: 1000, ttfb: 100 });
        const file = fileOf();
        const candidates = [
            candidateOf('upos-sz-mirrorali.bilivideo.com', '/upgcxcode/a.m4s', 'a'),
            candidateOf('upos-sz-mirrorbos.bilivideo.com', '/upgcxcode/b.m4s', 'b')
        ];
        const length = 384 * KiB;
        const pieceEnd = 196608 - 1;
        let now = 1000;
        let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
        const calls: Array<{ host: string, range: string }> = [];
        const nativeFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const host = new URL(String(input)).hostname;
            const range = init?.headers as Record<string, string>;
            calls.push({ host, range: range.Range });
            if (range.Range.startsWith('bytes=0-')) {
                const stream = new ReadableStream<Uint8Array>({
                    start(controller) {
                        streamController = controller;
                    }
                });
                init?.signal?.addEventListener('abort', () => {
                    try { streamController?.error(new DOMException('aborted', 'AbortError')); } catch { /* closed */ }
                }, { once: true });
                return Promise.resolve(new Response(stream, {
                    status: 206,
                    headers: {
                        'content-type': 'video/mp4',
                        'content-range': `bytes 0-${pieceEnd}/${length}`
                    }
                }));
            }
            return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
            });
        }) as unknown as typeof fetch;

        const playback: PlaybackClock = () => ({ playing: true, currentTime: 0, playbackRate: 1, bufferAheadSeconds: 1, deadlineMs: 1000 });
        const phase = createThreadRipper(player as any, nativeFetch, { stats, playback, now: () => now });
        const sink = serveXhr(phase, file, candidates, { start: 0, end: length - 1 });

        await waitFor(() => calls.length === 2);
        expect(calls[0].range).toBe(`bytes=0-${pieceEnd}`);
        streamController!.enqueue(pattern(0, 1024));
        await new Promise(resolve => setTimeout(resolve, 10));
        now = 1010;
        streamController!.enqueue(pattern(1024, 1024));
        await new Promise(resolve => setTimeout(resolve, 10));
        now = 1020;

        await waitFor(() => calls.length === 3, 1000);
        expect(calls[2].range).toBe(`bytes=2048-${pieceEnd}`);
        expect(calls[2].host).not.toBe(calls[0].host);
        expect(stats.snapshot().deadlineHedges).toBe(1);

        sink.controller.abort();
        await new Promise(resolve => setTimeout(resolve, 80));
    });

    it('does not hedge when playback is paused (deadline null)', async () => {
        const { player, stats } = makePlayer({ measured: true, rate: 1000, ttfb: 100 });
        const file = fileOf();
        const candidates = [
            candidateOf('upos-sz-mirrorali.bilivideo.com', '/upgcxcode/a.m4s', 'a'),
            candidateOf('upos-sz-mirrorbos.bilivideo.com', '/upgcxcode/b.m4s', 'b')
        ];
        const length = 384 * KiB;
        const pieceEnd = 196608 - 1;
        let now = 1000;
        let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
        const calls: string[] = [];
        const nativeFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            calls.push(new URL(String(input)).hostname);
            const range = init?.headers as Record<string, string>;
            if (range.Range.startsWith('bytes=0-')) {
                const stream = new ReadableStream<Uint8Array>({
                    start(controller) {
                        streamController = controller;
                    }
                });
                init?.signal?.addEventListener('abort', () => {
                    try { streamController?.error(new DOMException('aborted', 'AbortError')); } catch { /* closed */ }
                }, { once: true });
                return Promise.resolve(new Response(stream, {
                    status: 206,
                    headers: {
                        'content-type': 'video/mp4',
                        'content-range': `bytes 0-${pieceEnd}/${length}`
                    }
                }));
            }
            return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
            });
        }) as unknown as typeof fetch;

        const playback: PlaybackClock = () => ({ playing: false, currentTime: 0, playbackRate: 1, bufferAheadSeconds: 1, deadlineMs: null });
        const phase = createThreadRipper(player as any, nativeFetch, { stats, playback, now: () => now });
        const sink = serveXhr(phase, file, candidates, { start: 0, end: length - 1 });

        await waitFor(() => calls.length === 2);
        streamController!.enqueue(pattern(0, 1024));
        await new Promise(resolve => setTimeout(resolve, 10));
        now = 1010;
        streamController!.enqueue(pattern(1024, 1024));
        await new Promise(resolve => setTimeout(resolve, 10));
        now = 1020;
        await new Promise(resolve => setTimeout(resolve, 120));

        expect(calls.length).toBe(2);
        expect(stats.snapshot().deadlineHedges).toBe(0);

        sink.controller.abort();
        await new Promise(resolve => setTimeout(resolve, 80));
    });

    it('starts the earlier-deadline job first within the same urgency class', async () => {
        const { player } = makePlayer({ measured: true, rate: 1000, ttfb: 100 });
        const host = 'upos-sz-mirrorali.bilivideo.com';
        const calls: Array<{ url: string, reject: (error: Error) => void }> = [];
        const nativeFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            return new Promise<Response>((_resolve, reject) => {
                calls.push({ url: String(input), reject });
                init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
            });
        }) as unknown as typeof fetch;

        let deadlineMs = 100000;
        const playback: PlaybackClock = () => ({ playing: true, currentTime: 0, playbackRate: 1, bufferAheadSeconds: deadlineMs / 1000, deadlineMs });
        const phase = createThreadRipper(player as any, nativeFetch, { playback, now: () => 0 });

        // Fill HOST_CAP=6 with two blocker jobs (4 + 4 pieces, the last two wait)
        const blocker1 = fileOf();
        const blocker1Candidates = [candidateOf(host, '/upgcxcode/blocker1.m4s', 'b1')];
        const blocker1Sink = serveXhr(phase, blocker1, blocker1Candidates, { start: 0, end: MiB - 1 });
        const blocker2 = fileOf();
        const blocker2Candidates = [candidateOf(host, '/upgcxcode/blocker2.m4s', 'b2')];
        const blocker2Sink = serveXhr(phase, blocker2, blocker2Candidates, { start: 0, end: MiB - 1 });
        expect(calls.length).toBe(6);

        deadlineMs = 5000;
        const jobA = fileOf();
        const candidateA = candidateOf(host, '/upgcxcode/jobA.m4s', 'a');
        const sinkA = serveXhr(phase, jobA, [candidateA], { start: 0, end: 1023 });

        deadlineMs = 500;
        const jobB = fileOf();
        const candidateB = candidateOf(host, '/upgcxcode/jobB.m4s', 'b');
        const sinkB = serveXhr(phase, jobB, [candidateB], { start: 0, end: 1023 });
        expect(calls.length).toBe(6);

        // Free one host slot before the 50ms tick can overwrite per-job deadlines
        calls[0].reject(new Error('network down'));
        await waitFor(() => calls.length === 7);
        expect(calls[6].url).toBe(candidateB.href);

        for (const sink of [blocker1Sink, blocker2Sink, sinkA, sinkB]) sink.controller.abort();
        await new Promise(resolve => setTimeout(resolve, 80));
    });
});

describe('P0 startup probe', () => {
    it('races the 64KiB head on up to three hosts at 0/120/300ms for an unmeasured video', async () => {
        const { player, stats } = makePlayer({ measured: false });
        const file = fileOf();
        const candidates = [
            candidateOf('upos-sz-mirrorali.bilivideo.com', '/upgcxcode/a.m4s', 'a'),
            candidateOf('upos-sz-mirrorbos.bilivideo.com', '/upgcxcode/b.m4s', 'b'),
            candidateOf('upos-sz-mirrorcos.bilivideo.com', '/upgcxcode/c.m4s', 'c')
        ];
        const calls: Array<{ at: number, host: string, range: string }> = [];
        const nativeFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const host = new URL(String(input)).hostname;
            const range = String((init?.headers as Record<string, string> | undefined)?.Range ?? '');
            calls.push({ at: Date.now(), host, range });
            return new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
            });
        }) as unknown as typeof fetch;

        const phase = createThreadRipper(player as any, nativeFetch, { stats, playback: null, now: () => 0 });
        const sink = serveXhr(phase, file, candidates, { start: 0, end: 256 * KiB - 1 });
        expect(calls.length).toBe(1);
        expect(calls[0].range).toBe(`bytes=0-${64 * KiB - 1}`);

        await waitFor(() => calls.length === 2, 500);
        expect(calls[1].range).toBe(`bytes=0-${64 * KiB - 1}`);
        expect(calls[1].host).not.toBe(calls[0].host);
        expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(90);

        await waitFor(() => calls.length === 3, 700);
        expect(calls[2].range).toBe(`bytes=0-${64 * KiB - 1}`);
        expect(new Set(calls.map(call => call.host)).size).toBe(3);
        expect(calls[2].at - calls[0].at).toBeGreaterThanOrEqual(250);
        expect(stats.snapshot().startupProbes).toBe(1);

        sink.controller.abort();
        await new Promise(resolve => setTimeout(resolve, 80));
    });

    it('does not re-enter startup probing on a later request when the measured host is unavailable', async () => {
        const hostA = 'upos-sz-mirrorali.bilivideo.com';
        const hostB = 'upos-sz-mirrorbos.bilivideo.com';
        const length = 512 * KiB;
        const stats = createStats();
        const file = fileOf();
        const candidates = [
            candidateOf(hostA, '/upgcxcode/a5a.m4s', 'a'),
            candidateOf(hostB, '/upgcxcode/a5b.m4s', 'b')
        ];
        let measuredCooling = false;
        const nativeFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
            const range = parseRangeHeaderValue(init);
            return Promise.resolve(responseWithBytes(range.start, range.end, length));
        }) as unknown as typeof fetch;
        const playerMock = {
            hosts: {
                typicalSpeed: () => ({ ttfb: 100, rate: 1000 }),
                estimate: (hostname: string, _file: MediaFile, bytes: number) => ({
                    ttfb: 100,
                    rate: 1000,
                    eta: 100 + bytes / 1000,
                    measured: hostname === hostA,
                    gap: null
                }),
                lastProbedAt: () => -Infinity,
                noteProbe: () => { /* no-op */ },
                noteBytes: () => { /* no-op */ },
                recordOutcome: () => { /* no-op */ },
                recordSpeed: () => { /* no-op */ },
                isCoolingDown: (hostname: string) => hostname === hostA && measuredCooling
            },
            candidates: () => [],
            isCandidateUsable: () => true,
            filesOf: () => [],
            refreshPlayinfo: () => Promise.resolve(false),
            stats
        };
        const phase = createThreadRipper(playerMock as any, nativeFetch, {
            stats,
            playback: null,
            now: () => 0,
            rangeCache: new RangeCache({ maxBytes: 0 })
        });

        const first = serveXhr(phase, file, candidates, { start: 0, end: length - 1 });
        await waitFor(() => first.ended);
        expect(stats.snapshot().startupProbes).toBe(0);

        measuredCooling = true;
        const second = serveXhr(phase, file, candidates, { start: 0, end: length - 1 });
        await waitFor(() => second.ended);
        expect(second.events.done).toEqual(pattern(0, length));
        expect(stats.snapshot().startupProbes).toBe(0);
    });

    it('expands the remainder with adaptive pieces after the head probe and skips probing later', async () => {
        const { player, stats } = makePlayer({
            measured: false,
            onRecordSpeed: () => { /* handled below */ }
        });
        // Pretend the head probe measured a 1 MiB/s host.
        let measured = false;
        const originalTypical = player.hosts.typicalSpeed;
        (player.hosts as any).typicalSpeed = () => ({ ttfb: 100, rate: measured ? 1024 : 1000 });
        (player.hosts as any).estimate = (_hostname: string, _file: MediaFile, bytes: number) => ({
            ttfb: 100,
            rate: measured ? 1024 : 1000,
            eta: 100 + bytes / (measured ? 1024 : 1000),
            measured,
            gap: null
        });
        (player.hosts as any).recordSpeed = () => { measured = true; };
        expect(originalTypical()).toEqual({ ttfb: 100, rate: 1000 });

        const file = fileOf();
        const candidates = [
            candidateOf('upos-sz-mirrorali.bilivideo.com', '/upgcxcode/a.m4s', 'a'),
            candidateOf('upos-sz-mirrorbos.bilivideo.com', '/upgcxcode/b.m4s', 'b'),
            candidateOf('upos-sz-mirrorcos.bilivideo.com', '/upgcxcode/c.m4s', 'c')
        ];
        const length = MiB;
        const ranges: Array<{ start: number, end: number }> = [];
        const nativeFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
            const range = parseRangeHeaderValue(init);
            ranges.push(range);
            return Promise.resolve(responseWithBytes(range.start, range.end, length));
        }) as unknown as typeof fetch;

        const phase = createThreadRipper(player as any, nativeFetch, { stats, playback: null, now: () => 0, rangeCache: new RangeCache({ maxBytes: 0 }) });
        const sink = serveFetch(phase, file, candidates, { start: 0, end: length - 1 });
        await waitFor(() => sink.ended);

        expect(ranges[0]).toEqual({ start: 0, end: 64 * KiB - 1 });
        expect(ranges.slice(1).map(range => range.start)).toEqual([65536, 65536 + 245760, 65536 + 2 * 245760, 65536 + 3 * 245760]);
        expect(sink.events.chunks[0].byteLength).toBe(64 * KiB);
        expect(concat(sink.events.chunks)).toEqual(pattern(0, length));
        expect(stats.snapshot().startupProbes).toBe(1);

        // A later request for the same video is measured now: no startup probe
        const before = ranges.length;
        const secondSink = serveFetch(phase, file, candidates, { start: 0, end: length - 1 });
        await waitFor(() => secondSink.ended);
        const secondRanges = ranges.slice(before);
        expect(secondRanges.length).toBe(4);
        expect(secondRanges[0].end).not.toBe(64 * KiB - 1);
        expect(stats.snapshot().startupProbes).toBe(1);
    });
});
