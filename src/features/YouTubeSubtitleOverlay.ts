import type { Feature } from './Feature';
import { isSiteHost } from '../lib/siteProfiles';
import { i18n, type I18nLang } from '../lib/i18n';
import {
    cloneYTSubtitleConfig,
    DEFAULT_SETTINGS,
    setSettings,
    type Settings,
    type YTSubtitleConfig,
    type YTSubtitleEffect,
    type YTSubtitleStyle
} from '../lib/settings';
import {
    runtimeSendMessage,
    storageLocalGet,
    storageLocalSet
} from '../lib/webext';
import { OSD } from '../lib/OSD';
import { VideoController } from '../lib/VideoController';
import { markInteractionRoot } from '../lib/pointerTargets';
import {
    buildSubtitleFontFaceDescriptors,
    buildSubtitleFontVariationSettings,
    buildSubtitleImportedFontFaceName,
    buildSubtitleImportedFontFamily,
    normalizeSubtitleFontWeightForCapabilities,
    resolveYTSubtitleFontFamily,
    subtitleFontBase64ToArrayBuffer,
    type SubtitleFontAssetCapabilities,
    type SubtitleFontAssetGetResponse
} from '../lib/subtitleFontAssets';
import {
    ensureYouTubeSubtitleOverlayScriptInjected,
    requestYouTubeSubtitleCapturedTimedText,
    requestYouTubeSubtitleEnsureEnabled,
    requestYouTubeSubtitlePlayerData,
    requestYouTubeSubtitleSetEnabled
} from './youtube/subtitleOverlay';
import {
    type YouTubeSubtitleAudioCaptionTrack,
    type YouTubeSubtitleCaptionTrack,
    type YouTubeSubtitlePlayerData,
    type YouTubeTimedText,
    createCometixTranslateYieldController,
    createReadFrogActivationController,
    findReadFrogTranslateButtonContainer,
    isCometixTranslatePresent,
    resolvePluginTranslateYield
} from './youtube/subtitleOverlay.shared';
import {
    NATIVE_TOGGLE_MEMORY_STORAGE_KEY,
    buildNativeToggleRestoreKey,
    isSameNativeToggleMemory,
    mergeNativeToggleMemory,
    normalizeNativeToggleChannelKey,
    normalizeNativeToggleMemory,
    resolveNativeToggleMemory,
    type NativeSubtitleToggleMemory
} from './youtube/nativeToggleMemory';
import { parseYouTubeSubtitleEvents } from './youtube/subtitle/parsers';
import { postProcessSubtitles } from './youtube/subtitle/processors/subtitle-style';
import type { SubtitleFragment } from './youtube/subtitle/utils/types';
import { buildSubtitleCatalog } from './youtube/subtitle/selector/catalog';
import { canonicalizeLanguageCode } from './youtube/subtitle/selector/language';
import {
    applySubtitleOptionTarget,
    buildSubtitleOptionKey,
    getSubtitleOptionLanguage,
    shouldKeepCurrentSubtitleOnFailure
} from './youtube/subtitle/selector/request';
import { resolveSubtitleOption } from './youtube/subtitle/selector/resolver';
import {
    SubtitleSelector,
    type SubtitleSelectorCopy
} from './youtube/subtitle/selector/SubtitleSelector';
import type {
    SubtitleCatalog,
    SubtitleLoadTrigger,
    SubtitleOption
} from './youtube/subtitle/selector/types';

type PotToken = {
    pot: string | null;
    potc: string | null;
};

type DragState = {
    startClientY: number;
    startPercent: number;
    height: number;
    anchor: 'bottom' | 'top';
};

type SubtitleEdgeRenderStyle = {
    textShadow: string;
    textStrokeWidth: string;
    textStrokeColor: string;
    paintOrder: string;
};

const OVERLAY_ROOT_ID = 'vb-yt-subtitle-overlay-root';
const NATIVE_STYLE_ID = 'vb-yt-subtitle-native-hide';
const ROUTE_POLL_MS = 400;
const TRACK_POLL_MS = 1200;
const FETCH_RETRY_DELAY_MS = 250;
const FETCH_RETRY_ATTEMPTS = 6;
const FALLBACK_NOTICE_FAILURE_THRESHOLD = 3;
// 原生字幕窗口出现实际文本 → 即时接管：防抖聚合 ASR 逐词更新，冷却避免让位/失败循环。
const CAPTION_WINDOW_DEBOUNCE_MS = 120;
const CAPTION_WINDOW_TRIGGER_COOLDOWN_MS = 2000;
// 片段缓存：切换回已渲染语言时零网络立即渲染；换视频/TTL 过期失效。
const FRAGMENT_CACHE_TTL_MS = 5 * 60 * 1000;
const FRAGMENT_CACHE_MAX_ENTRIES = 16;
// 同视频内复用最近一次 playerData，面板切换语言不再重复走 bridge 请求。
const PLAYER_DATA_REUSE_TTL_MS = 30 * 1000;
// playerData 重试与 timedtext 请求的上限：挂起不再冻结轮询与观察器。
const PLAYER_DATA_REQUEST_DEADLINE_MS = 10_000;
const TIMEDTEXT_FETCH_TIMEOUT_MS = 10_000;
// 字幕失败 OSD（保留当前字幕提示 / 回退原生提示）的停留时长（A14）。
const SUBTITLE_FAILURE_OSD_DURATION_MS = 2000;
const DRAG_HANDLE_HIDE_DELAY_MS = 300;
const MIN_POSITION_PERCENT = 4;
const MAX_POSITION_PERCENT = 72;
const BASE_FONT_SIZE_PX = 22;
const MIN_FONT_SIZE_PX = 16;
const MAX_FONT_SIZE_PX = 72;
const PLAYER_HEIGHT_BASELINE_PX = 720;
const RESPONSIVE_GROWTH_DAMPING = 0.55;
const MAX_RESPONSIVE_SCALE = 1.35;
const DEFAULT_OVERLAY_MAX_WIDTH_PX = 960;
const LARGE_PLAYER_OVERLAY_MAX_WIDTH_PX = 1120;
const FULLSCREEN_OVERLAY_MAX_WIDTH_PX = 1400;
const SUBTITLE_PADDING_Y_RATIO = 6 / BASE_FONT_SIZE_PX;
const SUBTITLE_PADDING_X_RATIO = 10 / BASE_FONT_SIZE_PX;
const BASE_HANDLE_WIDTH_PX = 36;
const BASE_HANDLE_HEIGHT_PX = 20;
const BASE_HANDLE_FONT_SIZE_PX = 14;
const MAX_HANDLE_WIDTH_PX = 44;
const MAX_HANDLE_HEIGHT_PX = 24;
const MAX_HANDLE_FONT_SIZE_PX = 16;
const HANDLE_RESPONSIVE_GROWTH_DAMPING = 0.3;
// 手势后等 YouTube 应用状态再读取；轮询重试由 TRACK_POLL_MS 兜底。
const NATIVE_TOGGLE_GESTURE_READ_DELAY_MS = 150;
const VIDEO_CHANNEL_KEY_CACHE_MAX_ENTRIES = 32;

const DEVICE_PARAM_KEYS = [
    'cbrand',
    'cbr',
    'cbrver',
    'cos',
    'cosver',
    'cplatform'
] as const;

const FIXED_TIMEDTEXT_PARAMS = {
    fmt: 'json3',
    xorb: '2',
    xobt: '3',
    xovt: '3',
    c: 'WEB',
    cplayer: 'UNIPLAYER'
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object';
}

function sleep(ms: number) {
    return new Promise<void>((resolve) => {
        window.setTimeout(resolve, ms);
    });
}

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

