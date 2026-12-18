import type { MediaOutcome } from './player/hostModel';

export interface HostStatsSnapshot {
    attempts: number,
    bytes: number,
    failures: number
}

export interface DiagnosticEvent {
    at: number,
    type: string,
    kind?: string,
    host?: string,
    start?: number,
    end?: number,
    outcome?: string,
    reason?: string
}

export interface StatsSnapshot {
    jobsStarted: number,
    jobsCompleted: number,
    jobsFailed: number,
    bytesDelivered: number,
    cacheHits: number,
    cacheMisses: number,
    attemptsStarted: number,
    attemptsEnded: number,
    outcomes: Record<string, number>,
    hosts: Record<string, HostStatsSnapshot>,
    refreshes: { attempts: number, successes: number, failures: number },
    startupProbes: number,
    deadlineHedges: number
}

export interface DiagnosticsSnapshot {
    stats: StatsSnapshot,
    events: DiagnosticEvent[]
}

export interface Stats {
    jobStarted(): void,
    jobCompleted(bytes: number): void,
    jobFailed(reason: string): void,
    attemptStarted(hostname: string): void,
    attemptEnded(hostname: string, outcome: MediaOutcome, bytes: number): void,
    cacheHit(): void,
    cacheMiss(): void,
    refreshAttempt(): void,
    refreshResult(ok: boolean): void,
    startupProbe(): void,
    deadlineHedge(): void,
    event(event: Omit<DiagnosticEvent, 'at'>): void,
    snapshot(): StatsSnapshot,
    diagnostics(): DiagnosticsSnapshot,
    reset(): void
}

export function createStats(limit = 200): Stats {
    const maxEvents = Math.max(1, Math.trunc(limit));
    let jobsStarted = 0;
    let jobsCompleted = 0;
    let jobsFailed = 0;
    let bytesDelivered = 0;
    let cacheHits = 0;
    let cacheMisses = 0;
    let attemptsStarted = 0;
    let attemptsEnded = 0;
    let startupProbes = 0;
    let deadlineHedges = 0;
    const outcomes: Record<string, number> = {};
    const hosts = new Map<string, HostStatsSnapshot>();
    const refreshes = { attempts: 0, successes: 0, failures: 0 };
    const events: DiagnosticEvent[] = [];

    const hostOf = (hostname: string) => {
        let host = hosts.get(hostname);
        if (host === undefined) {
            host = { attempts: 0, bytes: 0, failures: 0 };
            hosts.set(hostname, host);
        }
        return host;
    };

    const stats: Stats = {
        jobStarted() {
            jobsStarted++;
        },
        jobCompleted(bytes: number) {
            jobsCompleted++;
            if (Number.isFinite(bytes) && bytes > 0) bytesDelivered += bytes;
        },
        jobFailed(_reason: string) {
            jobsFailed++;
        },
        attemptStarted(hostname: string) {
            attemptsStarted++;
            hostOf(hostname).attempts++;
        },
        attemptEnded(hostname: string, outcome: MediaOutcome, bytes: number) {
            attemptsEnded++;
            outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
            const host = hostOf(hostname);
            if (Number.isFinite(bytes) && bytes > 0) host.bytes += bytes;
            if (outcome !== 'ok' && outcome !== 'canceled') host.failures++;
        },
        cacheHit() {
            cacheHits++;
        },
        cacheMiss() {
            cacheMisses++;
        },
        refreshAttempt() {
            refreshes.attempts++;
        },
        refreshResult(ok: boolean) {
            if (ok) refreshes.successes++;
            else refreshes.failures++;
        },
        startupProbe() {
            startupProbes++;
        },
        deadlineHedge() {
            deadlineHedges++;
        },
        event(event: Omit<DiagnosticEvent, 'at'>) {
            const clean: DiagnosticEvent = { at: Date.now(), ...event };
            if (clean.reason !== undefined) clean.reason = sanitizeReason(clean.reason);
            events.push(clean);
            if (events.length > maxEvents) events.splice(0, events.length - maxEvents);
        },
        snapshot(): StatsSnapshot {
            const hostSnapshot: Record<string, HostStatsSnapshot> = {};
            for (const [hostname, host] of hosts) {
                hostSnapshot[hostname] = { attempts: host.attempts, bytes: host.bytes, failures: host.failures };
            }
            return {
                jobsStarted,
                jobsCompleted,
                jobsFailed,
                bytesDelivered,
                cacheHits,
                cacheMisses,
                attemptsStarted,
                attemptsEnded,
                outcomes: { ...outcomes },
                hosts: hostSnapshot,
                refreshes: { ...refreshes },
                startupProbes,
                deadlineHedges
            };
        },
        diagnostics(): DiagnosticsSnapshot {
            return {
                stats: stats.snapshot(),
                events: events.map(event => ({ ...event }))
            };
        },
        reset() {
            jobsStarted = 0;
            jobsCompleted = 0;
            jobsFailed = 0;
            bytesDelivered = 0;
            cacheHits = 0;
            cacheMisses = 0;
            attemptsStarted = 0;
            attemptsEnded = 0;
            startupProbes = 0;
            deadlineHedges = 0;
            for (const key of Object.keys(outcomes)) delete outcomes[key];
            hosts.clear();
            refreshes.attempts = 0;
            refreshes.successes = 0;
            refreshes.failures = 0;
            events.length = 0;
        }
    };
    return stats;
}

/** Reasons never carry signed query strings: strip anything URL-like down to its host/path. */
function sanitizeReason(reason: string): string {
    return String(reason).replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1');
}
