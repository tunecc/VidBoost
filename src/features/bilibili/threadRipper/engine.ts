// Ported from Make-Bilibili-Great-Than-Ever-Before (MIT, Copyright (c) 2024 Sukka), commit 6c71909 (src/modules/thread-ripper/engine.ts).
//
// Adaptation: the userscript's `unsafeWindow` becomes the MAIN-world `window` (the page-realm
// `ArrayBuffer` / `Uint8Array` constructions keep an explicit `window.` prefix); `foxts/clamp`,
// `foxts/noop`, `foxts/pick-random` and `fast-percentile` come from the local `vendor/`; `flru`
// comes from the local `../vendor/lru`; the `xbits`-based debug summary in `complete` is dropped,
// and the remaining `process.env.DEBUG` debug notes go through `../logger`'s always-on `debug`.

/**
 * The serve phase: a media range the player asks for is split into pieces, fetched from many
 * interchangeable CDN hosts at once, checked, and put together as the XHR's response.
 *
 * - Pieces: a range taking more than a couple of round trips is cut into pieces of about a second
 *   of transfer each.
 * - Owners: a piece goes on its own only to a host measured to finish it within `ETA_BAND` of the
 *   best one; before any is measured, to any (the addresses Bilibili listed first). No host is
 *   trusted for what it is, the player's own included. Others only race.
 * - Races: a request in one piece starts on several hosts, and a piece without a first byte or
 *   stalled gets a racer elsewhere. Once both racers receive, the one behind goes, except one on a
 *   host never measured before it has `PROBE_BYTES`, enough to measure the host.
 * - Exploring: a host never measured is unknown, never ranked against measured ones. Racers that
 *   explore go to such hosts, and each request with several pieces races pieces on them
 * - Offload: with slots free and nothing waiting, the piece expected to finish last has its tail
 *   cut off to the fastest measured host not on it, so that both finish together.
 * - Failure: retried on other hosts; when none is left, the XHR fails, and the player's retry goes
 *   to the browser.
 * - Warm-up: the init segment and index of every representation the player may switch to from
 *   what it asks for (same kind, for video same codec), fetched ahead; a request for them is served
 *   from the copy once it is there.
 */

import { clamp, noop, pickOne } from './vendor/foxts';
import { p } from './vendor/percentile';
import flru from './vendor/lru';
import { logger } from './logger';
import type { MediaFetchRequest, MediaServePhase } from './player/interceptorIndex';
import { CandidateTier } from './player/candidates';
import type { MediaCandidate } from './player/candidates';
import { isAkamaiHost } from './player/cdnClassify';
import { MediaOutcome } from './player/hostModel';
import type { HostEstimate } from './player/hostModel';
import type { ByteRange } from './player/range';
import { byteRangeLength, parseContentRange } from './player/range';
import type { MediaFile } from './player/registry';
import type { FetchResponder, FetchResponseSink, MakeBilibiliGreatThanEverBeforeHook, XhrResponder } from './types';
import type { SyntheticXhrSink } from './interceptor/xhrOverride';
import { createPlaybackClock } from './player/playbackClock';
import type { PlaybackClock } from './player/playbackClock';
import { RangeCache } from './player/rangeCache';
import type { RangeCacheHit } from './player/rangeCache';
import { createStats } from './stats';
import type { Stats } from './stats';
import { classifyError, classifyResponse, isRetryable } from './engineClassify';
import type { AbortReason } from './engineClassify';

const KiB = 1024;
const MiB = 1024 * KiB;
/** Attempts in flight across all jobs */
const GLOBAL_CAP = 32;
/** Slots only critical and urgent work may take */
const URGENT_RESERVE = 2;
/**
 * Attempts in flight per host: Chrome opens at most six connections to one host, and a seventh
 * would wait inside the browser. The CDN throttles per request, so several to one host add up
 */
const HOST_CAP = 6;
/** Pieces per host that may carry them on its own */
const PIECES_PER_HOST = 4;
const MAX_PIECES = 16;
const MIN_PIECE = 192 * KiB;
const MAX_PIECE = 4 * MiB;
const MAX_SERVED_LENGTH = 64 * MiB;
/** Failed attempts per piece before the job fails */
const MAX_TRIES = 6;
/** Committed, but no byte arrived for this long: the job fails */
const JOB_STALL_MS = 8000;
/**
 * Nothing in flight, and no host to send a piece to (every one cooling down or excluded) for this
 * long: the job fails rather than wait for one to come back, and the player's retry goes to the
 * browser
 */
const NO_HOST_MS = 1000;
const TICK_MS = 50;
/** Duplicates per piece at most */
const MAX_EXTRA = 2;
/** A racer this far behind the leader is only comparing bytes */
const LAGGARD_BYTES = 64 * KiB;
/** A racer on a host never measured runs at least this far, enough to measure the host */
const PROBE_BYTES = 64 * KiB;
/** Init segments and indexes kept, the oldest dropped first */
const MAX_HEADERS = 64;
/** A piece this small is about latency: it goes to the host expected to finish it first */
const SMALL_PIECE = 256 * KiB;
/**
 * A piece goes on its own only to a host expected to finish it within this factor of the best
 * one: on a slower host the whole request would wait for that piece
 */
const ETA_BAND = 1.25;
/** Neither half of a split is smaller */
const STEAL_MIN = 192 * KiB;
/** Speed samples from shorter transfers are mostly round trip; below `FULL_SAMPLE`, cut short */
const MIN_SAMPLE = 16 * KiB;
const FULL_SAMPLE = 48 * KiB;
/** A host delivered bytes this recently: it works, and a failure is that one request's */
const ALIVE_MS = 2000;
/** After a failed job, the player's retry of the same range goes to the browser */
const NATIVE_RETRY_MS = 30 * 1000;
/** This many failed jobs within a minute: the browser takes every request for 30 s */
const FAILURES_TO_TURN_OFF = 3;
/** Head of a first request raced on a few hosts before splitting the rest */
const STARTUP_PROBE_BYTES = 64 * KiB;
/** Delays of the startup head racers */
const STARTUP_RACE_DELAYS = [0, 120, 300] as const;
/** Below this much playback buffer left, deadlines tighten hedge timing */
const DEADLINE_CRITICAL_MS = 2000;
const DEADLINE_URGENCY_FACTOR = 0.5;
/** Start refreshing signed addresses this long before their deadline */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** Minimum gap between refresh triggers for one video */
const REFRESH_RETRY_MS = 30 * 1000;

/** Urgency, most urgent first: init and index, what the player asked for, the warm-up */
const CRITICAL = 0;
const URGENT = 1;
const RELAXED = 2;
/** Scales the timeouts: critical work is helped sooner */
const URGENCY_FACTOR = [0.7, 0.85, 2] as const;
/** Hosts a request in one piece starts on */
const RACE_WIDTH = [3, 2, 1] as const;
/** Max pieces raced on unprobed hosts per multi-piece job until every host has been probed once */
const EXPLORE_WIDTH = 3;
/** The gaps between an attempt's chunks are reported as their 90th percentile */
const p90 = p(90);

/** One piece of a job's range */
interface Segment {
    /** Inclusive start, fixed */
    start: number,
    /** Inclusive end. Moves in when its tail is split off */
    end: number,
    /** Everything below it is written. Only ever moves forward */
    frontier: number,
    /** In flight: one, more while raced */
    readonly attempts: Set<Attempt>,
    /** Failed attempts */
    tries: number,
    /** Hosts tried since the piece last made progress */
    readonly tried: Set<string>,
    /** Duplicates started for it */
    extra: number,
    /** Waiting for a primary attempt */
    needPrimary: boolean
}

