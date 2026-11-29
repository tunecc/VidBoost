import type { Feature } from './Feature';
import { VideoController } from '../lib/VideoController';
import { isSiteHost } from '../lib/siteProfiles';
import { DEFAULT_SETTINGS, type BBConfig, type Settings } from '../lib/settings';

const STYLE_ID = 'vb-bb-bottom-progress-style';
const ROOT_ID = 'vb-bb-bottom-progress';
const FILL_ID = 'vb-bb-bottom-progress-fill';
const SYNC_INTERVAL_MS = 250;
const MIN_PROGRESS_HEIGHT = 1;
const MAX_PROGRESS_HEIGHT = 20;
// Only true fullscreen (real Fullscreen API). Web fullscreen ("web") keeps
// Bilibili's own 2px shadow progress bar visible, so we stay out of the way.
const FULLSCREEN_SCREEN_MODE = 'full';

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

function isTopWindow(): boolean {
    try {
        return window.top === window;
    } catch {
        return false;
    }
}

// Live streams have no meaningful playback progress; keep the feature
// restricted to VOD players (video / bangumi pages).
function isLiveHost(): boolean {
    return window.location.hostname.toLowerCase() === 'live.bilibili.com';
}

export class BilibiliBottomProgress implements Feature {
    private enabled = false;
    private config: BBConfig = {};
    private syncInterval: number | null = null;
    private unsubscribeVideo: (() => void) | null = null;
    private rootEl: HTMLDivElement | null = null;
    private fillEl: HTMLDivElement | null = null;
    private styleEl: HTMLStyleElement | null = null;

    private readonly videoController = VideoController.getInstance();

    mount() {
        if (!isSiteHost('bilibili')) return;
        if (!isTopWindow()) return;
        if (isLiveHost()) return;
        if (this.enabled) return;

        this.enabled = true;
        this.ensureStyle();
        this.ensureProgressElements();
        this.unsubscribeVideo = this.videoController.subscribe(() => {
            this.sync();
        });

        this.syncInterval = window.setInterval(() => {
            this.sync();
        }, SYNC_INTERVAL_MS);

        this.sync();
    }

    unmount() {
        if (this.syncInterval != null) {
            window.clearInterval(this.syncInterval);
            this.syncInterval = null;
        }

        this.unsubscribeVideo?.();
        this.unsubscribeVideo = null;

        this.rootEl?.remove();
        this.rootEl = null;
        this.fillEl = null;

        this.styleEl?.remove();
        this.styleEl = null;

        this.enabled = false;
    }

    updateSettings(settings: unknown) {
        const record = settings as Partial<Settings> | undefined;
        if (!record) return;

        const bbConfig = record.bb_config as BBConfig | undefined;
        if (bbConfig) {
            this.config = { ...bbConfig };
        }

        if (this.enabled) {
            this.applyProgressStyle();
            this.sync();
        }
    }

    private sync() {
        if (!this.enabled || !isSiteHost('bilibili')) return;

        const player = this.getPlayerElement();
        if (!player) {
            this.rootEl?.remove();
            return;
        }

        const root = this.ensureProgressElements();
        if (!root) return;

        if (root.parentElement !== player) {
            player.appendChild(root);
        }

        this.applyProgressStyle();

        // Show only in true fullscreen after Bilibili's own control bar
        // auto-hides, and only for videos with a finite duration (not live).
        const isFullscreen = player.dataset.screen === FULLSCREEN_SCREEN_MODE;
        const controlsHidden = player.classList.contains('bpx-state-no-cursor');
        const nativePermanentBar = Boolean(
            player.querySelector('.bpx-player-shadow-progress-area.permanent')
        );

        const video = this.videoController.video;
        const duration = video?.duration ?? 0;
        const currentTime = video?.currentTime ?? 0;
        const canRender = Number.isFinite(duration) && duration > 0 && Number.isFinite(currentTime);
        const progressPercent = canRender
            ? clamp((currentTime / duration) * 100, 0, 100)
            : 0;

        root.dataset.fullscreen = isFullscreen ? '1' : '0';
        root.dataset.controlsHidden = controlsHidden ? '1' : '0';
        root.dataset.nativePermanent = nativePermanentBar ? '1' : '0';
        root.dataset.ready = canRender ? '1' : '0';

        if (this.fillEl) {
            this.fillEl.style.width = `${progressPercent}%`;
        }
    }

    private getPlayerElement() {
        return document.querySelector<HTMLElement>('.bpx-player-container');
    }

    private applyProgressStyle() {
        if (!this.rootEl) return;

        const fallbackHeight = DEFAULT_SETTINGS.bb_config.bottomProgressHeight ?? 2;
        const requestedHeight = Number(this.config.bottomProgressHeight ?? fallbackHeight);
        const normalizedHeight = Number.isFinite(requestedHeight)
            ? clamp(requestedHeight, MIN_PROGRESS_HEIGHT, MAX_PROGRESS_HEIGHT)
            : fallbackHeight;

        this.rootEl.style.setProperty('--vb-bb-bottom-progress-height', `${normalizedHeight}px`);
    }

    private ensureProgressElements() {
        if (this.rootEl && this.fillEl) {
            return this.rootEl;
        }

        const existingRoot = document.getElementById(ROOT_ID);
        if (existingRoot instanceof HTMLDivElement) {
            this.rootEl = existingRoot;
            const existingFill = existingRoot.querySelector<HTMLDivElement>(`#${FILL_ID}`);
            this.fillEl = existingFill ?? null;
        }

        if (!this.rootEl) {
            this.rootEl = document.createElement('div');
            this.rootEl.id = ROOT_ID;
            this.rootEl.dataset.fullscreen = '0';
            this.rootEl.dataset.controlsHidden = '0';
            this.rootEl.dataset.nativePermanent = '0';
            this.rootEl.dataset.ready = '0';
            this.rootEl.setAttribute('aria-hidden', 'true');
        }

        if (!this.fillEl) {
            this.fillEl = document.createElement('div');
            this.fillEl.id = FILL_ID;
            this.rootEl.appendChild(this.fillEl);
        }

        return this.rootEl;
    }

    private ensureStyle() {
        const existingStyle = document.getElementById(STYLE_ID);
        if (existingStyle instanceof HTMLStyleElement) {
            this.styleEl = existingStyle;
            return;
        }

        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            #${ROOT_ID} {
                --vb-bb-bottom-progress-height: 2px;
                position: absolute;
                left: 0;
                right: 0;
                bottom: 0;
                height: var(--vb-bb-bottom-progress-height);
                background: rgba(255, 255, 255, 0.14);
                opacity: 0;
                overflow: hidden;
                pointer-events: none;
                z-index: 25;
                transition: opacity 0.18s ease;
            }

            .bpx-player-container[data-screen="full"] #${ROOT_ID}[data-fullscreen="1"][data-controls-hidden="1"][data-native-permanent="0"][data-ready="1"] {
                opacity: 1;
            }

            #${FILL_ID} {
                display: block;
                width: 0%;
                height: 100%;
                background: linear-gradient(90deg, #00a1d6 0%, #37b6e2 100%);
                border-top-right-radius: calc(var(--vb-bb-bottom-progress-height) / 2);
                border-bottom-right-radius: calc(var(--vb-bb-bottom-progress-height) / 2);
                transition: width 0.16s linear;
            }
        `;

        (document.head || document.documentElement).appendChild(style);
        this.styleEl = style;
    }
}
