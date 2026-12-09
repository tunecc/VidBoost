/**
 * Video Controller & Detector
 * Encapsulates the logic for finding and controlling video elements.
 * Handles Shadow DOM traversal.
 */

import { getFullscreenSelectorForHost } from './siteProfiles';
import { ObserverManager } from './ObserverManager';

export class VideoController {
    private static instance: VideoController;
    private currentVideo: HTMLVideoElement | null = null;
    private observerManager = new ObserverManager('video-controller');
    private readonly OBSERVER_SCOPE = 'scan';
    private readonly READY_OBSERVER_NAME = 'ready';
    private readonly BODY_OBSERVER_NAME = 'body';
    private readonly boundHandlePlay = this.handlePlay.bind(this);

    // Callbacks
    private onVideoFound: ((video: HTMLVideoElement) => void)[] = [];

    private constructor() {
        this.init();
    }

    public static getInstance(): VideoController {
        if (!VideoController.instance) {
            VideoController.instance = new VideoController();
        }
        return VideoController.instance;
    }

    private init() {
        if (typeof window === 'undefined') return;

        // Use capture phase playback detection to catch videos that start playing
        window.addEventListener('play', this.boundHandlePlay, { capture: true });

        // Also listen for other events that might indicate a new active video
        window.addEventListener('timeupdate', this.boundHandlePlay, { capture: true });

        this.startScanWhenReady();
    }

    private isVisibleVideo(v: HTMLVideoElement): boolean {
        const rect = v.getBoundingClientRect();
        return rect.width > 10 && rect.height > 10;
    }

    private pickBestVideo(videos: HTMLVideoElement[]): HTMLVideoElement | null {
        const visible = videos.filter(v => this.isVisibleVideo(v));
        if (visible.length === 0) return null;

        const playing = visible.filter(v => !v.paused && !v.ended);
        const pool = playing.length > 0 ? playing : visible;

        return pool.reduce((best, v) => {
            const b = best.getBoundingClientRect();
            const r = v.getBoundingClientRect();
            const bArea = b.width * b.height;
            const vArea = r.width * r.height;
            return vArea > bArea ? v : best;
        });
    }

    private startScanWhenReady() {
        if (document.body) {
            this.scan();
            return;
        }

        if (this.observerManager.has(this.OBSERVER_SCOPE, this.READY_OBSERVER_NAME)) return;
        this.observerManager.observe({
            scope: this.OBSERVER_SCOPE,
            name: this.READY_OBSERVER_NAME,
            target: document.documentElement,
            options: {
                childList: true,
                subtree: true
            },
            callback: () => {
                if (!document.body) return;
                this.observerManager.disconnect(this.OBSERVER_SCOPE, this.READY_OBSERVER_NAME);
                this.scan();
            }
        });
    }

    private collectVideosFromNode(root: Node): HTMLVideoElement[] {
        const visited = new Set<Node>();
        const out: HTMLVideoElement[] = [];
        const stack: Node[] = [root];

        while (stack.length > 0) {
            const node = stack.pop()!;
            if (visited.has(node)) continue;
            visited.add(node);

            if (node instanceof HTMLVideoElement) {
                out.push(node);
            }

            if (node instanceof Element && node.shadowRoot) {
                stack.push(node.shadowRoot);
            }

            node.childNodes.forEach((child) => stack.push(child));
        }

        return Array.from(new Set(out));
    }

    private handlePlay(e: Event) {
        const target = e.target;
        if (target instanceof HTMLVideoElement) {
            this.setVideo(target);
        }
    }

    private scan() {
        if (!document.body) return;

        const list = this.collectVideosFromNode(document.body);
        const best = this.pickBestVideo(list);
        if (best) this.setVideo(best);

        // Start observing for SPA changes or lazy loadings
        if (!this.observerManager.has(this.OBSERVER_SCOPE, this.BODY_OBSERVER_NAME)) {
            this.observerManager.observe({
                scope: this.OBSERVER_SCOPE,
                name: this.BODY_OBSERVER_NAME,
                target: document.body,
                options: {
                    childList: true,
                    subtree: true
                },
                callback: (mutations) => {
                    for (const mutation of mutations) {
                        // Check added nodes
                        for (const node of mutation.addedNodes) {
                            const candidates = this.collectVideosFromNode(node);

                            if (candidates.length > 0) {
                                const best = this.pickBestVideo(candidates);
                                if (best) this.setVideo(best);
                            }
                        }
                    }
                }
            });
        }
    }