function parseHexColor(value: string | null | undefined) {
    const normalized = (value || '').trim();
    const match = normalized.match(/^#([0-9a-fA-F]{6})$/);
    if (!match) return null;

    const hex = match[1];
    return {
        r: Number.parseInt(hex.slice(0, 2), 16),
        g: Number.parseInt(hex.slice(2, 4), 16),
        b: Number.parseInt(hex.slice(4, 6), 16)
    };
}

function toRgbaColor(value: string | null | undefined, alpha: number, fallback: string) {
    const color = parseHexColor(value) || parseHexColor(fallback) || { r: 255, g: 255, b: 255 };
    return `rgba(${color.r}, ${color.g}, ${color.b}, ${clamp(alpha, 0, 1).toFixed(2)})`;
}

function buildSubtitleSingleEffectRenderStyle(
    effect: YTSubtitleEffect,
    responsiveScale = 1
): SubtitleEdgeRenderStyle {
    const shadowStrength = clamp(effect.strength, 0, 100) / 100;
    const effectSize = clamp(effect.size * responsiveScale, 0, 12);
    const noEdge: SubtitleEdgeRenderStyle = {
        textShadow: 'none',
        textStrokeWidth: '0px',
        textStrokeColor: 'transparent',
        paintOrder: 'normal'
    };

    switch (effect.type) {
        case 'outline': {
            if (effectSize <= 0) return noEdge;
            const strokeColor = toRgbaColor('#000000', 0.5 + shadowStrength * 0.45, '#000000');
            const haloColor = toRgbaColor('#000000', 0.12 + shadowStrength * 0.18, '#000000');
            const haloBlur = Math.max(1, effectSize * 0.9).toFixed(1);
            return {
                textShadow: `0 0 ${haloBlur}px ${haloColor}`,
                textStrokeWidth: `${effectSize}px`,
                textStrokeColor: strokeColor,
                paintOrder: 'stroke fill'
            };
        }
        case 'raised': {
            if (shadowStrength <= 0) return noEdge;
            const distance = Math.max(1, effectSize || 1);
            const softBlur = Math.max(1, distance * 1.35).toFixed(1);
            const light = `rgba(255, 255, 255, ${(0.18 + shadowStrength * 0.24).toFixed(2)})`;
            const lightSoft = `rgba(255, 255, 255, ${(0.08 + shadowStrength * 0.12).toFixed(2)})`;
            const dark = `rgba(0, 0, 0, ${(0.38 + shadowStrength * 0.32).toFixed(2)})`;
            const darkSoft = `rgba(0, 0, 0, ${(0.18 + shadowStrength * 0.16).toFixed(2)})`;
            return {
                textShadow: [
                    `${-distance}px -${distance}px 0 ${light}`,
                    `${-distance}px -${distance}px ${softBlur}px ${lightSoft}`,
                    `${distance}px ${distance}px 0 ${dark}`,
                    `${distance}px ${distance}px ${softBlur}px ${darkSoft}`
                ].join(', '),
                textStrokeWidth: '0px',
                textStrokeColor: 'transparent',
                paintOrder: 'normal'
            };
        }
        case 'depressed': {
            if (shadowStrength <= 0) return noEdge;
            const distance = Math.max(1, effectSize || 1);
            const softBlur = Math.max(1, distance * 1.35).toFixed(1);
            const light = `rgba(255, 255, 255, ${(0.14 + shadowStrength * 0.18).toFixed(2)})`;
            const lightSoft = `rgba(255, 255, 255, ${(0.06 + shadowStrength * 0.1).toFixed(2)})`;
            const dark = `rgba(0, 0, 0, ${(0.42 + shadowStrength * 0.34).toFixed(2)})`;
            const darkSoft = `rgba(0, 0, 0, ${(0.2 + shadowStrength * 0.18).toFixed(2)})`;
            return {
                textShadow: [
                    `${distance}px ${distance}px 0 ${light}`,
                    `${distance}px ${distance}px ${softBlur}px ${lightSoft}`,
                    `${-distance}px -${distance}px 0 ${dark}`,
                    `${-distance}px -${distance}px ${softBlur}px ${darkSoft}`
                ].join(', '),
                textStrokeWidth: '0px',
                textStrokeColor: 'transparent',
                paintOrder: 'normal'
            };
        }
        case 'drop-shadow':
        default: {
            if (shadowStrength <= 0) return noEdge;
            const depth = Math.max(0.5, effectSize);
            const offsetX = (depth * (0.16 + shadowStrength * 0.22)).toFixed(1);
            const offsetY = (depth * (0.5 + shadowStrength * 0.42)).toFixed(1);
            const liftBlur = (Math.max(1, depth * (0.85 + shadowStrength * 0.7))).toFixed(1);
            const spreadBlur = (Math.max(1.4, depth * (1.3 + shadowStrength * 1.1))).toFixed(1);
            const primary = `rgba(0, 0, 0, ${(0.48 + shadowStrength * 0.34).toFixed(2)})`;
            const secondary = `rgba(0, 0, 0, ${(0.22 + shadowStrength * 0.32).toFixed(2)})`;
            return {
                textShadow: `${offsetX}px ${offsetY}px ${liftBlur}px ${primary}, 0 0 ${spreadBlur}px ${secondary}`,
                textStrokeWidth: '0px',
                textStrokeColor: 'transparent',
                paintOrder: 'normal'
            };
        }
    }
}

function buildSubtitleEdgeRenderStyle(
    style: YTSubtitleStyle,
    responsiveScale = 1
): SubtitleEdgeRenderStyle {
    const textShadowParts: string[] = [];
    let textStrokeWidth = '0px';
    let textStrokeColor = 'transparent';
    let paintOrder = 'normal';

    for (const effect of style.effects) {
        const render = buildSubtitleSingleEffectRenderStyle(effect, responsiveScale);
        if (render.textShadow !== 'none') {
            textShadowParts.push(render.textShadow);
        }
        if (render.textStrokeWidth !== '0px') {
            textStrokeWidth = render.textStrokeWidth;
            textStrokeColor = render.textStrokeColor;
            paintOrder = render.paintOrder;
        }
    }

    return {
        textShadow: textShadowParts.length > 0 ? textShadowParts.join(', ') : 'none',
        textStrokeWidth,
        textStrokeColor,
        paintOrder
    };
}

function isAbortError(error: unknown) {
    return error instanceof DOMException && error.name === 'AbortError';
}

function isHttpStatusError(error: unknown, status: number) {
    return error instanceof Error && error.message === `http:${status}`;
}

function extractPotToken(
    selectedTrack: YouTubeSubtitleCaptionTrack,
    playerData: YouTubeSubtitlePlayerData
): PotToken {
    const { audioCaptionTracks, cachedTimedtextUrl } = playerData;

    if (audioCaptionTracks.length > 0) {
        let matchedTrack: YouTubeSubtitleAudioCaptionTrack | undefined = audioCaptionTracks.find(
            (track) => track.vssId === selectedTrack.vssId
        );

        if (!matchedTrack) {
            matchedTrack = audioCaptionTracks.find((track) =>
                track.languageCode === selectedTrack.languageCode
                && track.kind === selectedTrack.kind
            );
        }

        if (!matchedTrack) {
            matchedTrack = audioCaptionTracks.find(
                (track) => track.languageCode === selectedTrack.languageCode
            );
        }

        if (!matchedTrack) {
            matchedTrack = audioCaptionTracks[0];
        }

        if (matchedTrack?.url) {
            try {
                const url = new URL(matchedTrack.url);
                const pot = url.searchParams.get('pot');
                const potc = url.searchParams.get('potc');
                if (pot) {
                    return { pot, potc };
                }
            } catch {
                // ignore invalid urls
            }
        }
    }

    if (cachedTimedtextUrl) {
        try {
            const url = new URL(cachedTimedtextUrl);
            const pot = url.searchParams.get('pot');
            const potc = url.searchParams.get('potc');
            if (pot) {
                return { pot, potc };
            }
        } catch {
            // ignore invalid urls
        }
    }

    return { pot: null, potc: null };
}

function buildSubtitleUrl(
    option: SubtitleOption,
    playerData: YouTubeSubtitlePlayerData,
    potToken: PotToken
) {
    const url = new URL(option.sourceTrack.baseUrl);

    Object.entries(FIXED_TIMEDTEXT_PARAMS).forEach(([key, value]) => {
        url.searchParams.set(key, value);
    });

    if (playerData.device) {
        const deviceParams = new URLSearchParams(playerData.device);
        DEVICE_PARAM_KEYS.forEach((key) => {
            const value = deviceParams.get(key);
            if (value) {
                url.searchParams.set(key, value);
            }
        });
    }

    if (playerData.cver) {
        url.searchParams.set('cver', playerData.cver);
    }

    if (potToken.pot) {
        url.searchParams.set('pot', potToken.pot);
    }

    if (potToken.potc) {
        url.searchParams.set('potc', potToken.potc);
    }

    return applySubtitleOptionTarget(url, option).toString();
}

async function fetchTimedTextEvents(url: string, signal: AbortSignal) {
    const controller = new AbortController();
    let timedOut = false;
    const onOuterAbort = () => controller.abort();
    if (signal.aborted) {
        controller.abort();
    } else {
        signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    const timer = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, TIMEDTEXT_FETCH_TIMEOUT_MS);

    try {
        const response = await fetch(url, {
            signal: controller.signal,
            credentials: 'same-origin'
        });

        if (!response.ok) {
            throw new Error(`http:${response.status}`);
        }

        const payload = await response.json() as { events?: unknown };
        if (!isRecord(payload) || !Array.isArray(payload.events)) {
            return [];
        }

        return payload.events as YouTubeTimedText[];
    } catch (error) {
        // 超时不是调用方的主动中止：转成可计数的失败，走既有失败阈值/回退路径。
        if (timedOut) throw new Error('timedtext-timeout');
        throw error;
    } finally {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', onOuterAbort);
    }
}

export class YouTubeSubtitleOverlay implements Feature {
    private enabled = false;
    private config: YTSubtitleConfig = cloneYTSubtitleConfig(DEFAULT_SETTINGS.yt_subtitle);
    private language: I18nLang = DEFAULT_SETTINGS.language;

    private readonly videoCtrl = VideoController.getInstance();
    private readonly osd = OSD.getInstance();

    private syncTimer: number | null = null;
    private routePollTimer: number | null = null;
    private trackPollTimer: number | null = null;
    private rafId: number | null = null;
    private loadAbortController: AbortController | null = null;
    private loadSerial = 0;

    private currentVideoId = '';
    private currentOptionKey = '';
    private currentFragments: SubtitleFragment[] = [];
    private currentIndex = -1;
    private subtitleCatalog: SubtitleCatalog | null = null;
    private activeOption: SubtitleOption | null = null;
    private subtitleSelector: SubtitleSelector | null = null;
    private routeKey = '';
    private lastFallbackNoticeKey = '';
    private lastNativeToggleRestoreKey = '';
    private nativeToggleGestureSequence = 0;
    private nativeToggleMemoryWriteQueue: Promise<void> = Promise.resolve();
    private readonly videoChannelKeys = new Map<string, string | null>();
    private loadFailureVideoId = '';
    private consecutiveLoadFailures = 0;
    private subtitleUnavailableVideoId = '';
    private catalogVideoId = '';
    private catalogRequestInFlight = false;
    private readonly readFrogActivation = createReadFrogActivationController();
    private readonly cometixYield = createCometixTranslateYieldController({
        ensureNativeCaptions: () => requestYouTubeSubtitleEnsureEnabled().then(() => {}),
        onFallback: (key) => this.fallbackFromCometixYield(key)
    });
    /** 已让位给 Cometix 但未确认接管的 key，不再重试，避免让位/回退循环。 */
    private readonly cometixYieldFailedKeys = new Set<string>();
    private manualNativeToggleOnVideoId = '';
    /** 本视频内发生过用户手势：恢复不再回写记忆，避免和刚记录的状态互相拉扯。 */
    private nativeToggleTouchedVideoId = '';

    private captionWindowObserver: MutationObserver | null = null;
    private captionWindowObserved: HTMLElement | null = null;
    private captionWindowDebounceTimer: number | null = null;
    private lastCaptionWindowTriggerAt = 0;
    private fragmentCache = new Map<string, { fragments: SubtitleFragment[]; at: number }>();
    private lastPlayerData: YouTubeSubtitlePlayerData | null = null;
    private lastPlayerDataAt = 0;
    private cacheVideoId = '';
    private prefetchAbortController: AbortController | null = null;

    private boundVideo: HTMLVideoElement | null = null;
    private unsubscribeVideo: (() => void) | null = null;

    private overlayRoot: HTMLDivElement | null = null;
    private overlayPositioner: HTMLDivElement | null = null;
    private overlayBox: HTMLDivElement | null = null;
    private overlayText: HTMLDivElement | null = null;
    private dragHandle: HTMLButtonElement | null = null;
    private nativeHidden = false;
    private nativeSubtitleButtonObserver: MutationObserver | null = null;
    private lastNativeSubtitleButtonState: boolean | null = null;
    private observedPlayer: HTMLElement | null = null;
    private playerResizeObserver: ResizeObserver | null = null;
    private playerResizeRaf: number | null = null;

    private dragState: DragState | null = null;
    private dragHandleHovered = false;
    private dragHandleHideTimer: number | null = null;
    private readonly importedFontLoadCache = new Map<string, Promise<boolean>>();
    private readonly importedFontFailureCache = new Set<string>();
    private readonly importedFontCapabilities = new Map<string, SubtitleFontAssetCapabilities | null>();

    private readonly handleNavigationStart = () => {
        this.nativeToggleGestureSequence += 1;
        this.unbindNativeSubtitleButtonObserver();
        this.abortPendingLoad();
        this.stopRenderer();
        this.subtitleSelector?.detach();
        this.subtitleCatalog = null;
        this.activeOption = null;
        this.catalogVideoId = '';
        this.manualNativeToggleOnVideoId = '';
        this.nativeToggleTouchedVideoId = '';
        // 失败集合随导航失效：离开页面后同一视频同一字幕轨应能重新尝试让位（决策 D8）。
        this.cometixYield.reset();
        this.cometixYieldFailedKeys.clear();
        this.clearSubtitleState();
        this.renderSubtitleText('');
        this.setNativeSubtitlesHidden(false);
        this.lastNativeToggleRestoreKey = '';
    };

    private readonly handleNavigationFinish = () => {
        this.scheduleSync(250);
    };

    /** 只有真实用户手势才触发记忆写入：C 快捷键。 */
    private readonly handleNativeSubtitleGestureKeydown = (event: KeyboardEvent) => {
        if (!event.isTrusted) return;
        if (event.key.toLowerCase() !== 'c' || event.repeat) return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (
            !(event.target instanceof Element)
            || event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']")
        ) {
            return;
        }
        this.captureNativeToggleGesture();
    };

    /** 真实用户手势：CC 按钮或播放器设置里的字幕轨单选菜单。 */
    private readonly handleNativeSubtitleGestureClick = (event: MouseEvent) => {
        if (!event.isTrusted) return;
        if (!(event.target instanceof Element)) return;
        if (!event.target.closest('#movie_player .ytp-subtitles-button, #movie_player .ytp-settings-menu [role="menuitemradio"]')) {
            return;
        }
        this.captureNativeToggleGesture();
    };

    private readonly handleVideoMutation = () => {
        this.renderAtCurrentTime(true);
        if (this.boundVideo && !this.boundVideo.paused) {
            this.startRenderer();
        }
    };

    private readonly handleVideoPlay = () => {
        this.renderAtCurrentTime(true);
        this.startRenderer();
    };

    private readonly handleVideoPause = () => {
        this.renderAtCurrentTime(true);
        this.stopRenderer();
    };

    private readonly handlePlayerResize = () => {
        if (this.playerResizeRaf != null) return;

        this.playerResizeRaf = window.requestAnimationFrame(() => {
            this.playerResizeRaf = null;
            this.applyOverlayLayout();
            this.applyOverlayStyles();
            this.syncDragHandleVisibility();
        });
    };

    private readonly handleDragMove = (event: MouseEvent) => {
        if (!this.dragState) return;

        const { startClientY, startPercent, height, anchor } = this.dragState;
        const deltaY = event.clientY - startClientY;
        const deltaPercent = (deltaY / Math.max(1, height)) * 100;
        const nextPercent = clamp(
            anchor === 'bottom' ? startPercent - deltaPercent : startPercent + deltaPercent,
            MIN_POSITION_PERCENT,
            MAX_POSITION_PERCENT
        );

        this.config = cloneYTSubtitleConfig({
            ...this.config,
            position: {
                ...this.config.position,
                percent: nextPercent
            }
        });
        this.applyOverlayPosition();
    };

    private readonly handleDragEnd = () => {
        if (!this.dragState) return;
        this.dragState = null;
        window.removeEventListener('mousemove', this.handleDragMove, true);
        window.removeEventListener('mouseup', this.handleDragEnd, true);
        if (this.dragHandleHovered) {
            this.syncDragHandleVisibility();
        } else {
            this.scheduleDragHandleHide();
        }
        void setSettings({
            yt_subtitle: cloneYTSubtitleConfig(this.config)
        });
    };

    private clearDragHandleHideTimer() {
        if (this.dragHandleHideTimer === null) return;

        window.clearTimeout(this.dragHandleHideTimer);
        this.dragHandleHideTimer = null;
    }

    private scheduleDragHandleHide() {
        if (this.dragState) return;

        this.clearDragHandleHideTimer();
        this.dragHandleHideTimer = window.setTimeout(() => {
            this.dragHandleHideTimer = null;
            this.dragHandleHovered = false;
            this.syncDragHandleVisibility();
        }, DRAG_HANDLE_HIDE_DELAY_MS);
    }

    private readonly handleDragHandleHoverEnter = () => {
        this.clearDragHandleHideTimer();
        this.dragHandleHovered = true;
        this.syncDragHandleVisibility();
    };

    private readonly handleDragHandleHoverLeave = (event: MouseEvent) => {
        const nextTarget = event.relatedTarget;
        if (
            nextTarget instanceof Node
            && (this.overlayBox?.contains(nextTarget) || this.dragHandle?.contains(nextTarget))
        ) {
            return;
        }

        this.dragHandleHovered = false;
        if (this.dragState) {
            this.syncDragHandleVisibility();
            return;
        }
        this.scheduleDragHandleHide();
    };

    mount() {
        if (!isSiteHost('youtube')) return;
        if (this.enabled) return;

        this.enabled = true;
        this.routeKey = this.getRouteKey();
        this.ensureSubtitleSelector();

        this.unsubscribeVideo = this.videoCtrl.subscribe(() => {
            if (!this.enabled) return;
            this.rebindVideo(this.youtubeMainVideo());
            this.scheduleSync(150);
        });

        window.addEventListener('popstate', this.handleNavigationFinish);
        document.addEventListener('yt-navigate-start', this.handleNavigationStart, true);
        document.addEventListener('yt-navigate-finish', this.handleNavigationFinish, true);
        document.addEventListener('keydown', this.handleNativeSubtitleGestureKeydown, true);
        document.addEventListener('click', this.handleNativeSubtitleGestureClick, true);

        this.routePollTimer = window.setInterval(() => {
            const nextRouteKey = this.getRouteKey();
            if (nextRouteKey === this.routeKey) return;
            this.routeKey = nextRouteKey;
            this.handleNavigationStart();
            this.scheduleSync(0);
        }, ROUTE_POLL_MS);

        this.trackPollTimer = window.setInterval(() => {
            void this.pollTrackChange();
        }, TRACK_POLL_MS);

        this.preloadCurrentImportedFont();
        this.scheduleSync(0);
    }

    unmount() {
        this.enabled = false;
        this.readFrogActivation.reset();
        this.cometixYield.reset();
        this.cometixYieldFailedKeys.clear();

        if (this.syncTimer != null) {
            window.clearTimeout(this.syncTimer);
            this.syncTimer = null;
        }
        if (this.routePollTimer != null) {
            window.clearInterval(this.routePollTimer);
            this.routePollTimer = null;
        }
        if (this.trackPollTimer != null) {
            window.clearInterval(this.trackPollTimer);
            this.trackPollTimer = null;
        }

        window.removeEventListener('popstate', this.handleNavigationFinish);
        document.removeEventListener('yt-navigate-start', this.handleNavigationStart, true);
        document.removeEventListener('yt-navigate-finish', this.handleNavigationFinish, true);
        document.removeEventListener('keydown', this.handleNativeSubtitleGestureKeydown, true);
        document.removeEventListener('click', this.handleNativeSubtitleGestureClick, true);

        this.nativeToggleGestureSequence += 1;

        this.unbindNativeSubtitleButtonObserver();
        this.unbindCaptionWindowObserver();
        this.unbindPlayerResizeObserver();
        this.prefetchAbortController?.abort();
        this.prefetchAbortController = null;
        this.fragmentCache.clear();
        this.lastPlayerData = null;
        this.lastPlayerDataAt = 0;
        this.cacheVideoId = '';
        this.videoChannelKeys.clear();
        this.abortPendingLoad();
        this.stopRenderer();
        this.rebindVideo(null);
        this.unsubscribeVideo?.();
        this.unsubscribeVideo = null;
        this.destroyOverlay();
        this.subtitleSelector?.destroy();
        this.subtitleSelector = null;
        this.subtitleCatalog = null;
        this.setNativeSubtitlesHidden(false);
        this.clearSubtitleState();
        this.loadSerial += 1;
        this.lastFallbackNoticeKey = '';
        this.loadFailureVideoId = '';
        this.consecutiveLoadFailures = 0;
        this.subtitleUnavailableVideoId = '';
        this.catalogVideoId = '';
        this.manualNativeToggleOnVideoId = '';
        this.nativeToggleTouchedVideoId = '';
        this.nativeToggleGestureSequence += 1;
        this.routeKey = '';
    }

    updateSettings(settings: unknown) {
        const record = settings as Partial<Settings> | undefined;
        if (!record) return;
        let shouldSync = false;

        if (record.yt_subtitle) {
            const nextConfig = cloneYTSubtitleConfig(record.yt_subtitle);
            shouldSync = JSON.stringify(nextConfig) !== JSON.stringify(this.config);
            this.config = nextConfig;
        }

        if (typeof record.language === 'string') {
            shouldSync = shouldSync || record.language !== this.language;
            this.language = record.language;
        }

        this.applyOverlayStyles();
        this.applyOverlayPosition();
        this.syncSubtitleSelectorView();

        if (this.enabled) {
            this.preloadCurrentImportedFont();
            if (shouldSync) this.scheduleSync(0);
        }
    }

    private scheduleSync(delay: number) {
        if (!this.enabled || !isSiteHost('youtube')) return;

        if (this.syncTimer != null) {
            window.clearTimeout(this.syncTimer);
        }

        this.syncTimer = window.setTimeout(() => {
            this.syncTimer = null;
            this.syncCurrentPage();
        }, delay);
    }

    private syncCurrentPage() {
        if (!this.enabled || !isSiteHost('youtube')) return;

        this.resetCachesForVideo(this.getCurrentUrlVideoId());

        if (!this.isSupportedPage()) {
            this.handleNavigationStart();
            return;
        }

        ensureYouTubeSubtitleOverlayScriptInjected();
        this.rebindVideo(this.youtubeMainVideo());
        this.bindNativeSubtitleButtonObserver();
        this.ensureCaptionWindowObserver();

        void this.restoreNativeToggleForCurrentPage();

        if (!this.shouldRenderOverlay()) {
            this.subtitleSelector?.detach();
            this.subtitleCatalog = null;
            this.catalogVideoId = '';
            this.manualNativeToggleOnVideoId = '';
            this.abortPendingLoad();
            this.stopRenderer();
            this.clearSubtitleState();
            this.renderSubtitleText('');
            this.destroyOverlay();
            this.setNativeSubtitlesHidden(false);
            return;
        }

        if (this.shouldPauseForNativeToggleOff()) {
            this.enterIdleSelectorState();
            return;
        }

        // 目录未取到的加载窗口内也先挂出按钮，控件栏还没就绪时由下面的重试再挂。
        this.syncSubtitleSelectorView();

        if (!this.ensureOverlayMounted()) {
            this.scheduleSync(250);
            return;
        }

        this.applyOverlayStyles();
        this.applyOverlayPosition();
        void this.loadSubtitlesForCurrentPage();
    }

    private ensureSubtitleSelector(): SubtitleSelector {
        if (!this.subtitleSelector) {
            this.subtitleSelector = new SubtitleSelector((languageCode) => {
                void this.handleSubtitleLanguageSelection(languageCode);
            });
        }
        return this.subtitleSelector;
    }

    private getSubtitleSelectorCopy(): SubtitleSelectorCopy {
        return {
            buttonLabel: i18n('yt_subtitle_selector', this.language),
            searchPlaceholder: i18n('yt_subtitle_search_language', this.language),
            providedHeading: i18n('yt_subtitle_group_provided', this.language),
            translatedHeading: i18n('yt_subtitle_group_translated', this.language),
            authorBadge: i18n('yt_subtitle_badge_author', this.language),
            asrBadge: i18n('yt_subtitle_badge_asr', this.language),
            translatedBadge: i18n('yt_subtitle_badge_translated', this.language),
            preferredBadge: i18n('yt_subtitle_badge_preferred', this.language),
            emptyMessage: i18n('yt_subtitle_empty_catalog', this.language)
        };
    }

    private syncSubtitleSelectorView() {
        if (!this.enabled || !this.shouldRenderOverlay() || !this.isSupportedPage()) {
            this.subtitleSelector?.detach();
            return;
        }

        const selector = this.ensureSubtitleSelector();
        selector.update({
            groups: this.subtitleCatalog?.menuGroups ?? { provided: [], translated: [] },
            activeOptionId: this.activeOption?.id || '',
            activeLanguageCode: this.activeOption?.targetLanguageCode || '',
            preferredLanguageCode: this.config.preferredLanguageCode,
            copy: this.getSubtitleSelectorCopy()
        });
        this.ensureSubtitleSelectorMounted();
    }

    private ensureSubtitleSelectorMounted() {
        try {
            return this.subtitleSelector?.ensureMounted() ?? false;
        } catch (error) {
            this.subtitleSelector?.detach();
            console.warn('[VidBoost] Failed to mount the YouTube subtitle selector.', error);
            return false;
        }
    }

    /**
     * 功能已开启但当前不渲染字幕（跟随原生 CC 关闭）时的常驻态：按钮保持可见并置灰，
     * 同时取一次语言目录，让用户可以直接从 VidBoost 面板选语言开启字幕。
     */
    private enterIdleSelectorState() {
        this.pauseOverlayForNativeToggleOff();
        this.syncSubtitleSelectorView();
        void this.loadCatalogWithoutRendering();
    }

    private async loadCatalogWithoutRendering() {
        if (!this.enabled || !this.shouldRenderOverlay() || !this.isSupportedPage()) return;
        if (this.loadAbortController || this.catalogRequestInFlight) return;

        const expectedVideoId = this.getCurrentUrlVideoId();
        if (!expectedVideoId || this.catalogVideoId === expectedVideoId) return;

        this.catalogRequestInFlight = true;
        try {
            const response = await requestYouTubeSubtitlePlayerData(expectedVideoId);
            if (!response?.success || !response.data) return;
            if (!this.enabled || !this.shouldRenderOverlay() || !this.isSupportedPage()) return;
            if (this.getCurrentUrlVideoId() !== expectedVideoId) return;

            this.catalogVideoId = expectedVideoId;
            this.rememberPlayerData(response.data);
            this.subtitleCatalog = buildSubtitleCatalog(response.data);
            this.syncSubtitleSelectorView();
            // 置灰待机状态下也预取 preferred 轨道：用户从面板选择时命中缓存即时渲染。
            this.maybePrefetchPreferred(response.data, '');
        } finally {
            this.catalogRequestInFlight = false;
        }
    }

    private resolvePlayerSubtitleState(playerData: YouTubeSubtitlePlayerData) {
        const catalog = buildSubtitleCatalog(playerData);
        const option = resolveSubtitleOption(
            catalog,
            this.config.preferredLanguageCode,
            playerData.selectedTrack
        );
        this.subtitleCatalog = catalog;
        this.rememberPlayerData(playerData);
        this.syncSubtitleSelectorView();
        return option;
    }

    private async handleSubtitleLanguageSelection(languageCode: string) {
        const normalized = canonicalizeLanguageCode(languageCode);
        if (!normalized) return;

        const expectedVideoId = this.getCurrentUrlVideoId();
        this.config = cloneYTSubtitleConfig({
            ...this.config,
            preferredLanguageCode: normalized
        });
        this.syncSubtitleSelectorView();
        void setSettings({ yt_subtitle: cloneYTSubtitleConfig(this.config) });
        await this.enableNativeToggleIfPaused();
        await this.recordNativeToggleOnFromPanel(expectedVideoId);
        await this.loadSubtitlesForCurrentPage(undefined, 'user-selection');
    }

    /**
     * 从面板主动选择语言即表示要开启字幕：先把 YouTube 原生 CC 置为开启，
     * 否则 loadSubtitlesForCurrentPage 会立刻回到「跟随原生开关关闭」的暂停分支。
     */
    private async enableNativeToggleIfPaused() {
        if (!this.shouldRenderOverlay() || !this.shouldPauseForNativeToggleOff()) return;

        const expectedVideoId = this.getCurrentUrlVideoId();
        if (!expectedVideoId) return;

        await requestYouTubeSubtitleEnsureEnabled();
        // 只豁免「用户真正打开成功的那个视频」：await 期间可能已导航，且 YouTube 菜单打开时强制开启会失败。
        if (this.getCurrentUrlVideoId() !== expectedVideoId) return;
        if (this.readNativeSubtitleButtonState() !== true) return;
        this.manualNativeToggleOnVideoId = expectedVideoId;
    }

    /**
     * 从 VidBoost 面板选择语言等同用户主动开启字幕：按当前范围记录为开启（决策 D3）。
     * 频道模式需要频道键，缺失时补取一次播放器数据。
     */
    private async recordNativeToggleOnFromPanel(expectedVideoId: string) {
        if (!expectedVideoId || !this.shouldRememberNativeToggle()) return;
        if (this.getCurrentUrlVideoId() !== expectedVideoId) return;
        if (this.readNativeSubtitleButtonState() !== true) return;

        let channelKey = this.resolveNativeToggleChannelKeyForVideo(expectedVideoId);
        if (!channelKey) {
            const response = await requestYouTubeSubtitlePlayerData(expectedVideoId);
            if (!response?.success || !response.data || response.data.videoId !== expectedVideoId) return;
            channelKey = normalizeNativeToggleChannelKey(response.data.channelKey);
            this.cacheVideoChannelKey(expectedVideoId, channelKey);
        }

        this.nativeToggleGestureSequence += 1;
        this.nativeToggleTouchedVideoId = expectedVideoId;
        await this.queueNativeToggleMemoryWrite(channelKey, true);
    }

    private handleSubtitleLoadFailure(
        expectedVideoId: string,
        trigger: SubtitleLoadTrigger,
        failedOption: SubtitleOption | null,
        failureDetail?: unknown
    ) {
        const reasonText = this.subtitleFailureReasonText(failureDetail);
        if (shouldKeepCurrentSubtitleOnFailure(
            trigger,
            this.currentVideoId,
            expectedVideoId,
            this.currentFragments.length > 0
        )) {
            const template = i18n('yt_subtitle_language_load_failed_reason', this.language);
            const language = failedOption?.label || failedOption?.targetLanguageCode || '';
            this.osd.show(
                template.replace('{language}', language).replace('{reason}', reasonText),
                this.youtubeMainVideo() || undefined,
                SUBTITLE_FAILURE_OSD_DURATION_MS
            );
            this.setNativeSubtitlesHidden(true);
            this.syncSubtitleSelectorView();
            return;
        }

        // Current video already has a working overlay — don't falsely report
        // a failure and replace it with native subtitles.
        if (this.currentVideoId === expectedVideoId && this.currentFragments.length > 0) {
            return;
        }

        if (this.loadFailureVideoId !== expectedVideoId) {
            this.loadFailureVideoId = expectedVideoId;
            this.consecutiveLoadFailures = 0;
        }
        this.consecutiveLoadFailures += 1;
        if (this.consecutiveLoadFailures < FALLBACK_NOTICE_FAILURE_THRESHOLD) {
            this.scheduleSync(FETCH_RETRY_DELAY_MS);
            return;
        }

        this.fallbackToNative(true, reasonText);
    }

    /**
     * 把加载失败的具体 error 映射为本地化原因文案（A13）：
     * 网络类错误来自 fetchTimedTextEvents（http:403 / timedtext-timeout / http:<status>），
     * 流程类失败由调用方传入哨兵标记（player-data-unavailable / no-subtitle-track / empty-subtitle-data）。
     */
    private subtitleFailureReasonText(failureDetail: unknown): string {
        if (failureDetail instanceof Error) {
            const message = failureDetail.message;
            if (message === 'http:403') {
                return i18n('yt_subtitle_fail_reason_http_403', this.language);
            }
            if (message === 'timedtext-timeout') {
                return i18n('yt_subtitle_fail_reason_timeout', this.language);
            }
            if (message === 'player-data-unavailable') {
                return i18n('yt_subtitle_fail_reason_player_data', this.language);
            }
            if (message === 'no-subtitle-track') {
                return i18n('yt_subtitle_fail_reason_no_track', this.language);
            }
            if (message === 'empty-subtitle-data') {
                return i18n('yt_subtitle_fail_reason_empty', this.language);
            }
            if (message.startsWith('http:')) {
                return i18n('yt_subtitle_fail_reason_http', this.language)
                    .replace('{status}', message.slice('http:'.length));
            }
        }
        return i18n('yt_subtitle_fail_reason_unknown', this.language);
    }

    private async loadSubtitlesForCurrentPage(
        preloadedData?: YouTubeSubtitlePlayerData,
        trigger: SubtitleLoadTrigger = 'sync',
        bypassNativeTogglePause = false
    ) {
        const expectedVideoId = this.getCurrentUrlVideoId();
        if (!expectedVideoId || !this.enabled || !this.isSupportedPage()) return;
        if (!this.shouldRenderOverlay()) {
            this.subtitleSelector?.detach();
            return;
        }

        if (this.shouldPauseForNativeToggleOff() && !bypassNativeTogglePause) {
            this.enterIdleSelectorState();
            return;
        }

        // 无字幕视频缓存：已标记为无字幕的视频，sync 提前返回，不重复请求。
        // 原生字幕窗口实际渲染时由观察器先失效缓存再触发接管（见 handleCaptionWindowActivity）。
        if (this.subtitleUnavailableVideoId === expectedVideoId) {
            this.syncSubtitleSelectorView();
            return;
        }

        const video = this.youtubeMainVideo();
        if (!video) {
            this.scheduleSync(250);
            return;
        }
        this.rebindVideo(video);

        const loadId = ++this.loadSerial;
        this.abortPendingLoad();
        const abortController = new AbortController();
        this.loadAbortController = abortController;
        let failedOption: SubtitleOption | null = null;

        try {
            let playerData: YouTubeSubtitlePlayerData | null = preloadedData ?? null;
            if ((!playerData || playerData.videoId !== expectedVideoId)
                && this.lastPlayerData
                && this.lastPlayerData.videoId === expectedVideoId
                && Date.now() - this.lastPlayerDataAt <= PLAYER_DATA_REUSE_TTL_MS
            ) {
                // 面板切换语言等重复加载：同视频内复用最近一次 playerData，不再走 bridge。
                playerData = this.lastPlayerData;
            }
            if (!playerData || playerData.videoId !== expectedVideoId) {
                playerData = await this.requestPlayerDataWithRetries(expectedVideoId, abortController.signal);
            }

            if (!this.isLoadActive(loadId, abortController)) {
                return;
            }
            if (!playerData) {
                this.handleSubtitleLoadFailure(expectedVideoId, trigger, null, new Error('player-data-unavailable'));
                return;
            }

            const missingSelection = !playerData.selectedTrack.languageCode && !playerData.selectedTrack.vssId;
            const nativeToggleOn = this.readNativeSubtitleButtonState() === true;
            if (
                missingSelection
                && playerData.captionTracks.length > 0
                && (!this.shouldFollowNativeToggle() || nativeToggleOn)
            ) {
                const ensuredData = await this.ensureSubtitlesEnabled(expectedVideoId, abortController.signal);
                if (ensuredData) {
                    playerData = ensuredData;
                }
            }

            let option = this.resolvePlayerSubtitleState(playerData);
            failedOption = option;
            if (!option) {
                if (
                    trigger === 'sync'
                    && playerData.captionTracks.length === 0
                    && this.subtitleUnavailableVideoId !== expectedVideoId
                ) {
                    this.markSubtitleUnavailable(expectedVideoId);
                }
                this.handleSubtitleLoadFailure(expectedVideoId, trigger, null, new Error('no-subtitle-track'));
                return;
            }

            // 兼容插件翻译：Read Frog 在场优先让位并自动开启其翻译；
            // 否则 Cometix Translate 在场则让位并验证接管；两者皆缺席回落 IT 无条件让位
            if (this.yieldToPluginTranslateIfApplicable(option, playerData.videoId)) {
                return;
            }

            const loaded = await this.fetchOptionWithFallback(option, playerData, abortController.signal);
            if (!this.isLoadActive(loadId, abortController)) {
                return;
            }

            option = loaded.option;
            failedOption = option;
            playerData = loaded.playerData;

            if (loaded.fragments.length === 0) {
                this.handleSubtitleLoadFailure(expectedVideoId, trigger, option, new Error('empty-subtitle-data'));
                return;
            }

            if (!await this.ensureCurrentImportedFontReady(loadId, abortController)) {
                return;
            }

            this.currentVideoId = playerData.videoId;
            this.currentOptionKey = buildSubtitleOptionKey(playerData.videoId, option);
            this.currentFragments = loaded.fragments;
            this.consecutiveLoadFailures = 0;
            this.loadFailureVideoId = expectedVideoId;
            this.currentIndex = -1;
            this.activeOption = option;

            this.ensureOverlayMounted();
            this.setNativeSubtitlesHidden(true);
            this.syncSubtitleSelectorView();
            this.renderAtCurrentTime(true);
            this.startRenderer();
            this.ensureCaptionWindowObserver();
            this.maybePrefetchPreferred(playerData, this.currentOptionKey);
        } catch (error) {
            if (isAbortError(error)) return;
            this.handleSubtitleLoadFailure(expectedVideoId, trigger, failedOption, error);
        } finally {
            if (this.loadAbortController === abortController) {
                this.loadAbortController = null;
            }
        }
    }

    private async fetchOptionWithFallback(
        option: SubtitleOption,
        playerData: YouTubeSubtitlePlayerData,
        signal: AbortSignal
    ) {
        try {
            return {
                option,
                playerData,
                fragments: await this.fetchOptionFragments(option, playerData, signal)
            };
        } catch (error) {
            if (!isHttpStatusError(error, 403)) {
                throw error;
            }

            const nativeToggleOn = this.readNativeSubtitleButtonState() === true;
            if (this.shouldFollowNativeToggle() && !nativeToggleOn) {
                throw error;
            }

            const ensuredData = await this.ensureSubtitlesEnabled(playerData.videoId, signal);
            if (!ensuredData) {
                throw error;
            }

            const refreshedCatalog = buildSubtitleCatalog(ensuredData);
            const ensuredOption = resolveSubtitleOption(
                refreshedCatalog,
                option.targetLanguageCode,
                ensuredData.selectedTrack
            );
            this.subtitleCatalog = refreshedCatalog;
            this.syncSubtitleSelectorView();
            if (!ensuredOption) {
                throw error;
            }

            return {
                option: ensuredOption,
                playerData: ensuredData,
                fragments: await this.fetchOptionFragments(ensuredOption, ensuredData, signal)
            };
        }
    }

    private async fetchOptionFragments(
        option: SubtitleOption,
        playerData: YouTubeSubtitlePlayerData,
        signal: AbortSignal
    ) {
        const optionKey = buildSubtitleOptionKey(playerData.videoId, option);
        const cached = this.fragmentCache.get(optionKey);
        if (cached) {
            if (Date.now() - cached.at <= FRAGMENT_CACHE_TTL_MS) {
                return cached.fragments;
            }
            this.fragmentCache.delete(optionKey);
        }

        const events = await this.loadTimedTextEvents(option, playerData, signal);
        const language = getSubtitleOptionLanguage(option) || 'en';
        const fragments = parseYouTubeSubtitleEvents(events, language);

        // Shape-based post-process (author + ASR share the same gate):
        // polished phrase tracks pass through; only fragmented cues refine.
        const processed = postProcessSubtitles(fragments, language);
        this.fragmentCache.set(optionKey, { fragments: processed, at: Date.now() });
        this.pruneFragmentCache(playerData.videoId);
        return processed;
    }

    private async loadTimedTextEvents(
        option: SubtitleOption,
        playerData: YouTubeSubtitlePlayerData,
        signal: AbortSignal
    ) {
        // 原生字幕渲染时播放器已请求过 timedtext：优先复用页面脚本捕获的响应体，零网络。
        const captured = await this.requestCapturedEvents(option, playerData, signal);
        if (captured) return captured;

        const url = buildSubtitleUrl(
            option,
            playerData,
            extractPotToken(option.sourceTrack, playerData)
        );
        return await fetchTimedTextEvents(url, signal);
    }

    private async requestCapturedEvents(
        option: SubtitleOption,
        playerData: YouTubeSubtitlePlayerData,
        signal: AbortSignal
    ) {
        if (signal.aborted) return null;

        try {
            const response = await requestYouTubeSubtitleCapturedTimedText(playerData.videoId, {
                languageCode: option.sourceTrack.languageCode,
                kind: option.sourceTrack.kind,
                translationLanguageCode: option.kind === 'translated'
                    ? option.translationLanguageCode
                    : undefined
            });
            if (response?.success && Array.isArray(response.events) && response.events.length > 0) {
                return response.events;
            }
        } catch {
            // 捕获查询失败不影响既有网络路径。
        }
        return null;
    }

    private pruneFragmentCache(videoId: string) {
        for (const key of this.fragmentCache.keys()) {
            if (!key.startsWith(`${videoId}:`)) {
                this.fragmentCache.delete(key);
            }
        }
        while (this.fragmentCache.size > FRAGMENT_CACHE_MAX_ENTRIES) {
            const oldest = this.fragmentCache.keys().next();
            if (oldest.done) return;
            this.fragmentCache.delete(oldest.value);
        }
    }

    private async requestPlayerDataWithRetries(expectedVideoId: string, signal: AbortSignal) {
        // 总期限兜底：bridge 单次挂起不再累积成数十秒的检测冻结。
        const deadline = Date.now() + PLAYER_DATA_REQUEST_DEADLINE_MS;
        for (let attempt = 0; attempt < FETCH_RETRY_ATTEMPTS; attempt += 1) {
            if (signal.aborted) return null;

            const remaining = deadline - Date.now();
            if (remaining <= 0) return null;

            const response = await requestYouTubeSubtitlePlayerData(
                expectedVideoId,
                Math.min(6000, remaining)
            );
            if (response?.success && response.data?.videoId === expectedVideoId) {
                this.rememberPlayerData(response.data);
                return response.data;
            }

            await sleep(FETCH_RETRY_DELAY_MS);
        }

        return null;
    }

    private async ensureSubtitlesEnabled(expectedVideoId: string, signal: AbortSignal) {
        if (signal.aborted) return null;

        await requestYouTubeSubtitleEnsureEnabled();
        return await this.requestPlayerDataWithRetries(expectedVideoId, signal);
    }

    private async pollTrackChange() {
        if (!this.enabled || !this.isSupportedPage()) return;
        if (this.loadAbortController) return;

        this.resetCachesForVideo(this.getCurrentUrlVideoId());
        this.bindNativeSubtitleButtonObserver();
        this.ensureCaptionWindowObserver();
        void this.restoreNativeToggleForCurrentPage();

        if (!this.shouldRenderOverlay()) {
            this.subtitleSelector?.detach();
            return;
        }

        if (this.shouldPauseForNativeToggleOff()) {
            this.enterIdleSelectorState();
            return;
        }

        const expectedVideoId = this.getCurrentUrlVideoId();
        if (!expectedVideoId) return;

        // 无字幕视频缓存：已标记为无字幕的视频，poll 提前返回，不重复请求。
        if (this.subtitleUnavailableVideoId === expectedVideoId) {
            this.syncSubtitleSelectorView();
            return;
        }

        const response = await requestYouTubeSubtitlePlayerData(expectedVideoId);
        if (!response?.success || !response.data) return;

        const option = this.resolvePlayerSubtitleState(response.data);
        // 兼容插件翻译：Read Frog 在场优先让位并自动开启其翻译；
        // 否则 Cometix Translate 在场则让位并验证接管；两者皆缺席回落 IT 无条件让位
        if (option && this.yieldToPluginTranslateIfApplicable(option, response.data.videoId)) {
            return;
        }

        this.ensureOverlayMounted();
        this.applyOverlayPosition();
        this.ensureSubtitleSelectorMounted();

        const nextOptionKey = option
            ? buildSubtitleOptionKey(response.data.videoId, option)
            : '';

        if (
            response.data.videoId !== this.currentVideoId
            || nextOptionKey !== this.currentOptionKey
            || this.currentFragments.length === 0
        ) {
            void this.loadSubtitlesForCurrentPage(response.data);
        }
    }

    private startRenderer() {
        if (this.rafId != null) return;
        if (!this.boundVideo || this.boundVideo.paused || this.boundVideo.ended) return;

        const tick = () => {
            this.rafId = null;
            if (!this.enabled || !this.isSupportedPage()) return;

            this.renderAtCurrentTime();
            if (this.boundVideo && !this.boundVideo.paused && !this.boundVideo.ended) {
                this.rafId = window.requestAnimationFrame(tick);
            }
        };

        this.rafId = window.requestAnimationFrame(tick);
    }

    private stopRenderer() {
        if (this.rafId == null) return;
        window.cancelAnimationFrame(this.rafId);
        this.rafId = null;
    }

    private renderAtCurrentTime(force = false) {
        if (!this.overlayText) return;
        if (!this.boundVideo || this.currentFragments.length === 0) {
            this.renderSubtitleText('');
            return;
        }

        const timeMs = this.boundVideo.currentTime * 1000;
        const nextIndex = this.resolveSubtitleIndexAt(timeMs);
        if (!force && nextIndex === this.currentIndex) return;

        this.currentIndex = nextIndex;
        const nextText = nextIndex >= 0 ? this.currentFragments[nextIndex].text : '';
        this.renderSubtitleText(nextText);
    }

    private resolveSubtitleIndexAt(timeMs: number) {
        const current = this.currentFragments[this.currentIndex];
        if (current && current.start <= timeMs && current.end > timeMs) {
            return this.currentIndex;
        }

        const next = this.currentFragments[this.currentIndex + 1];
        if (next && next.start <= timeMs && next.end > timeMs) {
            return this.currentIndex + 1;
        }

        const previous = this.currentFragments[this.currentIndex - 1];
        if (previous && previous.start <= timeMs && previous.end > timeMs) {
            return this.currentIndex - 1;
        }

        let left = 0;
        let right = this.currentFragments.length - 1;

        while (left <= right) {
            const middle = Math.floor((left + right) / 2);
            const fragment = this.currentFragments[middle];

            if (fragment.start <= timeMs && fragment.end > timeMs) {
                return middle;
            }

            if (fragment.start > timeMs) {
                right = middle - 1;
            } else {
                left = middle + 1;
            }
        }

        return -1;
    }

    private renderSubtitleText(text: string) {
        if (!this.overlayBox || !this.overlayText || !this.dragHandle) return;

        const shouldShow = Boolean(text.trim());
        this.overlayBox.style.display = shouldShow ? 'block' : 'none';
        this.dragHandle.style.display = shouldShow ? 'inline-flex' : 'none';
        if (!shouldShow) {
            this.clearDragHandleHideTimer();
            this.dragHandleHovered = false;
        }
        this.syncDragHandleVisibility();

        if (this.overlayText.textContent !== text) {
            this.overlayText.textContent = text;
        }
    }

    private syncDragHandleVisibility() {
        if (!this.dragHandle || !this.overlayBox) return;

        const subtitleVisible = this.overlayBox.style.display !== 'none';
        const shouldShowHandle = subtitleVisible && (this.dragHandleHovered || Boolean(this.dragState));

        this.dragHandle.style.opacity = shouldShowHandle ? '1' : '0';
        this.dragHandle.style.visibility = shouldShowHandle ? 'visible' : 'hidden';
        this.dragHandle.style.pointerEvents = shouldShowHandle ? 'auto' : 'none';
        this.dragHandle.style.transform = shouldShowHandle ? 'translateY(0)' : 'translateY(2px)';
    }

    private ensureOverlayMounted() {
        const player = this.playerRoot();
        if (!player) return null;

        if (window.getComputedStyle(player).position === 'static') {
            player.style.position = 'relative';
        }

        this.bindPlayerResizeObserver(player);

        if (this.overlayRoot?.parentElement === player) {
            return this.overlayRoot;
        }

        this.destroyOverlay();

        const root = document.createElement('div');
        root.id = OVERLAY_ROOT_ID;
        root.dataset.vbYtSubtitleOverlay = '';
        root.style.cssText = `
            position: absolute;
            inset: 0;
            pointer-events: none;
            z-index: 9998;
            overflow: hidden;
        `;

        const positioner = document.createElement('div');
        positioner.style.cssText = `
            position: absolute;
            left: 50%;
            transform: translateX(-50%);
            width: min(86%, ${DEFAULT_OVERLAY_MAX_WIDTH_PX}px);
            display: flex;
            justify-content: center;
            pointer-events: none;
        `;

        const hoverZone = document.createElement('div');
        hoverZone.style.cssText = `
            display: flex;
            flex-direction: column;
            align-items: center;
            width: fit-content;
            max-width: 100%;
            row-gap: 4px;
            pointer-events: auto;
        `;
        hoverZone.addEventListener('mouseenter', this.handleDragHandleHoverEnter);
        hoverZone.addEventListener('mouseleave', this.handleDragHandleHoverLeave);

        const handle = document.createElement('button');
        handle.type = 'button';
        handle.dataset.vbYtSubtitleDragHandle = '';
        handle.setAttribute('aria-label', 'Drag subtitle position');
        handle.textContent = '⋯';
        handle.style.cssText = `
            display: none;
            align-items: center;
            justify-content: center;
            width: 36px;
            height: 20px;
            border: 0;
            border-radius: 999px;
            background: rgba(0, 0, 0, 0.72);
            color: rgba(255, 255, 255, 0.92);
            font-size: 14px;
            line-height: 1;
            cursor: grab;
            pointer-events: none;
            user-select: none;
            opacity: 0;
            visibility: hidden;
            transform: translateY(2px);
            transition: opacity 0.2s ease, transform 0.2s ease, visibility 0.2s step-end;
            box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
            z-index: 1;
        `;
        handle.addEventListener('mousedown', (event) => this.handleDragStart(event));

        const box = document.createElement('div');
        box.style.cssText = `
            display: none;
            max-width: 100%;
            padding: 6px 10px;
            border-radius: 10px;
            pointer-events: auto;
            user-select: text;
            cursor: text;
            box-sizing: border-box;
            text-align: center;
            white-space: pre-wrap;
            word-break: break-word;
        `;
        box.dir = 'auto';

        const text = document.createElement('div');
        text.style.cssText = `
            white-space: pre-wrap;
            word-break: break-word;
        `;

        box.appendChild(text);
        hoverZone.appendChild(handle);
        hoverZone.appendChild(box);
        positioner.appendChild(hoverZone);
        root.appendChild(positioner);
        player.appendChild(root);

        markInteractionRoot(hoverZone);
        this.overlayRoot = root;
        this.overlayPositioner = positioner;
        this.overlayBox = box;
        this.overlayText = text;
        this.dragHandle = handle;
        this.applyOverlayLayout();
        this.applyOverlayStyles();
        this.applyOverlayPosition();
        this.renderSubtitleText('');
        return root;
    }

    private destroyOverlay() {
        if (this.dragState) {
            this.handleDragEnd();
        }

        this.unbindPlayerResizeObserver();
        this.clearDragHandleHideTimer();
        this.overlayRoot?.remove();
        this.overlayRoot = null;
        this.overlayPositioner = null;
        this.overlayBox = null;
        this.overlayText = null;
        this.dragHandle = null;
    }

    private async ensureImportedFontLoaded(fontId: string, options?: { cacheFailure?: boolean }) {
        const normalizedId = fontId.trim();
        if (!normalizedId || this.importedFontFailureCache.has(normalizedId)) {
            return false;
        }

        const cacheFailure = options?.cacheFailure !== false;

        const faceName = buildSubtitleImportedFontFaceName(normalizedId);
        if (!faceName || typeof FontFace !== 'function' || !document.fonts) {
            return false;
        }

        let loadPromise = this.importedFontLoadCache.get(normalizedId);
        if (!loadPromise) {
            loadPromise = runtimeSendMessage<SubtitleFontAssetGetResponse>({
                type: 'VB_YT_SUBTITLE_FONT_GET',
                fontId: normalizedId
            }).then(async (response) => {
                if (!response?.ok) {
                    throw new Error(response?.error || 'font_unavailable');
                }

                this.importedFontCapabilities.set(normalizedId, response.font.capabilities ?? null);
                const fontBuffer = subtitleFontBase64ToArrayBuffer(response.font.bufferBase64);
                const descriptors = buildSubtitleFontFaceDescriptors(response.font.capabilities);
                const face = descriptors
                    ? new FontFace(faceName, fontBuffer, descriptors)
                    : new FontFace(faceName, fontBuffer);
                await face.load();
                document.fonts.add(face);
                return true;
            }).catch(() => {
                this.importedFontCapabilities.delete(normalizedId);
                return false;
            });

            this.importedFontLoadCache.set(normalizedId, loadPromise);
        }

        const loaded = await loadPromise;
        if (!loaded) {
            this.importedFontLoadCache.delete(normalizedId);
            if (cacheFailure) {
                this.importedFontFailureCache.add(normalizedId);
            }
            return false;
        }
        if (
            this.overlayBox
            && this.config.style.fontFamilyPreset === 'imported'
            && this.config.style.importedFontId === normalizedId
        ) {
            this.overlayBox.style.fontFamily = buildSubtitleImportedFontFamily(normalizedId);
        }
        return true;
    }

    private preloadCurrentImportedFont() {
        const style = this.config.style;
        if (style.fontFamilyPreset !== 'imported' || !style.importedFontId) return;

        const currentFontId = style.importedFontId;
        void this.ensureImportedFontLoaded(currentFontId, { cacheFailure: false }).then((loaded) => {
            if (!loaded) return;
            if (this.config.style.fontFamilyPreset !== 'imported') return;
            if (this.config.style.importedFontId !== currentFontId) return;

            this.applyOverlayStyles();
            this.renderAtCurrentTime(true);
        });
    }

    private async ensureCurrentImportedFontReady(loadId: number, controller: AbortController) {
        const style = this.config.style;
        if (style.fontFamilyPreset !== 'imported' || !style.importedFontId) {
            return this.isLoadActive(loadId, controller);
        }

        await this.ensureImportedFontLoaded(style.importedFontId);
        if (!this.isLoadActive(loadId, controller)) {
            return false;
        }

        // Imported font capabilities may change font weight/variation settings after the face is ready.
        this.applyOverlayStyles();
        return true;
    }

    private applyOverlayStyles() {
        if (!this.overlayBox || !this.overlayText || !this.dragHandle) return;

        const style = this.config.style;
        const responsiveScale = this.resolveResponsiveScale();
        const edgeRender = buildSubtitleEdgeRenderStyle(style, responsiveScale);
        const fontScale = Math.max(40, style.fontScale);
        const fontSize = clamp(
            Math.round((BASE_FONT_SIZE_PX * fontScale * responsiveScale) / 100),
            MIN_FONT_SIZE_PX,
            MAX_FONT_SIZE_PX
        );
        const handleScale = 1 + (responsiveScale - 1) * HANDLE_RESPONSIVE_GROWTH_DAMPING;
        const paddingY = Math.max(6, Math.round(fontSize * SUBTITLE_PADDING_Y_RATIO));
        const paddingX = Math.max(10, Math.round(fontSize * SUBTITLE_PADDING_X_RATIO));
        const borderRadius = Math.round(clamp(style.borderRadius, 0, 20) * responsiveScale);
        const blurRadius = Math.max(2, Math.round(2 * responsiveScale));
        const handleWidth = clamp(
            Math.round(BASE_HANDLE_WIDTH_PX * handleScale),
            BASE_HANDLE_WIDTH_PX,
            MAX_HANDLE_WIDTH_PX
        );
        const handleHeight = clamp(
            Math.round(BASE_HANDLE_HEIGHT_PX * handleScale),
            BASE_HANDLE_HEIGHT_PX,
            MAX_HANDLE_HEIGHT_PX
        );
        const handleFontSize = clamp(
            Math.round(BASE_HANDLE_FONT_SIZE_PX * handleScale),
            BASE_HANDLE_FONT_SIZE_PX,
            MAX_HANDLE_FONT_SIZE_PX
        );
        const importedFontCapabilities = style.fontFamilyPreset === 'imported' && style.importedFontId
            ? this.importedFontCapabilities.get(style.importedFontId) ?? null
            : null;
        const fontWeight = importedFontCapabilities
            ? normalizeSubtitleFontWeightForCapabilities(style.fontWeight, importedFontCapabilities)
            : clamp(style.fontWeight, 100, 900);
        const textOpacity = clamp(style.textOpacity, 0, 100) / 100;
        const backgroundOpacity = clamp(style.backgroundOpacity, 0, 100) / 100;
        const fontFamily = resolveYTSubtitleFontFamily(style);

        this.overlayBox.style.background = toRgbaColor(
            style.backgroundColor,
            backgroundOpacity,
            DEFAULT_SETTINGS.yt_subtitle.style.backgroundColor
        );
        this.overlayBox.style.padding = `${paddingY}px ${paddingX}px`;
        this.overlayBox.style.fontSize = `${fontSize}px`;
        this.overlayBox.style.fontFamily = fontFamily;
        this.overlayBox.style.lineHeight = '1.35';
        this.overlayBox.style.borderRadius = `${borderRadius}px`;
        this.overlayBox.style.backdropFilter = backgroundOpacity > 0 ? `blur(${blurRadius}px)` : 'none';
        this.overlayText.style.color = toRgbaColor(
            style.color,
            textOpacity,
            DEFAULT_SETTINGS.yt_subtitle.style.color
        );
        this.overlayText.style.textShadow = edgeRender.textShadow;
        this.overlayText.style.setProperty('-webkit-text-stroke-width', edgeRender.textStrokeWidth);
        this.overlayText.style.setProperty('-webkit-text-stroke-color', edgeRender.textStrokeColor);
        this.overlayText.style.setProperty('paint-order', edgeRender.paintOrder);
        this.overlayText.style.fontWeight = `${fontWeight}`;
        this.overlayText.style.fontVariationSettings = buildSubtitleFontVariationSettings(
            importedFontCapabilities,
            fontWeight
        );
        this.overlayText.style.fontVariantCaps =
            style.fontFamilyPreset === 'small-caps' ? 'small-caps' : 'normal';
        this.overlayText.style.letterSpacing =
            style.fontFamilyPreset === 'small-caps' ? '0.04em' : 'normal';
        this.dragHandle.style.background = `rgba(0, 0, 0, ${Math.max(0.52, backgroundOpacity).toFixed(2)})`;
        this.dragHandle.style.width = `${handleWidth}px`;
        this.dragHandle.style.height = `${handleHeight}px`;
        this.dragHandle.style.fontSize = `${handleFontSize}px`;

        if (style.fontFamilyPreset === 'imported' && style.importedFontId) {
            void this.ensureImportedFontLoaded(style.importedFontId, { cacheFailure: false });
        }
    }

    private applyOverlayLayout() {
        if (!this.overlayPositioner) return;

        const player = this.overlayRoot?.parentElement instanceof HTMLElement
            ? this.overlayRoot.parentElement
            : this.playerRoot();
        const playerWidth = player?.getBoundingClientRect().width ?? 0;
        const isFullscreen = document.fullscreenElement === player;

        let maxWidth = DEFAULT_OVERLAY_MAX_WIDTH_PX;
        if (playerWidth >= 1400) {
            maxWidth = isFullscreen ? FULLSCREEN_OVERLAY_MAX_WIDTH_PX : LARGE_PLAYER_OVERLAY_MAX_WIDTH_PX;
        } else if (playerWidth >= 1100) {
            maxWidth = LARGE_PLAYER_OVERLAY_MAX_WIDTH_PX;
        }

        this.overlayPositioner.style.width = `min(86%, ${maxWidth}px)`;
    }

    private applyOverlayPosition() {
        if (!this.overlayPositioner) return;

        const percent = clamp(this.config.position.percent, MIN_POSITION_PERCENT, MAX_POSITION_PERCENT);
        if (this.config.position.anchor === 'top') {
            this.overlayPositioner.style.top = `${percent}%`;
            this.overlayPositioner.style.bottom = '';
        } else {
            this.overlayPositioner.style.bottom = `${percent}%`;
            this.overlayPositioner.style.top = '';
        }
    }

    private resolveResponsivePlayerMetrics() {
        const player = this.overlayRoot?.parentElement instanceof HTMLElement
            ? this.overlayRoot.parentElement
            : this.playerRoot();
        const rect = player?.getBoundingClientRect();
        return {
            player,
            width: rect?.width ?? 0,
            height: rect?.height ?? 0
        };
    }

    private setNativeSubtitlesHidden(hidden: boolean) {
        const style = document.getElementById(NATIVE_STYLE_ID);
        if (hidden && !style) {
            const el = document.createElement('style');
            el.id = NATIVE_STYLE_ID;
            el.textContent = `
                .ytp-caption-window-container,
                .ytp-caption-window-container * {
                    display: none !important;
                    opacity: 0 !important;
                    visibility: hidden !important;
                }
                #immersive-translate-caption-window {
                    display: none !important;
                    opacity: 0 !important;
                    visibility: hidden !important;
                }
            `;
            document.head.appendChild(el);
        } else if (!hidden && style) {
            style.remove();
        }
        this.nativeHidden = hidden;
    }

    private shouldFollowNativeToggle() {
        return this.config.followNativeToggle === true;
    }

    private shouldRenderOverlay() {
        return this.config.enabled === true;
    }

    /**
     * 「插件翻译兼容」单一开关的统一让位决策：
     * 开关开启 + 非中文时，Read Frog 在场 → 让位 Read Frog 并自动开启其翻译；
     * 否则 Cometix Translate 在场 → 让位 Cometix 并验证其接管（未接管则回退自渲染）；
     * 两者皆不在场 → 回落 IT 无条件让位。让位返回 true（调用方中止后续加载）。
     */
    private yieldToPluginTranslateIfApplicable(option: SubtitleOption, videoId: string): boolean {
        const decision = resolvePluginTranslateYield(getSubtitleOptionLanguage(option), {
            enabled: this.config.compatibleWithPluginTranslate === true,
            readFrogPresent: findReadFrogTranslateButtonContainer() !== null,
            cometixPresent: isCometixTranslatePresent()
        });
        if (decision === 'read-frog') {
            this.yieldToReadFrog(buildSubtitleOptionKey(videoId, option));
            return true;
        }
        if (decision === 'cometix-translate') {
            return this.yieldToCometixTranslate(buildSubtitleOptionKey(videoId, option));
        }
        if (decision === 'immersive-translate') {
            this.showNativeSubtitlesForImmersiveTranslate();
            return true;
        }
        return false;
    }

    /**
     * 停止 VidBoost 字幕渲染并恢复原生字幕显示（让位给外部翻译插件）。
     */
    private stopRenderingAndRestoreNativeSubtitles() {
        this.abortPendingLoad();
        this.stopRenderer();
        this.clearSubtitleState();
        this.renderSubtitleText('');
        this.destroyOverlay();
        this.setNativeSubtitlesHidden(false);
    }

    /**
     * 停止 VidBoost 字幕渲染并恢复原生字幕显示，让 IT 渲染翻译结果。
     */
    private showNativeSubtitlesForImmersiveTranslate() {
        this.stopRenderingAndRestoreNativeSubtitles();
    }

    /**
     * 停止 VidBoost 字幕渲染并恢复原生字幕显示，让 Read Frog 渲染翻译结果；
     * 并按 key（videoId + optionKey）受控触发其翻译开关（有界等待 / 验证 / 去重）。
     */
    private yieldToReadFrog(optionKey: string) {
        this.stopRenderingAndRestoreNativeSubtitles();
        this.readFrogActivation.activate(optionKey);
    }

    /**
     * 停止 VidBoost 字幕渲染并恢复原生字幕显示，让 Cometix Translate 渲染翻译结果。
     * 返回 false 表示该 key 上次让位未确认接管，本次不再让位（调用方继续自渲染）。
     */
    private yieldToCometixTranslate(optionKey: string): boolean {
        if (this.cometixYieldFailedKeys.has(optionKey)) return false;
        this.stopRenderingAndRestoreNativeSubtitles();
        this.cometixYield.activate(optionKey);
        return true;
    }

    /**
     * Cometix 让位后在等待上限内未接管：记入失败集合并重新加载，恢复 VidBoost 自渲染。
     * 同一 key 不再尝试让位，避免让位/回退循环。
     */
    private fallbackFromCometixYield(optionKey: string) {
        this.cometixYieldFailedKeys.add(optionKey);
        this.scheduleSync(0);
    }

    private shouldRememberNativeToggle() {
        return this.config.rememberNativeToggle === true;
    }

    private findNativeSubtitleButton() {
        return document.querySelector<HTMLElement>('.ytp-subtitles-button');
    }

    private readNativeSubtitleButtonState(): boolean | null {
        const button = this.findNativeSubtitleButton();
        if (!button) return null;
        return button.getAttribute('aria-pressed') === 'true';
    }

    /** 手势发生时锁定视频、频道与切换前状态；延迟到 YouTube 应用状态后再读取真实开关。 */
    private captureNativeToggleGesture() {
        if (!this.shouldRememberNativeToggle()) return;
        if (!this.isSupportedPage()) return;

        const player = this.playerRoot();
        if (!player || player.classList.contains('ad-showing')) return;
        const wasEnabled = this.readNativeSubtitleButtonState();
        if (wasEnabled === null) return;

        const videoId = this.getCurrentUrlVideoId();
        if (!videoId) return;

        const channelKey = this.resolveNativeToggleChannelKeyForVideo(videoId);
        this.nativeToggleTouchedVideoId = videoId;
        const sequence = ++this.nativeToggleGestureSequence;
        window.setTimeout(() => {
            void this.recordNativeToggleGesture(videoId, channelKey, wasEnabled, sequence);
        }, NATIVE_TOGGLE_GESTURE_READ_DELAY_MS);
    }

    private async recordNativeToggleGesture(
        videoId: string,
        lockedChannelKey: string | null,
        wasEnabled: boolean,
        sequence: number
    ) {
        if (sequence !== this.nativeToggleGestureSequence) return;
        if (!this.shouldRememberNativeToggle()) return;
        if (this.getCurrentUrlVideoId() !== videoId) return;

        const response = await requestYouTubeSubtitlePlayerData(videoId);
        if (sequence !== this.nativeToggleGestureSequence) return;
        if (!response?.success || !response.data || response.data.videoId !== videoId) return;
        if (response.data.adShowing) return;
        if (this.getCurrentUrlVideoId() !== videoId) return;

        const enabled = response.data.subtitlesEnabled;
        if (typeof enabled !== 'boolean') return;
        // 手势没有真正改变状态（菜单被忽略、快捷键无效等）时不写记忆。
        if (enabled === wasEnabled) return;

        const channelKey = normalizeNativeToggleChannelKey(response.data.channelKey) ?? lockedChannelKey;
        this.cacheVideoChannelKey(videoId, channelKey);
        await this.queueNativeToggleMemoryWrite(channelKey, enabled);
    }

    /**
     * 串行化读改写，避免连续手势与面板选择互相覆盖；
     * 写入只落当前范围（频道或全局），不改另一侧记录（决策 D2）。
     */
    private queueNativeToggleMemoryWrite(channelKey: string | null, enabled: boolean): Promise<void> {
        const task = this.nativeToggleMemoryWriteQueue.then(async () => {
            if (!this.shouldRememberNativeToggle()) return;

            const scope = {
                byChannel: this.config.rememberNativeToggleByChannel === true,
                channelKey
            };
            const current = await this.readNativeToggleMemory();
            const next = mergeNativeToggleMemory(current, scope, enabled);
            if (isSameNativeToggleMemory(current, next)) return;
            await storageLocalSet({ [NATIVE_TOGGLE_MEMORY_STORAGE_KEY]: next });
        });
        this.nativeToggleMemoryWriteQueue = task.catch((error) => {
            // 写入失败不阻塞交互；保留旧记忆，等下次手势再写。
            console.warn('[VidBoost] Failed to persist YouTube subtitle toggle memory.', error);
        });
        return this.nativeToggleMemoryWriteQueue;
    }

    private async readNativeToggleMemory(): Promise<NativeSubtitleToggleMemory> {
        const result = await storageLocalGet<Record<string, unknown>>(NATIVE_TOGGLE_MEMORY_STORAGE_KEY);
        return normalizeNativeToggleMemory(result[NATIVE_TOGGLE_MEMORY_STORAGE_KEY]);
    }

    private async resolveRememberedNativeToggle(channelKey: string | null) {
        if (!this.shouldRememberNativeToggle()) return null;

        try {
            const memory = await this.readNativeToggleMemory();
            return resolveNativeToggleMemory(memory, {
                byChannel: this.config.rememberNativeToggleByChannel === true,
                channelKey
            });
        } catch {
            return null;
        }
    }

    private cacheVideoChannelKey(videoId: string, channelKey: string | null) {
        this.videoChannelKeys.set(videoId, channelKey);
        while (this.videoChannelKeys.size > VIDEO_CHANNEL_KEY_CACHE_MAX_ENTRIES) {
            const oldest = this.videoChannelKeys.keys().next();
            if (oldest.done) return;
            this.videoChannelKeys.delete(oldest.value);
        }
    }

    private resolveNativeToggleChannelKeyForVideo(videoId: string): string | null {
        if (this.lastPlayerData?.videoId === videoId) {
            return normalizeNativeToggleChannelKey(this.lastPlayerData.channelKey);
        }
        return this.videoChannelKeys.get(videoId) ?? null;
    }

    private async restoreNativeToggleForCurrentPage() {
        if (!this.shouldRememberNativeToggle()) return;
        if (!this.isSupportedPage()) return;

        const expectedVideoId = this.getCurrentUrlVideoId();
        if (!expectedVideoId) return;
        // 用户刚在本视频操作过字幕开关（面板或原生手势），不要用记忆里的状态盖回去。
        if (this.manualNativeToggleOnVideoId === expectedVideoId) return;
        if (this.nativeToggleTouchedVideoId === expectedVideoId) return;

        const response = await requestYouTubeSubtitlePlayerData(expectedVideoId);
        if (!response?.success || !response.data || response.data.videoId !== expectedVideoId) return;

        // 两次 await 期间可能已 SPA 跳转（导航会清掉本视频豁免），写回前复查地址与豁免。
        if (this.getCurrentUrlVideoId() !== expectedVideoId) return;
        if (this.manualNativeToggleOnVideoId === expectedVideoId) return;
        if (this.nativeToggleTouchedVideoId === expectedVideoId) return;
        // 广告期间 YouTube 接管 CC 状态：跳过，下轮轮询再试（决策 D4）。
        if (response.data.adShowing) return;

        const channelKey = normalizeNativeToggleChannelKey(response.data.channelKey);
        this.cacheVideoChannelKey(expectedVideoId, channelKey);

        const byChannel = this.config.rememberNativeToggleByChannel === true;
        const restoreKey = buildNativeToggleRestoreKey({
            videoId: expectedVideoId,
            byChannel,
            channelKey
        });
        if (restoreKey === this.lastNativeToggleRestoreKey) return;

        const remembered = await this.resolveRememberedNativeToggle(channelKey);
        if (remembered === null) return;
        if (this.getCurrentUrlVideoId() !== expectedVideoId) return;
        if (this.manualNativeToggleOnVideoId === expectedVideoId) return;
        if (this.nativeToggleTouchedVideoId === expectedVideoId) return;

        // 优先 isSubtitlesOn（页面脚本已折算），回退 aria-pressed；都不可用时下轮重试。
        const current = typeof response.data.subtitlesEnabled === 'boolean'
            ? response.data.subtitlesEnabled
            : this.readNativeSubtitleButtonState();
        if (current === null) return;
        if (current === remembered) {
            this.lastNativeToggleRestoreKey = restoreKey;
            return;
        }

        const setResult = await requestYouTubeSubtitleSetEnabled(remembered);
        if (!setResult?.success) return;

        this.lastNativeToggleRestoreKey = restoreKey;
        this.lastNativeSubtitleButtonState = setResult.enabled;
        if (setResult.enabled === false && this.shouldRenderOverlay() && this.shouldFollowNativeToggle()) {
            this.pauseOverlayForNativeToggleOff();
        } else if (setResult.enabled === true && this.shouldRenderOverlay()) {
            this.scheduleSync(0);
        }
    }

    private shouldPauseForNativeToggleOff() {
        if (!this.shouldFollowNativeToggle()) return false;
        return this.readNativeSubtitleButtonState() === false;
    }

    private pauseOverlayForNativeToggleOff() {
        this.abortPendingLoad();
        this.stopRenderer();
        this.clearSubtitleState();
        this.renderSubtitleText('');
        this.setNativeSubtitlesHidden(false);
    }

    private bindNativeSubtitleButtonObserver() {
        this.unbindNativeSubtitleButtonObserver();

        const button = this.findNativeSubtitleButton();
        if (!button) {
            this.lastNativeSubtitleButtonState = null;
            return;
        }

        this.lastNativeSubtitleButtonState = this.readNativeSubtitleButtonState();

        this.nativeSubtitleButtonObserver = new MutationObserver(() => {
            this.handleNativeSubtitleButtonStateChange();
        });

        this.nativeSubtitleButtonObserver.observe(button, {
            attributes: true,
            attributeFilter: ['aria-pressed']
        });
    }

    private unbindNativeSubtitleButtonObserver() {
        this.nativeSubtitleButtonObserver?.disconnect();
        this.nativeSubtitleButtonObserver = null;
    }

    private bindPlayerResizeObserver(player: HTMLElement | null) {
        if (this.observedPlayer === player) return;

        this.unbindPlayerResizeObserver();
        if (!player || typeof ResizeObserver !== 'function') return;

        this.playerResizeObserver = new ResizeObserver(() => {
            this.handlePlayerResize();
        });
        this.playerResizeObserver.observe(player);
        this.observedPlayer = player;
    }

    private unbindPlayerResizeObserver() {
        this.playerResizeObserver?.disconnect();
        this.playerResizeObserver = null;
        this.observedPlayer = null;
        if (this.playerResizeRaf != null) {
            window.cancelAnimationFrame(this.playerResizeRaf);
            this.playerResizeRaf = null;
        }
    }

    private handleNativeSubtitleButtonStateChange() {
        const nextState = this.readNativeSubtitleButtonState();
        if (nextState === this.lastNativeSubtitleButtonState) return;
        this.lastNativeSubtitleButtonState = nextState;

        // aria-pressed 的自动变化（广告、切轨、扩展自身操作）不写记忆：
        // 只记录可信用户手势（见 captureNativeToggleGesture）。

        if (!this.shouldRenderOverlay() || !this.shouldFollowNativeToggle()) return;

        if (nextState === false) {
            this.pauseOverlayForNativeToggleOff();
            return;
        }

        if (nextState === true) {
            this.scheduleSync(0);
        }
    }

    private handleDragStart(event: MouseEvent) {
        if (!this.overlayPositioner) return;

        const player = this.playerRoot();
        if (!player) return;

        event.preventDefault();
        this.clearDragHandleHideTimer();
        const rect = player.getBoundingClientRect();
        this.dragState = {
            startClientY: event.clientY,
            startPercent: clamp(this.config.position.percent, MIN_POSITION_PERCENT, MAX_POSITION_PERCENT),
            height: rect.height,
            anchor: this.config.position.anchor
        };
        this.syncDragHandleVisibility();

        window.addEventListener('mousemove', this.handleDragMove, true);
        window.addEventListener('mouseup', this.handleDragEnd, true);
    }

    private rebindVideo(video: HTMLVideoElement | null) {
        if (this.boundVideo === video) return;

        if (this.boundVideo) {
            this.boundVideo.removeEventListener('play', this.handleVideoPlay);
            this.boundVideo.removeEventListener('pause', this.handleVideoPause);
            this.boundVideo.removeEventListener('seeking', this.handleVideoMutation);
            this.boundVideo.removeEventListener('seeked', this.handleVideoMutation);
            this.boundVideo.removeEventListener('ratechange', this.handleVideoMutation);
            this.boundVideo.removeEventListener('timeupdate', this.handleVideoMutation);
        }

        this.boundVideo = video;
        if (!this.boundVideo) return;

        this.boundVideo.addEventListener('play', this.handleVideoPlay);
        this.boundVideo.addEventListener('pause', this.handleVideoPause);
        this.boundVideo.addEventListener('seeking', this.handleVideoMutation);
        this.boundVideo.addEventListener('seeked', this.handleVideoMutation);
        this.boundVideo.addEventListener('ratechange', this.handleVideoMutation);
        this.boundVideo.addEventListener('timeupdate', this.handleVideoMutation);
    }

    private isLoadActive(loadId: number, controller: AbortController) {
        return this.enabled && this.loadSerial === loadId && this.loadAbortController === controller && !controller.signal.aborted;
    }

    private abortPendingLoad() {
        this.loadAbortController?.abort();
        this.loadAbortController = null;
    }

    private fallbackToNative(showNotice: boolean, reasonText?: string) {
        this.stopRenderer();
        this.clearSubtitleState();
        this.renderSubtitleText('');
        this.setNativeSubtitlesHidden(false);

        if (!showNotice) return;

        const noticeKey = `${this.getRouteKey()}|${this.getCurrentUrlVideoId()}`;
        if (noticeKey === this.lastFallbackNoticeKey) return;

        this.lastFallbackNoticeKey = noticeKey;
        const reason = reasonText || i18n('yt_subtitle_fail_reason_unknown', this.language);
        this.osd.show(
            i18n('yt_subtitle_native_fallback_reason', this.language).replace('{reason}', reason),
            this.youtubeMainVideo() || undefined,
            SUBTITLE_FAILURE_OSD_DURATION_MS
        );
    }

    private markSubtitleUnavailable(videoId: string) {
        this.subtitleUnavailableVideoId = videoId;
        this.stopRenderer();
        this.clearSubtitleState();
        this.renderSubtitleText('');
        this.setNativeSubtitlesHidden(false);
    }

    /** 换视频（或离开观看页）时丢弃按视频缓存的片段与 playerData，并取消在途预取。 */
    private resetCachesForVideo(videoId: string) {
        if (this.cacheVideoId === videoId) return;

        this.cacheVideoId = videoId;
        this.fragmentCache.clear();
        this.lastPlayerData = null;
        this.lastPlayerDataAt = 0;
        this.prefetchAbortController?.abort();
        this.prefetchAbortController = null;
    }

    private rememberPlayerData(playerData: YouTubeSubtitlePlayerData) {
        this.lastPlayerData = playerData;
        this.lastPlayerDataAt = Date.now();
        this.cacheVideoChannelKey(
            playerData.videoId,
            normalizeNativeToggleChannelKey(playerData.channelKey)
        );
    }

    /**
     * 监听主播放器的原生字幕窗口：窗口实际渲染文本即「原生字幕已出现」的 ground truth，
     * 不再只依赖 CC 按钮 aria-pressed 与 1.2s 轮询。
     */
    private ensureCaptionWindowObserver() {
        const container = this.playerRoot()?.querySelector<HTMLElement>('.ytp-caption-window-container')
            ?? null;
        if (!container) {
            if (this.captionWindowObserved && !this.captionWindowObserved.isConnected) {
                this.unbindCaptionWindowObserver();
            }
            return;
        }
        if (this.captionWindowObserved === container) return;

        this.unbindCaptionWindowObserver();
        this.captionWindowObserved = container;
        this.captionWindowObserver = new MutationObserver(() => {
            this.scheduleCaptionWindowCheck();
        });
        this.captionWindowObserver.observe(container, {
            childList: true,
            subtree: true,
            characterData: true
        });
    }

    private unbindCaptionWindowObserver() {
        this.captionWindowObserver?.disconnect();
        this.captionWindowObserver = null;
        this.captionWindowObserved = null;
        if (this.captionWindowDebounceTimer != null) {
            window.clearTimeout(this.captionWindowDebounceTimer);
            this.captionWindowDebounceTimer = null;
        }
    }

    private scheduleCaptionWindowCheck() {
        if (!this.enabled || !this.isSupportedPage() || !this.shouldRenderOverlay()) return;
        if (this.captionWindowDebounceTimer != null) return;

        // ASR 滚动字幕逐词更新，防抖聚合后再判断一次窗口文本。
        this.captionWindowDebounceTimer = window.setTimeout(() => {
            this.captionWindowDebounceTimer = null;
            this.handleCaptionWindowActivity();
        }, CAPTION_WINDOW_DEBOUNCE_MS);
    }

    private handleCaptionWindowActivity() {
        if (!this.enabled || !this.isSupportedPage() || !this.shouldRenderOverlay()) return;
        // 「插件翻译兼容」开启时让位优先：交给既有加载链路做让位判定，不即时抢渲染。
        if (this.config.compatibleWithPluginTranslate === true) return;
        if (this.loadAbortController) return;
        // 已在渲染当前视频（或切换加载在途）时不重复触发，防止隐藏的原生窗口更新引发循环。
        if (this.currentVideoId === this.getCurrentUrlVideoId() && this.currentFragments.length > 0) return;
        if (Date.now() - this.lastCaptionWindowTriggerAt < CAPTION_WINDOW_TRIGGER_COOLDOWN_MS) return;

        const container = this.captionWindowObserved
            ?? this.playerRoot()?.querySelector<HTMLElement>('.ytp-caption-window-container')
            ?? null;
        if (!container?.textContent?.trim()) return;

        const expectedVideoId = this.getCurrentUrlVideoId();
        if (!expectedVideoId) return;

        this.lastCaptionWindowTriggerAt = Date.now();

        // 无字幕缓存命中的视频上观察到原生字幕实际渲染 → 缓存失效并重新接管（A3）。
        if (this.subtitleUnavailableVideoId === expectedVideoId) {
            this.subtitleUnavailableVideoId = '';
        }

        // 原生字幕实际在渲染：以窗口内容为准，绕过可能滞后的 CC 按钮状态暂停门。
        void this.loadSubtitlesForCurrentPage(undefined, 'sync', true);
    }

    /** 目录就绪后预取 preferred 轨道片段（与当前渲染轨道不同且未缓存时，至多一次在途预取）。 */
    private maybePrefetchPreferred(playerData: YouTubeSubtitlePlayerData, loadedOptionKey: string) {
        const preferred = canonicalizeLanguageCode(this.config.preferredLanguageCode);
        if (!preferred || !this.subtitleCatalog) return;

        const option = resolveSubtitleOption(
            this.subtitleCatalog,
            preferred,
            playerData.selectedTrack
        );
        if (!option) return;

        const optionKey = buildSubtitleOptionKey(playerData.videoId, option);
        if (optionKey === loadedOptionKey) return;
        const cachedEntry = this.fragmentCache.get(optionKey);
        if (cachedEntry && Date.now() - cachedEntry.at <= FRAGMENT_CACHE_TTL_MS) return;
        if (cachedEntry) this.fragmentCache.delete(optionKey);

        this.prefetchAbortController?.abort();
        const controller = new AbortController();
        this.prefetchAbortController = controller;
        void this.fetchOptionFragments(option, playerData, controller.signal)
            .catch(() => {
                // 预取失败静默：正式加载路径仍会按需请求。
            })
            .finally(() => {
                if (this.prefetchAbortController === controller) {
                    this.prefetchAbortController = null;
                }
            });
    }

    private clearSubtitleState() {
        this.currentVideoId = '';
        this.currentOptionKey = '';
        this.currentFragments = [];
        this.currentIndex = -1;
        this.activeOption = null;
        this.syncSubtitleSelectorView();
    }

    private isSupportedPage() {
        return window.location.pathname === '/watch' && Boolean(this.getCurrentUrlVideoId());
    }

    private getCurrentUrlVideoId() {
        const params = new URLSearchParams(window.location.search);
        return params.get('v')?.trim() || '';
    }

    private getRouteKey() {
        return `${window.location.pathname}|${window.location.search}`;
    }

    private resolveResponsiveScale() {
        const { height: playerHeight } = this.resolveResponsivePlayerMetrics();
        if (playerHeight <= 0) return 1;
        if (playerHeight <= PLAYER_HEIGHT_BASELINE_PX) return 1;

        // Use a damped growth curve instead of linear scaling so fullscreen stays balanced
        // rather than turning a tuned windowed size into an oversized caption block.
        const growthRatio = playerHeight / PLAYER_HEIGHT_BASELINE_PX;
        const scale = 1 + (growthRatio - 1) * RESPONSIVE_GROWTH_DAMPING;
        return clamp(scale, 1, MAX_RESPONSIVE_SCALE);
    }

    private playerRoot() {
        return document.getElementById('movie_player')
            || document.querySelector<HTMLElement>('ytd-player #movie_player')
            || document.querySelector<HTMLElement>('#movie_player');
    }

    private youtubeMainVideo(): HTMLVideoElement | null {
        const player = this.playerRoot();
        if (!player) return null;
        // Recommendation cards can create other visible/playing <video> elements
        // on the watch page. The main player owns the subtitle clock and is the
        // only video this overlay should follow.
        return player.querySelector<HTMLVideoElement>('video.html5-main-video')
            || player.querySelector<HTMLVideoElement>('video');
    }
}