/** One fetch() of (the rest of) a piece from one host. Times are performance.now() ms, `0` = not yet */
interface Attempt {
    readonly job: Job,
    readonly seg: Segment,
    readonly hostname: string,
    readonly candidate: MediaCandidate,
    readonly role: 'primary' | 'dup',
    readonly controller: AbortController,
    /** Set when we abort it ourselves */
    abortReason: AbortReason | null,
    /**
     * No first byte after `ttfbSoft`, or silence after bytes flowed for `stallSoft`: a racer goes on.
     * Silent for twice `stallSoft`, the request goes. Before the job's urgency scales them
     */
    readonly ttfbSoft: number,
    readonly stallSoft: number,
    readonly startedAt: number,
    /** A validated response arrived */
    headersAt: number,
    firstByteAt: number,
    /** Left out of speed measurements: it arrives with the first byte */
    firstChunkBytes: number,
    lastByteAt: number,
    /** Received so far, bytes other attempts already wrote included */
    bytes: number,
    /** Absolute offset of the next byte it receives */
    pos: number,
    /** Exponentially decayed recent bytes and elapsed ms, for its current speed */
    rateBytes: number,
    rateMs: number,
    /** Gaps between chunks, for its host's stall threshold */
    readonly gaps: number[],
    /** Its host was never measured: it is not cut loose before `PROBE_BYTES`, so that it gets measured */
    readonly probe: boolean
}

/** Internal sink shared by the XHR and fetch response adapters */
interface Sink {
    readonly signal: AbortSignal | undefined,
    readonly stream: boolean,
    headersReceived(status: number, headers: ReadonlyArray<readonly [name: string, value: string]>, statusText?: string): void,
    progress?(loaded: number, total: number): void,
    chunk?(bytes: Uint8Array): void,
    done(body?: ArrayBuffer): void,
    error(): void
}

export interface ThreadRipperOptions {
    /** Playback clock for deadline-aware scheduling; defaults to the page's video element */
    playback?: PlaybackClock | null,
    stats?: Stats,
    rangeCache?: RangeCache,
    now?: () => number
}

/** One range the player asked for, or a warm-up, answered by many attempts across hosts */
interface Job {
    readonly file: MediaFile,
    readonly range: ByteRange,
    /** What of `range` the player asked for: all of it, unless a request for the init segment or index fetches both */
    readonly served: ByteRange,
    readonly cls: typeof CRITICAL | typeof URGENT | typeof RELAXED,
    readonly createdAt: number,
    /** Playback deadline (performance.now ms), Infinity when paused/unknown */
    deadlineAt: number,
    /** First request of a video with no measured host: race a head probe first */
    startup: boolean,
    startupExpanded: boolean,
    /** Every acceptable URL of the file, by host */
    readonly candidates: ReadonlyMap<string, readonly MediaCandidate[]>,
    /** Page-realm memory: it is handed to the page as the XHR response */
    readonly buffer: ArrayBuffer,
    readonly bytes: Uint8Array,
    readonly segments: Segment[],
    /** The player's request it answers, `null` for a warm-up */
    readonly sink: Sink | null,
    /** From the first valid response: the warm-up's copy is served with it */
    contentType: string,
    state: 'running' | 'done' | 'failed',
    /** Headers went to the page */
    committed: boolean,
    /** The whole file's size, from the first valid Content-Range */
    total: number | null,
    /** Distinct bytes written: the XHR progress */
    covered: number,
    /** Next absolute byte offset to deliver to a streaming fetch response */
    delivered: number,
    lastProgressAt: number,
    /** Since when nothing of it is in flight and no host could take it, `0` = not so */
    hostlessSince: number
}

/** A host that could take a piece, with the URL it would get */
interface HostOption {
    readonly hostname: string,
    readonly candidate: MediaCandidate,
    readonly estimate: HostEstimate,
    /** Attempts in flight on it */
    readonly active: number
}

/** A file's init segment and index, fetched ahead of the player */
interface CachedHeader {
    readonly range: ByteRange,
    /** `null` while the warm-up runs, and for good if it failed */
    bytes: Uint8Array | null,
    total: number | null,
    contentType: string
}