    private setVideo(video: HTMLVideoElement) {
        if (this.currentVideo === video) return;

        // console.log('[VideoController] Target video acquired', video);
        this.currentVideo = video;

        // Notify subscribers
        this.onVideoFound.forEach(cb => cb(video));
    }

    public subscribe(callback: (video: HTMLVideoElement) => void): () => void {
        this.onVideoFound.push(callback);
        if (this.currentVideo) {
            callback(this.currentVideo);
        }
        return () => {
            this.onVideoFound = this.onVideoFound.filter(cb => cb !== callback);
        };
    }

    /**
     * Get the active video element.
     * Includes logic to recovery from stale references.
     */
    public get video(): HTMLVideoElement | null {
        // 1. If we have a video and it's connected, return it.
        if (this.currentVideo && this.currentVideo.isConnected) {
            return this.currentVideo;
        }

        // 2. If valid but not connected, try to find a new one immediately.
        // Fallback: Find the best visible video (prefer playing, then largest)
        if (!document.body) return null;
        const allVideos = this.collectVideosFromNode(document.body);
        const best = this.pickBestVideo(allVideos);
        if (best) {
            this.setVideo(best);
            return best;
        }

        // 3. No video found
        return null;
    }

    public async togglePlay(video = this.video): Promise<boolean> {
        if (!video) return false;
        if (!video.paused) {
            video.pause();
            return video.paused;
        }
        try {
            await video.play();
            return !video.paused;
        } catch {
            // A blocked or superseded play request must not announce playback.
            return false;
        }
    }

    public setSpeed(rate: number) {
        const v = this.video;
        if (!v) return;
        this.applyPlaybackRate(v, rate);
    }

    public seek(seconds: number) {
        const v = this.video;
        if (!v) return false;
        v.currentTime += seconds;
        return true;
    }

    private swallowPromise(result: void | Promise<unknown>) {
        if (result && typeof (result as Promise<unknown>).catch === 'function') {
            (result as Promise<unknown>).catch(() => {
                // Ignore expected gesture-gated or transient promise rejections.
            });
        }
    }

    public toggleFullscreen() {
        const v = this.video;
        if (!v) return;

        // 1. Try Site-Specific Controls First (Parity with original script)
        if (this.trySiteSpecificFullscreen()) return;

        // 2. Standard Logic
        if (document.fullscreenElement) {
            this.swallowPromise(document.exitFullscreen());
        } else {
            // Try container first (better UI preservation)
            const container = this.getContainer(v);
            if (container.requestFullscreen) {
                try {
                    this.swallowPromise(container.requestFullscreen());
                } catch {
                    // Ignore sync failures from unsupported or blocked fullscreen requests.
                }
            } else {
                const webkitVideo = v as HTMLVideoElement & {
                    webkitEnterFullscreen?: () => void;
                };
                if (webkitVideo.webkitEnterFullscreen) {
                    try {
                        webkitVideo.webkitEnterFullscreen();
                    } catch {
                        // Ignore legacy fullscreen errors.
                    }
                }
            }
        }
    }

    /**
     * Smart Container Detection (from original script logic-ish)
     * Finds a parent that roughly matches video aspect ratio/size to include controls.
     */
    private getContainer(player: HTMLVideoElement): HTMLElement {
        let container: HTMLElement = player;
        let parent = player.parentElement;

        // Scan up to 3 levels
        for (let i = 0; i < 3; i++) {
            if (!parent || parent.tagName === 'BODY') break;
            const pRect = parent.getBoundingClientRect();
            const vRect = player.getBoundingClientRect();

            // If parent is not drastically larger than video (e.g. wrapper), use it.
            // Original logic: width <= vRect.width * 1.5
            if (pRect.width <= vRect.width * 1.5 && pRect.height <= vRect.height * 1.5) {
                container = parent;
            }
            parent = parent.parentElement;
        }
        return container;
    }

    private trySiteSpecificFullscreen(): boolean {
        const selector = getFullscreenSelectorForHost(window.location.host);

        if (selector) {
            const btn = document.querySelector(selector) as HTMLElement;
            if (btn) {
                btn.click();
                return true;
            }
        }
        return false;
    }

    private applyPlaybackRate(video: HTMLVideoElement, rate: number) {
        try {
            video.defaultPlaybackRate = rate;
        } catch {
            // Ignore sites/browsers that reject default playback rate writes.
        }

        video.playbackRate = rate;
    }
}
