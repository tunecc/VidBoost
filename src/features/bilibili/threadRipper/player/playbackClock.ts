/**
 * Playback state used by the scheduler to make deadline-aware decisions.
 *
 * The page script runs in the MAIN world, so the player's `<video>` element is readable directly.
 * Everything here is defensive: a missing DOM, a video that has not loaded metadata yet, or a
 * browser that throws on a media property must never break media serving.
 */

export interface PlaybackState {
    readonly playing: boolean,
    readonly currentTime: number,
    readonly playbackRate: number,
    /** Seconds of media buffered after the current position */
    readonly bufferAheadSeconds: number,
    /** How long until the player needs the current range, `null` when paused or unknown */
    readonly deadlineMs: number | null
}

export type PlaybackClock = () => PlaybackState | null;

export function createPlaybackClock(getVideo?: () => HTMLVideoElement | null): PlaybackClock {
    const resolveVideo = getVideo ?? (() => {
        if (typeof document === 'undefined') return null;
        return document.querySelector('video');
    });

    return () => {
        try {
            const video = resolveVideo();
            if (video === null || video === undefined) return null;
            const currentTime = Number(video.currentTime);
            if (!Number.isFinite(currentTime) || currentTime < 0) return null;
            const rawRate = Number(video.playbackRate);
            const playbackRate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1;
            const playing = !video.paused && !video.ended && Number(video.readyState) >= 2;
            const bufferAheadSeconds = bufferedAhead(video.buffered, currentTime);
            const deadlineMs = playing ? bufferAheadSeconds / playbackRate * 1000 : null;
            return { playing, currentTime, playbackRate, bufferAheadSeconds, deadlineMs };
        } catch {
            return null;
        }
    };
}

function bufferedAhead(buffered: TimeRanges | undefined, currentTime: number): number {
    if (buffered === undefined || buffered === null) return 0;
    const length = Number(buffered.length);
    if (!Number.isFinite(length) || length <= 0) return 0;
    let bestEnd = currentTime;
    for (let i = 0; i < length; i++) {
        try {
            const start = Number(buffered.start(i));
            const end = Number(buffered.end(i));
            if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
            if (currentTime >= start - 0.001 && currentTime <= end + 0.001) {
                bestEnd = Math.max(bestEnd, end);
            }
        } catch {
            // Ignore a range the browser refuses to read.
        }
    }
    return Math.max(0, bestEnd - currentTime);
}