export function createThreadRipper(player: MakeBilibiliGreatThanEverBeforeHook['player'], nativeFetch: typeof fetch, options: ThreadRipperOptions = {}): MediaServePhase {
    const clock = options.now ?? (() => performance.now());
    const stats = options.stats ?? player.stats ?? createStats();
    const rangeCache = options.rangeCache ?? new RangeCache();
    const playback = options.playback === undefined ? createPlaybackClock() : options.playback;
    const model = player.hosts;
    const jobs = new Set<Job>();
    /** file key -> init segment and index, LRU bounded */
    const headers = flru<CachedHeader>(MAX_HEADERS / 2);
    /** file key -> file size, as every host must agree on it */
    const totals = new Map<string, number>();
    /** `file key:start-end` -> until when the player's retry of a failed range goes to the browser */
    const nativeRetry = new Map<string, number>();
    let recentFailures: number[] = [];
    let offUntil = 0;
    let integrityFailed = false;

    /** hostname -> attempts in flight */
    const busy = new Map<string, number>();
    /** hostname -> when bytes last arrived from it */
    const lastDelivery = new Map<string, number>();
    /** Spreads a host's requests over the file's signatures */
    let rotation = 0;
    const running = new Set<Attempt>();
    /** Videos that already had a player serve request (first request only probes) */
    const startupSeen = new Set<string>();
    /** Videos with a playinfo refresh in flight */
    const refreshPending = new Set<string>();
    /** Don't ask the same video again before this clock time */
    const refreshNextAt = new Map<string, number>();
    let pumping = false;
    let tickTimer: ReturnType<typeof setInterval> | null = null;

    // ---- Jobs

    function start(params: Pick<Job, 'file' | 'range' | 'served' | 'cls'> & { candidates: readonly MediaCandidate[] }, sink: Sink | null) {
        const { file, range } = params;
        const now = clock();
        const length = byteRangeLength(range);
        const buffer = new window.ArrayBuffer(length);
        let deadlineAt = Infinity;
        try {
            const playbackState = playback ? playback() : null;
            if (playbackState !== null && playbackState.deadlineMs !== null && Number.isFinite(playbackState.deadlineMs)) {
                deadlineAt = now + Math.max(0, playbackState.deadlineMs);
            }
        } catch {
            deadlineAt = Infinity;
        }
        const job: Job = {
            ...params,
            createdAt: now,
            deadlineAt,
            startup: false,
            startupExpanded: false,
            candidates: byHost(params.candidates),
            buffer,
            bytes: new window.Uint8Array(buffer),
            segments: [],
            sink,
            contentType: '',
            state: 'running',
            committed: false,
            total: totals.get(file.key) ?? null,
            covered: 0,
            delivered: params.served.start,
            lastProgressAt: now,
            hostlessSince: 0
        };
        jobs.add(job);
        stats.jobStarted();
        stats.event({ type: 'job-start', kind: file.kind, start: params.served.start, end: params.served.end });
        if (sink?.signal) {
            const abort = () => {
                if (job.state !== 'running') return;
                stop(job, false);
                stats.jobFailed('aborted');
                stats.event({ type: 'job-failed', kind: file.kind, start: params.served.start, end: params.served.end, reason: 'aborted' });
                sink.error();
            };
            if (sink.signal.aborted) abort();
            else sink.signal.addEventListener('abort', abort, { once: true });
        }
        if (job.state !== 'running') return job;

        maybeRefresh(file);
        const typical = model.typicalSpeed(file);
        const availableHosts = hostsOf(job, Math.min(length, MiB), now);
        const owners = ownersOf(availableHosts);
        const measured = availableHosts.some(option => option.estimate.measured);
        const firstServe = sink !== null && !startupSeen.has(file.videoKey);
        if (sink !== null) startupSeen.add(file.videoKey);
        // First request of a video with no measured host: race a head probe first, then split
        // the remainder using the speed the head measured.
        if (firstServe && !measured && job.cls !== RELAXED && length > STARTUP_PROBE_BYTES) {
            job.startup = true;
            job.segments.push(segment(range.start, range.start + STARTUP_PROBE_BYTES - 1));
            stats.startupProbe();
            stats.event({ type: 'startup-probe', kind: file.kind, start: range.start, end: range.start + STARTUP_PROBE_BYTES - 1 });
            tickTimer ??= setInterval(tick, TICK_MS);
            pump();
            scheduleStartupRacer(job, job.segments[0], STARTUP_RACE_DELAYS[1]);
            scheduleStartupRacer(job, job.segments[0], STARTUP_RACE_DELAYS[2]);
            return job;
        }

        // No more pieces than the hosts that may carry one alone can take
        const count = pieceCount(length, typical.rate, typical.ttfb, owners?.size ?? 1, availableHosts.length, measured);
        for (let i = 0; i < count; i++) {
            job.segments.push(segment(range.start + Math.floor(length * i / count), range.start + Math.floor(length * (i + 1) / count) - 1));
        }
        tickTimer ??= setInterval(tick, TICK_MS);
        pump();
        if (count === 1) {
            // Single-piece requests start on a few hosts at once so a slow first byte is covered from the start
            for (let j = 1; j < RACE_WIDTH[job.cls]; j++) duplicate(job, job.segments[0], true);
        } else {
            // Race pieces on untested hosts at no risk to the request: up to `EXPLORE_WIDTH` pieces
            // while never-probed hosts remain, else at most one piece to retry unmeasured hosts
            let explored = 0;
            for (let i = count - 1; i >= 0 && explored < EXPLORE_WIDTH; i--) {
                const seg = job.segments[i];
                if (seg.attempts.size === 0) continue;
                if (!hasSlot(job)) break;
                const target = pickHost(job, seg, 'explore');
                if (target === null || target.estimate.measured || (explored > 0 && model.lastProbedAt(target.hostname, file) !== -Infinity)) break;
                seg.extra++;
                launch(job, seg, 'dup', target);
                explored++;
            }
        }
        return job;
    }

    function scheduleStartupRacer(job: Job, seg: Segment, delay: number) {
        setTimeout(() => {
            if (job.state !== 'running' || seg.frontier > seg.end || seg.attempts.size >= STARTUP_RACE_DELAYS.length) return;
            if (!hasSlot(job)) return;
            const target = pickHost(job, seg, 'explore');
            if (target !== null) {
                seg.extra++;
                launch(job, seg, 'dup', target);
            }
        }, delay);
    }

    /** The head probe finished: split the rest using the speed it just measured */
    function expandStartup(job: Job, head: Segment) {
        if (!job.startup || job.startupExpanded || head.end >= job.range.end) return;
        job.startupExpanded = true;
        const restStart = head.end + 1;
        const restLength = job.range.end - restStart + 1;
        const typical = model.typicalSpeed(job.file);
        const availableHosts = hostsOf(job, Math.min(restLength, MiB), clock());
        const owners = ownersOf(availableHosts);
        const measured = availableHosts.some(option => option.estimate.measured);
        const count = pieceCount(restLength, typical.rate, typical.ttfb, owners?.size ?? 1, availableHosts.length, measured);
        for (let i = 0; i < count; i++) {
            job.segments.push(segment(restStart + Math.floor(restLength * i / count), restStart + Math.floor(restLength * (i + 1) / count) - 1));
        }
        pump();
    }

    /** Ask for fresh signed addresses once the file's earliest signature enters the refresh window */
    function maybeRefresh(file: MediaFile) {
        const videoKey = file.videoKey;
        if (refreshPending.has(videoKey)) return;
        if ((refreshNextAt.get(videoKey) ?? 0) > clock()) return;
        // Use the newest playinfo for this video when available: a job keeps the file snapshot it
        // started with, so checking only that snapshot would keep re-triggering refresh after success.
        const latest = typeof player.filesOf === 'function' ? player.filesOf(videoKey) : [];
        const files = latest.length > 0 ? latest : [file];
        let earliest = Infinity;
        for (const candidate of files) {
            for (const address of candidate.addresses) {
                if (address.deadline > 0 && address.deadline < earliest) earliest = address.deadline;
            }
        }
        if (!Number.isFinite(earliest)) return;
        const nowSec = Date.now() / 1000;
        if ((earliest - nowSec) * 1000 > REFRESH_MARGIN_MS) return;
        if (typeof player.refreshPlayinfo !== 'function') return;
        refreshPending.add(videoKey);
        refreshNextAt.set(videoKey, clock() + REFRESH_RETRY_MS);
        stats.event({ type: 'refresh-start', kind: file.kind, reason: 'signed addresses near expiry' });
        let result: Promise<boolean>;
        try {
            result = Promise.resolve(player.refreshPlayinfo(videoKey));
        } catch {
            result = Promise.resolve(false);
        }
        result.then(ok => {
            if (ok) refreshNextAt.set(videoKey, clock() + 60 * 1000);
            stats.event({ type: 'refresh-end', kind: file.kind, outcome: ok ? 'ok' : 'failed' });
        }, () => {
            stats.event({ type: 'refresh-end', kind: file.kind, outcome: 'failed' });
        }).finally(() => {
            refreshPending.delete(videoKey);
        });
    }

    function stop(job: Job, done: boolean) {
        job.state = done ? 'done' : 'failed';
        jobs.delete(job);
        for (const att of running) {
            // Not those already past their end: they finish on their own
            if (att.job === job && att.pos <= att.seg.end) abortAttempt(att, MediaOutcome.Canceled);
        }
    }

    /** Deliver contiguous completed pieces from the start of the served range, in order */
    function deliverOrdered(job: Job) {
        const sink = job.sink;
        if (sink === null || !sink.stream || sink.chunk === undefined) return;
        const endExclusive = job.served.end + 1;
        const base = job.range.start;
        while (job.delivered < endExclusive) {
            let seg: Segment | null = null;
            for (const candidate of job.segments) {
                if (job.delivered >= candidate.start && job.delivered <= candidate.end) {
                    seg = candidate;
                    break;
                }
            }
            if (seg === null || seg.frontier <= job.delivered) break;
            const upTo = Math.min(seg.frontier, seg.end + 1, endExclusive);
            const from = job.delivered - base;
            const to = upTo - base;
            if (to > from) sink.chunk(job.bytes.slice(from, to));
            job.delivered = upTo;
        }
    }

    function complete(job: Job) {
        stop(job, true);
        deliverOrdered(job);
        const base = job.range.start;
        const start = job.served.start - base;
        const end = job.served.end - base + 1;
        if (job.sink) {
            rangeCache.put(job.file.key, job.served, job.bytes.subarray(start, end), job.total, job.contentType);
        }
        stats.jobCompleted(byteRangeLength(job.served));
        stats.event({ type: 'job-complete', kind: job.file.kind, start: job.served.start, end: job.served.end });
        if (job.sink) {
            if (job.sink.stream) {
                job.sink.done();
            } else {
                const { served, range } = job;
                job.sink.done(served.start === range.start && served.end === range.end ? job.buffer : job.buffer.slice(served.start - range.start, served.end - range.start + 1));
            }
        }
        const header = headers.get(job.file.key);
        if (header?.bytes === null && job.range.start === header.range.start && job.range.end === header.range.end) {
            header.bytes = new Uint8Array(job.buffer);
            header.total = job.total;
            header.contentType = job.contentType;
        }
    }

    /** The XHR fails, and the player's retry of the range goes to the browser */
    function giveUp(job: Job, reason: string) {
        const now = clock();
        stop(job, false);
        stats.jobFailed(reason);
        stats.event({ type: 'job-failed', kind: job.file.kind, start: job.served.start, end: job.served.end, reason });
        // A warm-up: its entry stays empty, and requests fetch the normal way
        if (!job.sink) return;
        recentFailures = recentFailures.filter(at => now - at < 60 * 1000);
        recentFailures.push(now);
        if (recentFailures.length >= FAILURES_TO_TURN_OFF) {
            offUntil = now + 30 * 1000;
            recentFailures = [];
            logger.warn(`[thread-ripper] ${FAILURES_TO_TURN_OFF} failures within a minute, leaving media requests to the browser for 30 seconds`);
        }
        nativeRetry.set(`${job.file.key}:${job.served.start}-${job.served.end}`, now + NATIVE_RETRY_MS);
        logger.error(`[thread-ripper] failed: ${reason}`, { kind: job.file.kind, range: job.range });
        job.sink.error();
    }

    // ---- Attempts: one ranged fetch from one host

    async function fetchRange(att: Attempt): Promise<MediaOutcome> {
        const { job } = att;
        // Synchronously from `launch`: the piece's remaining range
        const start = att.pos;
        const end = att.seg.end;
        let response: Response;
        try {
            response = await nativeFetch(att.candidate.href, {
                method: 'GET',
                // The only author header: Range is CORS-safelisted, no preflight
                headers: { Range: `bytes=${start}-${end}` },
                mode: 'cors',
                // What the page's XHR uses (withCredentials = false), so connections are shared with it
                credentials: 'same-origin',
                // Like the page's XHR. `no-store` would add `Cache-Control: no-cache` and `Pragma: no-cache`,
                // which upos hosts ignore but Akamai may honour by going upstream
                cache: 'default',
                // Only Akamai is allowed to redirect to an edge; non-Akamai hosts use `manual` so the
                // browser stops at the 3xx (`opaqueredirect`) without ever contacting a PCDN target
                redirect: isAkamaiHost(att.hostname) ? 'follow' : 'manual',
                referrerPolicy: 'strict-origin-when-cross-origin',
                priority: job.cls === RELAXED ? 'auto' : 'high',
                signal: att.controller.signal
            });
        } catch (e) {
            return classifyError(e, att.abortReason, att.bytes, false, clock() - att.startedAt);
        }

        const contentRange = parseContentRange(response.headers.get('content-range'));
        const outcome = classifyResponse(response, contentRange, { start, end, total: job.total });
        if (contentRange === null || outcome !== MediaOutcome.Ok || !response.body) {
            response.body?.cancel().catch(noop);
            return outcome === MediaOutcome.Ok ? MediaOutcome.Truncated : outcome;
        }
        att.headersAt = clock();
        commit(job, response, contentRange.total);

        const reader = response.body.getReader();
        try {
            for (;;) {
                // eslint-disable-next-line no-await-in-loop -- stream reading
                const { done, value } = await reader.read();
                if (done) break;
                const now = clock();
                if (att.firstByteAt === 0) {
                    att.firstByteAt = now;
                    att.firstChunkBytes = value.byteLength;
                } else {
                    const dt = now - att.lastByteAt;
                    if (att.gaps.length < 256) att.gaps.push(dt);
                    const decay = Math.exp(-dt / 250);
                    att.rateBytes = att.rateBytes * decay + value.byteLength;
                    att.rateMs = att.rateMs * decay + dt;
                }
                att.lastByteAt = now;
                lastDelivery.set(att.hostname, now);
                att.bytes += value.byteLength;

                const written = onChunk(att, value);
                if (written === 'mismatch') {
                    reader.cancel().catch(noop);
                    return MediaOutcome.Integrity;
                }
                // Past the piece's end (its tail went elsewhere, or the job is over), or all asked for is here
                if (written === 'overrun' || att.pos > att.seg.end) {
                    att.abortReason ??= MediaOutcome.Canceled;
                    reader.cancel().catch(noop);
                    return att.pos > att.seg.end ? MediaOutcome.Ok : MediaOutcome.Canceled;
                }
            }
        } catch (e) {
            return classifyError(e, att.abortReason, att.bytes, true, clock() - att.startedAt);
        } finally {
            reader.releaseLock();
        }
        return att.pos > att.seg.end ? MediaOutcome.Ok : MediaOutcome.Truncated;
    }

    /** The first validated response: its headers, for the whole range, go to the page */
    function commit(job: Job, response: Response, total: number | null) {
        if (total !== null && job.total === null) {
            job.total = total;
            totals.set(job.file.key, total);
        }
        if (job.committed || job.state !== 'running') return;
        job.committed = true;
        job.contentType = response.headers.get('content-type') || `${job.file.kind}/mp4`;
        if (!job.sink) return;
        const responseHeaders: Array<[string, string]> = [];
        let hasContentType = false;
        response.headers.forEach((value, name) => {
            if (name === 'content-length' || name === 'content-range') return;
            if (name === 'content-type') hasContentType = true;
            responseHeaders.push([name, value]);
        });
        if (!hasContentType) responseHeaders.push(['content-type', job.contentType]);
        responseHeaders.push(['content-length', String(byteRangeLength(job.served))]);
        responseHeaders.push(['content-range', `bytes ${job.served.start}-${job.served.end}/${job.total ?? '*'}`]);
        job.sink.headersReceived(206, responseHeaders, response.statusText);
    }

    /**
     * Take a chunk an attempt received. Every attempt starts at or below its piece's frontier and the
     * frontier only moves forward, so a piece always holds a contiguous run: bytes below the frontier
     * were written by another attempt and are compared instead, bytes above it are written.
     *
     * - `overrun`: the attempt is past its piece's end (the piece is done or shrunk), stop it
     * - `mismatch`: two responses disagree about the file's content
     */
    function onChunk(att: Attempt, chunk: Uint8Array): 'ok' | 'overrun' | 'mismatch' {
        const { job, seg, pos } = att;
        const now = clock();
        model.noteBytes(now);
        const usable = job.state === 'running' ? Math.min(chunk.byteLength, seg.end + 1 - pos) : 0;
        if (usable <= 0) return 'overrun';
        const base = job.range.start;
        const duplicateEnd = Math.min(pos + usable, seg.frontier);
        for (let offset = pos; offset < duplicateEnd; offset++) {
            if (job.bytes[offset - base] !== chunk[offset - pos]) return 'mismatch';
        }
        if (pos + usable > seg.frontier) {
            const fresh = chunk.subarray(seg.frontier - pos, usable);
            job.bytes.set(fresh, seg.frontier - base);
            job.covered += fresh.byteLength;
            seg.frontier = pos + usable;
            seg.tried.clear();
            job.lastProgressAt = now;
        }
        att.pos = pos + usable;

        if (seg.frontier > seg.end) {
            // The race is over for this piece
            seg.needPrimary = false;
            for (const other of seg.attempts) {
                if (other !== att) abortAttempt(other, MediaOutcome.Canceled);
            }
        }
        deliverOrdered(job);
        if (job.segments.every(piece => piece.frontier > piece.end)) {
            const waitingForStartupRemainder = job.startup && !job.startupExpanded
                && job.segments.length === 1 && job.segments[0].end < job.range.end;
            if (!waitingForStartupRemainder) complete(job);
        } else if (job.sink?.progress) {
            const served = byteRangeLength(job.served);
            job.sink.progress(Math.min(job.covered, served), served);
        }
        return usable < chunk.byteLength ? 'overrun' : 'ok';
    }

    function onAttemptEnd(att: Attempt, outcome: MediaOutcome) {
        const { job, seg } = att;
        if (outcome === MediaOutcome.Integrity) {
            integrityFailed = true;
            logger.error('[thread-ripper] two CDN hosts sent different bytes for the same range, leaving media requests to the browser from now on', { host: att.hostname });
            if (job.state === 'running') giveUp(job, 'integrity');
            return;
        }
        if (job.state !== 'running' || seg.frontier > seg.end || seg.needPrimary) return;
        if (outcome !== MediaOutcome.Canceled) {
            debugNote(`${job.file.kind} ${job.range.start}-${job.range.end}: ${att.role} ${outcome} on ${att.hostname} after ${Math.round(clock() - att.startedAt)} ms, try ${seg.tries + 1}`);
        }
        if (seg.attempts.size > 0) {
            // A racer is still on the piece. It covers a lost race, but not a failed primary: left to a
            // racer on a worse host, the piece would crawl. A fresh primary joins, settling keeps the one ahead
            if (att.role === 'primary' && isRetryable(outcome) && ++seg.tries < MAX_TRIES) seg.needPrimary = true;
            return;
        }
        if (outcome !== MediaOutcome.Canceled && !isRetryable(outcome)) {
            giveUp(job, outcome);
            return;
        }
        // Canceled by us (a race settled, a tail split off) is no failure of the piece
        if (outcome !== MediaOutcome.Canceled) seg.tries++;
        if (seg.tries >= MAX_TRIES) {
            giveUp(job, `a piece failed ${seg.tries} times, last: ${outcome}`);
            return;
        }
        seg.needPrimary = true;
    }

    /** What the attempt's end says about its host, into the host model */
    function learn(att: Attempt, outcome: MediaOutcome) {
        const { hostname, job } = att;
        const now = clock();
        // A slow first byte or a stall on a host that delivered just now is that request's, not the host's
        model.recordOutcome(att.candidate, job.file, outcome, now, now - (lastDelivery.get(hostname) ?? -Infinity) < ALIVE_MS);

        const received = att.bytes - att.firstChunkBytes;
        const delivered = outcome === MediaOutcome.Ok || outcome === MediaOutcome.Canceled;
        const rate = delivered && received >= MIN_SAMPLE && att.lastByteAt > att.firstByteAt ? received / (att.lastByteAt - att.firstByteAt) : null;
        // No validated response yet: what it waited is a lower bound of its first byte. A racer
        // canceled before it waited as long as requests usually take says nothing
        const waited = now - att.startedAt;
        let ttfb = att.headersAt === 0 ? null : att.headersAt - att.startedAt;
        if (ttfb === null && outcome === MediaOutcome.Canceled && waited > model.typicalSpeed(job.file).ttfb) ttfb = waited;
        model.recordSpeed(hostname, job.file, { ttfb, rate, partial: outcome !== MediaOutcome.Ok || att.bytes < FULL_SAMPLE, gap: att.gaps.length === 0 ? null : p90(att.gaps) });
    }

    // ---- Scheduling

    /** Start what waits, by urgency class, as slots and hosts allow */
    function pump() {
        if (pumping) return;
        pumping = true;
        try {
            const ordered = Array.from(jobs).sort(compareJobs);
            for (const job of ordered) {
                if (!hasSlot(job)) continue;
                for (let i = 0, len = job.segments.length; i < len; i++) {
                    const seg = job.segments[i];
                    if (!seg.needPrimary || seg.frontier > seg.end) continue;
                    if (!hasSlot(job)) break;
                    const target = pickHost(job, seg, null);
                    if (target !== null) {
                        seg.needPrimary = false;
                        launch(job, seg, 'primary', target);
                    }
                }
            }
        } finally {
            pumping = false;
        }
    }

    /** Within `GLOBAL_CAP`, leaving room for what is urgent */
    function hasSlot(job: Job) {
        return running.size < (job.cls === RELAXED ? GLOBAL_CAP - URGENT_RESERVE : GLOBAL_CAP);
    }

    /**
     * Race a piece on a host not already on it, if one has room: over HTTP/2 one hung connection
     * hangs every request to its host. To `explore`, a host never measured first; else (a rescue)
     * the fastest measured one first
     */
    function duplicate(job: Job, seg: Segment, explore: boolean) {
        const target = seg.extra < MAX_EXTRA && hasSlot(job) ? pickHost(job, seg, explore ? 'explore' : 'fastest') : null;
        if (target !== null) {
            seg.extra++;
            launch(job, seg, 'dup', target);
        }
        return target !== null;
    }

    function launch(job: Job, seg: Segment, role: Attempt['role'], { hostname, candidate, estimate }: HostOption) {
        const att: Attempt = {
            job,
            seg,
            hostname,
            candidate,
            role,
            controller: new AbortController(),
            abortReason: null,
            // A few times what the host usually takes
            ttfbSoft: clamp(2 * estimate.ttfb, 250, 1200),
            stallSoft: estimate.gap === null ? 600 : clamp(4 * estimate.gap, 300, 1000),
            startedAt: clock(),
            headersAt: 0,
            firstByteAt: 0,
            firstChunkBytes: 0,
            lastByteAt: 0,
            bytes: 0,
            pos: seg.frontier,
            rateBytes: 0,
            rateMs: 0,
            gaps: [],
            probe: !estimate.measured
        };
        rotation++;
        busy.set(hostname, (busy.get(hostname) ?? 0) + 1);
        if (seg.end - att.pos + 1 >= FULL_SAMPLE) model.noteProbe(hostname, job.file, att.startedAt);
        // Work resumes after idle: silence from every host means the network is down only from here on
        if (running.size === 0) model.noteBytes(att.startedAt);
        running.add(att);
        seg.attempts.add(att);
        seg.tried.add(hostname);
        stats.attemptStarted(hostname);
        stats.event({ type: 'attempt-start', kind: job.file.kind, host: hostname, start: att.pos, end: seg.end });
        tickTimer ??= setInterval(tick, TICK_MS);

        void (async () => {
            let outcome: MediaOutcome;
            try {
                outcome = await fetchRange(att);
            } catch (e) {
                logger.error('[thread-ripper] attempt crashed', e);
                outcome = MediaOutcome.Network;
            }
            busy.set(hostname, busy.get(hostname)! - 1);
            running.delete(att);
            seg.attempts.delete(att);
            learn(att, outcome);
            stats.attemptEnded(hostname, outcome, att.bytes);
            stats.event({ type: 'attempt-end', kind: job.file.kind, host: hostname, start: seg.start, end: seg.end, outcome });
            if (
                job.state === 'running' && job.startup && !job.startupExpanded
                && job.segments[0].frontier > job.segments[0].end
            ) {
                const head = job.segments[0];
                const measuredNow = hostsOf(job, Math.min(job.range.end - head.end, MiB), clock())
                    .some(option => option.estimate.measured);
                if (outcome === MediaOutcome.Ok || measuredNow) expandStartup(job, head);
            }
            try {
                onAttemptEnd(att, outcome);
            } finally {
                pump();
            }
        })();
    }

    function abortAttempt(att: Attempt, reason: AbortReason) {
        if (att.abortReason === null) {
            att.abortReason = reason;
            att.controller.abort();
        }
    }

    /** Every `TICK_MS` while there is work */
    function tick() {
        const now = clock();
        let deadlineMs: number | null = null;
        try {
            const playbackState = playback ? playback() : null;
            if (playbackState !== null && playbackState.deadlineMs !== null && Number.isFinite(playbackState.deadlineMs)) {
                deadlineMs = Math.max(0, playbackState.deadlineMs);
            }
        } catch {
            deadlineMs = null;
        }
        for (const job of jobs) {
            job.deadlineAt = deadlineMs === null ? Infinity : now + deadlineMs;
            maybeRefresh(job.file);
        }
        for (const att of running) {
            // A slow first byte is never given up on: an edge without the file is pulling it from
            // upstream, and another one would start over. Its racer takes over once that one delivers
            // (`settleRace`)
            if (att.abortReason !== null || att.firstByteAt === 0) continue;
            // Gone silent after bytes flowed, and so has its host: one silent while the host delivers to
            // its other requests only waits its turn on their shared connection, and its racer takes
            // over (`settleRace`). Only when something else can carry its bytes, else the piece would
            // only go to whatever racer is on it, there because it was the worse choice
            const { job, seg } = att;
            const deadlineRemaining = job.deadlineAt - now;
            const urgencyFactor = deadlineRemaining <= DEADLINE_CRITICAL_MS
                ? Math.min(URGENCY_FACTOR[job.cls], DEADLINE_URGENCY_FACTOR)
                : URGENCY_FACTOR[job.cls];
            const silence = 2 * att.stallSoft * urgencyFactor;
            if (
                now - att.lastByteAt > silence && now - (lastDelivery.get(att.hostname) ?? -Infinity) > silence
                && (seg.attempts.size > 1 || eligible(hostsOf(job, seg.end - seg.frontier + 1, now), seg, null).length > 0 || now - att.startedAt > JOB_STALL_MS)
            ) {
                abortAttempt(att, MediaOutcome.Stall);
            }
        }

        try {
            let hasWaiting = false;
            for (const job of Array.from(jobs).sort(compareJobs)) {
                if (!jobs.has(job)) continue;
                if (job.committed && now - job.lastProgressAt > JOB_STALL_MS) {
                    giveUp(job, 'no progress');
                    continue;
                }
                if (job.segments.some(seg => seg.attempts.size > 0) || hostsOf(job, 0, now).length > 0) {
                    job.hostlessSince = 0;
                } else if (job.hostlessSince === 0) {
                    job.hostlessSince = now;
                } else if (now - job.hostlessSince > NO_HOST_MS) {
                    giveUp(job, 'no host left to take it');
                    continue;
                }

                for (let i = 0, len = job.segments.length; i < len; i++) {
                    const seg = job.segments[i];
                    if (seg.frontier > seg.end) continue;
                    if (seg.needPrimary) hasWaiting = true;
                    if (seg.attempts.size > 1) settleRace(seg);
                    if (seg.attempts.size === 0) continue;
                    if (job.cls === RELAXED && !Number.isFinite(job.deadlineAt)) continue;
                    // Rescue a single stuck attempt, or a race where every attempt still waits for a first byte
                    let target: Attempt | null = null;
                    for (const att of seg.attempts) {
                        if (att.abortReason !== null || (seg.attempts.size > 1 && att.firstByteAt !== 0)) {
                            target = null;
                            break;
                        }
                        if (target === null || att.startedAt > target.startedAt) target = att;
                    }
                    if (target !== null) {
                        const deadlineRemaining = job.deadlineAt - now;
                        const factor = deadlineRemaining <= DEADLINE_CRITICAL_MS
                            ? Math.min(URGENCY_FACTOR[job.cls], DEADLINE_URGENCY_FACTOR)
                            : URGENCY_FACTOR[job.cls];
                        const stuck = target.firstByteAt === 0
                            ? now - target.startedAt >= target.ttfbSoft * factor
                            : now - target.lastByteAt >= target.stallSoft * factor;
                        const rate = target.firstByteAt === 0 ? 0 : recentRate(target, now);
                        const projected = rate > 0 ? (seg.end - target.pos + 1) / rate : 0;
                        const deadlineStuck = Number.isFinite(job.deadlineAt)
                            && rate > 0
                            && projected > deadlineRemaining;
                        if (deadlineStuck) {
                            if (duplicate(job, seg, false)) {
                                stats.deadlineHedge();
                                stats.event({ type: 'deadline-hedge', kind: job.file.kind, host: target.hostname, start: seg.start, end: seg.end, reason: `projected ${Math.round(projected)}ms, deadline ${Math.round(deadlineRemaining)}ms` });
                            }
                        } else if (job.cls !== RELAXED && stuck && duplicate(job, seg, false)) {
                            debugNote(`${job.file.kind} ${job.range.start}-${job.range.end}: racer for a request on ${target.hostname} ${target.firstByteAt === 0 ? 'without a first byte' : 'gone silent'} after ${Math.round(now - target.startedAt)} ms`);
                        }
                    }
                }
            }
            if (!hasWaiting && running.size < GLOBAL_CAP) offload(now);
        } catch (e) {
            logger.error('[thread-ripper] tick failed', e);
        }
        // Hosts cool down and slots free up: what waits may go now
        pump();

        if (tickTimer !== null && running.size === 0 && jobs.size === 0) {
            clearInterval(tickTimer);
            tickTimer = null;
        }
    }

    /**
     * A race is for the first byte. Once both racers are receiving, the one behind only competes
     * with the leader for the same line and bytes: it goes, whatever the speeds. One still without
     * a first byte goes once the leader has `LAGGARD_BYTES` received since it started: the racer
     * rescuing a leader gone silent stays
     */
    function settleRace(seg: Segment) {
        let leader: Attempt | null = null;
        for (const att of seg.attempts) {
            if (leader === null || att.pos > leader.pos) leader = att;
        }
        for (const att of seg.attempts) {
            if (att !== leader && (!att.probe || att.bytes >= PROBE_BYTES) && (att.firstByteAt === 0 ? leader!.bytes >= LAGGARD_BYTES && leader!.lastByteAt > att.startedAt : att.pos < leader!.pos)) {
                abortAttempt(att, MediaOutcome.Canceled);
            }
        }
    }

    /**
     * Free slots and nothing waiting: the piece expected to finish last holds its whole request, so
     * its tail goes to the fastest measured host not on it, cut so that both finish together
     */
    function offload(now: number) {
        let slowest: Attempt | null = null;
        let slowestMs = 0;
        for (const att of running) {
            const { job, seg } = att;
            if (job.state !== 'running' || seg.attempts.size !== 1 || att.abortReason !== null || att.firstByteAt === 0 || seg.frontier > seg.end) continue;
            const rate = recentRate(att, now);
            const ms = (seg.end - seg.frontier + 1) / rate;
            if (rate > 0 && (slowest === null || ms > slowestMs)) {
                slowest = att;
                slowestMs = ms;
            }
        }
        if (slowest === null) return;
        const { job, seg } = slowest;
        const target = seg.end - seg.frontier + 1 >= 2 * STEAL_MIN && hasSlot(job) ? pickHost(job, seg, 'fastest') : null;
        const at = target && splitPoint(seg, recentRate(slowest, now), target.estimate);
        if (target && at !== null) {
            const tail = segment(at, seg.end, false);
            seg.end = at - 1;
            job.segments.push(tail);
            launch(job, tail, 'primary', target);
        }
    }

    // ---- Hosts

    /**
     * Where a piece goes. A primary (`racer` null) only to a host that may carry it alone
     * (`ownersOf`), relaxed work anywhere, to explore; a racer, or a tail, anywhere it is not running
     * already (`choose`). Hosts not tried since the piece last made progress first
     */
    function pickHost(job: Job, seg: Segment, racer: 'explore' | 'fastest' | null): HostOption | null {
        const bytes = seg.end - seg.frontier + 1;
        const dup = racer !== null;
        const hosts = hostsOf(job, bytes, clock());
        const owners = dup || job.cls === RELAXED ? null : ownersOf(hosts);
        const all = eligible(hosts, dup ? seg : null, owners);
        const untried = all.filter(option => !seg.tried.has(option.hostname));
        const options = untried.length === 0 ? all : untried;
        if (options.length === 0) return null;
        const explore = racer === null ? job.cls === RELAXED : racer === 'explore';
        const preferListed = racer === null && job.cls !== RELAXED;
        const chosen = choose(options, job.file, explore, preferListed, dup || bytes < SMALL_PIECE || job.segments.length === 1);
        // Every usable host was tried: a new round starts with this one
        if (seg.tried.has(chosen.hostname)) seg.tried.clear();
        return chosen;
    }

    /**
     * Among the hosts that may carry a piece. A host never measured is unknown: its speed depends on
     * whether its edge has the file and on the path to it, so it is never ranked against measured
     * ones. Before anything is measured, or to `explore`, such a host first (tier preference, never
     * probed on this video before already-probed ones, least active, tie-broken randomly); else, for
     * a `small` piece, the measured host expected to finish first, otherwise the least busy
     */
    function choose(options: HostOption[], file: MediaFile, explore: boolean, preferListed: boolean, small: boolean): HostOption {
        const untested = options.filter(option => !option.estimate.measured);
        if (untested.length > 0 && (explore || untested.length === options.length)) {
            // Tier preference (listed for unmeasured primaries, then direct mirror/bcache ahead of
            // fallback tiers), then never-probed before already-probed, least active, oldest probe,
            // tie-broken randomly
            return pickBest(untested, (option) => {
                const probedAt = model.lastProbedAt(option.hostname, file);
                const tier = preferListed && option.candidate.tier <= CandidateTier.ListedBcache
                    ? 0
                    : (option.candidate.tier <= CandidateTier.Bcache ? 1 : 2);
                return [tier, probedAt === -Infinity ? 0 : 1, option.active, probedAt];
            }, true);
        }
        const measured = options.filter(option => option.estimate.measured);
        return pickBest(measured, option => (small ? [option.estimate.eta] : [option.active, option.estimate.eta]), false);
    }

    /** Every host of the job not cooling down, with a signature it may use, busy or not, and what a piece of `bytes` would get from it */
    function hostsOf(job: Job, bytes: number, now: number): HostOption[] {
        const nowSec = Date.now() / 1000;
        const loads = new Map<string, [receiving: number, rate: number]>();
        for (const att of running) {
            if (att.firstByteAt !== 0 && att.abortReason === null) {
                const load = loads.get(att.hostname) ?? [0, 0];
                load[0]++;
                load[1] += recentRate(att, now);
                loads.set(att.hostname, load);
            }
        }
        const hosts: HostOption[] = [];
        for (const [hostname, listed] of job.candidates) {
            if (model.isCoolingDown(hostname, now)) continue;
            const usable = listed.filter(candidate => player.isCandidateUsable(candidate, job.file, now, nowSec));
            if (usable.length === 0) continue;
            let estimate = model.estimate(hostname, job.file, bytes);
            const load = loads.get(hostname);
            // Shared HTTP/2 connection: cap per-request rate at what active requests to this host currently achieve
            if (load !== undefined && load[1] > 0 && load[1] / load[0] < estimate.rate) {
                const rate = load[1] / load[0];
                estimate = { ...estimate, rate, eta: estimate.ttfb + bytes / rate };
            }
            hosts.push({ hostname, candidate: usable[rotation % usable.length], estimate, active: busy.get(hostname) ?? 0 });
        }
        return hosts;
    }

    // ---- Warm-up: the init segment and index of what the player may switch to, ahead of it

    /** Every representation of the file's video of its kind, and for video of its codec (`codecs` from the playinfo) */
    function warmUp(file: MediaFile) {
        const now = clock();
        const nowSec = Date.now() / 1000;
        const files = player.filesOf(file.videoKey);
        for (let i = 0, len = files.length; i < len; i++) {
            const other = files[i];
            if (
                other.kind !== file.kind || other.segmentBase === null || headers.has(other.key)
                || (other.kind === 'video' && codecFamily(other) !== codecFamily(file))
            ) {
                continue;
            }
            const candidates = player.candidates(other);
            // Nothing usable right now: a request for it fetches the normal way
            if (!candidates.some(candidate => player.isCandidateUsable(candidate, other, now, nowSec))) continue;
            const range: ByteRange = { start: 0, end: other.segmentBase.index.end };
            headers.set(other.key, { range, bytes: null, total: null, contentType: '' });
            start({ file: other, range, served: range, cls: RELAXED, candidates }, null);
        }
    }

    /** A request inside the init and index fetched ahead: served from them, as a copy */
    function serveHeader(header: CachedHeader, bytes: Uint8Array, file: MediaFile, range: ByteRange, sink: Sink) {
        debugNote(`${file.kind} ${range.start}-${range.end}: served from the warm-up`);
        const length = byteRangeLength(range);
        const responseHeaders: Array<[string, string]> = [
            ['content-type', header.contentType || `${file.kind}/mp4`],
            ['content-length', String(length)],
            ['content-range', `bytes ${range.start}-${range.end}/${header.total ?? '*'}`]
        ];
        if (sink.stream) {
            const body = new Uint8Array(bytes.subarray(range.start - header.range.start, range.end - header.range.start + 1));
            sink.headersReceived(206, responseHeaders, '');
            sink.chunk?.(body);
            sink.done();
        } else {
            const body = new window.ArrayBuffer(length);
            new window.Uint8Array(body).set(bytes.subarray(range.start - header.range.start, range.end - header.range.start + 1));
            sink.headersReceived(206, responseHeaders, '');
            sink.progress?.(length, length);
            sink.done(body);
        }
    }

    /** A completed range found in memory: a synthetic 206, no network, no host slot */
    function serveCached(hit: RangeCacheHit, file: MediaFile, range: ByteRange, sink: Sink) {
        debugNote(`${file.kind} ${range.start}-${range.end}: served from the range cache`);
        const length = byteRangeLength(range);
        const responseHeaders: Array<[string, string]> = [
            ['content-type', hit.contentType || `${file.kind}/mp4`],
            ['content-length', String(length)],
            ['content-range', `bytes ${range.start}-${range.end}/${hit.total ?? '*'}`]
        ];
        if (sink.stream) {
            sink.headersReceived(206, responseHeaders, '');
            sink.chunk?.(hit.bytes.slice());
            sink.done();
        } else {
            const body = new window.ArrayBuffer(length);
            new window.Uint8Array(body).set(hit.bytes);
            sink.headersReceived(206, responseHeaders, '');
            sink.progress?.(length, length);
            sink.done(body);
        }
    }

    interface ServeRequest {
        readonly url: string,
        readonly range: ByteRange | null,
        readonly file: MediaFile | null,
        readonly candidates: readonly MediaCandidate[],
        readonly requested: MediaCandidate | null
    }

    type ServePlan =
        | { readonly kind: 'cache', readonly hit: RangeCacheHit, readonly file: MediaFile, readonly range: ByteRange }
        | { readonly kind: 'header', readonly header: CachedHeader, readonly bytes: Uint8Array, readonly file: MediaFile, readonly range: ByteRange }
        | { readonly kind: 'network', readonly file: MediaFile, readonly range: ByteRange, readonly fetched: ByteRange, readonly served: ByteRange, readonly cls: typeof CRITICAL | typeof URGENT, readonly candidates: readonly MediaCandidate[] };

    /** Validate a request and decide how to answer it, before the responder runs */
    function planServe(request: ServeRequest): ServePlan | null {
        const now = clock();
        const { range, file, candidates, requested } = request;
        // Left to the browser. The requested URL is the last resort: not acceptable, the browser keeps it
        const bypass = (reason: string) => {
            debugNote(`left to the browser, ${reason}: ${stripQuery(request.url)}`);
            return null;
        };
        if (integrityFailed || now < offUntil) return bypass('off after failures');
        if (range === null) return bypass('not a single byte range');
        if (file === null) return bypass('no playinfo lists the file');
        if (requested === null) return bypass('the requested URL is not acceptable');
        if (byteRangeLength(range) > MAX_SERVED_LENGTH) return bypass('range too long');
        if ((nativeRetry.get(`${file.key}:${range.start}-${range.end}`) ?? 0) > now) return bypass('it failed just now');

        // Memory first: a completed, validated range needs no host and no network
        const hit = rangeCache.get(file.key, range);
        if (hit !== null) {
            stats.cacheHit();
            stats.event({ type: 'cache-hit', kind: file.kind, start: range.start, end: range.end });
            return { kind: 'cache', hit, file, range };
        }
        stats.cacheMiss();
        stats.event({ type: 'cache-miss', kind: file.kind, start: range.start, end: range.end });

        const nowSec = Date.now() / 1000;
        if (!candidates.some(c => !model.isCoolingDown(c.hostname, now) && player.isCandidateUsable(c, file, now, nowSec))) return bypass('no host can take it right now');

        // The initialization segment and the index come first: nothing plays without them
        const whole = file.segmentBase !== null && range.end <= file.segmentBase.index.end ? { start: 0, end: file.segmentBase.index.end } : null;
        const header = headers.get(file.key);
        const bytes = header?.bytes ?? null;
        if (header !== undefined && bytes !== null && range.start >= header.range.start && range.end <= header.range.end) {
            return { kind: 'header', header, bytes, file, range };
        }
        // The first request for the init segment or the index fetches both, and the other is served from the copy
        const fetched = header === undefined && whole !== null ? whole : range;
        if (fetched !== range) headers.set(file.key, { range: fetched, bytes: null, total: null, contentType: '' });
        // The player plays this video: what it may switch to is fetched ahead of it
        warmUp(file);
        return { kind: 'network', file, range: fetched, fetched, served: range, cls: whole === null ? URGENT : CRITICAL, candidates };
    }

    function executePlan(plan: ServePlan, sink: Sink) {
        if (plan.kind === 'cache') {
            serveCached(plan.hit, plan.file, plan.range, sink);
            return;
        }
        if (plan.kind === 'header') {
            serveHeader(plan.header, plan.bytes, plan.file, plan.range, sink);
            return;
        }
        start({ file: plan.file, range: plan.range, served: plan.served, cls: plan.cls, candidates: plan.candidates }, sink);
    }

    function xhrSink(sink: SyntheticXhrSink): Sink {
        return {
            signal: sink.signal,
            stream: false,
            headersReceived: (status, responseHeaders, statusText) => sink.headersReceived(status, responseHeaders, statusText),
            progress: (loaded, total) => sink.progress(loaded, total),
            done: (body) => sink.done(body ?? new window.ArrayBuffer(0)),
            error: () => sink.error()
        };
    }

    function fetchSink(sink: FetchResponseSink): Sink {
        return {
            signal: sink.signal,
            stream: true,
            headersReceived: (status, responseHeaders, statusText) => sink.headersReceived(status, responseHeaders, statusText),
            chunk: (bytes) => sink.chunk(bytes),
            done: () => sink.done(),
            error: () => sink.error()
        };
    }

    return {
        type: 'serve',
        name: 'thread-ripper',
        serve(request): XhrResponder | null {
            const plan = planServe({
                url: request.ctx.url,
                range: request.range,
                file: request.file,
                candidates: request.candidates,
                requested: request.requested
            });
            if (plan === null) return null;
            return sink => executePlan(plan, xhrSink(sink));
        },
        serveFetch(request: MediaFetchRequest): FetchResponder | null {
            const plan = planServe({
                url: request.url,
                range: request.range,
                file: request.file,
                candidates: request.candidates,
                requested: request.requested
            });
            if (plan === null) return null;
            return sink => executePlan(plan, fetchSink(sink));
        }
    };
}

/**
 * How many pieces a range is split into. A range whose transfer takes less than two round trips
 * is not worth splitting; otherwise each piece keeps its request busy for a good part of a second,
 * with no more than `PIECES_PER_HOST` per host that may carry one
 */
function pieceCount(length: number, rate: number, ttfb: number, hosts: number, hostCount = hosts, measured = false): number {
    if (!measured && length < clamp(2 * rate * ttfb, 128 * KiB, MiB)) return 1;
    const pieceSize = measured
        ? adaptivePieceSize(rate, hostCount, length)
        : clamp(rate * clamp(4 * ttfb, 600, 1500), MIN_PIECE, MAX_PIECE);
    return clamp(Math.ceil(length / pieceSize), 1, Math.min(MAX_PIECES, hosts * PIECES_PER_HOST));
}

/**
 * Target piece size from the video's measured rate: about 0.6 s of transfer, bounded to
 * [MIN_PIECE, MAX_PIECE] and spread across the hosts that may carry pieces, so a fast link still
 * yields enough pieces to keep hosts busy.
 */
export function adaptivePieceSize(rate: number, hostCount: number, length: number): number {
    const target = clamp(rate * 1000 * 0.6, MIN_PIECE, MAX_PIECE);
    const parallelism = Math.min(Math.max(4, hostCount), MAX_PIECES);
    const spread = Math.ceil(length / parallelism);
    return clamp(Math.max(MIN_PIECE, Math.min(target, spread)), MIN_PIECE, MAX_PIECE);
}

function compareJobs(a: Job, b: Job): number {
    if (a.cls !== b.cls) return a.cls - b.cls;
    if (a.deadlineAt === b.deadlineAt) return 0;
    return a.deadlineAt < b.deadlineAt ? -1 : 1;
}

function segment(start: number, end: number, needPrimary = true): Segment {
    return { start, end, frontier: start, attempts: new Set(), tries: 0, tried: new Set(), extra: 0, needPrimary };
}

/** An attempt's exponentially decayed recent speed, decaying further while idle */
function recentRate(att: Attempt, now: number): number {
    const span = att.rateMs + Math.max(0, now - att.lastByteAt);
    return att.firstByteAt === 0 || span <= 0 ? 0 : att.rateBytes / span;
}

/**
 * Where to split a piece so both halves finish together: the running attempt (rate `r`) keeps
 * `[frontier, m)`, the new host takes `[m, end]`. `null` when either half would be too small
 */
function splitPoint(seg: Segment, r: number, { ttfb, rate }: HostEstimate): number | null {
    if (r <= 0) return null;
    const remaining = seg.end + 1 - seg.frontier;
    const m = seg.frontier + Math.ceil(r * (ttfb + remaining / rate) / (1 + r / rate));
    // The running attempt must still have work while the new one waits for its first byte
    return seg.end + 1 - m < STEAL_MIN || m - seg.frontier < Math.max(STEAL_MIN, r * ttfb) ? null : m;
}

/** Of `hosts`, those with room for one more piece, of `only` if given, not those on `avoid` if given */
function eligible(hosts: HostOption[], avoid: Segment | null, only: ReadonlySet<string> | null) {
    const taken = avoid ? new Set(Array.from(avoid.attempts, att => att.hostname)) : null;
    return hosts.filter(({ hostname, active }) => active < HOST_CAP && !taken?.has(hostname) && (only === null || only.has(hostname)));
}

/**
 * Of `hosts`, those a piece may go to on its own, busy or not: the measured ones expected to finish
 * it within `ETA_BAND` of the best. `null` when none is measured: any host may take it
 */
function ownersOf(hosts: HostOption[]): Set<string> | null {
    let best = Infinity;
    for (let i = 0, len = hosts.length; i < len; i++) {
        const { estimate } = hosts[i];
        if (estimate.measured && estimate.eta < best) best = estimate.eta;
    }
    if (best === Infinity) return null;
    const owners = new Set<string>();
    for (let i = 0, len = hosts.length; i < len; i++) {
        const { estimate, hostname } = hosts[i];
        if (estimate.measured && estimate.eta <= best * ETA_BAND) owners.add(hostname);
    }
    return owners;
}

/** Pick from `options` minimizing `rank(option)` lexicographically, tie-breaking randomly when `random` is true */
function pickBest(options: readonly HostOption[], rank: (option: HostOption) => readonly number[], random: boolean): HostOption {
    let best = [options[0]];
    let bestKey = rank(options[0]);
    for (let i = 1, len = options.length; i < len; i++) {
        const option = options[i];
        const key = rank(option);
        let cmp = 0;
        for (let j = 0, klen = key.length; j < klen; j++) {
            if (key[j] !== bestKey[j]) {
                cmp = key[j] < bestKey[j] ? -1 : 1;
                break;
            }
        }
        if (cmp < 0) {
            best = [option];
            bestKey = key;
        } else if (cmp === 0 && random) {
            best.push(option);
        }
    }
    return random ? pickOne(best) : best[0];
}

/** `avc1`, `hev1` (`hvc1` alike), `av01`... */
function codecFamily(file: MediaFile) {
    return file.codecs.startsWith('hvc1') ? 'hev1' : file.codecs.slice(0, 4);
}

function byHost(candidates: readonly MediaCandidate[]) {
    const grouped = new Map<string, MediaCandidate[]>();
    for (let i = 0, len = candidates.length; i < len; i++) {
        const list = grouped.get(candidates[i].hostname);
        if (list) list.push(candidates[i]);
        else grouped.set(candidates[i].hostname, [candidates[i]]);
    }
    return grouped;
}

/** Log-safe URL: never include signed query strings or fragments. */
function stripQuery(url: string): string {
    const cut = url.search(/[?#]/);
    return cut === -1 ? url : url.slice(0, cut);
}

/** Debug builds: what thread-ripper does, in the console */
function debugNote(text: string) {
    logger.debug(`[thread-ripper] ${text}`);
}
